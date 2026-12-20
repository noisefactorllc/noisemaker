import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
    compareSeamFrames,
    irregularSteps,
    measureLoopSeam,
    renderSeamFrames,
    seamFrames,
    seamFrameTime,
} from '../../scripts/lib/loop-seam.mjs'
import {
    checkCatalogLoops,
    checkEffectLoop,
    measureExactLoopSeam,
    measureLoopMotion,
    measureNoiseLoopSeam,
    measurePlaybackWrap,
    validateTimeEvenReview,
} from '../../scripts/lib/w25-loop-check.mjs'
import {
    convertEffects,
    wrapperDrift,
    wrapperFor,
} from '../../scripts/migrate-portable-effects.mjs'
import { recordPerformanceReference } from '../../scripts/record-portable-performance-reference.mjs'

function withPrototypePollution(entries, fn) {
    const saved = []
    for (const [target, key, value] of entries) {
        const had = Object.hasOwn(target, key)
        const desc = had ? Object.getOwnPropertyDescriptor(target, key) : null
        saved.push([target, key, had, desc])
        Object.defineProperty(target, key, {
            value,
            writable: true,
            enumerable: true,
            configurable: true,
        })
    }
    const restore = () => {
        for (let i = saved.length - 1; i >= 0; i--) {
            const [target, key, had, desc] = saved[i]
            if (had) Object.defineProperty(target, key, desc)
            else delete target[key]
        }
    }
    let result
    try {
        result = fn()
    } catch (err) {
        restore()
        throw err
    }
    if (result && typeof result.then === 'function') {
        return result.finally(restore)
    }
    restore()
    return result
}

test('loop-seam enforces own-property options, sparse-array guards, and Symbol-safe formatting', async () => {
    // Symbol arguments format cleanly instead of throwing raw Symbol coercion TypeError
    assert.throws(() => seamFrameTime(Symbol('k'), 60, 0), /Invalid frame index: Symbol\(k\)/)
    assert.throws(() => seamFrames(Symbol('f'), 0), /Invalid frame count: Symbol\(f\)/)

    // irregularSteps must flag sparse holes even when Array.prototype[0] is polluted
    withPrototypePollution([[Array.prototype, 0, 1 / 600]], () => {
        const sparse = new Array(2)
        sparse[1] = 1 / 600
        const bad = irregularSteps(sparse, 600)
        assert.equal(bad.length, 1)
        assert.equal(bad[0].frame, 0)
        assert.equal(bad[0].step, undefined)
    })

    // compareSeamFrames must reject sparse pixel arrays even when Array.prototype[0] is polluted
    withPrototypePollution([[Array.prototype, 0, 0]], () => {
        const sparsePixels = new Array(4)
        sparsePixels[1] = 0
        sparsePixels[2] = 0
        sparsePixels[3] = 255
        assert.throws(
            () => compareSeamFrames(
                { width: 1, height: 1, data: sparsePixels },
                { width: 1, height: 1, data: [0, 0, 0, 255] },
            ),
            /Non-finite pixel channel at index 0/,
        )
    })

    // renderSeamFrames ignores inherited data options (pipeline, frames, warmupLoops, from, to)
    const inheritedRenderOpts = Object.create({
        pipeline: { frameIndex: 0, globalUniforms: { deltaTime: 1 / 60 }, backend: { waitForIdle: async () => {} } },
        frames: 60,
        warmupLoops: 0,
        from: 0,
        to: 0,
    })
    inheritedRenderOpts.render = async () => {}
    await assert.rejects(() => renderSeamFrames(inheritedRenderOpts), /requires a pipeline object/)

    // measureLoopSeam ignores inherited invalid options and rejects sparse effects/meshInputs/seekFrames
    await assert.rejects(
        () => measureLoopSeam('search synth\nnoise().write(o0)\nrender(o0)', { effects: new Array(1) }),
        TypeError,
    )
    await assert.rejects(
        () => measureLoopSeam('search synth\nnoise().write(o0)\nrender(o0)', { meshInputs: new Array(1) }),
        TypeError,
    )
    await assert.rejects(
        () => measureLoopSeam('search synth\nnoise().write(o0)\nrender(o0)', { meshInputs: [Object.create({ path: 'a.obj', mesh: 'm0' })] }),
        TypeError,
    )
    await assert.rejects(
        () => measureLoopSeam('search synth\nnoise().write(o0)\nrender(o0)', { shared: Object.create({ baseUrl: 'http://127.0.0.1:1', browser: {} }) }),
        TypeError,
    )
    await assert.rejects(
        () => measureLoopSeam('search synth\nnoise().write(o0)\nrender(o0)', { seekFrames: new Array(1) }),
        /Invalid seek frame/,
    )
    // Inherited invalid backend/out on options prototype must not override own invalid check (fails on own bad backend)
    const inheritedMeasure = Object.create({ backend: 'invalid-proto', out: '\0bad', frames: -5 })
    inheritedMeasure.seekFrames = [Symbol('sf')]
    await assert.rejects(
        () => measureLoopSeam('search synth\nnoise().write(o0)\nrender(o0)', inheritedMeasure),
        /Invalid seek frame: Symbol\(sf\)/,
    )
})

