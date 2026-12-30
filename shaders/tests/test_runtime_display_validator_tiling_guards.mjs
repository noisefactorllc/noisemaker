import assert from 'node:assert/strict'
import test from 'node:test'

import {
    decodePhotoRgba8,
    invert3,
} from '../src/runtime/display-p3-conversion.js'
import { validateEffectDefinition } from '../src/runtime/effect-validator.js'
import { loadOBJ, parseOBJ } from '../src/runtime/obj-parser.js'
import { mrtAttachmentBytes, preflightEffect, stripShaderComments } from '../src/runtime/preflight.js'
import { analyzeSceneDependencies, clamp } from '../src/lang/validator.js'
import {
    classifySoftwareRendering,
    resolveSoftwareRendering,
} from '../src/renderer/software-rendering.js'
import {
    computeProgramOverlap,
    evaluateSamplingRadius,
} from '../src/runtime/tiling.js'
import { directionToFaceUV } from '../src/renderer/cubeCamera.js'

test('invert3 computes from the indexed entries it validated', () => {
    const matrix = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
    let reads = 0
    Object.defineProperty(matrix[0], 0, { get() { return ++reads === 1 ? 1 : 3 } })
    matrix[0][Symbol.iterator] = function* () { yield* [2, 0, 0] }
    assert.equal(invert3(matrix)[0][0], 1)
    assert.equal(reads, 1)
})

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

        const partial = {
            width: 0,
            set height(value) { if (value) throw new Error('resize failed') },
        }
        const resizeFailure = new FakeImage({ createElement: () => partial })
        assert.throws(() => decodePhotoRgba8(resizeFailure, 4, 4, 'display-p3'), /resize failed/)
        assert.equal(partial.width, 0)
    } finally {
        if (origHTMLImage === undefined) delete globalThis.HTMLImageElement
        else globalThis.HTMLImageElement = origHTMLImage
    }
})

test('effect-validator rejects a vector that loses a required component during validation', () => {
    const vector = [1, 2, 3]
    Object.defineProperty(vector, 0, { get() { vector.length = 1; return 1 } })
    const errors = validateEffectDefinition({
        name: 'Guard', func: 'guard', namespace: 'synth', tags: ['synth'],
        globals: { v: { type: 'vec3', default: vector } },
        passes: [{ name: 'main', program: 'main', outputs: { fragColor: 'outputTex' } }],
    })
    assert.ok(errors.some(e => e.includes('must be an array of 3 finite numbers')))
})

