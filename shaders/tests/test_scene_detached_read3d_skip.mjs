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

function flags(source) {
    return read3dSteps(program(source)).map(args => args._skip === true)
}

for (const muted of [true, false]) {
    test(`a skipped read3d recovers its detached ${muted} _skip flag without shifting overrides`, () => {
        const compiled = program(`search synth
let off = ${muted}
scene(mesh("box")).write(o0)
maybe(0) { read3d(vol0, geo1, /* flag */ _skip: off /* end */).write3d(vol2, geo2) }
read3d(vol3, geo3).write3d(vol4, geo4)
render(o0)`)

        const enable = source => source.replace('maybe(0)', 'maybe(1)')
        const live = unparse(compiled)
        assert.deepEqual(flags(enable(live.replace('= ' + muted, '= ' + !muted))), [!muted, false])

        const detached = { ...compiled, vars: [] }
        const saved = unparse(detached, { 2: { _id: 'following' } })
        const reopened = program(saved)
        assert.deepEqual(reopened.plans[1].then, [])
        assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
        assert.deepEqual(read3dSteps(reopened).map(args => args._id), ['following'])
        assert.deepEqual(flags(saved), [false])
        assert.deepEqual(flags(enable(saved)), [muted, false])
        assert.doesNotMatch(saved, /\boff\b/)
        assert.equal(saved.split('/* flag */').length, 2)
        assert.ok(saved.indexOf('/* flag */') < saved.indexOf('/* end */'))
        assert.equal(unparse(reopened), saved)
        assert.match(unparse(detached, {}, { visibleLets: ['off'] }), /_skip: off/)
        assert.equal(unparse(compiled), live)
    })
}

test('skipped read3d preserves combined bound targets and _skip flags across partial detachment and shared parts', () => {
    const combined = program(`search synth
let v = vol0
let g = geo1
let off = true
scene(mesh("box")).write(o0)
maybe(0) { read3d(v, g, _skip: off).write3d(vol2, geo2) }
render(o0)`)

    const enable = source => source.replace('maybe(0)', 'maybe(1)')
    const onlyFlagDetached = unparse({ ...combined, vars: combined.vars.filter(x => x.name !== 'off') })
    assert.match(onlyFlagDetached, /\bv\b/)
    assert.match(onlyFlagDetached, /\bg\b/)
    assert.doesNotMatch(onlyFlagDetached, /\boff\b/)
    const partialEnabled = read3dSteps(program(enable(onlyFlagDetached.replace('= vol0', '= vol5'))))[0]
    assert.deepEqual([partialEnabled.tex3d.name, partialEnabled.geo.name, partialEnabled._skip === true], ['vol5', 'geo1', true])

    const shared = program(`search synth
let off = true
scene(mesh("box")).write(o0)
part layer { read3d(vol0, geo1, _skip: off).write3d(vol2, geo2) }
maybe(0) { use(layer, _id: "skipped") }
use(layer, _id: "live")
render(o0)`)
    const sharedSaved = unparse({ ...shared, vars: [] })
    assert.doesNotMatch(sharedSaved, /\boff\b/)
    assert.deepEqual(flags(enable(sharedSaved)), [true, true])
    assert.equal(unparse(program(sharedSaved)), sharedSaved)

    const conflict = program(`search synth
let off = true
scene(mesh("box")).write(o0)
part layer { read3d(vol0, geo1, _skip: off).write3d(vol2, geo2) }
maybe(0) { use(layer, _id: "skipped") }
let off = false
use(layer, _id: "live")
render(o0)`)
    assert.match(unparse({ ...conflict, vars: [] }), /_skip: off/)
})
