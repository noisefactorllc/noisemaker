import { augmentFrameMetrics, classifyEffectResult, parseArgs } from './test-harness.js'
import test from 'node:test'
import assert from 'node:assert/strict'

import { agreementProgram, compareFrames, effectCases, parameterCases } from './agreement-cases.mjs'
import { computeTemporalDiff } from './frame-metrics.js'
import { correctiveBaselines } from './corrective_baselines.js'
import { comparePerformanceReference } from './portable-performance-comparison.mjs'
import { pairMovedIds, renamedCollectionIds } from './portable-delivery-cases.mjs'
import {
    countDifferentPixels,
    hasParticleDeposits,
    presentedFramePlan,
    validateExecutionRefusal,
    validatePresentedFrame,
} from './portable-presented-frames.mjs'

function sparseWithProto(len, entries) {
    const arr = new Array(len)
    Object.setPrototypeOf(arr, Object.assign(Object.create(Array.prototype), entries))
    return arr
}

test('agreement-cases guards own properties on effect/definition/specs and sparse JS arrays in compareFrames', () => {
    const inheritedEffect = Object.create({
        namespace: 'synth',
        instance: { func: 'solid', globals: {} },
    })
    assert.throws(() => agreementProgram(inheritedEffect), TypeError)
    assert.throws(() => effectCases(inheritedEffect), TypeError)

    assert.deepEqual(
        parameterCases(Object.create({ globals: { x: { type: 'float', min: 0, max: 1 } } })),
        [{ name: 'default', params: {} }],
    )
    assert.deepEqual(
        parameterCases({
            globals: {
                bad: null,
                inherited: Object.create({ type: 'float', min: 0, max: 1 }),
            },
        }),
        [{ name: 'default', params: {} }],
    )

    const sparseFrameData = sparseWithProto(4, { 0: 255, 1: 0, 2: 0, 3: 255 })
    assert.throws(
        () => compareFrames(
            { width: 1, height: 1, data: sparseFrameData },
            { width: 1, height: 1, data: [0, 0, 0, 255] },
        ),
        RangeError,
    )
})

test('frame-metrics computeTemporalDiff rejects sparse arrays with inherited sample slots', () => {
    const sparseA = sparseWithProto(3, { 0: 10, 1: 20, 2: 30 })
    assert.throws(() => computeTemporalDiff(sparseA, [10, 20, 30]), /sparse|finite/i)
})

test('corrective_baselines rejects prototype-inherited identity fields and sparse/inherited hostGpus', () => {
    const validM4 = {
        renderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Unspecified Version)',
        vendor: 'apple',
        architecture: 'metal-3',
        device: '0x0000',
        description: 'Apple M4',
        hostGpus: [{ model: 'Apple M4', vendor: 'sppci_vendor_Apple' }],
    }
    assert.throws(() => correctiveBaselines(Object.create(validM4)), /Unsupported GPU/)
    assert.throws(
        () => correctiveBaselines({
            ...validM4,
            hostGpus: [Object.create({ model: 'Apple M4', vendor: 'sppci_vendor_Apple' })],
        }),
        /Unsupported GPU/,
    )
    assert.throws(
        () => correctiveBaselines({
            ...validM4,
            hostGpus: sparseWithProto(1, { 0: { model: 'Apple M4', vendor: 'sppci_vendor_Apple' } }),
        }),
        /Unsupported GPU/,
    )
})

test('portable-performance-comparison guards own options.effectIds and own reference.source', () => {
    assert.throws(
        () => comparePerformanceReference({}, {}, Object.create({ effectIds: ['synth/noise'] })),
        TypeError,
    )
    const inheritedSourceRef = Object.create({ source: '15c60822f6c234c994028f668e2b1e4e57909de9' })
    assert.throws(
        () => comparePerformanceReference(inheritedSourceRef, {}, { effectIds: ['synth/noise'] }),
        /Historical reference source changed/,
    )
})

