// The migration directive in the engine's own programs. Every program under
// demo/shaders/ and shaders/tests/fixtures/, as a DSL file or as a program in a
// JSON file, is at the current migration revision, apart from the files below,
// which tests read as 1.x programs or as recorded input from before the
// directive. The demo writes the directive into the programs it creates. The
// directive changes nothing else in a program, and migrate() leaves a program
// that carries it as it is. A program template is checked with its
// placeholders filled, as the check that reads it fills them.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { lex, parse, migrate, writeMigrationDirective, MIGRATION_REVISION } from '../src/lang/index.js'
import { CanvasRenderer } from '../src/renderer/canvas.js'
import { UIController } from '../../demo/shaders/lib/demo-ui.js'
import { packageProgram } from '../../demo/shaders/lib/portable-realm.js'
import { renderNoiseCaseDsl } from '../../scripts/lib/w25-noise-range.mjs'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const ROOTS = ['demo/shaders', 'shaders/tests/fixtures']

// The noise-range cases' templates hold {seed}, {octaves} and {ridges}
// placeholders. The noise-range check fills them before it compiles a program.
const fillPlaceholders = text => renderNoiseCaseDsl({ dslTemplate: text }, { seed: 1, octaves: 1, ridges: false })

// The programs without the directive, by path prefix, each with its reason.
const EXCLUDED = [
    ['demo/shaders/scenes/', 'the demo scenes, which test_pin_baselines.js keeps equal to the scene pin cases, whose sha256 the wide-gamut corpus records'],
    ['shaders/tests/fixtures/migration/', 'the forward migration\'s rule, report and pragma fixtures: 1.x programs that its tests migrate'],
    ['shaders/tests/fixtures/subchain-argument-baseline.json', 'a recorded baseline that test_subchain_argument_differential.js reads'],
    ['shaders/tests/fixtures/let-order-programs.json', '1.x programs that test-let-roundtrip.mjs reads'],
    ['shaders/tests/fixtures/wide-gamut/cases/', 'the wide-gamut corpus: programs from the 1.x program lists and the effects\' parity cases, which corpus.json records by sha256. test_migrated_programs.mjs checks the ones that carry the directive'],
    ['shaders/tests/fixtures/portable/render-cases.json', 'the Portable render cases, whose text the parity attestation and the performance reference hash. test_migrated_programs.mjs checks the ones that carry the directive'],
    ['shaders/tests/fixtures/portable/catalog-baseline.json', 'a recorded baseline of the catalog\'s definitions at its source revision'],
    ['shaders/tests/fixtures/portable/providers/', 'copies of effect declarations, which test_portable_capabilities.mjs compares with the effects'],
    ['shaders/tests/fixtures/portable/catalog/', 'catalog definitions, whose default programs are effect data, as in shaders/effects/'],
    ['shaders/tests/fixtures/portable/consumers/shade-projection.json', 'Shade consumer projection of catalog definitions, whose default programs are effect data, as in shaders/effects/'],
    ['shaders/tests/fixtures/portable/package-forms.json', 'package definitions, whose default programs are effect data, as in shaders/effects/'],
    ['shaders/tests/fixtures/camera/framing-corpus', 'the framing corpus: 1.x programs from the ports, the program lists, the definitions and documentation and the 1.x camera tests, which the framing check migrates'],
    ['shaders/tests/fixtures/w25/p3-cases.json', '1.x shaders pragma P3 cases, which hold unmigrated 1.x and pragma programs'],
]

