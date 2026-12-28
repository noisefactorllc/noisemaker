import assert from 'node:assert/strict'
import test from 'node:test'
import { withPageDeadline } from '../scripts/lib/agreement-browser.mjs'
import {
  readNearParityPolicy,
  recordNearParityEvidence,
  validateRecordedParityAttestation,
} from '../scripts/lib/shader-parity-near.mjs'
import { assertNvidiaGpu, launchShaderTestBrowser } from '../scripts/lib/shader-test-browser.mjs'

test('shader-parity-near guards missing policy.entry, null expected, inherited attestation.near, and malformed captures', () => {
  // Missing policy.entry must not throw TypeError on policy?.entry.case
  const errsNoEntry = validateRecordedParityAttestation(
    { near: { status: 'near' } },
    { effectId: 'filter/blur', parityCase: { resolution: [4, 4] } },
    { effectId: 'filter/blur' }
  )
  assert.ok(Array.isArray(errsNoEntry))
  assert.ok(errsNoEntry.some((e) => /different or unapproved case/.test(e)))

  // Null expected must not throw TypeError reading expected.effectId
  const errsNullExpected = validateRecordedParityAttestation(
    { near: { status: 'near' } },
    null,
    { effectId: 'filter/blur', entry: { case: { resolution: [4, 4] }, channels: [] } }
  )
  assert.ok(Array.isArray(errsNullExpected))
  assert.ok(errsNullExpected.some((e) => /different or unapproved case/.test(e)))

  // Inherited attestation.near must be ignored instead of entering near validation
  const inheritedAttestation = Object.create({ near: { status: 'near' } })
  const errsInherited = validateRecordedParityAttestation(
    inheritedAttestation,
    { effectId: 'filter/blur', parityCase: { resolution: [4, 4] } },
    null
  )
  assert.ok(Array.isArray(errsInherited))
  assert.ok(!errsInherited.some((e) => /different or unapproved case/.test(e)))

  // Malformed policy.entry.channels must report an error instead of throwing TypeError
  const errsBadChannels = validateRecordedParityAttestation(
    {
      near: {
        status: 'near',
        policyHash: 'abc',
        differences: [{ x: 0, y: 0, channel: 0, webgl2: 1, webgpu: 0, difference: 1 }],
      },
      parity: { epsilon: 0, maxDiff: 1, meanDiff: 1 / 64, mismatchCount: 1, mismatchPercent: 100 / 64 },
    },
    { effectId: 'filter/blur', parityCase: { resolution: [4, 4] } },
    { effectId: 'filter/blur', sha256: 'abc', entry: { case: { resolution: [4, 4] }, channels: null } }
  )
  assert.ok(errsBadChannels.some((e) => /near evidence is missing, malformed or stale|no reviewed near policy/.test(e)))

  // recordNearParityEvidence rejects null/missing captures and malformed policy.entry
  assert.throws(
    () => recordNearParityEvidence(null, null, {}, { entry: { case: { resolution: [4, 4] } } }),
    /Near capture dimensions/
  )
  assert.throws(
    () => recordNearParityEvidence({ width: 4, height: 4, data: new Uint8Array(64) }, { width: 4, height: 4, data: new Uint8Array(64) }, {}, {}),
    /no reviewed near policy|Near capture dimensions/
  )
})

