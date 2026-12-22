// The pinned fixture records the provenance and projection of each input program.
// Rendering compares the verified 2.x distribution to source, both with aligned
// inputs and with the original authored state sizes.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CAMERA_PARAMETERS, CASE_DIR, FIXTURE, LEGACY_DIR, RENDERERS, addShaders1Pragma, applyReferenceInputs, applyStateSizeInputs, applySubstitutedParamAliases, applySubstitutedReferenceInputs, checkCases, checkFixture, coveragePlan, effectInterfacesMatch, emitterSizes, exemptionsOf, f16ToF32, f32ToF16, inventoryDigest, isCameraOrRendererEffect, legacyCopy, legacyPrograms, migratedLineOffset, proofPlan, proofProblems,
    referenceInputProblems, renderProblems, renderersOf, resolveAwaitingSubstitutions, sha256, stateSizeInputProblems, stripDerivedCaseFields, substitutedParamAliases, surfaceInputProblems, validateSurfaceCaptureAndBinding, w25SubstitutionCandidates } from '../scripts/framing-corpus.mjs'
import { lex } from '../src/lang/lexer.js'
import { migrate } from '../src/lang/migration.js'
import { OUTPUTS, TOLERANCE_PX, proveProgram } from './camera-migration-projection.mjs'
import { CASES_PER_PAGE, disposeCaseRenderer, renderCaseAtFrame, runIsolatedCase } from './framing-corpus-lifecycle.mjs'
import {
    applyLegacy1xReferenceStateSize,
    validateLegacy1xReferenceStateSize,
} from '../../scripts/lib/legacy-statesize-ref.mjs'
import { readDefinitionJson } from '../../scripts/lib/portable-catalog.mjs'
import { CanvasRenderer } from '../src/renderer/canvas.js'
import { Pipeline } from '../src/runtime/pipeline.js'
import { WebGL2Backend } from '../src/runtime/backends/webgl2.js'
import { Effect } from '../src/runtime/effect.js'
import { registerEffect } from '../src/runtime/registry.js'
import { registerOp } from '../src/lang/ops.js'
import { registerStarterOps } from '../src/lang/validator.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const fixture = JSON.parse(fs.readFileSync(path.join(root, FIXTURE), 'utf8'))
const SHA = /^[0-9a-f]{40}$/, SHA256 = /^[0-9a-f]{64}$/
// The inventory's digest, pinned here apart from the fixture: a change to the corpus changes this line too.
const INVENTORY_SHA256 = '98c01f9d606fed08df5590a0f1495792d3437c228f09553a08e230485257d1a1'

const readCase = file => {
    const full = path.join(root, file)
    return fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : null
}
const caseDir = () => fs.readdirSync(path.join(root, CASE_DIR))
// The legacy files at the pinned commit, from their byte-for-byte copies: a CI checkout has no history.
const atPinnedCommit = file => fs.readFileSync(path.join(root, legacyCopy(file)))

test('the sources and the 1.x reference are pinned', () => {
    for (const port of fixture.sources.ports) assert.match(port.commit, SHA, port.repository)
    assert.deepEqual(fixture.sources.ports.map(port => port.repository), ['noisemaker-for-blender', 'noisemaker-for-threejs', 'noisemaker-for-godot'])
    assert.match(fixture.sources.noisedeck.commit, SHA)
    assert.deepEqual(Object.keys(fixture.sources.noisedeck.lists), ['curated', 'classic', 'basics'])
    for (const list of Object.values(fixture.sources.noisedeck.lists)) assert.match(list.sha256, SHA256)
    assert.match(fixture.sources.noisemaker.commit, SHA)
    for (const legacy of fixture.sources.noisemaker.legacy) {
        assert.match(legacy.testSha256, SHA256, legacy.name)
        assert.match(legacy.hashFixture.sha256, SHA256, legacy.name)
    }
    assert.match(fixture.reference.version, /^1\.\d+\.\d+$/)
    assert.match(fixture.reference.sha256sums, SHA256)
    assert.match(fixture.reference.coreSha256, SHA256)
    assert.match(fixture.reference.gitHash, SHA)
})

test('the check renders both backends at the two sizes, within half a pixel and an intersection over union of 0.98', () => {
    assert.deepEqual(fixture.check.backends, ['webgl2', 'webgpu'])
    assert.deepEqual(fixture.check.resolutions, [[1024, 1024], [1920, 1080]])
    assert.equal(fixture.check.projectionTolerancePixels, 0.5)
    assert.equal(fixture.check.coverageIntersectionOverUnion, 0.98)
    assert.equal(fixture.check.frame, 0)
    assert.equal(fixture.check.time, 0)
})

test('the case list holds exactly the pinned inventory, and every case file holds its program', () => {
    assert.equal(inventoryDigest(fixture.inventory), INVENTORY_SHA256, 'the inventory is the pinned one')
    for (const source of [...fixture.sources.ports.map(port => `port/${port.repository}`), ...Object.keys(fixture.sources.noisedeck.lists).map(list => `noisedeck/${list}`),
        'definition', 'documentation', ...fixture.sources.noisemaker.legacy.map(legacy => `legacy/${legacy.name}`)]) {
        assert.ok(fixture.inventory.scanned[source] > 0, `${source} was read`)
    }
    assert.deepEqual(checkCases(), [])
})

test('a missing alias, a missing case and its file, and swapped source mappings each fail the check', () => {
    const copy = () => structuredClone(fixture)
    // An alias: one source ID of a case that several sources hold.
    const shared = fixture.cases.findIndex(entry => entry.ids.length > 1)
    const alias = copy()
    const dropped = alias.cases[shared].ids.pop().id
    const missingAlias = checkFixture(alias, readCase, caseDir)
    assert.ok(missingAlias.some(problem => problem.includes(dropped)), `a missing alias: ${missingAlias.join('; ')}`)
    // A whole case and its file.
    const whole = copy()
    const [removed] = whole.cases.splice(0, 1)
    const missingCase = checkFixture(whole, file => file === removed.file ? null : readCase(file), () => caseDir().filter(name => name !== path.basename(removed.file)))
    for (const { id } of removed.ids) assert.ok(missingCase.some(problem => problem.includes(id)), `a missing case: ${id}`)
    // Two cases' source IDs exchanged.
    const swap = copy()
    const [a, b] = swap.cases.slice(0, 2)
    ;[a.ids, b.ids] = [b.ids, a.ids]
    const swapped = checkFixture(swap, readCase, caseDir)
    for (const { id } of [...a.ids, ...b.ids]) assert.ok(swapped.some(problem => problem.includes(id)), `a swapped mapping: ${id}`)
})

test('each case names its sources at their pinned commits, and an ID is listed once', () => {
    const commits = {
        port: Object.fromEntries(fixture.sources.ports.map(port => [port.repository, port.commit])),
        noisedeck: fixture.sources.noisedeck.commit,
        noisemaker: fixture.sources.noisemaker.commit,
    }
    const ids = []
    for (const entry of fixture.cases) {
        assert.ok(entry.file.startsWith(`${CASE_DIR}/`) && entry.file.endsWith('.dsl'), entry.file)
        assert.ok(entry.renderers.length && entry.renderers.every(name => RENDERERS.includes(name)), entry.file)
        for (const item of entry.ids) {
            ids.push(item.id)
            const source = item.source
            if (source.kind === 'port') assert.equal(source.commit, commits.port[source.repository], item.id)
            else if (source.kind === 'noisedeck') assert.equal(source.commit, commits.noisedeck, item.id)
            else if (['definition', 'documentation', 'legacy'].includes(source.kind)) assert.equal(source.commit, commits.noisemaker, item.id)
            else assert.fail(`${item.id}: unknown source kind ${source.kind}`)
        }
        for (const exempt of entry.exempt) assert.ok(Number.isInteger(exempt) && exempt >= 1 && exempt <= 9, `${entry.file}: exemption ${exempt} is a case of the migration's report`)
    }
    assert.equal(new Set(ids).size, ids.length, 'an ID is listed twice')
})

test('the legacy copies are the four pinned files, and nothing else is in their directory', () => {
    const expected = fixture.sources.noisemaker.legacy.flatMap(legacy => [[legacy.test, legacy.testSha256], [legacy.hashFixture.path, legacy.hashFixture.sha256]])
    for (const [file, digest] of expected) assert.equal(sha256(atPinnedCommit(file)), digest, `${legacyCopy(file)} is ${file} as pinned`)
    assert.deepEqual(fs.readdirSync(path.join(root, LEGACY_DIR)).sort(), expected.map(([file]) => path.basename(legacyCopy(file))).sort())
})

test('the legacy cases are the six of the 1.x camera tests, bound to each test and its hash fixture at the pinned commit', () => {
    const legacy = fixture.cases.flatMap(entry => entry.ids.map(item => ({ ...item, entry }))).filter(item => item.source.kind === 'legacy')
    assert.deepEqual(legacy.map(item => item.id).sort(), ['legacy/landscape/default', 'legacy/landscape/pan', 'legacy/landscape/zoom',
        'legacy/points/flat', 'legacy/points/ortho-2d', 'legacy/points/ortho-world'])
    for (const record of fixture.sources.noisemaker.legacy) {
        for (const { name, program } of legacyPrograms(record, atPinnedCommit)) {
            const item = legacy.find(candidate => candidate.id === `legacy/${record.name}/${name}`)
            assert.equal(readCase(item.entry.file), program, item.id)
        }
    }
})

test('a legacy case that its hash fixture or its test does not hold fails the binding', () => {
    const [landscape, points] = fixture.sources.noisemaker.legacy
    const failing = (record, pattern) => assert.throws(() => legacyPrograms(record, atPinnedCommit), pattern)
    const missingKey = structuredClone(landscape); delete missingKey.cases.zoom
    failing(missingKey, /not the table|case keys/)
    const extraKey = structuredClone(points); extraKey.cases.extra = { chain: '', args: '' }
    failing(extraKey, /not the table|case keys/)
    const unbound = structuredClone(points); unbound.cases['ortho-2d'].args = ', viewMode: ortho'
    failing(unbound, /not the table/)
    const otherFixture = structuredClone(landscape); otherFixture.hashFixture.sha256 = '0'.repeat(64)
    failing(otherFixture, /not the pinned hash fixture/)
    const oneBackend = structuredClone(points); oneBackend.hashFixture.backends = ['webgl2']
    failing(oneBackend, /backends/)
})

test('an excluded mention says why it is not a program', () => {
    for (const entry of fixture.excluded) {
        assert.ok(typeof entry.reason === 'string' && entry.reason.length > 0, entry.id)
        assert.ok(!(entry.id in fixture.inventory.ids), `${entry.id} is not both a case and excluded`)
    }
})

test('each case lists the cases of the migration report that it raises', () => {
    for (const entry of fixture.cases) {
        assert.deepEqual(entry.exempt, exemptionsOf(readCase(entry.file)), entry.ids[0].id)
    }
})

const plannedPoints = entry => entry.proof.reduce((sum, item) => sum + item.points, 0)
const REASONS = [/^the report: (unsupported|skipped)(, (unsupported|skipped))?$/, /^the report's case [3-69](, [3-69])*$/, /^a view mode that is not a literal$/,
    /^flat particles$/, /^no content point near the output$/]

test('each case records its proof plan: the points 1.x draws near each output, or why a renderer proves none', () => {
    for (const entry of fixture.cases) {
        const id = entry.ids[0].id
        assert.deepEqual(entry.proof, proofPlan(readCase(entry.file)), `${id}: the recorded plan is the program's`)
        assert.ok(entry.proof.length > 0, `${id}: a plan for each renderer call`)
        for (const item of entry.proof) {
            if (item.points > 0) assert.equal(item.reason, undefined, `${id}: ${item.renderer} on line ${item.line} proves points and records no reason`)
            else assert.ok(REASONS.some(reason => reason.test(item.reason ?? '')), `${id}: ${item.renderer} on line ${item.line} records why it proves no point: ${item.reason}`)
        }
    }
})

