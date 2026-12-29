import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
export const DEFAULT_PARTICLE_HEIGHTMAP_NEAR_PATH = path.join(
    REPO_ROOT,
    'shaders/tests/fixtures/particle-heightmap-near.json',
)

const SOFTWARE_GPU_PATTERN = /swiftshader|llvmpipe|lavapipe|softpipe|software|basic render|\bwarp\b/i
const MECHANISM_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

const exactKeys = (value, keys) =>
    Boolean(value) && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key))

const isPlainRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const ownProp = (obj, key) => (isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined)
const ownOr = (obj, key, fallback) => {
    const value = ownProp(obj, key)
    return value === undefined ? fallback : value
}

const nonEmptyString = (value) => typeof value === 'string' && value.trim().length > 0
const positiveInt = (value) => Number.isSafeInteger(value) && value > 0

function formatValue(value) {
    if (typeof value === 'symbol') return value.toString()
    try {
        return String(value)
    } catch {
        try {
            return Object.prototype.toString.call(value)
        } catch {
            return '[unformattable]'
        }
    }
}

function validateHostSpec(host) {
    if (!exactKeys(host, ['platform', 'webgl2RendererPatterns', 'webgpuVendor', 'requireHardwareWebgpu'])) {
        throw new Error('Invalid near policy host record')
    }
    if (!nonEmptyString(host.platform) || !nonEmptyString(host.webgpuVendor) ||
        typeof host.requireHardwareWebgpu !== 'boolean') {
        throw new Error('Invalid near policy host fields')
    }
    if (host.requireHardwareWebgpu && SOFTWARE_GPU_PATTERN.test(host.webgpuVendor)) {
        throw new Error('Hardware near policy cannot target a software WebGPU vendor')
    }
    if (!Array.isArray(host.webgl2RendererPatterns) || host.webgl2RendererPatterns.length === 0) {
        throw new Error('Near policy host must specify webgl2RendererPatterns')
    }
    for (let i = 0; i < host.webgl2RendererPatterns.length; i++) {
        if (!Object.hasOwn(host.webgl2RendererPatterns, i)) {
            throw new Error('Invalid webgl2RendererPattern in near policy')
        }
        const pattern = host.webgl2RendererPatterns[i]
        if (!nonEmptyString(pattern)) throw new Error('Invalid webgl2RendererPattern in near policy')
        try {
            new RegExp(pattern, 'i')
        } catch {
            throw new Error(`Invalid regex in webgl2RendererPatterns: ${pattern}`)
        }
    }
}