function makeValidNearFixture() {
  const parityCase = { resolution: [4, 4] }
  const channel = { x: 0, y: 0, channel: 0, maxDiff: 2, webgl2: 102, webgpu: 100 }
  const policy = {
    effectId: 'filter/blur',
    sha256: 'a'.repeat(64),
    entry: { case: parityCase, channels: [channel] },
  }
  const frame = { width: 4, height: 4, nonzeroRgbPixels: 16, nonzeroAlphaPixels: 16, uniqueColors: 2 }
  const expected = {
    effectId: 'filter/blur',
    sourceHash: 'b'.repeat(64),
    caseHash: 'c'.repeat(64),
    resolution: [4, 4],
    epsilon: 0,
    requireColorVariation: true,
    parityCase,
  }
  const attestation = {
    schemaVersion: 2,
    effect: expected.effectId,
    sourceHash: expected.sourceHash,
    caseHash: expected.caseHash,
    resolution: [4, 4],
    frames: { webgl2: frame, webgpu: frame },
    execution: { webgl2TargetPasses: 1, webgpuTargetPasses: 1 },
    parity: {
      epsilon: 0,
      maxDiff: 2,
      meanDiff: 2 / 64,
      mismatchCount: 1,
      mismatchPercent: 100 / 64,
    },
    near: {
      status: 'near',
      policyHash: policy.sha256,
      differences: [{ x: 0, y: 0, channel: 0, webgl2: 102, webgpu: 100, difference: 2 }],
    },
  }
  return { parityCase, policy, expected, attestation }
}

