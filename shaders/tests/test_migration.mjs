// The forward migration: migrate() takes a program's text and returns a new
// text and a report. These tests fix its header handling (the 1.x shader
// pragma, the migration directive and revisions), the camera rules' output
// text, bound values, scene programs, the report's cases, and the entry form.
// The framing proof is in test_migration_projection.mjs, and the draw keys of
// renamed effects and inputs in test_migration_draw_keys.mjs.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { lex } from '../src/lang/lexer.js'
import { parse } from '../src/lang/parser.js'
import {
    ISOMETRIC_ROTATION, ISOMETRIC_ZOOM, MIGRATION_ENTRIES, MIGRATION_REVISION,
    drawKeyEffectName, drawKeyParamName, formatEndpoint, formatNumber, migrate, migrateCamera,
    rotationMatrix, writeMigrationDirective
} from '../src/lang/migration.js'
import * as langIndex from '../src/lang/index.js'
import { evaluateOscillator } from '../src/runtime/pipeline.js'
import * as engineIndex from '../src/index.js'

const FIXTURES = JSON.parse(fs.readFileSync(new URL('./fixtures/migration/camera.json', import.meta.url), 'utf8'))
const PRAGMAS = JSON.parse(fs.readFileSync(new URL('./fixtures/migration/pragma.json', import.meta.url), 'utf8'))
const H = 'search synth, render, synth3d\n'
const CAMERA = 'camera(pos: [0, 0, 2], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2)'
const MESH_CAMERA = 'camera(pos: [0, 0, 10], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2)'

test('camera migrations prefer an oscillator kind to a binding of the same name', () => {
    for (const call of ['meshLoader().meshRender(', 'noise().pointsRender(viewMode: perspective, ']) {
        const source = `search synth, points, render\nlet sine = 3\n${call}rotateX: osc(type: sine, min: 0, max: 1)).write(o0)\nrender(o0)`
        const bare = migrate(source)
        const qualified = migrate(source.replace('type: sine', 'type: oscKind.sine'))
        assert.equal(bare.source, qualified.source)
        assert.match(bare.source, /rotation: vec3\(osc\(type: sine,/)
        assert.ok(!bare.report.some(item => ['unsupported', 'failed'].includes(item.kind)))
        const variable = migrate(source.replaceAll('sine', 'waveKind'))
        assert.ok(variable.report.some(item => ['unsupported', 'failed'].includes(item.kind)))
        assert.match(variable.source, /rotateX: osc\(type: waveKind,/)
    }
})

test('import before registration resolves standard color aliases by their destination value', () => {
    for (const [op, member, expected] of [['noise', 'rgb', 'rgb'], ['noise', 'hsv', 'srgb'], ['perlin', 'mono', 'mono'], ['bitwise', 'hsv', 'hsv']]) {
        const source = `search synth\nmigration 9\n${op}(colorMode: color.${member}).write(o0)\nrender(o0)`
        const result = migrate(source)
        assert.equal(result.source, source.replace('migration 9', `migration ${MIGRATION_REVISION}`).replace(`color.${member}`, expected))
        assert.equal(migrate(result.source).changed, false)
    }
})

test('migration locates arguments after multiline tokens without rewriting their contents', () => {
    for (const value of ['() => (1\r\n + 2)', '"a\\\nb"']) {
        const source = `search synth\nmigration 9\nlet x = ${value}; /*😀*/\tlet wave = osc(type: oscKind.sine)\n`
        const result = migrate(source)
        assert.equal(result.source, source.replace('migration 9', `migration ${MIGRATION_REVISION}`).replace('oscKind.sine', 'sine'))
        assert.equal(migrate(result.source).changed, false)
    }
})

// A number as the migration writes it: six decimals, no trailing zeros.
const six = v => String(Number(v.toFixed(6)))
// A bound value's remapped min or max for c(x) = a·x + b from the 1.x range
// [L, H] to the current range [L', H']: alpha + beta · u, with
// alpha = (c(L) − L') / (H' − L') and beta = a · (H − L) / (H' − L'), as the
// migration computes it. It is written as the number it is.
const remapped = (a, b, [L, H], [L2, H2]) => u => {
    const span = H2 - L2
    return (a * L + b - L2) / span + a * (H - L) / span * u
}
const rotationValue = remapped(180 / Math.PI, 0, [0, 6.283185], [0, 360])
const rotationUnit = u => formatEndpoint(rotationValue(u))
// posX over ±50 units into translation over ±100: min' = (2.5 · min + 98.75) / 200.
const posX = u => formatEndpoint(remapped(1 / 40, 0, [-50, 50], [-100, 100])(u))
// fieldOfView over 10 to 150 degrees into the camera's fov over 1 to 179.
const fovUnit = u => formatEndpoint(remapped(1, 0, [10, 150], [1, 179])(u))
// An oscillator's unit value at time 0, as the runtime evaluates it.
const atTimeZero = (oscType, min, max, offset = 0) => evaluateOscillator({ oscType, min, max, speed: 1, offset, seed: 1 }, 0, null)
// The text of the line that holds `needle`.
const lineWith = (text, needle) => text.split('\n').find(line => line.includes(needle))
const cases = report => [...new Set(report.filter(e => e.kind === 'case').map(e => e.case))].sort((a, b) => a - b)

// ------------------------------------------------------------- the header

test('a program that declares the 1.x shader pragma comes back unchanged, with a report that says so', () => {
    assert.ok(PRAGMAS.legacy.length >= 3)
    for (const src of PRAGMAS.legacy) {
        const result = migrate(src)
        assert.equal(result.source, src)
        assert.equal(result.changed, false)
        assert.deepEqual(result.revision, { from: 0, to: 0 })
        assert.equal(result.report.length, 1)
        assert.equal(result.report[0].kind, 'pragma')
        assert.match(result.report[0].version, /^1(\.\d+){0,2}$/)
    }
    // Each precision has a fixture: major, major.minor and major.minor.patch.
    const versions = PRAGMAS.legacy.map(src => migrate(src).report[0].version)
    for (const precision of [/^1$/, /^1\.\d+$/, /^1\.\d+\.\d+$/]) {
        assert.ok(versions.some(v => precision.test(v)), `a fixture at ${precision}`)
    }
})

test('a pragma that names another major version does not stop the rules, and stays as written', () => {
    for (const src of PRAGMAS.other) {
        const result = migrate(src)
        assert.equal(result.changed, true)
        const pragma = src.split('\n')[1]
        assert.equal(result.source.split('\n')[1], pragma, 'the pragma line stays where it was')
        assert.equal(result.source.split('\n')[2], `migration ${MIGRATION_REVISION}`, 'the directive follows the pragma')
        assert.match(result.source, /rotation: vec3\(/)
    }
})

test('a rule that gives a program the pragma stops every later rule, and no directive is written', () => {
    const givePragma = {
        revision: 1, kind: 'rule', name: 'retired',
        apply: text => ({ source: text.replace(/^(search[^\n]*\n)/, '$1shaders 1\n'), report: [{ kind: 'pragma', note: 'retired effect' }], pragma: true })
    }
    const src = FIXTURES.pointsPerspective.dsl
    const result = migrate(src, { entries: [givePragma, ...MIGRATION_ENTRIES] })
    assert.equal(result.source, src.replace(/^(search[^\n]*\n)/, '$1shaders 1\n'))
    assert.doesNotMatch(result.source, /rotation|migration/)
    assert.deepEqual(result.revision, { from: 0, to: 0 })
    assert.deepEqual(result.report.map(e => e.kind), ['pragma'])
    // The pragma is now in the text, so the next call leaves it alone.
    assert.equal(migrate(result.source).source, result.source)
})

test('the directive goes after search, before gamut and seed, and a program at the current revision comes back byte for byte', () => {
    const src = `search synth, render\n// a comment\ngamut p3\nseed 4\nnoise().pointsRender(viewMode: perspective).write(o0)\n`
    const result = migrate(src)
    assert.deepEqual(result.revision, { from: 0, to: MIGRATION_REVISION })
    const lines = result.source.split('\n')
    assert.deepEqual(lines.slice(0, 5), ['search synth, render', `migration ${MIGRATION_REVISION}`, '// a comment', 'gamut p3', 'seed 4'])
    const again = migrate(result.source)
    assert.equal(again.source, result.source)
    assert.equal(again.changed, false)
    assert.deepEqual(again.report, [])
    assert.deepEqual(again.revision, { from: MIGRATION_REVISION, to: MIGRATION_REVISION })
    // A program with no renderer still takes the directive, and nothing else.
    assert.equal(migrate('search synth\nnoise().write(o0)').source, `search synth\nmigration ${MIGRATION_REVISION}\nnoise().write(o0)`)
})

test('a program at a later revision than the engine comes back unchanged, with a report', () => {
    const src = `search synth, render\nmigration ${MIGRATION_REVISION + 6}\nnoise().pointsRender(rotateX: 1).write(o0)`
    const result = migrate(src)
    assert.equal(result.source, src)
    assert.equal(result.changed, false)
    assert.deepEqual(result.report.map(e => [e.kind, e.revision]), [['newer', MIGRATION_REVISION + 6]])
})

test('only the rules after a program\'s revision run, and the directive takes the current revision', () => {
    const ran = []
    const rule = (revision, tag) => ({
        revision, kind: 'rule', name: tag,
        apply: text => { ran.push(tag); return { source: `${text}\n// ${tag}`, report: [{ kind: 'note', tag }] } }
    })
    const entries = [rule(1, 'one'), rule(2, 'two'), rule(3, 'three')]
    const base = 'search synth\nnoise().write(o0)'
    const none = migrate(base, { entries })
    assert.deepEqual(ran.splice(0), ['one', 'two', 'three'])
    assert.equal(none.source, 'search synth\nmigration 3\nnoise().write(o0)\n// one\n// two\n// three')
    const atOne = migrate('search synth\nmigration 1\nnoise().write(o0)', { entries })
    assert.deepEqual(ran.splice(0), ['two', 'three'])
    assert.equal(atOne.source, 'search synth\nmigration 3\nnoise().write(o0)\n// two\n// three')
    assert.deepEqual(atOne.revision, { from: 1, to: 3 })
    assert.deepEqual(atOne.report.map(e => e.tag), ['two', 'three'])
    const atThree = migrate(atOne.source, { entries })
    assert.deepEqual(ran.splice(0), [])
    assert.equal(atThree.source, atOne.source)
})

test('MIGRATION_REVISION is the highest entry revision, the entries are frozen, and both entry points export the module', () => {
    assert.equal(MIGRATION_REVISION, 12)
    assert.equal(Math.max(...MIGRATION_ENTRIES.map(e => e.revision)), MIGRATION_REVISION)
    assert.ok(Object.isFrozen(MIGRATION_ENTRIES) && MIGRATION_ENTRIES.every(Object.isFrozen))
    for (const index of [langIndex, engineIndex]) {
        assert.equal(index.migrate, migrate)
        assert.equal(index.MIGRATION_REVISION, MIGRATION_REVISION)
        assert.equal(index.MIGRATION_ENTRIES, MIGRATION_ENTRIES)
        assert.equal(index.drawKeyEffectName, drawKeyEffectName)
        assert.equal(index.drawKeyParamName, drawKeyParamName)
    }
})

// ----------------------------------------------- every fixture, as a whole

test('for every fixture, migrating the result changes nothing, the output parses, and the original text is kept', () => {
    const all = [
        ...Object.entries(FIXTURES).map(([name, f]) => [name, f.dsl]),
        ...PRAGMAS.legacy.map((src, k) => [`legacy pragma ${k}`, src]),
        ...PRAGMAS.other.map((src, k) => [`other pragma ${k}`, src])
    ]
    for (const [name, src] of all) {
        const copy = `${src}`
        const once = migrate(src)
        assert.equal(src, copy, `${name}: the original`)
        assert.equal(migrate(once.source).source, once.source, `${name}: migrate(migrate(p)) is migrate(p)`)
        if (!PRAGMAS.legacy.includes(src) && !PRAGMAS.other.includes(src)) {
            assert.doesNotThrow(() => parse(lex(once.source)), `${name}: the output parses`)
        }
        // The report is plain data.
        assert.deepEqual(JSON.parse(JSON.stringify(once.report)), once.report, `${name}: the report`)
    }
})

test('each fixture reports exactly the cases it names', () => {
    const seen = new Set()
    for (const [name, fixture] of Object.entries(FIXTURES)) {
        const found = cases(migrate(fixture.dsl).report)
        assert.deepEqual(found, fixture.cases, name)
        for (const c of found) seen.add(c)
    }
    // Each of the nine cases has a fixture.
    assert.deepEqual([...seen].sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9])
    for (const [name, fixture] of Object.entries(FIXTURES)) {
        for (const entry of migrate(fixture.dsl).report.filter(e => e.kind === 'case')) {
            assert.ok(entry.renderer && Number.isInteger(entry.line) && entry.input && typeof entry.note === 'string', `${name}: case ${entry.case} names its renderer, line, input and note`)
            assert.ok('value' in entry, `${name}: case ${entry.case} names its value`)
        }
    }
})

// ------------------------------------------------------------- the rules

test('per-axis rotation, offset and view scale become rotation, translation and zoom, with one camera', () => {
    const out = migrate(FIXTURES.pointsPerspective.dsl).source
    assert.equal(out, `${H}migration ${MIGRATION_REVISION}\n${CAMERA.replace('fov: 60', 'fov: 75')}\nnoise()\n  .pointsRender(viewMode: perspective, rotation: vec3(40.107046, 108.861981, 234.912696), translation: vec3(0.3, -0.175, 0.75), zoom: 1.3)\n  .write(o0)`)
})

test('an input the program does not write gets its converted 1.x default', () => {
    assert.equal(lineWith(migrate(FIXTURES.pointsPerspectiveDefaults.dsl).source, 'pointsRender'),
        'noise().pointsRender(viewMode: perspective, rotation: vec3(17.188734, 0, 0), translation: vec3(0, 0, 0), zoom: 0.8).write(o0)')
    assert.equal(lineWith(migrate(FIXTURES.billboardDefaults.dsl).source, 'pointsBillboardRender'),
        'noise().pointsBillboardRender(viewMode: ortho, rotation: vec3(17.188734, 0, 0), translation: vec3(0, 0, 0), zoom: 0.8, focalDistance: 2, sizeDistance: 0, brightnessDistance: 0).write(o0)')
})

test('F is the field of view of the first renderer that can draw in perspective, and every other renderer folds against it', () => {
    const two = migrate(FIXTURES.twoPerspective.dsl).source
    assert.equal(lineWith(two, 'camera('), CAMERA)
    // 2 · f(100) / f(60), f(x) = 1 / tan(x / 2).
    assert.equal(lineWith(two, 'pointsBillboardRender'),
        'noise().pointsBillboardRender(viewMode: perspective, rotation: vec3(17.188734, 28.64789, 0), translation: vec3(-0.225, 0, 0), zoom: 0.968909, focalDistance: 2, sizeDistance: 0, brightnessDistance: 0).write(o1)')
    const first = migrate(FIXTURES.firstPerspectiveSetsF.dsl)
    assert.equal(lineWith(first.source, 'camera('), CAMERA.replace('fov: 60', 'fov: 80'))
    assert.match(lineWith(first.source, 'pointsBillboardRender'), /zoom: 1\.439564,/)
    // The orthographic renderer's field of view had no effect, and is dropped.
    assert.ok(first.report.some(e => e.kind === 'dropped' && e.input === 'fieldOfView' && e.value === 30))
    // A particle renderer whose bound view mode reaches perspective can draw in it.
    assert.equal(lineWith(migrate(FIXTURES.boundViewModeSetsF.dsl).source, 'camera('), CAMERA.replace('fov: 60', 'fov: 45'))
    // No renderer that can draw in perspective: F is 60.
    assert.equal(lineWith(migrate(FIXTURES.noPerspective.dsl).source, 'camera('), CAMERA)
})

test('particles in ortho take zoom = viewScale, and in flat mode their field of view is dropped', () => {
    const ortho = migrate(FIXTURES.pointsOrtho.dsl)
    assert.equal(lineWith(ortho.source, 'pointsRender'),
        'noise().pointsRender(viewMode: ortho, rotation: vec3(51.566202, 0, 126.050715), translation: vec3(0.2, 0.075, 0), zoom: 1.4).write(o0)')
    const flat = migrate(FIXTURES.pointsFlat.dsl)
    assert.equal(lineWith(flat.source, 'pointsRender'),
        'noise().pointsRender(rotation: vec3(17.188734, 0, 0), translation: vec3(0, 0, 0), zoom: 1.2).write(o0)')
    assert.deepEqual(flat.report.filter(e => e.kind === 'dropped').map(e => [e.input, e.value]), [['fieldOfView', 90]])
})

test('the billboard distances are divided by 40, and aperture is unchanged', () => {
    assert.equal(lineWith(migrate(FIXTURES.billboardDistances.dsl).source, 'pointsBillboardRender'),
        'noise().pointsBillboardRender(viewMode: perspective, rotation: vec3(17.188734, 0, 0), translation: vec3(0, 0, -0.5), zoom: 0.8, focalDistance: 1.5, sizeDistance: 3, brightnessDistance: 7.5, aperture: 2).write(o0)')
})

test('a literal outside its 1.x range takes the value the validator clamped it to', () => {
    const out = migrate(`${H}noise().pointsRender(viewMode: perspective, rotateX: 9, posX: 80, viewScale: 20, fieldOfView: 5).write(o0)`).source
    assert.equal(lineWith(out, 'camera('), CAMERA.replace('fov: 60', 'fov: 10'))
    assert.match(lineWith(out, 'pointsRender'), /rotation: vec3\(359\.999982, 0, 0\), translation: vec3\(1\.25, 0, 0\), zoom: 10\)/)
})

test('the perspective landscape folds its own zoom and keeps its pan and its light', () => {
    assert.equal(lineWith(migrate(FIXTURES.landscapePerspective.dsl).source, 'renderLandscape3d'),
        'noise().renderLandscape3d(viewMode: perspective, rotation: vec3(22.918312, 11.459156, 0), translation: vec3(0, -0.25, 0.5), zoom: 1.65, lightDirection: vec3(0.3, 0.6, 0.2), panX: 0.1, panY: -0.05).write(o0)')
})

test('the isometric landscape becomes a model rotation with the isometric fit, and its light turns with it', () => {
    assert.deepEqual(ISOMETRIC_ROTATION.map(v => Number(v.toFixed(6))), [45, 324.73561, 330])
    assert.equal(Number(ISOMETRIC_ZOOM.toFixed(6)), 0.567012)
    const iso = migrate(FIXTURES.landscapeIsometric.dsl)
    assert.equal(lineWith(iso.source, 'renderLandscape3d'),
        'noise().renderLandscape3d(rotation: vec3(45, 324.73561, 330), translation: vec3(0, 0, 0), zoom: 0.737115, lightDirection: vec3(-0.422159, 0.649956, 0.631933), panX: 0.05).write(o0)')
    assert.deepEqual(iso.report.filter(e => e.kind === 'dropped').map(e => [e.input, e.value]), [['rotateX', 1], ['viewScale', 2]])
    // The default light, normalized and rotated.
    assert.match(lineWith(migrate(FIXTURES.landscapeIsometricDefaults.dsl).source, 'renderLandscape3d'),
        /zoom: 0\.567012, lightDirection: vec3\(-0\.634361, 0\.549373, 0\.543852\)\)/)
})

test('a light whose squared length is at most 1e-6 in binary32 migrates as the rotated (0, 1, 0)', () => {
    assert.match(migrate(FIXTURES.landscapeZeroLight.dsl).source, /lightDirection: vec3\(0, 0\.816497, 0\.57735\)/)
    // (0.001, 0, 0) squares to 1e-6 exactly in binary64, but to more than
    // binary32's 1e-6 in binary32, so the shader normalizes it.
    assert.match(migrate(FIXTURES.landscapeLightBinary32.dsl).source, /lightDirection: vec3\(0\.707107, -0\.408248, 0\.57735\)/)
    assert.match(migrate(FIXTURES.landscapeSmallLight.dsl).source, /lightDirection: vec3\(0, 0, 1\)/)
})

test('a bound landscape view mode takes the isometric row', () => {
    const result = migrate(FIXTURES.landscapeBoundViewMode.dsl)
    assert.match(lineWith(result.source, 'renderLandscape3d'), /^noise\(\)\.renderLandscape3d\(viewMode: ortho, rotation: vec3\(45, 324\.73561, 330\),/)
    assert.deepEqual(result.report.filter(e => e.kind === 'dropped').map(e => e.input), ['viewMode', 'fieldOfView'])
})

test('a renderer that already takes rotation, or a value the rules cannot read, is left as written', () => {
    const current = `${H}migration ${MIGRATION_REVISION}\n${CAMERA}\nnoise().pointsRender(rotation: vec3(1, 2, 3), translation: vec3(0, 0, 0), zoom: 1).write(o0)`
    assert.equal(migrate(current.replace(`migration ${MIGRATION_REVISION}\n`, '')).source, current)
    const drawn = migrate(`${H}noise().pointsRender(viewMode: perspective, rotateX: rand(0, 1)).write(o0)`)
    assert.match(drawn.source, /pointsRender\(viewMode: perspective, rotateX: rand\(0, 1\)\)/)
    assert.deepEqual(drawn.report.map(e => [e.kind, e.input]), [['unsupported', 'rotateX']])
})

// --------------------------------------------------------- bound values

test('the worked examples of bound values hold', () => {
    // rotateY: osc(…) over 0 to 6.283185 changes min and max by less than 1e-7,
    // and each is written as the number it is.
    const rot = migrate(`${H}noise().pointsRender(viewMode: perspective, rotateY: osc(type: oscKind.sine, min: 0.2, max: 0.7)).write(o0)`).source
    assert.ok(lineWith(rot, 'pointsRender').includes(`rotation: vec3(17.188734, osc(type: sine, min: ${rotationUnit(0.2)}, max: ${rotationUnit(0.7)}), 0)`), rot)
    for (const u of [0.2, 0.7]) {
        assert.ok(Math.abs(rotationValue(u) - u) < 1e-7, `${u}`)
        assert.equal(Number(rotationUnit(u)), rotationValue(u))
    }
    // sizeDistance: osc(min: 0.2, max: 0.4) is unchanged.
    assert.match(migrate(FIXTURES.sizeDistanceBound.dsl).source, /sizeDistance: osc\(min: 0\.2, max: 0\.4\),/)
    // posX: min' = (2.5 · min + 98.75) / 200.
    const out = migrate(FIXTURES.boundRotationTranslation.dsl).source
    const min = 0.2
    const max = 0.7
    assert.ok(out.includes(`translation: vec3(osc(type: sine, min: ${posX(min)}, max: ${posX(max)}),`), out)
})

test('nested bindings remap recursively', () => {
    // posZ over ±200 units: min' = 0.475 + 0.05 · min.
    assert.match(migrate(FIXTURES.boundRotationTranslation.dsl).source,
        /osc\(min: osc\(type: tri, min: 0\.48, max: 0\.49\), max: 0\.52\)\), zoom: 0\.8\)/)
})

