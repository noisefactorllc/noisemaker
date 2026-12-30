import test from 'node:test'
import assert from 'node:assert/strict'
import { compile, unparse } from '../src/lang/index.js'

function program(source) {
    const compiled = compile(source)
    assert.deepEqual(compiled.diagnostics, [])
    return compiled
}

function read3dSteps(compiled) {
    const found = []
    const visit = (plans) => {
        for (const plan of plans || []) {
            if (Array.isArray(plan?.chain)) {
                for (const step of plan.chain) {
                    if (step.op === '_read3d') found.push(step.args)
                }
            } else if (plan?.type === 'Branch') {
                visit(plan.then)
                for (const arm of plan.elif || []) visit(arm.then)
                visit(plan.else)
            }
        }
    }
    visit(compiled.plans)
    return found
}

for (const args of ['v, g', 'tex3d: v, geo: g']) {
    test(`skipped read3d(${args}) retains detached targets without consuming host edits`, () => {
        const compiled = program(`search synth
let v = vol0
let g = geo1
scene(mesh("box")).write(o0)
maybe(0) { read3d(/* vol */ ${args} /* end */).write3d(vol2, geo2) }
read3d(vol3, geo3).write3d(vol4, geo4)
render(o0)`)

        const live = unparse(compiled)
        const enabledTargets = (source) => {
            const first = read3dSteps(program(source.replace('maybe(0)', 'maybe(1)')))[0]
            return [first.tex3d.name, first.geo.name]
        }

        // Visible declarations remain live and editable
        assert.deepEqual(enabledTargets(live.replace('= vol0', '= vol5').replace('= geo1', '= geo6')), ['vol5', 'geo6'])

        // Partial detachment recovers only the missing binding
        const onlyVolDetached = unparse({ ...compiled, vars: compiled.vars.filter(x => x.name === 'g') })
        assert.deepEqual(enabledTargets(onlyVolDetached.replace('= geo1', '= geo7')), ['vol0', 'geo7'])
        const onlyGeoDetached = unparse({ ...compiled, vars: compiled.vars.filter(x => x.name === 'v') })
        assert.deepEqual(enabledTargets(onlyGeoDetached.replace('= vol0', '= vol6')), ['vol6', 'geo1'])

        // Full detachment preserves resolved targets, skipped state, comments, and following host overrides
        const detached = { ...compiled, vars: [] }
        const saved = unparse(detached, { 2: { _id: 'following' } })
        const reopened = program(saved)
        assert.deepEqual(reopened.plans[1].then, [])
        assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
        assert.deepEqual(read3dSteps(reopened).map(step => step._id), ['following'])
        assert.deepEqual(enabledTargets(saved), ['vol0', 'geo1'])
        assert.equal(unparse(reopened), saved)
        for (const mark of ['/* vol */', '/* end */']) assert.equal(saved.split(mark).length, 2)
        assert.match(unparse(detached, {}, { visibleLets: ['v', 'g'] }), /\bv\b[\s\S]*\bg\b/)
        assert.equal(unparse(compiled), live)
    })
}

test('skipped read3d preserves local lets and shared-part consensus across skipped and live uses', () => {
    const localCompiled = program(`search synth
let v = vol0
let g = geo1
scene(mesh("box")).write(o0)
maybe(0) {
  let localVol = vol5
  read3d(localVol, g).write3d(vol2, geo2)
}
render(o0)`)
    const localSaved = unparse({ ...localCompiled, vars: [] })
    assert.match(localSaved, /read3d\(localVol, geo1\)/)
    const localEnabled = read3dSteps(program(localSaved.replace('maybe(0)', 'maybe(1)')))[0]
    assert.deepEqual([localEnabled.tex3d.name, localEnabled.geo.name], ['vol5', 'geo1'])
    assert.equal(unparse(program(localSaved)), localSaved)

    const sharedCompiled = program(`search synth
let v = vol0
let g = geo1
scene(mesh("box")).write(o0)
part layer { read3d(v, g).write3d(vol2, geo2) }
maybe(0) { use(layer, _id: "skipped") }
use(layer, _id: "live")
render(o0)`)
    const sharedSaved = unparse({ ...sharedCompiled, vars: [] })
    assert.deepEqual(
        read3dSteps(program(sharedSaved)).map(step => [step.tex3d.name, step.geo.name]),
        [['vol0', 'geo1']]
    )
    const sharedEnabled = program(sharedSaved.replace('maybe(0)', 'maybe(1)'))
    assert.deepEqual(
        read3dSteps(sharedEnabled).map(step => [step.tex3d.name, step.geo.name]),
        [['vol0', 'geo1'], ['vol0', 'geo1']]
    )
    assert.equal(unparse(program(sharedSaved)), sharedSaved)

    const conflictCompiled = program(`search synth
let v = vol0
let g = geo1
scene(mesh("box")).write(o0)
part layer { read3d(v, g).write3d(vol2, geo2) }
maybe(0) { use(layer, _id: "skipped") }
let v = vol3
use(layer, _id: "live")
render(o0)`)
    const conflictSaved = unparse({ ...conflictCompiled, vars: [] })
    assert.match(conflictSaved, /read3d\(v, geo1\)/)
})