test('shader-parity-near enforces own-property reads, non-empty policyHash, valid resolution, and strict policy channels', () => {
  // Baseline valid fixture passes cleanly
  const base = makeValidNearFixture()
  assert.deepEqual(validateRecordedParityAttestation(base.attestation, base.expected, base.policy), [])

  // Missing policy.sha256 paired with near.policyHash === undefined must NOT pass
  {
    const { attestation, expected, policy } = makeValidNearFixture()
    delete policy.sha256
    attestation.near.policyHash = undefined
    const errs = validateRecordedParityAttestation(attestation, expected, policy)
    assert.ok(errs.some((e) => /no reviewed near policy|near evidence is missing/.test(e)))
  }

  // Blank or inherited policy.sha256 must NOT pass
  {
    const { attestation, expected, policy } = makeValidNearFixture()
    policy.sha256 = '   '
    attestation.near.policyHash = '   '
    assert.notDeepEqual(validateRecordedParityAttestation(attestation, expected, policy), [])
  }
  {
    const { attestation, expected, policy } = makeValidNearFixture()
    const inheritedShaPolicy = Object.assign(Object.create({ sha256: policy.sha256 }), {
      effectId: policy.effectId,
      entry: policy.entry,
    })
    assert.notDeepEqual(validateRecordedParityAttestation(attestation, expected, inheritedShaPolicy), [])
  }

  // Inherited policy.effectId, policy.entry, policy.entry.case, or expected.parityCase must NOT pass
  {
    const { attestation, expected, policy } = makeValidNearFixture()
    const inheritedPolicy = Object.create(policy)
    const errs = validateRecordedParityAttestation(attestation, expected, inheritedPolicy)
    assert.ok(errs.some((e) => /different or unapproved case/.test(e)))
  }
  {
    const { attestation, expected, policy } = makeValidNearFixture()
    const inheritedEntryPolicy = Object.assign(Object.create({ entry: policy.entry }), {
      effectId: policy.effectId,
      sha256: policy.sha256,
    })
    const errs = validateRecordedParityAttestation(attestation, expected, inheritedEntryPolicy)
    assert.ok(errs.some((e) => /different or unapproved case/.test(e)))
  }
  {
    const { attestation, expected, policy } = makeValidNearFixture()
    const missingCaseExpected = { ...expected }
    delete missingCaseExpected.parityCase
    const missingCasePolicy = {
      effectId: policy.effectId,
      sha256: policy.sha256,
      entry: { channels: policy.entry.channels },
    }
    const errs = validateRecordedParityAttestation(attestation, missingCaseExpected, missingCasePolicy)
    assert.ok(errs.some((e) => /different or unapproved case/.test(e)))
  }
  {
    const { attestation, expected, policy } = makeValidNearFixture()
    const inheritedParityCaseExpected = Object.assign(Object.create({ parityCase: expected.parityCase }), expected)
    delete inheritedParityCaseExpected.parityCase
    const errs = validateRecordedParityAttestation(attestation, inheritedParityCaseExpected, policy)
    assert.ok(errs.some((e) => /different or unapproved case/.test(e)))
  }

  // Inherited attestation.parity must NOT satisfy near metrics
  {
    const { attestation, expected, policy } = makeValidNearFixture()
    const inheritedParity = Object.assign(Object.create({ parity: attestation.parity }), attestation)
    delete inheritedParity.parity
    const errs = validateRecordedParityAttestation(inheritedParity, expected, policy)
    assert.ok(errs.some((e) => /does not reproduce the actual mismatch metrics/.test(e)))
  }

  // Inherited fields inside attestation.parity must NOT satisfy near metrics
  {
    const { attestation, expected, policy } = makeValidNearFixture()
    attestation.parity = Object.create(attestation.parity)
    const errs = validateRecordedParityAttestation(attestation, expected, policy)
    assert.ok(errs.some((e) => /does not reproduce the actual mismatch metrics/.test(e)))
  }

  // Non-positive, wrong-length, or sparse policy resolution must NOT divide by zero or accept Infinity metrics
  for (const badResolution of [[0, 4], [-4, 4], [4, 4, 4], [4.5, 4], new Array(2)]) {
    const { attestation, expected, policy } = makeValidNearFixture()
    policy.entry.case = { resolution: badResolution }
    expected.parityCase = { resolution: badResolution }
    attestation.parity.meanDiff = Number.POSITIVE_INFINITY
    attestation.parity.mismatchPercent = Number.POSITIVE_INFINITY
    const errs = validateRecordedParityAttestation(attestation, expected, policy)
    assert.ok(errs.some((e) => /no reviewed near policy/.test(e)))
  }

  // Sparse, null, out-of-bounds, or malformed policy.entry.channels must return errors instead of throwing TypeError
  const sparseChannels = new Array(1)
  for (const badChannels of [
    sparseChannels,
    [null],
    [{ x: 0, y: 0, channel: 0 }],
    [{ x: 99, y: 0, channel: 0, maxDiff: 2, webgl2: 102, webgpu: 100 }],
    [
      { x: 0, y: 0, channel: 0, maxDiff: 2, webgl2: 102, webgpu: 100 },
      { x: 0, y: 0, channel: 0, maxDiff: 2, webgl2: 102, webgpu: 100 },
    ],
  ]) {
    const { attestation, expected, policy } = makeValidNearFixture()
    policy.entry.channels = badChannels
    const errs = validateRecordedParityAttestation(attestation, expected, policy)
    assert.ok(Array.isArray(errs))
    assert.ok(errs.some((e) => /no reviewed near policy/.test(e)))
  }

  // Non-string or blank expected.effectId rejected
  for (const badEffectId of [undefined, null, '', '   ', 123]) {
    const { attestation, expected, policy } = makeValidNearFixture()
    expected.effectId = badEffectId
    const errs = validateRecordedParityAttestation(attestation, expected, policy)
    assert.ok(errs.some((e) => /different or unapproved case/.test(e)))
  }

  // Sparse hole or out-of-bounds coordinate in near.differences rejected cleanly
  {
    const { attestation, expected, policy } = makeValidNearFixture()
    attestation.near.differences = new Array(1)
    const errs = validateRecordedParityAttestation(attestation, expected, policy)
    assert.ok(errs.some((e) => /invalid near channel evidence/.test(e)))
  }
  {
    const { attestation, expected, policy } = makeValidNearFixture()
    attestation.near.differences = [{ x: 4, y: 0, channel: 0, webgl2: 102, webgpu: 100, difference: 2 }]
    const errs = validateRecordedParityAttestation(attestation, expected, policy)
    assert.ok(errs.some((e) => /invalid near channel evidence/.test(e)))
  }

  // Byte-exact attestation without near still passes even when expected omits parityCase
  {
    const { attestation, expected } = makeValidNearFixture()
    delete attestation.near
    attestation.parity = { epsilon: 0, maxDiff: 0, meanDiff: 0, mismatchCount: 0, mismatchPercent: 0 }
    delete expected.parityCase
    assert.deepEqual(validateRecordedParityAttestation(attestation, expected, null), [])
  }
})