test('loop-seam guards inherited render/settle/inspectMotion/frame fields, BigInt buffers, and unsafe integer options', async () => {
    const mkPipeline = () => ({
        frameIndex: 0,
        globalUniforms: { deltaTime: 1 / 60 },
        backend: { waitForIdle: async () => {} },
    })

    // renderSeamFrames must reject inherited render callback
    const inheritedRender = Object.assign(
        Object.create({ render: async () => {} }),
        { pipeline: mkPipeline(), frames: 60, warmupLoops: 0, from: 0, to: 0 },
    )
    await assert.rejects(() => renderSeamFrames(inheritedRender), /requires a render function/)

    // renderSeamFrames must ignore inherited invalid settle
    const p = mkPipeline()
    const inheritedSettle = Object.assign(
        Object.create({ settle: 'not-a-function' }),
        {
            pipeline: p,
            render: async () => { p.frameIndex++ },
            frames: 60,
            warmupLoops: 0,
            from: 0,
            to: 0,
        },
    )
    const steps = await renderSeamFrames(inheritedSettle)
    assert.deepEqual(steps, [1 / 60])

    // compareSeamFrames must reject BigInt typed arrays and inherited width/height/data
    assert.throws(
        () => compareSeamFrames(
            { width: 1, height: 1, data: new BigInt64Array(4) },
            { width: 1, height: 1, data: [0, 0, 0, 255] },
        ),
        /Frame data must be a typed array or array/,
    )
    assert.throws(
        () => compareSeamFrames(
            { width: 1, height: 1, data: [0, 0, 0, 255] },
            { width: 1, height: 1, data: new BigUint64Array(4) },
        ),
        /Frame data must be a typed array or array/,
    )
    assert.throws(
        () => compareSeamFrames(
            Object.create({ width: 1, height: 1, data: [0, 0, 0, 255] }),
            { width: 1, height: 1, data: [0, 0, 0, 255] },
        ),
        /Both frames must provide width, height, and data/,
    )
    assert.throws(
        () => compareSeamFrames(
            Object.assign(Object.create({ width: 1, height: 1 }), { data: [0, 0, 0, 255] }),
            { width: 1, height: 1, data: [0, 0, 0, 255] },
        ),
        /Frame dimensions differ or are empty/,
    )

    // measureLoopSeam ignores inherited invalid inspectMotion and rejects unsafe integer dimensions/counts
    const inheritedInspect = Object.assign(
        Object.create({ inspectMotion: 'not-a-function' }),
        { seekFrames: [Symbol('sf')] },
    )
    await assert.rejects(
        () => measureLoopSeam('search synth\nnoise().write(o0)\nrender(o0)', inheritedInspect),
        /Invalid seek frame: Symbol\(sf\)/,
    )
    await assert.rejects(
        () => measureLoopSeam('search synth\nnoise().write(o0)\nrender(o0)', { width: Number.MAX_SAFE_INTEGER + 10 }),
        /width must be an integer/i,
    )
    await assert.rejects(
        () => measureLoopSeam('search synth\nnoise().write(o0)\nrender(o0)', { frames: Number.MAX_SAFE_INTEGER + 10 }),
        /frames must be an integer/i,
    )
})

