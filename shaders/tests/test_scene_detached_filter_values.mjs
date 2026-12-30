import assert from 'node:assert/strict'
import test from 'node:test'
import { compile, unparse } from '../src/lang/index.js'
import { registerOp } from '../src/lang/ops.js'
import { visitPlanSteps } from '../src/lang/seeding.js'

registerOp('synth.diagFilter', {
    name: 'diagFilter',
    args: [
        { name: 'amount', type: 'float', default: 0.5 },
        { name: 'enabled', type: 'boolean', default: false },
        { name: 'tint', type: 'color', default: [1, 1, 1] }
    ]
})

function program(source) {
    const result = compile(source)
    assert.deepEqual(result.diagnostics, [])
    return result
}

function values(source) {
    const result = []
    visitPlanSteps(program(source).plans, null, step => {
        if (step.op !== 'synth.diagFilter') return
        const { amount, enabled, tint } = step.args
        result.push({ amount: amount.value ?? amount, enabled, tint })
    })
    return result
}

const original = { amount: 0.7, enabled: true, tint: [1, 0, 0, 1] }
const edited = { amount: 0.2, enabled: false, tint: [0, 1, 0, 1] }
const declarations = `search synth
let n = 0.7
let flag = true
let shade = #ff0000`

test('detached filter colors keep their precision and number of channels', () => {
    for (const tint of [[0.1, 0.2, 0.3], [0.123, 0.45, 0.7, 0.8]]) {
        const compiled = program(`search synth
let shade = vec${tint.length}(${tint.join(', ')})
part layer { scene(mesh("box")).diagFilter(0.7, true, shade).write(o0) }
use(layer)
render(o0)`)
        const saved = unparse({ ...compiled, vars: [] })
        assert.deepEqual(values(saved), [{ ...original, tint }])
        assert.equal(unparse(program(saved)), saved)
    }
})

for (const [form, args] of [
    ['named', '/* gain */ amount: n, /* active */ enabled: flag, /* color */ tint: shade'],
    ['positional', '/* gain */ n, /* active */ flag, /* color */ shade']
]) {
    const filter = `.diagFilter(${args} /* end */)`
    const scene = 'scene(mesh("box"))'
    const part = `part layer { ${scene}${filter}.write(o0) }`
    for (const [scope, body] of [
        ['part', part + '\nuse(layer)'],
        ['maybe', `${scene} maybe(1) { ${filter} }.write(o0)`]
    ]) {
        for (const echo of [false, true]) {
            test(`${scope} restores detached ${form} filter values ${echo ? 'with' : 'without'} a host echo`, () => {
                const compiled = program(`${declarations}\n${body}\nrender(o0)`)
                for (const missing of ['n', 'flag', 'shade', 'all', 'none']) {
                    const vars = compiled.vars.filter(v => missing !== 'all' && v.name !== missing)
                    const saved = unparse({ ...compiled, vars }, echo ? { 1: original } : {})
                    assert.deepEqual(values(saved), [original])
                    const changed = saved.replace('= 0.7', '= 0.2').replace('= true', '= false').replace('= #ff0000', '= #00ff00')
                    const keep = name => missing === 'all' || missing === name
                    assert.deepEqual(values(changed), [{
                        amount: keep('n') ? original.amount : edited.amount,
                        enabled: keep('flag') ? original.enabled : edited.enabled,
                        tint: keep('shade') ? original.tint : edited.tint
                    }])
                    for (const mark of ['gain', 'active', 'color', 'end']) assert.equal(saved.split(`/* ${mark} */`).length, 2)
                    assert.equal(unparse(program(saved)), saved)
                }
                assert.deepEqual(values(unparse({ ...compiled, vars: [] }, { 1: edited })), [edited])
            })
        }
    }
    test(`shared parts retain common detached ${form} filter values`, () => {
        const compiled = program(`${declarations}
${part}
use(layer, _id: "first")
use(layer, _id: "second")
render(o0)`)
        const saved = unparse({ ...compiled, vars: [] })
        assert.deepEqual(values(saved), [original, original])
        assert.equal(unparse(program(saved)), saved)
    })
}