// Check (a): the migration's own projection proof, on every corpus program, at the check's sizes and tolerance.
test('every corpus program migrates with its fixed points projected within half a pixel at both sizes, each program proving its plan', () => {
    assert.deepEqual(OUTPUTS.map(out => [out.width, out.height]), fixture.check.resolutions)
    assert.equal(TOLERANCE_PX, fixture.check.projectionTolerancePixels)
    const results = new Map()
    for (const entry of fixture.cases) results.set(entry.ids[0].id, proveProgram(entry.ids[0].id, readCase(entry.file)))
    assert.deepEqual(proofProblems(fixture.cases, results), [])
})

test('a program whose proof is skipped, cut short or missing fails, however many points the others prove', () => {
    const planned = new Map(fixture.cases.map(entry => [entry.ids[0].id, plannedPoints(entry)]))
    assert.deepEqual(proofProblems(fixture.cases, planned), [])
    // The landscape renderer's own default program: no exemption, and points to prove.
    const landscape = fixture.cases.find(entry => entry.ids.some(item => item.id === 'definition/render/renderLandscape3d'))
    const id = landscape.ids[0].id
    assert.deepEqual(landscape.exempt, [])
    assert.ok(plannedPoints(landscape) > 0)
    const omitted = new Map(planned); omitted.set(id, 0)
    assert.ok(proofProblems(fixture.cases, omitted).some(problem => problem.startsWith(`${id}:`)), 'an omitted proof fails')
    const short = new Map(planned); short.set(id, plannedPoints(landscape) - 1)
    assert.ok(proofProblems(fixture.cases, short).some(problem => problem.startsWith(`${id}:`)), 'a proof one point short fails')
    const missing = new Map(planned); missing.delete(id)
    assert.ok(proofProblems(fixture.cases, missing).includes(`${id} has no proof result`))
    const stray = new Map(planned); stray.set('definition/not-a-case', 1)
    assert.ok(proofProblems(fixture.cases, stray).includes('definition/not-a-case has a proof result but is not a listed case'))
    // A renderer that proves no point without a reason fails, as does a case with no plan.
    const unexplained = structuredClone(fixture.cases)
    const target = unexplained.find(entry => entry.ids[0].id === id)
    target.proof = target.proof.map(item => ({ renderer: item.renderer, line: item.line, points: 0 }))
    assert.ok(proofProblems(unexplained, new Map([...planned, [id, 0]])).some(problem => problem.includes('records no reason')))
    delete target.proof
    assert.ok(proofProblems(unexplained, planned).includes(`${id} records no proof plan`))
})

const COVERAGE_EMPTY_REASONS = [/^heightmap3d has no heightTex$/, /^pointsRender density is 0$/]

test('each case records its coverage plan, and empty coverage is permitted only for explicit structural reasons', () => {
    for (const entry of fixture.cases) {
        const id = entry.ids[0].id
        assert.deepEqual(entry.coverage, coveragePlan(readCase(entry.file)), `${id}: the recorded coverage plan is the program's`)
        assert.equal(entry.coverage.length, entry.proof.length, `${id}: coverage plan aligns 1:1 with proof plan`)
        for (let i = 0; i < entry.coverage.length; i++) {
            const item = entry.coverage[i]
            assert.equal(item.renderer, entry.proof[i].renderer, `${id}: coverage step ${i} renderer`)
            assert.equal(item.line, entry.proof[i].line, `${id}: coverage step ${i} line`)
            if (item.allowEmpty) {
                assert.ok(['exact', 'optional'].includes(item.allowEmpty), `${id}: valid allowEmpty kind`)
                assert.ok(COVERAGE_EMPTY_REASONS.some(re => re.test(item.reason ?? '')), `${id}: structural empty reason: ${item.reason}`)
            } else {
                assert.equal(item.reason, undefined, `${id}: non-empty step records no empty reason`)
            }
        }
    }
})

test('renderProblems rejects missing or stray cases, empty coverage on a non-empty step, low IoU, and misapplied case-1 exemptions', () => {
    const keys = []
    for (const backend of fixture.check.backends) {
        for (const [w, h] of fixture.check.resolutions) keys.push(`${backend}:${w}x${h}`)
    }
    const passing = new Map()
    for (const entry of fixture.cases) {
        const perKey = {}
        for (const key of keys) {
            perKey[key] = entry.coverage.map(step => step.allowEmpty === 'exact'
                ? { renderer: step.renderer, lit1: 0, lit2: 0, inter: 0, uni: 0, iou: 0 }
                : { renderer: step.renderer, lit1: 1000, lit2: 1000, inter: 1000, uni: 1000, iou: 1 })
        }
        passing.set(entry.ids[0].id, perKey)
    }
    assert.deepEqual(renderProblems(fixture.cases, passing, fixture.check), [])

    const landscape = fixture.cases.find(entry => entry.ids.some(item => item.id === 'definition/render/renderLandscape3d'))
    const landscapeId = landscape.ids[0].id

    // Empty coverage on a non-empty-planned landscape fails (guards against broken hiding masks).
    const emptyLandscape = new Map(passing)
    emptyLandscape.set(landscapeId, {
        ...structuredClone(passing.get(landscapeId)),
        'webgl2:1024x1024': [{ renderer: 'renderLandscape3d', lit1: 0, lit2: 0, inter: 0, uni: 0, iou: 0 }],
    })
    assert.ok(renderProblems(fixture.cases, emptyLandscape, fixture.check).some(p => p.includes(landscapeId) && p.includes('empty coverage')))

    // Asymmetric empty coverage on an optional zero-density step fails.
    const zeroDensity = fixture.cases.find(entry => entry.coverage.some(step => step.allowEmpty === 'optional'))
    const zeroId = zeroDensity.ids[0].id
    const asymZero = new Map(passing)
    asymZero.set(zeroId, {
        ...structuredClone(passing.get(zeroId)),
        'webgpu:1024x1024': [{ renderer: 'pointsRender', lit1: 0, lit2: 10, inter: 0, uni: 10, iou: 0 }],
    })
    assert.ok(renderProblems(fixture.cases, asymZero, fixture.check).some(p => p.includes(zeroId) && p.includes('empty coverage')))

    // IoU below 0.98 on a non-exempt step fails.
    const lowIou = new Map(passing)
    lowIou.set(landscapeId, {
        ...structuredClone(passing.get(landscapeId)),
        'webgpu:1920x1080': [{ renderer: 'renderLandscape3d', lit1: 1000, lit2: 1000, inter: 970, uni: 1000, iou: 0.97 }],
    })
    assert.ok(renderProblems(fixture.cases, lowIou, fixture.check).some(p => p.includes(landscapeId) && p.includes('IoU 0.970000')))

    // Section 8.4 case 1 exempts ortho particles on non-square 1920x1080, but never on square 1024x1024.
    const orthoPoints = fixture.cases.find(entry => entry.exempt.includes(1) && entry.coverage.some(s => s.mode === 'ortho' && s.renderer !== 'renderLandscape3d'))
    const orthoId = orthoPoints.ids[0].id
    const orthoRect = new Map(passing)
    orthoRect.set(orthoId, {
        ...structuredClone(passing.get(orthoId)),
        'webgl2:1920x1080': orthoPoints.coverage.map(s => ({ renderer: s.renderer, lit1: 1000, lit2: 1000, inter: 200, uni: 1800, iou: 200 / 1800 })),
    })
    assert.deepEqual(renderProblems(fixture.cases, orthoRect, fixture.check), [])
    const orthoSquare = new Map(passing)
    orthoSquare.set(orthoId, {
        ...structuredClone(passing.get(orthoId)),
        'webgl2:1024x1024': orthoPoints.coverage.map(s => ({ renderer: s.renderer, lit1: 1000, lit2: 1000, inter: 200, uni: 1800, iou: 200 / 1800 })),
    })
    assert.ok(renderProblems(fixture.cases, orthoSquare, fixture.check).some(p => p.includes(orthoId) && p.includes('webgl2:1024x1024')))

    // Missing and stray case results fail bijection.
    const missing = new Map(passing); missing.delete(landscapeId)
    assert.ok(renderProblems(fixture.cases, missing, fixture.check).includes(`${landscapeId} has no rendered result`))
    const stray = new Map(passing); stray.set('definition/not-a-case', passing.get(landscapeId))
    assert.ok(renderProblems(fixture.cases, stray, fixture.check).includes('definition/not-a-case has a rendered result but is not a listed case'))
})

test('a renderer call is an identifier token followed by a parenthesis, not a name in prose or a diagram', () => {
    assert.deepEqual(renderersOf('search synth, points, render\nnoise().pointsEmit().pointsRender().write(o0)\nrender(o0)\n'), ['pointsRender'])
    assert.deepEqual(renderersOf('// pointsRender(viewMode: ortho) in a comment\nnoise().write(o0)\n'), [])
    assert.deepEqual(renderersOf('│ pointsRender (render) │'), [])
})

const LIFECYCLE_PROBE_DSL = 'search synth\nframingLifecycleProbe().write(o0)\nrender(o0)'
const lifecycleProbeDef = {
    name: 'Framing Lifecycle Probe',
    namespace: 'synth',
    func: 'framingLifecycleProbe',
    description: 'Minimal effect used by framing corpus lifecycle CPU tests',
    tags: ['util'],
    globals: {},
    shaders: {
        probe: {
            fragment: '#version 300 es\nprecision highp float;\nout vec4 fragColor;\nvoid main() { fragColor = vec4(1.0); }',
            wgsl: '@fragment\nfn main() -> @location(0) vec4<f32> { return vec4f(1.0); }',
            fragmentEntryPoint: 'main',
        },
    },
    passes: [{ name: 'probePass', program: 'probe', inputs: {}, outputs: { color: 'o0' } }],
}
const lifecycleProbeEffect = new Effect(lifecycleProbeDef)
lifecycleProbeEffect.shaders = lifecycleProbeDef.shaders
registerEffect(lifecycleProbeDef.func, lifecycleProbeEffect)
registerEffect(`synth.${lifecycleProbeDef.func}`, lifecycleProbeEffect)
registerOp(`synth.${lifecycleProbeDef.func}`, { name: lifecycleProbeDef.func, args: [] })
registerStarterOps([`synth.${lifecycleProbeDef.func}`])

class FakeHTMLCanvasElement {
    constructor(width = 64, height = 64, removed = null) {
        this._w = width
        this._h = height
        this._removed = removed
    }
    get width() { return this._w }
    set width(v) { this._w = v }
    get height() { return this._h }
    set height(v) { this._h = v }
    addEventListener() {}
    removeEventListener() {}
    remove() { this._removed?.push(this) }
    cloneNode() { return new FakeHTMLCanvasElement(this._w, this._h, this._removed) }
}

async function withFakeCanvasGlobal(fn) {
    const prevCanvas = globalThis.HTMLCanvasElement
    globalThis.HTMLCanvasElement = FakeHTMLCanvasElement
    try {
        return await fn()
    } finally {
        if (prevCanvas === undefined) delete globalThis.HTMLCanvasElement
        else globalThis.HTMLCanvasElement = prevCanvas
    }
}

