import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import {
    CURVES_GLSL,
    CURVES_WGSL,
    MEDIA_DISPLAY_P3_GLSL,
    MEDIA_DISPLAY_P3_WGSL,
    decodePhotoRgba8,
    decodeSrgb,
    decodesInDisplayP3,
    displayP3ToSrgb,
    encodeSrgb,
    exportDisplayP3,
    presentDisplayP3,
    rgba8UploadBytes,
} from '../src/runtime/display-p3-conversion.js'

test('Display P3 conversion reads the intrinsic length of a typed color', () => {
    const input = new Float32Array([0.5, 0.25, 0, 1])
    const expected = presentDisplayP3(input)
    Object.defineProperty(input, 'length', { get() { throw new Error('shadowed length') } })
    assert.deepEqual(presentDisplayP3(input), expected)
})

test('rgba8UploadBytes uses only the original byte range of typed and DataView inputs', () => {
    const pixels = new Uint8Array([0, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8])
    for (const Type of [Uint8Array, DataView]) {
        const view = new Type(pixels.buffer, 4, 8)
        Object.defineProperties(view, {
            buffer: { get() { throw new Error('shadowed buffer') } },
            byteOffset: { value: 0 },
            byteLength: { value: 12 },
        })
        assert.deepEqual([...rgba8UploadBytes(view, 1, 2, false)], [1, 2, 3, 4, 5, 6, 7, 8])
        assert.deepEqual([...rgba8UploadBytes(view, 1, 2, true)], [5, 6, 7, 8, 1, 2, 3, 4])
        assert.throws(() => rgba8UploadBytes(view, 1, 3, false), RangeError)
    }
})

test('photo decoding uses the document and canvas factory it checked', () => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'HTMLImageElement')
    class Image {}
    const canvas = { getContext() { return null } }
    let documents = 0, factories = 0
    const owner = {
        get createElement() {
            factories++
            return function (name) {
                assert.equal(this, owner)
                assert.equal(name, 'canvas')
                return canvas
            }
        },
    }
    const image = Object.defineProperty(new Image(), 'ownerDocument', {
        get() { documents++; return owner },
    })
    try {
        Object.defineProperty(globalThis, 'HTMLImageElement', { configurable: true, value: Image })
        assert.equal(decodePhotoRgba8(image, 1, 1, 'srgb'), null)
        assert.equal(documents, 1)
        assert.equal(factories, 1)
        assert.equal(canvas.width, 0)
        assert.equal(canvas.height, 0)
    } finally {
        if (previous) Object.defineProperty(globalThis, 'HTMLImageElement', previous)
        else delete globalThis.HTMLImageElement
    }
})

test('Display P3 conversion uses the validated channels exactly once', () => {
    for (const convert of [presentDisplayP3, exportDisplayP3, displayP3ToSrgb]) {
        const input = [0.5, 0.25, 0, 1]
        const expected = convert(input)
        let reads = 0
        Object.defineProperty(input, 0, { get() { return reads++ ? NaN : 0.5 } })
        input[Symbol.iterator] = function* () { yield* [0, 0, 0, NaN] }
        assert.deepEqual(convert(input), expected)
        assert.equal(reads, 1)
    }
})

test('presentDisplayP3, exportDisplayP3, and displayP3ToSrgb reject non-iterable array-likes, BigInt typed arrays, and non-numeric channels cleanly', () => {
    const isExplicit = (fnName) => (err) =>
        err instanceof TypeError &&
        err.message.includes(fnName) &&
        !err.message.includes('not iterable') &&
        !err.message.includes('BigInt') &&
        !err.message.includes('Symbol')

    const badVecs = [
        { length: 4 },
        new BigInt64Array(4),
        new BigUint64Array(4),
        [Symbol('r'), 0, 0, 1],
        [Object.create(null), 0, 0, 1],
        ['0.5', 0, 0, 1],
        [0, 0, 0, undefined],
    ]
    for (const bad of badVecs) {
        assert.throws(() => presentDisplayP3(bad), isExplicit('presentDisplayP3'))
        assert.throws(() => exportDisplayP3(bad), isExplicit('exportDisplayP3'))
        if (!Array.isArray(bad) || typeof bad[0] !== 'number') {
            assert.throws(() => displayP3ToSrgb(bad), isExplicit('displayP3ToSrgb'))
        }
    }

    // Valid Float32Array color vectors continue to work
    const p3 = presentDisplayP3(new Float32Array([1, 1, 1, 1]))
    assert.equal(p3.length, 4)
    assert.ok(p3.every(v => Math.abs(v - 1) < 1e-6))
})

test('color conversion rejects non-finite channels before matrix arithmetic', () => {
    for (const value of [NaN, Infinity, -Infinity]) {
        for (const convert of [presentDisplayP3, exportDisplayP3, displayP3ToSrgb]) {
            const channels = convert === displayP3ToSrgb ? 3 : 4
            for (let i = 0; i < channels; i++) {
                const pixel = new Float64Array(channels).fill(1)
                pixel[i] = value
                assert.throws(() => convert(pixel), RangeError)
            }
        }
    }
})

