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

    for (const muted of [false, true]) {
        test(`${scope} preserves a filter skip of ${muted} without its declaration`, () => {
            const initial = program(`search synth
let muted = ${muted}
${body('diagFilter(gain: 2, /* flag */ _skip: muted /* end */)')}
render(o0)`)
            const original = unparse(initial)
            assert.match(original, /_skip: muted/)
            const detached = { ...initial, vars: [] }
            for (const edits of [{}, { _skip: muted }, { _skip: !muted }, { gain: 3 }]) {
                const saved = unparse(detached, { 1: edits })
                assert.doesNotMatch(saved, /\bmuted\b/)
                assert.equal(saved.split('/* flag */').length, 2)
                assert.equal(saved.split('/* end */').length, 2)
                assert.ok(saved.indexOf('/* flag */') < saved.indexOf('/* end */'))
                const reopened = program(saved)
                const flags = []
                visitPlanSteps(reopened.plans, null, step => {
                    if (step.op === 'synth.diagFilter') flags.push(step.args._skip === true)
                })
                assert.deepEqual(flags, [edits._skip ?? muted])
                assert.equal(unparse(reopened), saved)
            }
            assert.equal(unparse(initial), original)
        })
    }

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

for (const scope of ['part', 'maybe']) {
    for (const muted of [false, true]) {
        test(`${scope} keeps a local skip declaration initially set to ${muted} live`, () => {
            const body = `let muted = ${muted}
let input = o1
let volumeInput = vol0
let geometryInput = geo0
scene(mesh("box")).diagFilter(/* flag */ _skip: muted).write(o1)
read3d(volumeInput, geometryInput, _skip: muted).write(o2)
read(input, /* reader */ _skip: muted).write(o0)`
            const block = scope === 'part' ? `part layer { ${body} }\nuse(layer)` : `maybe(1) { ${body} }`
            const saved = unparse(program(`search synth\n${block}\nrender(o0)`))
            assert.equal(saved.split('_skip: muted').length, 4, saved)
            assert.match(saved, /surface: input/)
            assert.match(saved, /tex3d: volumeInput/)
            assert.match(saved, /geo: geometryInput/)
            assert.equal(saved.split('/* flag */').length, 2)
            assert.equal(saved.split('/* reader */').length, 2)
            assert.equal(unparse(program(saved)), saved)
            const toggled = program(saved.replace(`let muted = ${muted}`, `let muted = ${!muted}`)
                .replace('= o1', '= o4').replace('= vol0', '= vol4').replace('= geo0', '= geo4'))
            const flags = []
            visitPlanSteps(toggled.plans, null, step => {
                if (step.op === '_read') assert.equal(step.args.tex.name, 'o4')
                if (step.op === '_read3d') {
                    assert.equal(step.args.tex3d.name, 'vol4')
                    assert.equal(step.args.geo.name, 'geo4')
                }
                if (['synth.diagFilter', '_read', '_read3d'].includes(step.op)) flags.push(step.args._skip === true)
            })
            assert.deepEqual(flags, [!muted, !muted, !muted])
        })
    }
}

test('a part-local declaration does not mask a missing outer binding in a sibling branch', () => {
    const initial = program(`search synth
let muted = true
part layer {
    let muted = false
    scene(mesh("box")).diagFilter(_skip: muted).write(o1)
}
use(layer)
maybe(1) { scene(mesh("box")).diagFilter(_skip: muted).write(o0) }
render(o0)`)
    const saved = unparse({ ...initial, vars: [] })
    assert.equal(saved.split('_skip: muted').length, 2)
    assert.match(saved, /maybe\(1\)[\s\S]*_skip: true/)
    assert.equal(unparse(program(saved)), saved)
})

for (const muted of [false, true]) {
    test(`a shared part keeps the common skip value ${muted} without applying an instance edit`, () => {
        const initial = program(`search synth
let muted = ${muted}
part layer { scene(mesh("box")).diagFilter(/* flag */ _skip: muted /* end */).write(o0) }
use(layer, _id: "first")
use(layer, _id: "second")
render(o0)`)
        const detached = { ...initial, vars: [] }
        const saved = unparse(detached)
        assert.doesNotMatch(saved, /\bmuted\b/)
        assert.equal(saved.split('/* flag */').length, 2)
        assert.equal(saved.split('/* end */').length, 2)
        const reopened = program(saved)
        const flags = []
        visitPlanSteps(reopened.plans, null, step => {
            if (step.op === 'synth.diagFilter') flags.push(step.args._skip === true)
        })
        assert.deepEqual(flags, [muted, muted])
        assert.equal(unparse(reopened), saved)
        assert.equal(unparse(detached, { 1: { _skip: !muted } }), saved)
        assert.match(unparse(initial), /_skip: muted/)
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
