// Whole programs in the golden-vector file: parts, use, maybe, if branches and
// id clashes, each with every draw it makes (seed, key and uint32) and the
// values that its random calls and inherited seeds set. The keys carry the
// occurrence names, so the file fixes the naming rules for every port.
//
// `node shaders/tests/test_seeded_programs.mjs --record` rewrites the
// `programs` section from the current compiler. Record only when the draw
// rules change on purpose.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { register } from 'node:module'
import test from 'node:test'

register(new URL('./seeded-draw-log-hooks.mjs', import.meta.url))

const { CanvasRenderer, compile, registerStarterOps } = await import('../src/index.js')
const { mergeIntoEnums } = await import('../src/lang/enums.js')
const { drawU32 } = await import('../src/lang/draws.js')

const fixtureUrl = new URL('./fixtures/seeded-draws.json', import.meta.url)
const vectors = JSON.parse(readFileSync(fixtureUrl, 'utf8'))

const renderer = new CanvasRenderer()
for (const id of ['filter/tint', 'mixer/blendMode', 'synth/noise', 'synth/solid']) {
    const { default: exported } = await import(`../effects/${id}/definition.js`)
    const instance = typeof exported === 'function' ? new exported() : exported
    const namespace = id.slice(0, id.indexOf('/'))
    const choices = renderer.registerEffectWithRuntime({ namespace, name: instance.name, instance })
    if (choices && Object.keys(choices).length > 0) await mergeIntoEnums(choices)
    if (namespace === 'synth') registerStarterOps([`${namespace}.${instance.func}`])
}

// The programs, in the order the file holds them.
const PROGRAMS = [
    ['ids-and-clashes', 'search synth, filter\nmigration 8\nseed 5\nnoise(scaleX: rand(1, 9), _id: "pond").tint(alpha: rand(), _id: "noise_2").write(o0)\nnoise(scaleX: rand(1, 9)).write(o1)\nnoise(_id: "pond").write(o2)\nrender(o0)'],
    ['part-uses', 'search synth, filter\nmigration 8\nseed 5\npart edge {\n  let a = rand(0, 1)\n  .tint(alpha: a)\n}\nnoise().use(edge).write(o0)\nnoise().use(edge).write(o1)\nrender(o0)'],
    ['part-use-pick', 'search synth, filter\nmigration 8\nseed 5\npart a1 {\n  .tint(alpha: rand())\n}\npart a2 {\n  .tint(alpha: 0.5)\n}\nnoise().use(pick(a1, a2)).write(o0)\nrender(o0)'],
    ['part-use-seed-and-id', 'search synth, filter\nmigration 8\nseed 5\npart gen {\n  noise(scaleX: rand(1, 9)).write(o0)\n}\nuse(gen, _seed: 9)\nuse(gen, _id: "g")\nuse(gen)\nrender(o0)'],
    ['part-with-maybe', 'search synth, filter\nmigration 8\nseed 8\npart scene {\n  let s = rand(1, 9)\n  noise(scaleX: s).write(o0)\n  maybe(0.5) {\n    noise(scaleY: s).write(o1)\n  }\n}\nuse(scene)\nuse(scene)\nrender(o0)'],
    ['nested-use-with-id', 'search synth, filter\nmigration 8\nseed 5\npart inner {\n  .tint(alpha: rand(0, 1))\n}\npart outer {\n  .use(inner, _id: "x")\n}\nnoise().use(outer).write(o0)\nrender(o0)'],
    ['maybe-in-chain', 'search synth, filter\nmigration 8\nseed 3\nnoise(scaleX: rand(1, 9)).maybe(0.5) {\n  .tint(alpha: rand())\n}.write(o0)\nmaybe(rand(0.2, 0.8)) {\n  noise(scaleY: rand(1, 9)).write(o1)\n}\nrender(o0)'],
    ['if-branches', 'search synth, filter\nmigration 8\nseed 5\nif (chance(0.5)) {\n  noise(scaleX: rand(1, 9)).write(o0)\n} elif (chance(rand())) {\n  noise(scaleY: rand(1, 9)).write(o0)\n} else {\n  noise().tint(alpha: rand()).write(o0)\n}\nnoise().write(o1)\nrender(o1)'],
    ['if-nested-in-maybe', 'search synth\nmigration 8\nseed 5\nmaybe(0.5) {\n  if (chance(0.3)) {\n    if (true) {\n      noise(scaleX: rand(1, 9)).write(o0)\n    }\n  }\n}\nif (randInt(0, 1)) {\n  noise().write(o1)\n}\nrender(o1)'],
    ['if-in-part-instances', 'search synth\nmigration 8\nseed 5\npart scene {\n  if (chance(0.5)) {\n    noise(scaleX: rand(1, 9)).write(o0)\n  }\n}\nuse(scene)\nuse(scene)\nif (true) {\n  noise().write(o1)\n}\nrender(o1)'],
    ['duplicate-id', 'search synth\nmigration 8\nseed 2\nnoise(scaleX: rand(1, 9), _id: "a").write(o0)\nnoise(scaleX: rand(1, 9), _id: "a").write(o1)\nrender(o0)'],
    ['inherited-seeds-and-scopes', 'search synth\nmigration 8\nseed 4\nnoise().write(o0)\nnoise(_seed: 9).write(o1)\nnoise(seed: 3).write(o2)\nnoise(scaleX: rand(1, 9, seed: 12)).write(o3)\nrender(o0)']
]

