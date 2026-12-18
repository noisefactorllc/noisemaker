import test from 'node:test'
import assert from 'node:assert/strict'

import {
    auditCameraRenderer,
    createLegacy1xRenderLit3dEffect,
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

    assert.throws(() => createLegacy1xRenderLit3dEffect(null), TypeError)
    assert.throws(() => createLegacy1xRenderLit3dEffect(''), TypeError)
    assert.throws(() => createLegacy1xRenderLit3dEffect('   '), TypeError)
    assert.throws(() => createLegacy1xRenderLit3dEffect(123), TypeError)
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