test('a remapped min or max is written as the number the remap computes, and reads back as it', () => {
    for (const value of [0.25, 0.48999997604431667, 0.9999999511108503, 1 / 3, 2.5e-9, 0]) {
        const text = formatEndpoint(value)
        assert.match(text, /^\d+(\.\d+)?$/, `${value} is written without an exponent`)
        assert.equal(Number(text), value, `${value} reads back`)
    }
    assert.equal(formatEndpoint(0.25), '0.25', 'six decimals are kept where they read back')
    assert.equal(formatEndpoint(-0), '0')
    // A let that the rotation and another input read: the rotation's copy holds
    // the remap, and its degrees at the use site are 1.x's radians.
    const out = migrate(`${H}let r = osc(type: oscKind.noise, min: 0.49, max: 0.51, seed: 7877)\nnoise(scaleX: r).pointsRender(viewMode: perspective, rotateY: r).write(o0)`).source
    assert.equal(lineWith(out, 'let r '), 'let r = osc(type: noise, min: 0.49, max: 0.51, seed: 7877)')
    assert.equal(lineWith(out, 'let rRotation'), `let rRotation = osc(type: noise, min: ${rotationUnit(0.49)}, max: ${rotationUnit(0.51)}, seed: 7877)`)
    for (const u of [0.49, 0.51]) assert.ok(Math.abs(Number(rotationUnit(u)) * 360 * Math.PI / 180 - u * 6.283185) < 1e-12, `${u}`)
    // A nested descriptor's min and max are remapped and written the same way.
    const nested = migrate(`${H}noise().pointsRender(viewMode: perspective, rotateY: osc(min: osc(type: oscKind.tri, min: 0.2, max: 0.3), max: 0.7)).write(o0)`).source
    assert.ok(lineWith(nested, 'pointsRender').includes(`rotation: vec3(17.188734, osc(min: osc(type: tri, min: ${rotationUnit(0.2)}, max: ${rotationUnit(0.3)}), max: ${rotationUnit(0.7)}), 0)`), nested)
    for (const text of [out, nested]) assert.equal(migrate(text).source, text, 'migrating the result changes nothing')
})

test('a let read with different conversions is copied, keeping its type, speed, offset and seed', () => {
    const out = migrate(FIXTURES.sharedLet.dsl).source
    assert.equal(lineWith(out, 'let o '), 'let o = osc(type: tri, min: 0.2, max: 0.4, speed: 2, offset: 0.25, seed: 3)')
    assert.equal(lineWith(out, 'let oRotation'), `let oRotation = osc(type: tri, min: ${rotationUnit(0.2)}, max: ${rotationUnit(0.4)}, speed: 2, offset: 0.25, seed: 3)`)
    assert.equal(lineWith(out, 'let oTranslation'), `let oTranslation = osc(type: tri, min: ${posX(0.2)}, max: ${posX(0.4)}, speed: 2, offset: 0.25, seed: 3)`)
    assert.equal(lineWith(out, 'pointsRender'), 'noise(scaleX: o).pointsRender(viewMode: perspective, rotation: vec3(17.188734, oRotation, 0), translation: vec3(oTranslation, oTranslation, 0), zoom: 0.8).write(o0)')
})

test('a bound field of view goes to the camera, and a bound view scale to zoom', () => {
    const fov = migrate(FIXTURES.boundFieldOfView.dsl).source
    // The camera's fov is 1 to 179, so min' = (9 + 140 · min) / 178.
    assert.equal(lineWith(fov, 'let fov'), `let fov = osc(type: sine, min: ${fovUnit(0.2)}, max: ${fovUnit(0.6)})`)
    assert.equal(lineWith(fov, 'camera('), CAMERA.replace('fov: 60', 'fov: fov'))
    assert.ok(fov.indexOf('let fov') < fov.indexOf('camera('), 'the let comes before the camera that reads it')
    // zoom is 0.01 to 100, so min' = (0.1 + 9.9 · min − 0.01) / 99.99.
    const viewScale = u => formatEndpoint(remapped(1, 0, [0.1, 10], [0.01, 100])(u))
    assert.ok(migrate(FIXTURES.boundViewScale.dsl).source.includes(`zoom: osc(min: ${viewScale(0.1)}, max: ${viewScale(0.5)}))`))
    // A bound landscape zoom in the isometric view takes the isometric fit.
    const k = ISOMETRIC_ZOOM
    const remap = u => formatEndpoint(remapped(k, 0, [0.25, 4], [0.01, 100])(u))
    assert.ok(migrate(FIXTURES.landscapeBoundZoom.dsl).source.includes(`zoom: osc(type: sine, min: ${remap(0.2)}, max: ${remap(0.8)}),`))
})

// --------------------------------------------------------- scene programs

test('a scene camera whose target is its position becomes the identity view, and the renderers compose with it', () => {
    const result = migrate(FIXTURES.sceneTargetIsPosition.dsl)
    assert.equal(result.source, `${H}migration ${MIGRATION_REVISION}\nscene(camera(pos: [0, 0, 0], target: [0, 0, -1], up: [0, 1, 0], fov: 45), mesh("box")).write(o0)\nnoise().pointsRender(viewMode: perspective, rotation: vec3(17.188734, 0, 0), translation: vec3(0.1, 0, -2), zoom: 0.8).write(o1)`)
    assert.ok(result.report.some(e => e.kind === 'camera' && e.input === 'target'))
})

test('a scene program writes no camera statement, and its renderers compose with the scene camera', () => {
    const def = migrate(FIXTURES.sceneDefaultCamera.dsl).source
    assert.doesNotMatch(def, /^camera\(/m)
    // The scene's default camera sits at [0, 0, 5]: (0, 0.125, 0) − (0, 0, 2) + (0, 0, 5).
    assert.match(def, /translation: vec3\(0, 0\.125, 3\), zoom: 0\.8\)/)
    // 1.2 · f(65) / f(50), under the scene's fov.
    assert.match(migrate(FIXTURES.scenePerspective.dsl).source, /zoom: 0\.878348\)/)
    // Orthographic: zoom stays viewScale.
    assert.match(migrate(FIXTURES.sceneOrtho.dsl).source, /zoom: 1\.1\)/)
})

// ------------------------------------------------------------- the cases