test('runIsolatedCase establishes frame zero across sequential cases (standard and simulation) and rejects reused pipelines', async () => {
    await withFakeCanvasGlobal(async () => {
        for (const hasSimulation of [false, true]) {
            const removed = []
            const seenPipelines = new Set()
            const observedBegin = []
            const observedPass = []

            const createRenderer = () => {
                const canvas = new FakeHTMLCanvasElement(64, 64, removed)
                const renderer = new CanvasRenderer({ canvas, width: 64, height: 64 })
                renderer._createRuntime = async () => {
                    const graph = {
                        passes: hasSimulation
                            ? [{ id: 'step', program: 'p', inputs: { prev: 'global_state' }, outputs: { color: 'global_state' } },
                                { id: 'draw', program: 'p', inputs: { state: 'global_state' }, outputs: { color: 'o0' } }]
                            : [{ id: 'draw', program: 'p', inputs: {}, outputs: { color: 'o0' } }],
                        textures: hasSimulation ? new Map([['global_state', { width: 64, height: 64, format: 'rgba16f' }]]) : new Map(),
                        programs: new Map([['p', { type: 'render', source: '#version 300 es\nvoid main() {}' }]]),
                    }
                    const backend = {
                        textures: new Map(),
                        programs: new Map(),
                        async init() {},
                        createTexture(id, spec) { const t = { id, ...spec }; this.textures.set(id, t); return t },
                        destroyTexture(id) { this.textures.delete(id) },
                        async compileProgram(id, spec) { return { handle: id, type: spec.type } },
                        beginFrame(state) { observedBegin.push(state.globalUniforms.frame) },
                        executePass() { observedPass.push(pipeline.globalUniforms.frame) },
                        endFrame() {},
                        destroy() {},
                    }
                    const pipeline = new Pipeline(graph, backend)
                    await pipeline.init(64, 64)
                    assert.equal(pipeline.hasSimulation, hasSimulation)
                    seenPipelines.add(pipeline)
                    return pipeline
                }
                return renderer
            }

            for (let index = 0; index < 3; index++) {
                const trace = await runIsolatedCase(createRenderer, {
                    dsl: LIFECYCLE_PROBE_DSL,
                    backend: 'webgl2',
                    renderTime: 0,
                    expectedFrame: 0,
                })
                assert.equal(trace.frameIndexBefore, 0)
                assert.equal(trace.frameIndexAfter, 1)
                assert.deepEqual(trace.beginFrames, [0])
                assert.ok(trace.passFrames.length > 0 && trace.passFrames.every(f => f === 0))
            }

            assert.equal(seenPipelines.size, 3, 'every case must run on its own fresh Pipeline')
            assert.equal(removed.length, 3, 'every case canvas must be removed on teardown')
            assert.deepEqual(observedBegin, [0, 0, 0], `sequential beginFrame frames must be [0,0,0] (hasSimulation=${hasSimulation})`)
            assert.ok(observedPass.length >= 3 && observedPass.every(f => f === 0), `every pass must observe frame 0 (hasSimulation=${hasSimulation})`)
        }
    })

    // Fail-closed regression: reusing a Pipeline with the old no-op reset leaves
    // frameIndex at 1, and renderCaseAtFrame must refuse it immediately.
    const backend = { textures: new Map(), beginFrame() {}, executePass() {}, endFrame() {}, destroy() {} }
    const reused = new Pipeline({ passes: [{ id: 'draw', program: 'p', inputs: {}, outputs: {} }] }, backend)
    reused.width = 64
    reused.height = 64
    const fakeRenderer = { pipeline: reused, async render(t) { reused.render(t) } }
    await renderCaseAtFrame(fakeRenderer, 0, 0)
    // Simulate the old broken reset block (no-op reset + unused fields).
    reused.reset?.()
    reused.frameCount = 0
    reused.globalFrameCount = 0
    await assert.rejects(
        () => renderCaseAtFrame(fakeRenderer, 0, 0),
        /Expected pipeline\.frameIndex === 0 before render, got 1/
    )

    // Multi-frame render rejection: advancing more than one frame, observing a
    // different time, or running > 1 simulation step fails closed.
    const multiBackend = { textures: new Map(), beginFrame() {}, executePass() {}, endFrame() {}, destroy() {} }
    const multi = new Pipeline({ passes: [{ id: 'draw', program: 'p', inputs: {}, outputs: {} }] }, multiBackend)
    multi.width = 64
    multi.height = 64
    const multiRenderer = { pipeline: multi, async render(t) { multi.render(t); multi.render(t) } }
    await assert.rejects(
        () => renderCaseAtFrame(multiRenderer, 0, 0),
        /Expected beginFrame globalUniforms\.frame === 0/
    )

    const driftedTime = new Pipeline({ passes: [{ id: 'draw', program: 'p', inputs: {}, outputs: {} }] }, multiBackend)
    driftedTime.width = 64
    driftedTime.height = 64
    const driftedRenderer = { pipeline: driftedTime, async render() { driftedTime.render(0.25) } }
    await assert.rejects(
        () => renderCaseAtFrame(driftedRenderer, 0, 0),
        /Expected beginFrame globalUniforms\.time === 0/
    )
})

test('runIsolatedCase releases every compiled WebGL2 program handle, loses GL context, and destroys WebGPU devices per case', async () => {
    await withFakeCanvasGlobal(async () => {
        let serial = 0
        const livePrograms = new Set()
        const deletedPrograms = []
        let loseContextCalls = 0
        const removed = []

        const makeGl = () => ({
            VERTEX_SHADER: 1,
            FRAGMENT_SHADER: 2,
            LINK_STATUS: 3,
            createProgram() { const handle = ++serial; livePrograms.add(handle); return handle },
            attachShader() {},
            bindAttribLocation() {},
            linkProgram() {},
            getProgramParameter() { return true },
            deleteShader() {},
            getAttribLocation() { return 0 },
            deleteProgram(handle) { deletedPrograms.push(handle); livePrograms.delete(handle) },
            deleteTexture() {},
            deleteFramebuffer() {},
            deleteVertexArray() {},
            deleteRenderbuffer() {},
            deleteBuffer() {},
            getExtension(name) {
                return name === 'WEBGL_lose_context' ? { loseContext() { loseContextCalls++ } } : null
            },
        })

        const createWebGLRenderer = () => {
            const canvas = new FakeHTMLCanvasElement(64, 64, removed)
            const renderer = new CanvasRenderer({ canvas, width: 64, height: 64 })
            renderer._createRuntime = async () => {
                const gl = makeGl()
                const backend = Object.create(WebGL2Backend.prototype)
                Object.assign(backend, {
                    gl,
                    programs: new Map(),
                    _programCache: new Map(),
                    textures: new Map(),
                    fbos: new Map(),
                    depthBuffers: new Map(),
                    compileShader: () => ({}),
                    extractUniforms: () => new Map(),
                    extractUniformBlocks: () => new Map(),
                    beginFrame() {},
                    executePass() {},
                    endFrame() {},
                })
                const graph = {
                    passes: [{ id: 'draw', program: 'same', inputs: {}, outputs: {} }],
                    programs: new Map([['same', { source: '#version 300 es\nvoid main() {}' }]]),
                }
                const pipeline = new Pipeline(graph, backend)
                pipeline.width = 64
                pipeline.height = 64
                await pipeline.compilePrograms(graph)
                return pipeline
            }
            return renderer
        }

        for (let index = 0; index < 3; index++) {
            await runIsolatedCase(createWebGLRenderer, {
                dsl: LIFECYCLE_PROBE_DSL,
                backend: 'webgl2',
                renderTime: 0,
                expectedFrame: 0,
            })
            assert.deepEqual([...livePrograms], [], `case ${index}: no GL program handle may survive teardown`)
        }
        assert.deepEqual(deletedPrograms, [1, 2, 3], 'every compiled GL program handle must be explicitly deleted')
        assert.equal(loseContextCalls, 3, 'every WebGL2 case teardown must lose its context')
        assert.equal(removed.length, 3, 'every case canvas must be detached')

        // WebGPU path: verify device.destroy() and context.unconfigure() run per case.
        let deviceDestroyCalls = 0
        let unconfigureCalls = 0
        const removedGpu = []
        const createWebGPURenderer = () => {
            const canvas = new FakeHTMLCanvasElement(64, 64, removedGpu)
            const renderer = new CanvasRenderer({ canvas, width: 64, height: 64, preferWebGPU: true })
            renderer._createRuntime = async () => {
                const device = { destroy() { deviceDestroyCalls++ } }
                const backend = {
                    device,
                    context: { unconfigure() { unconfigureCalls++ } },
                    textures: new Map(),
                    programs: new Map(),
                    beginFrame() {},
                    executePass() {},
                    endFrame() {},
                    destroy() { this.context.unconfigure() },
                }
                const pipeline = new Pipeline({ passes: [{ id: 'draw', program: 'p', inputs: {}, outputs: {} }] }, backend)
                pipeline.width = 64
                pipeline.height = 64
                return pipeline
            }
            return renderer
        }

        for (let index = 0; index < 3; index++) {
            await runIsolatedCase(createWebGPURenderer, {
                dsl: LIFECYCLE_PROBE_DSL,
                backend: 'webgpu',
                renderTime: 0,
                expectedFrame: 0,
            })
        }
        assert.equal(deviceDestroyCalls, 3, 'every WebGPU case teardown must destroy its GPUDevice')
        assert.equal(unconfigureCalls, 3, 'every WebGPU case teardown must unconfigure its canvas context')
        assert.equal(removedGpu.length, 3)
    })

    // disposeCaseRenderer fails closed if a broken dispose leaves pipeline attached.
    await assert.rejects(
        () => disposeCaseRenderer({ pipeline: {}, async dispose() {} }, 'webgl2'),
        /remained attached/
    )
})

