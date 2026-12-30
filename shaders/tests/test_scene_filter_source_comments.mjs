import assert from 'node:assert/strict'
import test from 'node:test'
import { compile, unparse } from '../src/lang/index.js'
import { registerOp } from '../src/lang/ops.js'
import { visitPlanSteps } from '../src/lang/seeding.js'

registerOp('synth.diagFilter', { name: 'diagFilter', args: [{ name: 'gain', type: 'float', default: 1 }] })

function program(source) {
    const compiled = compile(source)
    assert.deepEqual(compiled.diagnostics, [])
    return compiled
}

for (const [scope, body] of [
    ['part', call => `part layer { scene(mesh("box")).${call}.write(o0) }
use(layer, _id: "first")`],
    ['maybe', call => `scene(mesh("box")) maybe(1) { .${call} }.write(o0)`]
]) {
    const scene = call => program(`search synth
${body(call)}
render(o0)`)

    test(`${scope} saves scene filters with empty, annotated and compact arguments`, () => {
        for (const call of ['diagFilter(/* empty */)', 'diagFilter(/* keep */ _id: "look" // end\n)', 'diagFilter(gain: 2)']) {
            const saved = unparse(scene(call))
            if (call.includes('empty')) assert.match(saved, /diagFilter\(\s+\/\* empty \*\/\s+\)/)
            else if (call.includes('keep')) assert.match(saved, /diagFilter\(\s+\/\* keep \*\/\s+_id: "look"\s+\/\/ end\s+\)/)
            else assert.ok(saved.includes(call))
            assert.equal(unparse(program(saved)), saved)
        }
    })

    test(`${scope} keeps annotations on edited positional and keyword filter parameters`, () => {
        for (const value of ['2', 'gain: 2']) {
            const initial = scene(`diagFilter(/* amount */ ${value}, /* identity */ _id: "old" /* end */)`)
            const original = unparse(initial)
            const saved = unparse(initial, { 1: { gain: 3, _id: 'new' } })
            assert.match(saved, /\/\* amount \*\/\s+gain: 3/)
            assert.match(saved, /\/\* identity \*\/\s+_id: "new"/)
            assert.match(saved, /\/\* end \*\/\s+\)/)
            const reopened = program(saved)
            const args = []
            visitPlanSteps(reopened.plans, null, step => {
                if (step.op === 'synth.diagFilter') args.push(step.args)
            })
            assert.equal(args.length, 1)
            assert.equal(args[0].gain, 3)
            assert.equal(args[0]._id, 'new')
            assert.equal(unparse(reopened), saved)
            assert.equal(unparse(initial), original)
        }
    })
}

test('removing a filter ID keeps the annotation and the closing comment', () => {
    const initial = program(`search synth
scene(mesh("box")) maybe(1) { .diagFilter(/* label */ _id: "old" /* end */) }.write(o0)
render(o0)`)
    const saved = unparse(initial, { 1: { _id: null } })
    assert.match(saved, /diagFilter\(\s+\/\* label \*\/\s+\/\* end \*\/\s+\)/)
    assert.equal(unparse(program(saved)), saved)
})

test('restoring filter defaults keeps comments even when every keyword disappears', () => {
    const initial = program(`search synth
part layer {
    scene(mesh("box")).diagFilter(/* off */ _skip: true, /* gain */ gain: 2 /* end */).write(o0)
}
use(layer)
render(o0)`)
    const saved = unparse(initial, { 1: { _skip: false, gain: 1 } })
    assert.match(saved, /diagFilter\(\s+\/\* off \*\/\s+\/\* gain \*\/\s+\/\* end \*\/\s+\)/)
    assert.equal(unparse(program(saved)), saved)
})

test('a single save keeps filter and surface edits separate inside a scene part', () => {
    const initial = program(`search synth
part layer {
    scene(mesh("box")).diagFilter(/* strength */ 2).write(/* display */ o0)
}
use(layer, _id: "first")
render(o0)`)
    const saved = unparse(initial, { 1: { gain: 3 }, 2: { _id: 'screen' } })
    assert.match(saved, /\/\* strength \*\/\s+gain: 3/)
    assert.match(saved, /\/\* display \*\/\s+o0,\s+_id: "screen"/)
    assert.equal(unparse(program(saved)), saved)
})