test('OBJ omitted components and indices cannot come from the array prototype', () => {
    const text = 'v 1 2\nv 4 5 6\nv 7 8 9\nvt 0.25 0.5\nvn 1 0 0\nf 1 2 3\n'
    const original = parseOBJ(text)
    const indices = [1, 2, 3]
    const saved = indices.map(i => Object.getOwnPropertyDescriptor(Array.prototype, i))
    let geometry
    try {
        for (const i of indices) {
            Object.defineProperty(Array.prototype, i, { value: '1', writable: true, configurable: true })
        }
        geometry = parseOBJ(text)
    } finally {
        for (const i of indices) {
            if (saved[i - 1]) Object.defineProperty(Array.prototype, i, saved[i - 1])
            else delete Array.prototype[i]
        }
    }
    assert.deepEqual(geometry.positions, original.positions)
    assert.deepEqual(geometry.uvs, original.uvs)
    assert.deepEqual(geometry.normals, original.normals)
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

test('tiling bounds sampling and diagnostics to the original entries', () => {
    const growing = (first, extra) => {
        const list = []
        Object.defineProperty(list, 0, { get() { list.push(extra); return first } })
        return list
    }
    for (const kind of ['sum', 'max', 'prod']) {
        assert.equal(evaluateSamplingRadius({ [kind]: growing(2, 7) }), 2)
    }
    const compiled = { plans: [], diagnostics: growing({ severity: 'info' }, 'late') }
    assert.deepEqual(computeProgramOverlap(compiled), computeProgramOverlap({ plans: [] }))
})

test('tiling reads step arguments and source once per step', () => {
    let argReads = 0, fromReads = 0
    const step = {
        temp: 0, op: 'mock',
        get args() { argReads++; return {} },
        get from() { fromReads++; return 99 },
    }
    const result = computeProgramOverlap({
        plans: [{ chain: [step], write: 'o0' }], render: 'o0',
    }, { getEffect: () => ({ tiling: 'none', passes: [] }) })
    assert.equal(result.canTile, false)
    assert.deepEqual([argReads, fromReads], [1, 1])
})

test('tiling keeps validated plan entries and avoids unused metadata getters', () => {
    let planReads = 0, opReads = 0
    const args = { get _id() { throw new Error('unused metadata') } }
    const step = { temp: 0, get op() { opReads++; return 'mock' }, args }
    const plan = { chain: [step], write: 'o0' }
    const plans = []
    Object.defineProperty(plans, 0, { get() { planReads++; return plan } })
    const result = computeProgramOverlap({ plans, render: 'o0' }, { getEffect: () => ({ tiling: 'none', passes: [] }) })
    assert.equal(result.canTile, false)
    assert.deepEqual([planReads, opReads], [1, 1])
})

test('tiling uses the value read during input collection for sampling radius', () => {
    let reads = 0
    const args = { get radius() { return ++reads === 1 ? 4 : 21 } }
    const step = { temp: 0, op: 'mock', args }
    const overlap = () => computeProgramOverlap({
        plans: [{ chain: [step], write: 'o0' }], render: 'o0',
    }, { getEffect: () => ({ tiling: 'overlap', samplingRadius: { param: 'radius' }, passes: [] }) })
    assert.equal(overlap().overlap, 4)
    assert.equal(reads, 1)
    Object.defineProperty(args, 'radius', { value: 7, enumerable: false })
    assert.equal(overlap().overlap, 7)
})

test('tiling keeps full-frame restrictions when the skip flag is inherited', () => {
    const overlap = args => computeProgramOverlap({
        plans: [{ chain: [{ temp: 0, op: 'mock', args }], write: 'o0' }], render: 'o0',
    }, { getEffect: () => ({ tiling: 'none', passes: [] }) })
    assert.equal(overlap(Object.create({ _skip: true })).canTile, false)
    assert.equal(overlap({ _skip: true }).canTile, true)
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

test('validator.js analyzeSceneDependencies guards malformed plans/cycles/isFeedback and clamp ignores invalid bounds', () => {
    assert.deepEqual(analyzeSceneDependencies(null), { order: [], diagnostics: [] })
    assert.deepEqual(analyzeSceneDependencies({}), { order: [], diagnostics: [] })

    const cyclicAst = { type: 'Call', name: 'scene', args: [] }
    cyclicAst.args.push(cyclicAst)
    const plans = [
        null,
        { chain: [null, { op: '_scene.scene', args: { _ast: cyclicAst } }, { op: '_write', args: { tex: { kind: 'output', name: 'o0' } } }] },
        { chain: [{ op: '_scene.scene', args: { _ast: { type: 'Call', name: 'surface', args: [{ type: 'OutputRef', name: 'o0' }] } } }] },
    ]
    const deps = analyzeSceneDependencies(plans, 'not-a-function')
    assert.deepEqual(deps.diagnostics, [])
    assert.deepEqual(deps.order, [0, 1, 2])

    assert.equal(clamp(5, 10, 2), 5)
    assert.equal(clamp(5, Infinity, 10), 5)
    assert.equal(clamp(5, 0, -Infinity), 5)
    assert.equal(clamp(1, 2, 10), 2)
    assert.equal(clamp(15, 2, 10), 10)
})

test('effect-validator rejects empty and self-referential paramAliases and stops std enum lookup at leaf nodes', () => {
    const errors = validateEffectDefinition({
        name: 'AliasGuard',
        func: 'aliasGuard',
        namespace: 'synth',
        tags: ['color'],
        globals: {
            amount: { type: 'float', default: 0.5 },
            kind: { type: 'member', default: 'oscKind.sine.value' },
        },
        paramAliases: {
            '': 'amount',
            amount: 'amount',
        },
        passes: [{ name: 'main', program: 'main', outputs: { fragColor: 'outputTex' } }],
    })
    assert.ok(
        errors.some((e) => e.includes('paramAliases') && e.includes('non-empty')),
        `expected empty alias key error, got: ${JSON.stringify(errors)}`
    )
    assert.ok(
        errors.some((e) => e.includes('paramAliases') && e.includes('self')),
        `expected self-alias error, got: ${JSON.stringify(errors)}`
    )
    assert.ok(
        errors.some((e) => e.includes("Global 'kind'")),
        `expected leaf traversal rejection, got: ${JSON.stringify(errors)}`
    )
})

test('preflight.js guards non-string comments, non-array/sparse mrtAttachmentBytes, and throwing texture iterators', () => {
    assert.equal(stripShaderComments(null), '')
    assert.equal(stripShaderComments(undefined), '')
    assert.equal(stripShaderComments(123), '')

    assert.equal(mrtAttachmentBytes(null), 0)
    assert.equal(mrtAttachmentBytes('rgba32f'), 0)

    Object.defineProperty(Array.prototype, '1', {
        value: 'rgba32f',
        configurable: true,
        writable: true,
    })
    try {
        const sparseFormats = ['rgba8', , 'rgba8']
        assert.equal(mrtAttachmentBytes(sparseFormats, 'WebGL2'), 16)
    } finally {
        delete Array.prototype['1']
    }

    const badMap = new Map([['t0', { format: 'rgba32f', width: 512 }]])
    badMap[Symbol.iterator] = () => { throw new Error('broken texture map iterator') }
    const report = preflightEffect(
        { passes: [{ program: 'p', outputs: { a: 't0', b: 't1' } }], textures: badMap },
        { maxColorBytesPerSample: 8, maxTextureSize: 64 }
    )
    assert.equal(report.backends.webgl2.authorable, false)
    assert.deepEqual(report.clamps, [])
})

test('obj-parser.js rejects >3-segment face tokens, handles odd trailing backslashes, and validates loadOBJ url', async () => {
    const overSegmented = parseOBJ('v 1 2 3\nv 4 5 6\nv 7 8 9\nvt 0.5 0.5\nvn 0 1 0\nf 1/1/1/99 2/1/1/99 3/1/1/99\n')
    assert.deepEqual(Array.from(overSegmented.positions), [0, 0, 0, 0, 0, 0, 0, 0, 0])
    assert.deepEqual(Array.from(overSegmented.uvs), [0, 0, 0, 0, 0, 0])
    assert.deepEqual(Array.from(overSegmented.normals), [0, 0, 1, 0, 0, 1, 0, 0, 1])

    // Even trailing backslashes end the record; odd trailing backslashes continue onto the next line.
    const evenBackslash = parseOBJ('g foo\\\\\nv 1 2 3\nv 4 5 6\nv 7 8 9\nf 1 2 3\n')
    assert.deepEqual(Array.from(evenBackslash.positions.slice(0, 3)), [1, 2, 3])
    const oddBackslash = parseOBJ('g foo\\\\\\\nv 1 2 3\nv 4 5 6\nv 7 8 9\nf 1 2 3\n')
    assert.deepEqual(Array.from(oddBackslash.positions.slice(0, 3)), [4, 5, 6])

    for (const badUrl of [null, undefined, '', '   ', 123]) {
        await assert.rejects(() => loadOBJ(badUrl), TypeError)
    }
})