test('what the migration writes in each case', () => {
    // Case 3: the binding of the renderer that sets F goes to the camera, and
    // the other renderer folds against F at time 0, over 10 to 150 degrees.
    const three = migrate(FIXTURES.case3.dsl)
    assert.match(lineWith(three.source, 'camera('), /fov: osc\(type: sine,/)
    const f = x => 1 / Math.tan(x * Math.PI / 360)
    const F = 10 + atTimeZero(0, 0.2, 0.6) * 140
    assert.match(lineWith(three.source, 'pointsBillboardRender'), new RegExp(`zoom: ${six(0.8 * f(90) / f(F))},`))
    assert.equal(three.report.find(e => e.case === 3).value, F)
    // Case 4: zoom keeps its binding, viewScale folds at time 0, over 0.1 to 10.
    const four = migrate(FIXTURES.case4.dsl)
    const vs = 0.1 + atTimeZero(2, 0, 1, 0.5) * 9.9
    assert.equal(four.report.find(e => e.case === 4).value, vs)
    assert.match(lineWith(four.source, 'renderLandscape3d'), /zoom: osc\(type: sine, min: [0-9.]+, max: [0-9.]+\)/)
    // Case 5: the renderer keeps its own bindings.
    assert.ok(lineWith(migrate(FIXTURES.case5.dsl).source, 'pointsRender').includes(`rotation: vec3(17.188734, osc(type: saw, max: ${rotationUnit(1)}), 0)`))
    // Case 6: clamped, and the report names the value before the clamp.
    const clampedZoom = migrate(FIXTURES.case6Zoom.dsl)
    assert.match(lineWith(clampedZoom.source, 'pointsBillboardRender'), /zoom: 100,/)
    assert.ok(clampedZoom.report.find(e => e.case === 6).value > 100)
    const clampedTranslation = migrate(FIXTURES.case6Translation.dsl)
    assert.match(lineWith(clampedTranslation.source, 'pointsRender'), /translation: vec3\(0, 0, 100\)/)
    assert.equal(clampedTranslation.report.find(e => e.case === 6).value, 298)
    // Case 9: the perspective zoom is written, and the report names the scale.
    const nine = migrate(FIXTURES.case9.dsl)
    const fold = f(40) / f(80)
    assert.match(lineWith(nine.source, 'pointsRender'), new RegExp(`zoom: ${six(1.5 * fold)}\\)`))
    assert.ok(nine.report.find(e => e.case === 9).note.includes(six(fold)))
})

// ------------------------------------------------- values read with care

// A renderer the rules cannot read is left as written, with an unsupported
// entry that names the input.
const leftAsWritten = (src, input) => {
    const result = migrate(src)
    assert.equal(result.source, writeMigrationDirective(src), 'the program changes only by the directive')
    assert.ok(result.report.some(e => e.kind === 'unsupported' && e.input === input),
        `an unsupported entry for ${input}: ${JSON.stringify(result.report)}`)
    return result
}

test('a min or max that a let holds is read through the let, and one the rules cannot read leaves the renderer as written', () => {
    // A let that holds a descriptor: its remapped copy takes the let's place.
    const nested = migrate(`${H}let inner = osc(type: oscKind.sine, min: 0.2, max: 0.8)\nnoise().pointsRender(viewMode: perspective, posX: osc(type: oscKind.tri, min: inner, max: 0.9)).write(o0)`)
    assert.equal(lineWith(nested.source, 'let inner'), 'let inner = osc(type: sine, min: 0.2, max: 0.8)')
    assert.match(lineWith(nested.source, 'pointsRender'), new RegExp(`translation: vec3\\(osc\\(type: tri, min: osc\\(type: sine, min: ${posX(0.2)}, max: ${posX(0.8)}\\), max: ${posX(0.9)}\\), 0, 0\\)`))
    assert.deepEqual(nested.report.filter(e => e.kind !== 'case'), [])
    // A let that holds a number: the remapped number.
    const number = migrate(`${H}let lo = 0.5\nnoise().pointsRender(viewMode: perspective, fieldOfView: osc(type: oscKind.sine, min: lo, max: 0.9)).write(o0)`)
    assert.equal(lineWith(number.source, 'camera('), CAMERA.replace('fov: 60', `fov: osc(type: sine, min: ${fovUnit(0.5)}, max: ${fovUnit(0.9)})`))
    // Arithmetic on numbers is a number to the parser.
    assert.match(migrate(`${H}noise().pointsRender(viewMode: perspective, posX: osc(type: oscKind.sine, min: 0.1 + 0.1, max: 0.8)).write(o0)`).source,
        new RegExp(`translation: vec3\\(osc\\(type: sine, min: ${posX(0.2)}, max: ${posX(0.8)}\\), 0, 0\\)`))
    // A random call, a list or a name that is not a let.
    leftAsWritten(`${H}noise().pointsRender(viewMode: perspective, posX: midi(channel: 1, min: rand(0, 0.2), max: 0.8)).write(o0)`, 'posX')
    leftAsWritten(`${H}noise().pointsRender(viewMode: perspective, posX: osc(type: sine, min: [0.1, 0.2], max: 0.8)).write(o0)`, 'posX')
    leftAsWritten(`${H}noise().pointsRender(viewMode: perspective, posX: osc(type: sine, min: unknown, max: 0.8)).write(o0)`, 'posX')
    // A let whose descriptor holds a random call.
    leftAsWritten(`${H}let w = osc(type: sine, min: rand(0, 0.2), max: 0.8)\nnoise().pointsRender(viewMode: perspective, posX: w).write(o0)`, 'posX')
})

test('a let read with an unchanged conversion and with another is kept for the first and copied for the second', () => {
    const src = `${H}let w = osc(type: oscKind.sine, min: 0.2, max: 0.4)\nnoise().pointsBillboardRender(viewMode: perspective, sizeDistance: w, posX: w).write(o0)`
    const out = migrate(src).source
    assert.equal(lineWith(out, 'let w '), 'let w = osc(type: sine, min: 0.2, max: 0.4)')
    assert.equal(lineWith(out, 'let wTranslation'), `let wTranslation = osc(type: sine, min: ${posX(0.2)}, max: ${posX(0.4)})`)
    assert.match(lineWith(out, 'pointsBillboardRender'), /translation: vec3\(wTranslation, 0, 0\)/)
    assert.match(lineWith(out, 'pointsBillboardRender'), /sizeDistance: w,/)
})

test('a name reads the let its place in the program gives it', () => {
    // A part's let is not the top level's.
    const part = migrate(`${H}let x = 20\nnoise().pointsRender(viewMode: perspective, posX: x).write(o0)\npart p {\n  let x = -40\n  .tint(alpha: 0.5)\n}`).source
    assert.match(lineWith(part, 'pointsRender'), /translation: vec3\(0\.5, 0, 0\)/)
    assert.equal(lineWith(part, 'let x = -40'), '  let x = -40')
    // A let defined after the renderer is not the one it reads.
    const later = migrate(`${H}let a = 0.2\nnoise().pointsRender(viewMode: perspective, fieldOfView: osc(type: oscKind.sine, min: a, max: 0.8)).write(o0)\nlet a = 0.9\nnoise().pointsRender(viewMode: perspective, fieldOfView: 90).write(o1)`)
    const F = 10 + atTimeZero(0, 0.2, 0.8) * 140
    assert.equal(later.report.find(e => e.case === 3 && e.line === 3).value, F)
    const f = x => 1 / Math.tan(x * Math.PI / 360)
    assert.match(lineWith(later.source, 'write(o1)'), new RegExp(`zoom: ${six(0.8 * f(90) / f(F))}\\)`))
    // A let that a let reads, two deep.
    const twoDeep = migrate(`${H}let x = 0.8\nlet a = osc(type: oscKind.saw, min: x, max: 0.9)\nlet b = osc(type: oscKind.saw, min: a, max: 0.95)\nnoise().pointsRender(viewMode: perspective, fieldOfView: b).write(o0)\nnoise().pointsRender(viewMode: perspective, fieldOfView: 90).write(o1)`)
    const inner = { type: 'Oscillator', oscType: 2, min: 0.8, max: 0.9, speed: 1, offset: 0, seed: 1 }
    const u = evaluateOscillator({ type: 'Oscillator', oscType: 2, min: inner, max: 0.95, speed: 1, offset: 0, seed: 1 }, 0, null)
    assert.equal(twoDeep.report.find(e => e.case === 3 && e.line === 5).value, 10 + 140 * u)
    // A let that reads itself is not read.
    const cycle = `${H}let a = osc(type: square, min: a, max: 1)\nnoise().pointsRender(viewMode: a).write(o0)`
    assert.doesNotThrow(() => migrate(cycle))
    leftAsWritten(cycle, 'viewMode')
})

test('a let value is read whole: a sign, parentheses and arithmetic', () => {
    const renderer = 'noise().pointsRender(viewMode: perspective, posX: x).write(o0)'
    // A value that starts with a sign or a parenthesis.
    assert.match(lineWith(migrate(`${H}let x = -10\n${renderer}`).source, 'pointsRender'), /translation: vec3\(-0\.25, 0, 0\)/)
    assert.match(lineWith(migrate(`${H}let x = (5)\n${renderer}`).source, 'pointsRender'), /translation: vec3\(0\.125, 0, 0\)/)
    // The later of two top-level lets, whatever its value starts with.
    assert.match(lineWith(migrate(`${H}let x = 20\nlet x = -10\n${renderer}`).source, 'pointsRender'), /translation: vec3\(-0\.25, 0, 0\)/)
    const sceneOf = fov => `scene(camera(pos: [0, 3, 8], target: [0, 0.5, 0], fov: ${fov}), mesh("box")).write(o0)\nnoise().pointsRender(viewMode: perspective, posX: 6).write(o1)`
    assert.equal(lineWith(migrate(`${H}let f = 50\nlet f = (70)\n${sceneOf('f')}`).source, 'pointsRender'),
        lineWith(migrate(`${H}${sceneOf('70')}`).source, 'pointsRender'))
    // A let in a branch that may not run.
    leftAsWritten(`${H}let x = 20\nif (chance(0.5)) {\n  let x = -40\n}\n${renderer}`, 'posX')
    // Arithmetic: the camera is written after the whole let, and the program parses.
    for (const [lets, fov] of [
        ['let s = 1 + 1', 'osc(type: oscKind.sine, min: 0.2, max: 0.8, speed: s)'],
        ['let a = 0.1 + 0.2', 'osc(type: oscKind.sine, min: a, max: 0.8)'],
        ['let s = 2 * 3', 'osc(type: oscKind.sine, min: 0.2, max: 0.8, speed: s)'],
        ['let s = 4 - -1 / 2', 'osc(type: oscKind.sine, min: 0.2, max: 0.8, speed: s)']
    ]) {
        const out = migrate(`${H}${lets}\nnoise().pointsRender(viewMode: perspective, fieldOfView: ${fov}).write(o0)`).source
        assert.doesNotThrow(() => parse(lex(out)), out)
        const lines = out.split('\n')
        assert.equal(lines[lines.indexOf(lets) + 1].startsWith('camera('), true, out)
    }
    // In a part's body, a `.` that starts a line ends the let and continues the part's chain.
    const part = `${H}part p {\n  let f = osc(type: oscKind.sine, min: 0.2, max: 0.6)\n  .pointsRender(viewMode: perspective, posX: f)\n}\nnoise().use(p).write(o0)`
    const migrated = migrate(part).source
    assert.doesNotThrow(() => parse(lex(migrated)), migrated)
    assert.match(lineWith(migrated, 'let f'), /^ {2}let f = osc\(type: sine, min: 0\.49625, max: 0\.50125\)$/)
    assert.match(lineWith(migrated, 'pointsRender'), /^ {2}\.pointsRender\(viewMode: perspective, .*translation: vec3\(f, 0, 0\)/)
})

test('the camera statement is written at the top level, after the lets its fov reads', () => {
    // A part's let named like a descriptor's keyword is not read by the fov.
    const out = migrate(`${H}noise().pointsRender(viewMode: perspective, fieldOfView: osc(type: oscKind.sine, min: 0.2, max: 0.6)).write(o0)\npart p {\n  let min = 0.5\n  .tint(alpha: min)\n}\nread(o0).use(p).write(o1)`).source
    assert.equal(out.split('\n')[2], CAMERA.replace('fov: 60', `fov: osc(type: sine, min: ${fovUnit(0.2)}, max: ${fovUnit(0.6)})`))
    assert.equal(lineWith(out, 'let min'), '  let min = 0.5')
    // A fov that reads a part's let cannot go to a top-level camera.
    leftAsWritten(`${H}part p {\n  let f = osc(type: sine, min: 0.2, max: 0.6)\n  .pointsRender(viewMode: perspective, fieldOfView: f)\n}\nnoise().use(p).write(o0)`, 'fieldOfView')
})

test('a landscape camera input written as a positional argument leaves the renderer as written', () => {
    // zoom is the landscape's fourth input.
    leftAsWritten(`${H}noise().renderLandscape3d(64, 0.5, 0, 2.5).write(o0)`, undefined)
    assert.match(migrate(`${H}noise().renderLandscape3d(64, 0.5, 0).write(o0)`).source, /renderLandscape3d\(64, 0\.5, 0, rotation: /)
})

test('a scene camera is read through its lets, and one the rules cannot read leaves the renderers as written', () => {
    const renderer = 'noise().pointsRender(viewMode: perspective, posX: 6).write(o1)'
    const literal = migrate(`${H}scene(camera(pos: [0, 3, 8], target: [0, 0.5, 0], fov: 50), mesh("box")).write(o0)\n${renderer}`)
    const viaLets = migrate(`${H}let p = [0, 3, 8]\nlet t = [0, 0.5, 0]\nlet f = 50\nscene(camera(pos: p, target: t, fov: f), mesh("box")).write(o0)\n${renderer}`)
    const defaults = migrate(`${H}scene(camera(), mesh("box")).write(o0)\n${renderer}`)
    assert.equal(lineWith(viaLets.source, 'pointsRender'), lineWith(literal.source, 'pointsRender'))
    assert.notEqual(lineWith(literal.source, 'pointsRender'), lineWith(defaults.source, 'pointsRender'))
    assert.deepEqual(viaLets.report.filter(e => e.kind !== 'case'), [])
    leftAsWritten(`${H}scene(camera(pos: [0, 3, 8], target: [0, 0.5, 0], fov: osc(type: sine)), mesh("box")).write(o0)\n${renderer}`, 'fov')
    leftAsWritten(`${H}scene(camera(pos: vec3(osc(type: sine), 3, 8), target: [0, 0, 0], fov: 50), mesh("box")).write(o0)\n${renderer}`, 'pos')
})

test('case 5 names each bound input and its binding', () => {
    const bound = 'osc(type: oscKind.sine, min: 0.2, max: 0.8)'
    const result = migrate(`${H}scene(camera(pos: [0, 3, 8], target: [0, 0.5, 0], fov: 50), mesh("box")).write(o0)\nnoise().pointsRender(viewMode: perspective, posX: ${bound}).write(o1)`)
    assert.deepEqual(result.report.filter(e => e.case === 5).map(e => [e.input, e.value]), [['translation', `posX: ${bound}`]])
    assert.deepEqual(migrate(FIXTURES.case5.dsl).report.filter(e => e.case === 5).map(e => [e.input, e.value]),
        [['rotation', 'rotateY: osc(type: oscKind.saw)']])
})

test('a perspective landscape without a scene keeps a light it does not turn, with no report', () => {
    const light = 'vec3(osc(type: sine), 0.6, 0.2)'
    const result = migrate(`${H}noise().renderLandscape3d(viewMode: perspective, lightDirection: ${light}).write(o0)`)
    assert.match(lineWith(result.source, 'renderLandscape3d'), new RegExp(`lightDirection: ${light.replace(/[()]/g, '\\$&')}\\)`))
    assert.deepEqual(result.report.filter(e => e.kind === 'unsupported'), [])
    // Turned by the isometric view or a scene, it is reported.
    for (const src of [`${H}noise().renderLandscape3d(lightDirection: ${light}).write(o0)`,
        `${H}scene(camera(), mesh("box")).write(o1)\nnoise().renderLandscape3d(viewMode: perspective, lightDirection: ${light}).write(o0)`]) {
        assert.ok(migrate(src).report.some(e => e.kind === 'unsupported' && e.input === 'lightDirection'), src)
    }
})

// -------------------------------------------------------- the entry form

test('rename and merge entries keep the old name, and draws are keyed by the first name in the chain', () => {
    const entries = [
        { revision: 2, kind: 'renameEffect', from: 'filter.old', to: 'filter.middle' },
        { revision: 3, kind: 'renameEffect', from: 'filter.middle', to: 'filter.new' },
        { revision: 2, kind: 'renameParam', op: 'filter.old', from: 'amount', to: 'strength' },
        { revision: 3, kind: 'renameParam', op: 'filter.new', from: 'strength', to: 'mix' },
        { revision: 4, kind: 'mergeEffect', from: 'filter.single', to: 'filter.joined' },
        { revision: 4, kind: 'mergeEffect', from: 'filter.a', to: 'filter.both' },
        { revision: 4, kind: 'mergeEffect', from: 'filter.b', to: 'filter.both' }
    ]
    assert.equal(drawKeyEffectName('filter.new', entries), 'filter.old')
    assert.equal(drawKeyEffectName('filter.middle', entries), 'filter.old')
    assert.equal(drawKeyEffectName('filter.other', entries), 'filter.other')
    assert.equal(drawKeyParamName('filter.new', 'mix', entries), 'amount')
    assert.equal(drawKeyParamName('filter.new', 'other', entries), 'other')
    assert.equal(drawKeyEffectName('filter.joined', entries), 'filter.single')
    // Two effects merged into one: the merged call no longer says which it
    // was, so it keys under its own name.
    assert.equal(drawKeyEffectName('filter.both', entries), 'filter.both')
    // A cycle ends.
    assert.equal(drawKeyEffectName('filter.x', [
        { revision: 2, kind: 'renameEffect', from: 'filter.x', to: 'filter.y' },
        { revision: 3, kind: 'renameEffect', from: 'filter.y', to: 'filter.x' }
    ]), 'filter.y')
    // Unrenamed effects keep their name; the five moved classicNoisedeck effects key under their first name.
    assert.equal(drawKeyEffectName('synth.noise'), 'synth.noise')
    assert.equal(drawKeyParamName('synth.noise', 'scaleX'), 'scaleX')
    assert.equal(drawKeyEffectName('filter.cellRefract'), 'classicNoisedeck.cellRefract')
    assert.equal(drawKeyEffectName('filter.kaleido'), 'classicNoisedeck.kaleido')
    assert.equal(drawKeyEffectName('filter.refract'), 'classicNoisedeck.refract')
    assert.equal(drawKeyEffectName('mixer.coalesce'), 'classicNoisedeck.coalesce')
    assert.equal(drawKeyEffectName('mixer.composite'), 'classicNoisedeck.composite')
})

test('revision 11 moves published tile names and preserves their draw origins', () => {
    for (const [from, to] of [['hexagonalCrystals', 'facetedHexagons'], ['sphereStrings', 'staggeredSpheres']]) {
        for (const head of [from + '(zoom: 1)', 'from(tiles, ' + from + '(zoom: 1))']) {
            const source = 'search vj, synth, tiles\nmigration 10\n' + head + '.write(o0)\nrender(o0)'
            const out = migrate(source)
            assert.equal(out.source, source.replace('migration 10', 'migration ' + MIGRATION_REVISION)
                .replace(head, 'from(tiles, ' + to + '(zoom: 1))'))
            assert.deepEqual(out.report.map(e => [e.kind, e.from, e.to]), [['renameEffect', 'tiles.' + from, 'tiles.' + to]])
            assert.equal(drawKeyEffectName('tiles.' + to), 'tiles.' + from)
            assert.equal(migrate(out.source).changed, false)
            assert.doesNotThrow(() => parse(lex(out.source)))
        }
    }
})

test('revision 11 leaves a shadowed tile call and local or custom definitions alone', () => {
    for (const body of [
        'search user, tiles\nsphereStrings().write(o0)',
        'search tiles\nfrom(user, sphereStrings()).write(o0)',
        'search tiles\nlet sphereStrings = staggeredSpheres()\nsphereStrings().write(o0)',
        'search synth\nhexagonalCrystals().write(o0)'
    ]) {
        const src = body + '\nrender(o0)'
        assert.equal(migrate(src).source, writeMigrationDirective(src), src)
    }
})

test('revision 12 maps the saved tile and VJ slots without changing unrelated calls', () => {
    const cases = [
        ['tiles', 'abaloneSteps(angle: .75, hue: .25)', 'abaloneSteps(rotation: -90, hueRotation: 90)'],
        ['tiles', 'abaloneSteps(2, .5, 0, .33, .4, 0, 1)', 'abaloneSteps(2, 180, 0, .33, .4, 0, 360)'],
        ['tiles', 'abaloneSteps(zoom: 1, .25, hue: .125, .4)', 'abaloneSteps(zoom: 1, 90, hueRotation: 45, .4)'],
        ['tiles', 'abaloneSteps(angle: .25, rotation: -8, hueRotation: 10, hue: .4)', 'abaloneSteps(rotation: -8, hueRotation: 10)'],
        ['tiles', 'abaloneSteps(angle: 1, hue: 1 / 3)', 'abaloneSteps(rotation: 0, hueRotation: 120)'],
        ['user, tiles', 'from(tiles, abaloneSteps(angle: .125))', 'from(tiles, abaloneSteps(rotation: 45))'],
        ['tiles, vj', 'afterimageCourt(.8, .5, .1, .2, .3, .85, .3, .2)', 'afterimageCourt(.8, .5, .85, .3, .2)'],
        ['vj', 'afterimageCourt(.8, phase: .25, .1, mid: .2, .3, hue: .9, .45, .75)', 'afterimageCourt(.8, phase: .25, hue: .9, .45, .75)'],
        ['vj', 'afterimageCourt(hue: .125, bass: 1, mid: .1, treble: .2)', 'afterimageCourt(hue: .125)'],
        ['vj', 'afterimageCourt(bass: .2, hue: .5, treble: .6, glow: .7, mid: .8)', 'afterimageCourt(hue: .5, glow: .7)'],
        ['vj', 'afterimageCourt(backdrop: midi(channel: 1), hue: .2)', 'afterimageCourt(bgAlpha: midi(channel: 1), hue: .2)'],
        ['tiles, vj', 'from(user, afterimageCourt(bass: .25, backdrop: 1))'],
        ['user, tiles', 'abaloneSteps(angle: .75)'],
        ['user, vj', 'afterimageCourt(bass: 1)'],
        ['tiles', 'let abaloneSteps = from(user, tile())\nabaloneSteps(angle: .25)'],
        ['vj', 'let afterimageCourt = from(user, source())\nafterimageCourt(backdrop: .4)'],
        ['tiles', 'let n = facetedHexagons()\nn(angle: .25)', 'let n = facetedHexagons()\nn(rotation: 90)'],
        ['vj', 'let n = afterimageCourt()\nlet m = n\nm(bass: .2, backdrop: .4)', 'let n = afterimageCourt()\nlet m = n\nm(bgAlpha: .4)'],
        ['vj', 'let n = afterimageCourt(.8, .5)\nn(.1, .2, .3, .85, .3, .2)', 'let n = afterimageCourt(.8, .5)\nn(.85, .3, .2)'],
        ['tiles', 'let n = abaloneSteps(.9)\nn(.75, .4)', 'let n = abaloneSteps(.9)\nn(-90, .4)'],
        ['vj', 'afterimageCourt(hue: .45, zoom: audio(band: low), phase: .15)']
    ]
    for (const [ns, before, after = before] of cases) {
        const source = 'search ' + ns + '\nmigration 11\n' + before + '.write(o0)\nrender(o0)'
        const out = migrate(source)
        assert.equal(out.source, source.replace('migration 11', 'migration ' + MIGRATION_REVISION).replace(before, after), before)
        assert.equal(migrate(out.source).changed, false)
        assert.doesNotThrow(() => parse(lex(out.source)))
    }
})

test('revision 12 reports each explicit VJ band and leaves authored automation and comments intact', () => {
    const zoom = 'zoom: audio(band: low, min: .3, max: .41)'
    const bands = ['audio(band: low)', 'midi(channel: 2)', 'osc(type: tri, offset: .2)']
    const removed = 'bass: ' + bands[0] + ',\n    mid: ' + bands[1] + ',\n    treble: ' + bands[2]
    const source = 'search vj\nmigration 11\nafterimageCourt(\n    ' + zoom + ',\n    ' + removed +
        ',\n    /* detail */ glow:  .70, backdrop: .4\n).write(o0)\nrender(o0)'
    const out = migrate(source)
    assert.equal(out.source, source.replace('migration 11', 'migration ' + MIGRATION_REVISION)
        .replace(removed + ',\n    ', '').replace('backdrop', 'bgAlpha'))
    const drops = out.report.filter(e => e.kind === 'droppedParam')
    assert.deepEqual(drops.map(e => e.value), bands)
    assert.deepEqual(drops.map(e => e.input), ['bass', 'mid', 'treble'])
    assert(drops.every(e => e.effect === 'vj/afterimageCourt' && e.line === 3))
    assert.equal(migrate(source.replace(zoom + ',\n    ', '').replace(',\n    /* detail */ glow:  .70, backdrop: .4', '')).source,
        'search vj\nmigration ' + MIGRATION_REVISION + '\nafterimageCourt().write(o0)\nrender(o0)')
})

test('revision 12 remaps normalized endpoints once, retaining oscillator phase, channel and speed', () => {
    for (const [before, after] of [
        ['osc(type: sine, min: .125, max: .25, speed: 3, offset: .2)', 'osc(type: sine, min: 0.625, max: 0.75, speed: 3, offset: .2)'],
        ['osc(sine, .75, .625, 2, .4)', 'osc(sine, min: 0.25, max: 0.125, 2, .4)'],
        ['midi(channel: 2, min: .75)', 'midi(channel: 2, min: 0.25, max: 0.5)'],
        ['audio(band: low, max: .375)', 'audio(band: low, max: 0.875, min: 0.5)'],
        ['osc(min: audio(band: high, max: .25), max: .5)', 'osc(min: audio(band: high, max: 0.75, min: 0.5), max: 1)'],
        ['rand(.125, .25, seed: 3)', 'rand(45, 90, seed: 3)'],
        ['rand(.5, .75)', 'rand(-180, -90)'],
        ['pick(.125, .75)', 'pick(45, -90)']
    ]) {
        const src = 'search tiles\nmigration 11\nfacetedHexagons(angle: ' + before + ', hue: audio(band: high)).write(o0)\nrender(o0)'
        const out = migrate(src)
        assert.equal(out.source, src.replace('migration 11','migration ' + MIGRATION_REVISION)
            .replace('angle: ' + before,'rotation: ' + after).replace('hue:', 'hueRotation:'), before)
        assert.equal(migrate(out.source).changed, false)
        assert.doesNotThrow(() => parse(lex(out.source)))
    }
    const src = 'search tiles\nmigration 10\nlet a = .75\nlet h = osc(type: tri)\nsphereStrings(phase: a, angle: a, hue: h).write(o0)\nrender(o0)'
    const out = migrate(src)
    assert.equal(out.source, src.replace('migration 10','migration ' + MIGRATION_REVISION)
        .replace('sphereStrings(phase: a, angle: a, hue: h)', 'from(tiles, staggeredSpheres(phase: a, rotation: -90, hueRotation: h))'))
})

test('revision 12 preserves the original program when signed rotation cannot represent the input', () => {
    for (const value of ['osc(type: sine)', 'midi(channel: 2, min: .2, max: .8)', 'audio(band: low)', 'rand()']) {
        const src = 'search tiles, vj\nmigration 10\nafterimageCourt(mid: .1).write(o1)\nsphereStrings(angle: ' + value + ').write(o0)\nrender(o0)'
        const out = migrate(src)
        assert.equal(out.source, src)
        assert.equal(out.changed, false)
        assert.equal(out.revision.to, 10)
        assert.ok(out.report.some(e => e.kind === 'failed' && e.input === 'angle' && e.value === value))
    }
})

test('revision 12 keeps a partial application if removing a band would rebind its hue to phase', () => {
    const src = 'search vj\nmigration 11\nlet n = afterimageCourt(phase: .2)\nn(.8, bass: 1, .2, .3, .9).write(o0)\nrender(o0)'
    const out = migrate(src)
    assert.equal(out.source, src)
    assert.equal(out.revision.to, 11)
    assert.ok(out.report.some(e => e.kind === 'failed' && e.input === 'n'))
})

test('revision 12 keeps original identifiers for seeded tile and VJ draws', () => {
    assert.deepEqual(MIGRATION_ENTRIES.filter(e => e.revision === 12 && e.kind === 'rule').map(e => e.name), ['collectionInputs'])
    const names = MIGRATION_ENTRIES.filter(e => e.revision === 12 && e.kind === 'renameParam')
    assert.ok(names.length > 0)
    for (const { op, from, to } of names) {
        assert.ok(op.startsWith('vj.') && from === 'backdrop' && to === 'bgAlpha', op)
        assert.equal(drawKeyParamName(op, to), from, op)
    }
    const earlier = MIGRATION_ENTRIES.filter(e => e.revision < 12)
    assert.equal(drawKeyParamName('tiles.abaloneSteps', 'rotation', earlier), 'rotation')
    assert.equal(drawKeyParamName('tiles.abaloneSteps', 'hueRotation', earlier), 'hueRotation')
    assert.equal(drawKeyParamName('tiles.abaloneSteps', 'rotation'), 'angle')
    assert.equal(drawKeyParamName('tiles.sphereStrings', 'rotation'), 'angle')
    assert.equal(drawKeyParamName('tiles.unrelated', 'rotation'), 'rotation')
    assert.equal(drawKeyParamName('user.abaloneSteps', 'hueRotation'), 'hueRotation')
    const converted = migrate('search tiles\nmigration 11\nabaloneSteps(angle: .25, hue: .5).write(o0)\nrender(o0)')
    assert.ok(!converted.report.some(e => e.kind === 'renameParam'))
    assert.equal(drawKeyEffectName('tiles.staggeredSpheres'), 'tiles.sphereStrings')
    assert.equal(drawKeyParamName('tiles.staggeredSpheres', 'rotation'), 'angle')
    assert.equal(drawKeyParamName('tiles.facetedHexagons', 'hueRotation'), 'hue')
    assert.equal(drawKeyParamName('vj.afterimageCourt', 'bgAlpha'), 'backdrop')
    assert.equal(drawKeyParamName('vj.afterimageCourt', 'hue'), 'hue')
})

// ------------------------------------------------ Revision 2: moved effects

const MOVED_CLASSIC_EFFECTS = [
    { leaf: 'cellRefract', toNs: 'filter', call: 'cellRefract(amount: 25)', expectedCall: 'cellRefract(amount: 25)' },
    { leaf: 'coalesce', toNs: 'mixer', call: 'coalesce(tex: read(o1), mix: 60)', expectedCall: 'coalesce(blendTex: read(o1), mix: 60)' },
    { leaf: 'composite', toNs: 'mixer', call: 'composite(tex: o1)', expectedCall: 'composite(blendTex: o1)' },
    { leaf: 'kaleido', toNs: 'filter', call: 'kaleido(loopOffset: noiseConstant, seed: 2)', expectedCall: 'kaleido(loopOffset: noiseConstant, seed: 2)' },
    { leaf: 'refract', toNs: 'filter', call: 'refract(amount: 20)', expectedCall: 'refract(amount: 20)' }
]

test('revision 2 moves each of the five classicNoisedeck effects without changing search order', () => {
    for (const { leaf, toNs, call, expectedCall } of MOVED_CLASSIC_EFFECTS) {
        const bare = `search synth, classicNoisedeck\nnoise(seed: 1).${call}.write(o0)\nrender(o0)`
        const bareResult = migrate(bare)
        assert.equal(bareResult.changed, true, `${leaf}: bare search call migrates`)
        assert.deepEqual(bareResult.revision, { from: 0, to: MIGRATION_REVISION }, leaf)
        assert.equal(
            bareResult.source,
            `search synth, classicNoisedeck\nmigration ${MIGRATION_REVISION}\nnoise(seed: 1).from(${toNs}, ${expectedCall}).write(o0)\nrender(o0)`,
            `${leaf}: bare call wraps in from(${toNs}, ...) and keeps search untouched`
        )
        assert.deepEqual(
            bareResult.report.filter(e => e.kind === 'renameEffect').map(e => [e.from, e.to]),
            [[`classicNoisedeck.${leaf}`, `${toNs}.${leaf}`]],
            `${leaf}: reports renameEffect`
        )
        assert.equal(migrate(bareResult.source).source, bareResult.source, `${leaf}: idempotent`)
        assert.equal(migrate(bareResult.source).changed, false, `${leaf}: second run changes nothing`)

        const explicit = `search synth\nnoise(seed: 1).from(classicNoisedeck, ${call}).write(o0)\nrender(o0)`
        const explicitResult = migrate(explicit)
        assert.equal(
            explicitResult.source,
            `search synth\nmigration ${MIGRATION_REVISION}\nnoise(seed: 1).from(${toNs}, ${expectedCall}).write(o0)\nrender(o0)`,
            `${leaf}: explicit from(classicNoisedeck, ...) rewrites namespace in place`
        )

        const fromRev1 = `search synth, classicNoisedeck\nmigration 1\nnoise(seed: 1).${call}.write(o0)\nrender(o0)`
        const rev1Result = migrate(fromRev1)
        assert.deepEqual(rev1Result.revision, { from: 1, to: MIGRATION_REVISION }, `${leaf}: runs on migration 1 program`)
        assert.equal(rev1Result.source, bareResult.source, `${leaf}: migration 1 upgrades to identical current-revision text`)

        const legacyPragma = `search synth, classicNoisedeck\nshaders 1\nnoise(seed: 1).${call}.write(o0)\nrender(o0)`
        const legacyResult = migrate(legacyPragma)
        assert.equal(legacyResult.changed, false, `${leaf}: shaders 1 pragma is skipped`)
        assert.equal(legacyResult.source, legacyPragma, `${leaf}: shaders 1 text unchanged`)
    }
})

test('revision 2 preserves namespace priority, custom namespaces, and local shadowing', () => {
    // Classic noise migrates to synth/noise at revision 6 while kaleido moves to filter at revision 2.
    const priority = migrate('search classicNoisedeck, synth\nnoise(seed: 1).kaleido(seed: 2).write(o0)\nrender(o0)')
    assert.equal(
        priority.source,
        `search classicNoisedeck, synth\nmigration ${MIGRATION_REVISION}\nnoise(seed: 1, colorMode: hsv).from(filter, kaleido(seed: 2)).write(o0)\nrender(o0)`
    )

    // When the target namespace is already in search with no custom namespace before it, no wrapper is needed.
    const alreadyInSearch = migrate('search synth, classicNoisedeck, filter\nnoise().kaleido().write(o0)\nrender(o0)')
    assert.equal(
        alreadyInSearch.source,
        `search synth, classicNoisedeck, filter\nmigration ${MIGRATION_REVISION}\nnoise().kaleido().write(o0)\nrender(o0)`
    )
    assert.deepEqual(alreadyInSearch.report, [])

    // A custom namespace between classicNoisedeck and filter still requires from(filter, ...), and absent synth wraps noise in from(synth, ...).
    const customBetween = migrate('search classicNoisedeck, user, filter\nnoise().kaleido().write(o0)\nrender(o0)')
    assert.equal(
        customBetween.source,
        `search classicNoisedeck, user, filter\nmigration ${MIGRATION_REVISION}\nfrom(synth, noise(colorMode: hsv)).from(filter, kaleido()).write(o0)\nrender(o0)`
    )

    // A custom namespace before classicNoisedeck may define the same leaf: append the core namespace after classicNoisedeck.
    const customBefore = migrate('search user, classicNoisedeck\nnoise().kaleido().write(o0)\nrender(o0)')
    assert.equal(
        customBefore.source,
        `search user, classicNoisedeck, filter\nmigration ${MIGRATION_REVISION}\nnoise().kaleido().write(o0)\nrender(o0)`
    )

    // Negative controls: calls not targeting classicNoisedeck must not be rewritten.
    for (const [label, src] of [
        ['custom search only', 'search user\nnoise().kaleido().write(o0)\nrender(o0)'],
        ['explicit custom from', 'search synth, classicNoisedeck\nnoise().from(user, kaleido()).write(o0)\nrender(o0)'],
        ['core search only', 'search synth, filter\nnoise().kaleido().write(o0)\nrender(o0)'],
        ['local let shadows chain head', 'search synth, classicNoisedeck\nlet kaleido = noise(seed: 1)\nkaleido().write(o0)\nrender(o0)']
    ]) {
        const res = migrate(src)
        assert.deepEqual(res.report.filter(e => e.kind === 'renameEffect'), [], `${label}: must not report renameEffect`)
        assert.doesNotMatch(res.source, /from\(filter,/, `${label}: must not wrap in from(filter, ...)`)
    }
})

test('revision 2 rewrites nested calls, let bindings, subchains, and parts without overlapping edits', () => {
    const nested = migrate(
        'search synth, classicNoisedeck\n' +
        'let k = kaleido(seed: 2)\n' +
        'part p {\n  .cellRefract()\n}\n' +
        'noise(seed: 1).coalesce(tex: noise(seed: 2).refract(amount: 20)).use(p).k().write(o0)\n' +
        'render(o0)'
    )
    assert.equal(
        nested.source,
        'search synth, classicNoisedeck\n' +
        `migration ${MIGRATION_REVISION}\n` +
        'let k = from(filter, kaleido(seed: 2))\n' +
        'part p {\n  .from(filter, cellRefract())\n}\n' +
        'noise(seed: 1).from(mixer, coalesce(blendTex: noise(seed: 2).from(filter, refract(amount: 20)))).use(p).k().write(o0)\n' +
        'render(o0)'
    )
    assert.doesNotThrow(() => parse(lex(nested.source)))
    assert.equal(migrate(nested.source).source, nested.source)
})

test('revision 5 migrates renderLit3d cameraPosition to rigid model transform, zoom, and rotated lightDirection, keeping orbitSpeed', () => {
    const defaults = migrate('search synth3d, render\nnoise3d().renderLit3d(orbitSpeed: -2).write(o0)\nrender(o0)')
    assert.equal(defaults.changed, true)
    assert.deepEqual(defaults.revision, { from: 0, to: MIGRATION_REVISION })
    assert.equal(lineWith(defaults.source, 'camera('), CAMERA)
    assert.equal(
        lineWith(defaults.source, 'renderLit3d'),
        'noise3d().renderLit3d(orbitSpeed: -2, rotation: vec3(8.110048, 0, 0), translation: vec3(0, 0, -1.535357), zoom: 1.154701, lightDirection: vec3(0.408248, 0.288978, 0.865924)).write(o0)'
    )
    assert.equal(migrate(defaults.source).source, defaults.source)
    assert.equal(migrate(defaults.source).changed, false)

    // Explicit cameraPosition + pole guards (directly above and below) + custom lightDirection.
    const above = migrate('search synth3d, render\nnoise3d().renderLit3d(cameraPosition: [0, 1, 0], lightDirection: [0.5, 0.5, 1], orbitSpeed: 0).write(o0)\nrender(o0)')
    assert.equal(
        lineWith(above.source, 'renderLit3d'),
        'noise3d().renderLit3d(rotation: vec3(90, 0, 0), translation: vec3(0, 0, -1.5), zoom: 1.154701, lightDirection: vec3(0.408248, -0.816497, 0.408248), orbitSpeed: 0).write(o0)'
    )
    assert.equal(migrate(above.source).source, above.source)

    const below = migrate('search synth3d, render\nnoise3d().renderLit3d(cameraPosition: vec3(0, -1, 0)).write(o0)\nrender(o0)')
    assert.match(lineWith(below.source, 'renderLit3d'), /rotation: vec3\(270, 0, 0\), translation: vec3\(0, 0, -1\.5\), zoom: 1\.154701/)
    assert.equal(migrate(below.source).source, below.source)

    // Composes with a scene's camera without writing a second camera() statement.
    const withScene = migrate('search synth, synth3d, render\nscene(camera(pos: [0, 0, 4], target: [0, 0, 0], up: [0, 1, 0], fov: 90), mesh("box")).write(o1)\nnoise3d().renderLit3d(cameraPosition: [0, 0, 1]).write(o0)\nrender(o0)')
    assert.equal(lineWith(withScene.source, 'camera(pos: [0, 0, 2]'), undefined)
    assert.equal(
        lineWith(withScene.source, 'renderLit3d'),
        'noise3d().renderLit3d(rotation: vec3(0, 0, 0), translation: vec3(0, 0, 0.5), zoom: 2, lightDirection: vec3(0.408248, 0.408248, 0.816497)).write(o0)'
    )
    assert.equal(migrate(withScene.source).source, withScene.source)

    // Shares the program camera written by revision 1 for a perspective pointsRender.
    const withPoints = migrate('search synth, synth3d, render\nsolid().pointsRender(viewMode: perspective, fieldOfView: 90).write(o1)\nnoise3d().renderLit3d(cameraPosition: [0, 0, 1]).write(o0)\nrender(o0)')
    assert.equal(lineWith(withPoints.source, 'camera('), CAMERA.replace('fov: 60', 'fov: 90'))
    assert.equal(
        lineWith(withPoints.source, 'renderLit3d'),
        'noise3d().renderLit3d(rotation: vec3(0, 0, 0), translation: vec3(0, 0, -1.5), zoom: 2, lightDirection: vec3(0.408248, 0.408248, 0.816497)).write(o0)'
    )
    assert.equal(migrate(withPoints.source).source, withPoints.source)
})

test('revision 5 fails renderLit3d migration under M3 for bound or origin-interior cameraPosition and preserves the original program', () => {
    const casesToFail = [
        ['direct osc component', 'search synth3d, render\nnoise3d().renderLit3d(cameraPosition: vec3(osc(), 0.1425, 1)).write(o0)\nrender(o0)'],
        ['let-bound osc component', 'search synth3d, render\nlet sweep = osc(min: 0.2, max: 0.8)\nnoise3d().renderLit3d(cameraPosition: vec3(sweep, 0.1425, 1)).write(o0)\nrender(o0)'],
        ['midi component', 'search synth3d, render\nnoise3d().renderLit3d(cameraPosition: vec3(0, midi(channel: 1), 1)).write(o0)\nrender(o0)'],
        ['audio component', 'search synth3d, render\nnoise3d().renderLit3d(cameraPosition: vec3(0, 0.1425, audio(band: audioBand.low))).write(o0)\nrender(o0)'],
        ['origin interior position', 'search synth3d, render\nnoise3d().renderLit3d(cameraPosition: [0, 0, 0]).write(o0)\nrender(o0)'],
        ['combined with earlier revision rules', 'search synth, synth3d, classicNoisedeck, render\nnoise().kaleido().write(o1)\nnoise3d().renderLit3d(cameraPosition: vec3(osc(), 0.1425, 1)).write(o0)\nrender(o0)']
    ]
    for (const [label, src] of casesToFail) {
        const res = migrate(src)
        assert.equal(res.source, src, `${label}: original program must be preserved byte-for-byte`)
        assert.equal(res.changed, false, `${label}: changed must be false`)
        assert.deepEqual(res.revision, { from: 0, to: 0 }, `${label}: revision must not advance`)
        const failed = res.report.find(e => e.kind === 'failed')
        assert.ok(failed, `${label}: report must include an M3 failure entry`)
        assert.equal(failed.renderer, 'render/renderLit3d', `${label}: failure names render/renderLit3d`)
        assert.equal(failed.input, 'cameraPosition', `${label}: failure names cameraPosition`)
        assert.match(failed.conversion, /cameraPosition/, `${label}: failure names the conversion`)
    }
})

test('revision 5 migrates meshRender values, orthographic height, bindings, and shared lets', () => {
    const basic = migrate('search render\nmeshLoader().meshRender(offsetX: 0.4, offsetY: -0.3, offsetZ: 0.5, rotateX: 40, rotateY: -30, rotateZ: 15, posX: 1.5, posY: -0.75, viewScale: 2).write(o0)\nrender(o0)')
    assert.equal(basic.changed, true)
    assert.deepEqual(basic.revision, { from: 0, to: MIGRATION_REVISION })
    assert.equal(lineWith(basic.source, 'camera('), MESH_CAMERA.replace('height: 2', 'height: 1'))
    assert.equal(
        lineWith(basic.source, 'meshRender'),
        'meshLoader().meshRender(offset: vec3(0.4, -0.3, 0.5), rotation: vec3(-40, 30, -15), translation: vec3(1.5, -0.75, 0), zoom: 1).write(o0)'
    )
    assert.equal(migrate(basic.source).source, basic.source)
    assert.equal(migrate(basic.source).changed, false)

    // Two meshRender calls in one mesh-only program: first sets camera height, second folds zoom.
    const twoMesh = migrate('search render\nmeshLoader().meshRender(viewScale: 2).write(o0)\nmeshLoader().meshRender(viewScale: 0.5).write(o1)\nrender(o0)')
    assert.equal(lineWith(twoMesh.source, 'camera('), MESH_CAMERA.replace('height: 2', 'height: 1'))
    const meshLines = twoMesh.source.split('\n').filter(l => l.includes('meshRender'))
    assert.match(meshLines[0], /zoom: 1\)/)
    assert.match(meshLines[1], /zoom: 0\.25\)/)
    assert.equal(migrate(twoMesh.source).source, twoMesh.source)

    // Per-axis bindings: offset identity, rotation c(x)=-x (min'=1-min, max'=1-max), posX [-10,10]->[-100,100], viewScale -> zoom.
    const bound = migrate(
        'search render\n' +
        'let shared = osc(type: oscKind.saw, min: 0.2, max: 0.4)\n' +
        'meshLoader().meshRender(offsetX: osc(min: 0.1, max: 0.9), rotateX: shared, posX: shared, viewScale: osc(min: 0.1, max: 0.5)).write(o0)\n' +
        'render(o0)'
    )
    assert.equal(lineWith(bound.source, 'camera('), MESH_CAMERA)
    assert.match(bound.source, /let sharedRotation = osc\(type: saw, min: 0\.8, max: 0\.6\)/)
    const posMin = formatEndpoint(remapped(1, 0, [-10, 10], [-100, 100])(0.2))
    const posMax = formatEndpoint(remapped(1, 0, [-10, 10], [-100, 100])(0.4))
    assert.match(bound.source, new RegExp(`let sharedTranslation = osc\\(type: saw, min: ${posMin.replace('.', '\\.')}, max: ${posMax.replace('.', '\\.')}\\)`))
    assert.match(lineWith(bound.source, 'meshRender'), /offset: vec3\(osc\(min: 0\.1, max: 0\.9\), 0, 0\)/)
    assert.match(lineWith(bound.source, 'meshRender'), /rotation: vec3\(sharedRotation, 0, 0\)/)
    assert.match(lineWith(bound.source, 'meshRender'), /translation: vec3\(sharedTranslation, 0, 0\)/)
    const vsMin = formatEndpoint(remapped(1, 0, [0.1, 10], [0.01, 100])(0.1))
    const vsMax = formatEndpoint(remapped(1, 0, [0.1, 10], [0.01, 100])(0.5))
    assert.match(lineWith(bound.source, 'meshRender'), new RegExp(`zoom: osc\\(min: ${vsMin.replace('.', '\\.')}, max: ${vsMax.replace('.', '\\.')}\\)`))
    assert.equal(migrate(bound.source).source, bound.source)

    // Nested binding on rotateY remaps recursively.
    const nestedRot = migrate('search render\nmeshLoader().meshRender(rotateY: osc(min: osc(min: 0.1, max: 0.3), max: 0.8)).write(o0)\nrender(o0)')
    const rotMinA = formatEndpoint(remapped(-1, 0, [-180, 180], [-180, 180])(0.1))
    const rotMaxA = formatEndpoint(remapped(-1, 0, [-180, 180], [-180, 180])(0.3))
    const rotMaxB = formatEndpoint(remapped(-1, 0, [-180, 180], [-180, 180])(0.8))
    assert.ok(
        lineWith(nestedRot.source, 'meshRender').includes(`rotation: vec3(0, osc(min: osc(min: ${rotMinA}, max: ${rotMaxA}), max: ${rotMaxB}), 0)`),
        nestedRot.source
    )
    assert.equal(migrate(nestedRot.source).source, nestedRot.source)

    // Coexists cleanly with an orthographic landscape renderer (height stays 2, viewScale goes into zoom,
    // and mesh composes 10 units in front of the existing on-axis camera).
    const withOrtho = migrate('search synth, synth3d, render\nheightmap3d(heightTex: solid()).renderLandscape3d(viewMode: ortho).write(o1)\nmeshLoader().meshRender(viewScale: 1.5).write(o0)\nrender(o0)')
    assert.equal(lineWith(withOrtho.source, 'camera('), CAMERA)
    assert.match(lineWith(withOrtho.source, 'meshRender'), /translation: vec3\(0, 0, -8\), zoom: 1\.5\)/)
    assert.ok(withOrtho.report.some(e => e.renderer === 'render/meshRender' && e.input === 'translation' && e.value === 'vec3(0, 0, -8)'))
    assert.equal(migrate(withOrtho.source).source, withOrtho.source)

    // Existing on-axis camera from pointsRender(viewMode: ortho) + meshRender(offsetZ: 3, viewScale: 2)
    // composes the mesh 10 units in front of the camera (z = -8) instead of clipping behind it, and reports the conversion.
    const behindOnAxis = migrate('search synth, points, render\nsolid().pointsEmit().pointsRender(viewMode: ortho).write(o0)\nmeshLoader().meshRender(offsetZ: 3, viewScale: 2).write(o1)\nrender(o1)')
    assert.equal(lineWith(behindOnAxis.source, 'camera('), CAMERA)
    assert.match(lineWith(behindOnAxis.source, 'meshRender'), /offset: vec3\(0, 0, 3\), rotation: vec3\(0, 0, 0\), translation: vec3\(0, 0, -8\), zoom: 2\)/)
    assert.ok(behindOnAxis.report.some(e => e.renderer === 'render/meshRender' && e.input === 'translation' && e.value === 'vec3(0, 0, -8)'))
    assert.equal(migrate(behindOnAxis.source).source, behindOnAxis.source)

    // Shaders 1 pragma skips revision 5 cleanly.
    const legacy = 'search render\nshaders 1\nmeshLoader().meshRender(rotateX: 40).write(o0)\nrender(o0)'
    assert.equal(migrate(legacy).source, legacy)
    assert.equal(migrate(legacy).changed, false)
})