test('shader-parity-near recordNearParityEvidence guards resolution, inherited captures, non-byte and sparse pixel buffers, and readNearParityPolicy repoRoot', () => {
  const { policy, attestation } = makeValidNearFixture()
  const makeFrame = (pixel0) => {
    const data = new Uint8Array(64).fill(100)
    data[0] = pixel0
    return { width: 4, height: 4, data }
  }

  // Baseline valid capture succeeds (Uint8Array and Uint8ClampedArray)
  const recorded = recordNearParityEvidence(makeFrame(102), makeFrame(100), attestation.parity, policy)
  assert.equal(recorded.status, 'near')
  assert.equal(recorded.differences.length, 1)

  const clampedGl = new Uint8ClampedArray(64).fill(100)
  clampedGl[0] = 102
  const clampedGpu = new Uint8ClampedArray(64).fill(100)
  assert.equal(
    recordNearParityEvidence({ width: 4, height: 4, data: clampedGl }, { width: 4, height: 4, data: clampedGpu }, attestation.parity, policy).status,
    'near'
  )

  // Inherited policy.entry or policy.sha256 rejected
  assert.throws(
    () => recordNearParityEvidence(makeFrame(102), makeFrame(100), attestation.parity, Object.create(policy)),
    /no reviewed near policy/
  )
  const inheritedShaPolicy = Object.assign(Object.create({ sha256: policy.sha256 }), {
    effectId: policy.effectId,
    entry: policy.entry,
  })
  assert.throws(
    () => recordNearParityEvidence(makeFrame(102), makeFrame(100), attestation.parity, inheritedShaPolicy),
    /no reviewed near policy/
  )

  // Non-positive or malformed resolution rejected cleanly
  for (const badResolution of [[0, 0], [-1, 4], [4, 4.5], new Array(2)]) {
    const badPolicy = {
      effectId: policy.effectId,
      sha256: policy.sha256,
      entry: { case: { resolution: badResolution }, channels: policy.entry.channels },
    }
    assert.throws(
      () => recordNearParityEvidence({ width: 0, height: 0, data: new Uint8Array(0) }, { width: 0, height: 0, data: new Uint8Array(0) }, attestation.parity, badPolicy),
      /no reviewed near policy/
    )
  }

  // Inherited capture fields or non-byte typed array rejected
  const inheritedCapture = Object.create(makeFrame(102))
  assert.throws(
    () => recordNearParityEvidence(inheritedCapture, makeFrame(100), attestation.parity, policy),
    /Near capture dimensions/
  )
  assert.throws(
    () => recordNearParityEvidence({ width: 4, height: 4, data: new Int32Array(64) }, makeFrame(100), attestation.parity, policy),
    /Near capture dimensions/
  )

  // Equal sparse holes or equal non-byte values in plain Array buffers must NOT silently pass
  const sparseGl = new Array(64).fill(100)
  const sparseGpu = new Array(64).fill(100)
  sparseGl[0] = 102
  sparseGpu[0] = 100
  delete sparseGl[4]
  delete sparseGpu[4]
  assert.throws(
    () => recordNearParityEvidence({ width: 4, height: 4, data: sparseGl }, { width: 4, height: 4, data: sparseGpu }, attestation.parity, policy),
    /dense byte values/
  )

  const nonByteGl = new Array(64).fill(100)
  const nonByteGpu = new Array(64).fill(100)
  nonByteGl[0] = 102
  nonByteGpu[0] = 100
  nonByteGl[8] = 300
  nonByteGpu[8] = 300
  assert.throws(
    () => recordNearParityEvidence({ width: 4, height: 4, data: nonByteGl }, { width: 4, height: 4, data: nonByteGpu }, attestation.parity, policy),
    /dense byte values/
  )

  // readNearParityPolicy rejects invalid repoRoot cleanly
  for (const badRoot of [null, undefined, '', '   ', 42]) {
    assert.throws(() => readNearParityPolicy(badRoot, 'filter/rotate', {}), /Invalid repository root/)
  }
})