export function validateParticleHeightmapNearPolicy(policy) {
    if (!exactKeys(policy, ['schemaVersion', 'test', 'entries']) ||
        policy.schemaVersion !== 1 ||
        policy.test !== 'shaders/tests/test_particle_heightmap.mjs' ||
        !Array.isArray(policy.entries) ||
        policy.entries.length === 0) {
        throw new Error('Invalid particle heightmap near policy record')
    }

    const seenKeys = new Set()
    for (let idx = 0; idx < policy.entries.length; idx++) {
        if (!Object.hasOwn(policy.entries, idx)) {
            throw new Error('Invalid particle heightmap near policy entry')
        }
        const entry = policy.entries[idx]
        if (!exactKeys(entry, ['case', 'mechanism', 'cause', 'review', 'host', 'measured', 'bounds'])) {
            throw new Error('Invalid particle heightmap near policy entry')
        }
        if (!nonEmptyString(entry.case) ||
            typeof entry.mechanism !== 'string' || !MECHANISM_PATTERN.test(entry.mechanism) ||
            !nonEmptyString(entry.cause) ||
            !nonEmptyString(entry.review)) {
            throw new Error('Invalid particle heightmap near policy metadata')
        }
        validateHostSpec(entry.host)

        if (!exactKeys(entry.measured, ['resolution', 'changedChannels', 'changedPixels', 'maxChannelDelta']) ||
            !Array.isArray(entry.measured.resolution) || entry.measured.resolution.length !== 2 ||
            !Object.hasOwn(entry.measured.resolution, 0) || !Object.hasOwn(entry.measured.resolution, 1) ||
            !positiveInt(entry.measured.resolution[0]) || !positiveInt(entry.measured.resolution[1]) ||
            !positiveInt(entry.measured.changedChannels) ||
            !positiveInt(entry.measured.changedPixels) ||
            !positiveInt(entry.measured.maxChannelDelta) ||
            entry.measured.maxChannelDelta > 255 ||
            entry.measured.changedPixels > entry.measured.changedChannels ||
            entry.measured.changedChannels > entry.measured.changedPixels * 4) {
            throw new Error('Invalid particle heightmap near policy measured envelope')
        }

        if (!exactKeys(entry.bounds, ['maxChangedChannels', 'maxChangedPixels', 'maxChannelDelta']) ||
            !positiveInt(entry.bounds.maxChangedChannels) ||
            !positiveInt(entry.bounds.maxChangedPixels) ||
            !positiveInt(entry.bounds.maxChannelDelta) ||
            entry.bounds.maxChannelDelta > 255 ||
            entry.bounds.maxChangedPixels > entry.bounds.maxChangedChannels ||
            entry.bounds.maxChangedChannels > entry.bounds.maxChangedPixels * 4) {
            throw new Error('Invalid particle heightmap near policy bounds')
        }

        if (entry.bounds.maxChangedChannels < entry.measured.changedChannels ||
            entry.bounds.maxChangedPixels < entry.measured.changedPixels ||
            entry.bounds.maxChannelDelta < entry.measured.maxChannelDelta) {
            throw new Error('Near policy bounds must cover the recorded measured envelope')
        }

        const totalPixels = entry.measured.resolution[0] * entry.measured.resolution[1]
        if (!Number.isSafeInteger(totalPixels) || !Number.isSafeInteger(totalPixels * 4)) {
            throw new Error('Invalid particle heightmap near policy measured envelope')
        }
        if (entry.measured.changedPixels > totalPixels || entry.bounds.maxChangedPixels > totalPixels) {
            throw new Error('Near policy pixel count exceeds frame resolution')
        }

        const dedupeKey = JSON.stringify([
            entry.case,
            entry.mechanism,
            entry.host.platform,
            entry.host.webgpuVendor.trim().toLowerCase(),
            entry.host.requireHardwareWebgpu,
            entry.host.webgl2RendererPatterns,
        ])
        if (seenKeys.has(dedupeKey)) {
            throw new Error(`Duplicate particle heightmap near policy entry: ${entry.case}/${entry.mechanism}`)
        }
        seenKeys.add(dedupeKey)
    }
    return policy
}

export function readParticleHeightmapNearPolicy(filePath = DEFAULT_PARTICLE_HEIGHTMAP_NEAR_PATH) {
    if (typeof filePath !== 'string' || !filePath.trim() || filePath.includes('\0')) {
        throw new TypeError('readParticleHeightmapNearPolicy requires a non-empty filePath string without NUL bytes')
    }
    if (!fs.statSync(filePath).isFile()) {
        throw new Error(`readParticleHeightmapNearPolicy requires a regular file: ${filePath}`)
    }
    const bytes = fs.readFileSync(filePath)
    const policy = validateParticleHeightmapNearPolicy(JSON.parse(bytes.toString('utf8')))
    return {
        sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
        policy,
    }
}

