#!/usr/bin/env node
/**
 * The catalog baseline of the Portable migration
 * (shaders/tests/fixtures/portable/catalog-baseline.json).
 *
 * The pinned Hub catalog must equal the baseline: the same effect IDs in the
 * same order, the same export kinds, and metadata equal key for key, in key
 * order. Each deliberate mutation below must fail the comparison: an ID
 * deleted and another inserted so that the number of entries stays the same,
 * an enum value changed, choices reordered, and a class export turned into an
 * instance. The assertions compare identity sets and ordered structures,
 * never counts.
 *
 * The parity cases, the attestations and the IDs that the attestation
 * verifier registers must each equal the baseline ID set. A deleted case or
 * attestation, and an ID put in place of another, must fail that comparison.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { before, test } from 'node:test'

import { CanvasRenderer } from '../src/index.js'
import { registeredParityEffectIds, timelineTimes } from '../../scripts/lib/shader-parity-attestation.mjs'
import { pinCaseErrors } from '../scripts/pin-baselines.mjs'
import {
    BASELINE_RELATIVE,
    REPO_ROOT,
    check,
    compareCatalog,
    exportReferenceSource,
    firstDifference,
    isolatedGitEnv,
    loadCatalog,
    manifestEffectIds,
    parityGateProblems,
    PERF_POLICY,
    caseVariants,
    describeCase,
    programErrors,
    runsTarget,
    perfBudget,
    PINS_RELATIVE,
    pinPath,
    pins,
    recordEffects,
    pinTargets,
    RENDER_CASES_RELATIVE,
    rewriteEffects,
    treeEffectFileIds,
    treeEffectIds,
} from '../../scripts/audit-portable-migration.mjs'
import { readW25AwaitingSet, verifyAwaitingReplacement } from '../../scripts/lib/w25-waves.mjs'
import { installInputs, prepareHubEffects } from '../../scripts/prepare-hub-effects.mjs'
import { verifyEffectsTree } from '../../scripts/lib/effects-tree.mjs'

const catalog = await prepareHubEffects()
const baseline = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, BASELINE_RELATIVE), 'utf8'))
// Removal and modification fixtures need an ID that the reference release also shipped.
const sharedEffectId = baseline.effectIds.find(id => baseline.referenceEffectIds.includes(id))
const MAIN_COMMIT = 'a'.repeat(40)
const LINE_COMMIT = 'b'.repeat(40)
const UNKNOWN_COMMIT = 'c'.repeat(40)

let observed
let awaiting = new Set()
let awaitingChecks = {}

// The fixture may include explained 2.x changes after Wave E closes. Resolve
// their real ancestry without treating a 2.x explanation as a main commit.
const explainedCommits = [...new Set((baseline.explainedDifferences || []).map(entry => entry.commit))]
function explainedCommitsOn(ref) {
    return new Set(explainedCommits.filter(sha => {
        try {
            execFileSync('git', ['-C', REPO_ROOT, 'merge-base', '--is-ancestor', sha, ref], { stdio: 'ignore' })
            return true
        } catch {
            return false
        }
    }))
}
const onRealMain = explainedCommitsOn('origin/main')
const onRealLine = explainedCommitsOn('HEAD')
const migrationClosed = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'shaders/tests/fixtures/portable/waves.json'), 'utf8')).closed

function context(overrides = {}) {
    return {
        mergeBaseIds: baseline.effectIds,
        closed: migrationClosed,
        awaiting,
        awaitingChecks,
        commitOn: sha => ({
            main: sha === MAIN_COMMIT || onRealMain.has(sha),
            published: sha === MAIN_COMMIT || sha === baseline.sourceSha || onRealMain.has(sha),
            line: sha === LINE_COMMIT || sha === MAIN_COMMIT || sha === baseline.sourceSha || onRealLine.has(sha),
        }),
        ...overrides,
    }
}

function copy() {
    return structuredClone(observed)
}

function choicesOf(metadata) {
    const out = []
    for (const [id, snapshot] of Object.entries(metadata)) {
        for (const [name, spec] of Object.entries(snapshot.definition.globals || {})) {
            if (spec && spec.choices && typeof spec.choices === 'object') out.push([id, name, Object.entries(spec.choices)])
        }
    }
    return out
}

before(async () => {
    const treeIds = treeEffectIds(REPO_ROOT, 'HEAD', catalog)
    const { exportKinds, metadata } = await loadCatalog(REPO_ROOT, treeIds, catalog)
    observed = { treeIds, manifestIds: manifestEffectIds(REPO_ROOT, catalog.effectsRoot), exportKinds, metadata }
    awaiting = readW25AwaitingSet(REPO_ROOT)
    awaitingChecks = {}
    const cache = {}
    for (const id of awaiting) {
        awaitingChecks[id] = await verifyAwaitingReplacement(REPO_ROOT, id, { ...catalog, cache })
    }
})

test('the pinned Hub catalog is the baseline: IDs, export kinds, metadata and choices, in order', () => {
    assert.deepEqual(observed.treeIds, baseline.effectIds)
    assert.deepEqual(observed.manifestIds, baseline.effectIds)
    assert.deepEqual(observed.exportKinds.map(([id]) => id), baseline.effectIds)
    assert.deepEqual(observed.exportKinds, baseline.exportKinds)
    assert.deepEqual(Object.keys(observed.metadata), baseline.effectIds)
    for (const id of baseline.effectIds) {
        if (awaiting.has(id)) {
            assert.equal(awaitingChecks[id]?.ok, true, `${id}: awaiting replacement failed: ${(awaitingChecks[id]?.errors || []).join('; ')}`)
            continue
        }
        assert.equal(firstDifference(observed.metadata[id], baseline.metadata[id]), null, id)
    }
    // Order and values, as entry lists: an object comparison alone ignores key order.
    assert.deepEqual(choicesOf(observed.metadata), choicesOf(baseline.metadata))
    assert.deepEqual(compareCatalog(baseline, observed, context()), [])
})

test('tracking the native definition preserves the attachment inventory, while a stray asset changes it', async () => {
    const id = 'synth/solid'
    const directory = `shaders/effects/${id}`
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'portable-attachments-'))
    const gitEnv = { ...process.env, GIT_INDEX_FILE: path.join(scratch, 'index'), GIT_OBJECT_DIRECTORY: scratch }
    const git = args => execFileSync('git', ['-C', REPO_ROOT, ...args], { env: gitEnv, encoding: 'utf8' }).trim()
    try {
        git(['add', '-f', '--', directory, `:(exclude)${directory}/definition.json`])
        const original = (await loadCatalog(REPO_ROOT, [id], { gitEnv })).metadata[id]
        assert.deepEqual(original.attachments, baseline.metadata[id].attachments)
        git(['add', '-f', '--', `${directory}/definition.json`])
        const canonical = (await loadCatalog(REPO_ROOT, [id], { gitEnv })).metadata[id]
        assert.deepEqual(canonical.attachments, baseline.metadata[id].attachments)

        const blob = git(['rev-parse', `:${directory}/definition.js`])
        git(['update-index', '--add', '--cacheinfo', `100644,${blob},${directory}/unexpected.png`])
        const extra = (await loadCatalog(REPO_ROOT, [id], { gitEnv })).metadata[id]
        assert.deepEqual(extra.attachments, [...baseline.metadata[id].attachments, 'unexpected.png'].sort())
        assert.match(firstDifference(extra, baseline.metadata[id]), /attachments/)
    } finally {
        fs.rmSync(scratch, { recursive: true, force: true })
    }
})

// Every field of a render case outside the pin case shape. Any other is refused,
// so that a misspelt timeline or midiMessages cannot pass as an untimed case.
const RENDER_CASE_FIELDS = ['source', 'times', 'backends', 'comparison', 'warmup', 'orientation', 'withoutTarget', 'seeds', 'parameters', 'expectedAlpha', 'performance']

test('every baseline ID has a render case, and every render case is a baseline ID', () => {
    const renderCases = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, RENDER_CASES_RELATIVE), 'utf8')).cases
    assert.deepEqual(Object.keys(renderCases).sort(), baseline.effectIds)
    for (const [id, renderCase] of Object.entries(renderCases)) {
        assert.ok(renderCase.effects.includes(id), `${id}: its case renders it`)
        assert.match(renderCase.surface, /^o[0-7]$/, `${id}: it reads a user surface`)
        assert.ok(renderCase.dsl.includes(`.write(${renderCase.surface})`), `${id}: its program writes the surface it reads`)
        assert.deepEqual(renderCase.times, renderCase.timeline ? timelineTimes(renderCase.timeline) : [0], id)
        assert.deepEqual(renderCase.backends, ['webgl2', 'webgpu'], id)
        assert.equal(renderCase.comparison, 'exact', id)
        assert.ok(['parity-case', 'authored'].includes(renderCase.source), id)
        assert.equal(renderCase.orientation, 'readback', id)
        assert.deepEqual(renderCase.warmup, { afterCompile: 1, beforeEachReading: 2 }, id)
        // The fields a render case shares with a parity case mean what they mean there.
        assert.deepEqual(pinCaseErrors(renderCase, id, RENDER_CASE_FIELDS), [], id)
        for (const field of ['control', 'steps', 'midiNotes']) assert.equal(renderCase[field], undefined, `${id}: a render case has no ${field}`)
        assert.ok(renderCase.withoutTarget === null || typeof renderCase.withoutTarget === 'string', `${id}: withoutTarget is a program or null`)
        assert.equal(caseVariants(id, renderCase).problem, undefined, id)
    }
    assert.deepEqual(pinCaseErrors({ ...renderCases['synth/roll'], timelines: { frames: [0, 1, 2] } }, 'synth/roll', RENDER_CASE_FIELDS), ['pin case has an unknown field timelines'])
    // A timed case with too few frames, or an input after its second frame, has no first-frames variant.
    const timed = { withoutTarget: null, timeline: { frames: [0, 1] } }
    assert.match(caseVariants('synth/roll', timed).problem, /at least three frames/)
    assert.match(caseVariants('synth/roll', { ...timed, timeline: { frames: [0, 1, 2] }, midiMessages: [{ afterFrame: 2, data: [0x90, 60, 100] }] }).problem, /after its second frame/)
    assert.deepEqual(Object.keys(caseVariants('synth/roll', { ...timed, timeline: { frames: [0, 1, 2] }, audio: 'ramps' }).variants).sort(), ['firstFrames', 'withoutInputs'])
    // Untimed notes are an input: the withoutInputs variant drops them. An empty list is none.
    const untimedNotes = { withoutTarget: null, midiInputs: [{ effect: 'synth/roll', notes: [{ channel: 1, key: 60, velocity: 100 }] }] }
    assert.equal(caseVariants('synth/roll', untimedNotes).variants.withoutInputs.midiInputs, undefined)
    assert.equal(caseVariants('synth/roll', { ...untimedNotes, midiInputs: [] }).variants.withoutInputs, undefined)
    // A missing case fails the pin run before any render.
    const dropped = baseline.effectIds[3]
    const { [dropped]: _gone, ...rest } = renderCases
    assert.deepEqual(pinTargets({ baselineIds: baseline.effectIds, cases: rest }).problems, [`${dropped} has no render case`])
    assert.deepEqual(pinTargets({ baselineIds: baseline.effectIds, cases: renderCases, listed: ['filter/noSuchEffect'] }).problems, ['filter/noSuchEffect is listed and has no render case'])
})

function parityLists(root = REPO_ROOT, rev = 'HEAD') {
    const options = root === REPO_ROOT ? catalog : {}
    return {
        cases: treeEffectFileIds(root, 'parity-case.json', rev, options),
        attestations: treeEffectFileIds(root, 'parity-attestation.json', rev, options),
        registered: registeredParityEffectIds(root, options),
    }
}

const PARITY_LABELS = {
    cases: 'The list of parity cases',
    attestations: 'The list of parity attestations',
    registered: 'The list of IDs that the attestation verifier registers',
}

test('the parity cases, the attestations and the IDs that the verifier registers each equal the baseline ID set', () => {
    const lists = parityLists()
    assert.deepEqual(lists.cases, baseline.effectIds)
    assert.deepEqual(lists.attestations, baseline.effectIds)
    assert.deepEqual(lists.registered, baseline.effectIds)
    assert.deepEqual(parityGateProblems(baseline.effectIds, lists), [])
})

test('deleting a parity case or an attestation, or putting one ID in place of another, fails the parity gate', () => {
    const lists = parityLists()
    const removed = baseline.effectIds[0]
    const inserted = `${removed}Substitute`
    for (const [field, label] of Object.entries(PARITY_LABELS)) {
        const deleted = { ...lists, [field]: lists[field].filter(id => id !== removed) }
        assert.deepEqual(parityGateProblems(baseline.effectIds, deleted), [`${label} differs from the baseline's effectIds: missing ${removed}`])
        const substituted = { ...lists, [field]: lists[field].map(id => (id === removed ? inserted : id)).sort() }
        assert.deepEqual(new Set(substituted[field]).size, new Set(lists[field]).size)
        assert.deepEqual(parityGateProblems(baseline.effectIds, substituted), [`${label} differs from the baseline's effectIds: missing ${removed}; not in the baseline ${inserted}`])
    }
    assert.deepEqual(parityGateProblems(baseline.effectIds, parityLists()), [])
})

test('the parity lists are read from the tree: a missing case and a missing attestation fail the gate', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'portable-parity-'))
    try {
        const [noCase, noAttestation] = baseline.effectIds
        for (const id of baseline.effectIds) {
            const dir = path.join(root, 'shaders/effects', ...id.split('/'))
            fs.mkdirSync(dir, { recursive: true })
            fs.writeFileSync(path.join(dir, 'definition.js'), '')
            if (id !== noCase) fs.writeFileSync(path.join(dir, 'parity-case.json'), '{}')
            if (id !== noAttestation) fs.writeFileSync(path.join(dir, 'parity-attestation.json'), '{}')
        }
        execFileSync('git', ['-C', root, 'init', '-q', '--initial-branch=2.x'])
        execFileSync('git', ['-C', root, 'add', '-A'])
        const tree = execFileSync('git', ['-C', root, 'write-tree'], { encoding: 'utf8' }).trim()
        assert.deepEqual(treeEffectIds(root, tree), baseline.effectIds)
        assert.deepEqual(parityGateProblems(baseline.effectIds, parityLists(root, tree)), [
            `${PARITY_LABELS.cases} differs from the baseline's effectIds: missing ${noCase}`,
            `${PARITY_LABELS.attestations} differs from the baseline's effectIds: missing ${noAttestation}`,
            `${PARITY_LABELS.registered} differs from the baseline's effectIds: missing ${noCase}`,
        ])
    } finally {
        fs.rmSync(root, { recursive: true, force: true })
    }
})

test('a performance budget is the frozen factor times the worst round median, never below the floor', () => {
    assert.deepEqual(PERF_POLICY, { warmupFrames: 10, measuredFrames: 30, rounds: 3, frame: 'stepFrame', budgetFactor: 3, budgetFloorMs: 2 })
    assert.equal(perfBudget([1, 2, 1.5]), 6)
    assert.equal(perfBudget([0.1, 0.2, 0.3]), 2)
    assert.equal(perfBudget([0.9, 0.7, 0.8]), 2.7)
})

test('each render case records what its program sets, its expected alpha and its budgets, and they hold', async () => {
    const doc = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, RENDER_CASES_RELATIVE), 'utf8'))
    assert.deepEqual(doc.performancePolicy, { ...PERF_POLICY })
    for (const [id, renderCase] of Object.entries(doc.cases)) {
        // The seeds (defaults included) and the target's arguments are those of the compiled program.
        assert.deepEqual({ seeds: renderCase.seeds, parameters: renderCase.parameters }, await describeCase(REPO_ROOT, id, renderCase), id)
        if (renderCase.withoutTarget) {
            assert.deepEqual(await programErrors(REPO_ROOT, renderCase.withoutTarget), [], `${id}: its withoutTarget program compiles`)
            assert.equal(await runsTarget(REPO_ROOT, id, renderCase.withoutTarget), false, `${id}: its withoutTarget program leaves the target out`)
        }
        const pin = JSON.parse(fs.readFileSync(pinPath(REPO_ROOT, id), 'utf8'))
        assert.equal(pin.case, `${RENDER_CASES_RELATIVE}#${id}`, id)
        assert.deepEqual(pin.resolution, renderCase.resolution, id)
        const gpus = Object.keys(pin.baselines)
        assert.ok(gpus.length >= 1, `${id}: its pin holds a GPU`)
        const gpu = renderCase.performance?.gpu
        assert.ok(gpus.includes(gpu), `${id}: its budgets were measured on a GPU its pin holds`)
        for (const backend of ['webgl2', 'webgpu']) {
            assert.deepEqual(renderCase.expectedAlpha?.[backend], pin.baselines[gpu][backend].alpha, `${id} ${backend} alpha`)
            assert.ok(pin.baselines[gpu][backend].nonzeroRgbPixels > 0, `${id} ${backend} is lit`)
            assert.ok(Number.isFinite(renderCase.performance[backend]?.budgetMs) && renderCase.performance[backend].budgetMs >= PERF_POLICY.budgetFloorMs, `${id} ${backend} budget`)
        }
        assert.deepEqual(Object.keys(renderCase.performance).sort(), ['gpu', 'webgl2', 'webgpu'], `${id}: only budgets are stored, not measurements`)
    }
})

test('the baseline names its source, its reference release and the published list', () => {
    assert.match(baseline.sourceSha, /^[0-9a-f]{40}$/)
    assert.match(baseline.reference.version, /^1\.\d+\.\d+$/)
    assert.match(baseline.reference.git_hash, /^[0-9a-f]{40}$/)
    // The published list agrees with the tree, or each difference is explained.
    const explained = new Set(baseline.explainedDifferences.map(entry => entry.effectId))
    const published = new Set(baseline.referenceEffectIds)
    const tree = new Set(baseline.effectIds)
    assert.deepEqual(baseline.effectIds.filter(id => !published.has(id) && !explained.has(id)), [])
    assert.deepEqual(baseline.referenceEffectIds.filter(id => !tree.has(id) && !explained.has(id)), [])
})

test('deleting one ID and inserting another, with the same number of entries, fails', () => {
    const mutated = copy()
    const removed = mutated.treeIds[0]
    const inserted = `${removed}Substitute`
    const rename = id => (id === removed ? inserted : id)
    mutated.treeIds = mutated.treeIds.map(rename).sort()
    mutated.manifestIds = mutated.manifestIds.map(rename).sort()
    mutated.exportKinds = mutated.exportKinds.map(([id, kind]) => [rename(id), kind])
    mutated.metadata = Object.fromEntries(Object.entries(mutated.metadata).map(([id, value]) => [rename(id), value]))
    assert.deepEqual(new Set(mutated.treeIds).size, new Set(observed.treeIds).size)
    const problems = compareCatalog(baseline, mutated, context())
    assert.ok(problems.some(problem => problem.includes(`missing ${removed}`)), problems.join('\n'))
    assert.ok(problems.some(problem => problem.includes(inserted)), problems.join('\n'))
})

test('changing an enum value fails', () => {
    const [id, name, entries] = choicesOf(observed.metadata).find(([effectId, , list]) => !awaiting.has(effectId) && list.some(([, value]) => typeof value === 'number'))
    const mutated = copy()
    const choices = mutated.metadata[id].definition.globals[name].choices
    const [key] = entries.find(([, value]) => typeof value === 'number')
    choices[key] = choices[key] + 1000
    const problems = compareCatalog(baseline, mutated, context())
    assert.ok(problems.some(problem => problem.includes(`metadata of ${id}`) && problem.includes(`globals.${name}.choices`)), problems.join('\n'))
})

test('reordering choices fails, with the same keys and values', () => {
    const [id, name, entries] = choicesOf(observed.metadata).find(([effectId, , list]) => !awaiting.has(effectId) && list.length >= 2)
    const mutated = copy()
    const global = mutated.metadata[id].definition.globals[name]
    global.choices = Object.fromEntries([...entries].reverse())
    assert.deepEqual(new Set(Object.keys(global.choices)), new Set(entries.map(([key]) => key)))
    const problems = compareCatalog(baseline, mutated, context())
    assert.ok(problems.some(problem => problem.includes(`metadata of ${id}`)), problems.join('\n'))
})

test('turning a class export into an instance fails', () => {
    const mutated = copy()
    const index = mutated.exportKinds.findIndex(([, kind]) => kind === 'class')
    assert.ok(index >= 0, 'the catalog has a class export')
    const [id] = mutated.exportKinds[index]
    mutated.exportKinds[index] = [id, 'instance']
    const problems = compareCatalog(baseline, mutated, context())
    assert.ok(problems.some(problem => problem.includes(`export kind of ${id} is instance`)), problems.join('\n'))
})

test('the restored catalog passes again', () => {
    assert.deepEqual(compareCatalog(baseline, copy(), context()), [])
})

test('a difference from the published list passes only when explainedDifferences names it with a main commit', () => {
    const removed = sharedEffectId
    assert.ok(removed)
    const mutated = copy()
    mutated.treeIds = mutated.treeIds.filter(id => id !== removed)
    mutated.manifestIds = mutated.manifestIds.filter(id => id !== removed)
    mutated.exportKinds = mutated.exportKinds.filter(([id]) => id !== removed)
    delete mutated.metadata[removed]
    const next = rewriteEffects(baseline, {
        ids: [removed], commit: MAIN_COMMIT, onMain: true, present: new Set(mutated.treeIds),
        exportKinds: new Map(), metadata: {},
    })
    assert.deepEqual(next.explainedDifferences.at(-1), { effectId: removed, change: 'removed', commit: MAIN_COMMIT })
    assert.equal(next.effectIds.includes(removed), false)
    assert.equal(removed in next.metadata, false)
    const withoutMergeBase = context({ mergeBaseIds: next.effectIds })
    assert.deepEqual(compareCatalog(next, mutated, withoutMergeBase), [])

    const unexplained = structuredClone(next)
    unexplained.explainedDifferences = []
    assert.ok(compareCatalog(unexplained, mutated, withoutMergeBase).some(problem => problem.includes(`${removed} is in the published list`)))

    const notOnMain = structuredClone(next)
    notOnMain.explainedDifferences.at(-1).commit = UNKNOWN_COMMIT
    assert.ok(compareCatalog(notOnMain, mutated, withoutMergeBase).some(problem => problem.includes(`names ${UNKNOWN_COMMIT}`)))
})

test('removing an effect added after the reference retains its addition and records its removal', () => {
    const id = 'synth/example'
    const original = { referenceEffectIds: [], effectIds: [], exportKinds: [], metadata: {}, explainedDifferences: [] }
    const added = rewriteEffects(original, {
        ids: [id], commit: MAIN_COMMIT, onMain: true, present: new Set([id]),
        exportKinds: new Map([[id, 'instance']]), metadata: { [id]: {} },
    })
    const removed = rewriteEffects(added, {
        ids: [id], commit: LINE_COMMIT, onMain: false, reason: 'Renamed effect', present: new Set(),
        exportKinds: new Map(), metadata: {},
    })
    assert.deepEqual(removed.effectIds, [])
    assert.deepEqual(removed.explainedDifferences, [
        { effectId: id, change: 'added', commit: MAIN_COMMIT },
        { effectId: id, change: 'removed', commit: LINE_COMMIT, reason: 'Renamed effect' },
    ])
})

test('an explainedDifferences entry has no source, or the source "runtime"', () => {
    const entry = baseline.explainedDifferences.find(old => old.source === 'runtime')
    assert.ok(entry, 'the baseline records a definition runtime change')
    assert.deepEqual(compareCatalog(baseline, copy(), context()), [])
    const unknown = structuredClone(baseline)
    unknown.explainedDifferences.find(old => old.source === 'runtime').source = 'loader'
    assert.deepEqual(compareCatalog(unknown, copy(), context()),
        [`explainedDifferences entry for ${entry.effectId} has an unknown source "loader"`])
})

// Every platform's git must run in the isolated environment: a null device
// path such as Windows' \\.\nul is not a configuration file git can read.
// The test covers the platform it runs on.
test('git runs in the isolated environment on this platform, and reads no configuration of the caller', () => {
    const home = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'isolated-git-'))
    const saved = process.env.GIT_DIR
    try {
        assert.throws(() => isolatedGitEnv(os.tmpdir()), /needs an empty directory/)
        process.env.GIT_DIR = path.join(home, 'elsewhere.git')
        const env = isolatedGitEnv(home)
        assert.ok(fs.statSync(env.GIT_CONFIG_GLOBAL).isFile(), 'the global configuration is a regular file')
        assert.equal(env.GIT_DIR, undefined, 'a GIT_* variable of the caller does not reach git')
        const repo = path.join(home, 'repo')
        execFileSync('git', ['init', '-q', '--initial-branch=2.x', '--template=', repo], { env })
        // Every scope: only the new repository's own configuration is read.
        const origins = execFileSync('git', ['config', '--list', '--show-origin'], { cwd: repo, env, encoding: 'utf8' })
            .split('\n').filter(Boolean).map(line => line.split('\t')[0])
        assert.ok(origins.length > 0)
        assert.deepEqual([...new Set(origins)], ['file:.git/config'])
    } finally {
        if (saved === undefined) delete process.env.GIT_DIR
        else process.env.GIT_DIR = saved
        fs.rmSync(home, { recursive: true, force: true })
    }
})

// The record refuses these before it checks the tree or writes the baseline.
test('the record refuses a commit that changes neither the effect nor the definition runtime', async () => {
    const unrelated = execFileSync('git', ['-C', REPO_ROOT, 'rev-parse', '4c3c599d^{commit}'], { encoding: 'utf8' }).trim()
    await assert.rejects(() => recordEffects(REPO_ROOT, { ids: ['points/attractor'], commit: unrelated }),
        { message: `${unrelated} changes nothing under shaders/effects/points/attractor/ nor in the definition runtime (shaders/src/runtime/effect.js, shaders/src/renderer/canvas.js)` })
})

// The runtime path, on commits this test makes in an export of HEAD: one that
// changes only a comment in the definition runtime, and one after it that
// rewrites the first one's context, so the first no longer applies in reverse.
test('the record refuses a runtime commit that leaves the effect alone, and one that does not apply in reverse to HEAD', async () => {
    const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'catalog-runtime-'))
    const home = path.join(scratch, 'home')
    fs.mkdirSync(home)
    const env = isolatedGitEnv(home)
    const clone = path.join(scratch, 'clone')
    const git = (...args) => execFileSync('git', ['-c', 'user.name=catalog test', '-c', 'user.email=catalog-test@example.invalid', '-c', 'commit.gpgsign=false', ...args],
        { cwd: clone, env, encoding: 'utf8' }).trim()
    try {
        const head = execFileSync('git', ['-C', REPO_ROOT, 'rev-parse', 'HEAD'], { env, encoding: 'utf8' }).trim()
        exportReferenceSource(REPO_ROOT, head, clone)
        const inputs = [BASELINE_RELATIVE, 'shaders/effects/manifest.json', 'shaders/effects/points/attractor']
        installInputs(REPO_ROOT, clone, inputs)
        git('init', '-q', '--initial-branch=2.x')
        git('add', '-A')
        git('add', '-f', '--', ...inputs)
        git('commit', '-q', '-m', 'Seed the runtime fixture with the pinned effect')
        const effect = path.join(clone, 'shaders/src/runtime/effect.js')
        const commit = (text, message) => {
            fs.writeFileSync(effect, text)
            git('commit', '-q', '-a', '-m', message)
            return git('rev-parse', 'HEAD')
        }
        const source = fs.readFileSync(effect, 'utf8')
        const commentOnly = commit(`// A comment only.\n${source}`, 'comment only')
        await assert.rejects(() => recordEffects(clone, { ids: ['points/attractor'], commit: commentOnly }),
            { message: `${commentOnly} changes the definition runtime, but not the metadata of points/attractor` })
        commit(`// A comment only.\n// Another comment, in its context.\n${source}`, 'rewrite the context')
        await assert.rejects(() => recordEffects(clone, { ids: ['points/attractor'], commit: commentOnly }),
            error => error.message.startsWith(`${commentOnly}'s change to the definition runtime does not apply in reverse to HEAD:`))
        assert.equal(git('status', '--porcelain'), '', 'the refused records write nothing')
    } finally {
        fs.rmSync(scratch, { recursive: true, force: true })
    }
})

test('until the migration is closed, the IDs must equal the merge base\'s; once closed, a 2.x commit needs a reason', () => {
    const changed = sharedEffectId
    assert.ok(changed)
    assert.ok(compareCatalog(baseline, copy(), context({ mergeBaseIds: baseline.effectIds.slice(1), closed: false }))
        .some(problem => problem.includes('merge base')))
    assert.deepEqual(compareCatalog(baseline, copy(), context({ mergeBaseIds: baseline.effectIds.slice(1), closed: true })), [])

    assert.throws(() => rewriteEffects(baseline, {
        ids: [changed], commit: LINE_COMMIT, onMain: false, present: new Set(baseline.effectIds),
        exportKinds: new Map(baseline.exportKinds), metadata: baseline.metadata,
    }), /needs --reason/)
    const withReason = rewriteEffects(baseline, {
        ids: [changed], commit: LINE_COMMIT, reason: 'regenerated meshes', onMain: false, present: new Set(baseline.effectIds),
        exportKinds: new Map(baseline.exportKinds), metadata: baseline.metadata,
    })
    assert.deepEqual(withReason.explainedDifferences.at(-1), { effectId: changed, change: 'changed', commit: LINE_COMMIT, reason: 'regenerated meshes' })
    assert.deepEqual(withReason.effectIds, baseline.effectIds)
    // Before the migration is closed, only a main commit explains an entry.
    assert.ok(compareCatalog(withReason, copy(), context({ closed: false })).some(problem => problem.includes(`names ${LINE_COMMIT}`)))
    assert.deepEqual(compareCatalog(withReason, copy(), context({ closed: true })), [])
    const noReason = structuredClone(withReason)
    delete noReason.explainedDifferences.at(-1).reason
    assert.ok(compareCatalog(noReason, copy(), context({ closed: true })).some(problem => problem.includes(`names ${LINE_COMMIT}`)))
})

test('the baseline\'s source must be a commit on origin/2.x itself, not only below HEAD', () => {
    const problems = compareCatalog(baseline, copy(), context({ commitOn: () => ({ main: false, published: false, line: true }) }))
    assert.ok(problems.some(problem => problem.includes(`sourceSha ${baseline.sourceSha}`)), problems.join('\n'))
})

test('--record --effects refuses a mistyped ID, and a reason with a main commit', () => {
    const fields = { present: new Set(baseline.effectIds), exportKinds: new Map(baseline.exportKinds), metadata: baseline.metadata }
    assert.throws(() => rewriteEffects(baseline, { ids: ['filter/noSuchEffect'], commit: MAIN_COMMIT, onMain: true, ...fields }), /Neither the tree nor the baseline has filter\/noSuchEffect/)
    assert.throws(() => rewriteEffects(baseline, { ids: [baseline.effectIds[0]], commit: MAIN_COMMIT, onMain: true, reason: 'a reason', ...fields }), /--reason is for a 2.x commit only/)
})

test('--check reads no network', async () => {
    const saved = globalThis.fetch
    globalThis.fetch = () => { throw new Error('--check must not use the network') }
    try {
        assert.deepEqual(await check(REPO_ROOT, catalog), [])
    } finally {
        globalThis.fetch = saved
    }
})

test('state and uniforms: each class export load is a fresh instance with its own containers; an instance export is one shared instance', async () => {
    const renderer = new CanvasRenderer({ basePath: pathToFileURL(path.join(REPO_ROOT, 'shaders')).href })
    for (const [id, kind] of baseline.exportKinds) {
        const [namespace, name] = id.split('/')
        const first = (await renderer.loadEffectDefinition(namespace, name)).instance
        const second = (await renderer.loadEffectDefinition(namespace, name)).instance
        for (const key of ['state', 'uniforms']) {
            assert.equal(typeof first[key], 'object', `${id} ${key}`)
            assert.notEqual(first[key], null, `${id} ${key}`)
        }
        if (kind === 'class') {
            assert.notEqual(first, second, id)
            assert.notEqual(first.state, second.state, `${id} shares state between loads`)
            assert.notEqual(first.uniforms, second.uniforms, `${id} shares uniforms between loads`)
        } else {
            assert.equal(first, second, id)
        }
    }
})

test('baseline membership follows the recorded changes and the native export contains every definition', () => {
    const expected = new Set(treeEffectIds(REPO_ROOT, baseline.sourceSha))
    for (const { effectId, change } of baseline.explainedDifferences) {
        if (change === 'added') expected.add(effectId)
        if (change === 'removed') expected.delete(effectId)
    }
    assert.deepEqual([...expected].sort(), baseline.effectIds)
    const head = execFileSync('git', ['-C', REPO_ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'portable-reference-')), 'source')
    try {
        exportReferenceSource(REPO_ROOT, head, dir)
        assert.equal(fs.existsSync(path.join(dir, '.git')), false, 'the export is a plain directory')
        installInputs(REPO_ROOT, dir, ['shaders/effects', 'shaders/shared'])
        const exported = verifyEffectsTree(path.join(dir, 'shaders/effects'), catalog.effectsTreeId)
        assert.deepEqual(treeEffectFileIds(REPO_ROOT, 'definition.json', head, exported), baseline.effectIds)
        for (const id of baseline.effectIds) {
            const file = path.join(dir, 'shaders/effects', id, 'definition.json')
            const definition = JSON.parse(fs.readFileSync(file, 'utf8'))
            assert.equal(definition.format, 'noisemaker-portable-effect', id)
            assert.equal(definition.version, 2, id)
            assert.ok(fs.existsSync(path.join(path.dirname(file), 'definition.js')), id)
        }
        assert.throws(() => exportReferenceSource(REPO_ROOT, head, dir), /already exists/)
    } finally {
        fs.rmSync(path.dirname(dir), { recursive: true, force: true })
    }
})

// Focused CPU regression and negative controls for pins() check-mode batching.
// Exercises the real spawnSync child-process path against a temporary checkout
// with a stub pin-effect-pixels.mjs, without launching a browser or GPU.
function makePinCheckRepo(scratch, { baselineIds, caseIds, pinIds, stubBody }) {
    const root = path.join(scratch, 'repo')
    const write = (rel, content) => {
        const full = path.join(root, rel)
        fs.mkdirSync(path.dirname(full), { recursive: true })
        fs.writeFileSync(full, content)
    }
    write(BASELINE_RELATIVE, `${JSON.stringify({ effectIds: baselineIds }, null, 2)}\n`)
    write(RENDER_CASES_RELATIVE, `${JSON.stringify({ cases: Object.fromEntries(caseIds.map(id => [id, {}])) }, null, 2)}\n`)
    for (const id of pinIds) write(path.relative(root, pinPath(root, id)), '{}\n')
    const invocations = path.join(scratch, 'invocations.jsonl')
    write('shaders/scripts/pin-effect-pixels.mjs', [
        "import fs from 'node:fs'",
        `fs.appendFileSync(${JSON.stringify(invocations)}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd() }) + '\\n')`,
        stubBody,
        '',
    ].join('\n'))
    return {
        root,
        readInvocations: () => (fs.existsSync(invocations)
            ? fs.readFileSync(invocations, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
            : []),
    }
}

test('pins() check mode batches checkable targets in one exact-source both-backend invocation', async () => {
    const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'portable-pin-check-batch-'))
    try {
        const ids = ['filter/alpha', 'synth/beta', 'synth/gamma']
        const fixture = makePinCheckRepo(scratch, {
            baselineIds: ids,
            caseIds: ids,
            pinIds: ids,
            stubBody: [
                "const entries = process.argv[process.argv.indexOf('--entries') + 1].split(',')",
                "for (const id of entries) {",
                "    console.log('  webgl2 IDENTICAL  before=aaa after=aaa')",
                "    console.log('  webgpu IDENTICAL  before=bbb after=bbb')",
                "    console.log(`ok ${id}`)",
                '}',
                "console.log(`${entries.length} of ${entries.length} pins hold on webgl2 and webgpu`)",
            ].join('\n'),
        })
        const logs = []
        const result = await pins(fixture.root, { mode: 'check', log: line => logs.push(line) })
        assert.deepEqual(result, { rendered: ids, problems: [] })
        assert.deepEqual(logs, ids.map(id => `ok ${id}`))
        const calls = fixture.readInvocations()
        assert.equal(calls.length, 1, 'check mode runs the pin tool once for the whole batch')
        assert.equal(calls[0].cwd, fixture.root)
        assert.deepEqual(calls[0].argv, [
            '--case', path.join(fixture.root, RENDER_CASES_RELATIVE),
            '--entries', ids.join(','),
            '--pins', path.join(fixture.root, PINS_RELATIVE),
        ])
        assert.equal(calls[0].argv.includes('--bundles'), false, 'check mode stays bound to source')
        assert.equal(calls[0].argv.includes('--backend'), false, 'check mode runs both backends')

        // A listed subset passes only those targets (deduplicating repeated listed IDs).
        const subset = await pins(fixture.root, { mode: 'check', listed: ['synth/gamma', 'filter/alpha', 'synth/gamma'] })
        assert.deepEqual(subset, { rendered: ['synth/gamma', 'filter/alpha'], problems: [] })
        assert.deepEqual(fixture.readInvocations().at(-1).argv, [
            '--case', path.join(fixture.root, RENDER_CASES_RELATIVE),
            '--entries', 'synth/gamma,filter/alpha',
            '--pins', path.join(fixture.root, PINS_RELATIVE),
        ])
    } finally {
        fs.rmSync(scratch, { recursive: true, force: true })
    }
})

test('pins() check mode preserves missing-case and missing-baseline pre-checks, and skips spawning when nothing is checkable', async () => {
    const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'portable-pin-check-pre-'))
    try {
        const ids = ['filter/alpha', 'synth/beta', 'synth/gamma']
        const fixture = makePinCheckRepo(scratch, {
            baselineIds: ids,
            caseIds: ['filter/alpha', 'synth/beta'],
            pinIds: ['synth/beta'],
            stubBody: "console.log('ok synth/beta')",
        })
        const logs = []
        const result = await pins(fixture.root, { mode: 'check', log: line => logs.push(line) })
        assert.deepEqual(result.rendered, ['synth/beta'])
        assert.deepEqual(result.problems, [
            'synth/gamma has no render case',
            `filter/alpha: it has no pin baseline (${path.relative(fixture.root, pinPath(fixture.root, 'filter/alpha'))})`,
        ])
        assert.deepEqual(logs, ['FAILED filter/alpha', 'ok synth/beta'])
        assert.equal(fixture.readInvocations().length, 1)
        assert.deepEqual(fixture.readInvocations()[0].argv.slice(2, 4), ['--entries', 'synth/beta'])

        // When no target has a pin baseline, the tool is never spawned with empty --entries.
        const emptyScratch = path.join(scratch, 'empty')
        fs.mkdirSync(emptyScratch)
        const emptyFixture = makePinCheckRepo(emptyScratch, {
            baselineIds: ['filter/alpha'],
            caseIds: ['filter/alpha'],
            pinIds: [],
            stubBody: 'process.exit(99)',
        })
        const emptyResult = await pins(emptyFixture.root, { mode: 'check' })
        assert.deepEqual(emptyResult.rendered, [])
        assert.equal(emptyResult.problems.length, 1)
        assert.match(emptyResult.problems[0], /^filter\/alpha: it has no pin baseline/)
        assert.equal(emptyFixture.readInvocations().length, 0)
    } finally {
        fs.rmSync(scratch, { recursive: true, force: true })
    }
})

test('pins() check mode rejects failures, missing/duplicate/conflicting/unexpected results, and nonzero/signal exits', async () => {
    const ids = ['filter/alpha', 'synth/beta', 'synth/gamma']
    const scenarios = [
        {
            name: 'per-case FAILED preserves diagnostic and passing siblings',
            stubBody: [
                "console.log('ok filter/alpha')",
                "console.log('FAILED synth/beta: PIXEL PIN FAILED: webgpu: aaa -> bbb')",
                "console.log('ok synth/gamma')",
                'process.exit(1)',
            ].join('\n'),
            expectedRendered: ['filter/alpha', 'synth/gamma'],
            expectedPatterns: [/^synth\/beta: PIXEL PIN FAILED: webgpu: aaa -> bbb$/],
            exactProblemCount: 1,
        },
        {
            name: 'per-case FAILED fails even if child exits 0',
            stubBody: [
                "console.log('ok filter/alpha')",
                "console.log('FAILED synth/beta: mismatch')",
                "console.log('ok synth/gamma')",
            ].join('\n'),
            expectedRendered: ['filter/alpha', 'synth/gamma'],
            expectedPatterns: [/^synth\/beta: mismatch$/],
        },
        {
            name: 'missing terminal result fails even if child exits 0',
            stubBody: [
                "console.log('ok filter/alpha')",
                "console.log('ok synth/beta')",
            ].join('\n'),
            expectedRendered: ['filter/alpha', 'synth/beta'],
            expectedPatterns: [/^synth\/gamma: pin check did not complete$/],
        },
        {
            name: 'duplicate ok result fails even if child exits 0',
            stubBody: [
                "console.log('ok filter/alpha')",
                "console.log('ok synth/beta')",
                "console.log('ok synth/beta')",
                "console.log('ok synth/gamma')",
            ].join('\n'),
            expectedRendered: ['filter/alpha', 'synth/gamma'],
            expectedPatterns: [/^synth\/beta: duplicate ok pin result$/],
        },
        {
            name: 'duplicate FAILED result records both failure and duplicate rejection',
            stubBody: [
                "console.log('ok filter/alpha')",
                "console.log('FAILED synth/beta: first')",
                "console.log('FAILED synth/beta: second')",
                "console.log('ok synth/gamma')",
                'process.exit(1)',
            ].join('\n'),
            expectedRendered: ['filter/alpha', 'synth/gamma'],
            expectedPatterns: [/^synth\/beta: first$/, /^synth\/beta: duplicate FAILED pin result \(second\)$/],
        },
        {
            name: 'conflicting ok then FAILED fails even if child exits 0',
            stubBody: [
                "console.log('ok filter/alpha')",
                "console.log('ok synth/beta')",
                "console.log('FAILED synth/beta: later failure')",
                "console.log('ok synth/gamma')",
            ].join('\n'),
            expectedRendered: ['filter/alpha', 'synth/gamma'],
            expectedPatterns: [/^synth\/beta: conflicting ok and FAILED pin results \(later failure\)$/],
        },
        {
            name: 'conflicting FAILED then ok fails even if child exits 0',
            stubBody: [
                "console.log('ok filter/alpha')",
                "console.log('FAILED synth/beta: early failure')",
                "console.log('ok synth/beta')",
                "console.log('ok synth/gamma')",
            ].join('\n'),
            expectedRendered: ['filter/alpha', 'synth/gamma'],
            expectedPatterns: [/^synth\/beta: early failure$/, /^synth\/beta: conflicting ok and FAILED pin results$/],
        },
        {
            name: 'unexpected ok and unexpected FAILED IDs fail even if child exits 0',
            stubBody: [
                "console.log('ok filter/alpha')",
                "console.log('ok synth/beta')",
                "console.log('ok synth/gamma')",
                "console.log('ok user/strayOk')",
                "console.log('FAILED user/strayFail: extra')",
            ].join('\n'),
            expectedRendered: ids,
            expectedPatterns: [/^unexpected pin result: ok user\/strayOk$/, /^unexpected pin result: FAILED user\/strayFail: extra$/],
        },
        {
            name: 'nonzero child exit 1 fails even when every expected ok line appeared',
            stubBody: [
                "console.log('ok filter/alpha')",
                "console.log('ok synth/beta')",
                "console.log('ok synth/gamma')",
                "console.error('teardown failed')",
                'process.exit(1)',
            ].join('\n'),
            expectedRendered: ids,
            expectedPatterns: [/the pin tool exited with status 1.*teardown failed/],
        },
        {
            name: 'nonzero child exit 2 is reported even alongside a per-case FAILED',
            stubBody: [
                "console.log('ok filter/alpha')",
                "console.log('FAILED synth/beta: bad')",
                "console.log('ok synth/gamma')",
                'process.exit(2)',
            ].join('\n'),
            expectedRendered: ['filter/alpha', 'synth/gamma'],
            expectedPatterns: [/^synth\/beta: bad$/, /the pin tool exited with status 2/],
        },
        {
            name: 'signal-terminated child (status null) fails even after every expected ok line appeared',
            stubBody: [
                "console.log('ok filter/alpha')",
                "console.log('ok synth/beta')",
                "console.log('ok synth/gamma')",
                "process.kill(process.pid, 'SIGTERM')",
            ].join('\n'),
            expectedRendered: ids,
            expectedPatterns: [process.platform === 'win32'
                ? /the pin tool exited with status 1/
                : /the pin tool exited on signal SIGTERM/],
        },
    ]

    for (const scenario of scenarios) {
        const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'portable-pin-check-neg-'))
        try {
            const fixture = makePinCheckRepo(scratch, {
                baselineIds: ids,
                caseIds: ids,
                pinIds: ids,
                stubBody: scenario.stubBody,
            })
            const result = await pins(fixture.root, { mode: 'check' })
            assert.deepEqual(result.rendered, scenario.expectedRendered, `${scenario.name}: rendered`)
            assert.ok(result.problems.length > 0, `${scenario.name}: must fail`)
            if (scenario.exactProblemCount !== undefined) {
                assert.equal(result.problems.length, scenario.exactProblemCount, `${scenario.name}: problem count (${result.problems.join('; ')})`)
            }
            for (const pattern of scenario.expectedPatterns) {
                assert.ok(result.problems.some(problem => pattern.test(problem)), `${scenario.name}: expected ${pattern} in ${JSON.stringify(result.problems)}`)
            }
        } finally {
            fs.rmSync(scratch, { recursive: true, force: true })
        }
    }
})
