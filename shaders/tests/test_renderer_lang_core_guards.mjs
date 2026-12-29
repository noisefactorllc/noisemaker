import assert from 'node:assert/strict'
import test from 'node:test'

import { pickIndex } from '../src/lang/draws.js'
import { createIsolatedEnumStore, mergeIntoEnums, withEnumsStore } from '../src/lang/enums.js'
import { lex } from '../src/lang/lexer.js'
import { parse } from '../src/lang/parser.js'
import { formatValue, unparse, unparseChain } from '../src/lang/unparser.js'
import {
    getPrimarySurfaceParam,
    getVolGeoParams,
    hasExplicitTexParam,
    needsInputTex3d,
} from '../src/renderer/canvas.js'
import { detectSoftwareRendering } from '../src/renderer/software-rendering.js'

function withArrayPrototypePollution(index, value, fn) {
    Object.defineProperty(Array.prototype, index, {
        value,
        configurable: true,
        writable: true,
    })
    try {
        return fn()
    } finally {
        delete Array.prototype[index]
    }
}

test('canvas.js exported helpers reject Array globals/inputs and ignore inherited effect/spec properties', () => {
    const inheritedGlobalsEffect = Object.create({ globals: { tex: { type: 'surface' } } })
    assert.equal(getPrimarySurfaceParam(inheritedGlobalsEffect), null)

    const arrayGlobals = Object.assign([], { tex: { type: 'surface' } })
    assert.equal(getPrimarySurfaceParam({ globals: arrayGlobals }), null)

    const inheritedDefault = {
        globals: {
            tex: Object.assign(Object.create({ default: 'inputTex' }), { type: 'surface' }),
        },
    }
    assert.equal(hasExplicitTexParam(inheritedDefault), true)

    const inheritedVolType = {
        instance: {
            globals: {
                vol: Object.create({ type: 'volume' }),
                geo: Object.create({ type: 'geometry' }),
            },
        },
    }
    assert.deepEqual(getVolGeoParams(inheritedVolType), { volParam: null, geoParam: null })

    const arrayVolGlobals = Object.assign([], { vol: { type: 'volume' } })
    assert.deepEqual(getVolGeoParams({ instance: { globals: arrayVolGlobals } }), { volParam: null, geoParam: null })

    const arrayInputsEffect = { instance: { passes: [{ inputs: ['inputTex3d'] }] } }
    assert.equal(needsInputTex3d(arrayInputsEffect), false)
})

test('software-rendering.js tolerates throwing createCanvas and malformed debug renderer extension objects', () => {
    const throwingReport = detectSoftwareRendering({
        createCanvas() {
            throw new Error('canvas unavailable')
        },
    })
    assert.equal(throwingReport.webgl2, false)
    assert.equal(throwingReport.software, false)

    const RENDERER = 0x1F01
    for (const badEnum of [undefined, Number.NaN, Number.POSITIVE_INFINITY, -1, 1.5]) {
        let reads = 0
        const report = detectSoftwareRendering({
            createCanvas: () => ({
                getContext: () => ({
                    RENDERER,
                    getExtension(name) {
                        if (name !== 'WEBGL_debug_renderer_info') return null
                        return {
                            get UNMASKED_RENDERER_WEBGL() {
                                reads++
                                return badEnum
                            },
                        }
                    },
                    getParameter(param) {
                        return param === RENDERER ? 'ANGLE (Apple, Apple M4)' : null
                    },
                }),
            }),
        })
        assert.equal(reads, 1)
        assert.equal(report.webgl2, true)
        assert.equal(report.renderer, 'ANGLE (Apple, Apple M4)')
        assert.equal(report.software, false)
    }

    let validReads = 0
    const UNMASKED = 0x9246
    const validExtReport = detectSoftwareRendering({
        createCanvas: () => ({
            getContext: () => ({
                RENDERER,
                getExtension(name) {
                    if (name !== 'WEBGL_debug_renderer_info') return null
                    return Object.create({
                        get UNMASKED_RENDERER_WEBGL() {
                            validReads++
                            return UNMASKED
                        },
                    })
                },
                getParameter(param) {
                    return param === UNMASKED ? 'ANGLE (Apple, Apple M4)' : null
                },
            }),
        }),
    })
    assert.equal(validReads, 1)
    assert.equal(validExtReport.webgl2, true)
    assert.equal(validExtReport.renderer, 'ANGLE (Apple, Apple M4)')
    assert.equal(validExtReport.software, false)
})