test('referenceInputs recomputes every declared 1.x rounding from entry.file and rejects wrong values, non-discrete params, and camera params', () => {
    assert.deepEqual(referenceInputProblems(fixture.cases, readCase, fixture.check), [])

    const expectedCases = [
        'noisedeck/curated/blaster:--PYCg',
        'noisedeck/curated/blaster:1D6LHg',
        'noisedeck/curated/blaster:HrVWKw',
        'noisedeck/curated/blaster:LLtbBg',
        'noisedeck/curated/blaster:e0ukeQ',
        'noisedeck/curated/blaster:ifEfxg',
        'noisedeck/curated/blaster:qOZV9Q',
        'noisedeck/curated/blaster:rwN-MQ',
        'noisedeck/curated/blaster:tLMC4w',
        'port/noisemaker-for-threejs/parity/corpus/t-AMiQ.dsl',
    ]
    const actualCases = fixture.cases
        .filter(entry => entry.referenceInputs !== undefined)
        .map(entry => entry.ids[0].id)
        .sort()
    assert.deepEqual(actualCases, expectedCases)

    // verifySources strips referenceInputs alongside exempt, proof, and coverage.
    for (const entry of fixture.cases) {
        const stripped = stripDerivedCaseFields(entry)
        assert.deepEqual(Object.keys(stripped).sort(), ['file', 'ids', 'renderers', 'sha256'], entry.ids[0].id)
    }

    // Substitution touches only the 1.x reference side; untouched cases stay byte-identical.
    const untouched = fixture.cases.find(entry => entry.referenceInputs === undefined)
    const untouchedRaw = readCase(untouched.file)
    assert.equal(applyReferenceInputs(untouchedRaw, untouched.referenceInputs, fixture.check), untouchedRaw)

    // Direct span/token diff across all 10 declared cases: applyReferenceInputs
    // changes ONLY the declared argument value tokens on the 1.x side, leaving
    // every other token, let binding, camera parameter, and migrated 2.x source
    // untouched.
    for (const entry of fixture.cases) {
        if (!entry.referenceInputs) continue
        const id = entry.ids[0].id
        const raw = readCase(entry.file)
        const aligned = applyReferenceInputs(raw, entry.referenceInputs, fixture.check)
        assert.notEqual(aligned, raw, `${id}: aligned 1.x must differ from raw`)

        // Compare non-whitespace lexed tokens: every declared literal/osc arg
        // maps to either 1 token (number/ident) or 2 tokens ('-' + number).
        // Group consecutive differing regions by synchronizing on matching tokens.
        const rawToks = lex(raw).filter(t => t.type !== 'EOF')
        const alignedToks = lex(aligned).filter(t => t.type !== 'EOF')
        let ri = 0
        let ai = 0
        const changedRegions = []
        while (ri < rawToks.length || ai < alignedToks.length) {
            const rt = rawToks[ri]
            const at = alignedToks[ai]
            if (rt && at && rt.type === at.type && rt.lexeme === at.lexeme) {
                ri++
                ai++
                continue
            }
            const rStart = ri
            const aStart = ai
            const includeSign = rStart > 0 && aStart > 0 &&
                rawToks[rStart - 1].type === 'MINUS' && alignedToks[aStart - 1].type === 'MINUS'
            const rBeg = includeSign ? rStart - 1 : rStart
            const aBeg = includeSign ? aStart - 1 : aStart
            // Advance until both streams resync on the next shared delimiter/token.
            let synced = false
            for (let dr = 1; dr <= 3 && !synced; dr++) {
                for (let da = 1; da <= 3 && !synced; da++) {
                    const rNext = rawToks[rStart + dr]
                    const aNext = alignedToks[aStart + da]
                    if (rNext && aNext && rNext.type === aNext.type && rNext.lexeme === aNext.lexeme) {
                        changedRegions.push({
                            prevKey: rawToks[rBeg - 2]?.lexeme,
                            prevColon: rawToks[rBeg - 1]?.type,
                            rawText: rawToks.slice(rBeg, rStart + dr).map(t => t.lexeme).join(''),
                            alignedText: alignedToks.slice(aBeg, aStart + da).map(t => t.lexeme).join(''),
                        })
                        ri = rStart + dr
                        ai = aStart + da
                        synced = true
                    }
                }
            }
            assert.ok(synced, `${id}: unexpected structural divergence between raw and aligned 1.x`)
        }
        assert.equal(changedRegions.length, entry.referenceInputs.length, `${id}: exact changed region count`)
        for (let i = 0; i < changedRegions.length; i++) {
            const reg = changedRegions[i]
            const declared = entry.referenceInputs[i]
            assert.equal(reg.prevColon, 'COLON', `${id}: region ${i} must sit at a keyword argument value`)
            assert.equal(reg.prevKey, declared.param, `${id}: region ${i} param must match ${declared.param}`)
            assert.equal(reg.alignedText, String(declared.value), `${id}: region ${i} value must match ${declared.value}`)
            assert.ok(!CAMERA_PARAMETERS.has(reg.prevKey), `${id}: changed param ${reg.prevKey} must not be a camera param`)
        }

        // The 2.x side migrates unmodified raw source and never receives 1.x
        // oscillator-to-literal substitutions.
        const dsl2x = migrate(raw).source
        for (const item of entry.referenceInputs) {
            if (item.source.startsWith('osc(')) {
                assert.doesNotMatch(
                    dsl2x,
                    new RegExp(`\\b${item.param}:\\s*${item.value}\\b`),
                    `${id}: dsl2x must keep oscillator binding on ${item.param}`,
                )
            }
        }
    }

    // Negative check 1: wrong substituted value (literal and oscillator) fails.
    const wrongLit = structuredClone(fixture.cases)
    wrongLit.find(e => e.ids[0].id === 'noisedeck/curated/blaster:--PYCg').referenceInputs[0].value = 79
    assert.ok(referenceInputProblems(wrongLit, readCase, fixture.check).some(p => p.includes('does not match recomputed 78')))

    const wrongOsc = structuredClone(fixture.cases)
    wrongOsc.find(e => e.ids[0].id === 'noisedeck/curated/blaster:e0ukeQ').referenceInputs[0].value = 10
    assert.ok(referenceInputProblems(wrongOsc, readCase, fixture.check).some(p => p.includes('does not match recomputed 9')))

    // Negative check 2: wrong source text fails.
    const wrongSrc = structuredClone(fixture.cases)
    wrongSrc.find(e => e.ids[0].id === 'noisedeck/curated/blaster:--PYCg').referenceInputs[0].source = '78.4'
    assert.ok(referenceInputProblems(wrongSrc, readCase, fixture.check).some(p => p.includes('does not match program')))

    // Negative check 3: non-discrete-int parameter fails.
    const nonDiscrete = structuredClone(fixture.cases)
    nonDiscrete.find(e => e.ids[0].id === 'noisedeck/curated/blaster:e0ukeQ').referenceInputs.push({
        effect: 'filter/tile',
        param: 'scale',
        line: 18,
        source: '0.4',
        value: 0,
        reason: 'non-discrete float parameter must be rejected',
    })
    assert.ok(referenceInputProblems(nonDiscrete, readCase, fixture.check).some(p => p.includes('not a revision-3 discrete integer parameter')))

    // Negative check 4: camera parameter fails.
    for (const bad of [
        { effect: 'render/pointsRender', param: 'rotateX', line: 27, source: '4.221', value: 4, reason: 'camera param must fail' },
        { effect: 'render/renderLandscape3d', param: 'zoom', line: 58, source: '0.95', value: 1, reason: 'camera zoom must fail' },
        { effect: 'render/pointsBillboardRender', param: 'fieldOfView', line: 29, source: '73', value: 73, reason: 'camera fov must fail' },
    ]) {
        assert.ok(CAMERA_PARAMETERS.has(bad.param))
        const withCam = structuredClone(fixture.cases)
        withCam.find(e => e.ids[0].id === 'noisedeck/curated/blaster:--PYCg').referenceInputs.push(bad)
        assert.ok(
            referenceInputProblems(withCam, readCase, fixture.check).some(p => p.includes('camera or renderer-framing parameter')),
            `expected camera rejection for ${bad.effect}.${bad.param}`,
        )
    }

    // Negative check 5: empty reason, duplicate target, and non-zero frame each fail.
    const emptyReason = structuredClone(fixture.cases)
    emptyReason.find(e => e.ids[0].id === 'noisedeck/curated/blaster:--PYCg').referenceInputs[0].reason = ''
    assert.ok(referenceInputProblems(emptyReason, readCase, fixture.check).some(p => p.includes('reason must be a non-empty string')))

    const dupEntry = structuredClone(fixture.cases)
    const dupTarget = dupEntry.find(e => e.ids[0].id === 'noisedeck/curated/blaster:--PYCg').referenceInputs
    dupTarget.push(structuredClone(dupTarget[0]))
    assert.ok(referenceInputProblems(dupEntry, readCase, fixture.check).some(p => p.includes('duplicate referenceInputs target')))

    assert.ok(
        referenceInputProblems(fixture.cases, readCase, { ...fixture.check, frame: 1 }).some(p => p.includes('single-frame frame 0 at time 0')),
    )
    assert.ok(
        referenceInputProblems(fixture.cases, readCase, { ...fixture.check, time: 0.5 }).some(p => p.includes('single-frame frame 0 at time 0')),
    )
})

test('stateSizeInputs aligns only 1.5.0-split-brain pointsEmit stateSize to x256 on both 1.x and 2.x and rejects non-overwritten, wrong, or camera targets', () => {
    assert.deepEqual(stateSizeInputProblems(fixture.cases, readCase), [])

    const expectedCases = [
        'noisedeck/curated/blaster:--PYCg',
        'noisedeck/curated/blaster:0BgVzw',
        'noisedeck/curated/blaster:1D6LHg',
        'noisedeck/curated/blaster:2ifcpA',
        'noisedeck/curated/blaster:4mEx7g',
        'noisedeck/curated/blaster:9ClItw',
        'noisedeck/curated/blaster:9jJ7pA',
        'noisedeck/curated/blaster:GyzQxg',
        'noisedeck/curated/blaster:JSBacg',
        'noisedeck/curated/blaster:bcmaJw',
        'noisedeck/curated/blaster:o-eW7Q',
        'noisedeck/curated/blaster:rQL4dQ',
        'noisedeck/curated/blaster:uKIV-w',
        'noisedeck/curated/blaster:u_8aBg',
        'noisedeck/curated/blaster:v8D3lQ',
        'noisedeck/curated/visualize:4mbX9w',
        'noisedeck/curated/visualize:p_ULPA',
        'port/noisemaker-for-blender/parity/programs/bb_only.dsl',
        'port/noisemaker-for-blender/parity/programs/int_nobl.dsl',
        'port/noisemaker-for-blender/parity/programs/int_ns.dsl',
        'port/noisemaker-for-blender/parity/programs/int_o0.dsl',
        'port/noisemaker-for-godot/parity/programs/life.dsl',
        'port/noisemaker-for-threejs/parity/corpus/4mbX9w.dsl',
        'port/noisemaker-for-threejs/parity/corpus/p_ULPA.dsl',
        'port/noisemaker-for-threejs/parity/programs/agent_base_color.dsl',
    ].sort()
    const actualCases = fixture.cases
        .filter(entry => entry.stateSizeInputs !== undefined)
        .map(entry => entry.ids[0].id)
        .sort()
    assert.deepEqual(actualCases, expectedCases)

    // Untouched cases stay byte-identical on both 1.x and 2.x.
    const untouched = fixture.cases.find(entry => entry.stateSizeInputs === undefined)
    const untouchedRaw = readCase(untouched.file)
    const untouched2x = migrate(untouchedRaw).source
    assert.equal(applyStateSizeInputs(untouchedRaw, untouched.stateSizeInputs), untouchedRaw)
    assert.equal(applyStateSizeInputs(untouched2x, untouched.stateSizeInputs, { lineOffset: migratedLineOffset(untouchedRaw, untouched2x) }), untouched2x)

    // Token-level diff across every declared case on BOTH 1.x and 2.x: only the
    // declared pointsEmit stateSize argument changes (to x256), leaving all
    // camera and other tokens intact, while addShaders1Pragma keeps the written
    // stateSize untouched for check (c).
    for (const entry of fixture.cases) {
        if (!entry.stateSizeInputs) continue
        const id = entry.ids[0].id
        const raw = readCase(entry.file)
        const dsl2x = migrate(raw).source
        const offset = migratedLineOffset(raw, dsl2x)
        const aligned1x = applyStateSizeInputs(raw, entry.stateSizeInputs)
        const aligned2x = applyStateSizeInputs(dsl2x, entry.stateSizeInputs, { lineOffset: offset })
        assert.notEqual(aligned1x, raw, `${id}: aligned 1.x must differ from raw`)
        assert.notEqual(aligned2x, dsl2x, `${id}: aligned 2.x must differ from migrated 2.x`)

        for (const [label, before, after] of [['1.x', raw, aligned1x], ['2.x', dsl2x, aligned2x]]) {
            const rawToks = lex(before).filter(t => t.type !== 'EOF')
            const alignedToks = lex(after).filter(t => t.type !== 'EOF')
            assert.equal(rawToks.length, alignedToks.length, `${id} (${label}): stateSize alignment must preserve token count`)
            const diffs = []
            for (let i = 0; i < rawToks.length; i++) {
                if (rawToks[i].type !== alignedToks[i].type || rawToks[i].lexeme !== alignedToks[i].lexeme) {
                    diffs.push({
                        prevKey: rawToks[i - 2]?.lexeme,
                        prevColon: rawToks[i - 1]?.type,
                        from: before.slice(rawToks[i].position.start, rawToks[i].position.end),
                        to: alignedToks[i].lexeme,
                    })
                }
            }
            assert.equal(diffs.length, entry.stateSizeInputs.length, `${id} (${label}): exact changed token count`)
            for (let i = 0; i < diffs.length; i++) {
                assert.equal(diffs[i].prevColon, 'COLON', `${id} (${label}): diff ${i} must sit at keyword arg value`)
                assert.equal(diffs[i].prevKey, 'stateSize', `${id} (${label}): diff ${i} must target stateSize`)
                assert.equal(diffs[i].from, entry.stateSizeInputs[i].source, `${id} (${label}): diff ${i} source`)
                assert.equal(diffs[i].to, entry.stateSizeInputs[i].value, `${id} (${label}): diff ${i} value`)
                assert.equal(diffs[i].to, 'x256', `${id} (${label}): diff ${i} aligns to x256`)
            }
        }

        const legacyDsl = addShaders1Pragma(raw)
        assert.match(legacyDsl, /^search [^\n]*\nshaders 1\n/, `${id}: shaders 1 pragma inserted after search`)
        assert.ok(legacyDsl.includes(`stateSize: ${entry.stateSizeInputs[0].source}`), `${id}: shaders 1 keeps written stateSize`)

        // Check (c) isolated 1.5.0 reference rewrite matches authored emitter stateSize on downstream behaviors
        // while keeping pointsEmit untouched at its original written size.
        const legacyRef = applyLegacy1xReferenceStateSize(raw, {
            emitterLines: entry.stateSizeInputs.map(item => item.line),
        })
        const hasFunctionEmitter = legacyRef.emitters.some(item => item.isFunctionSource)
        if (hasFunctionEmitter) {
            assert.equal(legacyRef.edits.length, 0, `${id}: function-valued stateSize with non-clobbering downstream needs no 1.5.0 edit`)
            assert.deepEqual(validateLegacy1xReferenceStateSize(raw, legacyRef.dsl, { requireChange: false }), [], `${id}: unmodified 1.5.0 reference validates`)
        } else {
            assert.ok(legacyRef.edits.length > 0, `${id}: expected isolated 1.5.0 reference downstream stateSize edit(s)`)
            assert.deepEqual(validateLegacy1xReferenceStateSize(raw, legacyRef.dsl), [], `${id}: isolated 1.5.0 reference rewrite validates`)
        }
        assert.ok(legacyRef.dsl.includes(`stateSize: ${entry.stateSizeInputs[0].source}`), `${id}: 1.5.0 reference keeps written emitter stateSize`)
    }

    // Negative check 1: omitting a 1.5.0-overwritten case (literal or function-valued) fails.
    const omitted = structuredClone(fixture.cases)
    delete omitted.find(e => e.ids[0].id === 'noisedeck/curated/blaster:--PYCg').stateSizeInputs
    assert.ok(stateSizeInputProblems(omitted, readCase).some(p => p.includes('missing stateSizeInputs')))

    const omittedFunc = structuredClone(fixture.cases)
    delete omittedFunc.find(e => e.ids[0].id === 'port/noisemaker-for-threejs/parity/programs/agent_base_color.dsl').stateSizeInputs
    assert.ok(stateSizeInputProblems(omittedFunc, readCase).some(p => p.includes('agent_base_color.dsl: missing stateSizeInputs')))

    // Negative check 2: wrong value or wrong source (literal or function-valued) fails.
    const wrongVal = structuredClone(fixture.cases)
    wrongVal.find(e => e.ids[0].id === 'noisedeck/curated/blaster:--PYCg').stateSizeInputs[0].value = 'x512'
    assert.ok(stateSizeInputProblems(wrongVal, readCase).some(p => p.includes('does not match 1.5.0 overwritten value "x256"')))

    const wrongSrc = structuredClone(fixture.cases)
    wrongSrc.find(e => e.ids[0].id === 'noisedeck/curated/blaster:--PYCg').stateSizeInputs[0].source = 'x128'
    assert.ok(stateSizeInputProblems(wrongSrc, readCase).some(p => p.includes('does not match program "x64"')))

    const wrongFuncSrc = structuredClone(fixture.cases)
    const wrongFuncCase = wrongFuncSrc.find(e => e.ids[0].id === 'port/noisemaker-for-threejs/parity/programs/agent_base_color.dsl')
    wrongFuncCase.stateSizeInputs[0].source = '() => 64'
    assert.ok(stateSizeInputProblems(wrongFuncSrc, readCase).some(p => p.includes('does not match program "() => 128"')))
    assert.throws(() => applyStateSizeInputs(readCase(wrongFuncCase.file), wrongFuncCase.stateSizeInputs), /does not match program "\(\) => 128"/)

    const wrongFuncVal = structuredClone(fixture.cases)
    wrongFuncVal.find(e => e.ids[0].id === 'port/noisemaker-for-threejs/parity/programs/agent_base_color.dsl').stateSizeInputs[0].value = 'x128'
    assert.ok(stateSizeInputProblems(wrongFuncVal, readCase).some(p => p.includes('does not match 1.5.0 overwritten value "x256"')))

    // Negative check 3: non-overwritten emitter (7zjzXA has flow -> pointsRender without pointsBillboardRender,
    // and rQL4dQ's second emitter feeds heightGrid -> pointsBillboardRender) fails.
    const notOverwritten = structuredClone(fixture.cases)
    notOverwritten.find(e => e.ids[0].id === 'port/noisemaker-for-threejs/parity/corpus/7zjzXA.dsl').stateSizeInputs = [{
        effect: 'render/pointsEmit',
        param: 'stateSize',
        line: 14,
        source: 'x512',
        value: 'x256',
        reason: '1.5.0 split-brain test on non-overwritten flow->pointsRender chain',
    }]
    assert.ok(stateSizeInputProblems(notOverwritten, readCase).some(p => p.includes('is not overwritten by 1.5.0')))

    const secondEmitter = structuredClone(fixture.cases)
    secondEmitter.find(e => e.ids[0].id === 'noisedeck/curated/blaster:rQL4dQ').stateSizeInputs.push({
        effect: 'render/pointsEmit',
        param: 'stateSize',
        line: 45,
        source: 'x512',
        value: 'x256',
        reason: '1.5.0 split-brain test on non-overwritten second emitter',
    })
    assert.ok(stateSizeInputProblems(secondEmitter, readCase).some(p => p.includes('line 45 is not overwritten by 1.5.0')))

    // Negative check 4: camera parameter, missing 1.5.0 overwrite explanation, and duplicate target fail.
    const camParam = structuredClone(fixture.cases)
    camParam.find(e => e.ids[0].id === 'noisedeck/curated/blaster:--PYCg').stateSizeInputs.push({
        effect: 'render/pointsRender',
        param: 'zoom',
        line: 27,
        source: '0.8',
        value: 'x256',
        reason: '1.5.0 split-brain camera test',
    })
    assert.ok(stateSizeInputProblems(camParam, readCase).some(p => p.includes('camera or renderer-framing parameter')))

    const vagueReason = structuredClone(fixture.cases)
    vagueReason.find(e => e.ids[0].id === 'noisedeck/curated/blaster:--PYCg').stateSizeInputs[0].reason = 'align size'
    assert.ok(stateSizeInputProblems(vagueReason, readCase).some(p => p.includes('must explain the 1.5.0 stateSize overwrite')))

    const dupEntry = structuredClone(fixture.cases)
    const dupTarget = dupEntry.find(e => e.ids[0].id === 'noisedeck/curated/blaster:--PYCg').stateSizeInputs
    dupTarget.push(structuredClone(dupTarget[0]))
    assert.ok(stateSizeInputProblems(dupEntry, readCase).some(p => p.includes('duplicate stateSizeInputs target')))

    assert.throws(() => addShaders1Pragma('noise().write(o0)\nrender(o0)\n'), /search directive/)
    assert.throws(() => addShaders1Pragma('search synth\nshaders 1\nnoise().write(o0)\n'), /already declares/)
})

