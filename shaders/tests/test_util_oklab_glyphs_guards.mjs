import test from 'node:test'
import assert from 'node:assert/strict'

import { Tensor } from '../../js/noisemaker/tensor.js'
import {
    fromSRGB,
    savePNG,
    shapeFromParams,
    tensorFromImage,
    toSRGB,
    withTensorData,
    withTensorDatas,
} from '../../js/noisemaker/util.js'
import { oklabToRgb, rgbToOklab } from '../../js/noisemaker/oklab.js'
import { loadFonts, loadGlyphs } from '../../js/noisemaker/glyphs.js'

test('util.js guards fromSRGB, toSRGB, savePNG, tensorFromImage, withTensorData(s), and shapeFromParams', async (t) => {
    assert.throws(() => withTensorData(new Float32Array(4), null), TypeError)
    assert.throws(() => withTensorDatas([new Float32Array(4)], null), TypeError)

    assert.throws(() => shapeFromParams(0, 16), RangeError)
    assert.throws(() => shapeFromParams(16, -4), RangeError)
    assert.throws(() => shapeFromParams(16.5, 16), RangeError)
    assert.throws(() => shapeFromParams(Number.NaN, 16), RangeError)
    assert.deepEqual(shapeFromParams(8, 4, 'rgb', true), [4, 8, 4])

    assert.throws(() => fromSRGB(null), TypeError)
    assert.throws(() => toSRGB(null), TypeError)
    assert.throws(() => fromSRGB({ shape: [1, Number.NaN, 3], read: () => new Float32Array(3) }), RangeError)
    assert.throws(() => toSRGB({ shape: [1, -1, 3], read: () => new Float32Array(3) }), RangeError)
    assert.throws(() => fromSRGB({ shape: [2, 2, 3], read: () => new Float32Array(3) }), RangeError)

    const srcTensor = Tensor.fromArray(null, new Float32Array([0.2, 0.4, 0.6, 0.5]), [1, 1, 4])
    const lin = await fromSRGB(Promise.resolve(srcTensor))
    const back = await toSRGB(Promise.resolve(lin))
    assert.equal(back.read()[3], 0.5)
    assert.ok(Math.abs(back.read()[0] - 0.2) < 1e-5)

    const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document')
    globalThis.document = {
        createElement: (tag) => {
            if (tag === 'canvas') {
                return { width: 0, height: 0, getContext: () => null, toDataURL: () => 'data:image/png,' }
            }
            return { click() {} }
        },
    }
    t.after(() => {
        if (prevDoc) Object.defineProperty(globalThis, 'document', prevDoc)
        else delete globalThis.document
    })

    assert.throws(() => tensorFromImage(null), TypeError)
    assert.throws(() => tensorFromImage({ width: 0, height: 4 }), RangeError)
    assert.throws(() => tensorFromImage({ width: 4, height: 4 }), /2D canvas context/)

    assert.throws(() => savePNG(null), TypeError)
    assert.throws(() => savePNG({ shape: [0, 2, 3], read: () => new Float32Array(0) }), RangeError)
    assert.throws(() => savePNG({ shape: [1, 2, 5], read: () => new Float32Array(10) }), RangeError)
    assert.throws(() => savePNG({ shape: [1, 2, 3], read: () => new Float32Array(6) }), /2D canvas context/)
    await assert.rejects(
        () => savePNG(Promise.resolve({ shape: [1, 2, 3], read: () => new Float32Array(6) })),
        /2D canvas context/
    )
})

test('oklab.js guards non-integer/negative/NaN dimensions and truncated buffers', () => {
    assert.throws(() => rgbToOklab({ shape: [Number.NaN, 2, 3], read: () => new Float32Array(6) }), RangeError)
    assert.throws(() => rgbToOklab({ shape: [-1, 2, 3], read: () => new Float32Array(6) }), RangeError)
    assert.throws(() => rgbToOklab({ shape: [2, 2, 3], read: () => new Float32Array(3) }), RangeError)
    assert.throws(() => oklabToRgb({ shape: [1.5, 2, 3], read: () => new Float32Array(9) }), RangeError)
    assert.throws(() => oklabToRgb({ shape: [2, 2, 3], read: () => new Float32Array(6) }), RangeError)
})

test('glyphs.js rejects fractional dimensions, missing 2D context, and malformed document.fonts', (t) => {
    assert.throws(() => loadGlyphs([2.5, 2, 1]), RangeError)
    assert.throws(() => loadGlyphs([2, 2.5, 1]), RangeError)

    const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document')
    globalThis.document = {
        fonts: {},
        createElement: () => ({ width: 0, height: 0, getContext: () => null }),
    }
    t.after(() => {
        if (prevDoc) Object.defineProperty(globalThis, 'document', prevDoc)
        else delete globalThis.document
    })

    const fonts = loadFonts()
    assert.ok(Array.isArray(fonts) && fonts.length >= 1)
    assert.throws(() => loadGlyphs([7, 7, 1]), /2D canvas context/)
})
