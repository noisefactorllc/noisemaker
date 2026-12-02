import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as coverage from './portable-presented-frames.mjs'

const ids = ['filter/example', 'synth/example']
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
