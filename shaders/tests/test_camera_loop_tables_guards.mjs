import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
    auditCameraRenderer,
    readCameraRenderer,
    evaluateCameraFailures,
} from '../../scripts/lib/w25-camera.mjs'
import {
    checkCatalogLoops,
    checkEffectLoop,
    measureExactLoopSeam,
    measureNoiseLoopSeam,
    scanCatalogLoopTerms,
    validateTimeEvenReview,
} from '../../scripts/lib/w25-loop-check.mjs'
import {
    describeSchemaNode,
    parseGeneratePortableTablesArgs,
} from '../scripts/generate-portable-tables.mjs'

test('w25-camera validates effectId, rotationRange specs, waveFileOverride, failingIds entries, and repoRoot', () => {
    assert.throws(() => auditCameraRenderer('', { definition: {}, shaders: {} }), TypeError)
    assert.throws(() => auditCameraRenderer('   ', { definition: {}, shaders: {} }), TypeError)
    assert.throws(() => auditCameraRenderer(null, { definition: {}, shaders: {} }), TypeError)
    assert.throws(() => auditCameraRenderer(123, { definition: {}, shaders: {} }), TypeError)

    const validDef = {
        capabilities: [{ id: 'noisemaker/program-camera', version: 1 }],
        globals: {
            rotation: { type: 'vec3', min: 0, max: 360, ui: { control: 'vector3' } },
        },
    }
    const validShaders = { main: { glsl: 'viewMatrix', wgsl: 'viewMatrix' } }
    for (const badRange of ['0..360', [0], [Number.NaN, 360], [360, 0], [180, 180]]) {
        const res = auditCameraRenderer('render/custom', {
            definition: validDef,
            shaders: validShaders,
            spec: {
                requiredVec3: ['rotation'],
                requiredViewGlobals: ['viewMatrix'],
                rotationRange: badRange,
            },
        })
        assert.equal(res.ok, false, `expected failure for rotationRange=${JSON.stringify(badRange)}`)
        assert.ok(
            res.problems.some((p) => /rotationRange/i.test(p)),
            `expected rotationRange problem, got: ${res.problems.join('; ')}`,
        )
    }

    const fakeWave = { expectedFailures: { camera: [] }, checks: { camera: {} } }
    assert.throws(() => evaluateCameraFailures([], undefined, []), TypeError)
    assert.throws(() => evaluateCameraFailures([], undefined, 'bad'), TypeError)
    assert.throws(() => evaluateCameraFailures([], undefined, 42), TypeError)
    assert.throws(() => evaluateCameraFailures([], '', fakeWave), TypeError)
    assert.throws(() => evaluateCameraFailures([], '   ', fakeWave), TypeError)
    assert.throws(() => evaluateCameraFailures([], null, fakeWave), TypeError)
    assert.throws(() => evaluateCameraFailures([123], undefined, fakeWave), TypeError)
    assert.throws(() => evaluateCameraFailures(['   '], undefined, fakeWave), TypeError)
    assert.throws(() => evaluateCameraFailures([null], undefined, fakeWave), TypeError)

    assert.throws(() => readCameraRenderer('render/renderLit3d', null), TypeError)
    assert.throws(() => readCameraRenderer('render/renderLit3d', ''), TypeError)
    assert.throws(() => readCameraRenderer('render/renderLit3d', '   '), TypeError)
    assert.throws(() => readCameraRenderer('render/renderLit3d', 123), TypeError)
})