test('revision 5 fails meshRender migration under M3 when another renderer in the program needs perspective', () => {
    const conflicts = [
        ['scene()', 'search synth, render\nscene(mesh("box")).write(o1)\nmeshLoader().meshRender(rotateX: 20).write(o0)\nrender(o0)', 'scene'],
        ['renderLit3d', 'search synth3d, render\nnoise3d().renderLit3d().write(o1)\nmeshLoader().meshRender(rotateX: 20).write(o0)\nrender(o0)', 'render/renderLit3d'],
        ['perspective renderLandscape3d', 'search synth, synth3d, render\nheightmap3d(heightTex: solid()).renderLandscape3d(viewMode: perspective).write(o1)\nmeshLoader().meshRender(rotateX: 20).write(o0)\nrender(o0)', 'render/renderLandscape3d'],
        ['perspective pointsRender', 'search synth, render\nsolid().pointsRender(viewMode: perspective).write(o1)\nmeshLoader().meshRender(rotateX: 20).write(o0)\nrender(o0)', 'render/pointsRender'],
        ['bound pointsBillboardRender reaching perspective', 'search synth, render\nsolid().pointsBillboardRender(viewMode: osc(min: 0.5, max: 1)).write(o1)\nmeshLoader().meshRender(rotateX: 20).write(o0)\nrender(o0)', 'render/pointsBillboardRender'],
        ['perspective renderer inside a part body', 'search synth3d, render\npart p {\n  .renderLit3d()\n}\nmeshLoader().meshRender(rotateX: 20).write(o0)\nrender(o0)', 'render/renderLit3d']
    ]
    for (const [label, src, expectedConflict] of conflicts) {
        const res = migrate(src)
        assert.equal(res.source, src, `${label}: original program must be preserved byte-for-byte`)
        assert.equal(res.changed, false, `${label}: changed must be false`)
        assert.deepEqual(res.revision, { from: 0, to: 0 }, `${label}: revision must not advance`)
        const failed = res.report.find(e => e.kind === 'failed')
        assert.ok(failed, `${label}: report must include an M3 failure entry`)
        assert.equal(failed.renderer, 'render/meshRender', `${label}: failure names render/meshRender`)
        assert.equal(failed.value, expectedConflict, `${label}: failure names ${expectedConflict}`)
    }
})

// ---------------------------------------------- Revision 6: classic noise merge

