// Saved programs keep their meaning under seeded randomization. Over the
// regression corpus, a program without a seed directive or random calls gets
// no seed field in its compiled graph, every effect seed keeps its authored
// value or its default, and the program unparses to text that compiles to the
// same graph.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { register } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
register(new URL('./seeded-draw-log-hooks.mjs', import.meta.url))

const { CanvasRenderer, Effect, MIGRATION_ENTRIES, compile, migrate, registerStarterOps, unparse, withLegacyEdition } = await import('../src/index.js')
const { mergeIntoEnums } = await import('../src/lang/enums.js')

const EFFECT_RENAMES = new Map(
    MIGRATION_ENTRIES
        .filter(entry => (entry.kind === 'renameEffect' || entry.kind === 'mergeEffect') && entry.from !== entry.to)
        .map(entry => [entry.from.replace('.', '/'), entry.to.replace('.', '/')])
)
const currentEffectId = id => {
    let current = id
    const seen = new Set()
    while (EFFECT_RENAMES.has(current) && !seen.has(current)) {
        seen.add(current)
        current = EFFECT_RENAMES.get(current)
    }
    return current
}
const executionDsl = entry => (entry.effects || []).some(id => EFFECT_RENAMES.has(id)) ? migrate(entry.dsl).source : entry.dsl

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const corpus = JSON.parse(fs.readFileSync(path.join(root, 'shaders/tests/fixtures/wide-gamut/corpus.json'), 'utf8'))
const cases = corpus.cases.filter(entry => entry.case.endsWith('.json'))
    .map(entry => ({ id: entry.id, ...JSON.parse(fs.readFileSync(path.join(root, entry.case), 'utf8')) }))
    .filter(entry => typeof entry.dsl === 'string')

const renderer = new CanvasRenderer()
const definitions = new Map()
for (const id of new Set(cases.flatMap(entry => (entry.effects || []).map(currentEffectId)))) {
    const file = path.join(root, 'shaders/effects', id, 'definition.js')
    if (!fs.existsSync(file)) continue
    const { default: exported } = await import(pathToFileURL(file))
    const instance = typeof exported === 'function' ? new exported() : exported
    const namespace = id.slice(0, id.lastIndexOf('/'))
    definitions.set(`${namespace}.${instance.func}`, instance)
    const choices = renderer.registerEffectWithRuntime({ namespace, name: instance.name, instance })
    if (choices && Object.keys(choices).length > 0) await mergeIntoEnums(choices)
    if (instance.starter) registerStarterOps([`${namespace}.${instance.func}`])
}

const errors = c => c.diagnostics.filter(d => d.severity === 'error')
const stepsOf = plans => plans.flatMap(plan => [...(plan.chain || []), ...stepsOf([...(plan.then || []), ...(plan.else || []), ...(plan.elif || []).flatMap(e => e.then || [])])])
const SEED_FIELDS = ['randomSources', 'inheritedSeeds', 'authoredSeeds']

