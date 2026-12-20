import assert from 'node:assert/strict'
import test from 'node:test'
import {
  PARITY_ATTESTATION_SCHEMA_VERSION,
  paritySourceFiles,
  timelineTimes,
  validateFrameEvidence,
  validateParityAttestation,
  validateParityCase,
  validateWgslTextureBindings,
} from '../scripts/lib/shader-parity-attestation.mjs'

function withProto(proto) {
  return Object.create(proto)
}

function sparseArray(length, entries) {
  const arr = new Array(length)
  for (const [index, value] of Object.entries(entries)) {
    arr[Number(index)] = value
  }
  return arr
}

test('validateParityCase rejects inherited fields and sparse arrays', () => {
  const inheritedCase = withProto({
    schemaVersion: 1,
    effects: ['filter/blur'],
    dsl: 'search filter\nblur().write(o0)\nrender(o0)\n',
    surface: 'o0',
    resolution: [64, 64],
    epsilon: 0,
    requireColorVariation: true,
    settleMs: 0,
    tiles: withProto({ size: [32, 32], renderScale: 1 }),
    timeline: withProto({ loopSeconds: 10, frames: [0, 1] }),
    control: 'search filter\nrender(o0)\n',
  })
  const errors = validateParityCase(inheritedCase, 'filter/blur')
  assert.ok(errors.some((e) => e.includes('schemaVersion')))
  assert.ok(errors.some((e) => e.includes('effects')))
  assert.ok(errors.some((e) => e.includes('DSL')))
  assert.ok(errors.some((e) => e.includes('surface')))
  assert.ok(errors.some((e) => e.includes('resolution')))
  assert.ok(errors.some((e) => e.includes('epsilon')))
  assert.ok(errors.some((e) => e.includes('color variation')))

  const sparseRes = sparseArray(2, { 0: 64 })
  const sparseData = new Array(4)
  sparseData[0] = 255
  const sparseMidi = sparseArray(3, { 0: 0x90, 2: 127 })
  const sparseFrames = sparseArray(3, { 0: 0, 2: 2 })
  const sparseErrors = validateParityCase({
    schemaVersion: 1,
    effects: ['filter/blur'],
    dsl: 'search filter\nblur().write(o0)\nrender(o0)\n',
    surface: 'o0',
    resolution: sparseRes,
    epsilon: 0,
    requireColorVariation: true,
    textureInputs: [{ effect: 'filter/blur', uniform: 'tex', width: 1, height: 1, data: sparseData }],
    timeline: { frames: sparseFrames },
    midiMessages: [{ afterFrame: 0, data: sparseMidi }],
    control: 'search filter\nrender(o0)\n',
  }, 'filter/blur')
  assert.ok(sparseErrors.some((e) => e.includes('resolution')))
  assert.ok(sparseErrors.some((e) => e.includes('texture input')))
  assert.ok(sparseErrors.some((e) => e.includes('timeline frames')))
  assert.ok(sparseErrors.some((e) => e.includes('MIDI message')))

  const symbolCase = {
    schemaVersion: 1,
    effects: ['filter/blur'],
    dsl: Symbol('bad'),
    surface: 'o0',
    resolution: [64, 64],
    epsilon: 0,
    requireColorVariation: true,
    control: 'render(o0)',
  }
  assert.doesNotThrow(() => validateParityCase(symbolCase, 'filter/blur'))
})

