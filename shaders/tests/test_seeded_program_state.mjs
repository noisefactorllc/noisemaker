import assert from 'node:assert/strict'
import test from 'node:test'
import { CanvasRenderer, compile, registerStarterOps, unparse } from '../src/index.js'
import { mergeIntoEnums } from '../src/lang/enums.js'
import { chanceFrom, drawU32, randFrom } from '../src/lang/draws.js'
import { compiledRecompileKey } from '../src/lang/seeding.js'
import { ProgramState } from '../../demo/shaders/lib/program-state.js'

const renderer = new CanvasRenderer()
for (const [namespace, name, path] of [['synth', 'Noise', 'synth/noise'], ['synth', 'Solid', 'synth/solid'], ['synth', 'Cell', 'synth/cell'], ['filter', 'Edge', 'filter/edge'], ['filter', 'Posterize', 'filter/posterize'], ['filter', 'Tint', 'filter/tint'], ['filter', 'Stipple', 'filter/stipple']]) {
    const instance = (await import(`../effects/${path}/definition.js`)).default
    const choices = renderer.registerEffectWithRuntime({ namespace, name, instance })
    if (choices && Object.keys(choices).length > 0) await mergeIntoEnums(choices)
}
registerStarterOps(['synth.noise', 'synth.solid', 'synth.cell'])

// ProgramState with a host that holds the DSL and has no running pipeline.
function stateFor(dsl) {
    const host = { currentDsl: dsl, pipeline: null, enums: {} }
    const state = new ProgramState({ renderer: host })
    state.fromDsl(dsl)
    const events = []
    state.on('seedchange', e => events.push(['seedchange', e]))
    state.on('recompileNeeded', e => events.push(['recompileNeeded', e]))
    return { host, state, events }
}
const value = (state, param, step = 'step_0') => state.getValue(step, param)

test('editing opacity preserves signed and over-white color through save and reload', () => {
    for (const color of [[1.093, -0.2267, -0.1501], [2, 2, 2]]) {
        const { state } = stateFor(`search synth\ngamut p3\nsolid(color: [${color}]).write(o0)\nrender(o0)`)
        state.setValue('step_0', 'alpha', 0.8)
        const saved = state.toDsl()
        assert.equal(compile(saved).gamut, 'p3')
        const reloaded = stateFor(saved).state
        assert.deepEqual(value(reloaded, 'color'), color)
        assert.equal(value(reloaded, 'alpha'), 0.8)
    }
})

test('getSeed reads the seed directive', () => {
    assert.equal(stateFor('search synth\nnoise().write(o0)').state.getSeed(), null)
    assert.equal(stateFor('search synth\nseed 7\nnoise().write(o0)').state.getSeed(), 7)
})

test('setSeed writes the directive and updates the drawn values without a recompile', () => {
    const { host, state, events } = stateFor('search synth\nseed 7\nnoise(scaleY: rand(1, 10)).write(o0)')
    const before = value(state, 'scaleY')
    const dsl = state.setSeed(8)
    assert.match(dsl, /^search synth\nseed 8\n/)
    assert.equal(host.currentDsl, dsl)
    assert.equal(state.getSeed(), 8)
    assert.notEqual(value(state, 'scaleY'), before)
    assert.equal(value(state, 'scaleY'), compile(dsl).plans[0].chain[0].args.scaleY)
    assert.match(dsl, /scaleY: rand\(1, 10\)/)
    assert.deepEqual(events.map(e => e[0]), ['seedchange'])
    assert.equal(events[0][1].recompile, false)
})

test('setSeed adds a directive to a program without one', () => {
    const { state } = stateFor('search synth\nnoise(scaleY: rand(1, 10)).write(o0)')
    assert.match(state.setSeed(5), /^search synth\nseed 5\n/)
    assert.throws(() => state.setSeed(-1), RangeError)
})

test('a seed change that changes structure asks for a recompile', () => {
    const dsl = 'search synth, filter\nseed 0\nnoise()\nmaybe(0.5) {\n    .posterize()\n}\n.write(o0)'
    const taken = s => chanceFrom(drawU32(s, 'maybe_1/decide'), 0.5)
    let other = 1
    while (taken(other) === taken(0)) other++
    const { state, events } = stateFor(dsl)
    state.setSeed(other)
    assert.ok(events.some(e => e[0] === 'recompileNeeded'))
    assert.equal(events.find(e => e[0] === 'seedchange')[1].recompile, true)
})

test('reseed sets a fresh whole-number seed', () => {
    const { state } = stateFor('search synth\nnoise().write(o0)')
    const seed = state.reseed()
    assert.ok(Number.isInteger(seed) && seed >= 0 && seed <= 4294967295)
    assert.equal(state.getSeed(), seed)
})

test('getBinding names random and inherited parameters', () => {
    const { state } = stateFor('search synth\nseed 1\nlet s = rand(1, 10)\nnoise(scaleY: rand(1, 10), scaleX: s, octaves: 3).write(o0)')
    assert.equal(state.getBinding('step_0', 'scaleY').kind, 'random')
    assert.deepEqual(state.getBinding('step_0', 'scaleX'), { kind: 'random', let: 's' })
    assert.equal(state.getBinding('step_0', 'seed').kind, 'inherited-seed')
    assert.equal(state.getBinding('step_0', 'octaves'), null)
})

test('a random color let keeps its binding through save, reseed, pin, and unpin', () => {
    const src = 'search synth\nseed 7\nlet c = randColor()\nsolid(color: c).write(o0)'
    assert.match(unparse(compile(src)), /solid\(color: c\)/)
    const { state } = stateFor(src)
    assert.deepEqual(state.getBinding('step_0', 'color'), { kind: 'random', let: 'c' })
    const before = value(state, 'color')
    assert.match(state.setSeed(8), /solid\(color: c\)/)
    assert.notDeepEqual(value(state, 'color'), before)
    const pinned = value(state, 'color')
    assert.match(state.pin('step_0', 'color'), /let c = randColor\(seed: \d+\)/)
    state.setSeed(9)
    assert.deepEqual(value(state, 'color'), pinned)
    assert.doesNotMatch(state.unpin('step_0', 'color'), /randColor\(seed: \d+\)/)
})

test('a random color let also survives a filter binding and reseed', () => {
    const src = 'search synth, filter\nseed 7\nlet c = randColor()\nsolid().tint(color: c).write(o0)'
    const { state } = stateFor(src)
    assert.match(unparse(compile(src)), /tint\(color: c\)/)
    assert.deepEqual(state.getBinding('step_1', 'color'), { kind: 'random', let: 'c' })
    const before = value(state, 'color', 'step_1')
    assert.match(state.setSeed(8), /tint\(color: c\)/)
    assert.notDeepEqual(value(state, 'color', 'step_1'), before)
})

test('a default-valued random boolean let stays in source and can be pinned', () => {
    const src = 'search synth\nseed 7\nlet r = chance(0.5)\nnoise(ridges: r).write(o0)'
    const { state } = stateFor(src)
    assert.equal(value(state, 'ridges'), false)
    assert.match(unparse(compile(src)), /noise\(ridges: r\)/)
    assert.deepEqual(state.getBinding('step_0', 'ridges'), { kind: 'random', let: 'r' })
    assert.match(state.setSeed(8), /noise\(ridges: r\)/)
    const pinned = value(state, 'ridges')
    assert.match(state.pin('step_0', 'ridges'), /let r = chance\(0\.5, seed: \d+\)/)
    state.setSeed(9)
    assert.equal(value(state, 'ridges'), pinned)
    assert.doesNotMatch(state.unpin('step_0', 'ridges'), /chance\(0\.5, seed: \d+\)/)
})

test('a vector constructor keeps its nested random let through save and reseed', () => {
    const src = 'search synth\nseed 7\nlet r = rand(0, 1)\nsolid(color: vec3(r, 0, 0)).write(o0)'
    const { state } = stateFor(src)
    assert.match(unparse(compile(src)), /solid\(color: vec3\(r, 0, 0\)\)/)
    assert.equal(state.getBinding('step_0', 'color')?.kind, 'random')
    const before = value(state, 'color')
    assert.match(state.setSeed(8), /solid\(color: vec3\(r, 0, 0\)\)/)
    assert.notDeepEqual(value(state, 'color'), before)
    assert.match(state.pin('step_0', 'color'), /let r = rand\(0, 1, seed: \d+\)/)
    const pinned = value(state, 'color')
    state.setSeed(9)
    assert.deepEqual(value(state, 'color'), pinned)
    assert.doesNotMatch(state.unpin('step_0', 'color'), /rand\(0, 1, seed: \d+\)/)
})