test('draws.js pickIndex rejects unsafe integer lengths', () => {
    assert.throws(() => pickIndex(1, Number.MAX_SAFE_INTEGER + 1), RangeError)
    assert.throws(() => pickIndex(1, 1e30), RangeError)
    assert.equal(pickIndex(7, 5), 2)
})

test('enums.js mergeIntoEnums leaves mutable store unchanged when custom mergeEnumsFn throws', async () => {
    const store = createIsolatedEnumStore({ synth: { mode: { a: { type: 'Number', value: 0 } } } })
    const failedMerge = withEnumsStore(store, () =>
        mergeIntoEnums({ synth: { mode: { b: { type: 'Number', value: 1 } } } }, (target) => {
            target.poisoned = { type: 'Number', value: 99 }
            throw new Error('merge failed')
        })
    )
    await assert.rejects(() => failedMerge, /merge failed/)
    assert.equal(Object.hasOwn(store.mutable, 'poisoned'), false)
    const after = await withEnumsStore(store, () =>
        mergeIntoEnums({ synth: { mode: { c: { type: 'Number', value: 2 } } } })
    )
    assert.equal(Object.hasOwn(after, 'poisoned'), false)
    assert.equal(after.synth.mode.c.value, 2)
})

test('parser.js does not misclassify synth osc(freq: ...) as value oscillator under Array.prototype[0] pollution', () => {
    withArrayPrototypePollution(0, { type: 'Ident', name: 'sine' }, () => {
        const ast = parse(lex('search synth\nosc(freq: 2).write(o0)\nrender(o0)'))
        const call = ast.plans[0].chain[0]
        assert.equal(call.type, 'Call')
        assert.equal(call.name, 'osc')
        assert.equal(call.kwargs.freq.value, 2)
    })
})

test('unparser.js rejects BigInt/detached typed arrays, guards sparse vectors/chains, and ignores inherited oscillator/midi/audio fields', () => {
    assert.throws(() => formatValue(new BigInt64Array([1n, 2n, 3n]), { type: 'vec3' }), TypeError)
    assert.throws(() => formatValue(new BigUint64Array([1n, 2n, 3n]), { type: 'vec3' }), TypeError)

    const ab = new ArrayBuffer(12)
    const detached = new Float32Array(ab)
    structuredClone(ab, { transfer: [ab] })
    assert.throws(() => formatValue(detached, { type: 'vec3' }), TypeError)

    const sparseVec = [1]
    sparseVec[2] = 3
    withArrayPrototypePollution(1, 2, () => {
        const formatted = formatValue(sparseVec, { type: 'vec3' })
        assert.notEqual(formatted, 'vec3(1, , 3)')
        assert.notEqual(formatted, 'vec3(1, 2, 3)')

        const formattedArr = formatValue(sparseVec, null, {}, 'array')
        assert.equal(formattedArr, '[1, null, 3]')
    })

    const inheritedOsc = Object.assign(
        Object.create({ min: 0.25, max: 0.75, speed: 4, offset: 0.5, seed: 9 }),
        { type: 'Oscillator', oscType: 5 }
    )
    assert.equal(formatValue(inheritedOsc), 'osc(type: noise1d)')

    const inheritedMidi = Object.assign(
        Object.create({ mode: 5, cc: 7, min: 0.2, max: 0.8, sensitivity: 2, name: 'Leaked' }),
        { type: 'Midi', channel: 1 }
    )
    assert.equal(formatValue(inheritedMidi), 'midi(channel: 1)')

    const inheritedAudio = Object.assign(
        Object.create({ min: 0.2, max: 0.8, channel: 2, name: 'Leaked' }),
        { type: 'Audio', band: 0 }
    )
    assert.equal(formatValue(inheritedAudio), 'audio(band: low)')

    const sparseChain = [{ name: 'noise', args: [], kwargs: {} }]
    sparseChain.length = 2
    withArrayPrototypePollution(1, { name: 'leaked', args: [], kwargs: {} }, () => {
        assert.equal(unparseChain(sparseChain), 'noise()')
    })

    const sparseArrayLet = {
        searchNamespaces: ['synth'],
        plans: [],
        vars: [{
            name: 'arr',
            expr: {
                type: 'ArrayLiteral',
                elements: (() => { const a = [{ type: 'Number', value: 1 }]; a.length = 2; return a })(),
            },
        }],
    }
    withArrayPrototypePollution(1, { type: 'Number', value: 99 }, () => {
        assert.match(unparse(sparseArrayLet), /let arr = \[1\]/)
    })
})
