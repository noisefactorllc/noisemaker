import assert from 'node:assert/strict'
import test from 'node:test'
import { compile, unparse } from '../src/lang/index.js'
import { visitPlanSteps } from '../src/lang/seeding.js'

function program(source) {
    const compiled = compile(source)
    assert.deepEqual(compiled.diagnostics, [])
    return compiled
}

function steps(compiled) {
    const result = []
    visitPlanSteps(compiled.plans, null, step => result.push(step.args))
    return result
}

for (const [name, chain, skip] of [
    ['2D', 'read(/* src */ o2, /* id */ _id: "old" /* end */).write(o1, _id: "out")', true],
    ['3D', 'read3d(/* src */ vol0, geo0, /* id */ _id: "old", _skip: true /* end */).write3d(vol1, geo1, _id: "out")', false]
]) {
    test(`edits to ${name} surface metadata survive saving a single scene part`, () => {
        const initial = program(`search synth
part layer {
    ${chain}
    scene(mesh("box")).write(o0)
}
use(layer, _id: "main")
render(o0)`)
        const original = unparse(initial)
        const saved = unparse(initial, { 0: { _id: 'new', _skip: skip }, 1: { _id: null } })
        const reopened = program(saved)
        const [read, write] = steps(reopened)
        assert.equal(read._id, 'new')
        assert.equal(read._skip === true, skip)
        assert.equal(Object.hasOwn(write, '_id'), false)
        for (const mark of ['/* src */', '/* id */', '/* end */']) assert.equal(saved.split(mark).length, 2)
        assert.equal(unparse(reopened), saved)
        assert.equal(unparse(initial), original)
    })
}

test('a maybe tail and its final write keep distinct overrides in plan order', () => {
    const initial = program(`search synth
scene(mesh("box")) maybe(1) { .write(/* early */ o1, _id: "old") }.write(o0)
render(o0)`)
    const saved = unparse(initial, { 1: { _id: 'inside' }, 2: { _id: 'outside' } })
    const reopened = program(saved)
    assert.deepEqual(steps(reopened).slice(1).map(args => args._id), ['inside', 'outside'])
    assert.ok(saved.includes('/* early */'))
    assert.equal(unparse(reopened), saved)
})

test('removing metadata keeps source bindings and their annotations in order', () => {
    const initial = program(`search synth
let input = o1
let muted = true
part layer {
    read(surface: input, /* id */ _id: "old", /* skip */ _skip: muted /* end */).write(o2)
    scene(mesh("box")).write(o0)
}
use(layer, _id: "main")
render(o0)`)
    const saved = unparse(initial, { 0: { _id: null, _skip: false } })
    assert.match(saved, /read\(\s+input\s+\/\* id \*\/\s+\/\* skip \*\/\s+\/\* end \*\/\s+\)/)
    assert.equal(unparse(program(saved)), saved)
})

test('editing one use leaves a shared part intact and the next chain editable', () => {
    const initial = program(`search synth
part layer { read(o2).write(o1) }
use(layer, _id: "first")
use(layer, _id: "second")
scene(mesh("box")).write(o0)
render(o0)`)
    const saved = unparse(initial, { 0: { _skip: true }, 1: { _id: 'ignored' }, 5: { _id: 'final' } })
    assert.equal(saved, unparse(initial, { 5: { _id: 'final' } }))
    assert.equal(steps(program(saved))[5]._id, 'final')
})

test('a part used in a branch reads its surface override once', () => {
    const initial = program(`search synth
part layer { read(o2).write(o1) }
if (1) { use(layer) }
scene(mesh("box")).write(o0)
render(o0)`)
    let reads = 0
    const saved = unparse(initial, { get 0() { reads++; return { _skip: true } } })
    assert.equal(reads, 1)
    assert.equal(steps(program(saved))[0]._skip, true)
})