test('automation with a random let reports its binding and pins that let', () => {
    const src = 'search synth\nseed 7\nlet lo = rand(0, 0.5)\nnoise(scaleY: osc(sine, min: lo)).write(o0)'
    const { state } = stateFor(src)
    assert.match(unparse(compile(src)), /scaleY: osc\(type: sine, min: lo\)/)
    assert.equal(state.getBinding('step_0', 'scaleY')?.kind, 'random')
    assert.match(state.pin('step_0', 'scaleY'), /let lo = rand\(0, 0\.5, seed: \d+\)/)
    const pinned = value(state, 'scaleY').min
    state.setSeed(99)
    assert.equal(value(state, 'scaleY').min, pinned)
    assert.doesNotMatch(state.unpin('step_0', 'scaleY'), /rand\(0, 0\.5, seed: \d+\)/)
})

test('a part-local let does not hide a later top-level random color binding', () => {
    const src = 'search synth\nseed 7\nlet c = randColor()\npart p {\n  let c = #112233\n  solid(color: c).write(o1)\n}\nuse(p)\nsolid(color: c).write(o0)'
    const { state } = stateFor(src)
    const saved = unparse(compile(src))
    assert.ok(saved.lastIndexOf('solid(color: c)') > saved.indexOf('use(p)'), saved)
    assert.deepEqual(state.getBinding('step_0', 'color'), { kind: 'random', let: 'c' })
    assert.match(state.setSeed(8), /solid\(color: c\)/)
})

test('a part-local random color let keeps its binding and pins in that part', () => {
    const src = 'search synth\nseed 7\npart p {\n  let c = randColor()\n  solid(color: c)\n}\nuse(p).write(o0)'
    const { state } = stateFor(src)
    assert.deepEqual(state.getBinding('step_0', 'color'), { kind: 'random', let: 'c' })
    const before = value(state, 'color')
    assert.match(state.pin('step_0', 'color'), /part p \{\n\s*let c = randColor\(seed: \d+\)/)
    state.setSeed(99)
    assert.deepEqual(value(state, 'color'), before)
    assert.doesNotMatch(state.unpin('step_0', 'color'), /randColor\(seed: \d+\)/)

    const shared = stateFor(src + '\nuse(p).write(o1)').state
    assert.deepEqual(shared.getBinding('step_0', 'color'), { kind: 'random', let: 'c' })
    assert.throws(() => shared.pin('step_0', 'color'), /used more than once/)
})

test('a pinned value stays through reseeds, and unpinning lets it draw again', () => {
    const { state } = stateFor('search synth\nseed 7\nnoise(scaleY: rand(1, 10)).write(o0)')
    const pinnedValue = value(state, 'scaleY')
    assert.match(state.pin('step_0', 'scaleY'), /rand\(1, 10, seed: \d+\)/)
    state.setSeed(123)
    assert.equal(value(state, 'scaleY'), pinnedValue)
    assert.doesNotMatch(state.unpin('step_0', 'scaleY'), /seed: \d+\)/)
    assert.notEqual(value(state, 'scaleY'), pinnedValue)
})

test('pinning a parameter bound to a let pins the let, and every parameter it drives', () => {
    const { state } = stateFor('search synth\nseed 7\nlet s = rand(2, 10)\nnoise(scaleX: s, scaleY: s).write(o0)')
    const before = value(state, 'scaleY')
    assert.match(state.pin('step_0', 'scaleX'), /let s = rand\(2, 10, seed: \d+\)/)
    state.setSeed(99)
    assert.equal(value(state, 'scaleX'), before)
    assert.equal(value(state, 'scaleY'), before)
})

test('unpin keeps the calls another pinned parameter shares', () => {
    const { state } = stateFor('search synth\nseed 7\nlet s = rand(2, 10)\nnoise(scaleX: s, scaleY: s).write(o0)')
    state.pin('step_0', 'scaleX')
    assert.match(state.unpin('step_0', 'scaleX', [['step_0', 'scaleY']]), /seed: \d+/)
})

test('pinning an inherited seed makes it the effect’s own seed', () => {
    const { state } = stateFor('search synth\nseed 7\nnoise().write(o0)')
    const inherited = value(state, 'seed')
    assert.match(state.pin('step_0', 'seed'), new RegExp(`seed: ${inherited}`))
    state.setSeed(1000)
    assert.equal(value(state, 'seed'), inherited)
    assert.equal(state.getBinding('step_0', 'seed'), null)
})

test('a pin in a part used more than once is refused', () => {
    const dsl = 'search synth, filter\nseed 7\npart e {\n    .edge(amount: rand(1, 3))\n}\nnoise().use(e).use(e).write(o0)'
    const { state } = stateFor(dsl)
    assert.throws(() => state.pin('step_1', 'amount'), /used more than once/)
    assert.throws(() => state.pin('step_0', 'octaves'), /not randomized/)
})

test('edits through ProgramState keep random calls, and an edited value replaces its call', () => {
    const { host, state } = stateFor('search synth\nseed 7\nnoise(scaleY: rand(1, 10), octaves: 2).write(o0)')
    state.setValue('step_0', 'octaves', 3)
    const kept = state.toDsl()
    assert.match(kept, /scaleY: rand\(1, 10\)/)
    assert.match(kept, /octaves: 3/)
    state.setValue('step_0', 'scaleY', 5)
    assert.match(state.toDsl(), /scaleY: 5/)
    host.currentDsl = 'search synth\nseed 7\nnoise().write(o0)'
    state.fromDsl(host.currentDsl)
    state.setValue('step_0', 'seed', 42)
    assert.match(state.toDsl(), /seed: 42/)
})

test('_seed survives a ProgramState round trip', () => {
    const { state } = stateFor('search synth\nnoise(_seed: 5, scaleY: rand(1, 10)).write(o0)')
    assert.match(state.toDsl(), /_seed: 5/)
})

test('the renderer reads and sets the seed for hosts without ProgramState', async () => {
    const host = new CanvasRenderer()
    host.currentDsl = 'search synth\nseed 3\nnoise(scaleY: rand(1, 10)).write(o0)'
    assert.equal(host.getSeed(), 3)
    let compiled = null
    host.compile = async dsl => { compiled = dsl; host.currentDsl = dsl; return null }
    await host.setSeed(11)
    assert.match(compiled, /^search synth\nseed 11\n/)
    assert.match(compiled, /scaleY: rand\(1, 10\)/)
    assert.equal(host.getSeed(), 11)
})

test('a pin in a part used once is written into the part', () => {
    const { state } = stateFor('search synth, filter\nseed 7\npart e {\n    .edge(amount: rand(1, 3))\n}\nnoise().use(e).write(o0)')
    const before = value(state, 'amount', 'step_1')
    assert.match(state.pin('step_1', 'amount'), /\.edge\(amount: rand\(1, 3, seed: \d+\)\)/)
    state.setSeed(500)
    assert.equal(value(state, 'amount', 'step_1'), before)
})

test('an undo of a reseed restores the seed, the drawn values and the source', () => {
    const src = 'search synth\nseed 7\nnoise(scaleY: rand(1, 10)).write(o0)'
    const { host, state } = stateFor(src)
    const before = value(state, 'scaleY')
    const snapshot = state.serialize()
    state.setSeed(8)
    assert.notEqual(value(state, 'scaleY'), before)
    state.deserialize(snapshot)
    assert.equal(state.getSeed(), 7)
    assert.equal(host.currentDsl, snapshot.dsl)
    assert.equal(value(state, 'scaleY'), before)
    assert.match(state.toDsl(), /^search synth\nseed 7\n/)
    assert.match(state.toDsl(), /scaleY: rand\(1, 10\)/)
})

test('an undo of a reseed that changed structure asks for a recompile', () => {
    const dsl = 'search synth, filter\nseed 0\nnoise()\nmaybe(0.5) {\n    .posterize()\n}\n.write(o0)'
    const taken = s => chanceFrom(drawU32(s, 'maybe_1/decide'), 0.5)
    let other = 1
    while (taken(other) === taken(0)) other++
    const { host, state, events } = stateFor(dsl)
    const snapshot = state.serialize()
    state.setSeed(other)
    events.length = 0
    state.deserialize(snapshot)
    assert.equal(state.getSeed(), 0)
    assert.equal(host.currentDsl, snapshot.dsl)
    assert.deepEqual(events.map(e => e[0]), ['recompileNeeded'])
})

test('an undo of a reseed that changed a compile-time define asks for a recompile', () => {
    const dsl = s => `search synth\nseed ${s}\nnoise(type: pick(0, 1)).write(o0)`
    let other = 1
    while (compile(dsl(other)).plans[0].chain[0].args.type === compile(dsl(0)).plans[0].chain[0].args.type) other++
    const { host, state, events } = stateFor(dsl(0))
    const type = value(state, 'type')
    const snapshot = state.serialize()
    state.setSeed(other)
    assert.equal(events.find(e => e[0] === 'seedchange')[1].recompile, true)
    events.length = 0
    state.deserialize(snapshot)
    assert.equal(host.currentDsl, snapshot.dsl)
    assert.equal(value(state, 'type'), type)
    assert.deepEqual(events.map(e => e[0]), ['recompileNeeded'])
})