export function matchesNearHost(hostSpec, hostIdentity) {
    if (!isPlainRecord(hostSpec)) return false
    if (!isPlainRecord(hostIdentity)) return false
    const specPlatform = ownProp(hostSpec, 'platform')
    const idPlatform = ownProp(hostIdentity, 'platform')
    if (typeof specPlatform !== 'string' || !specPlatform.trim() || idPlatform !== specPlatform) return false
    const patterns = ownProp(hostSpec, 'webgl2RendererPatterns')
    if (!Array.isArray(patterns) || patterns.length === 0) return false
    const specVendor = ownProp(hostSpec, 'webgpuVendor')
    if (typeof specVendor !== 'string' || !specVendor.trim()) return false

    const rawRenderer = ownProp(hostIdentity, 'webgl2Renderer')
    const renderer = typeof rawRenderer === 'string' ? rawRenderer : ''
    if (!renderer) return false
    const requireHardware = ownProp(hostSpec, 'requireHardwareWebgpu')
    if (typeof requireHardware !== 'boolean') return false
    if (requireHardware && SOFTWARE_GPU_PATTERN.test(renderer)) return false
    for (let i = 0; i < patterns.length; i++) {
        if (!Object.hasOwn(patterns, i)) return false
        const pattern = patterns[i]
        if (typeof pattern !== 'string' || !pattern.trim()) return false
        try {
            if (!new RegExp(pattern, 'i').test(renderer)) return false
        } catch {
            return false
        }
    }

    const gpu = ownProp(hostIdentity, 'webgpu')
    if (!isPlainRecord(gpu)) return false
    const gpuVendor = ownProp(gpu, 'vendor')
    const vendor = typeof gpuVendor === 'string' ? gpuVendor.trim().toLowerCase() : ''
    if (vendor !== specVendor.trim().toLowerCase()) return false

    if (requireHardware) {
        const summary = [
            gpuVendor,
            ownProp(gpu, 'architecture'),
            ownProp(gpu, 'device'),
            ownProp(gpu, 'description'),
        ].filter((value) => typeof value === 'string' && value.length > 0).join(' ')
        if (ownProp(gpu, 'fallback') !== false || SOFTWARE_GPU_PATTERN.test(summary)) return false
    }
    return true
}

export function selectParticleHeightmapNearPolicy(policyRecord, caseName, hostIdentity) {
    const nested = ownProp(policyRecord, 'policy')
    const policy = isPlainRecord(nested) ? nested : (isPlainRecord(policyRecord) ? policyRecord : null)
    const rawEntries = ownProp(policy, 'entries')
    const entries = Array.isArray(rawEntries) ? rawEntries : []
    const matches = []
    for (let i = 0; i < entries.length; i++) {
        if (!Object.hasOwn(entries, i)) continue
        const entry = entries[i]
        if (isPlainRecord(entry) && ownProp(entry, 'case') === caseName && matchesNearHost(ownProp(entry, 'host'), hostIdentity)) {
            matches.push(entry)
        }
    }
    if (matches.length > 1) {
        throw new Error(`Ambiguous near policy for ${formatValue(caseName)}: matched ${matches.length} entries`)
    }
    return matches[0] || null
}

function isDetachedView(value) {
    return Boolean(ArrayBuffer.isView(value) && value.buffer?.detached)
}

function isPixelBuffer(value) {
    return Array.isArray(value) || (
        ArrayBuffer.isView(value) &&
        !(value instanceof DataView) &&
        !(value instanceof BigInt64Array) &&
        !(value instanceof BigUint64Array)
    )
}

