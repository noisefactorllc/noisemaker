import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { collectionAdditions, pairMovedIds, prepareDeliveryCases, renamedCollectionIds } from './portable-delivery-cases.mjs'
import * as coverage from './portable-presented-frames.mjs'

const ids = ['filter/example', 'synth/example']

test('both cores exercise the pinned 2.x programs and the current Hub programs', async () => {
    const root = fileURLToPath(new URL('../../', import.meta.url))
    const cases = JSON.parse(fs.readFileSync(new URL('./fixtures/portable/render-cases.json', import.meta.url))).cases
    const { caseFor, targetFor, movedIds, retiredIds, referenceIds, introducedIds, caseIds, optionsFor, requiredRefusals } = await prepareDeliveryCases(root, cases)
    assert.deepEqual(retiredIds, [])
    assert.deepEqual(requiredRefusals, {})
    assert.deepEqual(movedIds, referenceIds.includes('tiles/facetedHexagons') ? {} : {
        'tiles/facetedHexagons': 'tiles/hexagonalCrystals',
        'tiles/staggeredSpheres': 'tiles/sphereStrings',
    })
    assert.deepEqual(introducedIds, Object.keys(cases).filter(id => !referenceIds.includes(id) && /^(abstract|clouds|flows|fractals|materials|nano|retro)\//.test(id)).sort())
    assert.deepEqual(caseIds.reference.map(id => targetFor('reference', id)).sort(), referenceIds)
    assert.deepEqual(caseIds.candidate, Object.keys(cases).sort())
    for (const id of introducedIds) assert.throws(() => caseFor('reference', id), /unknown/)
    for (const line of coverage.DELIVERY_LINES) for (const id of caseIds[line]) {
        const program = caseFor(line, id)
        assert.ok(program.effects.includes(targetFor(line, id)))
        if (line === 'candidate') assert.equal(program, cases[id])
        else assert.notEqual(program, cases[id])
        for (const core of coverage.DELIVERY_LINES) {
            const selection = optionsFor(core, line, id)
            assert.equal(selection.renderCase, program)
            assert.equal(selection.expectedRefusal, undefined)
            assert.equal(selection.extensionNamespace, core === 'reference' && introducedIds.includes(id) ? id.split('/')[0] : undefined)
        }
    }
    assert.throws(() => caseFor('future', ids[0]), /unknown/)
    assert.throws(() => caseFor('reference', 'unknown/effect'), /unknown/)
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

test('delivery rejects a missing camera provider on the native renderers', async t => {
    const root = fileURLToPath(new URL('../../', import.meta.url))
    const policyPath = fileURLToPath(new URL('./fixtures/portable/delivery-migrations.json', import.meta.url))
    const policy = JSON.parse(fs.readFileSync(policyPath, 'utf8'))
    const { cases } = JSON.parse(fs.readFileSync(new URL('./fixtures/portable/render-cases.json', import.meta.url), 'utf8'))
    const read = fs.readFileSync
    policy.requiredCapability.version += 1
    t.mock.method(fs, 'readFileSync', (file, ...args) =>
        file === policyPath ? JSON.stringify(policy) : read(file, ...args))
    await assert.rejects(() => prepareDeliveryCases(root, cases), /required camera capability/)
})

test('delivery rejects an invalid collection rename even when the current cases already match', async t => {
    const root = fileURLToPath(new URL('../../', import.meta.url))
    const policyPath = fileURLToPath(new URL('./fixtures/portable/delivery-migrations.json', import.meta.url))
    const policy = JSON.parse(fs.readFileSync(policyPath, 'utf8'))
    const { cases } = JSON.parse(fs.readFileSync(new URL('./fixtures/portable/render-cases.json', import.meta.url), 'utf8'))
    const read = fs.readFileSync
    t.mock.method(fs, 'readFileSync', (file, ...args) =>
        file === policyPath ? JSON.stringify(policy) : read(file, ...args))
    policy.collectionRenameCommit = 'HEAD'
    await assert.rejects(() => prepareDeliveryCases(root, cases), /collectionRenameCommit/)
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

test('moved effects pair one to one with the reference ID of the same effect', () => {
    assert.deepEqual(pairMovedIds(['filter/a', 'synth/b'], ['classic/a', 'synth/b']), { 'filter/a': 'classic/a' })
    assert.deepEqual(pairMovedIds(['synth/b'], ['synth/b']), {})
    assert.throws(() => pairMovedIds(['filter/new', 'synth/b'], ['synth/b']), /no single reference ID/)
    assert.throws(() => pairMovedIds(['filter/a'], ['classic/a', 'other/a']), /no single reference ID/)
    assert.throws(() => pairMovedIds(['synth/b'], ['classic/gone', 'synth/b']), /without a catalog counterpart/)
    assert.deepEqual(pairMovedIds(['synth/b'], ['classic/gone', 'synth/b'], ['classic/gone']), {})
    assert.throws(() => pairMovedIds(['synth/b'], ['synth/b'], ['classic/gone']), /not in the reference delivery/)
    assert.throws(() => pairMovedIds(['synth/b'], ['synth/b'], ['synth/b']), /still in the 2\.x catalog/)
})
function report() {
    const deliveries = Object.fromEntries(['reference', 'candidate'].map((line, index) => [line, {
        source: String(index + 1).repeat(40), coreSha256: String(index + 1).repeat(64),
        effectSha256: Object.fromEntries(ids.map(id => [id, String(index + 3).repeat(64)])),
    }]))
    deliveries['reference'].version = '2.0.0-pre.37'
    return { expectedEffectIds: ids, deliveries, skipped: [], failed: [],
        observations: ['reference', 'candidate'].flatMap(coreLine => ['reference', 'candidate'].flatMap(effectLine =>
            ['webgl2', 'webgpu'].flatMap(backend => ids.map(effectId => ({
                mode: 'bundles', scenario: 'catalog', coreLine, effectLine, backend, effectId, status: 'passed',
                coreSha256: deliveries[coreLine].coreSha256,
                effectSha256: { [effectId]: deliveries[effectLine].effectSha256[effectId] },
                gpu: 'qualified GPU', frames: [0, 1], presentedFrames: 2, targetPasses: 2,
                captures: [0, 1].map(frame => ({ frame, time: frame / 600, width: 2, height: 1,
                    finiteSamples: 8, presentCount: 1, targetPassCount: 1, nonzeroRgbPixels: 2,
                    sha256: ({ 'reference/reference': 'a', 'reference/candidate': 'b', 'candidate/reference': 'c', 'candidate/candidate': 'd' })[`${coreLine}/${effectLine}`].repeat(64) })),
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
    delete r.deliveries['reference'].effectSha256[ids[0]]
    r.observations = r.observations.filter(o => o.effectLine === 'candidate' || o.effectId !== ids[0])
    for (const o of r.observations) {
        if (o.effectId === ids[0] && o.coreLine === 'reference') o.registeredNamespace = 'filter'
    }
    assert.doesNotThrow(() => coverage.validateDeliveryCoverage(r, ids, {}, options))
    assert.throws(() => coverage.validateDeliveryCoverage(r, ids), /ID set/)
    for (const o of r.observations.filter(o => o.effectId === ids[0])) {
        const missing = { ...r, observations: r.observations.filter(item => item !== o) }
        assert.throws(() => coverage.validateDeliveryCoverage(missing, ids, {}, options), /ID set/)
    }
    const legacy = r.observations.find(o => o.coreLine === 'reference' && o.effectId === ids[0])
    delete legacy.registeredNamespace
    assert.throws(() => coverage.validateDeliveryCoverage(r, ids, {}, options), /extension namespace/)
})

function refusalReport() {
    const r = report()
    for (const observation of r.observations) {
        if (observation.coreLine !== 'reference' || observation.effectLine !== 'candidate' || observation.effectId !== ids[0]) continue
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
    ['a missing pairing', r => { r.observations = r.observations.filter(o => o.coreLine !== 'reference' || o.effectLine !== 'candidate') }, /ID set/],
    ['a missing backend observation', r => { r.observations.pop() }, /ID set/],
    ['a duplicated identity at the same total', r => { r.observations[1] = r.observations[0] }, /duplicate/],
    ['an unknown core line', r => { r.observations[0].coreLine = 'future' }, /line/],
    ['source loading labelled as a delivery', r => { r.observations[0].mode = 'native' }, /bundle/],
    ['a claimed core different from the bytes loaded', r => { r.observations[0].coreSha256 = 'f'.repeat(64) }, /core/],
    ['a target from the wrong effect delivery', r => { r.observations[0].effectSha256[ids[0]] = 'f'.repeat(64) }, /effect.*digest/i],
    ['an unobserved target bundle', r => { r.observations[0].effectSha256 = {} }, /target bundle/],
    ['a dependency from the wrong delivery', r => { r.observations[0].effectSha256[ids[1]] = 'f'.repeat(64) }, /effect.*digest/i],
    ['a skipped supported pairing', r => { r.skipped.push('reference/candidate') }, /skipped/],
    ['a failed supported pairing', r => { r.failed.push('candidate/reference') }, /failed/],
    ['counts without raw finite samples', r => { r.observations[0].captures[0].finiteSamples = 0 }, /finite/],
    ['a pairing using different capture times', r => { r.observations[0].captures[1].time = 2 }, /timeline/],
    ['GPU substitution', r => { r.observations[0].gpu = 'other GPU' }, /GPU/],
    ['a changed delivery identity set', r => { delete r.deliveries['reference'].effectSha256[ids[1]] }, /ID set/],
    ['an unidentified source', r => { delete r.deliveries['candidate'].source }, /source/],
]) {
    test(`delivery coverage refuses ${name}`, () => {
        assert.equal(typeof coverage.validateDeliveryCoverage, 'function', 'delivery coverage validator must exist')
        const r = report(); mutate(r)
        assert.throws(() => coverage.validateDeliveryCoverage(r, ids), pattern)
    })
}

// ids[0] moved to its catalog namespace in 2.x. The reference delivery and the
// reference effects line keep its reference ID.
const moved = { [ids[0]]: 'classic/example' }
function movedReport() {
    const r = report()
    const toLine = (line, digests) => Object.fromEntries(Object.entries(digests).map(([id, digest]) =>
        [line === 'reference' && Object.hasOwn(moved, id) ? moved[id] : id, digest]))
    r.casePolicy = { movedEffectIds: moved }
    r.deliveries['reference'].effectSha256 = toLine('reference', r.deliveries['reference'].effectSha256)
    for (const observation of r.observations) observation.effectSha256 = toLine(observation.effectLine, observation.effectSha256)
    return r
}

test('delivery coverage takes a moved effect from its reference ID in the reference effect delivery', () => {
    assert.doesNotThrow(() => coverage.validateDeliveryCoverage(movedReport(), ids))
    const r = movedReport(); delete r.casePolicy
    assert.doesNotThrow(() => coverage.validateDeliveryCoverage(r, ids, {}, { movedEffectIds: moved }))
})

for (const [name, mutate, pattern, options] of [
    ['a moved effect without its move policy', r => { delete r.casePolicy }, /ID set/],
    ['a reference delivery under the catalog ID', r => {
        const digests = r.deliveries['reference'].effectSha256
        digests[ids[0]] = digests[moved[ids[0]]]; delete digests[moved[ids[0]]]
    }, /ID set/],
    ['a reference observation without the reference target', r => {
        const o = r.observations.find(item => item.effectLine === 'reference' && item.effectId === ids[0])
        o.effectSha256 = { [ids[0]]: o.effectSha256[moved[ids[0]]] }
    }, /target bundle/],
    ['a move of an unknown ID', () => {}, /unknown ID/, { movedEffectIds: { ...moved, 'filter/unknown': 'classic/unknown' } }],
    ['a reference ID that is also a catalog ID', () => {}, /also a catalog ID/, { movedEffectIds: { [ids[0]]: ids[1] } }],
]) {
    test(`delivery coverage refuses ${name}`, () => {
        const r = movedReport(); mutate(r)
        assert.throws(() => coverage.validateDeliveryCoverage(r, ids, {}, options), pattern)
    })
}

function particleDeliveryReport() {
    const pIds = ['points/dla', 'synth/solid']
    const deliveries = Object.fromEntries(['reference', 'candidate'].map((line, index) => [line, {
        source: String(index + 1).repeat(40), coreSha256: String(index + 1).repeat(64),
        effectSha256: Object.fromEntries(pIds.map(id => [id, String(index + 3).repeat(64)])),
    }]))
    deliveries['reference'].version = '2.0.0-pre.39'
    const frames = [0, 1, 2, 12]
    return {
        expectedEffectIds: pIds,
        casePolicy: { particleDepositCaseIds: ['points/dla'] },
        deliveries, skipped: [], failed: [],
        observations: ['reference', 'candidate'].flatMap(coreLine => ['reference', 'candidate'].flatMap(effectLine =>
            ['webgl2', 'webgpu'].flatMap(backend => pIds.map(effectId => {
                const isParticle = effectId === 'points/dla'
                const isRefused = coreLine === 'reference' && effectLine === 'candidate' && isParticle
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
                const digestChar = ({ 'reference/reference': 'a', 'reference/candidate': 'b', 'candidate/reference': 'c', 'candidate/candidate': 'd' })[`${coreLine}/${effectLine}`]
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
    assert.throws(() => pairMovedIds(['vj/foo'], ['synth/foo', 'synth/foo']), /duplicate reference ID/)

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