test('a parameter whose expression holds a random call is random, arithmetic included', () => {
    const { state } = stateFor('search synth\nseed 7\nnoise(scaleY: rand(1, 3) * 3, scaleX: 20 + -rand(1, 2), octaves: 3).write(o0)')
    assert.deepEqual(state.getBinding('step_0', 'scaleY'), { kind: 'random' })
    assert.deepEqual(state.getBinding('step_0', 'scaleX'), { kind: 'random' })
    assert.equal(value(state, 'scaleY'), randFrom(drawU32(7, 'synth.noise@noise_1/scaleY/o0'), 1, 3) * 3)
    state.setValue('step_0', 'octaves', 4)
    const saved = state.toDsl()
    assert.match(saved, /scaleY: rand\(1, 3\) \* 3/)
    assert.match(saved, /scaleX: 20 \+ -rand\(1, 2\)/)
    const before = value(state, 'scaleY')
    state.setSeed(8)
    assert.notEqual(value(state, 'scaleY'), before)
    assert.match(stateFor('search synth\nseed 7\nnoise(scaleY: rand(1, 3) * 3).write(o0)').state.pin('step_0', 'scaleY'), /scaleY: rand\(1, 3, seed: \d+\) \* 3/)
})

test('pinning a literal parameter changes neither its value nor the source', () => {
    const source = 'search synth\nseed 7\nnoise(scaleY: rand(1, 10), octaves: 3).write(o0)'
    const { state } = stateFor(source)
    const before = state.toDsl()
    assert.throws(() => state.pin('step_0', 'octaves'), /'octaves' of step_0 is not randomized/)
    assert.equal(value(state, 'octaves'), 3)
    assert.equal(state.getBinding('step_0', 'octaves'), null)
    assert.equal(state.toDsl(), before)
})

test('ProgramState.setSeed() and pin() work on random array literals and vec3 calls', () => {
    const arrSource = 'search synth, filter\nseed 7\nnoise().tint(color: [rand(0, 1), 0, 0]).write(o0)'
    const { state: arrState } = stateFor(arrSource)
    const beforeArr = value(arrState, 'color', 'step_1')
    arrState.setSeed(8)
    assert.equal(arrState.getSeed(), 8)
    assert.notDeepEqual(value(arrState, 'color', 'step_1'), beforeArr)
    const pinnedArr = arrState.pin('step_1', 'color')
    assert.match(pinnedArr, /color: \[rand\(0, 1, seed: \d+\), 0, 0\]/)

    const vecSource = 'search synth, filter\nseed 7\nnoise().tint(color: vec3(rand(0, 1), 0, 0)).write(o0)'
    const { state: vecState } = stateFor(vecSource)
    const beforeVec = value(vecState, 'color', 'step_1')
    vecState.setSeed(8)
    assert.equal(vecState.getSeed(), 8)
    assert.notDeepEqual(value(vecState, 'color', 'step_1'), beforeVec)
    assert.doesNotMatch(vecState.toDsl(), /object Object/)
})

test('ProgramState.setValue() preserves edits on chains following use() or maybe() plans', () => {
    for (const [label, source] of [
        ['use', 'search synth, filter\nseed 3\npart e {\n    edge()\n}\nnoise().use(e).write(o0)\nnoise(scaleX: 10).write(o1)\nrender(o1)'],
        ['maybe', 'search synth, filter\nseed 3\nnoise()\nmaybe(1) {\n    .edge()\n}\n.write(o0)\nnoise(scaleX: 10).write(o1)\nrender(o1)'],
    ]) {
        const { state } = stateFor(source)
        const originalSeed3 = value(state, 'seed', 'step_3')
        const originalSeed0 = value(state, 'seed', 'step_0')
        assert.notEqual(originalSeed3, originalSeed0, label)
        state.setValue('step_3', 'scaleX', 42)
        const saved = state.toDsl()
        const recompiled = compile(saved)
        assert.equal(recompiled.plans[1].chain[0].args.scaleX, 42, `${label}:\n${saved}`)
        assert.equal(recompiled.plans[1].chain[0].args.seed, originalSeed3, `${label} must not overwrite step_3 seed:\n${saved}`)
    }
})

test('shared and redeclared top-level lets pin without false multi-use part errors', () => {
    // Shared top-level let inside random expressions on two parameters
    {
        const { state } = stateFor('search synth\nseed 7\nlet s = rand(2, 10)\nnoise(scaleX: s + rand(0, 1), scaleY: s + rand(0, 1)).write(o0)')
        const beforeX = value(state, 'scaleX')
        const dsl = state.pin('step_0', 'scaleX')
        assert.match(dsl, /let s = rand\(2, 10, seed: \d+\)/)
        state.setSeed(99)
        assert.equal(value(state, 'scaleX'), beforeX)
    }
    // Shared top-level let used as a random argument bound across two parameters
    {
        const { state } = stateFor('search synth\nseed 7\nlet a = rand(1, 5)\nnoise(scaleX: rand(0, a), scaleY: rand(0, a)).write(o0)')
        const beforeX = value(state, 'scaleX')
        const dsl = state.pin('step_0', 'scaleX')
        assert.match(dsl, /let a = rand\(1, 5, seed: \d+\)/)
        state.setSeed(99)
        assert.equal(value(state, 'scaleX'), beforeX)
    }
    // Redeclared top-level let across two chains
    {
        const src = 'search synth\nseed 7\nlet s = rand(2, 10)\nnoise(scaleX: s + rand(0, 1)).write(o0)\nlet s = rand(20, 30)\nnoise(scaleX: s + rand(0, 1)).write(o1)'
        const { state } = stateFor(src)
        const before0 = value(state, 'scaleX', 'step_0')
        const before2 = value(state, 'scaleX', 'step_2')
        const dsl = state.pin('step_2', 'scaleX')
        assert.match(dsl, /let s = rand\(2, 10\)\n/)
        assert.match(dsl, /let s = rand\(20, 30, seed: \d+\)/)
        state.setSeed(99)
        assert.notEqual(value(state, 'scaleX', 'step_0'), before0)
        assert.equal(value(state, 'scaleX', 'step_2'), before2)
    }
})