export function measureParticleHeightmapFrameDiff(
    webgpuData,
    webgl2Data,
    options = {},
) {
    if (options !== undefined && options !== null && (typeof options !== 'object' || Array.isArray(options))) {
        throw new TypeError('measureParticleHeightmapFrameDiff options must be a plain object')
    }
    const opts = isPlainRecord(options) ? options : {}
    const rotatedSprite = ownOr(opts, 'rotatedSprite', false)
    const faintDefocus = ownOr(opts, 'faintDefocus', false)
    if (typeof rotatedSprite !== 'boolean') {
        throw new TypeError('measureParticleHeightmapFrameDiff rotatedSprite must be a boolean')
    }
    if (typeof faintDefocus !== 'boolean') {
        throw new TypeError('measureParticleHeightmapFrameDiff faintDefocus must be a boolean')
    }
    if (isDetachedView(webgpuData) || isDetachedView(webgl2Data)) {
        throw new TypeError('measureParticleHeightmapFrameDiff buffers must not use a detached ArrayBuffer')
    }
    if (!isPixelBuffer(webgpuData) || !isPixelBuffer(webgl2Data)) {
        throw new TypeError('measureParticleHeightmapFrameDiff requires array or typed-array RGBA buffers')
    }
    if (webgpuData.length === 0 || webgpuData.length !== webgl2Data.length || webgpuData.length % 4 !== 0) {
        throw new Error(`Invalid RGBA frame lengths: ${webgpuData.length} vs ${webgl2Data.length}`)
    }
    const wgIsArray = Array.isArray(webgpuData)
    const glIsArray = Array.isArray(webgl2Data)
    let changedChannels = 0
    let changedPixels = 0
    let maxChannelDelta = 0
    let faintEdgeChannels = 0

    for (let px = 0; px < webgpuData.length; px += 4) {
        const alphaIndex = px + 3
        if ((wgIsArray && !Object.hasOwn(webgpuData, alphaIndex)) || (glIsArray && !Object.hasOwn(webgl2Data, alphaIndex))) {
            throw new Error(`Non-finite alpha channel at index ${alphaIndex}`)
        }
        const wgAlpha = webgpuData[alphaIndex]
        const glAlpha = webgl2Data[alphaIndex]
        if (!Number.isFinite(wgAlpha) || !Number.isFinite(glAlpha)) {
            throw new Error(`Non-finite alpha channel at index ${alphaIndex}`)
        }
        let pixelChanged = false
        for (let c = 0; c < 4; c++) {
            const i = px + c
            if ((wgIsArray && !Object.hasOwn(webgpuData, i)) || (glIsArray && !Object.hasOwn(webgl2Data, i))) {
                throw new Error(`Non-finite RGBA channel at index ${i}`)
            }
            const wgVal = webgpuData[i]
            const glVal = webgl2Data[i]
            if (!Number.isFinite(wgVal) || !Number.isFinite(glVal)) {
                throw new Error(`Non-finite RGBA channel at index ${i}`)
            }
            if (wgVal < 0 || wgVal > 255 || glVal < 0 || glVal > 255) {
                throw new RangeError(`RGBA channel out of range at index ${i}`)
            }
            // Rotated quads can differ at partially covered boundary pixels.
            // Compare their visible premultiplied contribution.
            const a = rotatedSprite && c !== 3
                ? Math.round(wgVal * wgAlpha / 255)
                : wgVal
            const b = rotatedSprite && c !== 3
                ? Math.round(glVal * glAlpha / 255)
                : glVal
            const d = Math.abs(a - b)
            if (!d) continue
            if (!rotatedSprite && faintDefocus && wgAlpha <= 1 && glAlpha <= 1) {
                // Unpremultiplication can turn a 1/255-alpha fringe
                // difference into RGB 0 vs 255. Its visible delta is 1.
                faintEdgeChannels++
                continue
            }
            changedChannels++
            pixelChanged = true
            if (d > maxChannelDelta) maxChannelDelta = d
        }
        if (pixelChanged) changedPixels++
    }

    return {
        changedChannels,
        changedPixels,
        maxChannelDelta,
        faintEdgeChannels,
        totalChannels: webgpuData.length,
    }
}