test('validateParityAttestation rejects inherited fields, sparse arrays, and formats Symbol safely', () => {
  const validFrame = {
    width: 16,
    height: 16,
    nonzeroRgbPixels: 10,
    nonzeroAlphaPixels: 10,
    uniqueColors: 2,
  }
  const inheritedAttestation = withProto({
    schemaVersion: PARITY_ATTESTATION_SCHEMA_VERSION,
    effect: 'filter/blur',
    sourceHash: 'abc',
    caseHash: 'def',
    resolution: [16, 16],
    frames: withProto({ webgl2: withProto(validFrame), webgpu: withProto(validFrame) }),
    execution: withProto({ webgl2TargetPasses: 1, webgpuTargetPasses: 1 }),
    parity: withProto({ epsilon: 0, maxDiff: 0, meanDiff: 0, mismatchCount: 0, mismatchPercent: 0 }),
  })
  const expected = {
    effectId: 'filter/blur',
    sourceHash: 'abc',
    caseHash: 'def',
    resolution: [16, 16],
    epsilon: 0,
    requireColorVariation: true,
  }
  const errors = validateParityAttestation(inheritedAttestation, expected)
  assert.ok(errors.some((e) => e.includes('schema version')))
  assert.ok(errors.some((e) => e.includes('effect is')))
  assert.ok(errors.some((e) => e.includes('source hash')))
  assert.ok(errors.some((e) => e.includes('parity case hash')))

  const symbolErrors = validateParityAttestation({
    schemaVersion: Symbol('v'),
    effect: Object.create(null),
    sourceHash: 'x',
    caseHash: 'y',
  }, expected)
  assert.ok(symbolErrors.some((e) => e.includes('Symbol(v)')))
  assert.ok(symbolErrors.some((e) => e.includes('[object Object]')))

  const sparseTimelineErrors = validateParityAttestation({
    schemaVersion: PARITY_ATTESTATION_SCHEMA_VERSION,
    effect: 'filter/blur',
    sourceHash: 'abc',
    caseHash: 'def',
    resolution: [16, 16],
    frames: { webgl2: validFrame, webgpu: validFrame },
    execution: { webgl2TargetPasses: 1, webgpuTargetPasses: 1 },
    parity: { epsilon: 0, maxDiff: 0, meanDiff: 0, mismatchCount: 0, mismatchPercent: 0 },
    timeline: { frames: sparseArray(2, { 0: 0 }), loopSeconds: 10 },
    control: { differs: { webgl2: true, webgpu: true }, targetPasses: { webgl2: 1, webgpu: 1 } },
  }, {
    ...expected,
    timeline: { frames: [0, 1], loopSeconds: 10 },
    control: 'render(o0)',
  })
  assert.ok(sparseTimelineErrors.some((e) => e.includes('timeline evidence frames')))

  const sparseResErrors = validateParityAttestation({
    schemaVersion: PARITY_ATTESTATION_SCHEMA_VERSION,
    effect: 'filter/blur',
    sourceHash: 'abc',
    caseHash: 'def',
    resolution: sparseArray(2, { 0: 16 }),
    frames: { webgl2: validFrame, webgpu: validFrame },
    execution: { webgl2TargetPasses: 1, webgpuTargetPasses: 1 },
    parity: { epsilon: 0, maxDiff: 0, meanDiff: 0, mismatchCount: 0, mismatchPercent: 0 },
  }, expected)
  assert.ok(sparseResErrors.some((e) => e.includes('resolution')))
})

test('validateFrameEvidence, validateWgslTextureBindings, paritySourceFiles, and timelineTimes guard own properties', () => {
  const frameProto = { webgl2: { nonzeroRgbPixels: 1, nonzeroAlphaPixels: 1, uniqueColors: 2 } }
  const frameErrors = validateFrameEvidence(withProto(frameProto), true)
  assert.ok(frameErrors.some((e) => e.includes('WebGL2 frame evidence is missing')))
  assert.ok(frameErrors.some((e) => e.includes('WebGPU frame evidence is missing')))

  const sparsePasses = sparseArray(2, { 1: { program: 'missing' } })
  assert.deepEqual(validateWgslTextureBindings(process.cwd(), 'filter/blur', { passes: sparsePasses }), [])
  assert.deepEqual(validateWgslTextureBindings(process.cwd(), 'filter/blur', withProto({ passes: [{ program: 'missing' }] })), [])

  assert.throws(() => paritySourceFiles(process.cwd(), withProto({ effects: ['filter/blur'] })), /at least one effect/)
  assert.throws(() => timelineTimes(withProto({ frames: [0, 1], loopSeconds: 10 })), /frames/)
})