test('w25-loop-check validates repoRoot, effectId, review, options, levelOverride, and bounds before launching a browser', async () => {
    await assert.rejects(() => scanCatalogLoopTerms(null), TypeError)
    await assert.rejects(() => scanCatalogLoopTerms(''), TypeError)
    await assert.rejects(() => scanCatalogLoopTerms('   '), TypeError)
    await assert.rejects(() => scanCatalogLoopTerms(42), TypeError)

    assert.throws(() => validateTimeEvenReview('', { reviewer: 'rev', glsl: 'sin(time)', wgsl: 'sin(time)' }, {}), TypeError)
    assert.throws(() => validateTimeEvenReview('   ', { reviewer: 'rev', glsl: 'sin(time)', wgsl: 'sin(time)' }, {}), TypeError)
    assert.throws(() => validateTimeEvenReview(null, { reviewer: 'rev', glsl: 'sin(time)', wgsl: 'sin(time)' }, {}), TypeError)
    const arrayReview = []
    arrayReview.reviewer = 'rev'
    arrayReview.glsl = 'sin(time)'
    arrayReview.wgsl = 'sin(time)'
    assert.throws(() => validateTimeEvenReview('synth/test', arrayReview, { main: { glsl: 'sin(time)', wgsl: 'sin(time)' } }), TypeError)

    await assert.rejects(() => measureExactLoopSeam('', {}), TypeError)
    await assert.rejects(() => measureExactLoopSeam('   ', {}), TypeError)
    await assert.rejects(() => measureExactLoopSeam('noise()', []), TypeError)
    await assert.rejects(() => measureExactLoopSeam('noise()', 'bad'), TypeError)
    await assert.rejects(() => measureExactLoopSeam('noise()', { maxPixelsAbove2: -1 }), /maxPixelsAbove2/)
    await assert.rejects(() => measureExactLoopSeam('noise()', { warmupSteps: -1 }), /warmupSteps/)

    await assert.rejects(() => measureNoiseLoopSeam('', {}), TypeError)
    await assert.rejects(() => measureNoiseLoopSeam('   ', {}), TypeError)
    await assert.rejects(() => measureNoiseLoopSeam('noise()', []), TypeError)
    await assert.rejects(() => measureNoiseLoopSeam('noise()', 'bad'), TypeError)
    await assert.rejects(() => measureNoiseLoopSeam('noise()', { width: 0 }), /width/i)
    await assert.rejects(() => measureNoiseLoopSeam('noise()', { height: -4 }), /height/i)
    await assert.rejects(() => measureNoiseLoopSeam('noise()', { warmupSteps: 1.5 }), /warmupSteps/i)
    await assert.rejects(() => measureNoiseLoopSeam('noise()', { maxPixelsAbove2: Number.NaN }), /maxPixelsAbove2/i)

    await assert.rejects(() => checkEffectLoop('', 'synth/noise'), TypeError)
    await assert.rejects(() => checkEffectLoop('   ', 'synth/noise'), TypeError)
    await assert.rejects(() => checkEffectLoop('/repo', '../escape'), /Invalid effectId|escapes/i)
    await assert.rejects(() => checkEffectLoop('/repo', 'onlyone'), /Invalid effectId/i)
    await assert.rejects(() => checkEffectLoop('/repo', null), /Invalid effectId/i)
    await assert.rejects(() => checkEffectLoop('/repo', 'synth/noise', []), TypeError)
    await assert.rejects(() => checkEffectLoop('/repo', 'synth/noise', { levelOverride: 'bogus' }), /levelOverride/i)
    await assert.rejects(() => checkEffectLoop('/repo', 'synth/noise', { dsl: '   ' }), TypeError)

    await assert.rejects(() => checkCatalogLoops(''), TypeError)
    await assert.rejects(() => checkCatalogLoops('   '), TypeError)
    await assert.rejects(() => checkCatalogLoops('/repo', []), TypeError)
    await assert.rejects(() => checkCatalogLoops('/repo', { ids: 'synth/noise' }), TypeError)
    await assert.rejects(() => checkCatalogLoops('/repo', { ids: [123] }), TypeError)
    await assert.rejects(() => checkCatalogLoops('/repo', { ids: ['   '] }), TypeError)
    await assert.rejects(() => checkCatalogLoops('/repo', { log: 'not-a-fn' }), TypeError)
})

