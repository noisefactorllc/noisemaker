import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { effectDirectory, validateParityAttestation, validateParityCase } from './shader-parity.mjs'

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const byte = value => Number.isInteger(value) && value >= 0 && value <= 255
const channelKey = item => `${item.x},${item.y},${item.channel}`
const exactKeys = (value, keys) => isPlainObject(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))

function validResolution(resolution) {
    if (!Array.isArray(resolution) || resolution.length !== 2 ||
        !Object.hasOwn(resolution, 0) || !Object.hasOwn(resolution, 1)) return null
    const [width, height] = resolution
    if (!Number.isSafeInteger(width) || width <= 0 || !Number.isSafeInteger(height) || height <= 0) return null
    const length = width * height * 4
    if (!Number.isSafeInteger(length) || length <= 0) return null
    return { width, height, length }
}

function isValidPolicyChannel(item, width, height) {
    return exactKeys(item, ['x', 'y', 'channel', 'maxDiff', 'webgl2', 'webgpu']) &&
        Number.isInteger(item.x) && item.x >= 0 && item.x < width &&
        Number.isInteger(item.y) && item.y >= 0 && item.y < height &&
        Number.isInteger(item.channel) && item.channel >= 0 && item.channel <= 3 &&
        byte(item.webgl2) && byte(item.webgpu) &&
        Number.isInteger(item.maxDiff) && item.maxDiff > 0 &&
        item.maxDiff === Math.abs(item.webgl2 - item.webgpu)
}

const metalModels = new Map(['Apple M2', 'Apple M4'].map(model =>
    [`ANGLE (Apple, ANGLE Metal Renderer: ${model}, Unspecified Version)`, model]))

// Chromium can redact the Metal device name. Resolve it only on a single-GPU
// host whose WebGL renderer and actual WebGPU device agree.
export function nearParityGpu(renderer, info, hostGpus) {
    const model = metalModels.get(renderer)
    const host = Array.isArray(hostGpus) && hostGpus.length === 1 && Object.hasOwn(hostGpus, 0) ? hostGpus[0] : null
    if (!model || !isPlainObject(host) || !Object.hasOwn(host, 'model') || host.model !== model ||
        !Object.hasOwn(host, 'vendor') || host.vendor !== 'sppci_vendor_Apple' ||
        !exactKeys(info, ['vendor', 'architecture', 'device', 'description', 'isFallbackAdapter']) ||
        info.vendor !== 'apple' || info.architecture !== 'metal-3' || info.isFallbackAdapter !== false ||
        !['', '0x0000'].includes(info.device) || !['', model].includes(info.description)) {
        throw new Error('PIXEL PARITY FAILED: unsupported near policy GPU')
    }
    return renderer
}

function checkedChannels(channels, dims, rgbOnly) {
    if (!Array.isArray(channels) || !channels.length) return null
    const allowed = new Map()
    for (let i = 0; i < channels.length; i++) {
        if (!Object.hasOwn(channels, i)) return null
        const item = channels[i]
        if (!isValidPolicyChannel(item, dims.width, dims.height) || (rgbOnly && item.channel === 3) ||
            allowed.has(channelKey(item))) return null
        allowed.set(channelKey(item), item)
    }
    return allowed
}

function checkedBaselines(baselines, dims) {
    if (!Array.isArray(baselines) || !baselines.length) return null
    const byGpu = new Map()
    for (let i = 0; i < baselines.length; i++) {
        if (!Object.hasOwn(baselines, i)) return null
        const row = baselines[i]
        if (!exactKeys(row, ['gpu', 'channels']) || !metalModels.has(row.gpu) || byGpu.has(row.gpu)) return null
        const allowed = checkedChannels(row.channels, dims, true)
        if (!allowed) return null
        byGpu.set(row.gpu, allowed)
    }
    return byGpu
}

function validatePolicy(policy, effectId) {
    if (!exactKeys(policy, ['schemaVersion', 'effect', 'decision', 'cause', 'cases', 'review']) ||
        ![1, 2].includes(policy.schemaVersion) || policy.effect !== effectId ||
        !['decision', 'cause', 'review'].every(key => typeof policy[key] === 'string' && policy[key].trim()) ||
        !Array.isArray(policy.cases) || !policy.cases.length) throw new Error('Invalid near policy record')
    const cases = []
    for (let i = 0; i < policy.cases.length; i++) {
        if (!Object.hasOwn(policy.cases, i)) throw new Error('Invalid or duplicate near policy case')
        const entry = policy.cases[i]
        const perGpu = policy.schemaVersion === 2
        if (!exactKeys(entry, ['case', perGpu ? 'baselines' : 'channels']) ||
            validateParityCase(entry.case, effectId).length ||
            cases.some(item => isDeepStrictEqual(item, entry.case))) throw new Error('Invalid or duplicate near policy case')
        const dims = validResolution(entry.case.resolution)
        if (!dims) throw new Error('Invalid or duplicate near policy case')
        cases.push(entry.case)
        if (perGpu) {
            if (!checkedBaselines(entry.baselines, dims)) throw new Error('Invalid or duplicate near policy GPU or channel')
        } else if (!checkedChannels(entry.channels, dims, false)) {
            throw new Error('Invalid or duplicate near policy channel')
        }
    }
}

