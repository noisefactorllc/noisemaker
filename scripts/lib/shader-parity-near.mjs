import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { effectDirectory, validateParityAttestation, validateParityCase } from './shader-parity.mjs'

const byte = value => Number.isInteger(value) && value >= 0 && value <= 255
const channelKey = item => `${item.x},${item.y},${item.channel}`
const exactKeys = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))

function validatePolicy(policy, effectId) {
    if (!exactKeys(policy, ['schemaVersion', 'effect', 'decision', 'cause', 'cases', 'review']) ||
        policy.schemaVersion !== 1 || policy.effect !== effectId ||
        !['decision', 'cause', 'review'].every(key => typeof policy[key] === 'string' && policy[key].trim()) ||
        !Array.isArray(policy.cases) || !policy.cases.length) throw new Error('Invalid near policy record')
    const cases = []
    for (const entry of policy.cases) {
        if (!exactKeys(entry, ['case', 'channels']) || validateParityCase(entry.case, effectId).length ||
            !Array.isArray(entry.channels) || !entry.channels.length ||
            cases.some(item => isDeepStrictEqual(item, entry.case))) throw new Error('Invalid or duplicate near policy case')
        cases.push(entry.case)
        const [width, height] = entry.case.resolution
        const seen = new Set()
        for (const item of entry.channels) {
            if (!exactKeys(item, ['x', 'y', 'channel', 'maxDiff', 'webgl2', 'webgpu']) ||
                !Number.isInteger(item.x) || item.x < 0 || item.x >= width ||
                !Number.isInteger(item.y) || item.y < 0 || item.y >= height ||
                !Number.isInteger(item.channel) || item.channel < 0 || item.channel > 3 ||
                !byte(item.webgl2) || !byte(item.webgpu) || item.maxDiff <= 0 ||
                item.maxDiff !== Math.abs(item.webgl2 - item.webgpu) || seen.has(channelKey(item))) {
                throw new Error('Invalid or duplicate near policy channel')
            }
            seen.add(channelKey(item))
        }
    }
}

export function readNearParityPolicy(repoRoot, effectId, parityCase) {
    const file = path.join(effectDirectory(repoRoot, effectId), 'parity-near.json')
    if (!fs.existsSync(file)) return null
    const bytes = fs.readFileSync(file)
    const policy = JSON.parse(bytes)
    validatePolicy(policy, effectId)
    const entry = policy.cases.find(item => isDeepStrictEqual(item.case, parityCase))
    return entry ? { effectId, sha256: crypto.createHash('sha256').update(bytes).digest('hex'), entry } : null
}

function nearErrors(near, parity, policy) {
    if (!policy || typeof policy !== 'object' || !policy.entry || !Array.isArray(policy.entry.channels) ||
        !policy.entry.case || !Array.isArray(policy.entry.case.resolution)) {
        return ['no reviewed near policy matches this exact case']
    }
    if (!exactKeys(near, ['status', 'policyHash', 'differences']) || near.status !== 'near' ||
        near.policyHash !== policy.sha256 || !Array.isArray(near.differences) || !near.differences.length) {
        return ['near evidence is missing, malformed or stale']
    }
    const allowed = new Map(policy.entry.channels.map(item => [channelKey(item), item]))
    const seen = new Set()
    let total = 0, maximum = 0
    for (const item of near.differences) {
        if (!exactKeys(item, ['x', 'y', 'channel', 'webgl2', 'webgpu', 'difference']) ||
            !Number.isInteger(item.x) || !Number.isInteger(item.y) || !Number.isInteger(item.channel) ||
            !byte(item.webgl2) || !byte(item.webgpu) || item.difference <= 0 ||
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
    const length = policy.entry.case.resolution[0] * policy.entry.case.resolution[1] * 4
    if (parity?.epsilon !== 0 || parity.maxDiff !== maximum || parity.meanDiff !== total / length ||
        parity.mismatchCount !== seen.size || parity.mismatchPercent !== seen.size / length * 100) {
        return ['near channel evidence does not reproduce the actual mismatch metrics']
    }
    return []
}

export function recordNearParityEvidence(webgl, webgpu, parity, policy) {
    if (!policy || typeof policy !== 'object' || !policy.entry || !policy.entry.case ||
        !Array.isArray(policy.entry.case.resolution) || policy.entry.case.resolution.length !== 2) {
        throw new Error('PIXEL PARITY FAILED: no reviewed near policy matches this exact case')
    }
    const [width, height] = policy.entry.case.resolution
    if (!webgl || typeof webgl !== 'object' || !webgpu || typeof webgpu !== 'object' ||
        !webgl.data || !webgpu.data ||
        webgl.width !== width || webgpu.width !== width || webgl.height !== height || webgpu.height !== height ||
        webgl.data.length !== width * height * 4 || webgpu.data.length !== width * height * 4) {
        throw new Error('Near capture dimensions differ from the reviewed case')
    }
    const differences = []
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) for (let channel = 0; channel < 4; channel++) {
        const webgl2 = webgl.data[(y * width + x) * 4 + channel]
        const gpu = webgpu.data[(y * width + x) * 4 + channel]
        if (webgl2 !== gpu) differences.push({ x, y, channel, webgl2, webgpu: gpu, difference: Math.abs(webgl2 - gpu) })
    }
    const near = { status: 'near', policyHash: policy.sha256, differences }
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
    if (!expected || typeof expected !== 'object' || Array.isArray(expected) || !Object.hasOwn(expected, 'effectId')) {
        return ['near evidence belongs to a different or unapproved case']
    }
    const errors = validateParityAttestation(attestation, expected)
    if (!attestation || typeof attestation !== 'object' || Array.isArray(attestation) ||
        !Object.hasOwn(attestation, 'near') || attestation.near === undefined) return errors
    if (!policy || typeof policy !== 'object' || Array.isArray(policy) ||
        policy.effectId !== expected.effectId || !isDeepStrictEqual(policy.entry?.case, expected.parityCase)) {
        return [...errors, 'near evidence belongs to a different or unapproved case']
    }
    const failures = nearErrors(attestation.near, attestation.parity, policy)
    if (failures.length) return [...errors, ...failures]
    return errors.filter(error => !zeroRequirements.has(error))
}
