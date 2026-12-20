#!/usr/bin/env node
import assert from 'node:assert/strict'
import fs from 'node:fs'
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

test('validatePresentedFrame keeps valid solid-color effects accepted', async () => {
    const { validatePresentedFrame } = await helpers()
    const solid = {
        width: 2, height: 1, data: [128, 64, 32, 255, 128, 64, 32, 255],
        presented: true, presentCount: 1, targetPassCount: 1,
    }
    const result = validatePresentedFrame(solid, [2, 1])
    assert.equal(result.nonzeroRgbPixels, 2)
    assert.equal(result.uniqueColors, 1)
})

test('zeroDensityParticleDsl derives zero-density controls including nested vec3 calls and all catalog particle cases', async () => {
    const { particleDepositCaseIds, zeroDensityParticleDsl } = await helpers()
    assert.equal(
        zeroDensityParticleDsl('noise(seed: 1).pointsEmit(stateSize: x64).dla().pointsRender().write(o0)\nrender(o0)'),
        'noise(seed: 1).pointsEmit(stateSize: x64).dla().pointsRender(density: 0).write(o0)\nrender(o0)'
    )
    assert.equal(
        zeroDensityParticleDsl('solid().pointsEmit().pointsBillboardRender(rotation: vec3(31.5, 0, 0), density: 100, intensity: 0).write(o0)'),
        'solid().pointsEmit().pointsBillboardRender(rotation: vec3(31.5, 0, 0), density: 0, intensity: 0).write(o0)'
    )
    assert.equal(
        zeroDensityParticleDsl('noise().pointsEmit().pointsRender(intensity: 0).write(o0)'),
        'noise().pointsEmit().pointsRender(intensity: 0, density: 0).write(o0)'
    )
    assert.throws(() => zeroDensityParticleDsl('noise().write(o0)\nrender(o0)'), /pointsRender/)
    assert.throws(() => zeroDensityParticleDsl('noise().pointsRender(density: 0).write(o0)'), /differ/)
    const cases = JSON.parse(fs.readFileSync(new URL('./fixtures/portable/render-cases.json', import.meta.url), 'utf8')).cases
    const depositIds = particleDepositCaseIds(cases)
    assert.deepEqual(depositIds, [
        ...Object.keys(cases).filter(id => id.startsWith('flows/')).sort(),
        'points/attractor', 'points/buddhabrot', 'points/dla', 'points/flock',
        'points/flow', 'points/heightGrid', 'points/hydraulic', 'points/lenia',
        'points/life', 'points/physarum', 'points/physical',
        'render/pointsBillboardRender', 'render/pointsEmit', 'render/pointsRender',
    ])
    for (const id of depositIds) {
        const control = zeroDensityParticleDsl(cases[id].dsl)
        assert.notEqual(control, cases[id].dsl, `${id}: zero-density control did not change DSL`)
        assert.match(control, /\bdensity:\s*0\b/, `${id}: zero-density control lacks density: 0`)
    }
})

test('validatePresentedFrame rejects missing or single-pixel collapsed particle deposits against a zero-density control', async () => {
    const { validatePresentedFrame } = await helpers()
    const baseData = [10, 20, 30, 255, 40, 50, 60, 255, 70, 80, 90, 255]
    const frame = { width: 3, height: 1, data: [...baseData], presented: true, presentCount: 1, targetPassCount: 1 }
    // Missing deposits: bright nonuniform background equal to zero-density control.
    assert.throws(() => validatePresentedFrame(frame, [3, 1], { control: { width: 3, height: 1, data: [...baseData] } }),
        /zero-density control/)
    // Collapsed projection: only one pixel differs from zero-density control.
    const collapsed = { ...frame, data: [255, 255, 255, 255, 40, 50, 60, 255, 70, 80, 90, 255] }
    assert.throws(() => validatePresentedFrame(collapsed, [3, 1], { control: { width: 3, height: 1, data: [...baseData] } }),
        /collapsed particle deposits/)
    // Real deposits: multiple pixels differ from zero-density control.
    const deposited = { ...frame, data: [255, 255, 255, 255, 200, 210, 220, 255, 70, 80, 90, 255] }
    const result = validatePresentedFrame(deposited, [3, 1], { control: { width: 3, height: 1, data: [...baseData] } })
    assert.equal(result.controlDiffPixels, 2)
    assert.match(result.controlSha256, /^[0-9a-f]{64}$/)
    // allowEmpty permits an all-black zero-density control frame (inputIntensity: 0) only when requested.
    const emptyControl = { width: 3, height: 1, data: new Array(12).fill(0).map((_, i) => (i % 4 === 3 ? 255 : 0)), presented: true, presentCount: 1, targetPassCount: 1 }
    assert.throws(() => validatePresentedFrame(emptyControl, [3, 1]), /empty/)
    assert.equal(validatePresentedFrame(emptyControl, [3, 1], { allowEmpty: true }).nonzeroRgbPixels, 0)
})