test('part-local random lets report bindings, pin in their own scope, and refuse multi-use parts', () => {
    // Single-use part-local random let
    {
        const dsl = 'search synth\nseed 7\npart cellBase {\n    let scale = randInt(40, 90)\n    cell(scale: scale)\n}\nuse(cellBase).write(o0)'
        const { state } = stateFor(dsl)
        const before = value(state, 'scale')
        assert.deepEqual(state.getBinding('step_0', 'scale'), { kind: 'random', let: 'scale' })
        const pinned = state.pin('step_0', 'scale')
        assert.match(pinned, /part cellBase \{\n    let scale = randInt\(40, 90, seed: \d+\)/)
        state.setSeed(99)
        assert.equal(value(state, 'scale'), before)
    }
    // Shadowed top-level let stays untouched when pinning the part-local let
    {
        const dsl = 'search synth\nseed 7\nlet scale = randInt(1, 5)\npart cellBase {\n    let scale = randInt(40, 90)\n    cell(scale: scale)\n}\nuse(cellBase).write(o0)'
        const { state } = stateFor(dsl)
        const before = value(state, 'scale')
        assert.deepEqual(state.getBinding('step_0', 'scale'), { kind: 'random', let: 'scale' })
        const pinned = state.pin('step_0', 'scale')
        assert.match(pinned, /let scale = randInt\(1, 5\)\n/)
        assert.match(pinned, /part cellBase \{\n    let scale = randInt\(40, 90, seed: \d+\)/)
        state.setSeed(99)
        assert.equal(value(state, 'scale'), before)
    }
    // Multi-use part-local random let is refused
    {
        const dsl = 'search synth\nseed 7\npart cellBase {\n    let scale = randInt(40, 90)\n    cell(scale: scale)\n}\nuse(cellBase).write(o0)\nuse(cellBase).write(o1)'
        const { state } = stateFor(dsl)
        assert.deepEqual(state.getBinding('step_0', 'scale'), { kind: 'random', let: 'scale' })
        assert.throws(() => state.pin('step_0', 'scale'), /used more than once/)
    }
    // Literal use argument overriding a part-local random let is not randomized
    {
        const dsl = 'search synth\nseed 7\npart cellBase {\n    let scale = randInt(40, 90)\n    cell(scale: scale)\n}\nuse(cellBase, scale: 70).write(o0)'
        const { state } = stateFor(dsl)
        assert.equal(state.getBinding('step_0', 'scale'), null)
        assert.throws(() => state.pin('step_0', 'scale'), /not randomized/)
    }
    // Literal part-local let shadowing a random top-level let is not randomized
    {
        const dsl = 'search synth\nseed 7\nlet scale = randInt(1, 5)\npart cellBase {\n    let scale = 70\n    cell(scale: scale)\n}\nuse(cellBase).write(o0)'
        const { state } = stateFor(dsl)
        assert.equal(state.getBinding('step_0', 'scale'), null)
        assert.throws(() => state.pin('step_0', 'scale'), /not randomized/)
    }
    // Random use argument overriding a part-local random let pins the use argument, not the part
    {
        const dsl = 'search synth\nseed 7\npart cellBase {\n    let scale = randInt(40, 90)\n    cell(scale: scale)\n}\nuse(cellBase, scale: randInt(1, 10)).write(o0)'
        const { state } = stateFor(dsl)
        const before = value(state, 'scale')
        const pinned = state.pin('step_0', 'scale')
        assert.match(pinned, /let scale = randInt\(40, 90\)\n/)
        assert.match(pinned, /use\(cellBase, scale: randInt\(1, 10, seed: \d+\)\)/)
        state.setSeed(99)
        assert.equal(value(state, 'scale'), before)
    }
})

test('ProgramState.pin() writes and preserves inherited effect seeds across use() and maybe() chains', () => {
    // 1. Top-level starter and post-use filter in a chain containing use(p)
    {
        const dsl = 'search synth, filter\nseed 7\npart p {\n    .tint(alpha: rand())\n}\nnoise().use(p).stipple(density: rand(0.1, 0.9)).write(o0)'
        const { state } = stateFor(dsl)
        const seed0 = value(state, 'seed', 'step_0')
        const seed2 = value(state, 'seed', 'step_2')
        const density2 = value(state, 'density', 'step_2')
        state.pin('step_0', 'seed')
        state.pin('step_2', 'density')
        const pinned = state.pin('step_2', 'seed')
        assert.match(pinned, new RegExp(`noise\\(seed: ${seed0}\\)`))
        assert.match(pinned, new RegExp(`\\.stipple\\(density: rand\\(0\\.1, 0\\.9, seed: \\d+\\), seed: ${seed2}\\)`))
        assert.equal(state.getBinding('step_0', 'seed'), null)
        assert.equal(state.getBinding('step_2', 'seed'), null)
        state.setSeed(99)
        assert.equal(value(state, 'seed', 'step_0'), seed0)
        assert.equal(value(state, 'seed', 'step_2'), seed2)
        assert.equal(value(state, 'density', 'step_2'), density2)
        const reopened = stateFor(state.toDsl()).state
        assert.equal(value(reopened, 'seed', 'step_0'), seed0)
        assert.equal(value(reopened, 'seed', 'step_2'), seed2)
        assert.equal(reopened.toDsl(), state.toDsl())
    }

    // 2. Top-level starter and body filter inside mid-chain maybe(1)
    {
        const dsl = 'search synth, filter\nseed 7\nnoise().maybe(1) {\n    .stipple()\n}.write(o0)'
        const { state } = stateFor(dsl)
        const seed0 = value(state, 'seed', 'step_0')
        const seed1 = value(state, 'seed', 'step_1')
        state.pin('step_0', 'seed')
        const pinned = state.pin('step_1', 'seed')
        assert.match(pinned, new RegExp(`noise\\(seed: ${seed0}\\)`))
        assert.match(pinned, new RegExp(`\\.stipple\\(seed: ${seed1}\\)`))
        state.setSeed(99)
        assert.equal(value(state, 'seed', 'step_0'), seed0)
        assert.equal(value(state, 'seed', 'step_1'), seed1)
        const reopened = stateFor(state.toDsl()).state
        assert.equal(value(reopened, 'seed', 'step_1'), seed1)
        assert.equal(reopened.toDsl(), state.toDsl())
    }

    // 3. Single-use part (both starter and filter) pins inherited seed into the part body
    {
        const starterPart = 'search synth\nseed 7\npart p {\n    noise()\n}\nuse(p).write(o0)'
        const { state: s0 } = stateFor(starterPart)
        const seed0 = value(s0, 'seed', 'step_0')
        const pinned0 = s0.pin('step_0', 'seed')
        assert.match(pinned0, new RegExp(`part p \\{\\n    noise\\(seed: ${seed0}\\)\\n\\}`))
        s0.setSeed(99)
        assert.equal(value(s0, 'seed', 'step_0'), seed0)

        const filterPart = 'search synth, filter\nseed 7\npart p {\n    .stipple()\n}\nnoise().use(p).write(o0)'
        const { state: s1 } = stateFor(filterPart)
        const seed1 = value(s1, 'seed', 'step_1')
        const pinned1 = s1.pin('step_1', 'seed')
        assert.match(pinned1, new RegExp(`part p \\{\\n    \\.stipple\\(seed: ${seed1}\\)\\n\\}`))
        s1.setSeed(99)
        assert.equal(value(s1, 'seed', 'step_1'), seed1)
    }
})

test('multi-use part refusal counts through enclosing parts, untaken maybe(), and use(pick()) for both random calls and inherited seeds', () => {
    // Direct multi-use part refuses inherited-seed pin
    {
        const dsl = 'search synth, filter\nseed 7\npart p {\n    .stipple()\n}\nnoise().use(p).write(o0)\nnoise().use(p).write(o1)'
        const { state } = stateFor(dsl)
        assert.throws(() => state.pin('step_1', 'seed'), /used more than once/)
    }

    // Nested multi-use part refuses inherited-seed and random pins
    {
        const dsl = 'search synth, filter\nseed 7\npart inner {\n    .stipple()\n    .tint(alpha: rand())\n}\npart outer {\n    .use(inner)\n}\nnoise().use(outer).write(o0)\nnoise().use(outer).write(o1)'
        const { state } = stateFor(dsl)
        assert.throws(() => state.pin('step_1', 'seed'), /used more than once/)
        assert.throws(() => state.pin('step_2', 'alpha'), /used more than once/)
    }

    // Second use inside an untaken maybe(0) still counts as a second instance
    {
        const dsl = 'search synth, filter\nseed 7\npart p {\n    .tint(alpha: rand())\n    .stipple()\n}\nnoise().use(p).write(o0)\nnoise().maybe(0) {\n    .use(p)\n}.write(o1)'
        const { state } = stateFor(dsl)
        assert.throws(() => state.pin('step_1', 'alpha'), /used more than once/)
        assert.throws(() => state.pin('step_2', 'seed'), /used more than once/)
    }

    // Second reference inside use(pick(p, q)) counts as a second instance
    {
        const dsl = 'search synth, filter\nseed 7\npart p {\n    .tint(alpha: rand())\n}\npart q {\n    .edge()\n}\nnoise().use(p).write(o0)\nnoise().use(pick(p, q)).write(o1)'
        const { state } = stateFor(dsl)
        assert.throws(() => state.pin('step_1', 'alpha'), /used more than once/)
    }

    // Unused enclosing part does not inflate the live instance count
    {
        const dsl = 'search synth, filter\nseed 7\npart p {\n    .tint(alpha: rand())\n}\npart unused {\n    .use(p)\n}\nnoise().use(p).write(o0)'
        const { state } = stateFor(dsl)
        const before = value(state, 'alpha', 'step_1')
        assert.match(state.pin('step_1', 'alpha'), /rand\(seed: \d+\)/)
        state.setSeed(99)
        assert.equal(value(state, 'alpha', 'step_1'), before)
    }
})

test('ProgramState.setValue(), pin(), toDsl(), and fromDsl() preserve edits and keep untouched random draws across use() and maybe()', () => {
    // 1. Top-level setValue before use(p) survives toDsl(), pin(), and fromDsl(), while random sibling draws stay live
    {
        const dsl = 'search synth, filter\nseed 7\npart p {\n    .tint(alpha: rand(), color: [rand(), 0, 0])\n}\nnoise(scaleY: rand(1, 3) * 3, octaves: 2).use(p).maybe(1) {\n    .edge(amount: rand(1, 5))\n}.write(o0)'
        const { state } = stateFor(dsl)
        state.setValue('step_0', 'octaves', 5)
        const saved = state.toDsl()
        assert.match(saved, /scaleY: rand\(1, 3\) \* 3/)
        assert.match(saved, /octaves: 5/)
        assert.match(saved, /color: \[rand\(\), 0, 0\]/)

        const pinnedAlpha = value(state, 'alpha', 'step_1')
        const pinned = state.pin('step_1', 'alpha')
        assert.match(pinned, /octaves: 5/)
        assert.equal(value(state, 'octaves', 'step_0'), 5)
        state.setSeed(99)
        assert.equal(value(state, 'octaves', 'step_0'), 5)
        assert.equal(value(state, 'alpha', 'step_1'), pinnedAlpha)

        // Editing a random call in a single-use part and in maybe(1) persists through toDsl/fromDsl
        state.setValue('step_1', 'alpha', 0.25)
        state.setValue('step_2', 'amount', 3.5)
        const edited = state.toDsl()
        const reopened = stateFor(edited).state
        assert.equal(value(reopened, 'alpha', 'step_1'), 0.25)
        assert.equal(value(reopened, 'amount', 'step_2'), 3.5)
        assert.equal(reopened.toDsl(), edited)
    }

    // 2. Editing an inherited seed to the effect default keeps seed: explicit
    {
        const dsl = 'search synth, filter\nseed 7\npart p {\n    .tint(alpha: rand())\n}\nnoise().use(p).write(o0)'
        const { state } = stateFor(dsl)
        state.setValue('step_0', 'seed', 1)
        const saved = state.toDsl()
        assert.match(saved, /noise\(seed: 1\)/)
        assert.equal(value(stateFor(saved).state, 'seed', 'step_0'), 1)
    }

    // 3. Editing a positional argument on a direct call or let call promotes cleanly without duplicate bindings
    {
        const directDsl = 'search synth, filter\nseed 7\npart p {\n    .tint(alpha: rand())\n}\nnoise(2).use(p).write(o0)'
        const { state: sDirect } = stateFor(directDsl)
        sDirect.setValue('step_0', 'type', 4)
        const directSaved = sDirect.toDsl()
        const directCompiled = compile(directSaved)
        assert.deepEqual(directCompiled.diagnostics, [], directSaved)
        assert.equal(directCompiled.plans[0].chain[0].args.type, 4)

        const letDsl = 'search synth, filter\nseed 7\nlet n = noise(2)\npart p {\n    .tint(alpha: rand())\n}\nn(3).use(p).write(o0)'
        const { state: sLet } = stateFor(letDsl)
        sLet.setValue('step_0', 'octaves', 5)
        const letSaved = sLet.toDsl()
        assert.match(letSaved, /n\(octaves: 5\)/, letSaved)
        assert.doesNotMatch(letSaved, /n\(3,/, letSaved)
        const letCompiled = compile(letSaved)
        assert.deepEqual(letCompiled.diagnostics, [], letSaved)
        assert.equal(letCompiled.plans[0].chain[0].args.type, 2)
        assert.equal(letCompiled.plans[0].chain[0].args.octaves, 5)
    }

    // 4. Multi-use part body is never mutated by a single step's setValue override
    {
        const dsl = 'search synth, filter\nseed 7\npart p {\n    .tint(alpha: rand())\n}\nnoise().use(p).write(o0)\nnoise().use(p).write(o1)'
        const { state } = stateFor(dsl)
        const secondAlpha = value(state, 'alpha', 'step_4')
        state.setValue('step_1', 'alpha', 0.25)
        const saved = state.toDsl()
        assert.match(saved, /\.tint\(alpha: rand\(\)\)/)
        assert.equal(value(stateFor(saved).state, 'alpha', 'step_4'), secondAlpha)
    }

    // 5. Single-use part with a skipping effect let un-skipped in place writes _skip: false
    {
        const dsl = 'search synth, filter\nseed 5\npart p {\n    let t = tint(_skip: true)\n    noise(scaleX: rand(1, 9)).t().write(o0)\n}\nuse(p)'
        const compiled = compile(dsl)
        delete compiled.plans[0].then[0].chain[1].args._skip
        const saved = unparse(compiled)
        assert.match(saved, /\.t\(_skip: false\)/, saved)
        const again = compile(saved)
        assert.deepEqual(again.diagnostics, [], saved)
        assert.equal(again.plans[0].then[0].chain[1].args._skip, false)
        assert.equal(unparse(again), saved)
    }
})

test('ProgramState pins and _seed: scopes survive toDsl/fromDsl and reseed across single-use part and maybe()', () => {
    // 1. Single-use part + mid-chain maybe(1) pins hold through save, reopen, reseed, and second reopen
    {
        const dsl = 'search synth, filter\nseed 7\npart p {\n    .tint(alpha: rand())\n}\nnoise(scaleX: rand(1, 9), scaleY: rand(1, 9), octaves: randInt(1, 8)).use(p).maybe(1) {\n    .tint(alpha: rand(), color: [rand(), 0, 0])\n}.write(o0)'
        const { state } = stateFor(dsl)
        const before = {
            scaleX: value(state, 'scaleX', 'step_0'),
            scaleY: value(state, 'scaleY', 'step_0'),
            partAlpha: value(state, 'alpha', 'step_1'),
            maybeAlpha: value(state, 'alpha', 'step_2'),
        }
        state.pin('step_0', 'scaleY')
        state.pin('step_1', 'alpha')
        state.pin('step_2', 'alpha')
        const saved1 = state.toDsl()
        const reopened1 = stateFor(saved1).state
        reopened1.setSeed(99)
        assert.equal(value(reopened1, 'scaleY', 'step_0'), before.scaleY)
        assert.equal(value(reopened1, 'alpha', 'step_1'), before.partAlpha)
        assert.equal(value(reopened1, 'alpha', 'step_2'), before.maybeAlpha)
        assert.notEqual(value(reopened1, 'scaleX', 'step_0'), before.scaleX)
        const saved2 = reopened1.toDsl()
        assert.equal(stateFor(saved2).state.toDsl(), saved2)
    }

    // 2. Scoped use(p, _seed: 3) isolates draws from program seed changes while pinned outer draws hold
    {
        const dsl = 'search synth, filter\nseed 7\npart p {\n    .tint(alpha: rand(), color: [rand(), 0, 0])\n}\nnoise(scaleX: rand(1, 9)).use(p, _seed: 3).write(o0)\nnoise(scaleY: rand(1, 9)).use(p).write(o1)\nrender(o0)'
        const { state } = stateFor(dsl)
        const v0 = {
            outerX: value(state, 'scaleX', 'step_0'),
            scopedAlpha: value(state, 'alpha', 'step_1'),
            outerY: value(state, 'scaleY', 'step_3'),
            unscopedAlpha: value(state, 'alpha', 'step_4'),
        }
        assert.throws(() => state.pin('step_1', 'alpha'), /used more than once/)
        state.pin('step_0', 'scaleX')
        state.setSeed(8)
        assert.equal(value(state, 'scaleX', 'step_0'), v0.outerX)
        assert.equal(value(state, 'alpha', 'step_1'), v0.scopedAlpha)
        assert.notEqual(value(state, 'scaleY', 'step_3'), v0.outerY)
        assert.notEqual(value(state, 'alpha', 'step_4'), v0.unscopedAlpha)

        const edited = state.toDsl().replace('_seed: 3', '_seed: 4')
        const reopened = stateFor(edited).state
        assert.equal(value(reopened, 'scaleX', 'step_0'), v0.outerX)
        assert.notEqual(value(reopened, 'alpha', 'step_1'), v0.scopedAlpha)
        assert.equal(value(reopened, 'scaleY', 'step_3'), value(state, 'scaleY', 'step_3'))
        assert.equal(value(reopened, 'alpha', 'step_4'), value(state, 'alpha', 'step_4'))
        assert.equal(stateFor(reopened.toDsl()).state.toDsl(), reopened.toDsl())
    }
})

test('setSeed, unpin, and undo recompile when an osc(), midi(), or audio() argument draw changes', () => {
    // 1. Inline osc(), midi(), audio(), and let-bound osc() argument draws trigger recompile on reseed
    for (const [label, src] of [
        ['osc', 'search synth\nseed 7\nnoise(scaleY: osc(min: rand(0.1, 0.4), max: 0.9)).write(o0)'],
        ['midi', 'search synth\nseed 7\nnoise(scaleY: midi(channel: 1, min: rand(0, 0.3), max: 1)).write(o0)'],
        ['audio', 'search synth\nseed 7\nnoise(scaleY: audio(band: audioBand.low, min: rand(0, 0.3), max: 1)).write(o0)'],
        ['let osc', 'search synth\nseed 7\nlet lfo = osc(min: rand(0.1, 0.4), max: 0.9)\nnoise(scaleY: lfo).write(o0)'],
    ]) {
        const { state, events } = stateFor(src)
        const snap = state.serialize()
        state.setSeed(8)
        assert.ok(events.some(e => e[0] === 'recompileNeeded'), `${label}: setSeed must emit recompileNeeded`)
        assert.equal(events.find(e => e[0] === 'seedchange')[1].recompile, true, `${label}: seedchange.recompile must be true`)

        events.length = 0
        state.deserialize(snap)
        assert.deepEqual(events.map(e => e[0]), ['recompileNeeded'], `${label}: undo across automation reseed must emit recompileNeeded`)
    }

    // 2. Pinning an automation draw needs no recompile; reseed while pinned needs no recompile; unpin under a new seed recompiles
    {
        const src = 'search synth\nseed 7\nnoise(scaleY: osc(min: rand(0.1, 0.4), max: 0.9)).write(o0)'
        const { state, events } = stateFor(src)
        state.pin('step_0', 'scaleY')
        assert.equal(events.some(e => e[0] === 'recompileNeeded'), false, 'pin keeps the same draw and needs no recompile')
        assert.equal(events.find(e => e[0] === 'seedchange')[1].recompile, false)

        events.length = 0
        state.setSeed(99)
        assert.equal(events.some(e => e[0] === 'recompileNeeded'), false, 'reseed while automation draw is pinned needs no recompile')
        assert.equal(events.find(e => e[0] === 'seedchange')[1].recompile, false)

        events.length = 0
        state.unpin('step_0', 'scaleY')
        assert.ok(events.some(e => e[0] === 'recompileNeeded'), 'unpin under new seed changes automation draw and must recompile')
        assert.equal(events.find(e => e[0] === 'seedchange')[1].recompile, true)
    }

    // 3. Constant automation alongside a uniform draw stays uniform-only even when seed width shifts source columns
    {
        const src = 'search synth\nseed 7\nnoise(scaleX: rand(1, 10), scaleY: osc(min: 0.2, max: 0.8)).write(o0)'
        const { state, events } = stateFor(src)
        state.setSeed(1000)
        assert.deepEqual(events.map(e => e[0]), ['seedchange'])
        assert.equal(events[0][1].recompile, false)
    }
})

test('setSeed and undo recompile when use(pick(...)) or maybe() decisions change with matching effect names', () => {
    // 1. use(pick(a, b)) switching between two parts that both contain noise()
    {
        const src = 'search synth\nseed 1\npart a {\n    noise(scaleX: rand(1, 5), octaves: 2)\n}\npart b {\n    noise(scaleX: rand(6, 10), octaves: 4)\n}\nuse(pick(a, b)).write(o0)'
        const chosenOctaves = s => compile(src.replace('seed 1', `seed ${s}`)).plans[0].chain[0].args.octaves
        const firstOctaves = chosenOctaves(1)
        let samePartSeed = 2
        while (chosenOctaves(samePartSeed) !== firstOctaves) samePartSeed++
        let otherPartSeed = 2
        while (chosenOctaves(otherPartSeed) === firstOctaves) otherPartSeed++

        const { state, events } = stateFor(src)
        state.setSeed(samePartSeed)
        assert.deepEqual(events.map(e => e[0]), ['seedchange'], 'same chosen part with only uniform draw changes needs no recompile')
        assert.equal(events[0][1].recompile, false)

        const snap = state.serialize()
        events.length = 0
        state.setSeed(otherPartSeed)
        assert.ok(events.some(e => e[0] === 'recompileNeeded'), 'switching picked part must emit recompileNeeded')
        assert.equal(events.find(e => e[0] === 'seedchange')[1].recompile, true)

        events.length = 0
        state.deserialize(snap)
        assert.deepEqual(events.map(e => e[0]), ['recompileNeeded'], 'undo across picked-part switch must emit recompileNeeded')
    }

    // 2. Two maybe() blocks flipping (true, false) <-> (false, true) keep [noise, tint] effect names yet change decisions
    {
        const src = 'search synth, filter\nseed 0\nnoise().maybe(0.5) {\n    .tint(alpha: 0.2)\n}.maybe(0.5) {\n    .tint(alpha: 0.8)\n}.write(o0)'
        const pair = s => [chanceFrom(drawU32(s, 'maybe_1/decide'), 0.5), chanceFrom(drawU32(s, 'maybe_2/decide'), 0.5)]
        let seedA = 0
        while (!(pair(seedA)[0] && !pair(seedA)[1])) seedA++
        let seedB = 0
        while (!(!pair(seedB)[0] && pair(seedB)[1])) seedB++

        const { state, events } = stateFor(src.replace('seed 0', `seed ${seedA}`))
        const snap = state.serialize()
        state.setSeed(seedB)
        assert.ok(events.some(e => e[0] === 'recompileNeeded'), 'swapping maybe decisions must emit recompileNeeded')
        assert.equal(events.find(e => e[0] === 'seedchange')[1].recompile, true)

        events.length = 0
        state.deserialize(snap)
        assert.deepEqual(events.map(e => e[0]), ['recompileNeeded'], 'undo across swapped maybe decisions must emit recompileNeeded')
    }

    // 3. An untaken maybe(0) body containing use(pick(a, b)) must not force spurious recompiles
    {
        const src = 'search synth, filter\nseed 1\npart a {\n    .tint(alpha: 0.2)\n}\npart b {\n    .tint(alpha: 0.8)\n}\nnoise(scaleY: rand(1, 10)).maybe(0) {\n    .use(pick(a, b))\n}.write(o0)'
        const { state, events } = stateFor(src)
        state.setSeed(2)
        assert.deepEqual(events.map(e => e[0]), ['seedchange'])
        assert.equal(events[0][1].recompile, false)
    }
})

test('setSeed and undo recompile when an if condition draw changes and ignore untaken-branch draws', () => {
    // 1. if (chance(0.5)) flipping between two branches with identical effect op names
    {
        const src = 'search synth\nseed 1\nif (chance(0.5)) {\n    noise(scaleX: 2, _id: "a").write(o0)\n} else {\n    noise(scaleX: 8, _id: "b").write(o0)\n}'
        const firstCond = compile(src).plans[0].cond
        let otherSeed = 2
        while (compile(src.replace('seed 1', `seed ${otherSeed}`)).plans[0].cond === firstCond) otherSeed++

        const { state, events } = stateFor(src)
        const snap = state.serialize()
        state.setSeed(otherSeed)
        assert.ok(events.some(e => e[0] === 'recompileNeeded'), 'flipped if condition draw must emit recompileNeeded')
        assert.equal(events.find(e => e[0] === 'seedchange')[1].recompile, true)

        events.length = 0
        state.deserialize(snap)
        assert.deepEqual(events.map(e => e[0]), ['recompileNeeded'], 'undo across flipped if condition must emit recompileNeeded')
    }

    // 2. Untaken if (false) branch holding a maybe(0.5) must not force a recompile when only top-level uniforms draw
    {
        const src = 'search synth\nseed 1\nif (false) {\n    maybe(0.5) {\n        noise().write(o1)\n    }\n}\nnoise(scaleY: rand(1, 10)).write(o0)'
        const { state, events } = stateFor(src)
        state.setSeed(2)
        assert.deepEqual(events.map(e => e[0]), ['seedchange'])
        assert.equal(events[0][1].recompile, false)
    }

    // 3. Unreachable elif(chance(0.5)) after a statically taken if(true) or elif(true) must not force a recompile
    {
        const src = 'search synth\nseed 0\nif (true) {\n    noise().write(o0)\n} elif (chance(0.5)) {\n    noise().write(o0)\n}\nrender(o0)'
        const firstElif = compile(src).plans[0].elif[0].cond
        let otherSeed = 1
        while (compile(src.replace('seed 0', `seed ${otherSeed}`)).plans[0].elif[0].cond === firstElif) otherSeed++

        const { state, events } = stateFor(src)
        const snap = state.serialize()
        state.setSeed(otherSeed)
        assert.deepEqual(events.map(e => e[0]), ['seedchange'], 'unreachable elif draw change must not emit recompileNeeded')
        assert.equal(events[0][1].recompile, false)

        events.length = 0
        state.deserialize(snap)
        assert.deepEqual(events.map(e => e[0]), [], 'undo across unreachable elif draw change must not emit recompileNeeded')
    }
    {
        const src = 'search synth\nseed 0\nif (false) {\n    noise().write(o0)\n} elif (true) {\n    noise().write(o0)\n} elif (chance(0.5)) {\n    noise().write(o0)\n}\nrender(o0)'
        const firstElif = compile(src).plans[0].elif[1].cond
        let otherSeed = 1
        while (compile(src.replace('seed 0', `seed ${otherSeed}`)).plans[0].elif[1].cond === firstElif) otherSeed++

        const { state, events } = stateFor(src)
        state.setSeed(otherSeed)
        assert.deepEqual(events.map(e => e[0]), ['seedchange'], 'unreachable second elif after taken elif(true) must not recompile')
        assert.equal(events[0][1].recompile, false)
    }
    {
        // Control: reachable elif(chance(0.5)) after if(false) still recompiles when its draw flips
        const src = 'search synth\nseed 0\nif (false) {\n    noise().write(o0)\n} elif (chance(0.5)) {\n    noise().write(o0)\n} else {\n    noise().write(o0)\n}\nrender(o0)'
        const firstElif = compile(src).plans[0].elif[0].cond
        let otherSeed = 1
        while (compile(src.replace('seed 0', `seed ${otherSeed}`)).plans[0].elif[0].cond === firstElif) otherSeed++

        const { state, events } = stateFor(src)
        const snap = state.serialize()
        state.setSeed(otherSeed)
        assert.ok(events.some(e => e[0] === 'recompileNeeded'), 'reachable elif draw flip must emit recompileNeeded')
        assert.equal(events.find(e => e[0] === 'seedchange')[1].recompile, true)

        events.length = 0
        state.deserialize(snap)
        assert.deepEqual(events.map(e => e[0]), ['recompileNeeded'], 'undo across reachable elif flip must emit recompileNeeded')
    }
})

test('setSeed and undo recompile when a define: parameter changes inside active if() or standalone maybe() while preserving branch step keys', () => {
    for (const [label, src] of [
        ['if(true)', 'search synth\nseed 0\nif (true) {\n    noise(type: pick(0, 1)).write(o0)\n}\nrender(o0)'],
        ['maybe(1)', 'search synth\nseed 0\nmaybe(1) {\n    noise(type: pick(0, 1)).write(o0)\n}\nrender(o0)'],
    ]) {
        const typeFor = s => compile(src.replace('seed 0', `seed ${s}`)).plans[0].then[0].chain[0].args.type
        const firstType = typeFor(0)
        let otherSeed = 1
        while (typeFor(otherSeed) === firstType) otherSeed++

        const { state, events } = stateFor(src)
        assert.equal(state.getStepKeys().length, 0, `${label}: branch step-key boundary stays unchanged`)
        const snap = state.serialize()
        state.setSeed(otherSeed)
        assert.ok(events.some(e => e[0] === 'recompileNeeded'), `${label}: active branch define: change must emit recompileNeeded`)
        assert.equal(events.find(e => e[0] === 'seedchange')[1].recompile, true)

        events.length = 0
        state.deserialize(snap)
        assert.deepEqual(events.map(e => e[0]), ['recompileNeeded'], `${label}: undo across active branch define: change must emit recompileNeeded`)
    }

    // Non-define uniform draws inside active if(true) or standalone maybe(1), and define: draws inside untaken if(false), do not recompile
    for (const [label, src] of [
        ['active if uniform', 'search synth\nseed 0\nif (true) {\n    noise(scaleY: rand(1, 10)).write(o0)\n}\nrender(o0)'],
        ['active maybe uniform', 'search synth\nseed 0\nmaybe(1) {\n    noise(scaleY: rand(1, 10)).write(o0)\n}\nrender(o0)'],
        ['untaken if define', 'search synth\nseed 0\nif (false) {\n    noise(type: pick(0, 1)).write(o0)\n} else {\n    noise(scaleY: rand(1, 10)).write(o0)\n}\nrender(o0)'],
    ]) {
        const { state, events } = stateFor(src)
        state.setSeed(6)
        assert.deepEqual(events.map(e => e[0]), ['seedchange'], `${label}: must not emit recompileNeeded`)
        assert.equal(events[0][1].recompile, false)
    }
})

test('compiledRecompileKey and ProgramState.setSeed recompile on seeded scene() and camera() changes without false positives', () => {
    // 1. Seeded scene() camera/transform draws change compiledRecompileKey and trigger recompile on setSeed + undo
    const sceneDsl = [
        'search synth',
        'seed 1',
        'let fovVal = rand(30, 90)',
        'let xPos = rand(-2, 2)',
        'scene(',
        '    camera(fov: fovVal),',
        '    mesh("sphere", pos: [xPos, 0, 0])',
        ').write(o0)',
        'render(o0)',
    ].join('\n')
    assert.notEqual(
        compiledRecompileKey(compile(sceneDsl)),
        compiledRecompileKey(compile(sceneDsl.replace('seed 1', 'seed 2'))),
        'seeded scene() values must alter compiledRecompileKey'
    )
    {
        const { state, events } = stateFor(sceneDsl)
        const snap = state.serialize()
        state.setSeed(2)
        assert.ok(events.some(e => e[0] === 'recompileNeeded'), 'seeded scene() setSeed must emit recompileNeeded')
        assert.equal(events.find(e => e[0] === 'seedchange')[1].recompile, true)

        events.length = 0
        state.deserialize(snap)
        assert.deepEqual(events.map(e => e[0]), ['recompileNeeded'], 'undo across seeded scene() reseed must emit recompileNeeded')
    }

    // 2. Seeded top-level camera() statement changes compiledRecompileKey and triggers recompile on setSeed + undo
    const camDsl = [
        'search synth',
        'seed 1',
        'let fovVal = rand(30, 90)',
        'camera(fov: fovVal)',
        'noise().write(o0)',
        'render(o0)',
    ].join('\n')
    assert.notEqual(
        compiledRecompileKey(compile(camDsl)),
        compiledRecompileKey(compile(camDsl.replace('seed 1', 'seed 2'))),
        'seeded top-level camera() must alter compiledRecompileKey'
    )
    {
        const { state, events } = stateFor(camDsl)
        const snap = state.serialize()
        state.setSeed(2)
        assert.ok(events.some(e => e[0] === 'recompileNeeded'), 'seeded camera() setSeed must emit recompileNeeded')
        assert.equal(events.find(e => e[0] === 'seedchange')[1].recompile, true)

        events.length = 0
        state.deserialize(snap)
        assert.deepEqual(events.map(e => e[0]), ['recompileNeeded'], 'undo across seeded camera() reseed must emit recompileNeeded')
    }

    // 3. Constant scene() or constant top-level camera() alongside a non-define uniform draw does not recompile
    for (const [label, src] of [
        ['constant camera + uniform draw', 'search synth\nseed 7\ncamera(fov: 60)\nnoise(scaleY: rand(1, 10)).write(o0)\nrender(o0)'],
        ['constant scene + uniform draw', 'search synth\nseed 7\nscene(camera(fov: 60), mesh("sphere", pos: [0, 0, 0])).write(o0)\nnoise(scaleY: rand(1, 10)).write(o1)\nrender(o1)'],
    ]) {
        assert.equal(
            compiledRecompileKey(compile(src)),
            compiledRecompileKey(compile(src.replace('seed 7', 'seed 1000'))),
            `${label}: constant scene/camera must keep compiledRecompileKey identical across seed width shift`
        )
        const { state, events } = stateFor(src)
        state.setSeed(1000)
        assert.deepEqual(events.map(e => e[0]), ['seedchange'], `${label}: must not emit recompileNeeded`)
        assert.equal(events[0][1].recompile, false)
    }
})

test('compiledRecompileKey distinguishes shaders pragma, scene automation, and camera bindings while ignoring whitespace/line shifts', () => {
    const base = 'search synth\nnoise().write(o0)\nrender(o0)'
    const pragma1 = 'search synth\nshaders 1\nnoise().write(o0)\nrender(o0)'
    const pragmaWhitespace = 'search synth\n\nshaders 1\n\nnoise().write(o0)\nrender(o0)'
    assert.notEqual(
        compiledRecompileKey(compile(pragma1)),
        compiledRecompileKey(compile(base)),
        'adding or removing shaders 1 pragma must change compiledRecompileKey'
    )
    assert.equal(
        compiledRecompileKey(compile(pragma1)),
        compiledRecompileKey(compile(pragmaWhitespace)),
        'whitespace/line-number shifts must not change compiledRecompileKey'
    )

    const sc1 = 'search synth\nscene(camera(pos: [0, 0, 5]), mesh("sphere")).write(o0)\nrender(o0)'
    const sc2 = 'search synth\nscene(camera(pos: [0, 0, 10]), mesh("box", pos: [osc(min: -1, max: 1), 0, 0])).write(o0)\nrender(o0)'
    const sc2Shifted = 'search synth\n\nscene(\n  camera(pos: [0, 0, 10]),\n  mesh("box", pos: [osc(min: -1, max: 1), 0, 0])\n).write(o0)\nrender(o0)'
    assert.notEqual(
        compiledRecompileKey(compile(sc1)),
        compiledRecompileKey(compile(sc2)),
        'scene() structure and automation binding changes must alter compiledRecompileKey'
    )
    assert.equal(
        compiledRecompileKey(compile(sc2)),
        compiledRecompileKey(compile(sc2Shifted)),
        'scene() formatting/line shifts must keep compiledRecompileKey identical'
    )

    const camLiteral = 'search synth\ncamera(fov: 45, pos: [0, 0, 5])\nnoise().write(o0)\nrender(o0)'
    const camOsc = 'search synth\ncamera(fov: osc(min: 30, max: 90), pos: [0, 0, 5])\nnoise().write(o0)\nrender(o0)'
    assert.notEqual(
        compiledRecompileKey(compile(camLiteral)),
        compiledRecompileKey(compile(camOsc)),
        'top-level camera() binding changes must alter compiledRecompileKey'
    )
})

test('compiledRecompileKey changes when only the scene() automation bindings change (GAP-178)', () => {
    // The mesh type, the scene structure and every other value stay the same in
    // each pair. Only an automation binding inside scene() changes.
    const scene = (meshPos, cameraFov = '60') =>
        `search synth\nscene(camera(fov: ${cameraFov}, pos: [0, 0, 5]), mesh("sphere", pos: ${meshPos})).write(o0)\nrender(o0)`
    const key = (src) => compiledRecompileKey(compile(src))

    const literal = scene('[0, 0, 0]')
    const bound = scene('[osc(min: -1, max: 1), 0, 0]')
    const rebound = scene('[osc(min: -2, max: 2), 0, 0]')
    const moved = scene('[0, osc(min: -1, max: 1), 0]')
    const cameraBound = scene('[0, 0, 0]', 'osc(min: 30, max: 90)')

    assert.equal(key(bound), key(scene('[osc(min: -1, max: 1), 0, 0]')), 'the same scene() program keeps its key')
    assert.notEqual(key(literal), key(bound), 'a literal mesh component that becomes a binding must change the key')
    assert.notEqual(key(bound), key(rebound), 'a binding whose arguments change must change the key')
    assert.notEqual(key(bound), key(moved), 'a binding that moves to another component must change the key')
    assert.notEqual(key(literal), key(cameraBound), 'a binding on the scene camera must change the key')
})

test('seeding helpers handle null inputs, malformed plans/parts/letBindings, and cyclic AST or automation graphs without throwing', async () => {
    const seeding = await import('../src/lang/seeding.js')

    // compiledRecompileKey treats null options as {} and matches default key
    assert.equal(
        seeding.compiledRecompileKey({ plans: [] }, null),
        seeding.compiledRecompileKey({ plans: [] }, {}),
        'compiledRecompileKey(compiled, null) should match default options'
    )
    assert.equal(seeding.compiledRecompileKey(null, null), null)

    // setProgramSeed handles null compiled safely while still rejecting invalid seeds
    assert.doesNotThrow(() => seeding.setProgramSeed(null, 1))
    assert.doesNotThrow(() => seeding.setProgramSeed(null, null))
    assert.throws(() => seeding.setProgramSeed(null, -1), RangeError)

    // stepAt and partInstanceCount skip null plan/part entries
    assert.equal(seeding.stepAt({ plans: [null] }, 0), null)
    const realStep = { op: 'synth.noise', args: {} }
    assert.deepEqual(
        seeding.stepAt({ plans: [null, { chain: [null, realStep] }] }, 0),
        { step: realStep, planIndex: 1 }
    )
    assert.equal(seeding.partInstanceCount({ parts: [null] }, 'x'), 0)

    // unpinParameter treats null keep as empty
    assert.equal(
        seeding.unpinParameter({ plans: [{ chain: [{ args: {} }] }] }, 0, 'p', null),
        false
    )

    // bindingOf guards non-Map step.letBindings
    assert.deepEqual(
        seeding.bindingOf({
            plans: [{ chain: [{ letBindings: null, randomSources: { p: { type: 'Ident', name: 'x' } }, args: {} }] }],
        }, 0, 'p'),
        { kind: 'random', source: { type: 'Ident', name: 'x' } }
    )

    // Cyclic AST in cameraStatement and cyclic automation descriptor terminate cleanly
    const cycAst = { type: 'Call', args: [] }
    cycAst.args.push(cycAst)
    const cycCamKey = seeding.compiledRecompileKey({ cameraStatement: cycAst, plans: [] })
    assert.equal(typeof cycCamKey, 'string')
    assert.match(cycCamKey, /\[Circular\]/)

    const cycAuto = { type: 'Oscillator' }
    cycAuto.self = cycAuto
    const cycAutoKey = seeding.compiledRecompileKey({ plans: [{ chain: [{ op: 'x', args: { p: cycAuto } }] }] })
    assert.equal(typeof cycAutoKey, 'string')
    assert.match(cycAutoKey, /\[Circular\]/)

    // Non-cyclic shared object references (DAG) must preserve full structure at both sites
    const sharedArg = { type: 'Number', value: 42 }
    const dagKey = seeding.compiledRecompileKey({
        cameraStatement: { type: 'Call', args: [sharedArg, sharedArg] },
        plans: [],
    })
    assert.doesNotMatch(dagKey, /\[Circular\]/)

    // Cyclic randomSources AST in pinParameter terminates without stack overflow
    const cycW = { type: 'BinOp' }
    cycW.left = cycW
    assert.equal(
        seeding.pinParameter({ plans: [{ chain: [{ randomSources: { p: cycW }, args: {} }] }] }, 0, 'p'),
        false
    )
})

test('seeding validation formats Symbol/null-prototype inputs in RangeError and compiledRecompileKey handles BigInt and cyclic fields', async () => {
    const seeding = await import('../src/lang/seeding.js')
    const nullProto = Object.create(null)
    const unformattable = Object.create(null)
    Object.defineProperty(unformattable, Symbol.toStringTag, { get() { throw new Error('no tag') } })

    for (const [bad, pattern] of [
        [Symbol('s'), /Symbol\(s\)/],
        [nullProto, /\[object Object\]/],
        [unformattable, /\[unformattable\]/],
    ]) {
        assert.throws(() => seeding.setProgramSeed({}, bad), (err) => err instanceof RangeError && pattern.test(err.message))
        assert.throws(() => seeding.pinParameter({}, bad, 'a'), (err) => err instanceof RangeError && pattern.test(err.message))
        assert.throws(() => seeding.unpinParameter({}, bad, 'a'), (err) => err instanceof RangeError && pattern.test(err.message))
    }

    // BigInt values in compileDecisions, render, cameraStatement, and plans serialize deterministically without throwing
    const key1n = seeding.compiledRecompileKey({ compileDecisions: [1n] })
    const key2n = seeding.compiledRecompileKey({ compileDecisions: [2n] })
    const key1 = seeding.compiledRecompileKey({ compileDecisions: [1] })
    assert.equal(typeof key1n, 'string')
    assert.notEqual(key1n, key2n, 'distinct BigInt values must produce distinct recompile keys')
    assert.notEqual(key1n, key1, 'BigInt 1n must not collide with Number 1')

    assert.equal(typeof seeding.compiledRecompileKey({
        render: { width: 10n },
        cameraStatement: { type: 'Call', value: 42n },
        plans: [{ chain: [{ op: 'x', args: { p: { type: 'Oscillator', seed: 7n } } }] }],
    }), 'string')

    // Cyclic objects across compileDecisions, render, and null-prototype graphs serialize cleanly
    const cyc = {}
    cyc.self = cyc
    const cycKey = seeding.compiledRecompileKey({ compileDecisions: [cyc] })
    assert.equal(typeof cycKey, 'string')
    assert.match(cycKey, /\[Circular\]/)

    const cycNull = Object.create(null)
    cycNull.self = cycNull
    const cycRenderKey = seeding.compiledRecompileKey({ render: cycNull })
    assert.equal(typeof cycRenderKey, 'string')
    assert.match(cycRenderKey, /\[Circular\]/)

    // Throwing toJSON does not crash compiledRecompileKey
    const badJson = { toJSON() { throw new Error('boom') } }
    assert.equal(typeof seeding.compiledRecompileKey({ compileDecisions: [badJson] }), 'string')

    // Non-cyclic shared object references (DAG) inside compileDecisions still preserve full structure
    const shared = { id: 'a' }
    const dagDecisionsKey = seeding.compiledRecompileKey({ compileDecisions: [shared, shared] })
    assert.doesNotMatch(dagDecisionsKey, /\[Circular\]/)
})

test('pinParameter and unpinParameter guard non-array seed lists, primitive sourceCall, and inherited kwargs.seed', async () => {
    const seeding = await import('../src/lang/seeding.js')

    const step1 = {
        args: { seed: 7 },
        inheritedSeeds: { seed: true },
        authoredSeeds: 42,
        pinnedSeeds: 'bad',
        sourceCall: 42,
    }
    assert.equal(seeding.pinParameter({ plans: [{ chain: [step1] }] }, 0, 'seed'), true)
    assert.deepEqual(step1.authoredSeeds, ['seed'])
    assert.deepEqual(step1.pinnedSeeds, ['seed'])

    const step2 = {
        args: { seed: 9 },
        inheritedSeeds: { seed: true },
        sourceCall: { kwargs: ['not-a-map'] },
    }
    assert.equal(seeding.pinParameter({ plans: [{ chain: [step2] }] }, 0, 'seed'), true)
    assert.deepEqual(step2.sourceCall.kwargs, { seed: { type: 'Number', value: 9 } })

    const inheritedKwargs = Object.create({ seed: { type: 'Number', value: 123 } })
    const randNode = { type: 'Random', fn: 'rand', kwargs: inheritedKwargs, _draw: 100 }
    const compiled = { plans: [{ chain: [{ randomSources: { p: randNode }, args: {} }] }] }
    assert.equal(seeding.unpinParameter(compiled, 0, 'p'), false)
    assert.equal(seeding.pinParameter(compiled, 0, 'p'), true)
    assert.equal(Object.hasOwn(randNode.kwargs, 'seed'), true)
})
