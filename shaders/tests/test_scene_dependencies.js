import assert from 'node:assert/strict'
import test from 'node:test'
import { compile, unparse } from '../src/lang/index.js'
import { withOpsMap } from '../src/lang/ops.js'
import { analyzeSceneDependencies } from '../src/lang/validator.js'

const producer = 'scene(mesh("box")).write(o1)'
const filter = 'read(o1).blur().write(o2)'
const consumer = 'scene(mesh("plane").material(surface(o2))).write(o0)'

function program(...lines) {
    const effects = {
        'filter.blur': { name: 'blur', args: [] },
        'filter.mix': { name: 'mix', args: [{ name: 'tex', type: 'surface' }] }
    }
    const result = withOpsMap(effects, () => compile(['search synth, filter', ...lines, 'render(o0)'].join('\n')))
    assert.deepEqual(result.diagnostics.filter(d => d.severity === 'error'), [])
    return result
}

test('every scene → filter → scene permutation has the same current-frame order without changing source identity', () => {
    for (const lines of [
        [producer, filter, consumer], [producer, consumer, filter],
        [filter, producer, consumer], [filter, consumer, producer],
        [consumer, producer, filter], [consumer, filter, producer]
    ]) {
        const compiled = program(...lines)
        const before = unparse(compiled)
        const steps = compiled.plans.map(plan => plan.chain[0])
        const { order, diagnostics } = analyzeSceneDependencies(compiled.plans)
        assert.deepEqual(diagnostics, [])
        assert.deepEqual(order.map(i => lines[i]), [producer, filter, consumer])
        assert.equal(unparse(compiled), before)
        steps.forEach((step, i) => assert.equal(compiled.plans[i].chain[0], step))
    }
})

test('active plans retain source order for ties and respect intermediate writes and named reads', () => {
    const named = 'read(o3).mix(tex: read(o1)).write(o2)'
    const p = program(consumer, named, 'read(o4).write(o5)', 'scene(mesh("box")).write(o1).write(o6)')
    assert.deepEqual(analyzeSceneDependencies(p.plans), { order: [2, 3, 1, 0], diagnostics: [] })
    const versioned = program(consumer, filter, producer, 'read(o4).write(o1)')
    assert.deepEqual(analyzeSceneDependencies(versioned.plans).order, [2, 1, 0, 3])
    const prior = program(producer, filter, 'read(o4).write(o1)', consumer)
    assert.deepEqual(analyzeSceneDependencies(prior.plans).order, [0, 1, 2, 3])
    const latest = program(producer, 'read(o4).write(o1)', filter, consumer, 'read(o5).write(o4)')
    assert.deepEqual(analyzeSceneDependencies(latest.plans).order, [0, 4, 1, 2, 3])
})

test('implicit cycles report a read inside the cycle, never an earlier dependent', () => {
    const a = 'scene(mesh("box").material(surface(o0))).write(o1)'
    const p = program('read(o0).write(o5)', a, filter, consumer)
    const { order, diagnostics } = analyzeSceneDependencies(p.plans)
    assert.deepEqual(order, [])
    assert.equal(diagnostics.length, 1)
    const [error] = diagnostics
    assert.equal(error.code, 'S005')
    assert.equal(error.severity, 'error')
    assert.match(error.message, /cycle/i)
    const { line, column } = error.location
    const source = new Map([[3, a], [4, filter], [5, consumer]]).get(line)
    assert.ok(source)
    assert.ok(source.slice(column - 1).startsWith((line === 4 ? 'read(' : 'surface(') + error.identifier + ')'))
})

test('explicit history cuts only the marked read, leaving the other consumers current', () => {
    const loop = 'scene(mesh("box").material(surface(o0))).write(o1)'
    const p = program(consumer, 'read(o0).write(o3)', filter, loop)
    const history = p.plans[3].chain[0]
    assert.deepEqual(analyzeSceneDependencies(p.plans, (step, ref) => step === history && ref.name === 'o0'),
        { order: [3, 2, 0, 1], diagnostics: [] })
    assert.equal(analyzeSceneDependencies(p.plans).diagnostics.length, 1)
    const self = program(producer, 'scene(environment(o2)).write(o2)')
    const [error] = analyzeSceneDependencies(self.plans).diagnostics
    assert.deepEqual(error.location, { line: 3, column: 7 })
    assert.equal(error.identifier, 'o2')
    assert.deepEqual(analyzeSceneDependencies(self.plans, (_, ref) => ref.name === 'o2').order, [0, 1])
})

test('volume and deformation reads follow their producers, unrelated simulation is left alone', () => {
    const p = program('scene(volume(vol0)).write(o2)', 'read3d(vol1, geo1).write3d(vol0, geo0)',
        'scene(mesh("box").deform(mode: "heightMap", heightMap: o2, strength: 1)).write(o1)',
        'read(o4).write(o5)', 'read(o5).write(o4)')
    assert.deepEqual(analyzeSceneDependencies(p.plans), { order: [1, 0, 2, 3, 4], diagnostics: [] })
})

test('scatter follows its mask producer, skipped reads do not create cycles or activate a second scene', () => {
    const p = program('scene(scatter(layout: "mask", source: o1, count: 3, sprite())).write(o2)',
        'read(o2, _skip: true).mix(tex: read(o3)).write(o1)', 'scene(mesh("box")).write(o3)')
    assert.deepEqual(analyzeSceneDependencies(p.plans), { order: [2, 1, 0], diagnostics: [] })
    p.plans[2].chain[0].args._skip = true
    assert.deepEqual(analyzeSceneDependencies(p.plans), { order: [0, 1, 2], diagnostics: [] })
})

test('cyclic built-in reads retain their source locations in both dimensions', () => {
    for (const [loop, scene, name] of [
        ['read(o2).write(o2)', consumer, 'o2'],
        ['read3d(vol0, geo1).write3d(vol0, geo0)', 'scene(volume(vol0)).write(o2)', 'vol0']
    ]) {
        const p = program(producer, loop, scene)
        const [error] = analyzeSceneDependencies(p.plans).diagnostics
        assert.deepEqual(error.location, { line: 3, column: 1 })
        assert.equal(error.identifier, name)
    }
})

test('ordinary and single-scene programs retain source order, S015 and simulation state', () => {
    const late = program(consumer, filter)
    const state = program('read(o2).write(o3)', consumer, 'read(o3).write(o2)')
    const ordinary = program('read(o0).write(o1)', 'read(o1).write(o0)')
    for (const compiled of [late, state, ordinary]) {
        const before = structuredClone(compiled.diagnostics)
        assert.deepEqual(analyzeSceneDependencies(compiled.plans), {
            order: compiled.plans.map((_, i) => i), diagnostics: []
        })
        assert.deepEqual(compiled.diagnostics, before)
    }
    assert.deepEqual(late.diagnostics.map(d => [d.code, d.identifier]), [['S015', 'o2']])
    assert.deepEqual(state.diagnostics, [])
})