for (const [form, args] of [
    ['named', 'amount: n, enabled: flag, tint: shade'],
    ['positional', 'n, flag, shade']
]) {
    const alias = `let fx = diagFilter(${args})`
    const filter = '.fx(/* site */)'
    const scene = 'scene(mesh("box"))'
    const chain = scene + filter + '.write(o0)'
    const part = `part layer { ${chain} }\nuse(layer, _id: "first")`
    for (const [kind, body] of [
        ['part', part],
        ['maybe', `${scene} maybe(1) { ${filter} }.write(o0)`],
        ['shared', part + '\nuse(layer, _id: "other")'],
        ['compiled', chain]
    ]) {
        const shared = kind === 'shared'
        const expected = value => shared ? [value, value] : [value]
        for (const drop of ['fx', 'all']) {
            test(`${kind} expands the detached ${form} filter when removing ${drop}`, () => {
                const compiled = program(`${declarations}\n${alias}\n${body}\nrender(o0)`)
                const live = unparse(compiled, {}, { keepLetNames: true })
                assert.match(live, /\.fx\(/)
                const vars = compiled.vars.filter(v => drop !== 'all' && v.name !== drop)
                const detached = { ...compiled, vars }
                const saved = unparse(detached)
                assert.deepEqual(values(saved), expected(original))
                assert.doesNotMatch(saved, /\.fx\(/)
                assert.equal(saved.split('/* site */').length, 2)
                const changed = saved.replace('= 0.7', '= 0.2').replace('= true', '= false').replace('= #ff0000', '= #00ff00')
                assert.deepEqual(values(changed), expected(drop === 'fx' ? edited : original))
                if (kind !== 'compiled') assert.equal(unparse(program(saved)), saved)
                const overridden = unparse(detached, { 1: edited })
                assert.deepEqual(values(overridden), expected(shared ? original : edited))
                assert.equal(unparse(compiled, {}, { keepLetNames: true }), live)
            })
        }
    }
}

test('expanding a missing filter keeps call-site edits and annotations', () => {
    const compiled = program(`search synth
let fx = diagFilter(0.7, true, vec4(0.123, 0.45, 0.7, 0.8))
part layer {
    scene(mesh("box"))
      // head
      .fx(/* call */ amount: 0.6 /* end */)
      .write(o0)
}
use(layer)
render(o0)`)
    const detached = { ...compiled, vars: [] }
    assert.match(unparse(detached, {}, { visibleLets: ['fx'] }), /\.fx\(/)
    const saved = unparse(detached)
    assert.deepEqual(values(saved), [{ amount: 0.6, enabled: true, tint: [0.123, 0.45, 0.7, 0.8] }])
    for (const mark of ['// head', '/* call */', '/* end */']) assert.equal(saved.split(mark).length, 2)
    assert.equal(unparse(program(saved)), saved)
})

test('skipped scene alias expands on save without adding executable steps', () => {
    const compiled = program(`search synth
let s = scene(mesh("box", size: [2, 2, 2]))
maybe(0) { s().write(o0) }
render(o0)`)
    const live = unparse(compiled)
    assert.match(live, /\bs\(\)/)
    const saved = unparse({ ...compiled, vars: [] })
    const reopened = program(saved)
    assert.deepEqual(reopened.plans[0].then, [])
    assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
    assert.match(saved, /mesh\("box", size: \[2, 2, 2\]\)/)
    assert.equal(unparse(reopened), saved)
    assert.equal(unparse(compiled), live)
})

for (const [form, args] of [
    ['named', 'amount: n, enabled: flag, tint: shade'],
    ['positional', 'n, flag, shade']
]) {
    for (const [kind, body] of [
        ['statement', 'maybe(0) { scene(mesh("box")).fx().write(o0) }'],
        ['tail', 'scene(mesh("box")) maybe(0) { .fx() }.write(o0)']
    ]) {
        test(`skipped ${kind} preserves the detached ${form} filter without consuming overrides`, () => {
            const compiled = program(`${declarations}\nlet fx = diagFilter(${args})\n${body}\nrender(o0)`)
            const live = unparse(compiled)
            assert.match(live, /\.fx\(/)
            for (const vars of [[], compiled.vars.filter(v => v.name !== 'fx')]) {
                const saved = unparse({ ...compiled, vars }, { 1: edited })
                assert.deepEqual(values(saved), [])
                assert.deepEqual(values(saved.replace('maybe(0)', 'maybe(1)')), [original])
                assert.equal(unparse(program(saved)), saved)
            }
            assert.equal(unparse(compiled), live)
        })
    }
}
test('a skipped filter alias leaves the following live override at its original index', () => {
    const compiled = program(`${declarations}
let fx = diagFilter(n, flag, shade)
scene(mesh("box")) maybe(0) { .fx() }.diagFilter(0.4, false, #0000ff).write(o0)
render(o0)`)
    const saved = unparse({ ...compiled, vars: [] }, { 1: { amount: 0.2 } })
    const live = { amount: 0.2, enabled: false, tint: [0, 0, 1, 1] }
    assert.deepEqual(values(saved), [live])
    assert.deepEqual(values(saved.replace('maybe(0)', 'maybe(1)')), [original, live])
    assert.equal(unparse(program(saved)), saved)
})

for (const [form, prefix] of [['named', 'tint: '], ['positional', '0.5, false, ']]) {
    for (const [color, alpha] of [['vec3(x, 0.5, y)', []], ['vec4(x, 0.5, y, 0.75)', [0.75]]]) {
        const filter = `.diagFilter(${prefix}/* tint */ ${color})`
        const chain = `read(o1)${filter}.write(o0)`
        for (const [scope, body] of [
            ['statement', `maybe(0) { ${chain} }`],
            ['tail', `read(o1) maybe(0) { ${filter} }.write(o0)`]
        ]) {
            test(`skipped ${scope} retains detached components in a ${form} ${color} color`, () => {
                const compiled = program(`search synth
let x = 0.25
let y = 0.8
scene(mesh("box")).write(o1)
${body}
render(o0)`)
                const live = unparse(compiled)
                for (const drop of ['all', 'x', 'y', 'none']) {
                    const vars = compiled.vars.filter(v => drop !== 'all' && v.name !== drop)
                    const saved = unparse({ ...compiled, vars }, { 3: { tint: [1, 0, 0, 1] } })
                    const reopened = program(saved)
                    assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                    assert.deepEqual(values(saved), [])
                    assert.equal(saved.split('/* tint */').length, 2)
                    assert.equal(unparse(reopened), saved)
                    const enabled = saved.replace('maybe(0)', 'maybe(1)')
                    assert.deepEqual(values(enabled)[0].tint, [0.25, 0.5, 0.8, ...alpha])
                    const edited = enabled.replace('x = 0.25', 'x = 0.3').replace('y = 0.8', 'y = 0.6')
                    const held = key => drop === 'all' || drop === key
                    assert.deepEqual(values(edited)[0].tint, [held('x') ? 0.25 : 0.3, 0.5, held('y') ? 0.8 : 0.6, ...alpha])
                }
                assert.equal(unparse(compiled), live)
            })
        }

        const part = `part layer { ${chain} }\nuse(layer, _id: "first")`
        for (const [scope, body] of [
            ['part', part],
            ['shared', part + '\nuse(layer, _id: "second")'],
            ['maybe', `maybe(1) { ${chain} }`],
            ['tail', `read(o1) maybe(1) { ${filter} }.write(o0)`]
        ]) {
            test(`${scope} restores detached components in a ${form} ${color} color`, () => {
                const compiled = program(`search synth
let x = 0.25
let y = 0.8
scene(mesh("box")).write(o1)
${body}
render(o0)`)
                const live = unparse(compiled)
                const expected = tint => scope === 'shared' ? [tint, tint] : [tint]
                const tints = text => values(text).map(value => value.tint)
                const original = [0.25, 0.5, 0.8, ...alpha]
                for (const drop of ['all', 'x', 'y', 'none']) {
                    const vars = compiled.vars.filter(v => drop !== 'all' && v.name !== drop)
                    const saved = unparse({ ...compiled, vars })
                    assert.deepEqual(tints(saved), expected(original))
                    assert.equal(saved.split('/* tint */').length, 2)
                    assert.equal(unparse(program(saved)), saved)
                    const edited = saved.replace('x = 0.25', 'x = 0.3').replace('y = 0.8', 'y = 0.6')
                    const held = key => drop === 'all' || drop === key
                    assert.deepEqual(tints(edited), expected([held('x') ? 0.25 : 0.3, 0.5, held('y') ? 0.8 : 0.6, ...alpha]))
                }
                const detached = { ...compiled, vars: [] }
                const override = unparse(detached, { 3: { tint: [1, 0, 0, 1] } })
                assert.deepEqual(tints(override), expected(scope === 'shared' ? original : [1, 0, 0, 1]))
                assert.equal(unparse(compiled), live)
            })
        }
    }
}

test('skipped unresolved color component names keep their diagnostics on save', () => {
    const src = `search synth
scene(mesh("box")).write(o1)
maybe(0) { read(o1).diagFilter(tint: vec3(missing, 0.5, 0.8)).write(o0) }
render(o0)`
    const compiled = compile(src)
    assert.deepEqual(compiled.diagnostics.map(d => d.code), ['S002'])
    const saved = unparse(compiled)
    assert.match(saved, /\bmissing\b/)
    assert.deepEqual(compile(saved).diagnostics.map(d => d.code), ['S002'])
})

test('unresolved color component names keep their diagnostics on save', () => {
    const src = `search synth
scene(mesh("box")).write(o1)
maybe(1) { read(o1).diagFilter(tint: vec3(missing, 0.5, 0.8)).write(o0) }
render(o0)`
    const compiled = compile(src)
    assert.deepEqual(compiled.diagnostics.map(d => d.code), ['S002'])
    const saved = unparse(compiled)
    assert.match(saved, /\bmissing\b/)
    assert.deepEqual(compile(saved).diagnostics.map(d => d.code), ['S002'])
})

registerOp('synth.diagVec', {
    name: 'diagVec',
    args: [
        { name: 'v2', type: 'vec2', default: [0, 0] },
        { name: 'v3', type: 'vec3', default: [0, 0, 0] },
        { name: 'v4', type: 'vec4', default: [0, 0, 0, 0] }
    ]
})

function vectors(source) {
    const result = []
    visitPlanSteps(program(source).plans, null, step => {
        if (step.op === 'synth.diagVec') result.push(step.args)
    })
    return result
}

const vectorLets = `search synth
let a2 = vec2(0.1, 0.2)
let a3 = vec3(1, 2, 3)
let a4 = vec4(1, 2, 3, 4)`
const captured = { v2: [0.1, 0.2], v3: [1, 2, 3], v4: [1, 2, 3, 4] }

for (const [form, args] of [
    ['named', 'v2: a2, v3: a3, v4: a4'],
    ['positional', 'a2, a3, a4']
]) {
    const filter = `.diagVec(${args} /* vectors */)`
    const part = `part layer { read(o1)${filter}.write(o0) }\nuse(layer, _id: "first")`
    for (const [kind, body] of [
        ['part', part],
        ['maybe', `read(o1) maybe(1) { ${filter} }.write(o0)`],
        ['shared', part + '\nuse(layer, _id: "second")']
    ]) {
        test(`${kind} retains detached ${form} filter vectors without rounding`, () => {
            const compiled = program(`${vectorLets}\n${body}\nrender(o0)`)
            const expected = value => kind === 'shared' ? [value, value] : [value]
            for (const drop of ['all', 'a2', 'a3', 'a4', 'none']) {
                const vars = compiled.vars.filter(v => drop !== 'all' && v.name !== drop)
                const saved = unparse({ ...compiled, vars }, { 1: captured })
                assert.deepEqual(vectors(saved), expected(captured))
                assert.equal(saved.split('/* vectors */').length, 2)
                assert.equal(unparse(program(saved)), saved)
                const edited = saved.replace('= vec2(0.1,', '= vec2(6,')
                    .replace('= vec3(1,', '= vec3(7,').replace('= vec4(1,', '= vec4(8,')
                const keep = name => drop === 'all' || drop === name
                assert.deepEqual(vectors(edited), expected({
                    v2: keep('a2') ? captured.v2 : [6, 0.2],
                    v3: keep('a3') ? captured.v3 : [7, 2, 3],
                    v4: keep('a4') ? captured.v4 : [8, 2, 3, 4]
                }))
            }
            const detached = { ...compiled, vars: [] }
            assert.deepEqual(vectors(unparse(detached)), expected(captured))
            const v4 = [0.123, 0.45, 0.7, 0.8]
            const changed = unparse(detached, { 1: { v4 } })
            assert.deepEqual(vectors(changed), expected(kind === 'shared' ? captured : { ...captured, v4 }))
        })
    }

    for (const [kind, body] of [
        ['statement', `maybe(0) { scene(mesh("box"))${filter}.write(o0) }`],
        ['tail', `scene(mesh("box")) maybe(0) { ${filter} }.write(o0)`]
    ]) {
        test(`skipped ${kind} keeps detached ${form} vectors when re-enabled`, () => {
            const compiled = program(`${vectorLets}\n${body}\nrender(o0)`)
            const live = unparse(compiled)
            for (const drop of ['all', 'a2', 'a3', 'a4']) {
                const vars = compiled.vars.filter(v => drop !== 'all' && v.name !== drop)
                const saved = unparse({ ...compiled, vars }, { 1: { v4: [9, 9, 9, 9] } })
                assert.deepEqual(vectors(saved), [])
                assert.equal(unparse(program(saved)), saved)
                assert.equal(saved.split('/* vectors */').length, 2)
                const enabled = saved.replace('maybe(0)', 'maybe(1)')
                assert.deepEqual(vectors(enabled), [captured])
                const edited = enabled.replace('= vec2(0.1,', '= vec2(6,')
                const v2 = drop === 'all' || drop === 'a2' ? captured.v2 : [6, 0.2]
                assert.deepEqual(vectors(edited), [{ ...captured, v2 }])
            }
            assert.equal(unparse(compiled), live)
        })
    }
}

for (const [form, args] of [
    ['named', 'v2: vec2(/* x */ x, 0.5), v3: vec3(1, y, x), v4: vec4(x, 0, x, y)'],
    ['positional', 'vec2(/* x */ x, 0.5), vec3(1, y, x), vec4(x, 0, x, y)']
]) {
    const filter = `.diagVec(${args} /* end */)`
    const part = `part layer { read(o1)${filter}.write(o0) }\nuse(layer, _id: "first")`
    for (const [scope, body] of [
        ['part', part],
        ['shared', part + '\nuse(layer, _id: "second")'],
        ['maybe', `maybe(1) { read(o1)${filter}.write(o0) }`],
        ['tail', `read(o1) maybe(1) { ${filter} }.write(o0)`]
    ]) {
        test(`${scope} restores detached ${form} vector components in direct filters`, () => {
            const compiled = program(`search synth
let x = 0.25
let y = 0.123456
scene(mesh("box")).write(o1)
${body}
render(o0)`)
            const expected = value => scope === 'shared' ? [value, value] : [value]
            const components = (x, y) => ({ v2: [x, 0.5], v3: [1, y, x], v4: [x, 0, x, y] })
            const initial = components(0.25, 0.123456)
            const live = unparse(compiled)
            for (const drop of ['all', 'x', 'y', 'none']) {
                const vars = compiled.vars.filter(v => drop !== 'all' && v.name !== drop)
                const saved = unparse({ ...compiled, vars })
                assert.deepEqual(vectors(saved), expected(initial))
                for (const mark of ['/* x */', '/* end */']) assert.equal(saved.split(mark).length, 2)
                const edited = saved.replace('x = 0.25', 'x = 2').replace('y = 0.123456', 'y = 3')
                assert.deepEqual(vectors(edited), expected(components(
                    drop === 'all' || drop === 'x' ? 0.25 : 2,
                    drop === 'all' || drop === 'y' ? 0.123456 : 3)))
                assert.equal(unparse(program(saved)), saved)
            }
            const v2 = [0.6, 0.7]
            const overridden = unparse({ ...compiled, vars: [] }, { 3: { v2 } })
            assert.deepEqual(vectors(overridden), expected(scope === 'shared' ? initial : { ...initial, v2 }))
            assert.equal(unparse(compiled), live)
        })
    }
}

test('a detached vec4 component keeps an override within the same hex color', () => {
    const compiled = program(`search synth
let x = 0.1229
scene(mesh("box")).write(o1)
part layer { read(o1).diagVec(v4: vec4(x, 0.45, 0.7, 0.8)).write(o0) }
use(layer)
render(o0)`)
    for (const v4 of [[0.123, 0.45, 0.7, 0.8], [0.123456, 0.5, 0.123, 1]]) {
        const saved = unparse({ ...compiled, vars: [] }, { 3: { v4 } })
        assert.deepEqual(vectors(saved)[0].v4, v4)
        assert.equal(unparse(program(saved)), saved)
    }
})

test('an undeclared vector component keeps its diagnostic on save', () => {
    const compiled = compile(`search synth
scene(mesh("box")).write(o1)
part layer { read(o1).diagVec(v2: vec2(x, 0.5)).write(o0) }
use(layer)
render(o0)`)
    assert.deepEqual(compiled.diagnostics.map(d => [d.code, d.identifier]), [['S002', 'x']])
    assert.deepEqual(compile(unparse(compiled)).diagnostics, compiled.diagnostics)
})

for (const [form, args] of [
    ['named', 'v2: vec2(/* x */ x, 0.5), v3: vec3(1, y, x), v4: vec4(x, 0, x, y)'],
    ['positional', 'vec2(/* x */ x, 0.5), vec3(1, y, x), vec4(x, 0, x, y)']
]) {
    const filter = `.diagVec(${args} /* end */)`
    for (const [scope, body] of [
        ['statement', `maybe(0) { read(o1)${filter}.write(o0) }`],
        ['tail', `read(o1) maybe(0) { ${filter} }.write(o0)`]
    ]) {
        test(`skipped ${scope} restores detached ${form} vector components when enabled`, () => {
            const compiled = program(`search synth
let x = 0.25
let y = 0.123456
scene(mesh("box")).write(o1)
${body}
render(o0)`)
            for (const drop of ['all', 'x', 'y', 'none']) {
                const vars = compiled.vars.filter(v => drop !== 'all' && v.name !== drop)
                const saved = unparse({ ...compiled, vars }, { 3: { v2: [7, 8] } })
                assert.deepEqual(vectors(saved), [])
                assert.deepEqual(program(saved).compileDecisions, compiled.compileDecisions)
                assert.equal(unparse(program(saved)), saved)
                for (const mark of ['/* x */', '/* end */']) assert.equal(saved.split(mark).length, 2)
                const enabled = saved.replace('maybe(0)', 'maybe(1)')
                    .replace('x = 0.25', 'x = 2').replace('y = 0.123456', 'y = 3')
                const x = drop === 'all' || drop === 'x' ? 0.25 : 2
                const y = drop === 'all' || drop === 'y' ? 0.123456 : 3
                assert.deepEqual(vectors(enabled), [{ v2: [x, 0.5], v3: [1, y, x], v4: [x, 0, x, y] }])
            }
        })
    }
}

test('a skipped undeclared vector component keeps its diagnostic on save', () => {
    const compiled = compile(`search synth
scene(mesh("box")).write(o1)
maybe(0) { read(o1).diagVec(v2: vec2(x, 0.5)).write(o0) }
render(o0)`)
    assert.deepEqual(compiled.diagnostics.map(d => [d.code, d.identifier]), [['S002', 'x']])
    assert.deepEqual(compile(unparse(compiled)).diagnostics, compiled.diagnostics)
})

test('a structured vec4 edit survives even within the same hex color', () => {
    const declarations = vectorLets.replace('vec4(1, 2, 3, 4)', 'vec4(0.1229, 0.45, 0.7, 0.8)')
    const compiled = program(`${declarations}
part layer { read(o1).diagVec(v2: a2, v3: a3, v4: a4).write(o0) }
use(layer)
render(o0)`)
    const v4 = [0.123, 0.45, 0.7, 0.8]
    const saved = unparse(compiled, { 1: { v4 } })
    assert.deepEqual(vectors(saved), [{ ...captured, v4 }])
    assert.equal(unparse(program(saved)), saved)
})

for (const [form, arg] of [['named', 'amount: osc(speed: f)'], ['positional', 'osc(speed: f)']]) {
    const filter = `.diagFilter(/* speed */ ${arg})`
    const part = `part layer { read(o1)${filter}.write(o0) }\nuse(layer, _id: "first")`
    for (const [kind, body] of [
        ['part', part],
        ['maybe', `read(o1) maybe(1) { ${filter} }.write(o0)`],
        ['shared', part + '\nuse(layer, _id: "second")']
    ]) {
        test(`${kind} retains detached ${form} oscillator speed in a direct filter`, () => {
            const compiled = program(`search synth
let f = 2
scene(mesh("box")).write(o1)
${body}
render(o0)`)
            const expected = speed => kind === 'shared' ? [speed, speed] : [speed]
            const speeds = source => values(source).map(({ amount }) => amount.speed ?? amount)
            const live = unparse(compiled)
            assert.deepEqual(speeds(live.replace('= 2', '= 3')), expected(3))
            const detached = { ...compiled, vars: [] }
            const saved = unparse(detached)
            assert.deepEqual(speeds(saved), expected(2))
            const edited = unparse(detached, { 3: { amount: 0.75 } })
            assert.deepEqual(speeds(edited), expected(kind === 'shared' ? 2 : 0.75))
            assert.equal(saved.split('/* speed */').length, 2)
            assert.equal(unparse(program(saved)), saved)
            assert.match(unparse(detached, {}, { visibleLets: ['f'] }), /speed: f\b/)
            assert.equal(unparse(compiled), live)
        })
    }
}

for (const [form, prefix] of [['named', 'amount: '], ['positional', '']]) {
    const filter = `.diagFilter(/* bounds */ ${prefix}osc(min: lo, max: hi))`
    for (const [kind, body] of [
        ['statement', `maybe(0) { read(o1)${filter}.write(o0) }`],
        ['tail', `read(o1) maybe(0) { ${filter} }.write(o0)`]
    ]) {
        test(`skipped ${kind} keeps detached ${form} oscillator bounds when re-enabled`, () => {
            const compiled = program(`search synth
let lo = 0
let hi = 0.8
scene(mesh("box")).write(o1)
${body}
render(o0)`)
            const live = unparse(compiled)
            for (const drop of ['lo', 'hi', 'all', 'none']) {
                const vars = compiled.vars.filter(v => drop !== 'all' && v.name !== drop)
                const saved = unparse({ ...compiled, vars }, { 3: { amount: 0.75 } })
                const reopened = program(saved)
                assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                assert.deepEqual(values(saved), [])
                assert.equal(saved.split('/* bounds */').length, 2)
                assert.equal(unparse(reopened), saved)
                const enabled = saved.replace('maybe(0)', 'maybe(1)')
                const bounds = text => values(text).map(({ amount }) => [amount.min, amount.max])
                assert.deepEqual(bounds(enabled), [[0, 0.8]])
                const changed = enabled.replace('lo = 0', 'lo = 0.3').replace('hi = 0.8', 'hi = 0.6')
                const held = name => drop === 'all' || drop === name
                assert.deepEqual(bounds(changed), [[held('lo') ? 0 : 0.3, held('hi') ? 0.8 : 0.6]])
            }
            assert.equal(unparse(compiled), live)
        })
    }

    const part = `part layer { read(o1)${filter}.write(o0) }\nuse(layer, _id: "first")`
    for (const [kind, body] of [
        ['part', part],
        ['maybe', `maybe(1) { read(o1)${filter}.write(o0) }`],
        ['tail', `read(o1) maybe(1) { ${filter} }.write(o0)`],
        ['shared', part + '\nuse(layer, _id: "second")']
    ]) {
        test(`${kind} keeps detached ${form} oscillator bounds in a direct filter`, () => {
            const expected = pair => kind === 'shared' ? [pair, pair] : [pair]
            const bounds = text => values(text).map(({ amount }) => amount.type === 'Oscillator'
                ? [amount.min, amount.max] : amount)
            for (const [lo, hi] of [[0.2, 0.8], [0, 1]]) {
                const compiled = program(`search synth
let lo = ${lo}
let hi = ${hi}
scene(mesh("box")).write(o1)
${body}
render(o0)`)
                const live = unparse(compiled)
                for (const drop of ['all', 'lo', 'hi', 'none']) {
                    const vars = compiled.vars.filter(v => drop !== 'all' && v.name !== drop)
                    const saved = unparse({ ...compiled, vars })
                    assert.deepEqual(bounds(saved), expected([lo, hi]))
                    assert.equal(saved.split('/* bounds */').length, 2)
                    assert.equal(unparse(program(saved)), saved)
                    const edited = saved.replace(`lo = ${lo}`, 'lo = 0.3').replace(`hi = ${hi}`, 'hi = 0.6')
                    const held = name => drop === 'all' || drop === name
                    assert.deepEqual(bounds(edited), expected([held('lo') ? lo : 0.3, held('hi') ? hi : 0.6]))
                }
                const override = unparse({ ...compiled, vars: [] }, { 3: { amount: 0.75 } })
                assert.deepEqual(bounds(override), expected(kind === 'shared' ? [lo, hi] : 0.75))
                assert.equal(unparse(compiled), live)
            }
        })
    }
}

test('structured filters retain visible oscillator speed and recover a detached default', () => {
    const compiled = program(`search synth
let f = 1
let hi = 0.8
scene(mesh("box")).write(o1)
part layer { read(o1).diagFilter(osc(speed: f, max: hi)).write(o0) }
use(layer)
render(o0)`)
    const saved = unparse({ ...compiled, vars: compiled.vars.filter(v => v.name !== 'f') })
    const [reopened] = values(saved.replace('= 0.8', '= 0.6'))
    assert.equal(reopened.amount.speed, 1)
    assert.equal(reopened.amount.max, 0.6)
    assert.equal(unparse(program(saved)), saved)
    assert.match(unparse(compiled), /speed: f\b/)
})

for (const [form, prefix] of [['named', 'amount: '], ['positional', '']]) {
    const filter = `.diagFilter(/* audio */ ${prefix}audio(band: mid, min: lo, channel: ch))`
    for (const [kind, body] of [
        ['statement', `maybe(0) { read(o1)${filter}.write(o0) }`],
        ['tail', `read(o1) maybe(0) { ${filter} }.write(o0)`]
    ]) {
        test(`skipped ${kind} retains detached ${form} audio controls when re-enabled`, () => {
            const compiled = program(`search synth
let lo = 0.1
let ch = 2
scene(mesh("box")).write(o1)
${body}
render(o0)`)
            const live = unparse(compiled)
            for (const drop of ['ch', 'lo', 'all', 'none']) {
                const vars = compiled.vars.filter(v => drop !== 'all' && v.name !== drop)
                const saved = unparse({ ...compiled, vars }, { 3: { amount: 0.75 } })
                const reopened = program(saved)
                assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                assert.deepEqual(values(saved), [])
                assert.equal(saved.split('/* audio */').length, 2)
                assert.equal(unparse(reopened), saved)
                const enabled = saved.replace('maybe(0)', 'maybe(1)')
                const controls = text => values(text).map(({ amount }) => [amount.band, amount.min, amount.channel])
                assert.deepEqual(controls(enabled), [[1, 0.1, 2]])
                const changed = enabled.replace('= 0.1', '= 0.3').replace('= 2', '= 4')
                const held = name => drop === 'all' || drop === name
                assert.deepEqual(controls(changed), [[1, held('lo') ? 0.1 : 0.3, held('ch') ? 2 : 4]])
            }
            assert.equal(unparse(compiled), live)
        })
    }

    const part = `part layer { read(o1)${filter}.write(o0) }\nuse(layer, _id: "first")`
    for (const [kind, body] of [
        ['part', part],
        ['maybe', `read(o1) maybe(1) { ${filter} }.write(o0)`],
        ['shared', part + '\nuse(layer, _id: "second")']
    ]) {
        test(`${kind} retains detached ${form} audio controls in a direct filter`, () => {
            const compiled = program(`search synth
let lo = 0.1
let ch = 2
scene(mesh("box")).write(o1)
${body}
render(o0)`)
            const live = unparse(compiled)
            const expected = value => kind === 'shared' ? [value, value] : [value]
            const controls = source => values(source).map(({ amount }) => amount.type === 'Audio'
                ? [amount.band, amount.min, amount.channel] : amount)
            const original = [1, 0.1, 2]
            for (const missing of ['all', 'lo', 'ch', 'none']) {
                const vars = compiled.vars.filter(v => missing !== 'all' && v.name !== missing)
                const saved = unparse({ ...compiled, vars })
                assert.deepEqual(controls(saved), expected(original))
                assert.equal(saved.split('/* audio */').length, 2)
                assert.equal(unparse(program(saved)), saved)
                const changed = saved.replace('= 0.1', '= 0.3').replace('= 2', '= 4')
                const keep = name => missing === 'all' || missing === name
                assert.deepEqual(controls(changed), expected([1, keep('lo') ? 0.1 : 0.3, keep('ch') ? 2 : 4]))
            }
            const detached = { ...compiled, vars: [] }
            const edited = unparse(detached, { 3: { amount: 0.75 } })
            assert.deepEqual(controls(edited), expected(kind === 'shared' ? original : 0.75))
            assert.equal(unparse(compiled), live)
        })
    }
}

for (const [form, arg] of [['named', 'amount: signal'], ['positional', 'signal']]) {
    const filter = `.diagFilter(/* signal */ ${arg})`
    for (const [kind, body] of [
        ['statement', `maybe(0) { read(o1)${filter}.write(o0) }`],
        ['tail', `read(o1) maybe(0) { ${filter} }.write(o0)`]
    ]) {
        test(`skipped ${kind} recovers a detached ${form} audio alias when re-enabled`, () => {
            const compiled = program(`search synth
let signal = audio(band: mid, channel: 2)
scene(mesh("box")).write(o1)
${body}
render(o0)`)
            const live = unparse(compiled)
            const saved = unparse({ ...compiled, vars: [] }, { 3: { amount: 0.75 } })
            const reopened = program(saved)
            assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
            assert.deepEqual(values(saved), [])
            assert.equal(unparse(reopened), saved)
            assert.equal(saved.split('/* signal */').length, 2)
            const controls = text => values(text.replace('maybe(0)', 'maybe(1)'))
                .map(({ amount }) => [amount.type, amount.band, amount.channel])
            assert.deepEqual(controls(saved), [['Audio', 1, 2]])
            assert.deepEqual(controls(live.replace('channel: 2', 'channel: 4')), [['Audio', 1, 4]])
            assert.equal(unparse(compiled), live)
        })
    }

    const part = `part layer { read(o1)${filter}.write(o0) }\nuse(layer, _id: "first")`
    for (const [kind, body] of [
        ['part', part],
        ['maybe', `maybe(1) { read(o1)${filter}.write(o0) }`],
        ['tail', `read(o1) maybe(1) { ${filter} }.write(o0)`],
        ['shared', part + '\nuse(layer, _id: "second")']
    ]) {
        test(`${kind} recovers a detached ${form} audio alias in a direct filter`, () => {
            const compiled = program(`search synth
let ch = 2
let signal = audio(band: mid, min: 0.2, channel: ch)
scene(mesh("box")).write(o1)
${body}
render(o0)`)
            const expected = value => kind === 'shared' ? [value, value] : [value]
            const controls = source => values(source).map(({ amount }) => amount.type === 'Audio'
                ? [amount.band, amount.min, amount.max, amount.channel] : amount)
            const live = unparse(compiled)
            assert.deepEqual(controls(live.replace('min: 0.2', 'min: 0.3')), expected([1, 0.3, 1, 2]))
            const original = [1, 0.2, 1, 2]
            for (const vars of [[], compiled.vars.filter(v => v.name === 'ch')]) {
                const saved = unparse({ ...compiled, vars })
                assert.deepEqual(controls(saved), expected(original))
                assert.equal(saved.split('/* signal */').length, 2)
                assert.equal(unparse(program(saved)), saved)
                assert.deepEqual(controls(saved.replace('ch = 2', 'ch = 4')), expected([1, 0.2, 1, vars.length ? 4 : 2]))
            }
            const detached = { ...compiled, vars: [] }
            const override = unparse(detached, { 3: { amount: 0.75 } })
            assert.deepEqual(controls(override), expected(kind === 'shared' ? original : 0.75))
            assert.match(unparse(detached, {}, { visibleLets: ['signal'] }), /\bsignal\s*\)/)
            assert.equal(unparse(compiled), live)
        })
    }
}

test('detaching an audio alias keeps visible default bounds editable', () => {
    const compiled = program(`search synth
let lo = 0
let hi = 1
let a = audio(band: mid, min: lo, max: hi)
scene(mesh("box")).write(o1)
part layer { read(o1).diagFilter(amount: a).write(o0) }
use(layer)
render(o0)`)
    const saved = unparse({ ...compiled, vars: compiled.vars.filter(v => v.name !== 'a') })
    const [{ amount }] = values(saved.replace('lo = 0', 'lo = 0.2').replace('hi = 1', 'hi = 0.7'))
    assert.deepEqual([amount.type, amount.min, amount.max], ['Audio', 0.2, 0.7])
    assert.equal(unparse(program(saved)), saved)
})

test('detaching audio band and channel keeps editable default bounds', () => {
    const compiled = program(`search synth
let b = audioBand.vol
let lo = 0
let hi = 1
let ch = 2
scene(mesh("box")).write(o1)
part layer { read(o1).diagFilter(audio(band: b, min: lo, max: hi, channel: ch)).write(o0) }
use(layer)
render(o0)`)
    const vars = compiled.vars.filter(v => v.name === 'lo' || v.name === 'hi')
    const saved = unparse({ ...compiled, vars })
    const [{ amount }] = values(saved.replace('= 0', '= 0.2').replace('= 1', '= 0.9'))
    assert.deepEqual([amount.band, amount.min, amount.max, amount.channel], [3, 0.2, 0.9, 2])
    assert.equal(unparse(program(saved)), saved)
})

for (const [form, args] of [['named', 'amount: n'], ['positional', 'n']]) {
    const call = `.diagFilter(${args})`
    for (const [kind, body] of [
        ['statement', `maybe(0) { scene(mesh("box"))${call}.write(o0) }`],
        ['tail', `scene(mesh("box")) maybe(0) { ${call} }.diagFilter(0.4).write(o0)`]
    ]) {
        test(`a skipped ${kind} keeps its detached ${form} scalar filter argument`, () => {
            const compiled = program(`search synth
let n = 0.7
${body}
render(o0)`)
            const live = unparse(compiled)
            const saved = unparse({ ...compiled, vars: [] }, { 1: { amount: 0.2 } })
            const reopened = program(saved)
            const amounts = text => values(text).map(value => value.amount)
            const active = kind === 'tail' ? [0.2] : []
            assert.deepEqual(amounts(saved), active)
            assert.deepEqual(amounts(saved.replace('maybe(0)', 'maybe(1)')), [0.7, ...active])
            assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
            assert.equal(unparse(reopened), saved)
            const changed = live.replace('let n = 0.7', 'let n = 0.3').replace('maybe(0)', 'maybe(1)')
            assert.equal(amounts(changed)[0], 0.3)
            assert.equal(unparse(compiled), live)
        })
    }
}

for (const [form, args] of [
    ['named', 'enabled: flag, tint: shade'],
    ['positional', '0.5, flag, shade']
]) {
    const filter = `.diagFilter(${args})`
    for (const [kind, body] of [
        ['statement', `maybe(0) { scene(mesh("box"))${filter}.write(o0) }`],
        ['tail', `scene(mesh("box")) maybe(0) { ${filter} }.write(o0)`]
    ]) {
        test(`skipped ${kind} keeps detached ${form} boolean and color arguments`, () => {
            const compiled = program(`${declarations}\n${body}\nrender(o0)`)
            const live = unparse(compiled)
            for (const drop of ['flag', 'shade', 'both']) {
                const vars = compiled.vars.filter(v => drop !== 'both' && v.name !== drop)
                const saved = unparse({ ...compiled, vars })
                const reopened = program(saved)
                assert.deepEqual(values(saved), [])
                assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                assert.equal(unparse(reopened), saved)
                const enabled = saved.replace('maybe(0)', 'maybe(1)')
                assert.deepEqual(values(enabled), [{ ...original, amount: 0.5 }])
                const changed = enabled.replace('= true', '= false').replace('= #ff0000', '= #00ff00')
                assert.deepEqual(values(changed), [{
                    amount: 0.5, enabled: drop !== 'shade', tint: drop === 'flag' ? edited.tint : original.tint
                }])
            }
            assert.equal(unparse(compiled), live)
        })
    }
}

for (const [form, arg] of [['named', 'amount: osc(speed: f)'], ['positional', 'osc(speed: f)']]) {
    const filter = `.diagFilter(/* rate */ ${arg})`
    for (const [kind, body] of [
        ['statement', `maybe(0) { read(o1)${filter}.write(o0) }`],
        ['tail', `read(o1) maybe(0) { ${filter} }.write(o0)`]
    ]) {
        test(`skipped ${kind} retains ${form} oscillator speed when re-enabled`, () => {
            const compiled = program(`search synth
let f = 2
scene(mesh("box")).write(o1)
${body}
render(o0)`)
            const speed = source => values(source.replace('maybe(0)', 'maybe(1)'))[0].amount.speed
            const live = unparse(compiled)
            assert.equal(speed(live.replace('= 2', '= 3')), 3)
            const detached = { ...compiled, vars: [] }
            const saved = unparse(detached)
            assert.deepEqual(values(saved), [])
            assert.deepEqual(program(saved).compileDecisions, compiled.compileDecisions)
            assert.equal(speed(saved), 2)
            assert.equal(saved.split('/* rate */').length, 2)
            assert.equal(unparse(program(saved)), saved)
            assert.match(unparse(detached, {}, { visibleLets: ['f'] }), /speed: f\b/)
            assert.equal(unparse(compiled), live)
        })
    }
}

test('a skipped oscillator leaves the next filter edit at its live index', () => {
    const compiled = program(`search synth
let f = 2
scene(mesh("box")).write(o1)
read(o1) maybe(0) { .diagFilter(osc(speed: f)) }.diagFilter(0.4).write(o0)
render(o0)`)
    const saved = unparse({ ...compiled, vars: [] }, { 3: { amount: 0.75 } })
    assert.deepEqual(values(saved).map(v => v.amount), [0.75])
    const [skipped, live] = values(saved.replace('maybe(0)', 'maybe(1)'))
    assert.equal(skipped.amount.speed, 2)
    assert.equal(live.amount, 0.75)
})

for (const [form, arg] of [['named', 'amount: midi(channel: f)'], ['positional', 'midi(channel: f)']]) {
    const filter = `.diagFilter(/* channel */ ${arg})`
    for (const [kind, body] of [
        ['statement', `maybe(0) { read(o1)${filter}.write(o0) }`],
        ['tail', `read(o1) maybe(0) { ${filter} }.write(o0)`]
    ]) {
        test(`skipped ${kind} retains ${form} MIDI channel when re-enabled`, () => {
            const compiled = program(`search synth
let f = 2
scene(mesh("box")).write(o1)
${body}
render(o0)`)
            const channel = source => values(source.replace('maybe(0)', 'maybe(1)'))[0].amount.channel
            const live = unparse(compiled)
            assert.equal(channel(live.replace('= 2', '= 3')), 3)
            const detached = { ...compiled, vars: [] }
            const saved = unparse(detached)
            assert.deepEqual(values(saved), [])
            assert.deepEqual(program(saved).compileDecisions, compiled.compileDecisions)
            assert.equal(channel(saved), 2)
            assert.equal(saved.split('/* channel */').length, 2)
            assert.equal(unparse(program(saved)), saved)
            assert.match(unparse(detached, {}, { visibleLets: ['f'] }), /channel: f\b/)
            assert.equal(unparse(compiled), live)
        })
    }
}

test('a skipped MIDI control leaves the next filter edit at its live index', () => {
    const compiled = program(`search synth
let f = 2
scene(mesh("box")).write(o1)
read(o1) maybe(0) { .diagFilter(midi(channel: f)) }.diagFilter(0.4).write(o0)
render(o0)`)
    const saved = unparse({ ...compiled, vars: [] }, { 3: { amount: 0.75 } })
    assert.deepEqual(values(saved).map(v => v.amount), [0.75])
    const [skipped, live] = values(saved.replace('maybe(0)', 'maybe(1)'))
    assert.equal(skipped.amount.channel, 2)
    assert.equal(live.amount, 0.75)
})

test('a skipped MIDI control keeps live default bounds when its channel is detached', () => {
    const compiled = program(`search synth
let ch = 2
let lo = 0
let hi = 1
let s = 1
scene(mesh("box")).write(o1)
maybe(0) {
    read(o1).diagFilter(midi(channel: ch, min: lo, max: hi, sensitivity: s)).write(o0)
}
render(o0)`)
    const params = source => {
        const [{ amount }] = values(source.replace('maybe(0)', 'maybe(1)'))
        return [amount.channel, amount.min, amount.max, amount.sensitivity]
    }
    const vars = compiled.vars.filter(v => v.name !== 'ch')
    const saved = unparse({ ...compiled, vars })
    const edited = saved.replace('lo = 0', 'lo = 0.2').replace('hi = 1', 'hi = 0.8').replace('s = 1', 's = 3')
    assert.deepEqual(params(edited), [2, 0.2, 0.8, 3])
    assert.equal(unparse(program(saved)), saved)
    const detached = unparse({ ...compiled, vars: [] })
    assert.deepEqual(params(detached), [2, 0, 1, 1])
    assert.equal(unparse(program(detached)), detached)
})

test('a skipped filter recovers its detached MIDI alias', () => {
    const compiled = program(`search synth
let ch = 3
let input = midi(channel: ch)
scene(mesh("box")).write(o1)
maybe(0) { read(o1).diagFilter(amount: input).write(o0) }
render(o0)`)
    const saved = unparse({ ...compiled, vars: [] })
    assert.deepEqual(values(saved), [])
    assert.equal(values(saved.replace('maybe(0)', 'maybe(1)'))[0].amount.channel, 3)
    assert.equal(unparse(program(saved)), saved)
})

for (const [form, arg] of [['named', 'amount: f'], ['positional', 'f']]) {
    const filter = `.diagFilter(/* control */ ${arg} /* end */)`
    const chain = `read(o1)${filter}.write(o0)`
    for (const [scope, body] of [
        ['statement', `maybe(0) { ${chain} }`],
        ['tail', `read(o1) maybe(0) { ${filter} }.write(o0)`]
    ]) {
        test(`skipped ${scope} restores a detached ${form} oscillator alias on re-enable`, () => {
            const compiled = program(`search synth
let f = osc(speed: 2, offset: 0.25)
scene(mesh("box")).write(o1)
${body}
render(o0)`)
            const live = unparse(compiled)
            const saved = unparse({ ...compiled, vars: [] }, { 3: { amount: 0.75 } })
            const reopened = program(saved)
            assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
            assert.deepEqual(values(saved), [])
            assert.equal(unparse(reopened), saved)
            for (const mark of ['/* control */', '/* end */']) assert.equal(saved.split(mark).length, 2)
            const controls = text => values(text.replace('maybe(0)', 'maybe(1)'))
                .map(({ amount }) => [amount.type, amount.speed, amount.offset])
            assert.deepEqual(controls(saved), [['Oscillator', 2, 0.25]])
            assert.deepEqual(controls(live.replace('speed: 2', 'speed: 3')), [['Oscillator', 3, 0.25]])
            assert.equal(unparse(compiled), live)
        })
    }

    const part = `part layer { ${chain} }\nuse(layer, _id: "first")`
    for (const [scope, body] of [
        ['part', part],
        ['shared', part + '\nuse(layer, _id: "second")'],
        ['maybe', `maybe(1) { ${chain} }`],
        ['nested', `maybe(1) { maybe(1) { ${chain} } }`],
        ['tail', `read(o1) maybe(1) { ${filter} }.write(o0)`]
    ]) {
        test(`${scope} restores a detached ${form} oscillator alias in a direct filter`, () => {
            const compiled = program(`search synth
let f = osc(speed: 2, offset: 0.25)
scene(mesh("box")).write(o1)
${body}
render(o0)`)
            const expected = value => scope === 'shared' ? [value, value] : [value]
            const controls = source => values(source).map(({ amount }) =>
                typeof amount === 'number' ? amount : [amount.type, amount.speed, amount.offset])
            const live = unparse(compiled)
            assert.deepEqual(controls(live.replace('speed: 2', 'speed: 3')), expected(['Oscillator', 3, 0.25]))
            const detached = { ...compiled, vars: [] }
            const saved = unparse(detached)
            const original = ['Oscillator', 2, 0.25]
            assert.deepEqual(controls(saved), expected(original))
            for (const mark of ['/* control */', '/* end */']) assert.equal(saved.split(mark).length, 2)
            assert.equal(unparse(program(saved)), saved)
            const edited = unparse(detached, { 3: { amount: 0.75 } })
            assert.deepEqual(controls(edited), expected(scope === 'shared' ? original : 0.75))
            assert.match(unparse(detached, {}, { visibleLets: ['f'] }), /\bf\b/)
            assert.equal(unparse(compiled), live)
        })
    }
}

test('detaching an outer oscillator leaves the local filter alias editable', () => {
    const compiled = program(`search synth
let f = osc(speed: 2)
scene(mesh("box")).write(o1)
maybe(1) {
    let f = osc(speed: 3)
    read(o1).diagFilter(amount: f).write(o0)
}
render(o0)`)
    const saved = unparse({ ...compiled, vars: [] })
    assert.match(saved, /amount: f\b/)
    assert.equal(values(saved.replace('speed: 3', 'speed: 4'))[0].amount.speed, 4)
    assert.equal(unparse(program(saved)), saved)
})