test('a large blue component cannot change independent red and green rows', () => {
    for (const blue of [1e120, -1e200, Number.MAX_VALUE]) {
        const rgb = [0.02, 0.04, blue]
        const baseline = [0.02, 0.04, 0]
        assert.deepEqual(displayP3ToSrgb(rgb).slice(0, 2), displayP3ToSrgb(baseline).slice(0, 2))
        for (const alpha of [0, 0.5, 1]) {
            for (const alphaMode of ['straight', 'opaque', 'premultiplied']) {
                const opts = { clampToSrgb: false, alphaMode }
                for (const convert of [presentDisplayP3, exportDisplayP3]) {
                    const actual = convert([...rgb, alpha], opts)
                    const expected = convert([...baseline, alpha], opts)
                    assert.deepEqual(actual.slice(0, 2), expected.slice(0, 2))
                    assert.ok(actual.every(Number.isFinite))
                }
            }
        }
    }
})

test('decodeSrgb and encodeSrgb reject non-number inputs cleanly', () => {
    for (const bad of [Symbol('x'), 1n, null, undefined, '0.5', {}, Object.create(null)]) {
        assert.throws(() => decodeSrgb(bad), /decodeSrgb requires a numeric value/)
        assert.throws(() => encodeSrgb(bad), /encodeSrgb requires a numeric value/)
    }
})

test('decodesInDisplayP3 tolerates null, undefined, or throwing getContextAttributes()', () => {
    const canvas = {}
    assert.equal(decodesInDisplayP3(canvas, { canvas, getContextAttributes: () => null }), false)
    assert.equal(decodesInDisplayP3(canvas, { canvas, getContextAttributes: () => undefined }), false)
    assert.equal(decodesInDisplayP3(canvas, { canvas, getContextAttributes: () => { throw new Error('lost') } }), false)
    assert.equal(decodesInDisplayP3(canvas, { canvas, getContextAttributes: () => ({ colorSpace: 'display-p3' }) }), true)
})

test('rgba8UploadBytes safely formats toxic dimension arguments and rejects unsafe integers', () => {
    const pixels = new Uint8Array(16)
    for (const bad of [Symbol('w'), Object.create(null), { toString() { throw new Error('boom') } }, Number.MAX_SAFE_INTEGER + 1, 1e25]) {
        assert.throws(() => rgba8UploadBytes(pixels, bad, 2, false), RangeError)
        assert.throws(() => rgba8UploadBytes(pixels, 2, bad, false), RangeError)
    }
})

test('GAP-786: presentDisplayP3 and exportDisplayP3 ignore inherited prototype options', () => {
    const defaultPresent = presentDisplayP3([1.5, 0, 0, 1])
    const inheritedPresent = presentDisplayP3([1.5, 0, 0, 1], Object.create({ clampToSrgb: false }))
    assert.deepEqual(inheritedPresent, defaultPresent)

    const ownUnclampedPresent = presentDisplayP3([1.5, 0, 0, 1], { clampToSrgb: false })
    assert.notDeepEqual(ownUnclampedPresent, defaultPresent)

    const defaultExport = exportDisplayP3([0.5, 0, 0, 0.5])
    const inheritedExport = exportDisplayP3(
        [0.5, 0, 0, 0.5],
        Object.create({ clampToSrgb: false, alphaMode: 'opaque' })
    )
    assert.deepEqual(inheritedExport, defaultExport)

    const ownExport = exportDisplayP3([0.5, 0, 0, 0.5], { clampToSrgb: false, alphaMode: 'opaque' })
    assert.equal(ownExport[3], 1)
    assert.notDeepEqual(ownExport, defaultExport)
})

test('Display P3 initializes both shader matrices without inherited array operations', () => {
    const source = readFileSync(new URL('../src/runtime/display-p3-conversion.js', import.meta.url), 'utf8')
        .replace(/^export \{.*$/gm, '').replace(/^export /gm, '')
    const result = runInNewContext(`
        const fail = () => { throw new Error('inherited matrix operation') }
        Array.prototype.map = Array.prototype.join = Array.prototype[Symbol.iterator] = fail
        Object.defineProperty(Array.prototype, '0', { get: fail, set: fail })
        ${source}
        ;[CURVES_GLSL, CURVES_WGSL, MEDIA_DISPLAY_P3_GLSL, MEDIA_DISPLAY_P3_WGSL]
    `)
    assert.deepEqual([result[0], result[1], result[2], result[3]], [CURVES_GLSL, CURVES_WGSL, MEDIA_DISPLAY_P3_GLSL, MEDIA_DISPLAY_P3_WGSL])
})
