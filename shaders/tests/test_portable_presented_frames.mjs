#!/usr/bin/env node
import assert from 'node:assert/strict'
import { test } from 'node:test'

const helpers = () => import('./portable-presented-frames.mjs')

test('untimed catalog cases advance the actual fixed-step clock without changing frozen inputs', async () => {
    const { presentedFramePlan } = await helpers()
    const c = { times: [0], effects: ['synth/example'] }
    const before = structuredClone(c)
    const plan = presentedFramePlan(c)
    assert.deepEqual(plan.frames, [0, 1, 2, 12])
    assert.deepEqual(plan.times, [0, 1 / 600, 2 / 600, 12 / 600])
    assert.equal(plan.loopSeconds, 10)
    assert.deepEqual(c, before)
})

test('an explicit catalog timeline preserves its complete frame and input schedule', async () => {
    const { presentedFramePlan } = await helpers()
    const c = { timeline: { frames: [0, 1, 20, 40], loopSeconds: 1 }, textureInputs: [{ afterFrame: 20 }] }
    const before = structuredClone(c)
    const plan = presentedFramePlan(c)
    assert.deepEqual(plan.frames, [0, 1, 20, 40])
    assert.deepEqual(plan.times, [0, 1 / 60, 20 / 60, 40 / 60])
    assert.deepEqual(c, before)
})

const capture = () => ({
    width: 2, height: 1, data: [255, 0, 0, 255, 0, 255, 0, 255],
    presented: true, presentCount: 1, targetPassCount: 1,
})

test('a presented frame records the actual canvas bytes, dimensions and execution', async () => {
    const { validatePresentedFrame } = await helpers()
    const result = validatePresentedFrame(capture(), [2, 1])
    assert.equal(result.nonzeroRgbPixels, 2)
    assert.equal(result.uniqueColors, 2)
    assert.match(result.sha256, /^[0-9a-f]{64}$/)
})

for (const [name, mutate, pattern] of [
    ['an unread presented canvas despite a bright internal texture', frame => { frame.presented = false }, /presented/],
    ['no presentation', frame => { frame.presentCount = 0 }, /present/],
    ['an unexecuted target', frame => { frame.targetPassCount = 0 }, /target/],
    ['nonfinite output', frame => { frame.data[0] = NaN }, /finite/],
    ['truncated readback', frame => { frame.data.pop() }, /length/],
    ['wrong dimensions', frame => { frame.width = 1 }, /dimensions/],
    ['empty presented pixels', frame => { frame.data = [0, 0, 0, 255, 0, 0, 0, 255] }, /empty/],
]) {
    test(`presented-frame validation refuses ${name}`, async () => {
        const { validatePresentedFrame } = await helpers()
        const frame = capture(); mutate(frame)
        assert.throws(() => validatePresentedFrame(frame, [2, 1]), pattern)
    })
}

function report() {
    return {
        expectedEffectIds: ['filter/example', 'synth/example'], skipped: [], failed: [],
        observations: ['native', 'modules', 'bundles'].flatMap(mode => ['webgl2', 'webgpu'].flatMap(backend =>
            ['filter/example', 'synth/example'].map(effectId => ({
                effectId, mode, backend, scenario: 'catalog', status: 'passed',
                frames: [0, 1, 2, 12], presentedFrames: 4, targetPasses: 4, gpu: 'qualified GPU',
                captures: [0, 1, 2, 12].map(frame => ({ frame, time: frame / 600, width: 2, height: 1,
                    finiteSamples: 8, presentCount: 1, targetPassCount: 1, nonzeroRgbPixels: 2, uniqueColors: 2, sha256: 'a'.repeat(64) })),
            })))),
    }
}

test('catalog coverage requires each exact ID independently in every loading mode and backend', async () => {
    const { validatePresentedCoverage } = await helpers()
    const r = report()
    assert.doesNotThrow(() => validatePresentedCoverage(r, r.expectedEffectIds))
})

for (const [name, mutate, pattern] of [
    ['a missing backend case', r => { r.observations.pop() }, /ID set/],
    ['a duplicate replacing a different ID at the same count', r => { r.observations[1] = { ...r.observations[0] } }, /duplicate/],
    ['a skipped case', r => { r.observations[0].status = 'skipped' }, /passed/],
    ['a reported skip despite complete counts', r => { r.skipped.push('filter/example') }, /skipped/],
    ['a failed case', r => { r.failed.push('synth/example') }, /failed/],
    ['one static observation claimed as a simulation', r => { r.observations[0].frames = [0] }, /advancing/],
    ['a claimed frame with no canvas observation', r => { r.observations[0].presentedFrames = 3 }, /presented/],
    ['a missing GPU', r => { r.observations[0].gpu = '' }, /GPU/],
    ['an unknown mode', r => { r.observations.push({ ...r.observations[0], mode: 'unknown' }) }, /mode/],
    ['counts without captured-frame evidence', r => { delete r.observations[0].captures }, /capture/],
    ['a missing raw float check', r => { r.observations[0].captures[0].finiteSamples = 0 }, /finite/],
    ['a repeated frame disguised as advancement', r => { r.observations[0].captures[1].frame = 0 }, /frame/],
    ['a missing presented-frame digest', r => { delete r.observations[0].captures[0].sha256 }, /digest/],
    ['an empty frame reported as passed', r => { r.observations[0].captures[0].nonzeroRgbPixels = 0 }, /empty/],
    ['an individual frame without target execution', r => { r.observations[0].captures[0].targetPassCount = 0 }, /target/],
]) {
    test(`catalog coverage refuses ${name}`, async () => {
        const { validatePresentedCoverage } = await helpers()
        const r = report(); mutate(r)
        assert.throws(() => validatePresentedCoverage(r, r.expectedEffectIds), pattern)
    })
}