test('generate-portable-tables rejects non-string CLI args and non-plain defs, seen, or items schema values', () => {
    assert.throws(() => parseGeneratePortableTablesArgs([123]), TypeError)
    assert.throws(() => parseGeneratePortableTablesArgs(['--check', null]), TypeError)

    assert.throws(() => describeSchemaNode({ type: 'boolean' }, null), TypeError)
    assert.throws(() => describeSchemaNode({ type: 'boolean' }, []), TypeError)
    assert.throws(() => describeSchemaNode({ type: 'boolean' }, 'bad'), TypeError)

    assert.throws(() => describeSchemaNode({ type: 'boolean' }, {}, null), TypeError)
    assert.throws(() => describeSchemaNode({ type: 'boolean' }, {}, []), TypeError)
    assert.throws(() => describeSchemaNode({ type: 'boolean' }, {}, {}), TypeError)

    assert.throws(() => describeSchemaNode({ type: 'array', items: null }, {}), TypeError)
    assert.throws(() => describeSchemaNode({ type: 'array', items: [] }, {}), TypeError)
    assert.throws(() => describeSchemaNode({ type: 'array', items: 'string' }, {}), TypeError)
})

test('w25-loop-check guards throwing Symbol.toStringTag formatting, scanCatalogLoopTerms effectsRoot wiring, and waves.scopeSets.looping validation', async () => {
    const hostile = {
        toString() { throw new Error('str-boom') },
        get [Symbol.toStringTag]() { throw new Error('tag-boom') },
    }
    const nullProtoHostile = Object.create(null)
    Object.defineProperty(nullProtoHostile, Symbol.toStringTag, {
        get() { throw new Error('tag-boom') },
    })

    await assert.rejects(() => checkEffectLoop('/repo', hostile), /Invalid effectId: \[unformattable\]/)
    await assert.rejects(() => checkEffectLoop('/repo', nullProtoHostile), /Invalid effectId: \[unformattable\]/)
    await assert.rejects(
        () => checkEffectLoop('/repo', 'synth/noise', { levelOverride: hostile }),
        /Invalid levelOverride: \[unformattable\]/,
    )
    await assert.rejects(
        () => measureExactLoopSeam('noise()', { warmupSteps: hostile }),
        /Invalid warmupSteps: \[unformattable\]/,
    )
    await assert.rejects(
        () => measureNoiseLoopSeam('noise()', { width: nullProtoHostile }),
        /Invalid width: \[unformattable\]/,
    )

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'w25-loop-check-guards-'))
    const effectsDir = path.join(tmpRoot, 'shaders', 'effects')
    const wavesDir = path.join(tmpRoot, 'shaders', 'tests', 'fixtures', 'w25')
    const wavesPath = path.join(wavesDir, 'waves.json')
    try {
        await assert.rejects(() => scanCatalogLoopTerms(tmpRoot), { code: 'ENOENT' })

        fs.mkdirSync(effectsDir, { recursive: true })
        const emptyRes = await scanCatalogLoopTerms(tmpRoot)
        assert.equal(emptyRes.scanned, 0)
        assert.deepEqual(emptyRes.failingIds, [])
        assert.equal(emptyRes.failures.size, 0)

        fs.mkdirSync(wavesDir, { recursive: true })
        fs.writeFileSync(wavesPath, JSON.stringify({ scopeSets: { looping: 'not-an-array' } }))
        await assert.rejects(() => scanCatalogLoopTerms(tmpRoot), TypeError)

        fs.writeFileSync(wavesPath, JSON.stringify({ scopeSets: { looping: [123] } }))
        await assert.rejects(() => scanCatalogLoopTerms(tmpRoot), TypeError)

        fs.writeFileSync(wavesPath, JSON.stringify({ scopeSets: { looping: ['   '] } }))
        await assert.rejects(() => scanCatalogLoopTerms(tmpRoot), TypeError)

        fs.writeFileSync(wavesPath, JSON.stringify({ scopeSets: {} }))
        const prevLooping = Object.getOwnPropertyDescriptor(Object.prototype, 'looping')
        Object.defineProperty(Object.prototype, 'looping', {
            value: ['forged/loop'],
            configurable: true,
            writable: true,
        })
        try {
            const pollutedRes = await scanCatalogLoopTerms(tmpRoot)
            assert.equal(pollutedRes.scanned, 0)
            assert.deepEqual(pollutedRes.failingIds, [])
        } finally {
            if (prevLooping) Object.defineProperty(Object.prototype, 'looping', prevLooping)
            else delete Object.prototype.looping
        }
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
})
