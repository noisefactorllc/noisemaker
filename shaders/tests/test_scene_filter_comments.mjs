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
