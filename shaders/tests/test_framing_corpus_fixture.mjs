// The framing corpus fixture (shaders/tests/fixtures/camera/framing-corpus.json):
// its sources are pinned, the case list holds exactly the pinned inventory of
// source IDs and programs, the legacy cases are bound to the 1.x camera tests and
// their hash fixtures, and the check's parameters are the ones its rendered test
// applies. The cases are regenerated from the sources with
// `shaders/scripts/framing-corpus.mjs cases`, and checked against them with `verify`.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CASE_DIR, FIXTURE, LEGACY_DIR, RENDERERS, checkCases, checkFixture, coveragePlan, exemptionsOf, inventoryDigest, legacyCopy, legacyPrograms, proofPlan, proofProblems,
    renderProblems, renderersOf, sha256 } from '../scripts/framing-corpus.mjs'
import { OUTPUTS, TOLERANCE_PX, proveProgram } from './camera-migration-projection.mjs'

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
