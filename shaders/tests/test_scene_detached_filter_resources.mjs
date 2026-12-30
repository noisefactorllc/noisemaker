import assert from 'node:assert/strict'
import test from 'node:test'
import { compile, unparse } from '../src/lang/index.js'
import { registerOp } from '../src/lang/ops.js'
import { visitPlanSteps } from '../src/lang/seeding.js'

registerOp('synth.diagFilter', {
    name: 'diagFilter',
    args: [
        { name: 'tex', type: 'surface', default: 'none' },
        { name: 'vol', type: 'volume', default: 'none' },
        { name: 'geo', type: 'geometry', default: 'none' }
    ]
})

function program(source) {
    const result = compile(source)
    assert.deepEqual(result.diagnostics, [])
    return result
}

function resources(source) {
    const result = []
    visitPlanSteps(program(source).plans, null, step => {
        if (step.op !== 'synth.diagFilter') return
        const { tex, vol, geo } = step.args
        result.push([tex.name, vol.name, geo.name])
    })
    return result
}

const base = 'scene(mesh("box")).write(o1).write3d(vol0, geo0)'
const bindings = `search synth
let src = o1
let v = vol0
let g = geo0`

for (const [form, args] of [
    ['named', '/* image */ tex: src, /* volume */ vol: v, /* mesh */ geo: g'],
    ['positional', '/* image */ src, /* volume */ v, /* mesh */ g']
]) {
    const filter = `.diagFilter(${args} /* end */)`
    const chain = base + filter + '.write(o0)'
    const part = `part layer { ${chain} }`

    for (const [kind, body] of [
        ['statement', `maybe(0) { ${chain} }`],
        ['tail', `${base} maybe(0) { ${filter} }.write(o0)`]
    ]) {
        test(`skipped ${kind} keeps detached ${form} resources when re-enabled`, () => {
            const compiled = program(`${bindings}\n${body}\nrender(o0)`)
            const live = unparse(compiled)
            for (const drop of ['src', 'v', 'g', 'all']) {
                const vars = compiled.vars.filter(v => drop !== 'all' && v.name !== drop)
                const saved = unparse({ ...compiled, vars })
                assert.deepEqual(resources(saved), [])
                assert.equal(unparse(program(saved)), saved)
                const enabled = saved.replace('maybe(0)', 'maybe(1)')
                assert.deepEqual(resources(enabled), [['o1', 'vol0', 'geo0']])
                const edited = enabled.replace('= o1', '= o2').replace('= vol0', '= vol2').replace('= geo0', '= geo2')
                const held = name => drop === name || drop === 'all'
                assert.deepEqual(resources(edited), [[
                    held('src') ? 'o1' : 'o2', held('v') ? 'vol0' : 'vol2', held('g') ? 'geo0' : 'geo2'
                ]])
                for (const mark of ['image', 'volume', 'mesh', 'end']) assert.equal(saved.split(`/* ${mark} */`).length, 2)
            }
            assert.equal(unparse(compiled), live)
        })
    }

    for (const kind of ['part', 'maybe']) {
        test(`${kind} filters retain local ${form} resource lets when an outer declaration is removed`, () => {
            const local = `let src = o1
let g = geo0
${chain}`
            const body = kind === 'part' ? `part layer { ${local} }\nuse(layer)` : `maybe(1) { ${local} }`
            const compiled = program(`search synth\nlet v = vol0\n${body}\nrender(o0)`)
            const saved = unparse({ ...compiled, vars: [] })
            assert.deepEqual(resources(saved), [['o1', 'vol0', 'geo0']])
            const changed = saved.replace('= o1', '= o4').replace('= geo0', '= geo4')
            assert.deepEqual(resources(changed), [['o4', 'vol0', 'geo4']])
            assert.equal(unparse(program(saved)), saved)
        })
    }
    for (const [kind, body] of [
        ['part', part + '\nuse(layer)'],
        ['maybe', base + ' maybe(1) { ' + filter + ' }.write(o0)'],
        ['compiled', chain]
    ]) {
        test(`${kind} filters detach only unavailable ${form} resource arguments`, () => {
            const compiled = program(`${bindings}\n${body}\nrender(o0)`)
            const live = unparse(compiled)
            for (const drop of ['src', 'v', 'g', 'all']) {
                const vars = compiled.vars.filter(v => drop !== 'all' && v.name !== drop)
                const saved = unparse({ ...compiled, vars })
                assert.deepEqual(resources(saved), [['o1', 'vol0', 'geo0']])
                const changed = saved.replace('= o1', '= o2').replace('= vol0', '= vol2').replace('= geo0', '= geo2')
                const held = name => drop === name || drop === 'all'
                assert.deepEqual(resources(changed), [[
                    held('src') ? 'o1' : 'o2', held('v') ? 'vol0' : 'vol2', held('g') ? 'geo0' : 'geo2'
                ]])
                for (const mark of ['image', 'volume', 'mesh', 'end']) assert.equal(saved.split(`/* ${mark} */`).length, 2)
                assert.equal(unparse(program(saved)), saved)
            }
            const detached = { ...compiled, vars: [] }
            const external = unparse(detached, {}, { visibleLets: ['src'] })
            assert.deepEqual(resources(external.replace('search synth', 'search synth\nlet src = o4')), [['o4', 'vol0', 'geo0']])
            const override = unparse(detached, { 3: { vol: 'vol3' } })
            assert.deepEqual(resources(override), [['o1', 'vol3', 'geo0']])
            assert.equal(unparse(program(override)), override)
            assert.equal(unparse(compiled), live)
        })
    }
    test(`a shared part retains common detached ${form} resources`, () => {
        const compiled = program(`${bindings}
${part}
use(layer, _id: "first")
use(layer, _id: "second")
render(o0)`)
        const saved = unparse({ ...compiled, vars: [] })
        assert.deepEqual(resources(saved), [['o1', 'vol0', 'geo0'], ['o1', 'vol0', 'geo0']])
        assert.equal(unparse(program(saved)), saved)
    })
}
