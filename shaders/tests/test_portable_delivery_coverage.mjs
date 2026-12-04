import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { prepareDeliveryCases } from './portable-delivery-cases.mjs'
import * as coverage from './portable-presented-frames.mjs'

const ids = ['filter/example', 'synth/example']

test('delivery selection preserves frozen 1.x camera programs and current 2.x programs independently of the core', () => {
    const root = fileURLToPath(new URL('../../', import.meta.url))
    const cases = JSON.parse(fs.readFileSync(new URL('./fixtures/portable/render-cases.json', import.meta.url), 'utf8')).cases
    const { caseFor, optionsFor, requiredRefusals, policy } = prepareDeliveryCases(root, cases)
    assert.deepEqual(policy.historicalCaseIds, ['points/heightGrid', 'render/pointsBillboardRender',
        'render/pointsRender', 'render/renderLandscape3d', 'synth3d/heightmap3d'])
    assert.deepEqual(Object.keys(requiredRefusals), ['points/attractor', 'points/buddhabrot', 'points/dla',
        'points/flock', 'points/flow', 'points/heightGrid', 'points/hydraulic', 'points/lenia', 'points/life',
        'points/physarum', 'points/physical', 'render/pointsBillboardRender', 'render/pointsEmit',
        'render/pointsRender', 'render/renderLandscape3d', 'synth3d/heightmap3d'])
    for (const id of Object.keys(cases)) {
        assert.equal(caseFor('2.x', id), cases[id])
        if (policy.historicalCaseIds.includes(id)) {
            assert.notEqual(caseFor('1.x', id).dsl, cases[id].dsl)
            assert.doesNotMatch(caseFor('1.x', id).dsl, /^migration |^camera\(/m)
        } else assert.equal(caseFor('1.x', id), cases[id])
        for (const core of ['1.x', '2.x']) for (const effects of ['1.x', '2.x']) {
            const selected = optionsFor(core, effects, id)
            const refuses = core === '1.x' && effects === '2.x' && Object.hasOwn(requiredRefusals, id)
            assert.equal(Boolean(selected.expectedRefusal), refuses)
            if (refuses) {
                assert.equal(selected.renderCase.dsl, cases[id].dsl.replace(/^migration [0-9]+\n/gm, '').replace(/^camera\([^\n]*\)\n/gm, ''))
            } else assert.equal(selected.renderCase, caseFor(effects, id))
        }
    }
    assert.throws(() => caseFor('future', ids[0]), /unknown/)
    assert.throws(() => caseFor('1.x', 'unknown/effect'), /unknown/)
})
function report() {
    const deliveries = Object.fromEntries(['1.x', '2.x'].map((line, index) => [line, {
        source: String(index + 1).repeat(40), coreSha256: String(index + 1).repeat(64),
        effectSha256: Object.fromEntries(ids.map(id => [id, String(index + 3).repeat(64)])),
    }]))
    deliveries['1.x'].version = '1.5.37'
    return { expectedEffectIds: ids, deliveries, skipped: [], failed: [],
        observations: ['1.x', '2.x'].flatMap(coreLine => ['1.x', '2.x'].flatMap(effectLine =>
            ['webgl2', 'webgpu'].flatMap(backend => ids.map(effectId => ({
                mode: 'bundles', scenario: 'catalog', coreLine, effectLine, backend, effectId, status: 'passed',
                coreSha256: deliveries[coreLine].coreSha256,
                effectSha256: { [effectId]: deliveries[effectLine].effectSha256[effectId] },
                gpu: 'qualified GPU', frames: [0, 1], presentedFrames: 2, targetPasses: 2,
                captures: [0, 1].map(frame => ({ frame, time: frame / 600, width: 2, height: 1,
                    finiteSamples: 8, presentCount: 1, targetPassCount: 1, nonzeroRgbPixels: 2,
                    sha256: ({ '1.x/1.x': 'a', '1.x/2.x': 'b', '2.x/1.x': 'c', '2.x/2.x': 'd' })[`${coreLine}/${effectLine}`].repeat(64) })),
            }))))),
    }
}

test('delivery coverage independently qualifies pairings with different effect algorithms and simulation clocks', () => {
    assert.equal(typeof coverage.validateDeliveryCoverage, 'function', 'delivery coverage validator must exist')
    assert.doesNotThrow(() => coverage.validateDeliveryCoverage(report(), ids))
})

function refusalReport() {
    const r = report()
    for (const observation of r.observations) {
        if (observation.coreLine !== '1.x' || observation.effectLine !== '2.x' || observation.effectId !== ids[0]) continue
        Object.assign(observation, { status: 'refused', frames: [], captures: [], presentedFrames: 0,
            targetPasses: 0, executedPasses: 0, presentations: 0, renderAttempts: 1,
            refusal: { code: 'ERR_PORTABLE_EXECUTION_CAPABILITY', capability: 'noisemaker/program-camera', version: 1, uniform: 'viewMatrix' } })
    }
    return r
}
const refusalPolicy = { [ids[0]]: { capability: 'noisemaker/program-camera', version: 1 } }

test('delivery coverage requires the declared bundle refusal without skipping its matrix key', () => {
    assert.doesNotThrow(() => coverage.validateDeliveryCoverage(refusalReport(), ids, refusalPolicy))
})

for (const [name, mutate] of [
    ['an arbitrary parser error', o => { o.refusal.code = 'ERR_COMPILATION_FAILED' }],
    ['another capability', o => { o.refusal.capability = 'example/other' }],
    ['another capability version', o => { o.refusal.version = 2 }],
    ['a refusal after a target pass', o => { o.targetPasses = 1 }],
    ['a refusal after another pass', o => { o.executedPasses = 1 }],
    ['a refusal after presentation', o => { o.presentations = 1 }],
    ['no real render attempt', o => { o.renderAttempts = 0 }],
    ['an unobserved missing global', o => { delete o.refusal.uniform }],
]) {
    test(`delivery coverage rejects ${name} as a required refusal`, () => {
        const r = refusalReport()
        mutate(r.observations.find(o => o.status === 'refused'))
        assert.throws(() => coverage.validateDeliveryCoverage(r, ids, refusalPolicy))
    })
}

test('delivery coverage rejects an undeclared refusal and unexpected success', () => {
    assert.throws(() => coverage.validateDeliveryCoverage(refusalReport(), ids))
    assert.throws(() => coverage.validateDeliveryCoverage(report(), ids, refusalPolicy))
})

for (const [name, mutate, pattern] of [
    ['a missing pairing', r => { r.observations = r.observations.filter(o => o.coreLine !== '1.x' || o.effectLine !== '2.x') }, /ID set/],
    ['a missing backend observation', r => { r.observations.pop() }, /ID set/],
    ['a duplicated identity at the same total', r => { r.observations[1] = r.observations[0] }, /duplicate/],
    ['an unknown core line', r => { r.observations[0].coreLine = 'future' }, /line/],
    ['source loading labelled as a delivery', r => { r.observations[0].mode = 'native' }, /bundle/],
    ['a claimed core different from the bytes loaded', r => { r.observations[0].coreSha256 = 'f'.repeat(64) }, /core/],
    ['a target from the wrong effect delivery', r => { r.observations[0].effectSha256[ids[0]] = 'f'.repeat(64) }, /effect.*digest/i],
    ['an unobserved target bundle', r => { r.observations[0].effectSha256 = {} }, /target bundle/],
    ['a dependency from the wrong delivery', r => { r.observations[0].effectSha256[ids[1]] = 'f'.repeat(64) }, /effect.*digest/i],
    ['a skipped supported pairing', r => { r.skipped.push('1.x/2.x') }, /skipped/],
    ['a failed supported pairing', r => { r.failed.push('2.x/1.x') }, /failed/],
    ['counts without raw finite samples', r => { r.observations[0].captures[0].finiteSamples = 0 }, /finite/],
    ['a pairing using different capture times', r => { r.observations[0].captures[1].time = 2 }, /timeline/],
    ['GPU substitution', r => { r.observations[0].gpu = 'other GPU' }, /GPU/],
    ['a changed delivery identity set', r => { delete r.deliveries['1.x'].effectSha256[ids[1]] }, /ID set/],
    ['an unidentified source', r => { delete r.deliveries['2.x'].source }, /source/],
]) {
    test(`delivery coverage refuses ${name}`, () => {
        assert.equal(typeof coverage.validateDeliveryCoverage, 'function', 'delivery coverage validator must exist')
        const r = report(); mutate(r)
        assert.throws(() => coverage.validateDeliveryCoverage(r, ids), pattern)
    })
}
