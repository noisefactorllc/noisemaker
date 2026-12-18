import test from 'node:test'
import assert from 'node:assert/strict'

import { basic, multires } from '../../js/noisemaker/generators.js'
import { Effect } from '../../js/noisemaker/composer.js'
import { EFFECTS } from '../../js/noisemaker/effectsRegistry.js'

test('generators.js bounds runaway dynamic frequency closures and deeply nested frequency containers', async () => {
  let calls = 0
  const runaway = () => {
    calls += 1
    if (calls > 200) {
      throw new Error('tripwire: runaway closure exceeded 200 iterations')
    }
    return () => runaway()
  }

  await assert.rejects(
    async () => await multires([runaway, 2], [4, 4, 3], { seed: 1 }),
    (err) => err instanceof Error && /maximum resolution depth/i.test(err.message),
  )
  assert.ok(calls <= 70, `expected bounded closure calls <= 70, got ${calls}`)

  calls = 0
  await assert.rejects(
    async () => await multires([{ y: runaway, x: 2 }, 2], [4, 4, 3], { seed: 1 }),
    (err) => err instanceof Error && /maximum resolution depth/i.test(err.message),
  )
  assert.ok(calls <= 70, `expected bounded nested closure calls <= 70, got ${calls}`)

  let deepObj = { y: 2 }
  for (let i = 0; i < 600; i += 1) {
    deepObj = { nested: deepObj }
  }
  await assert.rejects(
    async () => await multires([deepObj, 2], [4, 4, 3], { seed: 1 }),
    (err) =>
      err instanceof RangeError &&
      /maximum depth/i.test(err.message) &&
      !/Maximum call stack size exceeded/i.test(err.message),
  )

  let deepArr = [2]
  for (let i = 0; i < 600; i += 1) {
    deepArr = [deepArr]
  }
  await assert.rejects(
    async () => await multires([deepArr, 2], [4, 4, 3], { seed: 1 }),
    (err) =>
      err instanceof RangeError &&
      /maximum depth/i.test(err.message) &&
      !/Maximum call stack size exceeded/i.test(err.message),
  )

  const ok = await multires([() => () => 2, () => 2], [4, 4, 3], { seed: 1 })
  assert.deepEqual(ok.shape, [4, 4, 3])
  const okData = await ok.read()
  assert.ok(okData.every((v) => Number.isFinite(v)))
})

test('generators.js guards octave effect cyclic/deep array params, __paramNames metadata, __proto__ keys, and displacement', async () => {
  const cyc = []
  cyc.push(cyc)
  const cyclicEffect = async (t) => t
  cyclicEffect.__effectName = 'refract'
  cyclicEffect.__paramNames = ['displacement', 'extra']
  cyclicEffect.__params = { displacement: 0.25, extra: cyc }

  await assert.rejects(
    async () => await basic(2, [4, 4, 3], { seed: 1, octaveEffects: [cyclicEffect] }),
    (err) =>
      err instanceof Error &&
      /Cycle detected/i.test(err.message) &&
      !/Maximum call stack size exceeded/i.test(err.message),
  )

  let deepArr = [1]
  for (let i = 0; i < 600; i += 1) {
    deepArr = [deepArr]
  }
  const deepEffect = async (t) => t
  deepEffect.__effectName = 'refract'
  deepEffect.__paramNames = ['displacement', 'extra']
  deepEffect.__params = { displacement: 0.25, extra: deepArr }

  await assert.rejects(
    async () => await basic(2, [4, 4, 3], { seed: 1, octaveEffects: [deepEffect] }),
    (err) =>
      err instanceof RangeError &&
      /maximum depth/i.test(err.message) &&
      !/Maximum call stack size exceeded/i.test(err.message),
  )

  for (const badNames of ['not-an-array', null, 42, {}]) {
    const badMetaEffect = async (t) => t
    badMetaEffect.__effectName = 'refract'
    badMetaEffect.__paramNames = badNames
    badMetaEffect.__params = { displacement: 0.25 }

    await assert.rejects(
      async () => await basic(2, [4, 4, 3], { seed: 1, octaveEffects: [badMetaEffect] }),
      (err) => err instanceof TypeError && /__paramNames/i.test(err.message),
    )
  }

  for (const badDisp of [Symbol('d'), NaN, Infinity, -Infinity, '0.25', null, undefined]) {
    const badDispEffect = async (t) => t
    badDispEffect.__effectName = 'refract'
    badDispEffect.__paramNames = ['displacement']
    badDispEffect.__params = { displacement: badDisp }

    await assert.rejects(
      async () => await basic(2, [4, 4, 3], { seed: 1, octaveEffects: [badDispEffect] }),
      (err) => err instanceof RangeError && /displacement must be a finite number/i.test(err.message),
    )
  }

  const overflowDispEffect = async (t) => t
  overflowDispEffect.__effectName = 'refract'
  overflowDispEffect.__paramNames = ['displacement']
  overflowDispEffect.__params = { displacement: 1e308 }

  await assert.rejects(
    async () => await basic(2, [4, 4, 3], { seed: 1, octave: -10, octaveEffects: [overflowDispEffect] }),
    (err) => err instanceof RangeError && /scaled displacement is not finite/i.test(err.message),
  )

  // Verify __proto__ parameter names do not pollute Object.prototype and shared DAG arrays succeed.
  let capturedArgs = null
  const testEffectName = '__gap571_proto_dag_probe__'
  EFFECTS[testEffectName] = {
    func: async (tensor, _shape, _time, _speed, ...args) => {
      capturedArgs = args
      return tensor
    },
  }
  try {
    const shared = [1, 2]
    const probeEffect = async (t) => t
    probeEffect.__effectName = testEffectName
    probeEffect.__paramNames = ['__proto__', 'displacement', 'dag']
    probeEffect.__params = {
      ['__proto__']: { pollutedByGap571: true },
      displacement: 1.0,
      dag: [shared, shared],
    }

    const out = await basic(2, [4, 4, 3], { seed: 1, octave: 2, octaveEffects: [probeEffect] })
    assert.deepEqual(out.shape, [4, 4, 3])
    assert.equal(Object.prototype.pollutedByGap571, undefined)
    assert.deepEqual(capturedArgs[0], { pollutedByGap571: true })
    assert.equal(capturedArgs[1], 0.25)
    assert.deepEqual(capturedArgs[2], [[1, 2], [1, 2]])
  } finally {
    delete EFFECTS[testEffectName]
  }

  // Valid octave refract effect with numeric displacement still succeeds.
  const validRefract = Effect('refract', { displacement: 0.25 })
  const rendered = await multires(2, [4, 4, 3], {
    seed: 1,
    octaves: 2,
    octaveEffects: [validRefract],
  })
  assert.deepEqual(rendered.shape, [4, 4, 3])
  const data = await rendered.read()
  assert.ok(data.every((v) => Number.isFinite(v)))
})