test('revision 6 merges classicNoisedeck/noise into synth/noise and leaves synth/noise untouched', () => {
    // Shared name: synth first in search keeps synth/noise untouched.
    const coreOnly = 'search synth, classicNoisedeck, filter\nnoise(scaleX: 50, scaleY: 50, colorMode: rgb).write(o0)\nrender(o0)'
    const coreRes = migrate(coreOnly)
    assert.equal(
        coreRes.source,
        `search synth, classicNoisedeck, filter\nmigration ${MIGRATION_REVISION}\nnoise(scaleX: 50, scaleY: 50, colorMode: rgb).write(o0)\nrender(o0)`
    )
    assert.deepEqual(coreRes.report, [])

    // Classic first in search: omitted colorMode becomes explicit hsv, xScale/yScale rename, fractional speed rounds.
    const classicSearch = 'search classicNoisedeck, synth, filter\nnoise(xScale: 40, yScale: 60, speed: 64.75, ridges: true).write(o0)\nrender(o0)'
    const classicRes = migrate(classicSearch)
    assert.equal(
        classicRes.source,
        `search classicNoisedeck, synth, filter\nmigration ${MIGRATION_REVISION}\nnoise(scaleX: 40, scaleY: 60, speed: 65, ridges: true, colorMode: hsv).write(o0)\nrender(o0)`
    )
    assert.equal(migrate(classicRes.source).changed, false)
    assert.ok(classicRes.report.some(e => e.kind === 'mergeEffect' && e.from === 'classicNoisedeck.noise' && e.to === 'synth.noise'))
    assert.ok(classicRes.report.some(e => e.kind === 'renameParam' && e.from === 'xScale' && e.to === 'scaleX'))
    assert.ok(classicRes.report.some(e => e.kind === 'renameParam' && e.from === 'yScale' && e.to === 'scaleY'))
    assert.ok(classicRes.report.some(e => e.kind === 'discreteInt' && e.param === 'speed' && e.from === 64.75 && e.to === 65))

    // Explicit from(classicNoisedeck, noise(...)) migrates even when synth precedes classicNoisedeck.
    const explicitFrom = 'search synth, filter, classicNoisedeck\nfrom(classicNoisedeck, noise(xScale: 20, yScale: 30, refractMode: topology, refractAmt: 35, kaleido: 6, metric: 2, colorMode: palette, palette: afterimage, rotatePalette: 12.6, repeatPalette: 3)).write(o0)\nrender(o0)'
    const fromRes = migrate(explicitFrom)
    assert.equal(
        fromRes.source,
        `search synth, filter, classicNoisedeck\nmigration ${MIGRATION_REVISION}\nfrom(synth, noise(scaleX: 20, scaleY: 30, colorMode: mono)).refract(amount: 35).kaleido(sides: 6, metric: hexagon, speed: 0).palette(index: afterimage, rotation: fwd, offset: 13, repeat: 3).write(o0)\nrender(o0)`
    )
    assert.equal(migrate(fromRes.source).changed, false)

    // Without synth or filter in search, wraps noise in from(synth, ...) and chained steps in .from(filter, ...).
    const bareClassic = 'search classicNoisedeck\nnoise(refractAmt: 25, kaleido: 4, colorMode: 4).write(o0)\nrender(o0)'
    const bareRes = migrate(bareClassic)
    assert.equal(
        bareRes.source,
        `search classicNoisedeck\nmigration ${MIGRATION_REVISION}\nfrom(synth, noise(colorMode: mono)).from(filter, refract(amount: 25)).from(filter, kaleido(sides: 4, speed: 0)).from(filter, palette(index: fiveG, rotation: fwd)).write(o0)\nrender(o0)`
    )

    // Off values (refractAmt: 0, kaleido: 1) emit no chained filters; legacy colorMode: 5 maps to hsv with doubled hueRotation (358 when omitted) and no ridges.
    const offAndLegacy5 = 'search classicNoisedeck, synth, filter\nnoise(palette: seventiesShirt, refractAmt: 0, kaleido: 1, colorMode: 5).write(o0)\nrender(o0)'
    const legacy5Res = migrate(offAndLegacy5)
    assert.equal(
        legacy5Res.source,
        `search classicNoisedeck, synth, filter\nmigration ${MIGRATION_REVISION}\nnoise(colorMode: hsv, hueRotation: 358).write(o0)\nrender(o0)`
    )
    assert.ok(legacy5Res.report.some(e => e.kind === 'colorMode' && e.from === '5' && e.to === 'hsv' && e.note.includes('358') && e.note.includes('ridges removed')))
    assert.equal(migrate(legacy5Res.source).changed, false)

    // Legacy colorMode: 5 doubles literal hueRotation mod 360 and removes ridges.
    const legacy5Cases = [
        [
            'omitted hueRotation with ridges: true',
            'search classicNoisedeck, synth, filter\nnoise(type: 1, octaves: 1, colorMode: 5, ridges: true).write(o0)\nrender(o0)',
            `search classicNoisedeck, synth, filter\nmigration ${MIGRATION_REVISION}\nnoise(type: 1, octaves: 1, colorMode: hsv, hueRotation: 358).write(o0)\nrender(o0)`,
        ],
        [
            'literal hueRotation: 25 with ridges: true',
            'search classicNoisedeck, synth, filter\nnoise(type: 1, octaves: 1, colorMode: 5, hueRotation: 25, ridges: true).write(o0)\nrender(o0)',
            `search classicNoisedeck, synth, filter\nmigration ${MIGRATION_REVISION}\nnoise(type: 1, octaves: 1, colorMode: hsv, hueRotation: 50).write(o0)\nrender(o0)`,
        ],
        [
            'literal hueRotation: 179',
            'search classicNoisedeck, synth, filter\nnoise(type: 1, octaves: 1, colorMode: 5, hueRotation: 179).write(o0)\nrender(o0)',
            `search classicNoisedeck, synth, filter\nmigration ${MIGRATION_REVISION}\nnoise(type: 1, octaves: 1, colorMode: hsv, hueRotation: 358).write(o0)\nrender(o0)`,
        ],
        [
            'literal hueRotation wrap mod 360 (200 -> 40)',
            'search classicNoisedeck, synth, filter\nnoise(type: 1, octaves: 1, colorMode: 5, hueRotation: 200).write(o0)\nrender(o0)',
            `search classicNoisedeck, synth, filter\nmigration ${MIGRATION_REVISION}\nnoise(type: 1, octaves: 1, colorMode: hsv, hueRotation: 40).write(o0)\nrender(o0)`,
        ],
        [
            'literal hueRotation: 180 -> 0',
            'search classicNoisedeck, synth, filter\nnoise(type: 1, octaves: 1, colorMode: 5, hueRotation: 180).write(o0)\nrender(o0)',
            `search classicNoisedeck, synth, filter\nmigration ${MIGRATION_REVISION}\nnoise(type: 1, octaves: 1, colorMode: hsv, hueRotation: 0).write(o0)\nrender(o0)`,
        ],
        [
            'fractional literal hueRotation: 25.5 -> 51',
            'search classicNoisedeck, synth, filter\nnoise(type: 1, octaves: 1, colorMode: 5, hueRotation: 25.5).write(o0)\nrender(o0)',
            `search classicNoisedeck, synth, filter\nmigration ${MIGRATION_REVISION}\nnoise(type: 1, octaves: 1, colorMode: hsv, hueRotation: 51).write(o0)\nrender(o0)`,
        ],
        [
            'out-of-range hueRotation clamped to classic [0, 360] before doubling (-10 -> 0)',
            'search classicNoisedeck, synth, filter\nnoise(type: 1, octaves: 1, colorMode: 5, hueRotation: -10).write(o0)\nrender(o0)',
            `search classicNoisedeck, synth, filter\nmigration ${MIGRATION_REVISION}\nnoise(type: 1, octaves: 1, colorMode: hsv, hueRotation: 0).write(o0)\nrender(o0)`,
        ],
        [
            'out-of-range hueRotation clamped to classic [0, 360] before doubling (500 -> 0)',
            'search classicNoisedeck, synth, filter\nnoise(type: 1, octaves: 1, colorMode: 5, hueRotation: 500).write(o0)\nrender(o0)',
            `search classicNoisedeck, synth, filter\nmigration ${MIGRATION_REVISION}\nnoise(type: 1, octaves: 1, colorMode: hsv, hueRotation: 0).write(o0)\nrender(o0)`,
        ],
        [
            'small decimal hueRotation writes parseable non-exponent decimal (0.0000001 -> 0.0000002)',
            'search classicNoisedeck, synth, filter\nnoise(type: 1, octaves: 1, colorMode: 5, hueRotation: 0.0000001).write(o0)\nrender(o0)',
            `search classicNoisedeck, synth, filter\nmigration ${MIGRATION_REVISION}\nnoise(type: 1, octaves: 1, colorMode: hsv, hueRotation: 0.0000002).write(o0)\nrender(o0)`,
        ],
        [
            'wrapped small decimal hueRotation writes parseable non-exponent decimal (180.0000001 -> 0.0000002)',
            'search classicNoisedeck, synth, filter\nnoise(type: 1, octaves: 1, colorMode: 5, hueRotation: 180.0000001).write(o0)\nrender(o0)',
            `search classicNoisedeck, synth, filter\nmigration ${MIGRATION_REVISION}\nnoise(type: 1, octaves: 1, colorMode: hsv, hueRotation: 0.0000002).write(o0)\nrender(o0)`,
        ],
    ]
    for (const [label, src, expected] of legacy5Cases) {
        const res = migrate(src)
        assert.equal(res.source, expected, `${label}: unexpected migrated source`)
        assert.doesNotThrow(() => parse(lex(res.source)), `${label}: migrated output must parse`)
        assert.equal(migrate(res.source).changed, false, `${label}: migration must be idempotent`)
    }

    // Bound refractAmt and bound speed survive migration cleanly.
    const bound = 'search synth, filter, classicNoisedeck\nlet o = osc(type: oscKind.noise, max: 0.3)\nlet a = audio(band: 1, min: 9.5, max: 32.3)\nfrom(classicNoisedeck, noise(refractAmt: o, speed: a, colorMode: srgb)).write(o0)\nrender(o0)'
    const boundRes = migrate(bound)
    assert.equal(
        boundRes.source,
        `search synth, filter, classicNoisedeck\nmigration ${MIGRATION_REVISION}\nlet o = osc(type: noise, max: 0.3)\nlet a = audio(band: 1, min: 9.5, max: 32.3)\nfrom(synth, noise(speed: a, colorMode: srgb)).refract(amount: o).write(o0)\nrender(o0)`
    )

    // Repeated classic calls and mixed classic + core noise calls in one program migrate independently.
    const mixed = 'search synth, filter, classicNoisedeck\nfrom(classicNoisedeck, noise(xScale: 10, yScale: 20)).write(o0)\nnoise(scaleX: 30, scaleY: 40, colorMode: rgb).write(o1)\nfrom(classicNoisedeck, noise(refractAmt: 20, kaleido: 4)).write(o2)\nrender(o0)'
    const mixedRes = migrate(mixed)
    assert.equal(
        mixedRes.source,
        `search synth, filter, classicNoisedeck\nmigration ${MIGRATION_REVISION}\nfrom(synth, noise(scaleX: 10, scaleY: 20, colorMode: hsv)).write(o0)\nnoise(scaleX: 30, scaleY: 40, colorMode: rgb).write(o1)\nfrom(synth, noise(colorMode: hsv)).refract(amount: 20).kaleido(sides: 4, speed: 0).write(o2)\nrender(o0)`
    )
    assert.equal(migrate(mixedRes.source).changed, false)

    // shaders 1 pragma skips revision 6.
    const pragma1 = 'search classicNoisedeck\nshaders 1\nnoise(xScale: 50).write(o0)\nrender(o0)'
    assert.equal(migrate(pragma1).changed, false)
    assert.equal(migrate(pragma1).source, pragma1)
})

test('revision 6 fails classicNoisedeck/noise migration under M3 for unsupported dynamic colorMode or palette overrides', () => {
    const unsupported = [
        ['dynamic colorMode', 'search classicNoisedeck, synth, filter\nnoise(colorMode: pick(mono, palette)).write(o0)\nrender(o0)', 'colorMode'],
        ['non-default paletteMode', 'search classicNoisedeck, synth, filter\nnoise(colorMode: palette, paletteMode: 1).write(o0)\nrender(o0)', 'paletteMode'],
        ['explicit paletteOffset', 'search classicNoisedeck, synth, filter\nnoise(colorMode: palette, paletteOffset: [0.5, 0.5, 0.5]).write(o0)\nrender(o0)', 'paletteOffset'],
        ['out-of-range numeric palette', 'search classicNoisedeck, synth, filter\nnoise(colorMode: 4, palette: 999).write(o0)\nrender(o0)', 'palette'],
        ['colorMode 5 with non-literal hueRotation (osc)', 'search classicNoisedeck, synth, filter\nlet o = osc(type: oscKind.sine, min: 0, max: 360)\nnoise(type: 1, octaves: 1, colorMode: 5, hueRotation: o).write(o0)\nrender(o0)', 'hueRotation'],
        ['colorMode linearRgb with omitted hueRotation', 'search classicNoisedeck, synth, filter\nnoise(type: linear, octaves: 1, ridges: false, colorMode: linearRgb).write(o0)\nrender(o0)', 'colorMode'],
        ['colorMode linearRgb with literal hueRotation', 'search classicNoisedeck, synth, filter\nnoise(type: linear, octaves: 1, ridges: false, colorMode: linearRgb, hueRotation: 40).write(o0)\nrender(o0)', 'colorMode'],
        ['colorMode 1 with non-literal hueRotation', 'search classicNoisedeck, synth, filter\nlet o = osc(type: oscKind.sine, min: 0, max: 360)\nnoise(type: linear, octaves: 1, colorMode: 1, hueRotation: o).write(o0)\nrender(o0)', 'colorMode'],
    ]
    for (const [label, src, expectedInput] of unsupported) {
        const res = migrate(src)
        assert.equal(res.source, src, `${label}: original program must be preserved`)
        assert.equal(res.changed, false, `${label}: changed must be false`)
        assert.deepEqual(res.revision, { from: 0, to: 0 }, `${label}: revision must not advance`)
        const failed = res.report.find(e => e.kind === 'failed')
        assert.ok(failed, `${label}: report must include an M3 failure`)
        assert.equal(failed.effect, 'classicNoisedeck/noise')
        assert.equal(failed.input, expectedInput)
    }
})

// ----------------------------------------- Revision 7: retired classic effects

test('revision 7 gives each retired classicNoisedeck effect the shaders 1 pragma with no other rewrites', () => {
    const cases = [
        [
            'classicNoisedeck/caustic',
            'search classicNoisedeck\ncaustic().write(o0)\nrender(o0)',
        ],
        [
            'classicNoisedeck/moodscape',
            'search classicNoisedeck\nmoodscape().write(o0)\nrender(o0)',
        ],
        [
            'classicNoisedeck/noise3d',
            'search classicNoisedeck, synth3d\nnoise3d(seed: 1).write(o0)\nrender(o0)',
        ],
        [
            'classicNoisedeck/splat',
            'search synth, classicNoisedeck\nnoise(seed: 1, scaleX: 50, scaleY: 50).splat().write(o0)\nrender(o0)',
        ],
    ]

    for (const [effectId, src] of cases) {
        const res = migrate(src)
        const expected = src.replace(/^(search[^\n]*\n)/, '$1shaders 1\n')
        assert.equal(res.source, expected, `${effectId}: must insert shaders 1 after search and change nothing else`)
        assert.equal(res.changed, true, `${effectId}: changed must be true`)
        assert.deepEqual(res.revision, { from: 0, to: 0 }, `${effectId}: revision stays 0 when pragma is added`)
        assert.doesNotMatch(res.source, /^\s*migration\s+\d/m, `${effectId}: must not write migration directive`)
        assert.ok(
            res.report.some(e => e.kind === 'pragma' && e.version === '1' && e.effect === effectId),
            `${effectId}: report must name retired effect`,
        )
        const again = migrate(res.source)
        assert.equal(again.changed, false, `${effectId}: second migrate() must be a no-op`)
        assert.equal(again.source, res.source)
    }

    // Pragma-first: even when a program also has 3D camera, moved effects, discrete float ints,
    // renamed input textures, and classicNoisedeck/noise, NO other rule runs.
    const combined = [
        'search classicNoisedeck, synth, render, mixer',
        'noise(xScale: 10, yScale: 20, speed: 1.6).kaleido(sides: 6).splat().write(o1)',
        'noise().pointsRender(viewMode: perspective, rotateX: 1, posX: 4).blendMode(tex: read(o1)).write(o0)',
        'render(o0)',
    ].join('\n')
    const combinedRes = migrate(combined)
    assert.equal(
        combinedRes.source,
        combined.replace(/^(search[^\n]*\n)/, '$1shaders 1\n'),
        'pragma-first must apply no camera, move, int, inputTexture, or merge rules',
    )
    assert.equal(combinedRes.changed, true)
    assert.deepEqual(combinedRes.revision, { from: 0, to: 0 })

    // A program calling two retired effects receives one shaders 1 line and both effects in the report.
    const twoRetired = [
        'search classicNoisedeck, synth',
        'caustic().write(o1)',
        'noise3d(seed: 2).splat().write(o0)',
        'render(o0)',
    ].join('\n')
    const twoRes = migrate(twoRetired)
    assert.equal(twoRes.source, twoRetired.replace(/^(search[^\n]*\n)/, '$1shaders 1\n'))
    assert.equal(twoRes.source.match(/^shaders 1$/gm)?.length, 1, 'exactly one shaders 1 directive')
    const reportedEffects = new Set(twoRes.report.filter(e => e.kind === 'pragma').map(e => e.effect))
    assert.deepEqual(
        [...reportedEffects].sort(),
        ['classicNoisedeck/caustic', 'classicNoisedeck/noise3d', 'classicNoisedeck/splat'],
    )
})

test('revision 7 keeps synth3d/noise3d on 2.x and catches from(classicNoisedeck, noise3d())', () => {
    // synth3d first in search resolves bare noise3d() to synth3d/noise3d (NOT retired).
    const core3d = 'search synth3d, classicNoisedeck, render\nnoise3d(seed: 1).render3d().write(o0)\nrender(o0)'
    const coreRes = migrate(core3d)
    assert.equal(coreRes.changed, true)
    assert.equal(coreRes.revision.to, MIGRATION_REVISION)
    assert.doesNotMatch(coreRes.source, /^shaders 1$/m)
    assert.match(coreRes.source, new RegExp(`^migration ${MIGRATION_REVISION}$`, 'm'))

    // Explicit from(synth3d, noise3d()) even when classicNoisedeck is first in search stays on 2.x.
    const explicitCore = 'search classicNoisedeck, synth3d, render\nfrom(synth3d, noise3d(seed: 1)).render3d().write(o0)\nrender(o0)'
    const explicitCoreRes = migrate(explicitCore)
    assert.equal(explicitCoreRes.revision.to, MIGRATION_REVISION)
    assert.doesNotMatch(explicitCoreRes.source, /^shaders 1$/m)

    // Explicit from(classicNoisedeck, noise3d()) even when synth3d is first in search gets shaders 1.
    const explicitClassic = 'search synth3d, render\nfrom(classicNoisedeck, noise3d(seed: 1)).write(o0)\nrender(o0)'
    const explicitClassicRes = migrate(explicitClassic)
    assert.equal(explicitClassicRes.source, explicitClassic.replace(/^(search[^\n]*\n)/, '$1shaders 1\n'))
    assert.deepEqual(explicitClassicRes.revision, { from: 0, to: 0 })
    assert.ok(explicitClassicRes.report.some(e => e.kind === 'pragma' && e.effect === 'classicNoisedeck/noise3d'))
})

test('revision 7 fails migration under M3 when a program with an earlier 2.x migration marker calls a retired effect', () => {
    const cases = [
        ['classicNoisedeck/caustic', 'search classicNoisedeck\nmigration 1\ncaustic().write(o0)\nrender(o0)', 1],
        ['classicNoisedeck/moodscape', 'search classicNoisedeck\nmigration 3\nmoodscape().write(o0)\nrender(o0)', 3],
        ['classicNoisedeck/noise3d', 'search classicNoisedeck\nmigration 5\nnoise3d().write(o0)\nrender(o0)', 5],
        ['classicNoisedeck/splat', 'search synth, classicNoisedeck\nmigration 6\nnoise().splat().write(o0)\nrender(o0)', 6],
    ]
    for (const [effectId, src, rev] of cases) {
        const res = migrate(src)
        assert.equal(res.source, src, `${effectId}: original program must be preserved verbatim`)
        assert.equal(res.changed, false, `${effectId}: changed must be false`)
        assert.deepEqual(res.revision, { from: rev, to: rev }, `${effectId}: revision must not advance`)
        assert.doesNotMatch(res.source, /^shaders 1$/m, `${effectId}: must not add shaders 1`)
        const failed = res.report.find(e => e.kind === 'failed')
        assert.ok(failed, `${effectId}: report must include an M3 failure entry`)
        assert.equal(failed.effect, effectId, `${effectId}: failure entry must name the retired effect`)
    }
})