export function readNearParityPolicy(repoRoot, effectId, parityCase, effectsRoot = null) {
    if (typeof repoRoot !== 'string' || !repoRoot.trim() || repoRoot.includes('\0')) {
        throw new Error('Invalid repository root')
    }
    const file = path.join(effectDirectory(repoRoot, effectId, effectsRoot), 'parity-near.json')
    let fileStat = null
    try {
        fileStat = fs.statSync(file)
    } catch (error) {
        if (error?.code === 'ENOENT') return null
        throw error
    }
    if (typeof fileStat?.isFile === 'function' && !fileStat.isFile()) {
        throw new Error(`Near policy path is not a regular file: ${file}`)
    }
    const bytes = fs.readFileSync(file)
    const policy = JSON.parse(bytes)
    validatePolicy(policy, effectId)
    const entry = policy.cases.find(item => isDeepStrictEqual(item.case, parityCase))
    return entry ? { effectId, sha256: crypto.createHash('sha256').update(bytes).digest('hex'), entry } : null
}

function nearErrors(near, parity, policy) {
    if (!isPlainObject(policy) ||
        !Object.hasOwn(policy, 'entry') || !isPlainObject(policy.entry) ||
        !Object.hasOwn(policy.entry, 'case') || !isPlainObject(policy.entry.case) ||
        !Object.hasOwn(policy.entry.case, 'resolution') ||
        !Object.hasOwn(policy, 'sha256') || typeof policy.sha256 !== 'string' || !policy.sha256.trim()) {
        return ['no reviewed near policy matches this exact case']
    }
    const dims = validResolution(policy.entry.case.resolution)
    if (!dims) return ['no reviewed near policy matches this exact case']
    const perGpu = Object.hasOwn(policy.entry, 'baselines')
    const fields = ['status', 'policyHash', 'differences']
    let allowed
    if (perGpu) {
        const baselines = checkedBaselines(policy.entry.baselines, dims)
        if (!isPlainObject(near) || !Object.hasOwn(near, 'gpu') ||
            !baselines?.has(near.gpu)) return ['no reviewed near policy for this GPU']
        allowed = baselines.get(near.gpu)
        fields.push('gpu')
    } else if (Object.hasOwn(policy.entry, 'channels')) {
        allowed = checkedChannels(policy.entry.channels, dims, false)
    }
    if (!allowed) return ['no reviewed near policy matches this exact case']
    if (!exactKeys(near, fields) || near.status !== 'near' ||
        typeof near.policyHash !== 'string' || near.policyHash !== policy.sha256 ||
        !Array.isArray(near.differences) || !near.differences.length) {
        return ['near evidence is missing, malformed or stale']
    }
    const seen = new Set()
    let total = 0, maximum = 0
    for (let i = 0; i < near.differences.length; i++) {
        if (!Object.hasOwn(near.differences, i)) return ['invalid near channel evidence']
        const item = near.differences[i]
        if (!exactKeys(item, ['x', 'y', 'channel', 'webgl2', 'webgpu', 'difference']) ||
            !Number.isInteger(item.x) || item.x < 0 || item.x >= dims.width ||
            !Number.isInteger(item.y) || item.y < 0 || item.y >= dims.height ||
            !Number.isInteger(item.channel) || item.channel < 0 || item.channel > 3 ||
            !byte(item.webgl2) || !byte(item.webgpu) ||
            !Number.isInteger(item.difference) || item.difference <= 0 ||
            item.difference !== Math.abs(item.webgl2 - item.webgpu)) return ['invalid near channel evidence']
        const key = channelKey(item), limit = allowed.get(key)
        if (!limit || seen.has(key) || item.difference > limit.maxDiff ||
            item.webgl2 !== limit.webgl2 || item.webgpu !== limit.webgpu) {
            return [`near difference is outside the reviewed channel record: ${key}`]
        }
        seen.add(key)
        total += item.difference
        maximum = Math.max(maximum, item.difference)
    }
    if (!isPlainObject(parity) ||
        !['epsilon', 'maxDiff', 'meanDiff', 'mismatchCount', 'mismatchPercent'].every(key => Object.hasOwn(parity, key)) ||
        parity.epsilon !== 0 || parity.maxDiff !== maximum || parity.meanDiff !== total / dims.length ||
        parity.mismatchCount !== seen.size || parity.mismatchPercent !== seen.size / dims.length * 100) {
        return ['near channel evidence does not reproduce the actual mismatch metrics']
    }
    return []
}