// A drawn value as plain data: a let's value, a number, a boolean, a color or
// a vector.
function plain(value) {
    if (value && typeof value === 'object' && '_varRef' in value) return plain(value.value)
    return value
}

// Every step in plan order, through the plans that a maybe, a use or an if holds.
function stepsOf(plans) {
    return plans.flatMap(plan => [
        ...(plan.chain || []),
        ...stepsOf([...(plan.then || []), ...(plan.elif || []).flatMap(branch => branch.then || []), ...(plan.else || [])])
    ])
}

function record(dsl) {
    globalThis.__seededDrawLog = []
    const compiled = compile(dsl)
    const draws = globalThis.__seededDrawLog
    globalThis.__seededDrawLog = undefined
    const errors = compiled.diagnostics.filter(entry => entry.severity === 'error')
    const elements = stepsOf(compiled.plans).filter(step => !step.op.startsWith('_')).map(step => {
        const drawn = [...Object.keys(step.randomSources ?? {}), ...Object.keys(step.inheritedSeeds ?? {})]
        return { op: step.op, values: Object.fromEntries([...new Set(drawn)].sort().map(name => [name, plain(step.args[name])])) }
    })
    return { errors, warnings: compiled.diagnostics.filter(entry => entry.severity === 'warning').map(entry => entry.code), draws, elements }
}

if (process.argv.includes('--record')) {
    vectors.programs = PROGRAMS.map(([name, dsl]) => {
        const { errors, warnings, draws, elements } = record(dsl)
        if (errors.length) throw new Error(`${name}: ${errors.map(entry => `${entry.code} ${entry.message}`).join('; ')}`)
        return { name, dsl, warnings, draws, elements }
    })
    writeFileSync(fixtureUrl, JSON.stringify(vectors, null, 2) + '\n')
    console.log(`recorded ${vectors.programs.length} programs`)
} else {
    test('the file holds every program, in order', () => {
        assert.deepEqual((vectors.programs || []).map(program => [program.name, program.dsl]), PROGRAMS)
    })

    test('the programs cover parts, use, maybe, if branches and id clashes', () => {
        const keys = vectors.programs.flatMap(program => program.draws.map(draw => draw.key))
        for (const pattern of [/use@use_\d+\//, /\/part$/, /^part:gen\//, /use@g\//, /use@x\//, /maybe_\d+\/decide$/, /if_\d+\/cond\d+/, /if_\d+\/b\d+\//, /@noise_2'\//, /@pond\//, /\/seed\/inherit$/, /^pin$/]) {
            assert.ok(keys.some(key => pattern.test(key)), `a key matches ${pattern}`)
        }
        assert.ok(vectors.programs.some(program => program.warnings.includes('S014')), 'a clash warning')
        assert.ok(vectors.programs.some(program => program.warnings.includes('S010')), 'a duplicate id')
    })

    for (const program of vectors.programs || []) {
        test(`${program.name}: every draw, warning and drawn value matches the file`, () => {
            const { errors, warnings, draws, elements } = record(program.dsl)
            assert.deepEqual(errors, [])
            assert.deepEqual(warnings, program.warnings)
            assert.deepEqual(draws, program.draws)
            assert.deepEqual(elements, program.elements)
            for (const { seed, key, u } of program.draws) assert.equal(drawU32(seed, key), u, key)
        })
    }
}