test('revision 7 inserts shaders 1 in the header even when search and body share a line, preserving bytes and idempotency', () => {
    const cases = [
        [
            'single-line semicolon body',
            'search classicNoisedeck; caustic().write(o0); render(o0)',
            'search classicNoisedeck; shaders 1; caustic().write(o0); render(o0)',
        ],
        [
            'same-line first statement with later newline',
            'search classicNoisedeck; caustic().write(o0)\nrender(o0)',
            'search classicNoisedeck; shaders 1; caustic().write(o0)\nrender(o0)',
        ],
        [
            'inline comment before semicolon on same line',
            'search classicNoisedeck /* hdr */; moodscape().write(o0); render(o0)',
            'search classicNoisedeck /* hdr */; shaders 1; moodscape().write(o0); render(o0)',
        ],
        [
            'multiline block comment before semicolon and body',
            'search classicNoisedeck /* line1\nline2 */; caustic().write(o0); render(o0)',
            'search classicNoisedeck /* line1\nline2 */; shaders 1; caustic().write(o0); render(o0)',
        ],
        [
            'inline comment after semicolon on same line',
            'search classicNoisedeck; /* body */ noise3d().write(o0); render(o0)',
            'search classicNoisedeck; shaders 1; /* body */ noise3d().write(o0); render(o0)',
        ],
        [
            'same-line seed directive before retired call',
            'search classicNoisedeck; seed 5; caustic().write(o0); render(o0)',
            'search classicNoisedeck; shaders 1; seed 5; caustic().write(o0); render(o0)',
        ],
        [
            'same-line body without semicolon',
            'search classicNoisedeck caustic().write(o0)\nrender(o0)',
            'search classicNoisedeck\nshaders 1\n caustic().write(o0)\nrender(o0)',
        ],
        [
            'multiline with trailing line comment on search',
            'search classicNoisedeck // keep\ncaustic().write(o0)\nrender(o0)',
            'search classicNoisedeck // keep\nshaders 1\ncaustic().write(o0)\nrender(o0)',
        ],
    ]
    for (const [label, src, expected] of cases) {
        assert.doesNotThrow(() => parse(lex(src)), `${label}: original input must parse`)
        const res = migrate(src)
        assert.equal(res.changed, true, `${label}: migrate() must insert shaders 1`)
        assert.equal(res.report.some(e => e.kind === 'failed'), false, `${label}: migrate() must not record a failure`)
        assert.deepEqual(res.revision, { from: 0, to: 0 }, `${label}: revision stays 0`)
        assert.equal(res.source, expected, `${label}: exact header insertion preserving all original bytes`)
        const ast = parse(lex(res.source))
        assert.equal(ast.shaders?.value, '1', `${label}: migrated source must parse with shaders 1`)
        assert.equal(engineIndex.extractShadersPragma(res.source), '1', `${label}: extractShadersPragma must return '1'`)
        const again = migrate(res.source)
        assert.equal(again.changed, false, `${label}: second migrate() must be idempotent`)
        assert.equal(again.source, res.source, `${label}: second migrate() must preserve source verbatim`)
    }
})

// ---------------------------------------------- Revision 8: classic shapes merge

test('revision 7 pragma-first still short-circuits ahead of revision 8 classic shapes merge', () => {
    const src = 'search classicNoisedeck, synth, filter\nshapes(speedA: 50.4).splat().write(o0)\nrender(o0)'
    const res = migrate(src)
    assert.equal(res.changed, true)
    assert.deepEqual(res.revision, { from: 0, to: 0 })
    assert.equal(res.source, 'search classicNoisedeck, synth, filter\nshaders 1\nshapes(speedA: 50.4).splat().write(o0)\nrender(o0)')
    assert.doesNotMatch(res.source, /^\s*migration\s+\d/m)
})

test('revision 8 merges classicNoisedeck/shapes into synth/shape + filter/palette', () => {
    // Omitted palette defaults to sulphur (46) and omitted cyclePalette defaults to rotation: fwd.
    const defaultCall = 'search synth, filter, classicNoisedeck\nshapes().write(o0)\nrender(o0)'
    const defaultRes = migrate(defaultCall)
    assert.equal(
        defaultRes.source,
        `search synth, filter, classicNoisedeck\nmigration ${MIGRATION_REVISION}\nshape().palette(index: sulphur, rotation: fwd).write(o0)\nrender(o0)`
    )
    assert.equal(migrate(defaultRes.source).changed, false)
    assert.ok(defaultRes.report.some(e => e.kind === 'mergeEffect' && e.from === 'classicNoisedeck.shapes' && e.to === 'synth.shape'))

    // Explicit palette: none or 0 skips chaining filter/palette.
    for (const noneVal of ['none', '0']) {
        const src = `search synth, filter, classicNoisedeck\nshapes(loopAOffset: hexagon, palette: ${noneVal}, cyclePalette: 0).write(o0)\nrender(o0)`
        const res = migrate(src)
        assert.equal(
            res.source,
            `search synth, filter, classicNoisedeck\nmigration ${MIGRATION_REVISION}\nshape(loopAOffset: hexagon).write(o0)\nrender(o0)`
        )
        assert.equal(migrate(res.source).changed, false)
    }

    // Core params preserve names, fractional speedA/speedB/rotatePalette/repeatPalette round, cyclePalette maps.
    const full = 'search synth, filter, classicNoisedeck\nshapes(loopAOffset: square, loopBOffset: diamond, loopAScale: 25, loopBScale: 40, speedA: 50.4, speedB: -24.6, seed: 3, wrap: false, palette: 32, cyclePalette: -1, rotatePalette: 15.6, repeatPalette: 2.2).write(o0)\nrender(o0)'
    const fullRes = migrate(full)
    assert.equal(
        fullRes.source,
        `search synth, filter, classicNoisedeck\nmigration ${MIGRATION_REVISION}\nshape(loopAOffset: square, loopBOffset: diamond, loopAScale: 25, loopBScale: 40, speedA: 50, speedB: -25, seed: 3, wrap: false).palette(index: netOfGems, rotation: back, offset: 16, repeat: 2).write(o0)\nrender(o0)`
    )
    assert.ok(fullRes.report.some(e => e.kind === 'discreteInt' && e.effect === 'synth.shape' && e.param === 'speedA' && e.from === 50.4 && e.to === 50))
    assert.ok(fullRes.report.some(e => e.kind === 'discreteInt' && e.effect === 'synth.shape' && e.param === 'speedB' && e.from === -24.6 && e.to === -25))
    assert.equal(migrate(fullRes.source).changed, false)

    // Explicit from(classicNoisedeck, shapes(...)) without synth/filter in search uses explicit from(...) steps.
    const bareClassic = 'search classicNoisedeck\nshapes(loopAOffset: noiseBSpline3x3, loopBOffset: noiseSine).write(o0)\nrender(o0)'
    const bareRes = migrate(bareClassic)
    assert.equal(
        bareRes.source,
        `search classicNoisedeck\nmigration ${MIGRATION_REVISION}\nfrom(synth, shape(loopAOffset: noiseBSpline3x3, loopBOffset: noiseSine)).from(filter, palette(index: sulphur, rotation: fwd)).write(o0)\nrender(o0)`
    )
    assert.equal(migrate(bareRes.source).changed, false)

    const explicitFrom = 'search synth, filter\nfrom(classicNoisedeck, shapes(speedA: 10, cyclePalette: off, palette: grayscale)).write(o0)\nrender(o0)'
    const explicitRes = migrate(explicitFrom)
    assert.equal(
        explicitRes.source,
        `search synth, filter\nmigration ${MIGRATION_REVISION}\nfrom(synth, shape(speedA: 10)).palette(index: grayscale, rotation: none).write(o0)\nrender(o0)`
    )
    assert.equal(migrate(explicitRes.source).changed, false)

    // Bound speedA/speedB and dynamic palette survive cleanly; local let shapes shadows bare call.
    const bound = 'search synth, filter, classicNoisedeck\nlet s = osc(min: 0.2, max: 0.8)\nshapes(speedA: s, speedB: s, palette: barstow, cyclePalette: 0, _id: "sh1").write(o0)\nrender(o0)'
    const boundRes = migrate(bound)
    assert.equal(
        boundRes.source,
        `search synth, filter, classicNoisedeck\nmigration ${MIGRATION_REVISION}\nlet s = osc(min: 0.2, max: 0.8)\nshape(speedA: s, speedB: s, _id: "sh1").palette(index: barstow, rotation: none).write(o0)\nrender(o0)`
    )

    const shadowed = 'search classicNoisedeck, synth\nlet shapes = solid()\nshapes().write(o0)\nrender(o0)'
    const shadowedRes = migrate(shadowed)
    assert.equal(
        shadowedRes.source,
        `search classicNoisedeck, synth\nmigration ${MIGRATION_REVISION}\nlet shapes = solid()\nshapes().write(o0)\nrender(o0)`
    )
    assert.deepEqual(shadowedRes.report, [])

    // Existing synth/shape is untouched; shaders 1 pragma skips revision 8.
    const coreShape = 'search synth, filter\nshape(speedA: 20, speedB: -10).write(o0)\nrender(o0)'
    assert.equal(migrate(coreShape).source, `search synth, filter\nmigration ${MIGRATION_REVISION}\nshape(speedA: 20, speedB: -10).write(o0)\nrender(o0)`)

    const pragma1 = 'search classicNoisedeck\nshaders 1\nshapes(speedA: 50.5).write(o0)\nrender(o0)'
    assert.equal(migrate(pragma1).changed, false)
    assert.equal(migrate(pragma1).source, pragma1)
})

test('revision 8 fails classicNoisedeck/shapes migration under M3 for unsupported palette overrides or invalid ints', () => {
    const unsupported = [
        ['non-default paletteMode', 'search classicNoisedeck, synth, filter\nshapes(paletteMode: 1).write(o0)\nrender(o0)', 'paletteMode'],
        ['explicit paletteOffset', 'search classicNoisedeck, synth, filter\nshapes(paletteOffset: [0.5, 0.5, 0.5]).write(o0)\nrender(o0)', 'paletteOffset'],
        ['explicit paletteAmp', 'search classicNoisedeck, synth, filter\nshapes(paletteAmp: [0.5, 0.5, 0.5]).write(o0)\nrender(o0)', 'paletteAmp'],
        ['explicit paletteFreq', 'search classicNoisedeck, synth, filter\nshapes(paletteFreq: [1, 1, 1]).write(o0)\nrender(o0)', 'paletteFreq'],
        ['explicit palettePhase', 'search classicNoisedeck, synth, filter\nshapes(palettePhase: [0.3, 0.1, 0]).write(o0)\nrender(o0)', 'palettePhase'],
        ['out-of-range numeric palette', 'search classicNoisedeck, synth, filter\nshapes(palette: 999).write(o0)\nrender(o0)', 'palette'],
        ['out-of-precision speedA', 'search classicNoisedeck, synth, filter\nshapes(speedA: 20000000).write(o0)\nrender(o0)', 'speedA'],
        ['out-of-precision speedB', 'search classicNoisedeck, synth, filter\nshapes(speedB: -20000000).write(o0)\nrender(o0)', 'speedB']
    ]
    for (const [label, src, expectedInput] of unsupported) {
        const res = migrate(src)
        assert.equal(res.source, src, `${label}: original program must be preserved`)
        assert.equal(res.changed, false, `${label}: changed must be false`)
        assert.deepEqual(res.revision, { from: 0, to: 0 }, `${label}: revision must not advance`)
        const failed = res.report.find(e => e.kind === 'failed')
        assert.ok(failed, `${label}: report must include an M3 failure`)
        assert.equal(failed.effect, 'classicNoisedeck/shapes')
        assert.equal(failed.input, expectedInput)
    }
})

test('revision 9 merges classicNoisedeck/cellNoise into synth/cell with defaults, smooth->cellSmooth, invert/palette chains, and idempotency', () => {
    // Omitted smooth emits cellSmooth: 11; omitted colorMode stays mono with no chained filter.
    const defaultMono = 'search synth, filter, classicNoisedeck\ncellNoise(shape: hexagon, scale: 60).write(o0)\nrender(o0)'
    const monoRes = migrate(defaultMono)
    assert.equal(monoRes.changed, true)
    assert.equal(
        monoRes.source,
        `search synth, filter, classicNoisedeck\nmigration ${MIGRATION_REVISION}\ncell(shape: hexagon, scale: 60, cellSmooth: 11).write(o0)\nrender(o0)`
    )
    assert.equal(migrate(monoRes.source).changed, false)

    // colorMode: monoInverse (and numeric 1) chains .invert().
    const invSym = 'search synth, filter, classicNoisedeck\ncellNoise(smooth: 0, colorMode: monoInverse).write(o0)\nrender(o0)'
    const invRes = migrate(invSym)
    assert.equal(
        invRes.source,
        `search synth, filter, classicNoisedeck\nmigration ${MIGRATION_REVISION}\ncell(cellSmooth: 0).invert().write(o0)\nrender(o0)`
    )
    assert.equal(migrate(invRes.source).changed, false)

    const invNum = 'search classicNoisedeck\ncellNoise(colorMode: 1).write(o0)\nrender(o0)'
    assert.equal(
        migrate(invNum).source,
        `search classicNoisedeck\nmigration ${MIGRATION_REVISION}\nfrom(synth, cell(cellSmooth: 11)).from(filter, invert()).write(o0)\nrender(o0)`
    )

    // colorMode: palette with defaults emits netOfGems + rotation: fwd + cellSmooth: 11.
    const palDefault = 'search synth, filter, classicNoisedeck\ncellNoise(colorMode: palette).write(o0)\nrender(o0)'
    const palDefRes = migrate(palDefault)
    assert.equal(
        palDefRes.source,
        `search synth, filter, classicNoisedeck\nmigration ${MIGRATION_REVISION}\ncell(cellSmooth: 11).palette(index: netOfGems, rotation: fwd).write(o0)\nrender(o0)`
    )
    assert.equal(migrate(palDefRes.source).changed, false)

    // Full palette mapping, numeric palette index, F11 rounding for speed/seed/rotatePalette/repeatPalette, and explicit from().
    const palFull = 'search synth, filter\nfrom(classicNoisedeck, cellNoise(shape: diamond, smooth: 25, speed: 2.4, seed: 3.6, colorMode: 2, palette: 4, cyclePalette: backward, rotatePalette: 15.6, repeatPalette: 2.4)).write(o0)\nrender(o0)'
    const palFullRes = migrate(palFull)
    assert.equal(
        palFullRes.source,
        `search synth, filter\nmigration ${MIGRATION_REVISION}\nfrom(synth, cell(shape: diamond, cellSmooth: 25, speed: 2, seed: 4)).palette(index: barstow, rotation: back, offset: 16, repeat: 2).write(o0)\nrender(o0)`
    )
    assert.equal(migrate(palFullRes.source).changed, false)

    // Local let cellNoise shadows bare call; existing synth/cell is untouched; shaders 1 pragma skips revision 9.
    const shadowed = 'search classicNoisedeck, synth\nlet cellNoise = solid()\ncellNoise().write(o0)\nrender(o0)'
    assert.equal(
        migrate(shadowed).source,
        `search classicNoisedeck, synth\nmigration ${MIGRATION_REVISION}\nlet cellNoise = solid()\ncellNoise().write(o0)\nrender(o0)`
    )
    const coreCell = 'search synth, filter\ncell(scale: 40, cellSmooth: 0).write(o0)\nrender(o0)'
    assert.equal(migrate(coreCell).source, `search synth, filter\nmigration ${MIGRATION_REVISION}\ncell(scale: 40, cellSmooth: 0).write(o0)\nrender(o0)`)

    const pragma1 = 'search classicNoisedeck\nshaders 1\ncellNoise(colorMode: palette).write(o0)\nrender(o0)'
    assert.equal(migrate(pragma1).changed, false)
    assert.equal(migrate(pragma1).source, pragma1)
})

test('revision 9 fails classicNoisedeck/cellNoise migration under M3 for tex inputs, dynamic colorMode, or unsupported palette overrides', () => {
    const unsupported = [
        ['tex input', 'search classicNoisedeck, synth, filter\ncellNoise(tex: read(o1)).write(o0)\nrender(o0)', 'tex'],
        ['texInfluence input', 'search classicNoisedeck, synth, filter\ncellNoise(texInfluence: multiply).write(o0)\nrender(o0)', 'texInfluence'],
        ['texIntensity input', 'search classicNoisedeck, synth, filter\ncellNoise(texIntensity: 50).write(o0)\nrender(o0)', 'texIntensity'],
        ['dynamic colorMode', 'search classicNoisedeck, synth, filter\ncellNoise(colorMode: randInt(0, 2)).write(o0)\nrender(o0)', 'colorMode'],
        ['non-default paletteMode', 'search classicNoisedeck, synth, filter\ncellNoise(colorMode: palette, paletteMode: 1).write(o0)\nrender(o0)', 'paletteMode'],
        ['explicit paletteOffset', 'search classicNoisedeck, synth, filter\ncellNoise(colorMode: palette, paletteOffset: [0.5, 0.5, 0.5]).write(o0)\nrender(o0)', 'paletteOffset'],
        ['explicit paletteAmp', 'search classicNoisedeck, synth, filter\ncellNoise(colorMode: palette, paletteAmp: [0.5, 0.5, 0.5]).write(o0)\nrender(o0)', 'paletteAmp'],
        ['explicit paletteFreq', 'search classicNoisedeck, synth, filter\ncellNoise(colorMode: palette, paletteFreq: [1, 1, 1]).write(o0)\nrender(o0)', 'paletteFreq'],
        ['explicit palettePhase', 'search classicNoisedeck, synth, filter\ncellNoise(colorMode: palette, palettePhase: [0.3, 0.1, 0]).write(o0)\nrender(o0)', 'palettePhase'],
        ['out-of-range numeric palette', 'search classicNoisedeck, synth, filter\ncellNoise(colorMode: palette, palette: 999).write(o0)\nrender(o0)', 'palette'],
    ]
    for (const [label, src, expectedInput] of unsupported) {
        const res = migrate(src)
        assert.equal(res.source, src, `${label}: original program must be preserved`)
        assert.equal(res.changed, false, `${label}: changed must be false`)
        assert.deepEqual(res.revision, { from: 0, to: 0 }, `${label}: revision must not advance`)
        const failed = res.report.find(e => e.kind === 'failed')
        assert.ok(failed, `${label}: report must include an M3 failure`)
        assert.equal(failed.effect, 'classicNoisedeck/cellNoise')
        assert.equal(failed.input, expectedInput)
    }

    // Multiple tex inputs name every offending input in the report.
    const multiTex = 'search classicNoisedeck, synth, filter\ncellNoise(tex: read(o1), texInfluence: add, texIntensity: 40).write(o0)\nrender(o0)'
    const multiRes = migrate(multiTex)
    assert.equal(multiRes.changed, false)
    assert.deepEqual(
        multiRes.report.filter(e => e.kind === 'failed').map(e => e.input),
        ['tex', 'texInfluence', 'texIntensity']
    )
})

test('migrate succeeds on programs containing from(render, ...) as starter or chained step', () => {
    const chained = 'search synth\nfrom(classicNoisedeck, noise()).from(render, pointsEmit()).write(o0)\nrender(o0)'
    const chainedRes = migrate(chained)
    assert.equal(chainedRes.changed, true)
    assert.equal(
        chainedRes.source,
        `search synth\nmigration ${MIGRATION_REVISION}\nfrom(synth, noise(colorMode: hsv)).from(render, pointsEmit()).write(o0)\nrender(o0)`
    )
    assert.equal(migrate(chainedRes.source).changed, false)

    const starter = 'search synth\nfrom(render, meshLoader()).write(o0)\nrender(o0)'
    const starterRes = migrate(starter)
    assert.equal(
        starterRes.source,
        `search synth\nmigration ${MIGRATION_REVISION}\nfrom(render, meshLoader()).write(o0)\nrender(o0)`
    )
    assert.equal(migrate(starterRes.source).changed, false)
})

