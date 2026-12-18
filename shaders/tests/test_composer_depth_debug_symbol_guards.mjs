import test from 'node:test'
import assert from 'node:assert/strict'

import { Preset, Effect, gatherStageSnapshots } from '../../js/noisemaker/composer.js'
import { Tensor } from '../../js/noisemaker/tensor.js'

test('composer.js bounds runaway closures, deep containers, deep layers, and deep ancestor chains', async () => {
  let calls = 0
  const runaway = () => {
    calls += 1
    if (calls > 200) {
      throw new Error('tripwire: runaway closure exceeded 200 calls')
    }
    return () => runaway()
  }

  assert.throws(
    () =>
      new Preset('p', {
        p: {
          settings: () => ({ x: runaway }),
          generator: (s) => {
            void s.x
            return { freq: 2 }
          },
        },
      }),
    (err) => err instanceof Error && /maximum resolution depth/i.test(err.message),
  )
  assert.ok(calls <= 70, `expected bounded settings closure calls <= 70, got ${calls}`)

  calls = 0
  const warpEffect = Effect('warp', { freq: runaway })
  const dummyTensor = Tensor.fromArray(null, new Float32Array(12), [2, 2, 3])
  await assert.rejects(
    async () => await warpEffect(dummyTensor, [2, 2, 3], 0, 1, {}),
    (err) => err instanceof Error && /maximum resolution depth/i.test(err.message),
  )
  assert.ok(calls <= 70, `expected bounded Effect closure calls <= 70, got ${calls}`)

  let deepObj = 1
  for (let i = 0; i < 600; i += 1) {
    deepObj = { a: deepObj }
  }
  assert.throws(
    () =>
      new Preset('p', {
        p: {
          settings: () => ({ x: deepObj }),
          generator: (s) => {
            void s.x
            return { freq: 2 }
          },
        },
      }),
    (err) =>
      err instanceof RangeError &&
      /maximum depth/i.test(err.message) &&
      !/Maximum call stack size exceeded/i.test(err.message),
  )

  let deepLayers = ['base']
  for (let i = 0; i < 600; i += 1) {
    deepLayers = [deepLayers]
  }
  assert.throws(
    () =>
      new Preset('p', {
        base: { generator: () => ({ freq: 2 }) },
        p: { layers: deepLayers },
      }),
    (err) =>
      err instanceof RangeError &&
      /maximum depth/i.test(err.message) &&
      !/Maximum call stack size exceeded/i.test(err.message),
  )

  const deepChain = {}
  for (let i = 0; i < 300; i += 1) {
    deepChain[`p${i}`] =
      i === 299 ? { generator: () => ({ freq: 2 }) } : { layers: [`p${i + 1}`] }
  }
  assert.throws(
    () => new Preset('p0', deepChain),
    (err) =>
      err instanceof RangeError &&
      /inheritance depth exceeded/i.test(err.message) &&
      !/Maximum call stack size exceeded/i.test(err.message),
  )

  // Valid chained closure and inheritance still work.
  const valid = new Preset('child', {
    base: {
      settings: () => ({ f: () => () => 2 }),
      generator: (s) => ({ freq: s.f }),
    },
    child: {
      layers: ['base'],
    },
  })
  assert.equal(valid.generator.freq, 2)
})

test('composer.js Preset.render debug skips nullish effects and gatherStageSnapshots formats Symbol generator names', async () => {
  const invertEff = Effect('invert', {})
  const p = new Preset('nullish-debug', {
    'nullish-debug': {
      generator: () => ({ freq: 2 }),
      octaves: () => [null],
      post: () => [undefined, invertEff],
      final: () => [null],
    },
  })

  const debugInfo = await p.render(1, { width: 4, height: 4, collectDebug: true })
  assert.deepEqual(debugInfo.effects, ['invert'])
  assert.equal(typeof debugInfo.rngCalls, 'number')

  const snapshots = gatherStageSnapshots({
    generator: { generator: Symbol('custom-gen') },
    octave_effects: [],
    post_effects: [],
    final_effects: [],
  })
  assert.equal(snapshots[0].signature, 'generator:Symbol(custom-gen)')
})
