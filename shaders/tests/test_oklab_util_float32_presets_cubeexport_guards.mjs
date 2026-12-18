import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { rgbToOklab, oklabToRgb } from '../../js/noisemaker/oklab.js'
import { fromSRGB, toSRGB, srgbToLin, linToSRGB, tensorFromImage, savePNG } from '../../js/noisemaker/util.js'
import { fma32, sin32, cos32, sinScalar32, pow32, powScalar32 } from '../../js/noisemaker/float32.js'
import { PRESETS, setPresetsPath } from '../../js/noisemaker/presets.js'
import { crossLayout } from '../../shaders/src/renderer/cubeExport.js'
import { Tensor } from '../../js/noisemaker/tensor.js'

test('oklab.js and util.js reject zero dimensions upfront with RangeError and reject non-numeric scalar args with TypeError', () => {
  let readCalled = false
  const zeroTensor = {
    shape: [0, 4, 3],
    ctx: null,
    read: () => {
      readCalled = true
      return new Float32Array(0)
    },
  }
  const zeroWidthTensor = {
    shape: [4, 0, 3],
    ctx: null,
    read: () => {
      readCalled = true
      return new Float32Array(0)
    },
  }

  for (const fn of [rgbToOklab, oklabToRgb, fromSRGB, toSRGB]) {
    assert.throws(() => fn(zeroTensor), RangeError)
    assert.throws(() => fn(zeroWidthTensor), RangeError)
  }
  assert.equal(readCalled, false, 'zero-dimension tensors should fail before read()')

  for (const bad of [Symbol('s'), '0.5', null, undefined, {}]) {
    assert.throws(() => srgbToLin(bad), TypeError)
    assert.throws(() => linToSRGB(bad), TypeError)
    assert.throws(() => sin32(bad), TypeError)
    assert.throws(() => cos32(bad), TypeError)
    assert.throws(() => sinScalar32(bad), TypeError)
    assert.throws(() => pow32(bad, 2), TypeError)
    assert.throws(() => pow32(2, bad), TypeError)
    assert.throws(() => powScalar32(bad, 2), TypeError)
    assert.throws(() => powScalar32(2, bad), TypeError)
    assert.throws(() => fma32(bad, 1, 1), TypeError)
    assert.throws(() => fma32(1, bad, 1), TypeError)
    assert.throws(() => fma32(1, 1, bad), TypeError)
  }

  // Valid scalar and tensor calls continue working.
  assert.ok(Number.isFinite(srgbToLin(0.5)))
  assert.ok(Number.isFinite(linToSRGB(0.5)))
  assert.ok(Number.isFinite(sin32(0.5)))
  assert.ok(Number.isFinite(cos32(0.5)))
  assert.ok(Number.isFinite(pow32(2, 3)))
  assert.equal(fma32(2, 3, 4), 10)
})

test('util.js tensorFromImage checks safe RGBA size and savePNG defaults non-finite alpha to 1', () => {
  const prevDoc = globalThis.document
  let capturedImageData = null
  globalThis.document = {
    createElement: (tag) => {
      if (tag === 'a') {
        return { download: '', href: '', click: () => {} }
      }
      return {
        width: 0,
        height: 0,
        getContext: () => ({
          createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
          putImageData: (img) => {
            capturedImageData = img
          },
        }),
        toDataURL: () => 'data:image/png;base64,',
      }
    },
  }
  try {
    assert.throws(() => tensorFromImage({ width: 1e9, height: 1e9 }), RangeError)

    const grayAlphaNan = Tensor.fromArray(null, new Float32Array([0.5, Number.NaN]), [1, 1, 2])
    savePNG(grayAlphaNan, 'test.png')
    assert.equal(capturedImageData.data[3], 255)
  } finally {
    if (prevDoc === undefined) {
      delete globalThis.document
    } else {
      globalThis.document = prevDoc
    }
  }
})

test('cubeExport.js crossLayout rejects unsafe integer face sizes and overflowing cross output byte counts', () => {
  const unsafeFaces = Array.from({ length: 6 }, () => ({
    width: 1e16,
    height: 1e16,
    data: new Uint8Array(1),
  }))
  assert.throws(
    () => crossLayout(unsafeFaces),
    (err) => err instanceof RangeError && /positive safe integer/i.test(err.message),
  )

  const overflowFaces = Array.from({ length: 6 }, () => ({
    width: 3e8,
    height: 3e8,
    data: new Uint8Array(1),
  }))
  assert.throws(
    () => crossLayout(overflowFaces),
    (err) => err instanceof RangeError && /safe integer limit/i.test(err.message),
  )
})

test('presets.js buildPresets bounds deep non-cyclic preset inheritance chains without stack overflow', async () => {
  const lines = ['{']
  for (let i = 0; i < 300; i += 1) {
    if (i === 299) {
      lines.push(`  p${i}: { generator: { freq: 2 } }`)
    } else {
      lines.push(`  p${i}: { layers: ["p${i + 1}"] },`)
    }
  }
  lines.push('}')

  const tmpFile = path.join(os.tmpdir(), `gap579-deep-presets-${process.pid}.dsl`)
  fs.writeFileSync(tmpFile, lines.join('\n'))
  try {
    await setPresetsPath(tmpFile)
    assert.throws(
      () => PRESETS(['p0']),
      (err) =>
        err instanceof RangeError &&
        /inheritance depth exceeded/i.test(err.message) &&
        !/Maximum call stack size exceeded/i.test(err.message),
    )
  } finally {
    await setPresetsPath(null)
    fs.rmSync(tmpFile, { force: true })
  }
})