test('writeMigrationDirective and migrate handle single-line semicolon programs and multiline block comments', () => {
    const cases = [
        [
            'single-line semicolon program',
            'search synth; noise().write(o0); render(o0)',
            `search synth; migration ${MIGRATION_REVISION}; noise().write(o0); render(o0)`,
        ],
        [
            'same-line search and chain followed by newline',
            'search synth; noise().write(o0)\nrender(o0)',
            `search synth; migration ${MIGRATION_REVISION}; noise().write(o0)\nrender(o0)`,
        ],
        [
            'single-line semicolon program with gamut',
            'search synth; gamut p3; noise().write(o0); render(o0)',
            `search synth; migration ${MIGRATION_REVISION}; gamut p3; noise().write(o0); render(o0)`,
        ],
        [
            'multiline block comment spanning search newline',
            'search synth /* note\n*/ noise().write(o0)\nrender(o0)',
            `search synth\nmigration ${MIGRATION_REVISION}\n /* note\n*/ noise().write(o0)\nrender(o0)`,
        ],
        [
            'multiline block comment followed by semicolon',
            'search synth /* note\n*/; noise().write(o0)\nrender(o0)',
            `search synth /* note\n*/; migration ${MIGRATION_REVISION}; noise().write(o0)\nrender(o0)`,
        ],
    ]

    for (const [label, src, expected] of cases) {
        const direct = writeMigrationDirective(src, MIGRATION_REVISION)
        assert.equal(direct, expected, `${label}: writeMigrationDirective`)
        const astDirect = parse(lex(direct))
        assert.equal(astDirect.migration?.value, MIGRATION_REVISION, `${label}: direct parse`)

        const res = migrate(src)
        assert.equal(res.source, expected, `${label}: migrate`)
        const astMigrated = parse(lex(res.source))
        assert.equal(astMigrated.migration?.value, MIGRATION_REVISION, `${label}: migrated parse`)
        assert.equal(migrate(res.source).changed, false, `${label}: idempotent`)
    }

    // Single-line program with shaders 1 pragma anchors migration after shaders 1
    const withPragma = 'search synth; shaders 1; noise().write(o0); render(o0)'
    const pragmaDirect = writeMigrationDirective(withPragma, MIGRATION_REVISION)
    assert.equal(pragmaDirect, `search synth; shaders 1; migration ${MIGRATION_REVISION}; noise().write(o0); render(o0)`)
    const astPragma = parse(lex(pragmaDirect))
    assert.equal(astPragma.shaders?.value, '1')
    assert.equal(astPragma.migration?.value, MIGRATION_REVISION)

    // Multiline block comment with no trailing statements does not bury directive inside comment
    const commentOnly = 'search synth /* note\n*/'
    const commentOnlyOut = writeMigrationDirective(commentOnly, MIGRATION_REVISION)
    assert.equal(commentOnlyOut, `search synth\nmigration ${MIGRATION_REVISION}\n /* note\n*/`)
    assert.equal(parse(lex(commentOnlyOut)).migration?.value, MIGRATION_REVISION)

    // Existing inline // comment after search stays attached to search line
    const lineComment = 'search synth // keep on search line\nnoise().write(o0)\nrender(o0)'
    const lineCommentOut = writeMigrationDirective(lineComment, MIGRATION_REVISION)
    assert.equal(lineCommentOut, `search synth // keep on search line\nmigration ${MIGRATION_REVISION}\nnoise().write(o0)\nrender(o0)`)
    assert.equal(parse(lex(lineCommentOut)).migration?.value, MIGRATION_REVISION)
})

test('walkWithLets scopes block-local lets and evaluates statement-order and self-shadowing lets', () => {
    // 1. Block-local lets inside if / elif / else / maybe shadow calls inside their own block
    //    without leaking to sibling blocks or outer statements.
    const ifCaustic = migrate(
        'search classicNoisedeck, synth\nif (true) {\n  let caustic = solid()\n  caustic().write(o0)\n}\nrender(o0)'
    )
    assert.equal(
        ifCaustic.source,
        `search classicNoisedeck, synth\nmigration ${MIGRATION_REVISION}\nif (true) {\n  let caustic = solid()\n  caustic().write(o0)\n}\nrender(o0)`
    )
    assert.ok(!ifCaustic.source.includes('shaders 1'), 'if-local let caustic must not trigger shaders 1 pragma')

    const ifNoiseAndLeak = migrate(
        'search classicNoisedeck, synth\nif (true) {\n  let noise = solid()\n  noise().write(o0)\n} elif (false) {\n  noise(xScale: 50).write(o0)\n} else {\n  let noise = solid()\n  noise().write(o0)\n}\nnoise(xScale: 50).write(o1)\nrender(o1)'
    )
    assert.equal(
        ifNoiseAndLeak.source,
        `search classicNoisedeck, synth\nmigration ${MIGRATION_REVISION}\nif (true) {\n  let noise = solid()\n  noise().write(o0)\n} elif (false) {\n  noise(scaleX: 50, colorMode: hsv).write(o0)\n} else {\n  let noise = solid()\n  noise().write(o0)\n}\nnoise(scaleX: 50, colorMode: hsv).write(o1)\nrender(o1)`
    )

    const maybeShapesAndLeak = migrate(
        'search classicNoisedeck, synth\nmaybe (0.5) {\n  let shapes = solid()\n  shapes().write(o0)\n}\nshapes().write(o1)\nrender(o1)'
    )
    assert.ok(maybeShapesAndLeak.source.includes('  let shapes = solid()\n  shapes().write(o0)\n}'), maybeShapesAndLeak.source)
    assert.ok(maybeShapesAndLeak.source.includes('}\nshape().from('), maybeShapesAndLeak.source)

    // 2. Top-level and part-level lets do not hoist over earlier effect calls.
    const letAfterCall = migrate(
        'search classicNoisedeck\nnoise(xScale: 50).write(o0)\nlet noise = 1\nrender(o0)'
    )
    assert.equal(
        letAfterCall.source,
        `search classicNoisedeck\nmigration ${MIGRATION_REVISION}\nfrom(synth, noise(scaleX: 50, colorMode: hsv)).write(o0)\nlet noise = 1\nrender(o0)`
    )

    const partOrder = migrate(
        'search classicNoisedeck, synth\npart p {\n  noise(xScale: 50).write(o0)\n  let noise = solid()\n  noise().write(o1)\n}\nuse(p)\nrender(o1)'
    )
    assert.equal(
        partOrder.source,
        `search classicNoisedeck, synth\nmigration ${MIGRATION_REVISION}\npart p {\n  noise(scaleX: 50, colorMode: hsv).write(o0)\n  let noise = solid()\n  noise().write(o1)\n}\nuse(p)\nrender(o1)`
    )

    // 3. Self-shadowing let right-hand sides are migrated before the new binding takes effect.
    const selfShadowTop = migrate(
        'search classicNoisedeck\nlet noise = noise(xScale: 50)\nnoise().write(o0)\nrender(o0)'
    )
    assert.equal(
        selfShadowTop.source,
        `search classicNoisedeck\nmigration ${MIGRATION_REVISION}\nlet noise = from(synth, noise(scaleX: 50, colorMode: hsv))\nnoise().write(o0)\nrender(o0)`
    )

    const selfShadowPart = migrate(
        'search classicNoisedeck, synth\npart p {\n  let noise = noise(xScale: 50)\n  noise().write(o0)\n}\nuse(p)\nrender(o0)'
    )
    assert.equal(
        selfShadowPart.source,
        `search classicNoisedeck, synth\nmigration ${MIGRATION_REVISION}\npart p {\n  let noise = noise(scaleX: 50, colorMode: hsv)\n  noise().write(o0)\n}\nuse(p)\nrender(o0)`
    )

    const selfShadowIf = migrate(
        'search classicNoisedeck, synth\nif (true) {\n  let noise = noise(xScale: 50)\n  noise().write(o0)\n}\nrender(o0)'
    )
    assert.equal(
        selfShadowIf.source,
        `search classicNoisedeck, synth\nmigration ${MIGRATION_REVISION}\nif (true) {\n  let noise = noise(scaleX: 50, colorMode: hsv)\n  noise().write(o0)\n}\nrender(o0)`
    )

    // 4. Part bodies expand with the caller's let scope at use(), not declaration position.
    const partUsedAfterLet = migrate(
        'search classicNoisedeck, synth\npart p { noise().write(o0) }\nsolid().write(o1)\nlet noise = solid()\nuse(p)\nrender(o0)'
    )
    assert.equal(
        partUsedAfterLet.source,
        `search classicNoisedeck, synth\nmigration ${MIGRATION_REVISION}\npart p { noise().write(o0) }\nsolid().write(o1)\nlet noise = solid()\nuse(p)\nrender(o0)`
    )

    const partUsedBeforeLet = migrate(
        'search classicNoisedeck, synth\npart p { noise(xScale: 50).write(o0) }\nuse(p)\nlet noise = solid()\nrender(o0)'
    )
    assert.equal(
        partUsedBeforeLet.source,
        `search classicNoisedeck, synth\nmigration ${MIGRATION_REVISION}\npart p { noise(scaleX: 50, colorMode: hsv).write(o0) }\nuse(p)\nlet noise = solid()\nrender(o0)`
    )

    const partUsedInIfWithLet = migrate(
        'search classicNoisedeck, synth\npart p { noise().write(o0) }\nif (true) {\n  let noise = solid()\n  use(p)\n}\nrender(o0)'
    )
    assert.equal(
        partUsedInIfWithLet.source,
        `search classicNoisedeck, synth\nmigration ${MIGRATION_REVISION}\npart p { noise().write(o0) }\nif (true) {\n  let noise = solid()\n  use(p)\n}\nrender(o0)`
    )

    const partNestedAndPickUse = migrate(
        'search classicNoisedeck, synth\npart inner { noise().write(o0) }\npart outer {\n  let noise = solid()\n  use(pick(inner, inner))\n}\nuse(outer)\nrender(o0)'
    )
    assert.equal(
        partNestedAndPickUse.source,
        `search classicNoisedeck, synth\nmigration ${MIGRATION_REVISION}\npart inner { noise().write(o0) }\npart outer {\n  let noise = solid()\n  use(pick(inner, inner))\n}\nuse(outer)\nrender(o0)`
    )
})

test('migrate ignores Object.prototype effect names, rejects prototype rule names, and accepts null options', () => {
    for (const protoName of ['toString', 'constructor', 'valueOf']) {
        const src = `search user\n${protoName}().write(o0)`
        const result = migrate(src)
        assert.equal(result.source, `search user\nmigration ${MIGRATION_REVISION}\n${protoName}().write(o0)`)
        assert.deepEqual(result.report, [])
    }

    for (const protoRule of ['toString', 'constructor', 'valueOf']) {
        assert.throws(
            () => migrate('search synth\nnoise().write(o0)', {
                entries: [{ kind: 'rule', revision: 1, name: protoRule }]
            }),
            new RegExp(`no migration rule named '${protoRule}'`)
        )
    }

    const withNullOpts = migrate('search synth\nnoise().write(o0)', null)
    assert.equal(withNullOpts.source, `search synth\nmigration ${MIGRATION_REVISION}\nnoise().write(o0)`)
    assert.deepEqual(withNullOpts.report, [])

    const protoViewMode = migrate('search synth, render\nnoise().pointsRender(viewMode: toString).write(o0)')
    assert.ok(protoViewMode.report.some(e => e.kind === 'unsupported' && e.input === 'viewMode'),
        JSON.stringify(protoViewMode.report))
})

test('formatNumber/formatEndpoint avoid exponent notation for >=1e21, oscKind isolates Object.prototype, and migrateCamera validates text', () => {
    for (const value of [1e21, -1e21, 1.25e21, Number.MAX_VALUE, -Number.MAX_VALUE]) {
        const numText = formatNumber(value)
        const endText = formatEndpoint(value)
        assert.ok(!/[eE]/.test(numText), `formatNumber(${value}) emitted exponent: ${numText}`)
        assert.ok(!/[eE]/.test(endText), `formatEndpoint(${value}) emitted exponent: ${endText}`)
        assert.equal(Number(numText), value, `formatNumber(${value}) must round-trip`)
        assert.equal(Number(endText), value, `formatEndpoint(${value}) must round-trip`)
    }
    const tokens = lex(formatNumber(1e21)).map(t => [t.type, t.lexeme])
    assert.deepEqual(tokens, [['NUMBER', '1000000000000000000000'], ['EOF', '']])

    // oscKind must ignore Object.prototype keys so toString/constructor fall back to 0 (sine) like unknown names
    const makeProgram = (typeName) => [
        'search synth, render',
        `noise().pointsRender(viewMode: perspective, fieldOfView: osc(type: ${typeName}, min: 0, max: 1, offset: 0.25)).write(o0)`,
        'noise().pointsRender(viewMode: perspective, fieldOfView: 60).write(o1)',
        'render(o0)'
    ].join('\n')
    const expected = migrateCamera(makeProgram('sine'))
    const expectedCase3 = expected.report.find(e => e.case === 3)
    assert.ok(expectedCase3, 'expected case 3 report entry for multi-renderer bound fieldOfView')
    for (const protoKey of ['toString', 'constructor', 'valueOf']) {
        const res = migrateCamera(makeProgram(protoKey))
        const c3 = res.report.find(e => e.case === 3)
        assert.equal(c3?.value, expectedCase3.value,
            `oscKind('${protoKey}') should fall back to sine (0), matching case-3 time-0 fov ${expectedCase3.value}, got ${c3?.value}`)
    }

    // migrateCamera validates string input consistently with migrate()
    for (const bad of [null, undefined, 123, {}]) {
        assert.throws(
            () => migrateCamera(bad),
            { name: 'TypeError', message: /migrateCamera\(\) takes the program text/ },
            `migrateCamera(${String(bad)}) should throw descriptive TypeError`
        )
    }
})

test('migrate, writeMigrationDirective, formatNumber, and rotationMatrix validate malformed inputs safely (GAP-336)', () => {
    const toxicObj = Object.create(null)
    Object.defineProperty(toxicObj, Symbol.toStringTag, {
        get() { throw new Error('tag boom') }
    })

    // 1. migrate skips null/non-object entries and formats unknown Symbol/null-prototype/toxic rule names safely
    const withSparseEntries = migrate('search synth\nnoise().write(o0)\n', {
        entries: [null, undefined, 'bad', 42, { kind: 'rule', revision: 1, name: 'camera' }]
    })
    assert.equal(withSparseEntries.source, 'search synth\nmigration 1\nnoise().write(o0)\n')
    assert.equal(withSparseEntries.revision.to, 1)

    assert.throws(
        () => migrate('search synth\nnoise().write(o0)\n', { entries: 'not-an-array' }),
        TypeError
    )

    for (const badRuleName of [Symbol('missingRule'), Object.create(null), toxicObj]) {
        assert.throws(
            () => migrate('search synth\nnoise().write(o0)\n', {
                entries: [{ kind: 'rule', revision: 1, name: badRuleName }]
            }),
            (err) => err instanceof Error && !(err instanceof TypeError) && /no migration rule named/.test(err.message)
        )
    }

    // 2. writeMigrationDirective accepts only non-negative safe integers
    assert.equal(
        writeMigrationDirective('search synth\nnoise().write(o0)\n', 0),
        'search synth\nmigration 0\nnoise().write(o0)\n'
    )
    assert.throws(() => writeMigrationDirective(null, 1), TypeError)
    for (const badRev of [NaN, -1, 1.5, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1, '1', Symbol('rev'), Object.create(null), toxicObj]) {
        assert.throws(
            () => writeMigrationDirective('search synth\nnoise().write(o0)\n', badRev),
            RangeError,
            `writeMigrationDirective must reject ${typeof badRev}`
        )
    }

    // 3. formatNumber throws RangeError with safe formatting for non-finite, Symbol, and null-prototype inputs
    for (const badNum of [NaN, Infinity, -Infinity, '1', null, undefined, Symbol('n'), Object.create(null), toxicObj]) {
        assert.throws(
            () => formatNumber(badNum),
            (err) => err instanceof RangeError && /cannot write /.test(err.message),
            `formatNumber must throw RangeError for ${typeof badNum}`
        )
    }

    // 4. rotationMatrix validates a 3-element numeric vector cleanly
    for (const badVec of [null, undefined, '000', {}, [0, 0], [0, 0, 0, 0], new DataView(new ArrayBuffer(12))]) {
        assert.throws(() => rotationMatrix(badVec), TypeError)
    }
    const sparse = new Array(3)
    sparse[0] = 0
    sparse[2] = 0
    for (const badComp of [[0, NaN, 0], [0, Infinity, 0], [0, -Infinity, 0], [0, '0', 0], [0, Symbol('d'), 0], sparse, new BigInt64Array([0n, 0n, 0n])]) {
        assert.throws(() => rotationMatrix(badComp), RangeError)
    }
    const idArr = rotationMatrix([0, 0, 0])
    const idTyped = rotationMatrix(new Float32Array([0, 0, 0]))
    assert.deepEqual(idArr, idTyped)
    for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 3; c++) {
            assert.equal(idArr[r][c] + 0, r === c ? 1 : 0)
        }
    }
    const rotZ90 = rotationMatrix([0, 0, 90])
    assert.ok(Math.abs(rotZ90[0][0]) < 1e-12 && Math.abs(rotZ90[0][1] + 1) < 1e-12)
    assert.ok(Math.abs(rotZ90[1][0] - 1) < 1e-12 && Math.abs(rotZ90[1][1]) < 1e-12)
})

