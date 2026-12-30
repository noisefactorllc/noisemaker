import assert from 'node:assert/strict'
import test from 'node:test'
import { compile, unparse } from '../src/lang/index.js'
import { visitPlanSteps } from '../src/lang/seeding.js'

function program(source) {
    const result = compile(source)
    assert.deepEqual(result.diagnostics, [])
    return result
}

function reader(compiled) {
    const readers = []
    visitPlanSteps(compiled.plans, null, step => {
        if (step.op === '_read' || step.op === '_read3d') readers.push(step.args)
    })
    assert.equal(readers.length, 1)
    return readers[0]
}

for (const [kind, wrap] of [
    ['part', body => `part layer { ${body} }\nuse(layer)`],
    ['maybe', body => `maybe(1) { ${body} }`]
]) {
    for (const [name, call, targets] of [
        ['read', 'read(input, _skip: muted)', { tex: 'o1' }],
        ['read3d', 'read3d(volumeInput, geometryInput, _skip: muted)', { tex3d: 'vol0', geo: 'geo1' }]
    ]) {
        test(`a compact ${kind} ${name} keeps its skip expression and editable targets`, () => {
            const source = `search synth
let muted = true
let input = o1
let volumeInput = vol0
let geometryInput = geo1
scene(mesh("box")).write(o1)
${wrap(call + '.write(o3)')}
render(o3)`
            const initial = program(source)
            assert.equal(reader(initial)._skip, true)
            const saved = unparse(initial)
            const reopened = program(saved)
            assert.equal(reader(reopened)._skip, true)
            assert.equal(unparse(reopened), saved)
            const edited = program(saved.replace('= true', '= false').replace('= o1', '= o4')
                .replace('= vol0', '= vol4').replace('= geo1', '= geo4'))
            const step = reader(edited)
            assert.equal(step._skip, undefined)
            for (const [key, value] of Object.entries(targets)) {
                assert.equal(reader(reopened)[key].name, value)
                assert.equal(step[key].name, value.slice(0, -1) + '4')
            }
            const toggled = unparse(edited).replace('= false', '= true')
            assert.equal(reader(program(toggled))._skip, true)
            for (const forced of [false, true]) {
                const overridden = unparse(initial, { 2: { _skip: forced } })
                assert.doesNotMatch(overridden, /_skip: muted/)
                assert.equal(reader(program(overridden))._skip === true, forced)
            }
            assert.equal(unparse(initial), saved)
        })
    }
}