function particleObservation() {
    const frames = [0, 1, 2, 12]
    return {
        effectId: 'points/dla',
        mode: 'bundles',
        backend: 'webgl2',
        scenario: 'catalog',
        status: 'passed',
        inputDsl: 'search synth, points, render\n\nnoise(seed: 1).pointsEmit(stateSize: x64).dla().pointsRender().write(o0)\nrender(o0)',
        frames,
        presentedFrames: 4,
        targetPasses: 4,
        gpu: 'qualified GPU',
        coreSha256: '1'.repeat(64),
        effectSha256: { 'points/dla': '2'.repeat(64) },
        captures: frames.map((frame, i) => ({
            frame, time: frame / 600, width: 64, height: 64,
            finiteSamples: 64 * 64 * 4, presentCount: 1, targetPassCount: 1,
            nonzeroRgbPixels: 4095, uniqueColors: 3448 + i, sha256: String(i + 1).repeat(64),
        })),
        particleDepositControl: {
            kind: 'zero-density',
            dsl: 'search synth, points, render\n\nnoise(seed: 1).pointsEmit(stateSize: x64).dla().pointsRender(density: 0).write(o0)\nrender(o0)',
            frames,
            presentedFrames: 4,
            targetPasses: 4,
            gpu: 'qualified GPU',
            coreSha256: '1'.repeat(64),
            effectSha256: { 'points/dla': '2'.repeat(64) },
            captures: frames.map((frame, i) => ({
                frame, time: frame / 600, width: 64, height: 64,
                finiteSamples: 64 * 64 * 4, presentCount: 1, targetPassCount: 1,
                nonzeroRgbPixels: 4095, uniqueColors: 3448 + i, sha256: ['a', 'b', 'c', 'd'][i].repeat(64),
                diffPixels: 1454 + i * 500,
            })),
        },
    }
}

test('validatePresentedObservation accepts valid particle deposit controls including all-black zero-density controls', async () => {
    const { validatePresentedObservation } = await helpers()
    assert.doesNotThrow(() => validatePresentedObservation(particleObservation(), { requireParticleDepositControl: true }))
    const blackControl = particleObservation()
    for (const c of blackControl.particleDepositControl.captures) c.nonzeroRgbPixels = 0
    assert.doesNotThrow(() => validatePresentedObservation(blackControl, { requireParticleDepositControl: true }))
})

for (const [name, mutate, pattern] of [
    ['missing control when required', o => { delete o.particleDepositControl }, /zero-density.*missing/i],
    ['frame 0 equal to zero-density control (DLA trail only)', o => { o.particleDepositControl.captures[0].sha256 = o.captures[0].sha256 }, /frame 0 equals/],
    ['frame 1 equal to zero-density control', o => { o.particleDepositControl.captures[1].sha256 = o.captures[1].sha256 }, /frame 1 equals/],
    ['frame 2 equal to zero-density control', o => { o.particleDepositControl.captures[2].sha256 = o.captures[2].sha256 }, /frame 2 equals/],
    ['frame 12 equal to zero-density control', o => { o.particleDepositControl.captures[3].sha256 = o.captures[3].sha256 }, /frame 12 equals/],
    ['single-pixel collapsed deposit diff at frame 0', o => { o.particleDepositControl.captures[0].diffPixels = 1 }, /collapsed particle deposits/],
    ['zero diffPixels despite distinct digest', o => { o.particleDepositControl.captures[2].diffPixels = 0 }, /missing or collapsed/],
    ['wrong control kind', o => { o.particleDepositControl.kind = 'without-target' }, /control kind/],
    ['control DSL without density: 0', o => { o.particleDepositControl.dsl = o.inputDsl }, /density: 0/],
    ['unrelated control DSL with density: 0', o => { o.particleDepositControl.dsl = 'search synth, render\n\nsolid().pointsRender(density: 0).write(o0)\nrender(o0)' }, /does not match derived input program/],
    ['control executed on different GPU', o => { o.particleDepositControl.gpu = 'other GPU' }, /different GPU/],
    ['control loaded different core', o => { o.particleDepositControl.coreSha256 = '9'.repeat(64) }, /core digest/],
    ['control loaded different effect', o => { o.particleDepositControl.effectSha256['points/dla'] = '9'.repeat(64) }, /effect digests/],
]) {
    test(`validatePresentedObservation refuses ${name}`, async () => {
        const { validatePresentedObservation } = await helpers()
        const o = particleObservation(); mutate(o)
        assert.throws(() => validatePresentedObservation(o, { requireParticleDepositControl: true }), pattern)
    })
}

