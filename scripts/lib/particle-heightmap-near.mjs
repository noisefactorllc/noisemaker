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

const nonEmptyString = (value) => typeof value === 'string' && value.trim().length > 0
const positiveInt = (value) => Number.isInteger(value) && value > 0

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
    for (const pattern of host.webgl2RendererPatterns) {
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
    for (const entry of policy.entries) {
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
        if (entry.measured.changedPixels > totalPixels || entry.bounds.maxChangedPixels > totalPixels) {
            throw new Error('Near policy pixel count exceeds frame resolution')
        }

        const dedupeKey = JSON.stringify([entry.case, entry.mechanism, entry.host])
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
    const bytes = fs.readFileSync(filePath)
    const policy = validateParticleHeightmapNearPolicy(JSON.parse(bytes.toString('utf8')))
    return {
        sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
        policy,
    }
}

export function matchesNearHost(hostSpec, hostIdentity) {
    if (!hostSpec || typeof hostSpec !== 'object') return false
    if (!hostIdentity || typeof hostIdentity !== 'object') return false
    if (hostIdentity.platform !== hostSpec.platform) return false
    if (!Array.isArray(hostSpec.webgl2RendererPatterns) || hostSpec.webgl2RendererPatterns.length === 0) return false
    if (typeof hostSpec.webgpuVendor !== 'string' || !hostSpec.webgpuVendor.trim()) return false

    const renderer = typeof hostIdentity.webgl2Renderer === 'string' ? hostIdentity.webgl2Renderer : ''
    if (!renderer) return false
    if (hostSpec.requireHardwareWebgpu && SOFTWARE_GPU_PATTERN.test(renderer)) return false
    for (const pattern of hostSpec.webgl2RendererPatterns) {
        if (typeof pattern !== 'string' || !pattern) return false
        try {
            if (!new RegExp(pattern, 'i').test(renderer)) return false
        } catch {
            return false
        }
    }

    const gpu = hostIdentity.webgpu
    if (!gpu || typeof gpu !== 'object') return false
    const vendor = typeof gpu.vendor === 'string' ? gpu.vendor.trim().toLowerCase() : ''
    if (vendor !== hostSpec.webgpuVendor.trim().toLowerCase()) return false

    if (hostSpec.requireHardwareWebgpu) {
        const summary = [gpu.vendor, gpu.architecture, gpu.device, gpu.description].filter(Boolean).join(' ')
        if (gpu.fallback !== false || SOFTWARE_GPU_PATTERN.test(summary)) return false
    }
    return true
}

export function selectParticleHeightmapNearPolicy(policyRecord, caseName, hostIdentity) {
    const policy = policyRecord?.policy || policyRecord
    const entries = Array.isArray(policy?.entries) ? policy.entries : []
    const matches = entries.filter(
        (entry) => entry && typeof entry === 'object' && entry.case === caseName && matchesNearHost(entry.host, hostIdentity),
    )
    if (matches.length > 1) {
        throw new Error(`Ambiguous near policy for ${caseName}: matched ${matches.length} entries`)
    }
    return matches[0] || null
}

function isPixelBuffer(value) {
    return Array.isArray(value) || (ArrayBuffer.isView(value) && !(value instanceof DataView))
}

export function measureParticleHeightmapFrameDiff(
    webgpuData,
    webgl2Data,
    options = {},
) {
    if (options !== undefined && options !== null && (typeof options !== 'object' || Array.isArray(options))) {
        throw new TypeError('measureParticleHeightmapFrameDiff options must be a plain object')
    }
    const { rotatedSprite = false, faintDefocus = false } = options ?? {}
    if (!isPixelBuffer(webgpuData) || !isPixelBuffer(webgl2Data)) {
        throw new TypeError('measureParticleHeightmapFrameDiff requires array or typed-array RGBA buffers')
    }
    if (webgpuData.length === 0 || webgpuData.length !== webgl2Data.length || webgpuData.length % 4 !== 0) {
        throw new Error(`Invalid RGBA frame lengths: ${webgpuData.length} vs ${webgl2Data.length}`)
    }
    let changedChannels = 0
    let changedPixels = 0
    let maxChannelDelta = 0
    let faintEdgeChannels = 0

    for (let px = 0; px < webgpuData.length; px += 4) {
        const alphaIndex = px + 3
        const wgAlpha = webgpuData[alphaIndex]
        const glAlpha = webgl2Data[alphaIndex]
        if (!Number.isFinite(wgAlpha) || !Number.isFinite(glAlpha)) {
            throw new Error(`Non-finite alpha channel at index ${alphaIndex}`)
        }
        let pixelChanged = false
        for (let c = 0; c < 4; c++) {
            const i = px + c
            const wgVal = webgpuData[i]
            const glVal = webgl2Data[i]
            if (!Number.isFinite(wgVal) || !Number.isFinite(glVal)) {
                throw new Error(`Non-finite RGBA channel at index ${i}`)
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
    const {
        name,
        metrics,
        strictMaxChannels,
        strictMaxDelta,
        nearEntry = null,
    } = options ?? {}
    if (!metrics || typeof metrics !== 'object' || Array.isArray(metrics)) {
        throw new TypeError('evaluateParticleHeightmapComparison requires a metrics object')
    }
    const { changedChannels, changedPixels, maxChannelDelta } = metrics
    if (!Number.isFinite(changedChannels) || !Number.isFinite(changedPixels) || !Number.isFinite(maxChannelDelta)) {
        throw new Error('evaluateParticleHeightmapComparison requires finite diff metrics')
    }
    if (changedChannels < 0 || changedPixels < 0 || maxChannelDelta < 0) {
        throw new RangeError('evaluateParticleHeightmapComparison requires non-negative diff metrics')
    }
    if (!Number.isFinite(strictMaxChannels) || strictMaxChannels < 0 || !Number.isFinite(strictMaxDelta) || strictMaxDelta < 0) {
        throw new RangeError('evaluateParticleHeightmapComparison requires non-negative finite strictMaxChannels and strictMaxDelta')
    }
    if (changedChannels === 0) {
        return { ok: true, mode: 'exact', entry: null, message: null }
    }
    if (changedChannels <= strictMaxChannels && maxChannelDelta <= strictMaxDelta) {
        return { ok: true, mode: 'strict', entry: null, message: null }
    }
    if (nearEntry) {
        if (
            !nearEntry || typeof nearEntry !== 'object' || Array.isArray(nearEntry) ||
            !nearEntry.bounds || typeof nearEntry.bounds !== 'object' || Array.isArray(nearEntry.bounds)
        ) {
            throw new TypeError('evaluateParticleHeightmapComparison requires nearEntry.bounds object')
        }
        const { maxChangedChannels, maxChangedPixels, maxChannelDelta: maxAllowedDelta } = nearEntry.bounds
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
                message: `${name}: NEAR (${nearEntry.mechanism}): ${changedChannels} channels in ${changedPixels} px; max ${maxChannelDelta} (policy <= ${maxChangedChannels} channels, <= ${maxChangedPixels} px, max <= ${maxAllowedDelta})`,
            }
        }
        return {
            ok: false,
            mode: 'near',
            entry: nearEntry,
            message: `${name}: backend pixel mismatch exceeds NEAR (${nearEntry.mechanism}) bounds (${changedChannels} channels in ${changedPixels} px; max ${maxChannelDelta}; policy <= ${maxChangedChannels} channels, <= ${maxChangedPixels} px, max <= ${maxAllowedDelta})`,
        }
    }
    return {
        ok: false,
        mode: 'strict',
        entry: null,
        message: `${name}: backend pixel mismatch (${changedChannels} channels in ${changedPixels} px; max ${maxChannelDelta}; strict limit <= ${strictMaxChannels} channels, max <= ${strictMaxDelta})`,
    }
}
