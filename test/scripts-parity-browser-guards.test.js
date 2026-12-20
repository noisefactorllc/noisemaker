import assert from 'node:assert/strict'
import test from 'node:test'
import { withPageDeadline } from '../scripts/lib/agreement-browser.mjs'
import { recordNearParityEvidence, validateRecordedParityAttestation } from '../scripts/lib/shader-parity-near.mjs'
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
