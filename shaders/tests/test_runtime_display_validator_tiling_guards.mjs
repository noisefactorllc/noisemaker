import assert from 'node:assert/strict'
import test from 'node:test'

import {
    decodePhotoRgba8,
    invert3,
} from '../src/runtime/display-p3-conversion.js'
import { validateEffectDefinition } from '../src/runtime/effect-validator.js'
import {
    classifySoftwareRendering,
    resolveSoftwareRendering,
} from '../src/renderer/software-rendering.js'
import {
    computeProgramOverlap,
    evaluateSamplingRadius,
} from '../src/runtime/tiling.js'
import { directionToFaceUV } from '../src/renderer/cubeCamera.js'

test('display-p3-conversion rejects sparse matrices with RangeError and zeroes decodePhotoRgba8 scratch canvas in finally', () => {
    assert.throws(() => invert3(new Array(3)), RangeError)
    assert.throws(() => invert3([[1, 0, 0], new Array(3), [0, 0, 1]]), RangeError)

    const origHTMLImage = globalThis.HTMLImageElement
    class FakeImage {
        constructor(ownerDocument) {
            this.ownerDocument = ownerDocument
        }
    }
    const created = []
    globalThis.HTMLImageElement = FakeImage
    try {
        const img = new FakeImage({
            createElement() {
                const canvas = {
                    width: 0,
                    height: 0,
                    getContext() {
                        return {
                            getContextAttributes: () => ({ colorSpace: 'display-p3' }),
                            drawImage() {},
                            getImageData: (_x, _y, w, h) => ({
                                colorSpace: 'display-p3',
                                data: new Uint8ClampedArray(w * h * 4),
                            }),
                        }
                    },
                }
                created.push(canvas)
                return canvas
            },
        })
        const pixels = decodePhotoRgba8(img, 4, 4, 'display-p3')
        assert.ok(pixels instanceof Uint8ClampedArray)
        assert.equal(created.length, 1)
        assert.equal(created[0].width, 0)
        assert.equal(created[0].height, 0)

        const throwingImg = new FakeImage({
            createElement() {
                const canvas = {
                    width: 0,
                    height: 0,
                    getContext() {
                        return {
                            getContextAttributes: () => ({ colorSpace: 'display-p3' }),
                            drawImage() { throw new Error('tainted') },
                        }
                    },
                }
                created.push(canvas)
                return canvas
            },
        })
        assert.throws(() => decodePhotoRgba8(throwingImg, 4, 4, 'display-p3'), /tainted/)
        assert.equal(created.length, 2)
        assert.equal(created[1].width, 0)
        assert.equal(created[1].height, 0)
    } finally {
        if (origHTMLImage === undefined) delete globalThis.HTMLImageElement
        else globalThis.HTMLImageElement = origHTMLImage
    }
})

test('effect-validator rejects sparse arrays in vector/color defaults, array min/max bounds, and randChoices', () => {
    const errors = validateEffectDefinition({
        name: 'SparseGuard',
        func: 'sparseGuard',
        namespace: 'synth',
        tags: ['synth'],
        globals: {
            v: { type: 'vec3', default: new Array(3) },
            c: { type: 'color', default: new Array(3) },
            r: { type: 'vec2', default: [0, 0], min: new Array(2), max: [1, 1] },
            rc: { type: 'float', default: 0, randChoices: new Array(2) },
        },
        passes: [{ name: 'main', program: 'main', outputs: { fragColor: 'outputTex' } }],
    })

    assert.ok(
        errors.some((e) => e.includes("Global 'v': \"default\" must be an array of 3 finite numbers")),
        `expected vec3 sparse default error, got: ${JSON.stringify(errors)}`
    )
    assert.ok(
        errors.some((e) => e.includes("Global 'c': \"default\" must be a 3-component color array")),
        `expected color sparse default error, got: ${JSON.stringify(errors)}`
    )
    assert.ok(
        errors.some((e) => e.includes("Global 'r': \"min\" must be an array of 2 finite numbers for type 'vec2'")),
        `expected vec2 sparse min error, got: ${JSON.stringify(errors)}`
    )
    assert.ok(
        errors.some((e) => e.includes("Global 'rc': \"randChoices\" must be an array of finite numbers")),
        `expected sparse randChoices error, got: ${JSON.stringify(errors)}`
    )
})

test('software-rendering requires own properties on probe and detect report objects', () => {
    const inheritedProbe = Object.create({
        webgl2: true,
        caveatPassed: false,
        renderer: 'Google SwiftShader',
    })
    const classified = classifySoftwareRendering(inheritedProbe)
    assert.equal(classified.webgl2, false)
    assert.equal(classified.software, false)
    assert.equal(classified.renderer, null)

    const resolved = resolveSoftwareRendering('auto', () => Object.create({ software: true }))
    assert.equal(resolved.active, false)
})

test('tiling requires own properties on samplingRadius specs and compiled program metadata', () => {
    const inheritedParamSpec = Object.assign(
        Object.create({ scale: 10, add: 5, renderScale: true }),
        { param: 'radius' }
    )
    assert.equal(evaluateSamplingRadius(inheritedParamSpec, { radius: 2 }, { renderScale: 2 }), 2)

    const inheritedPxSpec = Object.assign(
        Object.create({ renderScale: true }),
        { px: 4 }
    )
    assert.equal(evaluateSamplingRadius(inheritedPxSpec, {}, { renderScale: 3 }), 4)

    const inheritedShaders = Object.create({ shaders: '1' })
    const resShaders = computeProgramOverlap(inheritedShaders)
    assert.equal(resShaders.canTile, true)
    assert.equal(resShaders.overlap, 0)

    const inheritedDiagnostics = Object.create({
        diagnostics: [{ severity: 'error', message: 'leaked' }],
    })
    const resDiag = computeProgramOverlap(inheritedDiagnostics)
    assert.equal(resDiag.canTile, true)
    assert.equal(resDiag.overlap, 0)
})

test('cubeCamera directionToFaceUV rejects inherited vector elements on plain objects', () => {
    const inheritedVec = Object.assign(Object.create({ 0: 1, 1: 0, 2: 0 }), { length: 3 })
    assert.throws(() => directionToFaceUV(inheritedVec), RangeError)

    const sparseVec = new Array(3)
    assert.throws(() => directionToFaceUV(sparseVec), RangeError)

    const typedVec = new Float32Array([1, 0, 0])
    const res = directionToFaceUV(typedVec)
    assert.equal(res.face, 0)
})