test('shader-test-browser reports a hardware mismatch even when identity cannot be serialized', () => {
  const circular = {}
  circular.self = circular
  for (const identity of [circular, { webgpu: { vendor: 1n } }]) {
    assert.throws(() => assertNvidiaGpu(identity), /NVIDIA hardware required/)
  }
})

test('shader-test-browser assertNvidiaGpu enforces own non-array identity fields and launchShaderTestBrowser guards null options', async () => {
  // Null / non-object / array identities must throw clean Error instead of TypeError
  for (const bad of [null, undefined, 'nvidia', [], { webgl2: 'NVIDIA RTX', webgpu: null }]) {
    assert.throws(() => assertNvidiaGpu(bad), /NVIDIA hardware required/)
  }

  // Prototype-inherited GPU identity must NOT spoof NVIDIA hardware
  const spoofedIdentity = Object.create({
    webgl2: 'NVIDIA GeForce RTX 4090',
    webgpu: { vendor: 'nvidia', architecture: 'ada', device: 'rtx', description: 'gpu', fallback: false },
  })
  assert.throws(() => assertNvidiaGpu(spoofedIdentity), /NVIDIA hardware required/)

  const spoofedGpu = {
    webgl2: 'NVIDIA GeForce RTX 4090',
    webgpu: Object.create({ vendor: 'nvidia', fallback: false }),
  }
  assert.throws(() => assertNvidiaGpu(spoofedGpu), /NVIDIA hardware required/)

  // Valid own hardware identity still passes
  assert.doesNotThrow(() => assertNvidiaGpu({
    webgl2: 'ANGLE (NVIDIA, Vulkan 1.3.0 (NVIDIA GeForce RTX 3060 Ti))',
    webgpu: { vendor: 'nvidia', architecture: 'ampere', device: '3060ti', description: '', fallback: false },
  }))

  // Array webgpu field rejected
  assert.throws(() => assertNvidiaGpu({
    webgl2: 'NVIDIA GeForce RTX 4090',
    webgpu: Object.assign([], { vendor: 'nvidia', fallback: false }),
  }), /NVIDIA hardware required/)

  // launchShaderTestBrowser(null) must not throw TypeError reading timeout on null
  const prevMode = process.env.NOISEMAKER_TEST_GPU
  process.env.NOISEMAKER_TEST_GPU = 'invalid'
  try {
    await assert.rejects(() => launchShaderTestBrowser(null), /NOISEMAKER_TEST_GPU must be nvidia or unset/)
  } finally {
    if (prevMode === undefined) delete process.env.NOISEMAKER_TEST_GPU
    else process.env.NOISEMAKER_TEST_GPU = prevMode
  }
})

test('agreement-browser withPageDeadline rejects non-function operation and non-positive/non-finite timeoutMs', async () => {
  await assert.rejects(() => withPageDeadline({}, 'not-a-fn', 100), TypeError)
  for (const bad of [0, -10, Number.NaN, Number.POSITIVE_INFINITY, '100']) {
    await assert.rejects(() => withPageDeadline({}, async () => 1, bad), RangeError)
  }

  // On timeout with malformed page (no close), rejects with deadline error instead of crashing in finally
  await assert.rejects(
    () => withPageDeadline(null, () => new Promise(() => {}), 20),
    /Browser operation exceeded its deadline/
  )

  // Normal async operation resolves cleanly
  const value = await withPageDeadline({ close: async () => {} }, async () => 42, 500)
  assert.equal(value, 42)
})
