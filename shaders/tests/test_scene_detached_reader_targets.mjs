import assert from 'node:assert/strict'
import test from 'node:test'
import { compile, unparse } from '../src/lang/index.js'
import { visitPlanSteps } from '../src/lang/seeding.js'

function program(source) {
    const result = compile(source)
    assert.deepEqual(result.diagnostics, [])
    return result
}

function readers(compiled) {
    const result = []
    visitPlanSteps(compiled.plans, null, step => {
        if (step.op === '_read' || step.op === '_read3d') result.push(step.args)
    })
    return result
}

const calls = `read(/* layer */ input /* output */).write(o3)
read3d(/* volume */ volumeInput, /* mesh */ geometryInput /* end */).write3d(vol2, geo2)`

function scene(body) {
    return program(`search synth
let input = o1
let volumeInput = vol0
let geometryInput = geo1
scene(mesh("box")).write(o1)
${body}
render(o3)`)
}

for (const [form, body] of [
    ['part', `part layer { ${calls} }\nuse(layer)`],
    ['maybe', `maybe(1) { ${calls} }`],
    ['compiled', calls]
]) {
    test(`${form} readers keep their resolved targets when all declarations are detached`, () => {
        const compiled = scene(body)
        const saved = unparse({ ...compiled, vars: [] })
        assert.deepEqual(readers(program(saved)), readers(compiled))
        assert.doesNotMatch(saved, /\b(input|volumeInput|geometryInput)\b/)
        for (const marker of ['layer', 'volume', 'mesh', 'output', 'end']) {
            assert.equal(saved.split(`/* ${marker} */`).length, 2)
        }
        assert.equal(unparse(program(saved)), saved)
    })

    test(`${form} reader targets detach independently and respect edits`, () => {
        const compiled = scene(body)
        const partial = { ...compiled, vars: compiled.vars.filter(v => v.name !== 'volumeInput') }
        const saved = unparse(partial, { 4: { _id: 'edited' } })
        const edited = readers(program(saved.replace('= o1', '= o4').replace('= geo1', '= geo4')))
        assert.equal(edited[0].tex.name, 'o4')
        assert.equal(edited[1].tex3d.name, 'vol0')
        assert.equal(edited[1].geo.name, 'geo4')
        assert.equal(edited[1]._id, 'edited')
        assert.match(unparse(compiled), /\bvolumeInput\b/)
        const steps = readers(compiled)
        steps[0].tex.name = 'o5'
        steps[1].geo.name = 'geo5'
        const updated = readers(program(unparse(compiled)))
        assert.equal(updated[0].tex.name, 'o5')
        assert.equal(updated[1].geo.name, 'geo5')
    })
}

test('a shared part restores common targets without applying one instance edit to both', () => {
    const compiled = scene(`part layer { ${calls} }
use(layer, _id: "first")
use(layer, _id: "second")`)
    const detached = { ...compiled, vars: [] }
    const saved = unparse(detached)
    assert.deepEqual(readers(program(saved)), readers(compiled))
    const external = unparse(detached, {}, { visibleLets: ['input', 'geometryInput'] })
    assert.match(external, /\binput\b/)
    assert.match(external, /\bgeometryInput\b/)
    assert.doesNotMatch(external, /\bvolumeInput\b/)
    readers(compiled)[0].tex.name = 'o5'
    const shared = readers(program(unparse(compiled)))
    assert.deepEqual([shared[0].tex.name, shared[2].tex.name], ['o1', 'o1'])
})

for (const target of ['src', 'surface: src']) {
    test(`skipped read(${target}) retains a detached target without consuming host edits`, () => {
        const compiled = program(`search synth
let src = o1
scene(mesh("box")).write(o1)
maybe(0) { read(/* layer */ ${target} /* end */).write(o0) }
read(o1).write(o3)
render(o3)`)
        const live = unparse(compiled)
        const enabled = source => readers(program(source.replace('maybe(0)', 'maybe(1)')))[0].tex.name
        assert.equal(enabled(live.replace('= o1', '= o4')), 'o4')
        const detached = { ...compiled, vars: [] }
        const saved = unparse(detached, { 2: { _id: 'following' } })
        const reopened = program(saved)
        assert.deepEqual(reopened.plans[1].then, [])
        assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
        assert.deepEqual(readers(reopened).map(args => args._id), ['following'])
        assert.equal(enabled(saved), 'o1')
        assert.equal(unparse(reopened), saved)
        for (const mark of ['/* layer */', '/* end */']) assert.equal(saved.split(mark).length, 2)
        assert.match(unparse(detached, {}, { visibleLets: ['src'] }), /\bsrc\b/)
        assert.equal(unparse(compiled), live)
    })
}

test('a shared reader retains a common target across skipped and live uses', () => {
    const compiled = program(`search synth
let src = o1
scene(mesh("box")).write(o1)
part layer { read(src).write(o0) }
maybe(0) { use(layer, _id: "skipped") }
use(layer, _id: "live")
render(o0)`)
    const saved = unparse({ ...compiled, vars: [] })
    assert.deepEqual(readers(program(saved)).map(args => args.tex.name), ['o1'])
    const enabled = program(saved.replace('maybe(0)', 'maybe(1)'))
    assert.deepEqual(readers(enabled).map(args => args.tex.name), ['o1', 'o1'])
    assert.equal(unparse(program(saved)), saved)
})
