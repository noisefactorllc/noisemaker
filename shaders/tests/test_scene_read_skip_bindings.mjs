import assert from 'node:assert/strict'
import test from 'node:test'
import { compile, unparse } from '../src/lang/index.js'

function program(source) {
    const result = compile(source)
    assert.deepEqual(result.diagnostics, [])
    return result
}

const source = `search synth
let muted = false
read(o1, /* active */ _skip: muted /* next */).write(o3)
read3d(vol0, geo0, /* muted */ _skip: muted /* end */).write3d(vol2, geo2)
scene(mesh("box")).write(o1)
render(o3)`

function flags(compiled) {
    return compiled.plans.slice(0, 2).map(plan => plan.chain[0].args._skip === true)
}

function checkComments(saved) {
    for (const mark of ['/* active */', '/* next */', '/* muted */', '/* end */']) {
        assert.equal(saved.split(mark).length, 2, saved)
    }
    assert.ok(saved.indexOf('/* active */') < saved.indexOf('/* next */'))
    assert.ok(saved.indexOf('/* muted */') < saved.indexOf('/* end */'))
}

for (const initial of [false, true]) {
    test(`scene readers follow an edited skip binding after saving ${initial}`, () => {
        const compiled = program(source.replace('= false', '= ' + initial))
        const saved = unparse(compiled)
        assert.deepEqual(flags(program(saved.replace('= ' + initial, '= ' + !initial))), [!initial, !initial])
        checkComments(saved)
        assert.equal(unparse(program(saved)), saved)
        const detached = unparse({ ...compiled, vars: [] })
        assert.doesNotMatch(detached, /_skip: muted/)
        assert.deepEqual(flags(program(detached)), [initial, initial])
        checkComments(detached)
        assert.equal(unparse(program(detached)), detached)
    })
}

test('reader skip overrides replace bindings even when the resolved value matches', () => {
    const compiled = program(source)
    const before = JSON.stringify(compiled.plans)
    const saved = unparse(compiled, { 0: { _skip: true }, 2: { _skip: false } })
    assert.deepEqual(flags(program(saved.replace('= false', '= true'))), [true, false])
    assert.doesNotMatch(saved, /_skip: muted/)
    checkComments(saved)
    assert.equal(unparse(program(saved)), saved)
    assert.equal(JSON.stringify(compiled.plans), before)
    assert.deepEqual(flags(program(unparse(compiled).replace('= false', '= true'))), [true, true])
})

test('direct edits to one reader leave the other skip binding live', () => {
    const compiled = program(source.replace('= false', '= true'))
    delete compiled.plans[0].chain[0].args._skip
    const saved = unparse(compiled)
    assert.deepEqual(flags(program(saved)), [false, true])
    assert.deepEqual(flags(program(saved.replace('= true', '= false'))), [false, false])
    checkComments(saved)
})

test('random reader skip expressions still produce a diagnostic for each reader', () => {
    const result = compile(source.replaceAll('_skip: muted', '_skip: rand()'))
    assert.deepEqual(result.diagnostics.map(d => d.code), ['S013', 'S013'])
    for (const d of result.diagnostics) assert.match(d.message, /A random call cannot set _skip/)
})