export function evaluateParticleHeightmapComparison(options = {}) {
    if (options !== undefined && options !== null && (typeof options !== 'object' || Array.isArray(options))) {
        throw new TypeError('evaluateParticleHeightmapComparison options must be a plain object')
    }
    const opts = isPlainRecord(options) ? options : {}
    const name = ownProp(opts, 'name')
    const metrics = ownProp(opts, 'metrics')
    const strictMaxChannels = ownProp(opts, 'strictMaxChannels')
    const strictMaxDelta = ownProp(opts, 'strictMaxDelta')
    const nearEntry = ownOr(opts, 'nearEntry', null)
    if (!isPlainRecord(metrics)) {
        throw new TypeError('evaluateParticleHeightmapComparison requires a metrics object')
    }
    const changedChannels = ownProp(metrics, 'changedChannels')
    const changedPixels = ownProp(metrics, 'changedPixels')
    const maxChannelDelta = ownProp(metrics, 'maxChannelDelta')
    if (!Number.isFinite(changedChannels) || !Number.isFinite(changedPixels) || !Number.isFinite(maxChannelDelta)) {
        throw new Error('evaluateParticleHeightmapComparison requires finite diff metrics')
    }
    if (changedChannels < 0 || changedPixels < 0 || maxChannelDelta < 0) {
        throw new RangeError('evaluateParticleHeightmapComparison requires non-negative diff metrics')
    }
    if (!Number.isFinite(strictMaxChannels) || strictMaxChannels < 0 || !Number.isFinite(strictMaxDelta) || strictMaxDelta < 0) {
        throw new RangeError('evaluateParticleHeightmapComparison requires non-negative finite strictMaxChannels and strictMaxDelta')
    }
    const exact = changedChannels === 0
    if (!Number.isSafeInteger(changedChannels) || !Number.isSafeInteger(changedPixels) ||
        changedPixels > changedChannels || changedChannels > 4 * changedPixels ||
        maxChannelDelta > 255 || (maxChannelDelta === 0) !== exact) {
        throw new RangeError('evaluateParticleHeightmapComparison received inconsistent diff metrics')
    }
    if (exact) {
        return { ok: true, mode: 'exact', entry: null, message: null }
    }
    if (changedChannels <= strictMaxChannels && maxChannelDelta <= strictMaxDelta) {
        return { ok: true, mode: 'strict', entry: null, message: null }
    }
    if (nearEntry !== null) {
        const bounds = ownProp(nearEntry, 'bounds')
        if (!isPlainRecord(nearEntry) || !isPlainRecord(bounds)) {
            throw new TypeError('evaluateParticleHeightmapComparison requires nearEntry.bounds object')
        }
        const maxChangedChannels = ownProp(bounds, 'maxChangedChannels')
        const maxChangedPixels = ownProp(bounds, 'maxChangedPixels')
        const maxAllowedDelta = ownProp(bounds, 'maxChannelDelta')
        const mechanism = ownProp(nearEntry, 'mechanism')
        if (!Number.isFinite(maxChangedChannels) || maxChangedChannels < 0 ||
            !Number.isFinite(maxChangedPixels) || maxChangedPixels < 0 ||
            !Number.isFinite(maxAllowedDelta) || maxAllowedDelta < 0) {
            throw new RangeError('evaluateParticleHeightmapComparison requires non-negative finite nearEntry.bounds')
        }
        if (changedChannels <= maxChangedChannels &&
            changedPixels <= maxChangedPixels &&
            maxChannelDelta <= maxAllowedDelta) {
            return {
                ok: true,
                mode: 'near',
                entry: nearEntry,
                message: `${formatValue(name)}: NEAR (${formatValue(mechanism)}): ${changedChannels} channels in ${changedPixels} px; max ${maxChannelDelta} (policy <= ${maxChangedChannels} channels, <= ${maxChangedPixels} px, max <= ${maxAllowedDelta})`,
            }
        }
        return {
            ok: false,
            mode: 'near',
            entry: nearEntry,
            message: `${formatValue(name)}: backend pixel mismatch exceeds NEAR (${formatValue(mechanism)}) bounds (${changedChannels} channels in ${changedPixels} px; max ${maxChannelDelta}; policy <= ${maxChangedChannels} channels, <= ${maxChangedPixels} px, max <= ${maxAllowedDelta})`,
        }
    }
    return {
        ok: false,
        mode: 'strict',
        entry: null,
        message: `${formatValue(name)}: backend pixel mismatch (${changedChannels} channels in ${changedPixels} px; max ${maxChannelDelta}; strict limit <= ${strictMaxChannels} channels, max <= ${strictMaxDelta})`,
    }
}