test('revisions 6, 8, and 9 propagate _skip: true onto split filter steps without altering active or downstream steps (GAP-396)', () => {
    // Exact migration 1 dual-synth classic save case: disabled classic noise with refractAmt must keep split .refract skipped while bloom and fxaa remain active.
    const dualSynthClassic = [
        'search synth, filter, mixer, classicNoisedeck',
        'migration 1',
        'from(classicNoisedeck, noise(seed: 1, colorMode: hsv)).write(o0)',
        'from(classicNoisedeck, noise(seed: 2, colorMode: hsv, refractAmt: 33, _skip: true)).coalesce(tex: read(o0), _skip: true).bloom().effects(_skip: true).effects(_skip: true).fxaa().write(o1)',
        'render(o1)'
    ].join('\n')
    const dualSynthRes = migrate(dualSynthClassic)
    assert.equal(dualSynthRes.changed, true)
    assert.equal(dualSynthRes.source, [
        'search synth, filter, mixer, classicNoisedeck',
        `migration ${MIGRATION_REVISION}`,
        'from(synth, noise(seed: 1, colorMode: hsv)).write(o0)',
        'from(synth, noise(seed: 2, colorMode: hsv, _skip: true)).refract(amount: 33, _skip: true).coalesce(blendTex: read(o0), _skip: true).bloom().effects(_skip: true).effects(_skip: true).fxaa().write(o1)',
        'render(o1)'
    ].join('\n'))
    assert.equal(migrate(dualSynthRes.source).changed, false)

    // Revision 6 (classicNoisedeck/noise): all split filters (refract, kaleido, palette) inherit _skip: true while independently authored downstream filters stay active.
    const noiseAllSkipped = 'search synth, filter, classicNoisedeck\nfrom(classicNoisedeck, noise(xScale: 40, yScale: 60, refractAmt: 33, kaleido: 6, metric: hexagon, colorMode: palette, palette: afterimage, rotatePalette: 12.6, repeatPalette: 2, _skip: true)).refract(amount: 10).kaleido(sides: 4).palette(index: barstow).write(o0)\nrender(o0)'
    const noiseAllRes = migrate(noiseAllSkipped)
    assert.equal(
        noiseAllRes.source,
        `search synth, filter, classicNoisedeck\nmigration ${MIGRATION_REVISION}\nfrom(synth, noise(scaleX: 40, scaleY: 60, colorMode: mono, _skip: true)).refract(amount: 33, _skip: true).kaleido(sides: 6, metric: hexagon, speed: 0, _skip: true).palette(index: afterimage, rotation: fwd, offset: 13, repeat: 2, _skip: true).refract(amount: 10).kaleido(sides: 4).palette(index: barstow).write(o0)\nrender(o0)`
    )
    assert.equal(migrate(noiseAllRes.source).changed, false)

    // Revision 6 without filter in search uses .from(filter, ...(_skip: true)).
    const noiseNoFilter = 'search classicNoisedeck\nnoise(refractAmt: 20, kaleido: 5, colorMode: palette, _skip: true).write(o0)\nrender(o0)'
    assert.equal(
        migrate(noiseNoFilter).source,
        `search classicNoisedeck\nmigration ${MIGRATION_REVISION}\nfrom(synth, noise(colorMode: mono, _skip: true)).from(filter, refract(amount: 20, _skip: true)).from(filter, kaleido(sides: 5, speed: 0, _skip: true)).from(filter, palette(index: fiveG, rotation: fwd, _skip: true)).write(o0)\nrender(o0)`
    )

    // Revision 6 active and explicit _skip: false keep split filters active even when a downstream filter is skipped.
    const noiseSkipFalse = 'search synth, filter, classicNoisedeck\nfrom(classicNoisedeck, noise(refractAmt: 33, kaleido: 6, colorMode: palette, _skip: false)).bloom(_skip: true).write(o0)\nrender(o0)'
    assert.equal(
        migrate(noiseSkipFalse).source,
        `search synth, filter, classicNoisedeck\nmigration ${MIGRATION_REVISION}\nfrom(synth, noise(colorMode: mono, _skip: false)).refract(amount: 33).kaleido(sides: 6, speed: 0).palette(index: fiveG, rotation: fwd).bloom(_skip: true).write(o0)\nrender(o0)`
    )

    // Revision 8 (classicNoisedeck/shapes): default and explicit split palette inherit _skip: true; downstream palette and active/false forms keep their own state.
    const shapesDefaultSkipped = 'search synth, filter, classicNoisedeck\nshapes(_skip: true).palette(index: barstow).write(o0)\nrender(o0)'
    const shapesDefaultRes = migrate(shapesDefaultSkipped)
    assert.equal(
        shapesDefaultRes.source,
        `search synth, filter, classicNoisedeck\nmigration ${MIGRATION_REVISION}\nshape(_skip: true).palette(index: sulphur, rotation: fwd, _skip: true).palette(index: barstow).write(o0)\nrender(o0)`
    )
    assert.equal(migrate(shapesDefaultRes.source).changed, false)

    const shapesExplicitNoFilter = 'search classicNoisedeck\nfrom(classicNoisedeck, shapes(speedA: 20.4, palette: netOfGems, cyclePalette: backward, rotatePalette: 15.6, repeatPalette: 2.2, _skip: true)).write(o0)\nrender(o0)'
    assert.equal(
        migrate(shapesExplicitNoFilter).source,
        `search classicNoisedeck\nmigration ${MIGRATION_REVISION}\nfrom(synth, shape(speedA: 20, _skip: true)).from(filter, palette(index: netOfGems, rotation: back, offset: 16, repeat: 2, _skip: true)).write(o0)\nrender(o0)`
    )

    const shapesNoPaletteSkipped = 'search synth, filter, classicNoisedeck\nshapes(palette: none, _skip: true).write(o0)\nrender(o0)'
    assert.equal(
        migrate(shapesNoPaletteSkipped).source,
        `search synth, filter, classicNoisedeck\nmigration ${MIGRATION_REVISION}\nshape(_skip: true).write(o0)\nrender(o0)`
    )

    const shapesSkipFalse = 'search synth, filter, classicNoisedeck\nshapes(palette: netOfGems, _skip: false).bloom(_skip: true).write(o0)\nrender(o0)'
    assert.equal(
        migrate(shapesSkipFalse).source,
        `search synth, filter, classicNoisedeck\nmigration ${MIGRATION_REVISION}\nshape(_skip: false).palette(index: netOfGems, rotation: fwd).bloom(_skip: true).write(o0)\nrender(o0)`
    )

    // Revision 9 (classicNoisedeck/cellNoise): split invert and palette inherit _skip: true; downstream invert/palette and active/false forms keep their own state.
    const cellInvertSkipped = 'search synth, filter, classicNoisedeck\ncellNoise(smooth: 0, colorMode: monoInverse, _skip: true).invert().write(o0)\nrender(o0)'
    const cellInvertRes = migrate(cellInvertSkipped)
    assert.equal(
        cellInvertRes.source,
        `search synth, filter, classicNoisedeck\nmigration ${MIGRATION_REVISION}\ncell(cellSmooth: 0, _skip: true).invert(_skip: true).invert().write(o0)\nrender(o0)`
    )
    assert.equal(migrate(cellInvertRes.source).changed, false)

    const cellInvertNoFilter = 'search classicNoisedeck\ncellNoise(colorMode: 1, _skip: true).write(o0)\nrender(o0)'
    assert.equal(
        migrate(cellInvertNoFilter).source,
        `search classicNoisedeck\nmigration ${MIGRATION_REVISION}\nfrom(synth, cell(_skip: true, cellSmooth: 11)).from(filter, invert(_skip: true)).write(o0)\nrender(o0)`
    )

    const cellPaletteSkipped = 'search synth, filter\nfrom(classicNoisedeck, cellNoise(shape: diamond, smooth: 25, colorMode: palette, palette: barstow, cyclePalette: backward, rotatePalette: 15.6, repeatPalette: 2.4, _skip: true)).palette(index: sulphur).write(o0)\nrender(o0)'
    const cellPaletteRes = migrate(cellPaletteSkipped)
    assert.equal(
        cellPaletteRes.source,
        `search synth, filter\nmigration ${MIGRATION_REVISION}\nfrom(synth, cell(shape: diamond, cellSmooth: 25, _skip: true)).palette(index: barstow, rotation: back, offset: 16, repeat: 2, _skip: true).palette(index: sulphur).write(o0)\nrender(o0)`
    )
    assert.equal(migrate(cellPaletteRes.source).changed, false)

    const cellPaletteNoFilter = 'search classicNoisedeck\ncellNoise(colorMode: 2, _skip: true).write(o0)\nrender(o0)'
    assert.equal(
        migrate(cellPaletteNoFilter).source,
        `search classicNoisedeck\nmigration ${MIGRATION_REVISION}\nfrom(synth, cell(_skip: true, cellSmooth: 11)).from(filter, palette(index: netOfGems, rotation: fwd, _skip: true)).write(o0)\nrender(o0)`
    )

    const cellSkipFalse = 'search synth, filter, classicNoisedeck\ncellNoise(colorMode: monoInverse, _skip: false).write(o0)\ncellNoise(colorMode: palette, _skip: false).bloom(_skip: true).write(o1)\nrender(o0)'
    assert.equal(
        migrate(cellSkipFalse).source,
        `search synth, filter, classicNoisedeck\nmigration ${MIGRATION_REVISION}\ncell(_skip: false, cellSmooth: 11).invert().write(o0)\ncell(_skip: false, cellSmooth: 11).palette(index: netOfGems, rotation: fwd).bloom(_skip: true).write(o1)\nrender(o0)`
    )
})

test('Classic merge migrations keep called let-bound effects compilable or fail M3 cleanly', async () => {
    const { mergeIntoEnums } = await import('../src/lang/enums.js')
    const renderer = new engineIndex.CanvasRenderer()
    for (const id of [
        'synth/noise', 'synth/shape', 'synth/cell', 'synth/solid',
        'filter/refract', 'filter/kaleido', 'filter/palette', 'filter/invert', 'filter/bloom',
        'mixer/blendMode'
    ]) {
        const { default: exported } = await import(`../effects/${id}/definition.js`)
        const instance = typeof exported === 'function' ? new exported() : exported
        const namespace = id.slice(0, id.indexOf('/'))
        const choices = renderer.registerEffectWithRuntime({ namespace, name: instance.name, instance })
        if (choices && Object.keys(choices).length > 0) await mergeIntoEnums(choices)
        if (namespace === 'synth') engineIndex.registerStarterOps([`${namespace}.${instance.func}`])
    }

    const assertCompilesClean = (source, label) => {
        const compiled = langIndex.compile(source)
        assert.deepEqual(compiled.diagnostics, [], `${label} diagnostics:\n${source}`)
    }

    // 1. Called split let-bound noise (refractAmt, kaleido, palette), shapes (default & explicit palette), and cellNoise (monoInverse & palette).
    const calledSplitCases = [
        [
            'noise kaleido',
            'search classicNoisedeck\nlet n = noise(xScale: 40, kaleido: 6)\nn().write(o0)\nrender(o0)',
            `search classicNoisedeck\nmigration ${MIGRATION_REVISION}\nlet n = from(synth, noise(scaleX: 40, colorMode: hsv))\nn().from(filter, kaleido(sides: 6, speed: 0)).write(o0)\nrender(o0)`
        ],
        [
            'noise refractAmt + kaleido + palette + safe call-site override',
            'search classicNoisedeck\nlet n = noise(xScale: 40, refractAmt: 20, kaleido: 6, colorMode: palette, palette: barstow)\nn(seed: 5).from(filter, bloom()).write(o0)\nrender(o0)',
            `search classicNoisedeck\nmigration ${MIGRATION_REVISION}\nlet n = from(synth, noise(scaleX: 40, colorMode: mono))\nn(seed: 5).from(filter, refract(amount: 20)).from(filter, kaleido(sides: 6, speed: 0)).from(filter, palette(index: barstow, rotation: fwd)).from(filter, bloom()).write(o0)\nrender(o0)`
        ],
        [
            'noise self-shadowing split let',
            'search classicNoisedeck\nlet noise = noise(xScale: 40, kaleido: 6)\nnoise().write(o0)\nrender(o0)',
            `search classicNoisedeck\nmigration ${MIGRATION_REVISION}\nlet noise = from(synth, noise(scaleX: 40, colorMode: hsv))\nnoise().from(filter, kaleido(sides: 6, speed: 0)).write(o0)\nrender(o0)`
        ],
        [
            'shapes default palette',
            'search classicNoisedeck\nlet s = shapes(speedA: 20)\ns().write(o0)\nrender(o0)',
            `search classicNoisedeck\nmigration ${MIGRATION_REVISION}\nlet s = from(synth, shape(speedA: 20))\ns().from(filter, palette(index: sulphur, rotation: fwd)).write(o0)\nrender(o0)`
        ],
        [
            'shapes explicit palette + multiple call sites',
            'search classicNoisedeck\nlet s = shapes(speedA: 20, palette: netOfGems)\ns().write(o0)\ns(seed: 3).write(o1)\nrender(o0)',
            `search classicNoisedeck\nmigration ${MIGRATION_REVISION}\nlet s = from(synth, shape(speedA: 20))\ns().from(filter, palette(index: netOfGems, rotation: fwd)).write(o0)\ns(seed: 3).from(filter, palette(index: netOfGems, rotation: fwd)).write(o1)\nrender(o0)`
        ],
        [
            'cellNoise monoInverse',
            'search classicNoisedeck\nlet c = cellNoise(colorMode: monoInverse)\nc().write(o0)\nrender(o0)',
            `search classicNoisedeck\nmigration ${MIGRATION_REVISION}\nlet c = from(synth, cell(cellSmooth: 11))\nc().from(filter, invert()).write(o0)\nrender(o0)`
        ],
        [
            'cellNoise palette with safe call-site override',
            'search classicNoisedeck\nlet c = cellNoise(colorMode: palette, palette: barstow)\nc(scale: 50).write(o0)\nrender(o0)',
            `search classicNoisedeck\nmigration ${MIGRATION_REVISION}\nlet c = from(synth, cell(cellSmooth: 11))\nc(scale: 50).from(filter, palette(index: barstow, rotation: fwd)).write(o0)\nrender(o0)`
        ],
        [
            'from-override split let called in part',
            'search synth, filter\nlet n = from(classicNoisedeck, noise(xScale: 40, kaleido: 6))\npart p { n().write(o0) }\nuse(p)\nrender(o0)',
            `search synth, filter\nmigration ${MIGRATION_REVISION}\nlet n = from(synth, noise(scaleX: 40, colorMode: hsv))\npart p { n().kaleido(sides: 6, speed: 0).write(o0) }\nuse(p)\nrender(o0)`
        ],
        [
            'block shadowing keeps outer split let calls distinct from inner shadow',
            'search classicNoisedeck, synth\nlet n = from(classicNoisedeck, noise(xScale: 40, kaleido: 6))\nn().write(o0)\nif (true) {\n  let n = solid()\n  n().write(o1)\n}\nn().write(o2)\nrender(o0)',
            `search classicNoisedeck, synth\nmigration ${MIGRATION_REVISION}\nlet n = from(synth, noise(scaleX: 40, colorMode: hsv))\nn().from(filter, kaleido(sides: 6, speed: 0)).write(o0)\nif (true) {\n  let n = solid()\n  n().write(o1)\n}\nn().from(filter, kaleido(sides: 6, speed: 0)).write(o2)\nrender(o0)`
        ],
        [
            'split let called inside argument expression',
            'search classicNoisedeck, synth, mixer\nlet n = from(classicNoisedeck, noise(xScale: 40, kaleido: 6))\nsolid().blendMode(blendTex: n()).write(o0)\nrender(o0)',
            `search classicNoisedeck, synth, mixer\nmigration ${MIGRATION_REVISION}\nlet n = from(synth, noise(scaleX: 40, colorMode: hsv))\nsolid().blendMode(blendTex: n().from(filter, kaleido(sides: 6, speed: 0))).write(o0)\nrender(o0)`
        ],
        [
            'seeded program preserves draw origin across split let call sites',
            'search classicNoisedeck\nseed 1\nlet n = noise(xScale: 40, kaleido: 6)\nn().write(o0)\nrender(o0)',
            `search classicNoisedeck\nmigration ${MIGRATION_REVISION}\nseed 1\nlet n = from(synth, noise(scaleX: 40, colorMode: hsv, _drawOp: "classicNoisedeck.noise"))\nn().from(filter, kaleido(sides: 6, speed: 0, _drawOp: "classicNoisedeck.noise")).write(o0)\nrender(o0)`
        ]
    ]

    for (const [label, input, expected] of calledSplitCases) {
        const res = migrate(input)
        assert.equal(res.revision.to, MIGRATION_REVISION, `${label}: expected revision ${MIGRATION_REVISION}`)
        assert.equal(res.source, expected, `${label}: migrated source mismatch`)
        assertCompilesClean(res.source, label)
        assert.equal(migrate(res.source).changed, false, `${label}: idempotence`)
    }

    // 2. Non-called surface let bindings continue to migrate in place and compile cleanly.
    const surfaceCases = [
        [
            'surface noise split',
            'search classicNoisedeck, synth, filter, mixer\nlet s = from(classicNoisedeck, noise(xScale: 40, kaleido: 6))\nsolid().blendMode(blendTex: s).write(o0)\nrender(o0)'
        ],
        [
            'surface shapes split',
            'search classicNoisedeck, synth, filter, mixer\nlet s = shapes(speedA: 20)\nsolid().blendMode(blendTex: s).write(o0)\nrender(o0)'
        ],
        [
            'surface cellNoise split',
            'search classicNoisedeck, synth, filter, mixer\nlet s = cellNoise(colorMode: monoInverse)\nsolid().blendMode(blendTex: s).write(o0)\nrender(o0)'
        ]
    ]

    for (const [label, input] of surfaceCases) {
        const res = migrate(input)
        assert.equal(res.revision.to, MIGRATION_REVISION, `${label}: expected revision ${MIGRATION_REVISION}`)
        assertCompilesClean(res.source, label)
        assert.equal(migrate(res.source).changed, false, `${label}: idempotence`)
    }

    // 3. Unsafe called let-bound Classic usages fail cleanly under M3 and preserve original bytes.
    const m3FailureCases = [
        [
            'mixed call and surface use on split let',
            'search classicNoisedeck, synth, mixer\nlet n = from(classicNoisedeck, noise(xScale: 40, kaleido: 6))\nn().write(o0)\nsolid().blendMode(blendTex: n).write(o1)\nrender(o1)'
        ],
        [
            'alias of split let invoked as call',
            'search classicNoisedeck\nlet n = noise(xScale: 40, kaleido: 6)\nlet m = n\nm().write(o0)\nrender(o0)'
        ],
        [
            'chained let calling split let then invoked as call',
            'search classicNoisedeck\nlet n = noise(xScale: 40, kaleido: 6)\nlet m = n()\nm().write(o0)\nrender(o0)'
        ],
        [
            'call site overrides classic split/renamed parameter',
            'search classicNoisedeck\nlet n = noise(xScale: 40, kaleido: 6)\nn(kaleido: 4).write(o0)\nrender(o0)'
        ],
        [
            'call site overrides classic parameter on non-split let',
            'search classicNoisedeck\nlet n = noise(xScale: 40)\nn(yScale: 60).write(o0)\nrender(o0)'
        ],
        [
            'call site passes positional arg to classic let',
            'search classicNoisedeck\nlet s = shapes(speedA: 20)\ns(1).write(o0)\nrender(o0)'
        ],
        [
            'call site overrides _skip on split let',
            'search classicNoisedeck\nlet c = cellNoise(colorMode: monoInverse)\nc(_skip: true).write(o0)\nrender(o0)'
        ],
        [
            'ambiguous part call site across different bindings',
            'search classicNoisedeck, synth\npart p { s().write(o0) }\nlet s = shapes(speedA: 20)\nuse(p)\nlet s = solid()\nuse(p)\nrender(o0)'
        ],
        [
            'split let call passed as use() override',
            'search classicNoisedeck, synth\nlet n = from(classicNoisedeck, noise(xScale: 40, kaleido: 6))\npart p {\n  let x = solid()\n  x().write(o0)\n}\nuse(p, x: n())\nrender(o0)'
        ],
        [
            'call site passes fractional discrete-int value requiring coercion',
            'search classicNoisedeck\nlet c = cellNoise(colorMode: monoInverse)\nc(speed: 1.5).write(o0)\nrender(o0)'
        ]
    ]

    for (const [label, input] of m3FailureCases) {
        const res = migrate(input)
        assert.equal(res.revision.to, 0, `${label}: expected M3 failure leaving revision at 0`)
        assert.equal(res.changed, false, `${label}: expected unchanged`)
        assert.equal(res.source, input, `${label}: expected original bytes preserved`)
        assert.ok(res.report.some(r => r.kind === 'failed'), `${label}: expected failed report entry`)
    }
})

test('migrate rejects malformed custom rule apply() results with a descriptive TypeError', () => {
    for (const badResult of [null, undefined, 'bad', { source: 123, report: [] }, { source: 'ok', report: null }]) {
        assert.throws(
            () => migrate('search synth\nnoise().write(o0)\nrender(o0)', {
                entries: [{ kind: 'rule', revision: 1, name: 'customBad', apply: () => badResult }],
            }),
            (err) => err instanceof TypeError && /customBad/.test(err.message)
        )
    }
})

test('migrate handles custom rules omitting report and rejects non-object rule results', () => {
    const src = 'search synth\nnoise().write(o0)\nrender(o0)'
    const ok = migrate(src, {
        entries: [{ kind: 'rule', revision: 1, name: 'customNoReport', apply: () => ({ source: src }) }],
    })
    assert.equal(ok.revision.to, 1)
    assert.deepEqual(ok.report, [])

    assert.throws(
        () => migrate(src, {
            entries: [{ kind: 'rule', revision: 1, name: 'customNull', apply: () => null }],
        }),
        TypeError
    )
})

test('revision 12 compiles saved calls against the current tile and VJ definitions', async () => {
    const renderer = new engineIndex.CanvasRenderer()
    for (const id of ['tiles/staggeredSpheres', 'vj/afterimageCourt']) {
        const { default: instance } = await import(`../effects/${id}/definition.js`)
        const { namespace, name, func } = instance
        renderer.registerEffectWithRuntime({ namespace, name, instance })
        engineIndex.registerStarterOps([`${namespace}.${func}`])
    }
    const compile = body => {
        const out = migrate('search tiles, vj\nmigration 10\n' + body + '.write(o0)\nrender(o0)')
        const compiled = langIndex.compile(out.source)
        assert.deepEqual(compiled.diagnostics, [], out.source)
        return compiled.plans[0].chain[0].args
    }
    const tile = compile('let n = sphereStrings(.9)\nn(.75, .4, hue: .25)')
    assert.deepEqual([tile.zoom, tile.rotation, tile.phase, tile.hueRotation], [.9, -90, .4, 90])
    const animated = compile('sphereStrings(angle: osc(sine, .75, .625, 2, .4), hue: audio(band: low))')
    const { min, max, speed, offset } = animated.rotation
    assert.deepEqual([min, max, speed, offset], [.25, .125, 2, .4])
    assert.equal(animated.hueRotation.type, 'Audio')
    const vj = compile('let n = afterimageCourt(.8, .5)\nn(.1, .2, .3, .85, .3, .2)')
    assert.deepEqual(vj, { zoom: .8, phase: .5, hue: .85, glow: .3, bgAlpha: .2 })
})

test('GAP-818: migrate requires own entries option property', () => {
    const src = 'search synth\nnoise().write(o0)\nrender(o0)'
    const base = migrate(src)
    assert.deepEqual(migrate(src, Object.create({ entries: 'bad' })), base)
    assert.deepEqual(migrate(src, Object.assign(Object.create({ entries: 'bad' }), { entries: undefined })), base)
    const custom = migrate(src, { entries: [] })
    assert.equal(custom.revision.to, 0)
})