// A program: optional comments, then a search line that ends with a newline.
const PROGRAM = /^(?:\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*search[ \t]+[A-Za-z_]\w*(?:[ \t]*,[ \t]*[A-Za-z_]\w*)*[ \t]*\r?\n/

function filesUnder(dir) {
    return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap(entry => {
        const relative = `${dir}/${entry.name}`
        return entry.isDirectory() ? filesUnder(relative) : [relative]
    })
}

function programsIn(value, where) {
    if (typeof value === 'string') return PROGRAM.test(value) ? [{ where, text: fillPlaceholders(value) }] : []
    if (Array.isArray(value)) return value.flatMap((item, i) => programsIn(item, `${where}[${i}]`))
    if (value && typeof value === 'object') return Object.entries(value).flatMap(([key, item]) => programsIn(item, `${where}.${key}`))
    return []
}

const PROGRAMS = ROOTS.flatMap(filesUnder).sort().flatMap(file => {
    if (file.endsWith('.dsl')) return [{ file, where: file, text: fs.readFileSync(path.join(ROOT, file), 'utf8') }]
    if (file.endsWith('.json')) return programsIn(JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8')), file).map(program => ({ file, ...program }))
    return []
})
const exclusionOf = program => EXCLUDED.find(([prefix]) => program.file.startsWith(prefix))
const MARKED = PROGRAMS.filter(program => !exclusionOf(program))

const revisionOf = text => parse(lex(text)).migration?.value

test('every program in the demos and fixtures is at the current revision, apart from the exclusions', () => {
    assert.ok(MARKED.some(program => program.file === 'shaders/tests/fixtures/seeded-draws.json'), 'the seeded programs are among the marked programs')
    const unmarked = MARKED.filter(program => revisionOf(program.text) !== MIGRATION_REVISION).map(program => program.where)
    assert.deepEqual(unmarked, [], `programs that need "migration ${MIGRATION_REVISION}" or an exclusion with its reason`)
})

test('each exclusion names programs that are there', () => {
    for (const [prefix] of EXCLUDED) {
        assert.ok(PROGRAMS.some(program => program.file.startsWith(prefix)), `${prefix} holds no program`)
    }
})

test('the directive is all that a marked program adds, and migrate() leaves the program as it is', () => {
    for (const { where, text } of MARKED) {
        const result = migrate(text)
        assert.equal(result.changed, false, where)
        assert.equal(result.source, text, where)
        const lines = text.split('\n')
        const directive = lines.findIndex(line => /^migration\s+\d+\s*$/.test(line))
        assert.ok(directive > 0, where)
        const { migration, ...ast } = parse(lex(text))
        const { migration: none, ...without } = parse(lex(lines.toSpliced(directive, 1).join('\n')))
        assert.equal(migration.value, MIGRATION_REVISION, where)
        assert.equal(none, undefined, where)
        assert.deepEqual(JSON.parse(JSON.stringify(without)), JSON.parse(JSON.stringify(ast, (key, value) =>
            key === 'line' && typeof value === 'number' && value > directive ? value - 1 : value)), where)
    }
})

test('migrate() adds the directive and shortens typed oscillator names in demo scenes', () => {
    const scenes = PROGRAMS.filter(program => program.file.startsWith('demo/shaders/scenes/'))
    assert.ok(scenes.length > 0)
    for (const { where, text } of scenes) {
        const result = migrate(text)
        const expected = text.replace('osc(type: oscKind.saw)', 'osc(type: saw)')
        assert.equal(result.source, writeMigrationDirective(expected), where)
        assert.equal(migrate(result.source).changed, false, where)
        assert.deepEqual(result.report, [], where)
    }
})

test('the demo writes the directive into each starter program it builds', async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = async url => {
        const content = fs.readFileSync(new URL(url), 'utf8')
        return { ok: true, text: async () => content, json: async () => JSON.parse(content) }
    }
    try {
        const renderer = new CanvasRenderer({ basePath: new URL('../', import.meta.url).href.replace(/\/$/, '') })
        const manifest = await renderer.loadManifest()
        await renderer.loadEffects(Object.keys(manifest))
        const ui = Object.create(UIController.prototype)
        ui._parameterValues = {}
        const unmarked = Object.keys(manifest).filter(id => revisionOf(ui.buildDslSource(renderer.loadedEffects.get(id))) !== MIGRATION_REVISION)
        assert.deepEqual(unmarked, [])
    } finally {
        globalThis.fetch = originalFetch
    }
    const authored = 'search user\nsolid().glow().write(o0)\nrender(o0)'
    for (const [definition, isStarter] of [[{ func: 'glow' }, true], [{ func: 'cloud', outputTex3d: 'vol0' }, true], [{ func: 'glow', defaultProgram: authored }, false]]) {
        assert.equal(revisionOf(packageProgram(definition, isStarter)), MIGRATION_REVISION, definition.func)
    }
    assert.equal(packageProgram({ func: 'glow', defaultProgram: authored }, false), `search user\nmigration ${MIGRATION_REVISION}\nsolid().glow().write(o0)\nrender(o0)`)
})
