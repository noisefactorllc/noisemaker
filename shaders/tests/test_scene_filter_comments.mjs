import assert from 'node:assert/strict'
import test from 'node:test'
import { compile, unparse } from '../src/lang/index.js'
import { registerOp } from '../src/lang/ops.js'

registerOp('synth.diagFilter', { name: 'diagFilter', args: [] })
registerOp('synth.gainProbe', { name: 'gainProbe', args: [{ name: 'amount', type: 'float', default: 0.5 }] })

function save(filter, edits = {}) {
    const program = compile(`search synth
scene(mesh("box")).${filter}.write(o0)
render(o0)`)
    assert.deepEqual(program.diagnostics, [])
    const saved = unparse(program, { 1: edits })
    const reopened = compile(saved)
    assert.deepEqual(reopened.diagnostics, [])
    assert.equal(unparse(reopened), saved)
    return saved
}

test('a compiled scene filter keeps a closing comment even without arguments', () => {
    assert.match(save('diagFilter(/* keep */)'), /\.diagFilter\(\s*\/\* keep \*\/\s*\)/)
    assert.match(save('diagFilter()'), /\.diagFilter\(\)/)
})

test('a compiled scene filter retains annotations around an edited id', () => {
    const saved = save('diagFilter(/* keep */ _id: "look" // end\n)', { _id: 'edited' })
    assert.match(saved, /\.diagFilter\(\s*\/\* keep \*\/\s+_id: "edited"\s+\/\/ end\s*\)/)
})

test('a compiled scene filter keeps named argument and closing comments after an edit', () => {
    const saved = save('gainProbe(// amount\namount: 0.7 /* end */)', { amount: 0.8 })
    assert.match(saved, /\.gainProbe\(\s*\/\/ amount\s+amount: 0\.8\s+\/\* end \*\/\s*\)/)
})

for (const muted of [false, true]) {
    test(`compiled scene filter keeps a live skip binding initially set to ${muted}`, () => {
        const program = compile(`search synth
let muted = ${muted}
scene(mesh("box")).gainProbe(amount: 0.7, /* active */ _skip: muted /* end */).write(o0)
render(o0)`)
        assert.deepEqual(program.diagnostics, [])
        const saved = unparse(program)
        assert.match(saved, /\/\* active \*\/\s+_skip: muted\s+\/\* end \*\//)
        assert.equal(saved.split('/* active */').length, 2)
        assert.equal(unparse(program, { 1: { _skip: muted } }), saved)
        assert.equal(unparse(compile(saved)), saved)
        const toggled = compile(saved.replace(`let muted = ${muted}`, `let muted = ${!muted}`))
        assert.deepEqual(toggled.diagnostics, [])
        assert.equal(toggled.plans[0].chain[1].args._skip, !muted)

        const edited = unparse(program, { 1: { _skip: !muted } })
        assert.doesNotMatch(edited, /_skip: muted/)
        assert.equal(edited.split('/* active */').length, 2)
        const reopened = compile(edited)
        assert.deepEqual(reopened.diagnostics, [])
        assert.equal(reopened.plans[0].chain[1].args._skip === true, !muted)
        assert.equal(unparse(reopened), edited)
        assert.equal(unparse(program), saved)
    })
}
