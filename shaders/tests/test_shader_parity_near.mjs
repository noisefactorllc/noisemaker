import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { readNearParityPolicy, recordNearParityEvidence, validateRecordedParityAttestation } from '../../scripts/lib/shader-parity-near.mjs'
import { comparePixelFrames } from '../../scripts/lib/shader-parity-attestation.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const rotate = JSON.parse(fs.readFileSync(path.join(root, 'shaders/effects/filter/rotate/parity-case.json')))
// Actual captured differences, independently retained from the root-cause run.
const measured45 = [[53, 10, [38, 160, 73], [17, 245, 42]], [51, 12, [4, 147, 103], [9, 142, 104]],
    [49, 14, [84, 109, 149], [19, 47, 69]], [48, 15, [108, 99, 159], [13, 44, 135]],
    [47, 16, [69, 97, 150], [202, 90, 180]], [46, 17, [147, 134, 221], [198, 126, 224]],
    [44, 19, [231, 139, 218], [228, 167, 219]]]
const measured135 = [[35, 35, [88, 124, 233], [123, 60, 224]]]
const differences = rows => rows.flatMap(([x, y, gl, gpu]) => gl.map((webgl2, channel) => ({
    x, y, channel, webgl2, webgpu: gpu[channel], difference: Math.abs(webgl2 - gpu[channel]),
})))
const summarize = entries => ({ epsilon: 0, maxDiff: Math.max(0, ...entries.map(item => item.difference)),
    meanDiff: entries.reduce((sum, item) => sum + item.difference, 0) / 16384,
    mismatchCount: entries.length, mismatchPercent: entries.length / 16384 * 100 })

function fixture(angle = 45) {
    const parityCase = structuredClone(rotate)
    if (angle === 135) parityCase.dsl = parityCase.dsl.replace('.rotate(wrap: repeat)', '.rotate(rotation: 135, wrap: repeat)')
    const policy = readNearParityPolicy(root, 'filter/rotate', parityCase)
    const entries = differences(angle === 45 ? measured45 : measured135)
    const frame = { width: 64, height: 64, nonzeroRgbPixels: 4096, nonzeroAlphaPixels: 4096, uniqueColors: 100 }
    const expected = { effectId: 'filter/rotate', sourceHash: 'a'.repeat(64), caseHash: 'b'.repeat(64),
        resolution: [64, 64], epsilon: 0, requireColorVariation: true, parityCase }
    const attestation = { schemaVersion: 2, effect: expected.effectId, sourceHash: expected.sourceHash,
        caseHash: expected.caseHash, resolution: [64, 64], frames: { webgl2: frame, webgpu: frame },
        execution: { webgl2TargetPasses: 1, webgpuTargetPasses: 1 }, parity: summarize(entries),
        near: { status: 'near', policyHash: policy.sha256, differences: entries } }
    return { parityCase, policy, expected, attestation }
}

for (const angle of [45, 135]) test(`approved ${angle}-degree differences retain nonzero metrics and validate as near`, () => {
    const { attestation, expected, policy } = fixture(angle)
    const before = structuredClone(attestation)
    assert.deepEqual(validateRecordedParityAttestation(attestation, expected, policy), [])
    assert.deepEqual(attestation, before)
    assert.equal(attestation.parity.mismatchCount, angle === 45 ? 21 : 3)
})

for (const [name, mutate] of [
    ['extra pixel', entries => entries.push({ x: 0, y: 1, channel: 0, webgl2: 1, webgpu: 0, difference: 1 })],
    ['larger difference', entries => { entries[0].webgl2++; entries[0].difference++ }],
    ['unlisted alpha channel', entries => entries.push({ x: 53, y: 10, channel: 3, webgl2: 255, webgpu: 254, difference: 1 })],
    ['duplicate channel', entries => entries.push({ ...entries[0] })],
    ['negative difference', entries => { entries[0].difference = -1 }],
    ['different bytes with the same difference', entries => { entries[0].webgl2++; entries[0].webgpu++ }],
]) test(`${name} fails the near gate`, () => {
    const { attestation, expected, policy } = fixture()
    mutate(attestation.near.differences)
    attestation.parity = summarize(attestation.near.differences)
    assert.notDeepEqual(validateRecordedParityAttestation(attestation, expected, policy), [])
})

test('a different case and a case without a policy stay strict', () => {
    const { attestation, expected, parityCase } = fixture()
    parityCase.dsl = parityCase.dsl.replace('seed: 1', 'seed: 2')
    const policy = readNearParityPolicy(root, 'filter/rotate', parityCase)
    assert.equal(policy, null)
    assert.notDeepEqual(validateRecordedParityAttestation(attestation, expected, policy), [])
    assert.equal(readNearParityPolicy(root, 'filter/invert', parityCase), null)
    const borrowed = fixture().policy
    assert.notDeepEqual(validateRecordedParityAttestation(attestation, expected, borrowed), [])
})

test('near metadata cannot override structural failure or forged metrics', () => {
    for (const mutate of [a => { a.frames.webgl2.width = 32 }, a => { a.parity.meanDiff = 0 },
        a => { a.near.policyHash = 'c'.repeat(64) }, a => { a.execution.webgpuTargetPasses = 0 }]) {
        const { attestation, expected, policy } = fixture()
        mutate(attestation)
        assert.notDeepEqual(validateRecordedParityAttestation(attestation, expected, policy), [])
    }
})

test('byte-exact evidence remains valid without a near exception', () => {
    const { attestation, expected } = fixture()
    attestation.parity = summarize([])
    delete attestation.near
    assert.deepEqual(validateRecordedParityAttestation(attestation, expected, null), [])
})

test('capture checks every actual channel with the backend row orientation', () => {
    const { policy, expected } = fixture()
    const webgl = { width: 64, height: 64, data: new Uint8Array(16384).fill(100) }
    const webgpu = { width: 64, height: 64, data: new Uint8Array(16384).fill(100) }
    for (const item of differences(measured45)) {
        webgl.data[(item.y * 64 + item.x) * 4 + item.channel] = item.webgl2
        webgpu.data[(item.y * 64 + item.x) * 4 + item.channel] = item.webgpu
    }
    const parity = comparePixelFrames(webgl, webgpu)
    const near = recordNearParityEvidence(webgl, webgpu, parity, policy)
    assert.equal(parity.mismatchCount, 21)
    assert.equal(parity.maxDiff, 133)
    assert.equal(parity.meanDiff, 0.04840087890625)
    assert.deepEqual(near.differences, differences(measured45))
    const { attestation } = fixture()
    Object.assign(attestation, { parity, near })
    assert.deepEqual(validateRecordedParityAttestation(attestation, expected, policy), [])
    webgl.data[(1 * 64) * 4]++
    assert.throws(() => recordNearParityEvidence(webgl, webgpu, comparePixelFrames(webgl, webgpu), policy), /outside/)
})

test('readNearParityPolicy rejects NUL bytes in repoRoot and directory-backed parity-near.json', () => {
    assert.throws(() => readNearParityPolicy('/tmp/repo\0bad', 'filter/rotate', rotate), /Invalid repository root/)

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-near-dir-'))
    try {
        const dirPolicy = path.join(tmp, 'shaders/effects/filter/rotate/parity-near.json')
        fs.mkdirSync(dirPolicy, { recursive: true })
        assert.throws(() => readNearParityPolicy(tmp, 'filter/rotate', rotate), /not a regular file/i)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})