test('framing checks the authored size of constant emitter functions on the native runtime', () => {
    const program = size => `search render\npointsEmit(stateSize: ${size}).pointsRender().write(o0)\nrender(o0)`
    assert.deepEqual(emitterSizes(program('() => 128')), [{ stateSize: 128, isFunctionSource: true }])
    assert.deepEqual(emitterSizes(program('() => 512')), [{ stateSize: 512, isFunctionSource: true }])
    assert.deepEqual(emitterSizes(program('x128')), [{ stateSize: 128, isFunctionSource: false }])
    for (const expression of ['() => 0', '() => 129', '() => 128 + 128', '() => state.time']) {
        assert.throws(() => emitterSizes(program(expression)), /constant stateSize/)
    }
})

test('framing compares the native source and bundle with isolated cases, aligned inputs, written emitter sizes and bounded page recycling', () => {
    const harness = fs.readFileSync(path.join(root, 'shaders/tests/test_framing_corpus.mjs'), 'utf8')
    assert.ok(CASES_PER_PAGE > 0 && CASES_PER_PAGE <= 32, 'bounded page recycling cadence')
    assert.match(harness, /framing-corpus-lifecycle\.mjs/)
    assert.match(harness, /lifecycle\.runIsolatedCase\(/)
    assert.match(harness, /CASES_PER_PAGE/)
    assert.match(harness, /fixture\.check\.frame/)
    assert.match(harness, /fixture\.check\.time/)
    assert.match(harness, /referenceInputProblems\(/)
    assert.match(harness, /matchedCatalogBundles\(root\)/)
    assert.match(harness, /mountCatalogBundles\(page, baseUrl, bundles, bundles\)/)
    assert.match(harness, /openLinePage\('bundle'/)
    assert.match(harness, /openLinePage\('source'/)
    assert.doesNotMatch(harness, /legacyShadersProvider|fetchDeliveryReference|addShaders1Pragma/)
    assert.match(harness, /!extractShadersPragma\(result\.source\)/)
    assert.match(harness, /applyReferenceInputs\(raw,\s*entry\.referenceInputs,\s*fixture\.check\)/)
    assert.match(harness, /applySubstitutedReferenceInputs\(/)
    assert.match(harness, /stateSizeInputProblems\(/)
    assert.match(harness, /nativeProgram\(applyStateSizeInputs\(aligned,\s*entry\.stateSizeInputs\)/)
    assert.match(harness, /applyStateSizeInputs\(migrated,\s*entry\.stateSizeInputs/)
    assert.match(harness, /assert\.equal\(bundleDsl, sourceDsl/)
    assert.match(harness, /emitterSizes\(raw\)/)
    assert.match(harness, /emitterSizes\(authoredDsl\)/)
    assert.match(harness, /runAuthored\(p1\.page\)/)
    assert.match(harness, /runAuthored\(p2\.page\)/)
    assert.equal(harness.match(/auditInheritedParticleStateSize\(/g)?.length, 2)
    assert.equal(harness.match(/requireInheritsFlag: true/g)?.length, 2)
    assert.match(harness, /p1\.verify\(entry\.effects\)/)
    assert.match(harness, /p2\.verify\(entry\.effects\)/)
    assert.match(harness, /readW25Waves\(root\)/)
    assert.doesNotMatch(harness, /pipeline\.reset\?\.\(\)/, 'broken no-op pipeline.reset?.() must be gone')
    assert.doesNotMatch(harness, /globalFrameCount\s*=\s*0/, 'unused globalFrameCount pseudo-reset must be gone')
    assert.doesNotMatch(harness, /pipeline\.frameCount\s*=\s*0/, 'unused pipeline.frameCount pseudo-reset must be gone')
})

test('awaiting and wave upstream substitution never substitutes a renderer or camera and keeps cases with no candidate upstream effect fully live', () => {
    const syntheticWaves = {
        scopeSets: {
            camera: [
                'render/meshRender',
                'render/pointsBillboardRender',
                'render/pointsRender',
                'render/renderLandscape3d',
                'render/renderLit3d',
            ],
        },
        waves: {
            A: ['filter/grade', 'synth/noise'],
            B: ['filter/bloom'],
        },
        awaiting: ['filter/adjust', 'synth/noise'],
    }
    const cameraEffects = new Set(syntheticWaves.scopeSets.camera)
    assert.ok(cameraEffects.has('render/renderLandscape3d'))
    assert.ok(cameraEffects.has('render/pointsRender'))
    assert.ok(cameraEffects.has('render/pointsBillboardRender'))
    assert.deepEqual(
        [...w25SubstitutionCandidates(syntheticWaves)].sort(),
        ['filter/adjust', 'filter/bloom', 'filter/grade', 'synth/noise'],
    )

    // Renderers and camera effects can never be substituted, even if forcefully
    // placed in both `awaiting`/`waves` and `interfacesMatch`.
    const forcedRenderers = [
        ...cameraEffects,
        'render/render3d',
        'render/renderCubemap3d',
        'camera',
        'camera/orbit',
    ]
    const poisonedWaveFile = {
        ...syntheticWaves,
        awaiting: [...syntheticWaves.awaiting, ...forcedRenderers],
        waves: { ...syntheticWaves.waves, X: [...forcedRenderers] },
    }
    const allMatch = () => true
    for (const id of forcedRenderers) {
        assert.equal(isCameraOrRendererEffect(id, cameraEffects), true, `${id} must be protected`)
    }
    assert.deepEqual(
        resolveAwaitingSubstitutions({
            caseEffects: [...forcedRenderers, 'synth/noise'],
            waveFile: poisonedWaveFile,
            cameraEffects,
            interfacesMatch: allMatch,
        }),
        ['synth/noise'],
        'renderers and camera effects must stay live even when present in awaiting or waves',
    )

    // Post-boundary case: awaiting is empty, while waves.A still lists synth/noise.
    const postBoundaryWaveFile = {
        scopeSets: syntheticWaves.scopeSets,
        waves: { A: ['synth/noise'], B: ['filter/bloom'] },
        awaiting: [],
    }
    assert.deepEqual(
        resolveAwaitingSubstitutions({
            caseEffects: ['synth/noise', 'synth/gradient', 'render/renderLandscape3d'],
            waveFile: postBoundaryWaveFile,
            cameraEffects,
            interfacesMatch: allMatch,
        }),
        ['synth/noise'],
        'wave-listed upstream effects must continue to substitute after a boundary empties awaiting',
    )

    // A case with no awaiting or wave-listed upstream effects runs fully live (zero substitutions).
    assert.deepEqual(
        resolveAwaitingSubstitutions({
            caseEffects: ['synth/gradient', 'filter/clouds', 'render/renderLandscape3d'],
            waveFile: syntheticWaves,
            cameraEffects,
            interfacesMatch: allMatch,
        }),
        [],
        'a case with no awaiting or wave upstream effects must run fully live',
    )

    // An upstream effect whose interface changed from 1.5.0 is not substituted.
    const matchingOnlyNoise = new Set(['synth/noise'])
    assert.deepEqual(
        resolveAwaitingSubstitutions({
            caseEffects: ['synth/noise', 'filter/bloom', 'render/pointsEmit', 'render/pointsRender'],
            waveFile: postBoundaryWaveFile,
            cameraEffects,
            interfacesMatch: matchingOnlyNoise,
        }),
        ['synth/noise'],
    )
    assert.deepEqual(
        resolveAwaitingSubstitutions({
            caseEffects: ['filter/bloom', 'render/pointsEmit', 'render/pointsRender'],
            waveFile: postBoundaryWaveFile,
            cameraEffects,
            interfacesMatch: matchingOnlyNoise,
        }),
        [],
    )

    // Interface comparison accepts identical callable/pipeline contracts (ignoring
    // shader bodies and UI metadata) and rejects global type, surface name,
    // texture, or pass I/O changes.
    const baseDef = {
        func: 'noise',
        description: '1.5.0',
        globals: {
            octaves: { type: 'int', default: 2, min: 1, max: 8, ui: { label: 'Octaves' } },
            type: { type: 'int', default: 10, choices: { linear: 1, simplex: 10 } },
        },
        passes: [{ name: 'render', inputs: {}, outputs: { fragColor: 'outputTex' } }],
    }
    assert.equal(
        effectInterfacesMatch(
            baseDef,
            { ...structuredClone(baseDef), description: '2.x', globals: { ...structuredClone(baseDef.globals), octaves: { ...baseDef.globals.octaves, ui: { label: 'Octaves (2.x)' } } } },
            'noise',
        ),
        true,
    )
    const intChange = structuredClone(baseDef)
    intChange.globals.octaves.type = 'float'
    assert.equal(effectInterfacesMatch(baseDef, intChange, 'noise'), false)
    const renamedParam = structuredClone(baseDef)
    delete renamedParam.globals.octaves
    renamedParam.globals.depth = { type: 'int', default: 2, min: 1, max: 8 }
    assert.equal(effectInterfacesMatch(baseDef, renamedParam, 'noise'), false)

    // Alias-aware 1.5.0 substitution: a 2.x parameter whose `paramAliases` maps
    // the 1.5.0 name to it counts as the same parameter (including pass inputs),
    // while unaliased renames, type/default changes, collisions, and unrelated
    // pass-input renames still fail.
    const subdivide1x = {
        func: 'subdivide',
        globals: {
            tex: { type: 'surface', default: 'none' },
            fill: { type: 'int', default: 0, choices: { solid: 0, arc: 1 } },
            speed: { type: 'float', default: 10, min: 0, max: 100 },
        },
        passes: [{ name: 'render', inputs: { inputTex: 'tex' }, outputs: { fragColor: 'outputTex' } }],
    }
    const subdivide2x = {
        func: 'subdivide',
        paramAliases: { tex: 'colorTex' },
        globals: {
            colorTex: { type: 'surface', default: 'none' },
            fill: { type: 'int', default: 0, choices: { solid: 0, arc: 1 } },
            speed: { type: 'float', default: 10, min: 0, max: 100 },
        },
        passes: [{ name: 'render', inputs: { inputTex: 'colorTex' }, outputs: { fragColor: 'outputTex' } }],
    }
    assert.equal(effectInterfacesMatch(subdivide1x, subdivide2x, 'subdivide'), true)
    assert.deepEqual(substitutedParamAliases(subdivide1x, subdivide2x, 'subdivide'), { colorTex: 'tex' })

    // Unaliased rename (no paramAliases) still fails, as does a wrong alias.
    const subdivideUnaliased = structuredClone(subdivide2x)
    delete subdivideUnaliased.paramAliases
    assert.equal(effectInterfacesMatch(subdivide1x, subdivideUnaliased, 'subdivide'), false)
    assert.equal(substitutedParamAliases(subdivide1x, subdivideUnaliased, 'subdivide'), null)

    const subdivideWrongAlias = structuredClone(subdivide2x)
    subdivideWrongAlias.paramAliases = { other: 'colorTex' }
    assert.equal(effectInterfacesMatch(subdivide1x, subdivideWrongAlias, 'subdivide'), false)

    // Type/default mismatch under an alias still fails.
    const subdivideChangedDefault = structuredClone(subdivide2x)
    subdivideChangedDefault.globals.colorTex.default = 'o0'
    assert.equal(effectInterfacesMatch(subdivide1x, subdivideChangedDefault, 'subdivide'), false)

    // Pass input pointing to an unrelated global still fails.
    const subdivideWrongPassInput = structuredClone(subdivide2x)
    subdivideWrongPassInput.passes[0].inputs.inputTex = 'otherTex'
    assert.equal(effectInterfacesMatch(subdivide1x, subdivideWrongPassInput, 'subdivide'), false)

    // Alias collapsing a 1.5.0 global onto another existing 1.5.0 global fails.
    const collide1x = {
        func: 'blend',
        globals: {
            tex: { type: 'surface', default: 'none' },
            colorTex: { type: 'surface', default: 'none' },
        },
        passes: [{ name: 'render', inputs: { a: 'tex', b: 'colorTex' }, outputs: { fragColor: 'outputTex' } }],
    }
    const collide2x = {
        func: 'blend',
        paramAliases: { tex: 'colorTex' },
        globals: {
            colorTex: { type: 'surface', default: 'none' },
        },
        passes: [{ name: 'render', inputs: { a: 'colorTex', b: 'colorTex' }, outputs: { fragColor: 'outputTex' } }],
    }
    assert.equal(effectInterfacesMatch(collide1x, collide2x, 'blend'), false)

    // Legacy pre-1.5.0 alias where 1.5.0 already uses the canonical 2.x name
    // (e.g. points/flow `heightTex` with `paramAliases: { fieldTex: 'heightTex' }`)
    // matches directly without remapping `heightTex` back to `fieldTex`.
    const flow1x = {
        func: 'flow',
        globals: { heightTex: { type: 'surface', default: 'none' } },
        passes: [{ name: 'agent', inputs: { heightTex: 'heightTex' }, outputs: { outXYZ: 'global_xyz' } }],
    }
    const flow2x = {
        func: 'flow',
        paramAliases: { fieldTex: 'heightTex' },
        globals: { heightTex: { type: 'surface', default: 'none' } },
        passes: [{ name: 'agent', inputs: { heightTex: 'heightTex' }, outputs: { outXYZ: 'global_xyz' } }],
    }
    assert.equal(effectInterfacesMatch(flow1x, flow2x, 'flow'), true)
    assert.deepEqual(substitutedParamAliases(flow1x, flow2x, 'flow'), {})

    // Alias + narrow superset combined: fails closed without callContext, accepts
    // calls using the aliased 2.x name without the added global, rejects added globals.
    const subdivideSuperset2x = structuredClone(subdivide2x)
    subdivideSuperset2x.globals.wrap = { type: 'boolean', default: true }
    assert.equal(effectInterfacesMatch(subdivide1x, subdivideSuperset2x, 'subdivide'), false)
    assert.equal(
        effectInterfacesMatch(subdivide1x, subdivideSuperset2x, 'subdivide', {
            dsl: 'search synth\nsubdivide(colorTex: read(o2), fill: arc, speed: 19).write(o0)\nrender(o0)',
            effectId: 'synth/subdivide',
        }),
        true,
    )
    assert.equal(
        effectInterfacesMatch(subdivide1x, subdivideSuperset2x, 'subdivide', {
            dsl: 'search synth\nsubdivide(colorTex: read(o2), wrap: false).write(o0)\nrender(o0)',
            effectId: 'synth/subdivide',
        }),
        false,
    )

    // Real synth/subdivide 2.x definition matches its 1.5.0 interface via `tex` -> `colorTex`.
    const { definition: realSubdivide2x, diagnostics: realSubdivideDiag } = readDefinitionJson(
        path.join(root, 'shaders/effects/synth/subdivide'),
        { catalog: true },
    )
    assert.deepEqual(realSubdivideDiag, [])
    const realSubdivide1x = structuredClone(realSubdivide2x)
    delete realSubdivide1x.paramAliases
    delete realSubdivide1x.globals.wrap
    const renamedGlobals = {}
    for (const [k, v] of Object.entries(realSubdivide1x.globals)) {
        renamedGlobals[k === 'colorTex' ? 'tex' : k] = v
    }
    realSubdivide1x.globals = renamedGlobals
    realSubdivide1x.passes = realSubdivide2x.passes.map(pass => ({
        ...pass,
        inputs: { ...pass.inputs, inputTex: 'tex' },
    }))
    assert.equal(
        effectInterfacesMatch(realSubdivide1x, realSubdivide2x, 'subdivide', {
            dsl: 'search synth\nsubdivide(colorTex: read(o2), fill: arc, speed: 19).write(o0)\nrender(o0)',
            effectId: 'synth/subdivide',
        }),
        true,
    )
    assert.deepEqual(substitutedParamAliases(realSubdivide1x, realSubdivide2x, 'subdivide'), { colorTex: 'tex' })

    // Substituted calls bind the program's argument under the 1.5.0 name (both
    // direct calls and `let`-bound aliases), leaving unrelated calls untouched.
    const rewrittenDirect = applySubstitutedParamAliases(
        'search synth, mixer\nsubdivide(\n  colorTex: read(o2),\n  fill: arc,\n  speed: 19\n).split(blendTex: read(o3)).write(o0)\nrender(o0)',
        [
            { effectId: 'synth/subdivide', func: 'subdivide', aliases: { colorTex: 'tex' } },
            { effectId: 'mixer/split', func: 'split', aliases: { blendTex: 'tex' } },
        ],
    )
    assert.equal(
        rewrittenDirect,
        'search synth, mixer\nsubdivide(\n  tex: read(o2),\n  fill: arc,\n  speed: 19\n).split(tex: read(o3)).write(o0)\nrender(o0)',
    )
    const rewrittenLet = applySubstitutedParamAliases(
        'search synth\nlet s = subdivide\ns(colorTex: read(o1)).write(o0)\nnoise(seed: 1).write(o1)\nrender(o0)',
        [{ effectId: 'synth/subdivide', func: 'subdivide', aliases: { colorTex: 'tex' } }],
    )
    assert.equal(
        rewrittenLet,
        'search synth\nlet s = subdivide\ns(tex: read(o1)).write(o0)\nnoise(seed: 1).write(o1)\nrender(o0)',
    )
    assert.throws(
        () => applySubstitutedParamAliases(
            'search synth\nsubdivide(colorTex: read(o2), tex: read(o1)).write(o0)\nrender(o0)',
            [{ effectId: 'synth/subdivide', func: 'subdivide', aliases: { colorTex: 'tex' } }],
        ),
        /passes both 2\.x 'colorTex' and 1\.5\.0 'tex'/,
    )
    const addedTexture = structuredClone(baseDef)
    addedTexture.textures = { global_extra: { format: 'rgba8' } }
    assert.equal(effectInterfacesMatch(baseDef, addedTexture, 'noise'), false)
    const changedPass = structuredClone(baseDef)
    changedPass.passes[0].inputs = { heightTex: 'heightTex' }
    assert.equal(effectInterfacesMatch(baseDef, changedPass, 'noise'), false)
    const addedCooperating = structuredClone(baseDef)
    addedCooperating.cooperatingGroups = [{ group: 'particles', role: 'reader-writer', resources: { global_xyz: 'read-write' } }]
    assert.equal(effectInterfacesMatch(baseDef, addedCooperating, 'noise'), false)
    assert.equal(effectInterfacesMatch(null, baseDef, 'noise'), false)

    // Narrow superset rule: 2.x may add globals and/or new choice values on a
    // 1.5.0 global when all non-global interface fields and all 1.5.0 global
    // specs (type, default, min, max, existing choices) stay identical,
    // and the case's 2.x call uses neither any added global nor any added choice.
    const base1x = {
        func: 'noise',
        globals: {
            octaves: { type: 'int', default: 2, min: 1, max: 8, uniform: 'octaves' },
            colorMode: { type: 'int', default: 1, uniform: 'colorMode', choices: { mono: 0, rgb: 1 } },
        },
        passes: [{ name: 'render', inputs: {}, outputs: { fragColor: 'outputTex' } }],
    }
    const superset2x = structuredClone(base1x)
    superset2x.globals.colorMode.choices.hsv = 4
    superset2x.globals.hueRange = { type: 'float', default: 25, min: 0, max: 100, uniform: 'hueRange' }

    // Fail closed: without callContext, a strict superset is rejected.
    assert.equal(effectInterfacesMatch(base1x, superset2x, 'noise'), false)

    // Accepts a 2.x call that uses only 1.5.0 globals and 1.5.0 choices.
    assert.equal(
        effectInterfacesMatch(base1x, superset2x, 'noise', {
            dsl: 'search synth\nnoise(octaves: 3, colorMode: rgb).write(o0)\nrender(o0)',
            effectId: 'synth/noise',
        }),
        true,
    )
    assert.equal(
        effectInterfacesMatch(base1x, superset2x, 'noise', {
            dsl: 'search synth\nnoise(octaves: 3, colorMode: 0).write(o0)\nrender(o0)',
            effectId: 'synth/noise',
        }),
        true,
    )

    // Accepts uniform-vs-define delivery change (shader-internal binding; 1.5.0
    // substituted bundle uses its own uniform/define mapping) and rejects changed
    // type/default/min/max, removed global, or removed/changed 1.5.0 choice.
    const defineDelivery = structuredClone(superset2x)
    delete defineDelivery.globals.colorMode.uniform
    defineDelivery.globals.colorMode.define = 'COLOR_MODE'
    assert.equal(
        effectInterfacesMatch(base1x, defineDelivery, 'noise', {
            dsl: 'search synth\nnoise(octaves: 3, colorMode: rgb).write(o0)\nrender(o0)',
            effectId: 'synth/noise',
        }),
        true,
    )
    const changedMin = structuredClone(superset2x)
    changedMin.globals.octaves.min = 2
    assert.equal(
        effectInterfacesMatch(base1x, changedMin, 'noise', {
            dsl: 'search synth\nnoise(octaves: 3).write(o0)\nrender(o0)',
            effectId: 'synth/noise',
        }),
        false,
    )
    const removedChoice = structuredClone(superset2x)
    delete removedChoice.globals.colorMode.choices.mono
    assert.equal(
        effectInterfacesMatch(base1x, removedChoice, 'noise', {
            dsl: 'search synth\nnoise(colorMode: rgb).write(o0)\nrender(o0)',
            effectId: 'synth/noise',
        }),
        false,
    )
    const changedChoiceVal = structuredClone(superset2x)
    changedChoiceVal.globals.colorMode.choices.rgb = 2
    assert.equal(
        effectInterfacesMatch(base1x, changedChoiceVal, 'noise', {
            dsl: 'search synth\nnoise(colorMode: rgb).write(o0)\nrender(o0)',
            effectId: 'synth/noise',
        }),
        false,
    )

    // Rejects a 2.x call that passes an added global (directly or via let alias).
    assert.equal(
        effectInterfacesMatch(base1x, superset2x, 'noise', {
            dsl: 'search synth\nnoise(octaves: 2, hueRange: 50).write(o0)\nrender(o0)',
            effectId: 'synth/noise',
        }),
        false,
    )
    assert.equal(
        effectInterfacesMatch(base1x, superset2x, 'noise', {
            dsl: 'search synth\nlet n = noise\nn(hueRange: 50).write(o0)\nrender(o0)',
            effectId: 'synth/noise',
        }),
        false,
    )

    // Rejects a 2.x call that passes an added choice (identifier, numeric, or let binding).
    assert.equal(
        effectInterfacesMatch(base1x, superset2x, 'noise', {
            dsl: 'search synth\nnoise(colorMode: hsv).write(o0)\nrender(o0)',
            effectId: 'synth/noise',
        }),
        false,
    )
    assert.equal(
        effectInterfacesMatch(base1x, superset2x, 'noise', {
            dsl: 'search synth\nnoise(colorMode: 4).write(o0)\nrender(o0)',
            effectId: 'synth/noise',
        }),
        false,
    )
    assert.equal(
        effectInterfacesMatch(base1x, superset2x, 'noise', {
            dsl: 'search synth\nlet cm = 4\nnoise(colorMode: cm).write(o0)\nrender(o0)',
            effectId: 'synth/noise',
        }),
        false,
    )

    // expectedFailures.framing ratchet semantics in renderProblems:
    // a listed case must fail IoU (if it passes, the ratchet fails); unlisted
    // cases and structural defects always fail; unknown listed IDs fail.
    const rfCheck = { backends: ['webgl2'], resolutions: [[64, 64]], coverageIntersectionOverUnion: 0.98 }
    const rfCases = [
        { ids: [{ id: 'case/a' }], exempt: [], coverage: [{ renderer: 'pointsBillboardRender', line: 1, mode: 'perspective' }] },
        { ids: [{ id: 'case/b' }], exempt: [], coverage: [{ renderer: 'pointsBillboardRender', line: 1, mode: 'perspective' }] },
    ]
    const rfPassing = new Map([
        ['case/a', { 'webgl2:64x64': [{ renderer: 'pointsBillboardRender', lit1: 100, lit2: 100, inter: 100, uni: 100, iou: 1.0 }] }],
        ['case/b', { 'webgl2:64x64': [{ renderer: 'pointsBillboardRender', lit1: 100, lit2: 100, inter: 100, uni: 100, iou: 1.0 }] }],
    ])
    const rfCaseBLowIou = new Map([
        ['case/a', { 'webgl2:64x64': [{ renderer: 'pointsBillboardRender', lit1: 100, lit2: 100, inter: 100, uni: 100, iou: 1.0 }] }],
        ['case/b', { 'webgl2:64x64': [{ renderer: 'pointsBillboardRender', lit1: 100, lit2: 100, inter: 40, uni: 160, iou: 0.25 }] }],
    ])
    assert.deepEqual(renderProblems(rfCases, rfCaseBLowIou, rfCheck, ['case/b']), [])
    assert.ok(renderProblems(rfCases, rfCaseBLowIou, rfCheck, []).some(p => /case\/b/.test(p) && /IoU/.test(p)))
    assert.ok(renderProblems(rfCases, rfPassing, rfCheck, ['case/b']).some(p => /case\/b/.test(p) && /stale/.test(p)))
    assert.ok(renderProblems(rfCases, rfPassing, rfCheck, ['case/unknown']).some(p => /case\/unknown/.test(p)))
})

test('surfaceInputs validates retired-generator upstream surface alignment and rejects unauthorized, non-surface, camera, or mismatched captures', () => {
    assert.deepEqual(surfaceInputProblems(fixture.cases, readCase, fixture.check), [])

    const declaredCases = fixture.cases
        .filter(entry => entry.surfaceInputs !== undefined)
        .map(entry => entry.ids[0].id)
        .sort()
    assert.deepEqual(declaredCases, ['noisedeck/curated/blaster:qOZV9Q'])

    // stripDerivedCaseFields removes surfaceInputs alongside the other derived fields.
    const qEntry = fixture.cases.find(e => e.ids[0].id === 'noisedeck/curated/blaster:qOZV9Q')
    assert.deepEqual(Object.keys(stripDerivedCaseFields(qEntry)).sort(), ['file', 'ids', 'renderers', 'sha256'])

    // Original DSL file bytes and SHA-256 remain untouched.
    const qRaw = readCase(qEntry.file)
    assert.equal(sha256(qRaw), qEntry.sha256)

    // IEEE-754 half-float lossless codec round-trips every non-NaN 16-bit half-float bit-exact.
    for (let h = 0; h <= 0xffff; h++) {
        const exp = (h >> 10) & 0x1f
        const mant = h & 0x3ff
        if (exp === 0x1f && mant !== 0) continue // skip NaN payloads
        assert.equal(f32ToF16(f16ToF32(h)), h, `float16 round-trip failed for 0x${h.toString(16)}`)
    }

    // Negative 1: camera or renderer target is rejected.
    const camTarget = structuredClone(fixture.cases)
    camTarget.find(e => e.ids[0].id === 'noisedeck/curated/blaster:qOZV9Q').surfaceInputs = [{
        effect: 'render/pointsBillboardRender',
        param: 'spriteTex',
        line: 37,
        surface: 'o1',
        upstreamFrom: 'classicNoisedeck.noise',
        upstreamTo: 'synth.noise',
        reason: 'camera/renderer target must be rejected',
    }]
    assert.ok(surfaceInputProblems(camTarget, readCase, fixture.check).some(p => /camera or renderer/i.test(p)))

    // Negative 2: non-surface parameter on heightGrid is rejected.
    const nonSurface = structuredClone(fixture.cases)
    nonSurface.find(e => e.ids[0].id === 'noisedeck/curated/blaster:qOZV9Q').surfaceInputs[0].param = 'heightScale'
    assert.ok(surfaceInputProblems(nonSurface, readCase, fixture.check).some(p => /not a surface parameter/i.test(p)))

    // Negative 3: surface not written by the declared retired mergeEffect is rejected (o2 is written by palette, not classicNoisedeck.noise).
    const wrongSurface = structuredClone(fixture.cases)
    wrongSurface.find(e => e.ids[0].id === 'noisedeck/curated/blaster:qOZV9Q').surfaceInputs[0].param = 'diffuseTex'
    wrongSurface.find(e => e.ids[0].id === 'noisedeck/curated/blaster:qOZV9Q').surfaceInputs[0].surface = 'o2'
    assert.ok(surfaceInputProblems(wrongSurface, readCase, fixture.check).some(p => /upstream mergeEffect/i.test(p)))

    // Negative 4: non-retired upstreamFrom is rejected.
    const nonRetired = structuredClone(fixture.cases)
    nonRetired.find(e => e.ids[0].id === 'noisedeck/curated/blaster:qOZV9Q').surfaceInputs[0].upstreamFrom = 'synth.noise'
    assert.ok(surfaceInputProblems(nonRetired, readCase, fixture.check).some(p => /still exists|not retired|upstream mergeEffect/i.test(p)))

    // Negative 5: unaffected case without retired mergeEffect is rejected.
    const unaffected = structuredClone(fixture.cases)
    unaffected.find(e => e.ids[0].id === 'noisedeck/curated/blaster:ifEfxg').surfaceInputs = [{
        effect: 'points/heightGrid',
        param: 'heightTex',
        line: 37,
        surface: 'o1',
        upstreamFrom: 'classicNoisedeck.noise',
        upstreamTo: 'synth.noise',
        reason: 'unauthorized alignment on unaffected case',
    }]
    assert.ok(surfaceInputProblems(unaffected, readCase, fixture.check).length > 0)

    // Negative 6: non-zero frame/time, duplicate targets, extra keys are rejected.
    assert.ok(surfaceInputProblems(fixture.cases, readCase, { ...fixture.check, frame: 1 }).some(p => /frame 0/i.test(p)))
    const dupTarget = structuredClone(fixture.cases)
    const qDup = dupTarget.find(e => e.ids[0].id === 'noisedeck/curated/blaster:qOZV9Q')
    qDup.surfaceInputs.push(structuredClone(qDup.surfaceInputs[0]))
    assert.ok(surfaceInputProblems(dupTarget, readCase, fixture.check).some(p => /duplicate/i.test(p)))
    const extraKey = structuredClone(fixture.cases)
    extraKey.find(e => e.ids[0].id === 'noisedeck/curated/blaster:qOZV9Q').surfaceInputs[0].extra = true
    assert.ok(surfaceInputProblems(extraKey, readCase, fixture.check).some(p => /unexpected key/i.test(p)))

    // Capture & binding validation fails closed on provenance, format, dimensions, degeneracy, and digest mismatches.
    const validExpected = {
        referenceVersion: fixture.reference.version,
        referenceGitHash: fixture.reference.gitHash,
        effect: 'points/heightGrid',
        param: 'heightTex',
        surface: 'o1',
        width: 1024,
        height: 1024,
    }
    const validDigest = 'a'.repeat(64)
    const validCapture = {
        version: fixture.reference.version,
        source: fixture.reference.gitHash,
        effect: 'points/heightGrid',
        param: 'heightTex',
        surface: 'o1',
        width: 1024,
        height: 1024,
        format: 'rgba16f',
        byteLength: 1024 * 1024 * 8,
        sha256: validDigest,
        minValue: 0.01,
        maxValue: 0.99,
        nonZeroTexels: 1000000,
    }
    const validBinding = {
        width: 1024,
        height: 1024,
        format: 'rgba16f',
        uploadedSha256: validDigest,
        readbackSha256: validDigest,
    }
    assert.deepEqual(validateSurfaceCaptureAndBinding(validCapture, validBinding, validExpected), [])
    assert.ok(validateSurfaceCaptureAndBinding({ ...validCapture, format: 'rgba8' }, validBinding, validExpected).some(p => /rgba16f/i.test(p)))
    assert.ok(validateSurfaceCaptureAndBinding({ ...validCapture, maxValue: 0.01 }, validBinding, validExpected).some(p => /constant|degenerate/i.test(p)))
    assert.ok(validateSurfaceCaptureAndBinding({ ...validCapture, source: 'deadbeef' }, validBinding, validExpected).some(p => /provenance/i.test(p)))
    assert.ok(validateSurfaceCaptureAndBinding(validCapture, { ...validBinding, readbackSha256: 'b'.repeat(64) }, validExpected).some(p => /readbackSha256/i.test(p)))
    assert.ok(validateSurfaceCaptureAndBinding(validCapture, { ...validBinding, uploadedSha256: 'b'.repeat(64) }, validExpected).some(p => /uploadedSha256/i.test(p)))
    assert.ok(validateSurfaceCaptureAndBinding(validCapture, { ...validBinding, width: 512 }, validExpected).some(p => /dimensions/i.test(p)))

    // test_framing_corpus.mjs wires surfaceInputProblems, validateSurfaceCaptureAndBinding, and 2.x mutation checks.
    const harnessSrc = fs.readFileSync(path.join(root, 'shaders/tests/test_framing_corpus.mjs'), 'utf8')
    assert.match(harnessSrc, /surfaceInputProblems\(/, 'test_framing_corpus.mjs must validate surfaceInputs')
    assert.match(harnessSrc, /validateSurfaceCaptureAndBinding\(/, 'test_framing_corpus.mjs must validate lossless surface capture and readback digests')
    assert.match(harnessSrc, /verifySurfaceAlignmentMutations/, 'test_framing_corpus.mjs must verify input-mismatch and 2.x camera/height mutations fail closed')
    assert.match(harnessSrc, /page\.evaluate\(async \(\{[^}]*\bsurfacePrefix\b[^}]*\}\) =>/, 'openLinePage page.evaluate must destructure surfacePrefix')
})

test('approved discrete-int float-to-int transitions match only on the exact allowlist with identical default/min/max and mirror referenceInputs onto substituted 2.x calls', () => {
    const osc2d1x = {
        namespace: 'synth',
        func: 'osc2d',
        globals: {
            freq: { type: 'int', default: 5, min: 1, max: 32 },
            rotation: { type: 'float', default: 0, min: -180, max: 180 },
            seed: { type: 'int', default: 0, min: 0, max: 1000 },
        },
        passes: [{ name: 'main', inputs: {}, outputs: { color: 'outputTex' } }],
    }
    const osc2d2x = structuredClone(osc2d1x)
    osc2d2x.globals.rotation.type = 'int'

    // Listed (synth/osc2d, rotation) float -> int with identical default/min/max passes.
    assert.equal(effectInterfacesMatch(osc2d1x, osc2d2x, 'osc2d'), true)
    assert.deepEqual(substitutedParamAliases(osc2d1x, osc2d2x, 'osc2d', 'synth/osc2d'), {})

    // Real synth/osc2d 2.x catalog definition matches its 1.5.0 float-rotation interface.
    const { definition: realOsc2d2x, diagnostics: realOsc2dDiag } = readDefinitionJson(
        path.join(root, 'shaders/effects/synth/osc2d'),
        { catalog: true },
    )
    assert.deepEqual(realOsc2dDiag, [])
    const realOsc2d1x = structuredClone(realOsc2d2x)
    realOsc2d1x.globals.rotation.type = 'float'
    assert.equal(
        effectInterfacesMatch(realOsc2d1x, realOsc2d2x, 'osc2d', {
            dsl: 'search synth\nosc2d(oscType: noise2d, freq: 8, speed: 1, rotation: -32, seed: 944).write(o1)\nrender(o1)',
            effectId: 'synth/osc2d',
        }),
        true,
    )

    // Combined allowlisted discrete-int + paramAliases (e.g. filter/lighting).
    const lighting1x = {
        namespace: 'filter',
        func: 'lighting',
        globals: {
            heightMap: { type: 'surface', default: 'none' },
            shininess: { type: 'float', default: 32, min: 1, max: 256 },
        },
        passes: [{ name: 'main', inputs: { heightTex: 'heightMap' }, outputs: { color: 'outputTex' } }],
    }
    const lighting2x = {
        namespace: 'filter',
        func: 'lighting',
        paramAliases: { heightMap: 'heightTex' },
        globals: {
            heightTex: { type: 'surface', default: 'none' },
            shininess: { type: 'int', default: 32, min: 1, max: 256 },
        },
        passes: [{ name: 'main', inputs: { heightTex: 'heightTex' }, outputs: { color: 'outputTex' } }],
    }
    assert.equal(effectInterfacesMatch(lighting1x, lighting2x, 'lighting', { effectId: 'filter/lighting' }), true)
    assert.deepEqual(substitutedParamAliases(lighting1x, lighting2x, 'lighting', 'filter/lighting'), { heightTex: 'heightMap' })

    // Unlisted float -> int fails (both unlisted effect and unlisted parameter on a listed effect).
    const unlistedEffect1x = {
        namespace: 'synth',
        func: 'noise',
        globals: { octaves: { type: 'float', default: 2, min: 1, max: 8 } },
        passes: [{ name: 'render', inputs: {}, outputs: { fragColor: 'outputTex' } }],
    }
    const unlistedEffect2x = structuredClone(unlistedEffect1x)
    unlistedEffect2x.globals.octaves.type = 'int'
    assert.equal(effectInterfacesMatch(unlistedEffect1x, unlistedEffect2x, 'noise'), false)
    assert.equal(effectInterfacesMatch(unlistedEffect1x, unlistedEffect2x, 'noise', { effectId: 'synth/noise' }), false)

    const unlistedParam1x = structuredClone(osc2d1x)
    unlistedParam1x.globals.freq.type = 'float'
    assert.equal(effectInterfacesMatch(unlistedParam1x, osc2d2x, 'osc2d'), false)

    // Listed pair fails when default, min, or max differs, or in reverse (int -> float).
    const badDefault = structuredClone(osc2d2x)
    badDefault.globals.rotation.default = 1
    assert.equal(effectInterfacesMatch(osc2d1x, badDefault, 'osc2d'), false)

    const badMin = structuredClone(osc2d2x)
    badMin.globals.rotation.min = -90
    assert.equal(effectInterfacesMatch(osc2d1x, badMin, 'osc2d'), false)

    const badMax = structuredClone(osc2d2x)
    badMax.globals.rotation.max = 90
    assert.equal(effectInterfacesMatch(osc2d1x, badMax, 'osc2d'), false)

    assert.equal(effectInterfacesMatch(osc2d2x, osc2d1x, 'osc2d'), false)

    // applySubstitutedReferenceInputs mirrors validated referenceInputs onto migrated 2.x calls
    // for substituted effects (preserving migrate()-rounded literals and rewriting unrounded
    // oscillators across shifted line numbers) while leaving non-substituted effects untouched.
    const tlmcEntry = fixture.cases.find(c => c.ids.some(item => item.id === 'noisedeck/curated/blaster:tLMC4w'))
    assert.ok(tlmcEntry && tlmcEntry.referenceInputs?.length === 1)
    const tlmcRaw = fs.readFileSync(path.join(root, tlmcEntry.file), 'utf8')
    const tlmcMig = migrate(tlmcRaw).source
    const tlmcAligned = applySubstitutedReferenceInputs(tlmcMig, tlmcEntry.referenceInputs, ['synth/osc2d'], fixture.check, {
        raw1x: tlmcRaw,
    })
    assert.equal(tlmcAligned, tlmcMig, 'migrate()-rounded synth/osc2d.rotation (-32) is already aligned')

    const hrEntry = fixture.cases.find(c => c.ids.some(item => item.id === 'noisedeck/curated/blaster:HrVWKw'))
    assert.ok(hrEntry && hrEntry.referenceInputs?.length === 1)
    const hrRaw = fs.readFileSync(path.join(root, hrEntry.file), 'utf8')
    const hrMig = migrate(hrRaw).source
    assert.match(hrRaw, /osc\(type: oscKind\.noise,/)
    assert.match(hrMig, /osc\(type: noise,/)
    assert.throws(() => applySubstitutedReferenceInputs(
        hrMig.replace('osc(type: noise,', 'osc(type: noise ,'),
        hrEntry.referenceInputs, ['filter/tile'], fixture.check, { raw1x: hrRaw },
    ), /recorded source .* does not match program/)
    assert.throws(() => applySubstitutedReferenceInputs(
        hrMig, hrEntry.referenceInputs, ['filter/tile'], fixture.check,
        { raw1x: hrRaw.replace('oscKind.noise,', 'noise,') },
    ), /recorded source .* does not match program/)
    assert.match(hrMig, /angle:\s*osc1/, 'migrate() keeps oscillator reference on filter/tile.angle')
    const hrUntouched = applySubstitutedReferenceInputs(hrMig, hrEntry.referenceInputs, ['synth/subdivide'], fixture.check, {
        raw1x: hrRaw,
    })
    assert.equal(hrUntouched, hrMig, 'non-substituted effect referenceInputs must stay untouched')
    const hrAligned = applySubstitutedReferenceInputs(hrMig, hrEntry.referenceInputs, ['synth/subdivide', 'filter/tile'], fixture.check, {
        raw1x: hrRaw,
    })
    assert.match(hrAligned, /angle:\s*9\b/, 'substituted filter/tile.angle aligns oscillator to rounded frame-0 int 9 across migrated line shift')
    assert.doesNotMatch(hrAligned, /angle:\s*osc1/, 'original oscillator reference on substituted filter/tile.angle must be replaced')

    // Every declared referenceInputs entry across the framing corpus aligns cleanly under migrate().
    const refCases = fixture.cases.filter(c => c.referenceInputs?.length > 0)
    assert.ok(refCases.length > 0)
    for (const entry of refCases) {
        const raw = fs.readFileSync(path.join(root, entry.file), 'utf8')
        const mig = migrate(raw).source
        const allTargetEffects = entry.referenceInputs.map(item => item.effect)
        const aligned = applySubstitutedReferenceInputs(mig, entry.referenceInputs, allTargetEffects, fixture.check, {
            raw1x: raw,
        })
        for (const item of entry.referenceInputs) {
            assert.match(aligned, new RegExp(`\\b${item.param}:\\s*${item.value}\\b`))
        }
    }

    // Fail-closed: mismatched literal on 2.x or missing call throws.
    assert.throws(
        () => applySubstitutedReferenceInputs(
            tlmcMig.replace('rotation: -32', 'rotation: -31'),
            tlmcEntry.referenceInputs,
            ['synth/osc2d'],
            fixture.check,
            { raw1x: tlmcRaw },
        ),
        /does not match|already an exact integer/,
    )
    assert.throws(
        () => applySubstitutedReferenceInputs(
            'search synth\nsolid(color: #000000).write(o0)\nrender(o0)\n',
            tlmcEntry.referenceInputs,
            ['synth/osc2d'],
            fixture.check,
            { raw1x: tlmcRaw },
        ),
        /Could not align migrated 2\.x call/,
    )
})
