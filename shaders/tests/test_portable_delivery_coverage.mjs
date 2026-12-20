import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { collectionAdditions, pairMovedIds, prepareDeliveryCases, renamedCollectionIds } from './portable-delivery-cases.mjs'
import * as coverage from './portable-presented-frames.mjs'

const ids = ['filter/example', 'synth/example']

test('delivery selection preserves frozen 1.x camera programs and current 2.x programs independently of the core', () => {
    const root = fileURLToPath(new URL('../../', import.meta.url))
    const cases = JSON.parse(fs.readFileSync(new URL('./fixtures/portable/render-cases.json', import.meta.url), 'utf8')).cases
    const { caseFor, targetFor, movedIds, retiredIds, referenceIds, introducedIds, caseIds, optionsFor, requiredRefusals, policy } = prepareDeliveryCases(root, cases)
    assert.deepEqual(policy.historicalCaseIds, [
        'filter/adjust', 'filter/grade', 'filter/invert', 'filter/parallax', 'filter/tint',
        'mixer/alphaMask', 'mixer/applyMode', 'mixer/blendMode', 'mixer/cellSplit', 'mixer/centerMask',
        'mixer/distortion', 'mixer/focusBlur', 'mixer/mashup', 'mixer/patternMix', 'mixer/shadow',
        'mixer/shapeMask', 'mixer/split', 'mixer/thresholdMix', 'mixer/uvRemap',
        'points/heightGrid', 'render/meshRender', 'render/pointsBillboardRender',
        'render/pointsRender', 'render/renderLandscape3d',
        'synth/navierStokes', 'synth/reactionDiffusion', 'synth/remap', 'synth/solid',
        'synth3d/heightmap3d',
    ])
    assert.deepEqual(retiredIds, [
        'classicNoisedeck/caustic', 'classicNoisedeck/cellNoise', 'classicNoisedeck/moodscape',
        'classicNoisedeck/noise', 'classicNoisedeck/noise3d', 'classicNoisedeck/shapes', 'classicNoisedeck/splat',
    ])
    assert.deepEqual(movedIds, {
        'filter/cellRefract': 'classicNoisedeck/cellRefract', 'filter/kaleido': 'classicNoisedeck/kaleido',
        'filter/refract': 'classicNoisedeck/refract', 'mixer/coalesce': 'classicNoisedeck/coalesce',
        'mixer/composite': 'classicNoisedeck/composite',
    })
    assert.deepEqual(introducedIds, Object.keys(cases).filter(id => /^(abstract|clouds|flows|fractals|materials|nano|retro|tiles|vj)\//.test(id)).sort())
    for (const ns of ['abstract', 'clouds', 'flows', 'fractals', 'materials', 'nano', 'retro', 'tiles', 'vj']) {
        assert.equal(introducedIds.filter(id => id.startsWith(ns + '/')).length, 100, ns)
    }
    assert.deepEqual(caseIds['2.x'].sort(), Object.keys(cases).sort())
    assert.deepEqual([...caseIds['1.x'].map(id => targetFor('1.x', id)), ...retiredIds].sort(), [...referenceIds].sort())
    const capableIds = new Set(Object.keys(cases).filter(id => {
        const definition = JSON.parse(fs.readFileSync(`${root}shaders/effects/${id}/definition.json`, 'utf8'))
        return definition.capabilities?.some(entry => entry.id === policy.requiredCapability.capability &&
            entry.version === policy.requiredCapability.version)
    }))
    const expectedRefusalIds = Object.keys(cases).filter(id => cases[id].effects.some(dependency => capableIds.has(dependency))).sort()
    const rendererClosureIds = [...introducedIds.filter(id => id.startsWith('flows/')),
        'points/attractor', 'points/buddhabrot', 'points/dla',
        'points/flock', 'points/flow', 'points/heightGrid', 'points/hydraulic', 'points/lenia', 'points/life',
        'points/physarum', 'points/physical', 'render/meshRender', 'render/pointsBillboardRender', 'render/pointsEmit',
        'render/pointsRender', 'render/renderLandscape3d', 'render/renderLit3d', 'synth3d/flythrough3d',
        'synth3d/fractal3d', 'synth3d/heightmap3d']
    for (const id of rendererClosureIds) assert.ok(expectedRefusalIds.includes(id), `${id}: renderer closure missing`)
    assert.ok(!expectedRefusalIds.includes('materials/mohair'), 'effect without camera capability must remain supported')
    assert.deepEqual(Object.keys(requiredRefusals), expectedRefusalIds)
    for (const id of Object.keys(cases)) {
        assert.equal(caseFor('2.x', id), cases[id])
        assert.equal(targetFor('2.x', id), id)
        if (introducedIds.includes(id)) {
            assert.throws(() => caseFor('1.x', id), /unknown/)
            assert.throws(() => targetFor('1.x', id), /unknown/)
            for (const core of ['1.x', '2.x']) {
                assert.throws(() => optionsFor(core, '1.x', id), /unknown/)
                const selected = optionsFor(core, '2.x', id)
                if (core === '1.x' && Object.hasOwn(requiredRefusals, id)) {
                    assert.deepEqual(selected.expectedRefusal, policy.requiredCapability)
                    assert.doesNotMatch(selected.renderCase.dsl, /^camera\(/m)
                } else {
                    assert.equal(selected.renderCase, cases[id])
                    assert.equal(selected.expectedRefusal, undefined)
                }
                assert.equal(selected.extensionNamespace, core === '1.x' ? id.split('/')[0] : undefined)
            }
        } else if (Object.hasOwn(movedIds, id)) {
            assert.equal(targetFor('1.x', id), movedIds[id])
            assert.ok(caseFor('1.x', id).effects.includes(movedIds[id]))
            assert.ok(!caseFor('1.x', id).effects.includes(id))
            assert.notEqual(caseFor('1.x', id).dsl, cases[id].dsl)
        } else if (policy.historicalCaseIds.includes(id)) {
            assert.notEqual(caseFor('1.x', id).dsl, cases[id].dsl)
            assert.doesNotMatch(caseFor('1.x', id).dsl, /^migration |^camera\(/m)
        } else assert.equal(caseFor('1.x', id), cases[id])
        for (const core of ['1.x', '2.x']) for (const effects of ['1.x', '2.x'].filter(line => caseIds[line].includes(id))) {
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
    assert.throws(() => targetFor('future', ids[0]), /unknown/)
})

test('the delivery matrix rejects invented, missing, duplicated or misclassified additions', () => {
    const root = fileURLToPath(new URL('../../', import.meta.url))
    const read = name => JSON.parse(fs.readFileSync(new URL('./fixtures/portable/' + name + '.json', import.meta.url), 'utf8'))
    for (const commit of read('delivery-migrations').collectionCommits) {
        const changes = read('catalog-baseline').explainedDifferences.filter(item => item.commit === commit)
        const [first, ...others] = changes
        for (const bad of [
            [...others, { ...first, effectId: first.effectId + 'Unknown' }],
            others,
            [...others, first, first],
            [...others, { ...first, change: 'changed' }],
            [...others, { ...first, commit: '0'.repeat(40) }],
        ]) assert.throws(() => collectionAdditions(root, commit, bad), /recorded additions/)
    }
})

test('delivery rejects omitting a standalone effect that declares the required camera capability', t => {
    const root = fileURLToPath(new URL('../../', import.meta.url))
    const policyPath = fileURLToPath(new URL('./fixtures/portable/delivery-migrations.json', import.meta.url))
    const policy = JSON.parse(fs.readFileSync(policyPath, 'utf8'))
    const { cases } = JSON.parse(fs.readFileSync(new URL('./fixtures/portable/render-cases.json', import.meta.url), 'utf8'))
    const read = fs.readFileSync
    policy.requiredRefusalCaseIds = policy.requiredRefusalCaseIds.filter(id => id !== 'clouds/apertureAtMidnight')
    t.mock.method(fs, 'readFileSync', (file, ...args) =>
        file === policyPath ? JSON.stringify(policy) : read(file, ...args))
    assert.throws(() => prepareDeliveryCases(root, cases), /required refusal IDs/)
})

test('delivery rejects an invalid collection rename even when the current cases already match', t => {
    const root = fileURLToPath(new URL('../../', import.meta.url))
    const policyPath = fileURLToPath(new URL('./fixtures/portable/delivery-migrations.json', import.meta.url))
    const policy = JSON.parse(fs.readFileSync(policyPath, 'utf8'))
    const { cases } = JSON.parse(fs.readFileSync(new URL('./fixtures/portable/render-cases.json', import.meta.url), 'utf8'))
    const read = fs.readFileSync
    t.mock.method(fs, 'readFileSync', (file, ...args) =>
        file === policyPath ? JSON.stringify(policy) : read(file, ...args))
    policy.collectionRenameCommit = 'HEAD'
    assert.throws(() => prepareDeliveryCases(root, cases), /collectionRenameCommit/)
})

test('collection renames preserve exactly one title and shader set in each namespace', () => {
    const tile = { id: 'tiles/original', name: 'Example', shaders: ['glsl.glsl:a', 'wgsl.wgsl:b'] }
    const cloud = { ...tile, id: 'clouds/original' }
    const next = { ...tile, id: 'tiles/renamed', shaders: [...tile.shaders].reverse() }
    const sky = { ...cloud, id: 'clouds/renamed' }
    const ids = [cloud.id, 'tiles/kept', tile.id]
    assert.deepEqual(renamedCollectionIds(ids, [cloud, tile], [next, sky]), [sky.id, 'tiles/kept', next.id])
    assert.deepEqual(ids, [cloud.id, 'tiles/kept', tile.id])
    for (const [removed, added, reason] of [
        [[], [], /expected only collection renames/],
        [[tile], [next, sky], /expected only collection renames/],
        [[tile, cloud], [next], /expected only collection renames/],
        [[tile], [sky], /same namespace and title/],
        [[tile], [{ ...next, name: 'example' }], /same namespace and title/],
        [[tile, { ...tile, id: 'tiles/kept' }], [next, sky], /ambiguous/],
        [[tile, cloud], [next, { ...next, id: 'tiles/other' }], /ambiguous/],
        [[{ ...tile, id: 'tiles/unknown' }], [next], /not a collection addition/],
        [[tile], [{ ...next, shaders: [] }], /missing collection shaders/],
        [[tile], [{ ...next, shaders: ['glsl.glsl:a', 'wgsl.wgsl:c'] }], /shader contents changed/],
        [[tile], [{ ...next, shaders: [...tile.shaders, tile.shaders[0]] }], /shader contents changed/],
    ]) assert.throws(() => renamedCollectionIds(ids, removed, added), reason)
})

test('moved effects pair one to one with the 1.x ID of the same effect', () => {
    assert.deepEqual(pairMovedIds(['filter/a', 'synth/b'], ['classic/a', 'synth/b']), { 'filter/a': 'classic/a' })
    assert.deepEqual(pairMovedIds(['synth/b'], ['synth/b']), {})
    assert.throws(() => pairMovedIds(['filter/new', 'synth/b'], ['synth/b']), /no single 1\.x ID/)
    assert.throws(() => pairMovedIds(['filter/a'], ['classic/a', 'other/a']), /no single 1\.x ID/)
    assert.throws(() => pairMovedIds(['synth/b'], ['classic/gone', 'synth/b']), /without a catalog counterpart/)
    assert.deepEqual(pairMovedIds(['synth/b'], ['classic/gone', 'synth/b'], ['classic/gone']), {})
    assert.throws(() => pairMovedIds(['synth/b'], ['synth/b'], ['classic/gone']), /not in the 1\.x delivery/)
    assert.throws(() => pairMovedIds(['synth/b'], ['synth/b'], ['synth/b']), /still in the 2\.x catalog/)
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

test('a new effect must render with both cores on both backends from its actual delivery', () => {
    const r = report()
    const options = { introducedEffectIds: [ids[0]] }
    delete r.deliveries['1.x'].effectSha256[ids[0]]
    r.observations = r.observations.filter(o => o.effectLine === '2.x' || o.effectId !== ids[0])
    for (const o of r.observations) {
        if (o.effectId === ids[0] && o.coreLine === '1.x') o.registeredNamespace = 'filter'
    }
    assert.doesNotThrow(() => coverage.validateDeliveryCoverage(r, ids, {}, options))
    assert.throws(() => coverage.validateDeliveryCoverage(r, ids), /ID set/)
    for (const o of r.observations.filter(o => o.effectId === ids[0])) {
        const missing = { ...r, observations: r.observations.filter(item => item !== o) }
        assert.throws(() => coverage.validateDeliveryCoverage(missing, ids, {}, options), /ID set/)
    }
    const legacy = r.observations.find(o => o.coreLine === '1.x' && o.effectId === ids[0])
    delete legacy.registeredNamespace
    assert.throws(() => coverage.validateDeliveryCoverage(r, ids, {}, options), /extension namespace/)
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

// ids[0] moved to its catalog namespace in 2.x. The 1.x delivery and the
// 1.x effects line keep its 1.x ID.
const moved = { [ids[0]]: 'classic/example' }
function movedReport() {
    const r = report()
    const toLine = (line, digests) => Object.fromEntries(Object.entries(digests).map(([id, digest]) =>
        [line === '1.x' && Object.hasOwn(moved, id) ? moved[id] : id, digest]))
    r.casePolicy = { movedEffectIds: moved }
    r.deliveries['1.x'].effectSha256 = toLine('1.x', r.deliveries['1.x'].effectSha256)
    for (const observation of r.observations) observation.effectSha256 = toLine(observation.effectLine, observation.effectSha256)
    return r
}

test('delivery coverage takes a moved effect from its 1.x ID in the 1.x effect delivery', () => {
    assert.doesNotThrow(() => coverage.validateDeliveryCoverage(movedReport(), ids))
    const r = movedReport(); delete r.casePolicy
    assert.doesNotThrow(() => coverage.validateDeliveryCoverage(r, ids, {}, { movedEffectIds: moved }))
})

for (const [name, mutate, pattern, options] of [
    ['a moved effect without its move policy', r => { delete r.casePolicy }, /ID set/],
    ['a 1.x delivery under the catalog ID', r => {
        const digests = r.deliveries['1.x'].effectSha256
        digests[ids[0]] = digests[moved[ids[0]]]; delete digests[moved[ids[0]]]
    }, /ID set/],
    ['a 1.x observation without the 1.x target', r => {
        const o = r.observations.find(item => item.effectLine === '1.x' && item.effectId === ids[0])
        o.effectSha256 = { [ids[0]]: o.effectSha256[moved[ids[0]]] }
    }, /target bundle/],
    ['a move of an unknown ID', () => {}, /unknown ID/, { movedEffectIds: { ...moved, 'filter/unknown': 'classic/unknown' } }],
    ['a 1.x ID that is also a catalog ID', () => {}, /also a catalog ID/, { movedEffectIds: { [ids[0]]: ids[1] } }],
]) {
    test(`delivery coverage refuses ${name}`, () => {
        const r = movedReport(); mutate(r)
        assert.throws(() => coverage.validateDeliveryCoverage(r, ids, {}, options), pattern)
    })
}

function particleDeliveryReport() {
    const pIds = ['points/dla', 'synth/solid']
    const deliveries = Object.fromEntries(['1.x', '2.x'].map((line, index) => [line, {
        source: String(index + 1).repeat(40), coreSha256: String(index + 1).repeat(64),
        effectSha256: Object.fromEntries(pIds.map(id => [id, String(index + 3).repeat(64)])),
    }]))
    deliveries['1.x'].version = '1.5.39'
    const frames = [0, 1, 2, 12]
    return {
        expectedEffectIds: pIds,
        casePolicy: { particleDepositCaseIds: ['points/dla'] },
        deliveries, skipped: [], failed: [],
        observations: ['1.x', '2.x'].flatMap(coreLine => ['1.x', '2.x'].flatMap(effectLine =>
            ['webgl2', 'webgpu'].flatMap(backend => pIds.map(effectId => {
                const isParticle = effectId === 'points/dla'
                const isRefused = coreLine === '1.x' && effectLine === '2.x' && isParticle
                if (isRefused) {
                    return {
                        mode: 'bundles', scenario: 'catalog', coreLine, effectLine, backend, effectId, status: 'refused',
                        coreSha256: deliveries[coreLine].coreSha256,
                        effectSha256: { [effectId]: deliveries[effectLine].effectSha256[effectId] },
                        gpu: 'qualified GPU', frames: [], captures: [], presentedFrames: 0,
                        targetPasses: 0, executedPasses: 0, presentations: 0, renderAttempts: 1,
                        refusal: { code: 'ERR_PORTABLE_EXECUTION_CAPABILITY', capability: 'noisemaker/program-camera', version: 1, uniform: 'projectionMatrix' },
                    }
                }
                const digestChar = ({ '1.x/1.x': 'a', '1.x/2.x': 'b', '2.x/1.x': 'c', '2.x/2.x': 'd' })[`${coreLine}/${effectLine}`]
                const base = {
                    mode: 'bundles', scenario: 'catalog', coreLine, effectLine, backend, effectId, status: 'passed',
                    coreSha256: deliveries[coreLine].coreSha256,
                    effectSha256: { [effectId]: deliveries[effectLine].effectSha256[effectId] },
                    gpu: 'qualified GPU', frames, presentedFrames: 4, targetPasses: 4,
                    captures: frames.map(frame => ({
                        frame, time: frame / 600, width: 64, height: 64,
                        finiteSamples: 64 * 64 * 4, presentCount: 1, targetPassCount: 1,
                        nonzeroRgbPixels: isParticle ? 4095 : 4096,
                        uniqueColors: isParticle ? 3448 : 1,
                        sha256: digestChar.repeat(64),
                    })),
                }
                if (isParticle) {
                    base.inputDsl = 'search synth, points, render\n\nnoise(seed: 1).pointsEmit(stateSize: x64).dla().pointsRender().write(o0)\nrender(o0)'
                    base.particleDepositControl = {
                        kind: 'zero-density',
                        dsl: 'search synth, points, render\n\nnoise(seed: 1).pointsEmit(stateSize: x64).dla().pointsRender(density: 0).write(o0)\nrender(o0)',
                        frames, presentedFrames: 4, targetPasses: 4, gpu: 'qualified GPU',
                        coreSha256: deliveries[coreLine].coreSha256,
                        effectSha256: { [effectId]: deliveries[effectLine].effectSha256[effectId] },
                        captures: frames.map(frame => ({
                            frame, time: frame / 600, width: 64, height: 64,
                            finiteSamples: 64 * 64 * 4, presentCount: 1, targetPassCount: 1,
                            nonzeroRgbPixels: 4095, uniqueColors: 3448,
                            sha256: 'e'.repeat(64), diffPixels: 1454,
                        })),
                    }
                }
                return base
            })))),
    }
}

test('delivery coverage enforces zero-density particle deposit controls while keeping solid-color effects accepted', () => {
    const r = particleDeliveryReport()
    const refusals = { 'points/dla': { capability: 'noisemaker/program-camera', version: 1 } }
    assert.doesNotThrow(() => coverage.validateDeliveryCoverage(r, r.expectedEffectIds, refusals))
    // Missing particle deposit control is refused.
    const missing = particleDeliveryReport()
    delete missing.observations.find(o => o.effectId === 'points/dla' && o.status === 'passed').particleDepositControl
    assert.throws(() => coverage.validateDeliveryCoverage(missing, missing.expectedEffectIds, refusals), /zero-density.*missing/i)
    // Equal-to-control frame on either WebGL2 or WebGPU is refused at any declared frame.
    for (const backend of ['webgl2', 'webgpu']) {
        const stale = particleDeliveryReport()
        const obs = stale.observations.find(o => o.effectId === 'points/dla' && o.backend === backend && o.status === 'passed')
        obs.particleDepositControl.captures[3].sha256 = obs.captures[3].sha256
        assert.throws(() => coverage.validateDeliveryCoverage(stale, stale.expectedEffectIds, refusals), /frame 12 equals/)
    }
    // Single-pixel collapsed projection diff is refused.
    const collapsed = particleDeliveryReport()
    collapsed.observations.find(o => o.effectId === 'points/dla' && o.status === 'passed').particleDepositControl.captures[0].diffPixels = 1
    assert.throws(() => coverage.validateDeliveryCoverage(collapsed, collapsed.expectedEffectIds, refusals), /collapsed particle deposits/)
    // Unknown particle deposit ID is refused.
    assert.throws(() => coverage.validateDeliveryCoverage(r, r.expectedEffectIds, refusals, { particleDepositIds: ['points/unknown'] }), /unknown ID/)
})

test('portable-delivery-cases rejects duplicate IDs, sparse/inherited collection differences, and sparse rename arrays or shaders', () => {
    const root = fileURLToPath(new URL('../../', import.meta.url))
    const read = name => JSON.parse(fs.readFileSync(new URL('./fixtures/portable/' + name + '.json', import.meta.url), 'utf8'))

    assert.throws(() => pairMovedIds(['vj/foo', 'vj/foo'], ['synth/foo']), /duplicate catalog ID/)
    assert.throws(() => pairMovedIds(['vj/foo'], ['synth/foo', 'synth/foo']), /duplicate 1\.x reference ID/)

    const [commit] = read('delivery-migrations').collectionCommits
    const changes = read('catalog-baseline').explainedDifferences.filter(item => item.commit === commit)
    const [first, ...others] = changes

    const sparseDiffs = new Array(1)
    Object.setPrototypeOf(sparseDiffs, Object.assign(Object.create(Array.prototype), { 0: first }))
    assert.throws(() => collectionAdditions(root, commit, sparseDiffs), TypeError)
    assert.throws(() => collectionAdditions(root, commit, [null]), TypeError)
    assert.throws(() => collectionAdditions(root, commit, [[]]), TypeError)
    assert.throws(() => collectionAdditions(root, commit, [...others, Object.create(first)]), /recorded additions/)

    const sparseIntroduced = new Array(1)
    Object.setPrototypeOf(sparseIntroduced, Object.assign(Object.create(Array.prototype), { 0: 'vj/a' }))
    const memberA = { id: 'vj/a', name: 'Alpha', shaders: ['glsl:1'] }
    const memberB = { id: 'vj/b', name: 'Alpha', shaders: ['glsl:1'] }
    assert.throws(() => renamedCollectionIds(sparseIntroduced, [memberA], [memberB]), TypeError)
    assert.throws(() => renamedCollectionIds([123], [memberA], [memberB]), TypeError)
    assert.throws(() => renamedCollectionIds(['malformed'], [memberA], [memberB]), RangeError)

    const sparseRemoved = new Array(1)
    Object.setPrototypeOf(sparseRemoved, Object.assign(Object.create(Array.prototype), { 0: memberA }))
    assert.throws(() => renamedCollectionIds(['vj/a'], sparseRemoved, [memberB]), TypeError)

    const sparseAdded = new Array(1)
    Object.setPrototypeOf(sparseAdded, Object.assign(Object.create(Array.prototype), { 0: memberB }))
    assert.throws(() => renamedCollectionIds(['vj/a'], [memberA], sparseAdded), TypeError)

    const sparseShaders = new Array(1)
    Object.setPrototypeOf(sparseShaders, Object.assign(Object.create(Array.prototype), { 0: 'glsl:1' }))
    assert.throws(() => renamedCollectionIds(['vj/a'], [{ id: 'vj/a', name: 'Alpha', shaders: sparseShaders }], [memberB]), /missing collection shaders/)
    assert.throws(() => renamedCollectionIds(['vj/a'], [{ id: 'vj/a', name: 'Alpha', shaders: [123] }], [memberB]), /missing collection shaders/)
    assert.throws(() => renamedCollectionIds(['vj/a'], [{ id: 'vj/a', name: 'Alpha', shaders: [''] }], [memberB]), /missing collection shaders/)
    assert.throws(() => renamedCollectionIds(['vj/a'], [{ id: 'vj/a', name: 'Alpha', shaders: [Symbol('s')] }], [memberB]), /missing collection shaders/)
    assert.deepEqual(renamedCollectionIds(['vj/a'], [memberA], [memberB]), ['vj/b'])
})
