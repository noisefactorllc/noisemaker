import assert from 'node:assert/strict'
import test from 'node:test'
import { compile, unparse } from '../src/lang/index.js'
import { registerOp } from '../src/lang/ops.js'

registerOp('synth.diagFilter', { name: 'diagFilter', args: [{ name: 'amount', type: 'float', default: 1 }] })

function program(source) {
    const result = compile(source)
    assert.deepEqual(result.diagnostics, [])
    return result
}

function scene(muted, extra = '', call = 'fx()') {
    return `search synth
let muted = ${muted}
let fx = diagFilter(amount: 0.7, /* active */ _skip: muted /* end */)
${extra}
scene(mesh("box")).${call}.write(o0)
render(o0)`
}

const skipped = source => program(source).plans[0].chain[1].args._skip === true
const toggle = (saved, muted) => saved.replace('let muted = ' + muted, 'let muted = ' + !muted)

for (const keepLetNames of [true, false]) {
    const mode = keepLetNames ? 'named' : 'expanded'
    const save = (compiled, overrides) => unparse(compiled, overrides, { keepLetNames })

    for (const muted of [false, true]) {
        test(`${mode} saved filters keep a ${muted} skip binding until edited`, () => {
            const compiled = program(scene(muted))
            const saved = save(compiled)
            assert.equal(skipped(saved), muted)
            assert.equal(skipped(toggle(saved, muted)), !muted, saved)
            assert.equal(save(program(saved)), saved)
            assert.equal(saved.split('/* active */').length, 2)
            assert.equal(saved.split('/* end */').length, 2)
            assert.equal(save(compiled, { 1: { _skip: muted } }), saved)
            const changed = save(compiled, { 1: { _skip: !muted } })
            assert.equal(skipped(changed), !muted)
            assert.equal(save(program(changed)), changed)
            assert.equal(save(compiled), saved)
            compiled.plans[0].chain[1].args._skip = !muted
            assert.equal(skipped(save(compiled)), !muted)
        })
    }

    test(`${mode} filters follow partial calls but respect later rebindings and call-site flags`, () => {
        const inherited = save(program(scene(true, 'let partial = fx(amount: 0.5)', 'partial()')))
        assert.equal(skipped(toggle(inherited, true)), false)
        const rebound = save(program(scene(true, 'let muted = false')))
        assert.equal(skipped(rebound), true)
        for (const muted of [true, false]) {
            const local = save(program(scene(muted, '', 'fx(_skip: false)')))
            assert.equal(skipped(local), false)
            assert.equal(skipped(toggle(local, muted)), false)
        }
    })
}