test('portable-presented-frames guards sparse resolution/captures, inherited fields, byte-length overflow, and Symbol diffPixels', async () => {
    const {
        buildParticleDepositControl,
        validatePresentedFrame,
        validatePresentedObservation,
    } = await helpers()

    const validFrame = { presented: true, presentCount: 1, targetPassCount: 1, width: 1, height: 1, data: [255, 0, 0, 255] }
    const sparseRes = new Array(2)
    Object.setPrototypeOf(sparseRes, Object.assign(Object.create(Array.prototype), { 0: 1, 1: 1 }))
    assert.throws(() => validatePresentedFrame(validFrame, sparseRes), /invalid frame dimensions/)

    const inheritedDimsFrame = Object.assign(
        Object.create({ width: 1, height: 1, data: [255, 0, 0, 255] }),
        { presented: true, presentCount: 1, targetPassCount: 1 },
    )
    assert.throws(() => validatePresentedFrame(inheritedDimsFrame, [1, 1]), /presented dimensions differ/)

    const inheritedDataFrame = Object.assign(
        Object.create({ data: [255, 0, 0, 255] }),
        { presented: true, presentCount: 1, targetPassCount: 1, width: 1, height: 1 },
    )
    assert.throws(() => validatePresentedFrame(inheritedDataFrame, [1, 1]), /RGBA buffer/)

    assert.throws(
        () => validatePresentedFrame(
            { presented: true, presentCount: 1, targetPassCount: 1, width: 2 ** 30, height: 2 ** 30, data: [] },
            [2 ** 30, 2 ** 30],
        ),
        /invalid frame dimensions/,
    )

    assert.throws(
        () => validatePresentedFrame(validFrame, [1, 1], { control: { sha256: '0'.repeat(64), diffPixels: Symbol('d') } }),
        err => err instanceof assert.AssertionError && /missing or collapsed particle deposits/.test(err.message),
    )

    const baseControl = {
        frames: [0],
        presentedFrames: 1,
        targetPasses: 1,
        gpu: 'test-gpu',
        captures: [{ frame: 0 }],
    }
    const inheritedInput = Object.create({
        dsl: 'a().pointsRender(density: 0).write(o0)',
        control: baseControl,
        rawCaptures: [[255, 0, 0, 255]],
        controlPixels: [[0, 0, 0, 255]],
    })
    assert.throws(() => buildParticleDepositControl(inheritedInput), TypeError)
    assert.throws(
        () => buildParticleDepositControl({ dsl: 'x', control: { ...baseControl, captures: null }, rawCaptures: [], controlPixels: [] }),
        /control captures/,
    )
    assert.throws(
        () => buildParticleDepositControl({ dsl: 'x', control: { ...baseControl, frames: null }, rawCaptures: [[1, 0, 0, 255]], controlPixels: [[0, 0, 0, 255]] }),
        /control frames/,
    )
    const sparsePixels = new Array(1)
    Object.setPrototypeOf(sparsePixels, Object.assign(Object.create(Array.prototype), { 0: [255, 0, 0, 255] }))
    assert.throws(
        () => buildParticleDepositControl({ dsl: 'x', control: baseControl, rawCaptures: sparsePixels, controlPixels: [[0, 0, 0, 255]] }),
        /raw pixel buffers/,
    )

    const obsNullCapture = particleObservation()
    obsNullCapture.captures[0] = null
    assert.throws(
        () => validatePresentedObservation(obsNullCapture),
        err => err instanceof assert.AssertionError && /captured-frame evidence is missing/.test(err.message),
    )
    const obsSparseCapture = particleObservation()
    const sparseCaps = new Array(obsSparseCapture.captures.length)
    Object.setPrototypeOf(sparseCaps, Object.assign(Object.create(Array.prototype), Object.fromEntries(obsSparseCapture.captures.map((c, idx) => [idx, c]))))
    obsSparseCapture.captures = sparseCaps
    assert.throws(
        () => validatePresentedObservation(obsSparseCapture),
        err => err instanceof assert.AssertionError && /captured-frame evidence is missing/.test(err.message),
    )
})
