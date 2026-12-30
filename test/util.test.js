import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fromSRGB, savePNG, shuffle, toSRGB } from '../js/noisemaker/util.js'
import { yieldToMain, YieldController } from '../js/noisemaker/asyncHelpers.js'

const cases = [
  ['grayscale', 1, [0.25, 0.75], [64, 64, 64, 255, 191, 191, 191, 255]],
  ['grayscale and alpha', 2, [0.25, 0, 0.75, 0.5], [64, 64, 64, 0, 191, 191, 191, 128]],
  ['RGB', 3, [0, 0.25, 0.5, 0.75, 1, 0.25], [0, 64, 128, 255, 191, 255, 64, 255]],
  ['RGBA', 4, [0, 0.25, 0.5, 0, 0.75, 1, 0.25, 0.5], [0, 64, 128, 0, 191, 255, 64, 128]],
  ['RGBA with no populated alpha', 4, [0, 0.25, 0.5, 0, 0.75, 1, 0.25, 0], [0, 64, 128, 255, 191, 255, 64, 255]],
]

for (const [label, channels, source, expected] of cases) {
  test('savePNG writes ' + label + ' pixels', async (t) => {
    let pixels
    const context = {
      createImageData: (width, height) => ({ data: new Uint8ClampedArray(width * height * 4) }),
      putImageData: ({ data }) => { pixels = [...data] },
    }
    const canvas = { getContext: () => context, toDataURL: () => 'data:image/png,' }
    const link = { click() {} }
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'document')
    globalThis.document = {
      createElement: (tag) => tag === 'canvas' ? canvas : link,
    }
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, 'document', previous)
      else delete globalThis.document
    })

    await savePNG({ shape: [1, 2, channels], read: () => Float32Array.from(source) })
    assert.deepEqual(pixels, expected)
  })
}

test('pixel operations reject invalid data lengths before reading a channel', (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document')
  globalThis.document = { createElement() { assert.fail('invalid length reached the canvas') } }
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'document', previous)
    else delete globalThis.document
  })
  for (const convert of [fromSRGB, toSRGB, savePNG]) {
    for (const length of [NaN, Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1, 0]) {
      let reads = 0
      const data = {
        get length() { return ++reads === 1 ? length : 1 },
        get 0() { return assert.fail('invalid length reached a channel') },
      }
      assert.throws(() => convert({ shape: [1, 1, 1], read: () => data }), RangeError)
      assert.equal(reads, 1)
    }
  }
})

test('yieldToMain falls back to setTimeout when scheduler.yield rejects', async (t) => {
  const prevScheduler = Object.getOwnPropertyDescriptor(globalThis, 'scheduler')
  let unhandled = null
  const onUnhandled = (reason) => { unhandled = reason }
  process.on('unhandledRejection', onUnhandled)
  Object.defineProperty(globalThis, 'scheduler', {
    value: { yield: () => Promise.reject(new Error('yield failed')) },
    configurable: true,
    writable: true,
  })
  t.after(() => {
    process.off('unhandledRejection', onUnhandled)
    if (prevScheduler) Object.defineProperty(globalThis, 'scheduler', prevScheduler)
    else delete globalThis.scheduler
  })

  const settled = await Promise.race([
    yieldToMain().then(() => 'yielded'),
    new Promise((resolve) => setTimeout(() => resolve('timeout'), 150)),
  ])
  assert.equal(settled, 'yielded')
  assert.equal(unhandled, null)
  globalThis.scheduler = { get yield() { throw new Error('scheduler unavailable') } }
  await assert.doesNotReject(yieldToMain)
  globalThis.scheduler = null
  await assert.doesNotReject(yieldToMain)
})

test('YieldController ignores non-function progressCallback and non-positive/non-finite thresholds', async () => {
  const ctrl = new YieldController({
    yieldIntervalMs: Number.NaN,
    yieldEveryNOps: -5,
    totalSteps: Number.NaN,
    progressCallback: 'not-a-function',
  })
  assert.equal(ctrl.yieldIntervalMs, 16)
  assert.equal(ctrl.yieldEveryNOps, 100)
  assert.equal(ctrl.totalSteps, 100)
  assert.equal(ctrl.progressCallback, null)
  ctrl.opCount = 99
  await assert.doesNotReject(() => ctrl.checkYield())
  ctrl.setTotalSteps(-10)
  assert.equal(ctrl.totalSteps, 0)
})

test('shuffle returns string inputs unchanged without throwing', () => {
  assert.equal(shuffle('abc'), 'abc')
  const arr = [1, 2, 3, 4]
  const out = shuffle(arr)
  assert.equal(out, arr)
  assert.deepEqual([...out].sort((a, b) => a - b), [1, 2, 3, 4])
})