test('portable-delivery-cases rejects sparse ID arrays and validates own member fields in renamedCollectionIds', () => {
    assert.throws(
        () => pairMovedIds(sparseWithProto(1, { 0: 'vj/foo' }), ['synth/foo']),
        TypeError,
    )
    assert.throws(() => renamedCollectionIds(null, [], []), TypeError)
    assert.throws(() => renamedCollectionIds(['a/b'], null, []), TypeError)
    assert.throws(
        () => renamedCollectionIds(
            ['a/b'],
            [Object.create({ id: 'a/b', name: 'B', shaders: ['glsl:1'] })],
            [{ id: 'a/c', name: 'B', shaders: ['glsl:1'] }],
        ),
        /missing collection|plain object/i,
    )
})

test('portable-presented-frames guards own fields, sparse pixel buffers, inherited options, and refusal objects', () => {
    assert.equal(hasParticleDeposits(Object.create({ effects: ['render/pointsRender'] })), false)

    const sparsePixels = sparseWithProto(4, { 0: 1, 1: 2, 2: 3, 3: 255 })
    assert.throws(() => countDifferentPixels(sparsePixels, [1, 2, 3, 255]), RangeError)

    const plan = presentedFramePlan(Object.create({ timeline: { frames: [0, 5] } }))
    assert.deepEqual(plan.frames, [0, 1, 2, 12])

    assert.throws(
        () => validatePresentedFrame(
            { presented: true, presentCount: 1, targetPassCount: 1, width: 1, height: 1, data: new Array(4) },
            [1, 1],
            { allowEmpty: true },
        ),
        /sparse|RGBA bytes|finite/i,
    )

    assert.throws(
        () => validatePresentedFrame(
            { presented: true, presentCount: 1, targetPassCount: 1, width: 1, height: 1, data: [0, 0, 0, 255] },
            [1, 1],
            Object.create({ allowEmpty: true }),
        ),
        /presented frame is empty/,
    )

    const validRefusal = {
        status: 'refused',
        refusal: { code: 'ERR_PORTABLE_EXECUTION_CAPABILITY', capability: 'cap', version: 1, uniform: 'viewMatrix' },
        renderAttempts: 1,
        targetPasses: 0,
        executedPasses: 0,
        presentations: 0,
        presentedFrames: 0,
        captures: [],
        frames: [],
        gpu: 'Apple M4',
    }
    assert.throws(
        () => validateExecutionRefusal(Object.create(validRefusal), { capability: 'cap', version: 1 }),
        /required capability was not refused/,
    )
})

test('test-harness guards throwing message/toStringTag getters, duplicate --effects, and NUL bytes in --backend', async () => {
    const poisonTag = Object.create(null)
    Object.defineProperty(poisonTag, Symbol.toStringTag, {
        get() { throw new Error('tag boom') },
    })
    const res = classifyEffectResult({ compile: poisonTag, render: 'ok' })
    assert.equal(res.passed, false)
    assert.ok(res.reasons.includes('compile: [unprintable]'))

    const poisonErr = Object.create(null)
    Object.defineProperty(poisonErr, 'message', {
        get() { throw new Error('message boom') },
    })
    Object.defineProperty(poisonErr, Symbol.toStringTag, {
        get() { throw new Error('tag boom') },
    })
    const frameResult = { status: 'ok', metrics: {} }
    await augmentFrameMetrics({ page: { evaluate: async () => { throw poisonErr } } }, frameResult)
    assert.equal(frameResult.metrics.temporal_probe_error, '[unprintable]')

    assert.throws(
        () => parseArgs(['--effects', 'synth/noise', '--effects', 'filter/tint']),
        /Duplicate flag: --effects/,
    )
    assert.throws(
        () => parseArgs(['--backend', 'webgl2\0bad']),
        /without NUL bytes/,
    )
    const combined = parseArgs(['filter/tint', '--effects', 'synth/noise', '--webgl2'])
    assert.deepEqual(combined.effects, ['filter/tint', 'synth/noise'])
})
