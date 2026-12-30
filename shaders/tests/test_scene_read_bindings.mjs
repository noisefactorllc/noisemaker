import assert from 'node:assert/strict'
import test from 'node:test'
import { compile, unparse } from '../src/lang/index.js'

function program(source) {
    const result = compile(source)
    assert.deepEqual(result.diagnostics, [])
    return result
}

const source = `search synth
let input = o1
let volumeInput = vol0
let geometryInput = geo1
scene(mesh("box")).write(o1)
read(/* layer */ input).write(o3)
read3d(/* volume */ volumeInput, /* geometry */ geometryInput).write3d(vol2, geo2)
render(o3)`

test('editing saved scene input bindings redirects all three reader targets', () => {
    const initial = program(source)
    const saved = unparse(initial)
    const reopened = program(saved)
    assert.deepEqual(reopened.plans.slice(1), initial.plans.slice(1))
    assert.equal(unparse(reopened), saved)
    for (const mark of ['/* layer */', '/* volume */', '/* geometry */']) {
        assert.equal(saved.split(mark).length, 2)
    }
    const changed = program(saved.replace('= o1', '= o4').replace('= vol0', '= vol4').replace('= geo1', '= geo4'))
    assert.equal(changed.plans[1].chain[0].args.tex.name, 'o4')
    assert.equal(changed.plans[2].chain[0].args.tex3d.name, 'vol4')
    assert.equal(changed.plans[2].chain[0].args.geo.name, 'geo4')
})

test('host edits override just the changed target and leave the other binding live', () => {
    const initial = program(source)
    initial.plans[1].chain[0].args.tex.name = 'o5'
    initial.plans[2].chain[0].args.geo.name = 'geo5'
    const saved = unparse(initial)
    const changed = program(saved.replace('= o1', '= o4').replace('= vol0', '= vol4').replace('= geo1', '= geo4'))
    assert.equal(changed.plans[1].chain[0].args.tex.name, 'o5')
    assert.equal(changed.plans[2].chain[0].args.tex3d.name, 'vol4')
    assert.equal(changed.plans[2].chain[0].args.geo.name, 'geo5')
    assert.equal(unparse(program(saved)), saved)
})

test('a saved read uses only visible bindings and keeps the public plan shape', () => {
    const initial = program(source)
    const literal = program(source.replace('*/ input)', '*/ o1)').replace('*/ volumeInput,', '*/ vol0,').replace('*/ geometryInput)', '*/ geo1)'))
    assert.equal(JSON.stringify(initial.plans), JSON.stringify(literal.plans))
    const detached = unparse({ plans: initial.plans.slice(1), render: 'o3', searchNamespaces: initial.searchNamespaces })
    assert.doesNotMatch(detached, /\b(input|volumeInput|geometryInput)\b/)
    assert.equal(program(detached).plans[0].chain[0].args.tex.name, 'o1')
})

test('a part and a compiled read agree on an authored input alias', () => {
    const initial = program(`search synth
let src = o1
let input = src
scene(mesh("box")).write(o1)
part layer { read(input).write(o3) }
use(layer)
read(input).write(o4)
render(o4)`)
    const saved = unparse(initial)
    assert.equal(saved.split('read(input)').length, 3, saved)
    assert.equal(unparse(program(saved)), saved)
})