test('w25-loop-check enforces own-property reviews, options, shader stages, sparse arrays, and Symbol formatting', async () => {
    const validShaders = { main: { glsl: 'sin(time)', wgsl: 'sin(time)' } }

    // Inherited review fields must never pass validateTimeEvenReview
    assert.throws(
        () => validateTimeEvenReview('synth/test', Object.create({ reviewer: 'rev', glsl: 'sin(time)', wgsl: 'sin(time)' }), validShaders),
        /missing time-even reviewer/,
    )
    assert.throws(
        () => validateTimeEvenReview('synth/test', Object.assign(Object.create({ glsl: 'sin(time)', wgsl: 'sin(time)' }), { reviewer: 'rev' }), validShaders),
        /missing or stale time-even glsl expression/,
    )
    // Inherited shader stage text or array program must never satisfy validateTimeEvenReview
    assert.throws(
        () => validateTimeEvenReview(
            'synth/test',
            { reviewer: 'rev', glsl: 'sin(time)', wgsl: 'sin(time)' },
            { main: Object.create({ glsl: 'sin(time)', wgsl: 'sin(time)' }) },
        ),
        /missing or stale time-even glsl expression/,
    )
    assert.throws(
        () => validateTimeEvenReview(
            'synth/test',
            { reviewer: 'rev', glsl: 'sin(time)', wgsl: 'sin(time)' },
            { main: Object.assign([], { glsl: 'sin(time)', wgsl: 'sin(time)' }) },
        ),
        /missing or stale time-even glsl expression/,
    )

    // measureLoopMotion ignores inherited review / zeroSpeed / maxPixelsAbove2 on options prototype
    const pixel = (v) => ({ width: 1, height: 1, data: new Uint8Array([v, v, v, 255]) })
    const timeEvenSample = async (phase) => pixel(Math.round(Math.sin(phase * Math.PI) * 200))
    const pollutedMotionOpts = Object.create({ review: { reviewer: 'spoofed' }, zeroSpeed: true, maxPixelsAbove2: -1 })
    const motionRes = await measureLoopMotion(pixel(0), timeEvenSample, pollutedMotionOpts)
    assert.equal(motionRes.kind, 'time-even')
    assert.equal(motionRes.review, null)
    assert.equal(motionRes.passed, false)

    // Symbol maxPixelsAbove2 / frames format cleanly
    await assert.rejects(() => measureLoopMotion(pixel(0), timeEvenSample, { maxPixelsAbove2: Symbol('px') }), /Invalid maxPixelsAbove2: Symbol\(px\)/)
    await assert.rejects(() => measurePlaybackWrap(Symbol('fr'), timeEvenSample), /Invalid playback wrap frame count: Symbol\(fr\)/)
    await assert.rejects(() => measurePlaybackWrap(60, timeEvenSample, Symbol('mp')), /Invalid maxPixelsAbove2: Symbol\(mp\)/)

    // measurePlaybackWrap ignores polluted sparse rate holes
    await withPrototypePollution([[Array.prototype, 0, 4]], async () => {
        const sparseRates = new Array(1)
        const wrapRes = await measurePlaybackWrap(60, async () => pixel(0), 0, sparseRates)
        assert.equal(wrapRes.interiorSteps.length, 1)
        assert.equal(wrapRes.interiorSteps[0].frame, Math.floor(60 / 6))
    })

    // measureExactLoopSeam and measureNoiseLoopSeam ignore inherited options and format Symbol values cleanly
    await assert.rejects(
        () => measureExactLoopSeam('search synth\nnoise().write(o0)\nrender(o0)', Object.assign(Object.create({ warmupSteps: -5 }), { maxPixelsAbove2: Symbol('ex') })),
        /Invalid maxPixelsAbove2: Symbol\(ex\)/,
    )
    await assert.rejects(
        () => measureNoiseLoopSeam('search synth\nnoise().write(o0)\nrender(o0)', Object.assign(Object.create({ width: -1, backend: 'bad' }), { warmupSteps: Symbol('ws') })),
        /Invalid warmupSteps: Symbol\(ws\)/,
    )
    await assert.rejects(
        () => measureNoiseLoopSeam('search synth\nnoise().write(o0)\nrender(o0)', { effects: new Array(1) }),
        TypeError,
    )
    await assert.rejects(
        () => measureNoiseLoopSeam('search synth\nnoise().write(o0)\nrender(o0)', { meshInputs: [Object.create({ path: 'a.obj', mesh: 'm0' })] }),
        TypeError,
    )
    await assert.rejects(
        () => measureNoiseLoopSeam('search synth\nnoise().write(o0)\nrender(o0)', { shared: Object.create({ baseUrl: 'http://127.0.0.1:1', browser: {} }) }),
        TypeError,
    )

    // checkEffectLoop ignores inherited levelOverride/dsl and formats Symbol levelOverride cleanly
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'w25-loop-own-'))
    try {
        await assert.rejects(
            () => checkEffectLoop(tmpRoot, 'synth/missing', Object.assign(Object.create({ dsl: 'bad' }), { levelOverride: Symbol('lv') })),
            /Invalid levelOverride: Symbol\(lv\)/,
        )
        await assert.rejects(
            () => checkEffectLoop(tmpRoot, 'synth/missing', Object.create({ levelOverride: 'invalid-proto', dsl: 'search synth\nnoise().write(o0)\nrender(o0)' })),
            /No DSL program available/,
        )
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true })
    }

    // checkCatalogLoops rejects NUL bytes in repoRoot, sparse ids arrays, and ignores inherited ids
    await assert.rejects(() => checkCatalogLoops('/tmp/bad\0root', {}), /NUL/)
    await assert.rejects(() => checkCatalogLoops(os.tmpdir(), { ids: new Array(1) }), TypeError)
    await assert.rejects(
        () => checkCatalogLoops(os.tmpdir(), Object.assign(Object.create({ ids: 'not-an-array' }), { log: 'not-a-fn' })),
        /log must be a function/,
    )
})