test('the corpus holds no seeded construct', () => {
    assert.ok(cases.length > 0)
    for (const entry of cases) {
        assert.doesNotMatch(entry.dsl, /^\s*seed\s+\d/m, entry.id)
        assert.doesNotMatch(entry.dsl, /\b(rand|randInt|pick|chance|randColor|choices|maybe|use)\(|\bpart\s+\w+\s*\{|_seed\s*:/, entry.id)
    }
})

test('a corpus program gets no seed field, and its effect seeds keep their values', () => {
    let seeds = 0
    for (const entry of cases) {
        const result = compile(executionDsl(entry))
        assert.equal(result.seed, undefined, entry.id)
        assert.equal(result.parts, undefined, entry.id)
        for (const step of stepsOf(result.plans)) {
            for (const field of SEED_FIELDS) assert.equal(step[field], undefined, `${entry.id} ${step.op} ${field}`)
            const def = definitions.get(step.op)
            for (const [name, spec] of Object.entries(def?.globals || {})) {
                if (name !== 'seed' && !spec.inheritsSeed) continue
                const raw = step.rawKwargs?.[name]
                const value = step.args?.[name]
                if (raw?.type === 'Number') assert.equal(value?.value ?? value, raw.value, `${entry.id} ${step.op}.${name}`)
                else if (raw === undefined) assert.equal(value, spec.default, `${entry.id} ${step.op}.${name}`)
                seeds++
            }
        }
    }
    assert.ok(seeds > 0)
})

test('a corpus program unparses to stable text that keeps its values', () => {
    let checked = 0
    for (const entry of cases) {
        const first = compile(executionDsl(entry))
        if (errors(first).length) continue
        const text = unparse(first)
        const again = compile(text)
        assert.equal(unparse(again), text, entry.id)
        // Scene steps carry source locations; the values of every other step match.
        const values = c => stepsOf(c.plans).filter(s => !s.scene).map(s => [s.op, s.args])
        assert.deepEqual(values(again), values(first), entry.id)
        checked++
    }
    assert.ok(checked > 0)
})

test('pinned shaders 1.0.353 seeded program compiles and draws the exact 1.0.353 golden with full 2.x registry isolation', async () => {
    // Register live 2.x synth/noise and a 2.x fixture with inheritsSeed on speckSeed
    // to verify full 2.x vs 1.0.353 registry isolation across the shaders pragma boundary.
    {
        const file = path.join(root, 'shaders/effects/synth/noise/definition.js')
        const { default: exported } = await import(pathToFileURL(file))
        const instance = typeof exported === 'function' ? new exported() : exported
        const choices = renderer.registerEffectWithRuntime({ namespace: 'synth', name: instance.name, instance })
        if (choices && Object.keys(choices).length > 0) await mergeIntoEnums(choices)
        registerStarterOps(['synth.noise'])
    }
    const v2SplatFixture = new Effect({
        name: 'Splat',
        namespace: 'classicNoisedeck',
        func: 'splat',
        globals: {
            enabled: { type: 'boolean', default: true, uniform: 'enabled' },
            mode: { type: 'int', default: 2, uniform: 'mode', choices: { color: 0, displace: 1, invert: 2, negative: 3 } },
            scale: { type: 'float', default: 3, uniform: 'scale', min: 1, max: 5 },
            seed: { type: 'int', default: 1, uniform: 'seed', min: 1, max: 100 },
            color: { type: 'color', default: [1, 1, 1], uniform: 'color' },
            cutoff: { type: 'float', default: 25, uniform: 'cutoff', min: 0, max: 100 },
            speed: { type: 'int', default: 1, uniform: 'speed', min: 0, max: 5 },
            useSpecks: { type: 'boolean', default: true, uniform: 'useSpecks' },
            speckMode: { type: 'int', default: 0, uniform: 'speckMode', choices: { color: 0, displace: 1, invert: 2, negative: 3 } },
            speckScale: { type: 'float', default: 5, uniform: 'speckScale', min: 1, max: 5 },
            speckSeed: { type: 'int', default: 1, uniform: 'speckSeed', min: 1, max: 100, inheritsSeed: true },
            speckColor: { type: 'color', default: [0.8, 0.8, 0.8], uniform: 'speckColor' },
            speckCutoff: { type: 'float', default: 70, uniform: 'speckCutoff', min: 0, max: 100 },
            speckSpeed: { type: 'int', default: 1, uniform: 'speckSpeed', min: 0, max: 5 },
        },
        passes: [{ name: 'main', program: 'splat', inputs: { inputTex: 'inputTex' }, outputs: { fragColor: 'outputTex' } }],
    })
    const fixtureChoices = renderer.registerEffectWithRuntime({ namespace: 'classicNoisedeck', name: 'Splat', instance: v2SplatFixture })
    if (fixtureChoices && Object.keys(fixtureChoices).length > 0) await mergeIntoEnums(fixtureChoices)

    // Exact 1.0.353 (git 7c1ec227) definitions for synth/noise and classicNoisedeck/splat:
    // notably, 1.0.353 splat.speckSeed carries no `inheritsSeed`.
    const v10353Noise = new Effect({
        name: 'Noise',
        namespace: 'synth',
        func: 'noise',
        starter: true,
        globals: {
            type: { type: 'int', default: 10, choices: { constant: 0, linear: 1, hermite: 2, catmullRom3x3: 3, catmullRom4x4: 4, bSpline3x3: 5, bSpline4x4: 6, simplex: 10, sine: 11 } },
            octaves: { type: 'int', default: 2, uniform: 'octaves', min: 1, max: 8 },
            scaleX: { type: 'float', default: 75, uniform: 'scaleX', min: 1, max: 100 },
            scaleY: { type: 'float', default: 75, uniform: 'scaleY', min: 1, max: 100 },
            seed: { type: 'int', default: 1, uniform: 'seed', min: 1, max: 100 },
            wrap: { type: 'boolean', default: true, uniform: 'wrap' },
            ridges: { type: 'boolean', default: false, uniform: 'ridges' },
            loopOffset: { type: 'int', default: 300, choices: { 'Shapes:': null, circle: 10, triangle: 20, diamond: 30, square: 40, pentagon: 50, hexagon: 60, heptagon: 70, octagon: 80, nonagon: 90, decagon: 100, hendecagon: 110, dodecagon: 120, 'Directional:': null, horizontalScan: 200, verticalScan: 210, 'Misc:': null, noise: 300, rings: 400, sine: 410 } },
            loopScale: { type: 'float', default: 75, uniform: 'loopScale', min: 1, max: 100 },
            speed: { type: 'int', default: 25, uniform: 'speed', min: -100, max: 100, zero: 0 },
            colorMode: { type: 'int', default: 1, uniform: 'colorMode', choices: { mono: 0, rgb: 1 } },
        },
        passes: [{ name: 'main', program: 'noise', outputs: { fragColor: 'outputTex' } }],
    })
    const v10353Splat = new Effect({
        name: 'Splat',
        namespace: 'classicNoisedeck',
        func: 'splat',
        globals: {
            enabled: { type: 'boolean', default: true, uniform: 'enabled' },
            mode: { type: 'int', default: 2, uniform: 'mode', choices: { color: 0, displace: 1, invert: 2, negative: 3 } },
            scale: { type: 'float', default: 3, uniform: 'scale', min: 1, max: 5 },
            seed: { type: 'int', default: 1, uniform: 'seed', min: 1, max: 100 },
            color: { type: 'color', default: [1, 1, 1], uniform: 'color' },
            cutoff: { type: 'float', default: 25, uniform: 'cutoff', min: 0, max: 100 },
            speed: { type: 'int', default: 1, uniform: 'speed', min: 0, max: 5 },
            useSpecks: { type: 'boolean', default: true, uniform: 'useSpecks' },
            speckMode: { type: 'int', default: 0, uniform: 'speckMode', choices: { color: 0, displace: 1, invert: 2, negative: 3 } },
            speckScale: { type: 'float', default: 5, uniform: 'speckScale', min: 1, max: 5 },
            speckSeed: { type: 'int', default: 1, uniform: 'speckSeed', min: 1, max: 100 },
            speckColor: { type: 'color', default: [0.8, 0.8, 0.8], uniform: 'speckColor' },
            speckCutoff: { type: 'float', default: 70, uniform: 'speckCutoff', min: 0, max: 100 },
            speckSpeed: { type: 'int', default: 1, uniform: 'speckSpeed', min: 0, max: 5 },
        },
        passes: [{ name: 'main', program: 'splat', inputs: { inputTex: 'inputTex' }, outputs: { fragColor: 'outputTex' } }],
    })

    const pragmaRenderer = new CanvasRenderer({
        legacyShadersProvider: {
            '1.0.353': {
                manifest: {
                    'synth/noise': { starter: true },
                    'classicNoisedeck/splat': {},
                },
                loadEffect: async (effectId) => (effectId === 'synth/noise' ? v10353Noise : v10353Splat),
            },
        },
    })

    const plain = v => (v && typeof v === 'object' && '_varRef' in v ? v.value : v)
    function measureDraws(src, edition = null) {
        globalThis.__seededDrawLog = []
        const compiled = edition ? withLegacyEdition(edition, () => compile(src)) : compile(src)
        const draws = globalThis.__seededDrawLog.map(d => `${d.seed}|${d.key}|${d.u}`)
        globalThis.__seededDrawLog = undefined
        const steps = stepsOf(compiled.plans || []).filter(s => !s.op.startsWith('_'))
        const values = steps.map(s => ({
            op: s.op,
            drawn: Object.fromEntries(
                [...Object.keys(s.randomSources ?? {}), ...Object.keys(s.inheritedSeeds ?? {})]
                    .sort()
                    .map(k => [k, plain(s.args[k])])
            ),
        }))
        return { compiled, errors: errors(compiled), draws, values }
    }

    const BODY_V2 = [
        'search synth, classicNoisedeck',
        'gamut p3',
        'seed 11',
        'noise(scaleX: rand(1, 9)).splat(cutoff: rand(0, 1)).write(o0)',
        'maybe(0.5) {',
        '  noise(octaves: randInt(1, 8)).write(o1)',
        '}',
        'render(o0)',
    ].join('\n')
    const BODY_V10353 = BODY_V2.replace('search synth, classicNoisedeck\n', 'search synth, classicNoisedeck\nshaders 1.0.353\n')

    const EXPECTED_D2 = [
        '11|synth.noise@noise_1/scaleX|821049791',
        '11|synth.noise@noise_1/seed/inherit|280111452',
        '11|classicNoisedeck.splat@splat_1/cutoff|4192446123',
        '11|classicNoisedeck.splat@splat_1/seed/inherit|3462769755',
        '11|classicNoisedeck.splat@splat_1/speckSeed/inherit|666789312',
        '11|maybe_1/decide|1547567636',
        '11|maybe_1/synth.noise@noise_2/octaves|4154538938',
        '11|maybe_1/synth.noise@noise_2/seed/inherit|3037899160',
    ]
    const EXPECTED_D1 = EXPECTED_D2.filter(line => !line.includes('/speckSeed/inherit|'))

    // 1 & 3. Baseline 2.x compile before pragma edition loads.
    const d2Before = measureDraws(BODY_V2)
    assert.deepEqual(d2Before.errors, [])
    assert.deepEqual(d2Before.draws, EXPECTED_D2)
    assert.deepEqual(d2Before.values, [
        { op: 'synth.noise', drawn: { scaleX: 2.5293240547180176, seed: 53 } },
        { op: 'classicNoisedeck.splat', drawn: { cutoff: 0.9761298894882202, seed: 56, speckSeed: 13 } },
        { op: 'synth.noise', drawn: { octaves: 3, seed: 61 } },
    ])

    // 1, 2 & 3. Pinned shaders 1.0.353 compile matches D1 golden (no speckSeed inherit draw).
    const edition = await pragmaRenderer._ensureLegacyEditionForDsl('1.0.353', BODY_V10353)
    const d1 = measureDraws(BODY_V10353, edition)
    assert.deepEqual(d1.errors, [])
    assert.equal(d1.compiled.shaders, '1.0.353')
    assert.deepEqual(d1.draws, EXPECTED_D1)
    assert.deepEqual(d1.values, [
        { op: 'synth.noise', drawn: { scaleX: 2.5293240547180176, seed: 53 } },
        { op: 'classicNoisedeck.splat', drawn: { cutoff: 0.9761298894882202, seed: 56 } },
        { op: 'synth.noise', drawn: { octaves: 3, seed: 61 } },
    ])
    const splatStep = stepsOf(d1.compiled.plans).find(s => s.op === 'classicNoisedeck.splat')
    assert.equal(splatStep.args.speckSeed, 1, '1.0.353 splat.speckSeed keeps authored default')

    // 4. Stable compile -> unparse -> recompile with shaders, then gamut, then seed.
    const unparsedOnce = withLegacyEdition(edition, () => unparse(d1.compiled))
    assert.match(unparsedOnce, /^search synth, classicNoisedeck\nshaders 1\.0\.353\ngamut p3\nseed 11\n\n/)
    const d1Again = measureDraws(unparsedOnce, edition)
    assert.deepEqual(d1Again.errors, [])
    assert.deepEqual(d1Again.draws, EXPECTED_D1)
    assert.equal(withLegacyEdition(edition, () => unparse(d1Again.compiled)), unparsedOnce)

    // 5. Session isolation: compiling the 2.x program again in the same process produces D2 identically.
    const d2After = measureDraws(BODY_V2)
    assert.deepEqual(d2After.errors, [])
    assert.deepEqual(d2After.draws, d2Before.draws)
    assert.deepEqual(d2After.values, d2Before.values)
})
