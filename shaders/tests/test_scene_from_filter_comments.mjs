import assert from 'node:assert/strict'
import test from 'node:test'
import { compile, unparse } from '../src/lang/index.js'
import { registerOp } from '../src/lang/ops.js'

registerOp('synth.diagFilter', { name: 'diagFilter', args: [{ name: 'amount', type: 'float', default: 0.5 }] })

for (const subchain of [false, true]) {
    const context = subchain ? 'in a subchain' : 'in a compiled chain'
    const step = subchain ? 2 : 1
    function scene(call) {
        const chain = subchain ? `.subchain(name: "group") { .${call} }` : `.${call}`
        const result = compile(`search filter
scene(mesh("box"))${chain}.write(o0)
render(o0)`)
        assert.deepEqual(result.diagnostics, [])
        assert.equal(result.plans[0].chain[step].op, 'synth.diagFilter')
        return result
    }

    test(`an edited from filter keeps both closing comments ${context}`, () => {
        const program = scene('from(synth, diagFilter(/* gain */ amount: 0.7 /* inner */) // outer\n)')
        const saved = unparse(program, { [step]: { amount: 0.8 } })
        assert.match(saved, /\.from\(synth, diagFilter\(\s*\/\* gain \*\/\s+amount: 0\.8\s+\/\* inner \*\/\s+\/\/ outer\s*\)\)/)
        const reopened = compile(saved)
        assert.deepEqual(reopened.diagnostics, [])
        assert.equal(reopened.plans[0].chain[step].op, 'synth.diagFilter')
        assert.equal(reopened.plans[0].chain[step].args.amount, 0.8)
        assert.equal(unparse(reopened), saved)
        assert.equal(program.plans[0].chain[step].args.amount, 0.7)
    })

    test(`a from filter keeps an empty argument annotation and plain calls stay compact ${context}`, () => {
        const saved = unparse(scene('from(synth, diagFilter(/* kept */))'))
        assert.match(saved, /\.from\(synth, diagFilter\(\s*\/\* kept \*\/\s*\)\)/)
        assert.equal(unparse(compile(saved)), saved)
        assert.ok(unparse(scene('from(synth, diagFilter())')).includes('.from(synth, diagFilter())'))
    })
}
