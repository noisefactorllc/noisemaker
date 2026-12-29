import test from 'node:test'
import assert from 'node:assert/strict'

import colorChapel from '../effects/scenery/colorChapel/definition.js'
import { compile } from '../src/lang/index.js'
import { withOpsMap } from '../src/lang/ops.js'
import { withStarterOps } from '../src/lang/validator.js'
import { agreementProgram, compareFrames, effectCases, parameterCases } from './agreement-cases.mjs'
import {
    computeTemporalDiff,
    isLowVariety,
    isNoAnimation,
} from './frame-metrics.js'
import {
    featureEntry,
    generateFrom,
    markGrammar,
    regionBody,
} from '../scripts/generate-stability-docs.mjs'

test('agreement isolates a generator used on multiple surfaces of a scene', () => {
    const instance = { func: 'tile', globals: { gain: { type: 'float', default: 1 } } }
    const effect = { namespace: 'scenery', instance }
    const surfaces = 'search scenery\n tile(gain: 0.2).write(o1)\n tile(gain: 0.8).write(o2)\n'
    const scene = 'scene(mesh("box").material(surface(o1)), mesh("sphere").material(surface(o2))).write(o0)\nrender(o0)'
    const authored = { ...effect, instance: { ...instance, defaultProgram: surfaces + scene } }
    for (const params of [{}, { gain: 0.6 }]) {
        assert.equal(agreementProgram(authored, params), agreementProgram(effect, params))
    }
    assert.equal(authored.instance.defaultProgram, surfaces + scene)
    assert.throws(() => agreementProgram({ ...effect, instance: {
        ...instance, defaultProgram: surfaces + 'render(o1)'
    } }), /Expected one target call/)
})

test('agreement starts Color Chapel on its own even though it accepts chain input', () => {
    const source = agreementProgram({ namespace: 'scenery', instance: colorChapel })
    const op = 'scenery.colorChapel'
    const program = withOpsMap({ [op]: { name: 'colorChapel', args: [] } }, () =>
        withStarterOps(new Set([op]), () => compile(source)))
    assert.deepEqual(program.diagnostics.filter(d => d.severity === 'error'), [])
    assert.equal(program.plans[0].chain[0].op, op)
})

test('agreement-cases.mjs compareFrames rejects NaN/non-finite channels, non-safe-integer dimensions, and invalid frame buffers', () => {
    assert.throws(() => compareFrames(null, { width: 1, height: 1, data: [0, 0, 0, 255] }), /width, height, and data|Frame/i)
    assert.throws(() => compareFrames({ width: 1, height: 1, data: 'bad!' }, { width: 1, height: 1, data: [0, 0, 0, 255] }), /typed array or array/i)
    assert.throws(
        () => compareFrames(
            { width: Number.MAX_SAFE_INTEGER + 1, height: 1, data: new Uint8Array(4) },
            { width: Number.MAX_SAFE_INTEGER + 1, height: 1, data: new Uint8Array(4) },
        ),
        /Frame dimensions differ or are empty/i,
    )
    assert.throws(
        () => compareFrames(
            { width: 1, height: 1, data: [NaN, 0, 0, 255] },
            { width: 1, height: 1, data: [0, 0, 0, 255] },
        ),
        /Non-finite/i,
    )
    assert.throws(
        () => compareFrames(
            { width: 1, height: 1, data: [0, 0, 0, 255] },
            { width: 1, height: 1, data: [Infinity, 0, 0, 255] },
        ),
        /Non-finite/i,
    )
})

test('stability docs reject inherited entries in sparse arrays and accept iterables', () => {
    const entries = [['one.rst', 'line']]
    const sparse = Object.setPrototypeOf(Array(1), entries)
    assert.throws(() => generateFrom(sparse, {}, {}), TypeError)
    for (const input of [entries, new Map(entries), entries.values()]) {
        assert.equal(generateFrom(input, {}, {}).get('one.rst'), 'line')
    }
})

test('generate-stability-docs.mjs rejects array features/prose and malformed feature prose entries or text tuples', () => {
    assert.throws(() => featureEntry('doc.rst', 'scene.fog', []), TypeError)
    assert.throws(() => featureEntry('doc.rst', 'scene.fog', { 'scene.fog': [] }), TypeError)
    assert.throws(() => featureEntry('doc.rst', 'scene.fog', { 'scene.fog': { title: 'Fog' } }), TypeError)
    assert.throws(() => regionBody('doc.rst', 'scene.fog', {}, []), TypeError)
    assert.throws(() => markGrammar('   Prod ::= "x"', []), TypeError)
    assert.throws(() => generateFrom([null], {}, {}), TypeError)
    assert.throws(() => generateFrom([[123, 'body']], {}, {}), TypeError)
})

