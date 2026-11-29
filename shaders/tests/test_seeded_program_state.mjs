import assert from 'node:assert/strict'
import test from 'node:test'
import { CanvasRenderer, compile, registerStarterOps, unparse } from '../src/index.js'
import { mergeIntoEnums } from '../src/lang/enums.js'
import { chanceFrom, drawU32, randFrom } from '../src/lang/draws.js'
import { ProgramState } from '../../demo/shaders/lib/program-state.js'

const renderer = new CanvasRenderer()
for (const [namespace, name, path] of [['synth', 'Noise', 'synth/noise'], ['synth', 'Solid', 'synth/solid'], ['synth', 'Cell', 'synth/cell'], ['filter', 'Edge', 'filter/edge'], ['filter', 'Posterize', 'filter/posterize'], ['filter', 'Tint', 'filter/tint']]) {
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
