import assert from 'node:assert/strict'
import { test } from 'node:test'
import { savePNG } from '../js/noisemaker/util.js'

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
