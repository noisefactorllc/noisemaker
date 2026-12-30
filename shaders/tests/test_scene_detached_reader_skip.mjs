import assert from 'node:assert/strict'
import test from 'node:test'
import { compile, unparse } from '../src/lang/index.js'
import { visitPlanSteps } from '../src/lang/seeding.js'

function program(source) {
    const result = compile(source)
    assert.deepEqual(result.diagnostics, [])
    return result
}

function flags(source) {
    const values = []
    visitPlanSteps(program(source).plans, null, step => {
        if (step.op === '_read' || step.op === '_read3d') values.push(step.args._skip === true)
    })
    return values
}

test('a detached shared reader uses its common flag instead of an edit to one instance', () => {
    const compiled = program(`search synth
let muted = true
scene(mesh("box")).write(o1)
part layer { read(o1, /* sk */ _skip: muted).write(o3) }
use(layer, _id: "first")
use(layer, _id: "second")
render(o3)`)
    const saved = unparse({ ...compiled, vars: [] }, { 2: { _skip: false } })
    assert.deepEqual(flags(saved), [true, true])
    assert.doesNotMatch(saved, /\bmuted\b/)
    assert.equal(saved.split('/* sk */').length, 2)
    assert.equal(unparse(program(saved)), saved)
})

for (const [scope, wrap] of [
    ['part', call => `part layer { ${call} }\nuse(layer)`],
    ['maybe', call => `maybe(1) { ${call} }`]
]) {
    for (const [op, args] of [['read', 'o1'], ['read3d', 'vol0, geo0']]) {
        for (const muted of [true, false]) {
            test(`a detached ${scope} ${op} falls back to its ${muted} skip flag`, () => {
                const compiled = program(`search synth
let muted = ${muted}
scene(mesh("box")).write(o1)
${wrap(`${op}(${args}, /* sk */ _skip: muted /* end */).write(o3)`)}
render(o3)`)
                const live = unparse(compiled)
                const detached = { ...compiled, vars: [] }
                const saved = unparse(detached)
                assert.deepEqual(flags(saved), [muted], saved)
                assert.doesNotMatch(saved, /\bmuted\b/)
                assert.equal(saved.split('/* sk */').length, 2)
                assert.ok(saved.indexOf('/* sk */') < saved.indexOf('/* end */'))
                assert.equal(unparse(program(saved)), saved)
                assert.match(unparse(detached, {}, { visibleLets: ['muted'] }), /_skip: muted/)
                const forced = unparse(detached, { 2: { _skip: !muted, _id: 'edited' } })
                assert.deepEqual(flags(forced), [!muted])
                assert.match(forced, /_id: "edited"/)
                assert.equal(forced.split('/* sk */').length, 2)
                assert.equal(unparse(compiled), live)
                assert.deepEqual(flags(live.replace('= ' + muted, '= ' + !muted)), [!muted])
            })
        }
    }
}

for (const muted of [true, false]) {
    test(`a skipped read recovers its detached ${muted} flag when re-enabled`, () => {
        const compiled = program(`search synth
let off = ${muted}
scene(mesh("box")).write(o1)
maybe(0) { read(surface: o1, /* flag */ _skip: off /* end */).write(o0) }
render(o0)`)
        const enable = source => source.replace('maybe(0)', 'maybe(1)')
        const live = unparse(compiled)
        assert.deepEqual(flags(enable(live.replace('= ' + muted, '= ' + !muted))), [!muted])
        const detached = { ...compiled, vars: [] }
        const saved = unparse(detached)
        assert.deepEqual(flags(saved), [])
        assert.deepEqual(program(saved).plans[1].then, [])
        assert.deepEqual(flags(enable(saved)), [muted])
        assert.doesNotMatch(saved, /\boff\b/)
        assert.equal(saved.split('/* flag */').length, 2)
        assert.ok(saved.indexOf('/* flag */') < saved.indexOf('/* end */'))
        assert.equal(unparse(program(saved)), saved)
        assert.match(unparse(detached, {}, { visibleLets: ['off'] }), /_skip: off/)
        assert.equal(unparse(compiled), live)
    })
}