test('migrate-portable-effects and record-portable-performance-reference enforce own-property options and non-array records', async () => {
    // wrapperFor rejects non-plain-object shapes
    const badShapes = new Map([['synth/noise', []]])
    assert.throws(() => wrapperFor('synth/noise', os.tmpdir(), badShapes), /export kind|plain object/)

    // wrapperDrift ignores inherited effectsRoot/shapes on options prototype
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate-own-'))
    try {
        const protoOpts = Object.create({ effectsRoot: '\0bad', shapes: null })
        protoOpts.effectsRoot = emptyDir
        assert.deepEqual(wrapperDrift(protoOpts), [])

        // convertEffects rejects sparse ids arrays and ignores inherited effectsRoot/shapes
        await assert.rejects(() => convertEffects(new Array(1), { effectsRoot: emptyDir, shapes: new Map() }), /invalid effect ID|non-empty/)
        await assert.rejects(
            () => convertEffects([Symbol('eff')], { effectsRoot: emptyDir, shapes: new Map() }),
            /Symbol\(eff\): invalid effect ID/,
        )
        const inheritedConvertOpts = Object.create({ effectsRoot: '\0bad', shapes: 'not-a-map' })
        inheritedConvertOpts.effectsRoot = emptyDir
        await assert.rejects(() => convertEffects(['not-valid'], inheritedConvertOpts), /invalid effect ID/)

        // recordPerformanceReference ignores inherited output/bundles/effects
        await assert.rejects(
            () => recordPerformanceReference(emptyDir, Object.create({ output: '/tmp/o.json', bundles: '/tmp/b' })),
            /output/,
        )
    } finally {
        fs.rmSync(emptyDir, { recursive: true, force: true })
    }
})