test('frame-metrics.js rejects non-triple lengths, non-finite samples, negative temporalDiff, and unsafe integer uniqueColors', () => {
    assert.throws(() => computeTemporalDiff([0, 1], [0, 1]), /multiple of 3/i)
    assert.throws(() => computeTemporalDiff([NaN, 0, 0], [0, 0, 0]), /finite/i)
    assert.throws(() => computeTemporalDiff([0, 0, 0], [Infinity, 0, 0]), /finite/i)
    assert.throws(() => isNoAnimation(-0.01), /non-negative|finite/i)
    assert.throws(() => isLowVariety(Number.MAX_SAFE_INTEGER + 1), /non-negative|safe integer/i)
})

test('agreement-cases.mjs rejects detached frame buffers, dimension overflow, inherited frame fields, sparse vec defaults, and NUL identifiers', () => {
    const valid = { width: 1, height: 1, data: [0, 0, 0, 255] }

    const detachedA = new Uint8Array(4)
    structuredClone(detachedA.buffer, { transfer: [detachedA.buffer] })
    assert.throws(
        () => compareFrames({ width: 1, height: 1, data: detachedA }, valid),
        (err) => err instanceof TypeError && /detached/i.test(err.message),
    )

    const detachedB = new Uint8Array(4)
    structuredClone(detachedB.buffer, { transfer: [detachedB.buffer] })
    assert.throws(
        () => compareFrames(valid, { width: 1, height: 1, data: detachedB }),
        (err) => err instanceof TypeError && /detached/i.test(err.message),
    )

    assert.throws(
        () => compareFrames(
            { width: 100_000_000, height: 100_000_000, data: new Uint8Array(4) },
            { width: 100_000_000, height: 100_000_000, data: new Uint8Array(4) },
        ),
        (err) => err instanceof RangeError && /overflow/i.test(err.message),
    )

    assert.throws(
        () => compareFrames(Object.create(valid), valid),
        (err) => err instanceof TypeError && /typed array or array/i.test(err.message),
    )
    assert.throws(
        () => compareFrames(valid, Object.create(valid)),
        (err) => err instanceof TypeError && /typed array or array/i.test(err.message),
    )
    assert.throws(
        () => compareFrames(Object.assign(Object.create({ width: 1 }), { height: 1, data: [0, 0, 0, 255] }), valid),
        /Frame dimensions differ or are empty/i,
    )
    assert.throws(
        () => compareFrames(Object.assign(Object.create({ height: 1 }), { width: 1, data: [0, 0, 0, 255] }), valid),
        /Frame dimensions differ or are empty/i,
    )
    assert.throws(
        () => compareFrames(valid, Object.assign(Object.create({ width: 1 }), { height: 1, data: [0, 0, 0, 255] })),
        /Frame dimensions differ or are empty/i,
    )
    assert.throws(
        () => compareFrames(valid, Object.assign(Object.create({ height: 1 }), { width: 1, data: [0, 0, 0, 255] })),
        /Frame dimensions differ or are empty/i,
    )

    const sparseVec = new Array(3)
    Object.setPrototypeOf(sparseVec, Object.assign(Object.create(Array.prototype), { 0: 0, 1: 0, 2: 0 }))
    assert.deepEqual(
        parameterCases({ globals: { tint: { type: 'vec3', default: sparseVec, min: -1, max: 1 } } }),
        [{ name: 'default', params: {} }],
    )

    assert.throws(
        () => agreementProgram({ namespace: 'synth\0bad', instance: { func: 'noise', globals: {} } }),
        (err) => err instanceof TypeError && /NUL/i.test(err.message),
    )
    assert.throws(
        () => agreementProgram({ namespace: 'synth', instance: { func: 'noise\0bad', globals: {} } }),
        (err) => err instanceof TypeError && /NUL/i.test(err.message),
    )
    assert.throws(
        () => effectCases({ namespace: 'synth\0bad', instance: { func: 'noise', globals: {} } }),
        (err) => err instanceof TypeError && /NUL/i.test(err.message),
    )
    assert.throws(
        () => effectCases({ namespace: 'synth', instance: { func: 'noise\0bad', globals: {} } }),
        (err) => err instanceof TypeError && /NUL/i.test(err.message),
    )
})

test('frame-metrics.js computeTemporalDiff rejects sample delta and accumulator overflow', () => {
    assert.throws(
        () => computeTemporalDiff([1e308, 0, 0], [-1e308, 0, 0]),
        { name: 'RangeError', message: /sample delta overflowed finite range/ },
    )
    assert.throws(
        () => computeTemporalDiff([1e308, 1e308, 0], [0, 0, 0]),
        { name: 'RangeError', message: /accumulated sample diff overflowed finite range/ },
    )
    assert.equal(computeTemporalDiff([10, 20, 30], [10, 20, 30]), 0)
    assert.equal(computeTemporalDiff([0, 0, 0], [255, 255, 255]), 1)
})