const isByteBuffer = data => data instanceof Uint8Array || data instanceof Uint8ClampedArray || Array.isArray(data)

export function recordNearParityEvidence(webgl, webgpu, parity, policy, gpu) {
    const dims = isPlainObject(policy) &&
        Object.hasOwn(policy, 'entry') && isPlainObject(policy.entry) &&
        Object.hasOwn(policy.entry, 'case') && isPlainObject(policy.entry.case) &&
        Object.hasOwn(policy.entry.case, 'resolution')
        ? validResolution(policy.entry.case.resolution)
        : null
    if (!dims) {
        throw new Error('PIXEL PARITY FAILED: no reviewed near policy matches this exact case')
    }
    const { width, height, length } = dims
    const validCapture = capture => isPlainObject(capture) &&
        Object.hasOwn(capture, 'width') && Object.hasOwn(capture, 'height') && Object.hasOwn(capture, 'data') &&
        capture.width === width && capture.height === height &&
        isByteBuffer(capture.data) && capture.data.length === length
    if (!validCapture(webgl) || !validCapture(webgpu)) {
        throw new Error('Near capture dimensions differ from the reviewed case')
    }
    const glIsArray = Array.isArray(webgl.data)
    const gpuIsArray = Array.isArray(webgpu.data)
    const differences = []
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) for (let channel = 0; channel < 4; channel++) {
        const index = (y * width + x) * 4 + channel
        if ((glIsArray && !Object.hasOwn(webgl.data, index)) || (gpuIsArray && !Object.hasOwn(webgpu.data, index))) {
            throw new Error('Near capture pixel data must contain dense byte values')
        }
        const webgl2 = webgl.data[index]
        const gpu = webgpu.data[index]
        if ((glIsArray && !byte(webgl2)) || (gpuIsArray && !byte(gpu))) {
            throw new Error('Near capture pixel data must contain dense byte values')
        }
        if (webgl2 !== gpu) differences.push({ x, y, channel, webgl2, webgpu: gpu, difference: Math.abs(webgl2 - gpu) })
    }
    const policyHash = Object.hasOwn(policy, 'sha256') ? policy.sha256 : undefined
    const near = { status: 'near', policyHash, ...(gpu === undefined ? {} : { gpu }), differences }
    const errors = nearErrors(near, parity, policy)
    if (errors.length) throw new Error(`PIXEL PARITY FAILED: ${errors.join('; ')}`)
    return near
}

// Keep the frozen validator running against the original evidence, including
// all nonzero metrics. Only these four zero requirements can be superseded by
// independently validated, exact-case near evidence. Every structural, source,
// frame, execution, control, epsilon or future validator error remains fatal.
const zeroRequirements = new Set([
    'attestation maximum channel difference must be zero',
    'attestation mean channel difference must be zero',
    'attestation mismatch count must be zero',
    'attestation mismatch percent must be zero',
])

export function validateRecordedParityAttestation(attestation, expected, policy = null) {
    if (!isPlainObject(expected) || !Object.hasOwn(expected, 'effectId') ||
        typeof expected.effectId !== 'string' || !expected.effectId.trim()) {
        return ['near evidence belongs to a different or unapproved case']
    }
    const errors = validateParityAttestation(attestation, expected)
    if (!isPlainObject(attestation) ||
        !Object.hasOwn(attestation, 'near') || attestation.near === undefined) return errors
    if (!Object.hasOwn(expected, 'parityCase') || !isPlainObject(expected.parityCase) ||
        !isPlainObject(policy) ||
        !Object.hasOwn(policy, 'effectId') || policy.effectId !== expected.effectId ||
        !Object.hasOwn(policy, 'entry') || !isPlainObject(policy.entry) ||
        !Object.hasOwn(policy.entry, 'case') || !isPlainObject(policy.entry.case) ||
        !isDeepStrictEqual(policy.entry.case, expected.parityCase)) {
        return [...errors, 'near evidence belongs to a different or unapproved case']
    }
    const parity = Object.hasOwn(attestation, 'parity') ? attestation.parity : undefined
    const failures = nearErrors(attestation.near, parity, policy)
    if (failures.length) return [...errors, ...failures]
    return errors.filter(error => !zeroRequirements.has(error))
}
