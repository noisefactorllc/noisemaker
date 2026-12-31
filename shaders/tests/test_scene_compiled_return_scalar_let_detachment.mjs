import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { compile, unparse } from '../src/lang/index.js'

function findReturnPlan(compiled) {
    const visit = (plans) => {
        for (const plan of plans || []) {
            if (plan?.type === 'Return') return plan
            if (plan?.type === 'Branch') {
                const inThen = visit(plan.then)
                if (inThen) return inThen
                for (const branch of plan.elif || []) {
                    const inElif = visit(branch.then)
                    if (inElif) return inElif
                }
                const inElse = visit(plan.else)
                if (inElse) return inElse
            }
        }
        return null
    }
    return visit(compiled.plans)
}

describe('detached scalar returns in compiled scene programs', () => {
    it('recovers detached numeric, zero, boolean, and string return values while preserving visible names and comments', () => {
        for (const [decl, expectedType, expectedValue, expectedRegex] of [
            ['let n = 2', 'Number', 2, /return 2\b/],
            ['let n = 0', 'Number', 0, /return 0\b/],
            ['let n = -3.5', 'Number', -3.5, /return -3\.5\b/],
            ['let n = true', 'Boolean', true, /return true\b/],
            ['let n = false', 'Boolean', false, /return false\b/],
            ['let n = "ready"', 'String', 'ready', /return "ready"/]
        ]) {
            const src = [
                'search synth',
                decl,
                'scene(mesh("box")).write(o0)',
                'return n',
                'render(o0)'
            ].join('\n')

            const compiled = compile(src)
            assert.deepEqual(compiled.diagnostics, [])
            const origRet = findReturnPlan(compiled)
            assert.equal(origRet?.value?.type, expectedType)
            assert.equal(origRet?.value?.value, expectedValue)

            // Visible declaration keeps editable return name
            const normal = unparse(compiled)
            assert.match(normal, /return n\b/)
            const normalRecompiled = compile(normal)
            assert.deepEqual(normalRecompiled.diagnostics, [])
            assert.equal(findReturnPlan(normalRecompiled)?.value?.type, expectedType)
            assert.equal(findReturnPlan(normalRecompiled)?.value?.value, expectedValue)

            // Detached declaration recovers the resolved scalar literal
            const detached = unparse({ ...compiled, vars: [] })
            assert.match(detached, expectedRegex)
            assert.doesNotMatch(detached, /return n\b/)
            const recompiled = compile(detached)
            assert.deepEqual(recompiled.diagnostics, [])
            const recompiledRet = findReturnPlan(recompiled)
            assert.equal(recompiledRet?.value?.type, expectedType)
            assert.equal(recompiledRet?.value?.value, expectedValue)
            assert.equal(unparse(recompiled), detached)
        }

        // Comments before and on return survive detachment
        const commentedSrc = [
            'search synth',
            'let n = 2',
            'scene(mesh("box")).write(o0)',
            '/* before */',
            'return /* val */ n',
            'render(o0)'
        ].join('\n')
        const commented = compile(commentedSrc)
        assert.deepEqual(commented.diagnostics, [])
        const commentedDetached = unparse({ ...commented, vars: [] })
        assert.match(commentedDetached, /\/\* before \*\/\n\/\* val \*\/\nreturn 2\b/)
        const commentedRecompiled = compile(commentedDetached)
        assert.deepEqual(commentedRecompiled.diagnostics, [])
        assert.equal(findReturnPlan(commentedRecompiled)?.value?.type, 'Number')
        assert.equal(findReturnPlan(commentedRecompiled)?.value?.value, 2)
        assert.equal(unparse(commentedRecompiled), commentedDetached)
    })

    it('preserves bare return, partial detachment, compiled branch returns, and block-local lets', () => {
        // Bare return stays bare
        const bareSrc = [
            'search synth',
            'let unused = 5',
            'scene(mesh("box")).write(o0)',
            'return',
            'render(o0)'
        ].join('\n')
        const bare = compile(bareSrc)
        assert.deepEqual(bare.diagnostics, [])
        const bareDetached = unparse({ ...bare, vars: [] })
        assert.match(bareDetached, /\nreturn\n/)
        const bareRecompiled = compile(bareDetached)
        assert.deepEqual(bareRecompiled.diagnostics, [])
        assert.equal(findReturnPlan(bareRecompiled)?.value, undefined)
        assert.equal(unparse(bareRecompiled), bareDetached)

        // Compiled if branch with detached outer return let vs visible local let
        const branchSrc = [
            'search synth',
            'let outerN = 4.25',
            'scene(mesh("box")).write(o0)',
            'if (true) {',
            '  return outerN',
            '}',
            'render(o0)'
        ].join('\n')
        const branch = compile(branchSrc)
        assert.deepEqual(branch.diagnostics, [])
        const branchDetached = unparse({ ...branch, vars: [] })
        assert.match(branchDetached, /return 4\.25\b/)
        assert.doesNotMatch(branchDetached, /return outerN\b/)
        const branchRecompiled = compile(branchDetached)
        assert.deepEqual(branchRecompiled.diagnostics, [])
        assert.equal(findReturnPlan(branchRecompiled)?.value?.type, 'Number')
        assert.equal(findReturnPlan(branchRecompiled)?.value?.value, 4.25)
        assert.equal(unparse(branchRecompiled), branchDetached)

        const localBranchSrc = [
            'search synth',
            'let unused = 1',
            'scene(mesh("box")).write(o0)',
            'if (true) {',
            '  let localN = 7',
            '  return localN',
            '}',
            'render(o0)'
        ].join('\n')
        const localBranch = compile(localBranchSrc)
        assert.deepEqual(localBranch.diagnostics, [])
        const localDetached = unparse({ ...localBranch, vars: [] })
        assert.match(localDetached, /let localN = 7/)
        assert.match(localDetached, /return localN\b/)
        const localRecompiled = compile(localDetached)
        assert.deepEqual(localRecompiled.diagnostics, [])
        assert.equal(findReturnPlan(localRecompiled)?.value?.type, 'Number')
        assert.equal(findReturnPlan(localRecompiled)?.value?.value, 7)
        assert.equal(unparse(localRecompiled), localDetached)
    })
})

describe('detached scalar returns in structured scenes', () => {
    for (const [scope, body] of [
        ['maybe', 'maybe(1) { return /* value */ v }'],
        ['part', 'part p { if (true) { return /* value */ v } }\nuse(p)'],
        ['nested', 'maybe(1) { if (false) { break } elif (true) { return /* value */ v } }']
    ]) {
        it(`saves the resolved ${scope} return only after the declaration is removed`, () => {
            for (const literal of ['2', '0', '-3.5', 'true', 'false', '"ready"']) {
                const compiled = compile(`search synth\nlet v = ${literal}\n${body}\nrender(o0)`)
                assert.deepEqual(compiled.diagnostics, [])
                const live = unparse(compiled)
                assert.match(live, /return v\b/)
                const changed = compile(live.replace('= ' + literal, '= 7'))
                assert.deepEqual(changed.diagnostics, [])
                assert.equal(findReturnPlan(changed).value.value, 7)
                const detached = { ...compiled, vars: [] }
                const saved = unparse(detached)
                const reopened = compile(saved)
                assert.deepEqual(reopened.diagnostics, [])
                const expected = findReturnPlan(compiled).value
                const actual = findReturnPlan(reopened).value
                assert.deepEqual([actual.type, actual.value], [expected.type, expected.value])
                assert.equal(saved.split('/* value */').length, 2)
                assert.equal(unparse(reopened), saved)
                assert.match(unparse(detached, {}, { visibleLets: ['v'] }), /return v\b/)
                assert.equal(unparse(compiled), live)
            }
        })
    }

    it('retains a block-local return binding and a bare return', () => {
        const compiled = compile(`search synth
let unused = 5
maybe(1) {
    let local = false
    if (true) { return local } else { return }
}
render(o0)`)
        assert.deepEqual(compiled.diagnostics, [])
        const saved = unparse({ ...compiled, vars: [] })
        assert.match(saved, /return local\b/)
        assert.match(saved, /else \{\s*return\s*\}/)
        const reopened = compile(saved.replace('= false', '= true'))
        assert.deepEqual(reopened.diagnostics, [])
        assert.equal(findReturnPlan(reopened).value.value, true)
    })

    it('requires a common value before expanding a return shared by part instances', () => {
        const compiled = compile(`search synth
let v = 2
part p { if (true) { return v } }
use(p, _id: "one")
use(p, _id: "two")
render(o0)`)
        assert.deepEqual(compiled.diagnostics, [])
        const detached = { ...compiled, vars: [] }
        assert.match(unparse(detached), /return 2\b/)
        const second = findReturnPlan({ plans: [compiled.plans[1]] })
        second.value = { type: 'Number', value: 3 }
        assert.match(unparse(detached), /return v\b/)
    })
})

describe('detached vector returns in structured scenes', () => {
    for (const [scope, body] of [
        ['maybe', 'maybe(1) { return /* value */ v }'],
        ['part', 'part p { if (true) { return /* value */ v } }\nuse(p)'],
        ['nested', 'maybe(1) { if (false) { break } elif (true) { return /* value */ v } }']
    ]) {
        it(`restores a finite ${scope} vector without losing editable declarations`, () => {
            for (const numbers of [[0.25, 0.8], [0, -2, 1], [0.123456, 0.25, 0.8, 1]]) {
                const name = `vec${numbers.length}`
                const literal = `${name}(${numbers.join(', ')})`
                const compiled = compile(`search synth\nlet v = ${literal}\n${body}\nrender(o0)`)
                assert.deepEqual(compiled.diagnostics, [])
                const live = unparse(compiled)
                assert.match(live, /return v\b/)
                const edited = compile(live.replace(`= ${literal}`, '= vec2(1, 2)'))
                assert.deepEqual(edited.diagnostics, [])
                assert.deepEqual(findReturnPlan(edited).value.args.map(arg => arg.value), [1, 2])
                const detached = { ...compiled, vars: [] }
                const saved = unparse(detached)
                const reopened = compile(saved)
                assert.deepEqual(reopened.diagnostics, [])
                const { value } = findReturnPlan(reopened)
                assert.equal(value.type, 'Call')
                assert.equal(value.name, name)
                assert.deepEqual(value.args.map(arg => arg.value), numbers)
                assert.equal(saved.split('/* value */').length, 2)
                assert.equal(unparse(reopened), saved)
                assert.match(unparse(detached, {}, { visibleLets: ['v'] }), /return v\b/)
                assert.equal(unparse(compiled), live)
            }
        })
    }

    it('keeps a visible component editable when the vector is detached', () => {
        const compiled = compile('search synth\nlet x = 0.2\nlet v = vec2(x, 0.8)\nmaybe(1) { return v }\nrender(o0)')
        assert.deepEqual(compiled.diagnostics, [])
        const saved = unparse({ ...compiled, vars: compiled.vars.filter(v => v.name !== 'v') })
        const edited = compile(saved.replace('x = 0.2', 'x = 0.6'))
        assert.deepEqual(edited.diagnostics, [])
        assert.equal(findReturnPlan(edited).value.type, 'Call')
        assert.equal(findReturnPlan(edited).value.args[0].value, 0.6)
        const detached = compile(unparse({ ...compiled, vars: [] }))
        assert.deepEqual(detached.diagnostics, [])
        assert.equal(findReturnPlan(detached).value.args[0].value, 0.2)
    })

    it('expands a shared vector only when all uses agree', () => {
        const compiled = compile(`search synth
let v = vec2(0.25, 0.8)
part p { if (true) { return v } }
use(p, _id: "one")
use(p, _id: "two")
render(o0)`)
        assert.deepEqual(compiled.diagnostics, [])
        const detached = { ...compiled, vars: [] }
        assert.match(unparse(detached), /return vec2\(0\.25, 0\.8\)/)
        const second = findReturnPlan({ plans: [compiled.plans[1]] })
        second.value = { ...second.value, args: [{ type: 'Number', value: 2 }, second.value.args[1]] }
        assert.match(unparse(detached), /return v\b/)
    })
})

describe('detached numeric components in direct vector returns', () => {
    for (const [scope, wrap] of [
        ['top-level', statement => statement],
        ['maybe', statement => `maybe(1) { ${statement} }`],
        ['part', statement => `part p { if (true) { ${statement} } }\nuse(p)`]
    ]) {
        it(`restores only the detached components of a ${scope} return`, () => {
            for (const [expression, expected] of [
                ['vec2(v, 0.25)', [0.1, 0.25]],
                ['vec3(u, v, v)', [0.6, 0.1, 0.1]],
                ['vec4(/* first */ v, 0, u, v /* end */)', [0.1, 0, 0.6, 0.1]]
            ]) {
                const body = wrap(`return /* result */ ${expression}`)
                const compiled = compile(`search synth\nlet v = 0.1\nlet u = 0.6\n${body}\nrender(o0)`)
                assert.deepEqual(compiled.diagnostics, [])
                const live = unparse(compiled)
                const detached = { ...compiled, vars: compiled.vars.filter(variable => variable.name !== 'v') }
                const saved = unparse(detached)
                const reopened = compile(saved)
                assert.deepEqual(reopened.diagnostics, [])
                assert.deepEqual(findReturnPlan(reopened).value.args.map(arg => arg.value), expected)
                const edited = compile(saved.replace('u = 0.6', 'u = 0.8'))
                assert.deepEqual(edited.diagnostics, [])
                assert.deepEqual(findReturnPlan(edited).value.args.map(arg => arg.value), expected.map(n => n === 0.6 ? 0.8 : n))
                for (const comment of body.match(/\/\*.*?\*\//g)) assert.equal(saved.split(comment).length, 2)
                assert.equal(unparse(reopened), saved)
                assert.match(unparse(detached, {}, { visibleLets: ['v'] }), /\bv\b/)
                assert.equal(unparse(compiled), live)
            }
        })
    }

    it('keeps local bindings and leaves an unresolved sibling untouched', () => {
        const compiled = compile('search synth\nlet v = 0.1\nmaybe(1) { let u = 0.4\nreturn vec3(u, v, missing) }\nrender(o0)')
        assert.deepEqual(compiled.diagnostics, [])
        const saved = unparse({ ...compiled, vars: [] })
        assert.match(saved, /return vec3\(u, 0\.1, missing\)/)
        const edited = compile(saved.replace('u = 0.4', 'u = 0.9'))
        assert.deepEqual(edited.diagnostics, [])
        const { args } = findReturnPlan(edited).value
        assert.equal(args[0].value, 0.9)
        assert.equal(args[2].type, 'Ident')
        assert.equal(args[2].name, 'missing')
    })

    it('only restores components on which every use of the part agrees', () => {
        const compiled = compile(`search synth
let v = 0.1
let u = 0.2
part p { if (true) { return vec2(v, u) } }
use(p, _id: "one")
use(p, _id: "two")
render(o0)`)
        assert.deepEqual(compiled.diagnostics, [])
        const second = findReturnPlan({ plans: [compiled.plans[1]] })
        const [v, u] = second.value.args
        second.value = { ...second.value, args: [{ ...v, value: 0.9 }, u] }
        assert.match(unparse({ ...compiled, vars: [] }), /return vec2\(v, 0\.2\)/)
    })
})

describe('compiled vector return aliases', () => {
    for (const [scope, body] of [
        ['top-level', 'return /* result */ v'],
        ['branch', 'if (true) { return /* result */ v }']
    ]) {
        for (const source of [true, false]) {
            it(`restores a detached ${scope} vector ${source ? 'with' : 'without'} parser metadata`, () => {
                for (const numbers of [[0.2, 0.3], [0, -2, 3], [0.125, 0.25, 0.5, 1]]) {
                    const name = `vec${numbers.length}`
                    const literal = `${name}(${numbers.join(', ')})`
                    const compiled = compile(`search synth\nlet v = ${literal}\n${body}\nrender(o0)`)
                    assert.deepEqual(compiled.diagnostics, [])
                    const program = source ? compiled : JSON.parse(JSON.stringify(compiled))
                    if (!source) assert.equal(findReturnPlan(program).source, undefined)
                    const live = unparse(program)
                    assert.match(live, /return v\b/)
                    const edited = compile(live.replace(literal, 'vec2(0.75, 0)'))
                    assert.deepEqual(edited.diagnostics, [])
                    assert.deepEqual(findReturnPlan(edited).value.args.map(arg => arg.value), [0.75, 0])
                    const detached = { ...program, vars: [] }
                    const saved = unparse(detached)
                    const reopened = compile(saved)
                    assert.deepEqual(reopened.diagnostics, [])
                    const { value } = findReturnPlan(reopened)
                    assert.equal(value.type, 'Call')
                    assert.equal(value.name, name)
                    assert.deepEqual(value.args.map(arg => arg.value), numbers)
                    if (source) assert.equal(saved.split('/* result */').length, 2)
                    assert.equal(unparse(reopened), saved)
                    assert.match(unparse(detached, {}, { visibleLets: ['v'] }), /return v\b/)
                    assert.equal(unparse(program), live)
                }
            })
        }
    }

    it('keeps surviving components and block-local vector declarations editable', () => {
        const compiled = compile(`search synth
let x = 0.2
let v = vec2(x, 0.3)
if (true) { return v } else { let v = vec2(1, 2)
return v }
render(o0)`)
        assert.deepEqual(compiled.diagnostics, [])
        const saved = unparse({ ...compiled, vars: compiled.vars.filter(variable => variable.name !== 'v') })
        assert.match(saved, /return vec2\(x, 0\.3\)/)
        assert.match(saved, /let v = vec2\(1, 2\)\s+return v\b/)
        const edited = compile(saved.replace('x = 0.2', 'x = 0.8'))
        assert.deepEqual(edited.diagnostics, [])
        assert.equal(findReturnPlan(edited).value.args[0].value, 0.8)
        const detached = compile(unparse({ ...compiled, vars: [] }))
        assert.deepEqual(detached.diagnostics, [])
        assert.equal(findReturnPlan(detached).value.args[0].value, 0.2)
    })
})

describe('flat object returns in structured scenes', () => {
    for (const [scope, body] of [
        ['statement', 'maybe(1) { return /* result */ v }'],
        ['part', 'part p { if (true) { return /* result */ v } }\nuse(p)'],
        ['skipped statement', 'maybe(0) { return /* result */ v }'],
        ['skipped part', 'part p { if (true) { return /* result */ v } }\nmaybe(0) { use(p) }']
    ]) {
        it(`preserves a detached ${scope} object and keeps visible fields editable`, () => {
            const compiled = compile(`search synth
let x = 0.125
let v = {a: 1, b: true, label: "sky", value: x}
${body}
render(o0)`)
            assert.deepEqual(compiled.diagnostics, [])
            const read = source => {
                const active = compile(source.replace('maybe(0)', 'maybe(1)'))
                assert.deepEqual(active.diagnostics, [])
                const { value } = findReturnPlan(active)
                assert.equal(value.type, 'Object')
                const { a, b, label, value: field } = value.properties
                return [a.value, b.value, label.value, field.value]
            }
            const live = unparse(compiled)
            assert.match(live, /return v\b/)
            assert.deepEqual(read(live.replace('b: true', 'b: false')), [1, false, 'sky', 0.125])
            const detached = { ...compiled, vars: [] }
            const saved = unparse(detached)
            assert.deepEqual(read(saved), [1, true, 'sky', 0.125])
            assert.equal(saved.split('/* result */').length, 2)
            const reopened = compile(saved)
            assert.deepEqual(reopened.diagnostics, [])
            if (body.includes('maybe(0)')) assert.equal(findReturnPlan(reopened), null)
            assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
            assert.equal(unparse(reopened), saved)
            const partial = unparse({ ...compiled, vars: compiled.vars.filter(variable => variable.name === 'x') })
            assert.deepEqual(read(partial.replace('x = 0.125', 'x = 0.875')), [1, true, 'sky', 0.875])
            assert.match(unparse(detached, {}, { visibleLets: ['v'] }), /return v\b/)
            assert.equal(unparse(compiled), live)
        })
    }

    it('respects a local object and leaves nested values alone', () => {
        const compiled = compile(`search synth
let v = {a: 0}
let nested = {inner: {a: 1}}
maybe(0) { let v = {a: 2}
return v }
maybe(1) { return nested }
render(o0)`)
        assert.deepEqual(compiled.diagnostics, [])
        const saved = unparse({ ...compiled, vars: [] })
        assert.match(saved, /return v\b/)
        assert.match(saved, /return nested\b/)
        const edited = compile(saved.replace('maybe(0)', 'maybe(1)').replace('a: 2', 'a: 3'))
        assert.deepEqual(edited.diagnostics, [])
        assert.equal(findReturnPlan(edited).value.properties.a.value, 3)
    })

    it('requires agreement across skipped and active uses of a part', () => {
        const save = extra => {
            const compiled = compile(`search synth
let v = {a: 0, b: false}
part p { if (true) { return v } }
maybe(0) { use(p, _id: "skipped") }
${extra}
use(p, _id: "active")
render(o0)`)
            assert.deepEqual(compiled.diagnostics, [])
            return unparse({ ...compiled, vars: [] })
        }
        assert.match(save(''), /return \{a: 0, b: false\}/)
        assert.match(save('let v = {a: 1, b: false}'), /return v\b/)
    })
})

describe('direct scalar properties in structured returns', () => {
    for (const [scope, body] of [
        ['statement', 'maybe(1) { RETURN }'],
        ['skipped statement', 'maybe(0) { RETURN }'],
        ['part', 'part p { if (true) { RETURN } }\nuse(p)'],
        ['skipped part', 'part p { if (true) { RETURN } }\nmaybe(0) { use(p) }']
    ]) {
        it(`retains detached ${scope} properties and keeps visible names editable`, () => {
            const statement = 'return /* result */ {/* number */ a: v, b: n, enabled: flag, z: 0 /* end */}'
            const compiled = compile(`search synth
let v = 2
let n = "abc"
let flag = false
${body.replace('RETURN', statement)}
render(o0)`)
            const read = source => {
                const active = compile(source.replace('maybe(0)', 'maybe(1)'))
                assert.deepEqual(active.diagnostics, [])
                const { a, b, enabled, z } = findReturnPlan(active).value.properties
                return [a.value, b.value, enabled.value, z.value]
            }
            assert.deepEqual(compiled.diagnostics, [])
            const live = unparse(compiled)
            assert.deepEqual(read(live.replace('v = 2', 'v = 3')), [3, 'abc', false, 0])
            const detached = { ...compiled, vars: [] }
            const saved = unparse(detached)
            assert.deepEqual(read(saved), [2, 'abc', false, 0])
            const reopened = compile(saved)
            assert.deepEqual(reopened.diagnostics, [])
            assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
            if (body.includes('maybe(0)')) assert.equal(findReturnPlan(reopened), null)
            assert.equal(unparse(reopened), saved)
            for (const comment of ['/* result */', '/* number */', '/* end */']) assert.equal(saved.split(comment).length, 2)
            const partial = unparse({ ...compiled, vars: compiled.vars.filter(variable => variable.name === 'n') })
            assert.deepEqual(read(partial.replace('"abc"', '"new"')), [2, 'new', false, 0])
            assert.match(unparse(detached, {}, { visibleLets: ['v'] }), /a: v\b/)
            assert.equal(unparse(compiled), live)
        })
    }

    it('keeps local properties editable after re-enabling a block', () => {
        const compiled = compile('search synth\nlet v = 2\nmaybe(0) { let n = true\nreturn {a: v, b: n} }\nrender(o0)')
        assert.deepEqual(compiled.diagnostics, [])
        const saved = unparse({ ...compiled, vars: [] })
        assert.match(saved, /return \{a: 2, b: n\}/)
        const edited = compile(saved.replace('maybe(0)', 'maybe(1)').replace('n = true', 'n = false'))
        assert.deepEqual(edited.diagnostics, [])
        assert.equal(findReturnPlan(edited).value.properties.b.value, false)
    })

    it('preserves only common properties across active and skipped uses', () => {
        const compiled = compile(`search synth
let v = 1
let n = "sky"
part p { if (true) { return {a: v, b: n} } }
maybe(0) { use(p, _id: "one") }
let v = 2
use(p, _id: "two")
render(o0)`)
        assert.deepEqual(compiled.diagnostics, [])
        const saved = unparse({ ...compiled, vars: [] })
        assert.match(saved, /return \{a: v, b: "sky"\}/)
    })
})

describe('direct color constructor components in compiled returns', () => {
    for (const [name, expression, expected] of [
        ['rgb', 'rgb(/* red */ r, g, 0.8 /* end */)', [0.5, 0.2, 0.8]],
        ['rgba', 'rgba(r, g, 0.8, r)', [0.5, 0.2, 0.8, 0.5]],
        ['hsl', 'hsl(r, g, 0.8)', [0.5, 0.2, 0.8]]
    ]) {
        for (const branch of [false, true]) {
            it(`restores ${name} arguments in a ${branch ? 'branch' : 'top-level'} return`, () => {
                const statement = `return /* color */ ${expression}`
                const body = branch ? `if (true) { ${statement} }` : statement
                const original = compile(`search synth\nlet r = 0.5\nlet g = 0.2\n${body}\nrender(o0)`)
                assert.deepEqual(original.diagnostics, [])
                const read = source => {
                    const reopened = compile(source)
                    assert.deepEqual(reopened.diagnostics, [])
                    const { value } = findReturnPlan(reopened)
                    assert.equal(value.name, name)
                    return value.args.map(arg => arg.value)
                }
                for (const compiled of [original, structuredClone(original)]) {
                    const live = unparse(compiled)
                    assert.deepEqual(read(live.replace('r = 0.5', 'r = 0')), expected.map(n => n === 0.5 ? 0 : n))
                    const saved = unparse({ ...compiled, vars: [] })
                    assert.deepEqual(read(saved), expected)
                    const partial = unparse({ ...compiled, vars: compiled.vars.filter(variable => variable.name === 'g') })
                    assert.deepEqual(read(partial.replace('g = 0.2', 'g = 0.7')), expected.map(n => n === 0.2 ? 0.7 : n))
                    if (compiled === original) {
                        for (const comment of statement.match(/\/\*.*?\*\//g)) assert.equal(saved.split(comment).length, 2)
                    }
                    assert.equal(unparse(compile(saved)), saved)
                    assert.equal(unparse(compiled), live)
                }
            })
        }
    }

    it('retains the numeric hue in a structured positional return', () => {
        const compiled = compile('search synth\nlet r = 0.5\nmaybe(1) { return hsl(r, 0.2, 0.8) }\nrender(o0)')
        assert.deepEqual(compiled.diagnostics, [])
        assert.match(unparse({ ...compiled, vars: [] }), /return hsl\(0\.5, 0\.2, 0\.8\)/)
    })

    it('leaves local names, unrelated calls and wrong arity alone', () => {
        for (const body of [
            'if (true) { let r = 1\nreturn rgb(r, 0.2, 0.8) }',
            'return other(r, 0.2, 0.8)',
            'return rgb(r, 0.2)',
            'maybe(1) { return rgb(r, 0.2) }'
        ]) {
            const compiled = compile(`search synth\nlet r = 0.5\n${body}\nrender(o0)`)
            assert.deepEqual(compiled.diagnostics, [])
            assert.match(unparse({ ...compiled, vars: [] }), /return \w+\(r,/)
        }
    })
})

describe('direct vector properties in structured returns', () => {
    for (const [scope, body] of [
        ['active', 'maybe(1) { RETURN }'],
        ['skipped', 'maybe(0) { RETURN }'],
        ['part', 'part p { if (true) { RETURN } }\nuse(p)'],
        ['skipped part', 'part p { if (true) { RETURN } }\nmaybe(0) { use(p) }']
    ]) {
        it(`retains a detached ${scope} vector property without losing edits`, () => {
            const statement = 'return /* result */ {/* position */ pos: v, enabled: true /* end */}'
            const read = source => {
                const active = compile(source.replace('maybe(0)', 'maybe(1)'))
                assert.deepEqual(active.diagnostics, [])
                const fields = findReturnPlan(active).value.properties
                assert.equal(fields.pos.type, 'Call')
                assert.equal(fields.enabled.value, true)
                return fields.pos.args.map(arg => arg.value)
            }
            for (const tail of [[2], [0, -1], [0.5, 0.25, 1]]) {
                const name = `vec${tail.length + 1}`
                const literal = `${name}(x, ${tail.join(', ')})`
                const compiled = compile(`search synth\nlet x = 1\nlet v = ${literal}\n${body.replace('RETURN', statement)}\nrender(o0)`)
                assert.deepEqual(compiled.diagnostics, [])
                const live = unparse(compiled)
                assert.deepEqual(read(live.replace(literal, 'vec2(8, 9)')), [8, 9])
                const partial = unparse({ ...compiled, vars: compiled.vars.filter(variable => variable.name === 'x') })
                assert.deepEqual(read(partial.replace('x = 1', 'x = 3')), [3, ...tail])
                const saved = unparse({ ...compiled, vars: [] })
                assert.deepEqual(read(saved), [1, ...tail])
                for (const comment of ['/* result */', '/* position */', '/* end */']) assert.equal(saved.split(comment).length, 2)
                const reopened = compile(saved)
                assert.deepEqual(reopened.diagnostics, [])
                if (body.includes('maybe(0)')) assert.equal(findReturnPlan(reopened), null)
                assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                assert.equal(unparse(reopened), saved)
                assert.equal(unparse(compiled), live)
            }
        })
    }

    it('preserves local vectors and only restores fields shared across all part uses', () => {
        const local = compile('search synth\nlet v = vec2(0, 0)\nmaybe(1) { let v = vec2(1, 2)\nreturn {pos: v} }\nrender(o0)')
        assert.deepEqual(local.diagnostics, [])
        const saved = unparse({ ...local, vars: [] })
        assert.match(saved, /pos: v\b/)
        const edited = compile(saved.replace('vec2(1, 2)', 'vec2(4, 5)'))
        assert.deepEqual(edited.diagnostics, [])
        assert.equal(findReturnPlan(edited).value.properties.pos.args[0].value, 4)
        const save = value => {
            const compiled = compile(`search synth
let v = vec2(1, 2)
let n = 3
part p { if (true) { return {pos: v, count: n} } }
maybe(0) { use(p, _id: "skipped") }
let v = ${value}
use(p, _id: "active")
render(o0)`)
            assert.deepEqual(compiled.diagnostics, [])
            return unparse({ ...compiled, vars: [] })
        }
        assert.match(save('vec2(1, 2)'), /pos: vec2\(1, 2\), count: 3/)
        assert.match(save('vec2(1, 4)'), /pos: v, count: 3/)
    })
})

describe('named HSL components in compiled scene returns', () => {
    for (const [body, values] of [
        ['return hsl(h: v, s: 0.2, l: 0.8)', { h: 0.5, s: 0.2, l: 0.8 }],
        ['if (true) { return /* color */ hsl(l: v, /* hue */ h: v, s: w /* end */) }', { l: 0.5, h: 0.5, s: 0.2 }],
        ['return hsl(s: v)', { s: 0.5 }]
    ]) {
        it('retains detached controls in ' + body, () => {
            const result = compile('search synth\nlet v = 0.5\nlet w = 0.2\n' + body + '\nrender(o0)')
            assert.deepEqual(result.diagnostics, [])
            const read = source => {
                const reopened = compile(source)
                assert.deepEqual(reopened.diagnostics, [])
                const { name, kwargs } = findReturnPlan(reopened).value
                assert.equal(name, 'hsl')
                return Object.entries(kwargs).map(([key, node]) => {
                    assert.equal(node.type, 'Number')
                    return [key, node.value]
                })
            }
            for (const compiled of [result, structuredClone(result)]) {
                const live = unparse(compiled)
                const expected = read(live)
                assert.deepEqual(Object.fromEntries(expected), values)
                assert.deepEqual(read(live.replace('v = 0.5', 'v = 0')), expected.map(([k, n]) => [k, n === 0.5 ? 0 : n]))
                const saved = unparse({ ...compiled, vars: [] })
                assert.deepEqual(read(saved), expected)
                if (body.includes('s: w')) {
                    const partial = unparse({ ...compiled, vars: compiled.vars.filter(variable => variable.name === 'w') })
                    assert.deepEqual(read(partial.replace('w = 0.2', 'w = 0.7')), expected.map(([k, n]) => [k, k === 's' ? 0.7 : n]))
                    if (compiled === result) {
                        for (const comment of ['/* color */', '/* hue */', '/* end */']) assert.equal(saved.split(comment).length, 2)
                    }
                }
                assert.equal(unparse(compile(saved)), saved)
                assert.equal(unparse(compiled), live)
            }
        })
    }

    it('leaves local bindings, unknown controls and unrelated keyword calls alone', () => {
        for (const body of [
            'if (true) { let v = 1\nreturn hsl(h: v) }',
            'return hsl(other: v)',
            'return other(h: v)'
        ]) {
            const compiled = compile('search synth\nlet v = 0.5\n' + body + '\nrender(o0)')
            assert.deepEqual(compiled.diagnostics, [])
            assert.match(unparse({ ...compiled, vars: [] }), /(?:h|other): v\b/)
        }
    })
})

describe('named colorMix amount in compiled scene returns', () => {
    for (const body of [
        'return colorMix(#112233, #778899, amount: v)',
        'if (true) { return /* color */ colorMix(#112233, #778899, /* ratio */ amount: v /* end */) }',
        'return colorMix(a: #112233, b: #778899, amount: v, space: "hsl")',
        'return colorMix(#112233, b: #778899, amount: v)'
    ]) {
        it('keeps the blend and both colors in ' + body, () => {
            const original = compile('search synth\nlet v = 0.5\n' + body + '\nrender(o0)')
            assert.deepEqual(original.diagnostics, [])
            const color = findReturnPlan(original).value
            const read = source => {
                const program = compile(source)
                assert.deepEqual(program.diagnostics, [])
                const { name, args, kwargs } = findReturnPlan(program).value
                assert.equal(name, 'colorMix')
                assert.deepEqual(args.map(arg => arg.value), color.args.map(arg => arg.value))
                for (const key of ['a', 'b', 'space']) assert.deepEqual(kwargs[key]?.value, color.kwargs[key]?.value)
                assert.equal(kwargs.amount.type, 'Number')
                return kwargs.amount.value
            }
            for (const compiled of [original, structuredClone(original)]) {
                const live = unparse(compiled)
                assert.equal(read(live.replace('v = 0.5', 'v = 0')), 0)
                const saved = unparse({ ...compiled, vars: [] })
                assert.equal(read(saved), 0.5)
                if (compiled === original && body.includes('/* ratio */')) {
                    for (const comment of ['/* color */', '/* ratio */', '/* end */']) assert.equal(saved.split(comment).length, 2)
                }
                assert.equal(unparse(compile(saved)), saved)
                assert.equal(unparse(compiled), live)
            }
        })
    }

    it('preserves local references and leaves other keywords alone', () => {
        for (const body of [
            'if (true) { let v = 1\nreturn colorMix(#112233, #778899, amount: v) }',
            'return colorMix(#112233, #778899, other: v)',
            'return other(amount: v)'
        ]) {
            const compiled = compile('search synth\nlet v = 0.5\n' + body + '\nrender(o0)')
            assert.deepEqual(compiled.diagnostics, [])
            assert.match(unparse({ ...compiled, vars: [] }), /(?:amount|other): v\b/)
        }
    })
})

describe('numeric array properties in direct object returns', () => {
    for (const [scope, body] of [
        ['top-level', 'RETURN'],
        ['branch', 'if (true) { RETURN }'],
        ['active', 'maybe(1) { RETURN }'],
        ['skipped', 'maybe(0) { RETURN }'],
        ['part', 'part p { if (true) { RETURN } }\nuse(p)'],
        ['skipped part', 'part p { if (true) { RETURN } }\nmaybe(0) { use(p) }']
    ]) {
        it('retains detached numeric arrays in ' + scope + ' returns', () => {
            const statement = 'return /* result */ {/* list */ items: v, weight: w /* end */}'
            const read = source => {
                const reopened = compile(source.replace('maybe(0)', 'maybe(1)'))
                assert.deepEqual(reopened.diagnostics, [])
                const { items, weight } = findReturnPlan(reopened).value.properties
                assert.equal(items.type, 'ArrayLiteral')
                assert.equal(weight.type, 'Number')
                return [items.elements.map(entry => entry.value), weight.value]
            }
            for (const values of [[1, 2, 3], [0, 0.5]]) {
                const literal = '[' + values.join(', ') + ']'
                const result = compile('search synth\nlet v = ' + literal + '\nlet w = 1\n' + body.replace('RETURN', statement) + '\nrender(o0)')
                assert.deepEqual(result.diagnostics, [])
                const copies = body.includes('maybe') || body.includes('part') ? [result] : [result, structuredClone(result)]
                for (const compiled of copies) {
                    const live = unparse(compiled)
                    assert.deepEqual(read(live.replace(literal, '[4, 5]')), [[4, 5], 1])
                    const keep = name => unparse({ ...compiled, vars: compiled.vars.filter(variable => variable.name === name) })
                    assert.deepEqual(read(keep('w').replace('w = 1', 'w = 3')), [values, 3])
                    assert.deepEqual(read(keep('v').replace(literal, '[6, 7]')), [[6, 7], 1])
                    const saved = unparse({ ...compiled, vars: [] })
                    assert.deepEqual(read(saved), [values, 1])
                    if (compiled === result) {
                        for (const comment of ['/* result */', '/* list */', '/* end */']) assert.equal(saved.split(comment).length, 2)
                    }
                    const reopened = compile(saved)
                    assert.deepEqual(reopened.diagnostics, [])
                    if (body.includes('maybe(0)')) assert.equal(findReturnPlan(reopened), null)
                    assert.deepEqual(reopened.compileDecisions, result.compileDecisions)
                    assert.equal(unparse(reopened), saved)
                    assert.equal(unparse(compiled), live)
                }
            }
        })
    }

    it('respects local names, nonnumeric arrays and shared property agreement', () => {
        for (const body of [
            'let v = [1, true]\nreturn {items: v}',
            'let v = [[1, 2]]\nreturn {items: v}',
            'let v = [1, 2]\nmaybe(1) { let v = [3, 4]\nreturn {items: v} }'
        ]) {
            const result = compile('search synth\n' + body + '\nrender(o0)')
            assert.deepEqual(result.diagnostics, [])
            assert.match(unparse({ ...result, vars: [] }), /items: v\b/)
        }
        const save = literal => {
            const result = compile('search synth\nlet v = [1, 2]\nlet w = 3\n' +
                'part p { if (true) { return {items: v, weight: w} } }\nmaybe(0) { use(p, _id: "first") }\n' +
                'let v = ' + literal + '\nuse(p, _id: "last")\nrender(o0)')
            assert.deepEqual(result.diagnostics, [])
            return unparse({ ...result, vars: [] })
        }
        assert.match(save('[1, 2]'), /items: \[1, 2\], weight: 3/)
        assert.match(save('[3, 4]'), /items: v, weight: 3/)
    })
})

describe('detached scalar leaves in nested return literals', () => {
    for (const [scope, body] of [
        ['top-level', 'RETURN'],
        ['branch', 'if (true) { RETURN }'],
        ['active', 'maybe(1) { RETURN }'],
        ['skipped', 'maybe(0) { RETURN }'],
        ['part', 'part p { if (true) { RETURN } }\nuse(p)'],
        ['skipped part', 'part p { if (true) { RETURN } }\nmaybe(0) { use(p) }']
    ]) {
        it('retains scalar leaves in ' + scope + ' returns', () => {
            const statement = 'return /* root */ {/* object */ outer: {/* leaf */ x: v, ok: b, label: t /* inner */} /* end */}'
            const read = source => {
                const active = compile(source.replace('maybe(0)', 'maybe(1)'))
                assert.deepEqual(active.diagnostics, [])
                const { x, ok, label } = findReturnPlan(active).value.properties.outer.properties
                assert.deepEqual([x.type, ok.type, label.type], ['Number', 'Boolean', 'String'])
                return [x.value, ok.value, label.value]
            }
            const result = compile('search synth\nlet v = 2\nlet b = true\nlet t = "one"\n' + body.replace('RETURN', statement) + '\nrender(o0)')
            assert.deepEqual(result.diagnostics, [])
            const copies = body.includes('maybe') || body.includes('part') ? [result] : [result, structuredClone(result)]
            for (const compiled of copies) {
                const live = unparse(compiled)
                assert.deepEqual(read(live.replace('v = 2', 'v = 4')), [4, true, 'one'])
                const partial = unparse({ ...compiled, vars: compiled.vars.filter(variable => variable.name !== 'v') })
                assert.deepEqual(read(partial.replace('b = true', 'b = false').replace('one', 'two')), [2, false, 'two'])
                const saved = unparse({ ...compiled, vars: [] })
                assert.deepEqual(read(saved), [2, true, 'one'])
                if (compiled === result) {
                    for (const comment of ['/* root */', '/* object */', '/* leaf */', '/* inner */', '/* end */']) {
                        assert.equal(saved.split(comment).length, 2)
                    }
                }
                const reopened = compile(saved)
                assert.deepEqual(reopened.diagnostics, [])
                if (body.includes('maybe(0)')) assert.equal(findReturnPlan(reopened), null)
                assert.deepEqual(reopened.compileDecisions, result.compileDecisions)
                assert.equal(unparse(reopened), saved)
                assert.equal(unparse(compiled), live)
            }
        })
    }

    it('preserves local edits and resolves shared fields independently', () => {
        const local = compile('search synth\nlet v = 2\nmaybe(1) { let v = 7\nreturn {outer: {x: v}} }\nrender(o0)')
        assert.deepEqual(local.diagnostics, [])
        const saved = unparse({ ...local, vars: [] })
        assert.match(saved, /x: v\b/)
        const edit = compile(saved.replace('v = 7', 'v = 5'))
        assert.deepEqual(edit.diagnostics, [])
        assert.equal(findReturnPlan(edit).value.properties.outer.properties.x.value, 5)
        const save = n => {
            const result = compile('search synth\nlet v = 2\nlet w = 3\n' +
                'part p { if (true) { return {outer: {x: v, y: w}} } }\nmaybe(0) { use(p, _id: "first") }\n' +
                'let v = ' + n + '\nuse(p, _id: "last")\nrender(o0)')
            assert.deepEqual(result.diagnostics, [])
            return unparse({ ...result, vars: [] })
        }
        assert.match(save(2), /x: 2, y: 3/)
        assert.match(save(1), /x: v, y: 3/)
    })
})

describe('numeric arguments in positional snoise returns', () => {
    for (const body of ['RETURN', 'if (true) { RETURN }', 'maybe(1) { RETURN }', 'maybe(0) { RETURN }']) {
        it('restores numeric arguments in ' + body, () => {
            const read = source => {
                const reopened = compile(source.replace('maybe(0)', 'maybe(1)'))
                assert.deepEqual(reopened.diagnostics, [])
                const call = findReturnPlan(reopened).value
                assert.equal(call.name, 'snoise')
                return call.args.map(arg => {
                    assert.equal(arg.type, 'Number')
                    return arg.value
                })
            }
            for (const [expr, expected] of [
                ['snoise(v)', [0.4]],
                ['snoise(1, v)', [1, 0.4]],
                ['snoise(v, 0.2, 0.3)', [0.4, 0.2, 0.3]],
                ['snoise(1, /* y */ v, -2, n /* seed */)', [1, 0.4, -2, 7]]
            ]) {
                const original = compile('search synth\nlet v = 0.4\nlet n = 7\n' + body.replace('RETURN', 'return ' + expr) + '\nrender(o0)')
                assert.deepEqual(original.diagnostics, [])
                const copies = body.includes('maybe') ? [original] : [original, structuredClone(original)]
                for (const compiled of copies) {
                    const live = unparse(compiled)
                    assert.deepEqual(read(live.replace('v = 0.4', 'v = 0')), expected.map(n => n === 0.4 ? 0 : n))
                    const saved = unparse({ ...compiled, vars: [] })
                    assert.deepEqual(read(saved), expected)
                    if (expected.length === 4) {
                        const partial = unparse({ ...compiled, vars: compiled.vars.filter(variable => variable.name === 'n') })
                        assert.deepEqual(read(partial.replace('n = 7', 'n = 9')), [1, 0.4, -2, 9])
                        if (compiled === original) {
                            for (const note of ['/* y */', '/* seed */']) assert.equal(saved.split(note).length, 2)
                        }
                    }
                    const reopened = compile(saved)
                    assert.deepEqual(reopened.diagnostics, [])
                    assert.deepEqual(reopened.compileDecisions, original.compileDecisions)
                    if (body.includes('maybe(0)')) assert.equal(findReturnPlan(reopened), null)
                    assert.equal(unparse(reopened), saved)
                    assert.equal(unparse(compiled), live)
                }
            }
        })
    }

    it('keeps local references and requires agreement for each argument of a shared part', () => {
        const local = compile('search synth\nlet v = 1\nif (true) { let v = 2\nreturn snoise(v) }\nrender(o0)')
        assert.deepEqual(local.diagnostics, [])
        const saved = unparse({ ...local, vars: [] })
        assert.match(saved, /snoise\(v\)/)
        const edited = compile(saved.replace('v = 2', 'v = 3'))
        assert.deepEqual(edited.diagnostics, [])
        assert.equal(findReturnPlan(edited).value.args[0].value, 3)
        const save = n => {
            const compiled = compile('search synth\nlet v = 1\nlet w = 2\n' +
                'part p { if (true) { return snoise(v, w) } }\nmaybe(0) { use(p, _id: "first") }\n' +
                'let v = ' + n + '\nuse(p, _id: "last")\nrender(o0)')
            assert.deepEqual(compiled.diagnostics, [])
            return unparse({ ...compiled, vars: [] })
        }
        assert.match(save(1), /snoise\(1, 2\)/)
        assert.match(save(4), /snoise\(v, 2\)/)
    })

    it('ignores automation, keyword arguments, unsupported arity and arbitrary calls', () => {
        for (const [value, call] of [
            ['midi(channel: 3)', 'snoise(v)'],
            ['1', 'snoise(x: v)'],
            ['1', 'snoise(v, 0, 0, 2, 3)'],
            ['1', 'other(v)']
        ]) {
            const compiled = compile('search synth\nlet v = ' + value + '\nreturn ' + call + '\nrender(o0)')
            assert.deepEqual(compiled.diagnostics, [])
            assert.ok(unparse({ ...compiled, vars: [] }).includes('return ' + call))
        }
    })
})

describe('numeric map inputs in direct returns', () => {
    for (const body of ['RETURN', 'if (true) { RETURN }', 'maybe(1) { RETURN }', 'maybe(0) { RETURN }']) {
        it('keeps the positional input and leaves ranges and clamp intact in ' + body, () => {
            const read = source => {
                const reopened = compile(source.replace('maybe(0)', 'maybe(1)'))
                assert.deepEqual(reopened.diagnostics, [])
                const call = findReturnPlan(reopened).value
                assert.equal(call.name, 'map')
                const [input, ...controls] = call.args
                assert.equal(input.type, 'Number')
                const range = vector => vector?.args.map(n => n.value)
                return [input.value, [
                    range(controls[0] ?? call.kwargs?.from),
                    range(controls[1] ?? call.kwargs?.to),
                    (controls[2] ?? call.kwargs?.clamp)?.value
                ]]
            }
            for (const expr of [
                'map(v, vec2(0, 1), vec2(0, 10))',
                'map(v)',
                'map(v, vec2(2, 4), to: vec2(0, 1), clamp: false)',
                'map(/* input */ v, vec2(-1, 1), vec2(10, 0), false)',
                'map(v, from: vec2(0, 1), to: vec2(0, 10), clamp: true)'
            ]) {
                const source = 'search synth\nlet v = 0.4\n' + body.replace('RETURN', 'return ' + expr) + '\nrender(o0)'
                const original = compile(source)
                assert.deepEqual(original.diagnostics, [])
                const [, controls] = read(source)
                for (const compiled of body.includes('maybe') ? [original] : [original, structuredClone(original)]) {
                    const saved = unparse({ ...compiled, vars: [] })
                    assert.deepEqual(read(saved), [0.4, controls])
                    if (compiled === original && expr.includes('/* input */')) assert.equal(saved.split('/* input */').length, 2)
                    const edited = unparse(compiled).replace('v = 0.4', 'v = 0')
                    assert.deepEqual(read(edited), [0, controls])
                    const reopened = compile(saved)
                    assert.deepEqual(reopened.diagnostics, [])
                    assert.deepEqual(reopened.compileDecisions, original.compileDecisions)
                    if (body.includes('maybe(0)')) assert.equal(findReturnPlan(reopened), null)
                    assert.equal(unparse(reopened), saved)
                }
            }
        })
    }

    it('leaves editable range and clamp references intact when only the input is detached', () => {
        const compiled = compile('search synth\nlet v = 0.4\nlet a = vec2(1, 2)\nlet b = vec2(3, 4)\n' +
            'let flag = false\nreturn map(v, a, b, flag)\nrender(o0)')
        assert.deepEqual(compiled.diagnostics, [])
        const saved = unparse({ ...compiled, vars: compiled.vars.filter(variable => variable.name !== 'v') })
        assert.match(saved, /map\(0\.4, a, b, flag\)/)
        const edited = compile(saved.replace('1, 2', '0, 5').replace('false', 'true'))
        assert.deepEqual(edited.diagnostics, [])
        const [x, from, to, clamp] = findReturnPlan(edited).value.args
        assert.equal(x.value, 0.4)
        assert.deepEqual(from.args.map(n => n.value), [0, 5])
        assert.deepEqual(to.args.map(n => n.value), [3, 4])
        assert.equal(clamp.value, true)
    })

    it('respects local edits and requires agreement across shared part uses', () => {
        const local = compile('search synth\nlet v = 1\nif (true) { let v = 2\nreturn map(v) }\nrender(o0)')
        assert.deepEqual(local.diagnostics, [])
        const saved = unparse({ ...local, vars: [] })
        assert.match(saved, /map\(v\)/)
        const edited = compile(saved.replace('v = 2', 'v = 3'))
        assert.deepEqual(edited.diagnostics, [])
        assert.equal(findReturnPlan(edited).value.args[0].value, 3)
        const save = n => {
            const compiled = compile('search synth\nlet v = 1\npart p { if (true) { return map(v) } }\n' +
                'maybe(0) { use(p, _id: "first") }\nlet v = ' + n + '\nuse(p, _id: "last")\nrender(o0)')
            assert.deepEqual(compiled.diagnostics, [])
            return unparse({ ...compiled, vars: [] })
        }
        assert.match(save(1), /map\(1\)/)
        assert.match(save(4), /map\(v\)/)
    })

    it('leaves non-input aliases, automation, ambiguous and unrelated calls alone', () => {
        for (const expr of ['map(x: v)', 'map(v, x: 1)', 'map(v, other: 2)', 'map(0, v, v, v)',
            'map(v, 0, 1, true, v)', 'map(m)', 'other(v)']) {
            const compiled = compile('search synth\nlet v = 1\nlet m = midi(channel: 3)\nreturn ' + expr + '\nrender(o0)')
            assert.deepEqual(compiled.diagnostics, [])
            const expected = unparse(compiled).split('return ')[1]
            assert.equal(unparse({ ...compiled, vars: [] }).split('return ')[1], expected)
        }
    })
})

describe('numeric array leaves in nested return literals', () => {
    for (const [scope, body] of [
        ['compiled', 'RETURN'],
        ['branch', 'if (true) { RETURN }'],
        ['active', 'maybe(1) { RETURN }'],
        ['skipped', 'maybe(0) { RETURN }'],
        ['part', 'part p { if (true) { RETURN } }\nuse(p)'],
        ['skipped part', 'part p { if (true) { RETURN } }\nmaybe(0) { use(p) }']
    ]) {
        it('retains the nested array in ' + scope + ' returns', () => {
            const statement = 'return /* root */ {outer: {/* list */ items: v, weight: w /* end */}}'
            const program = compile('search synth\nlet v = [0, 0.25]\nlet w = 2\n' + body.replace('RETURN', statement) + '\nrender(o0)')
            assert.deepEqual(program.diagnostics, [])
            const read = source => {
                const active = compile(source.replace('maybe(0)', 'maybe(1)'))
                assert.deepEqual(active.diagnostics, [])
                const { items, weight } = findReturnPlan(active).value.properties.outer.properties
                assert.equal(items.type, 'ArrayLiteral')
                assert.equal(weight.type, 'Number')
                return [items.elements.map(item => item.value), weight.value]
            }
            const live = unparse(program)
            assert.deepEqual(read(live.replace('[0, 0.25]', '[3, 4]')), [[3, 4], 2])
            const keep = name => unparse({ ...program, vars: program.vars.filter(variable => variable.name === name) })
            assert.deepEqual(read(keep('w').replace('w = 2', 'w = 4')), [[0, 0.25], 4])
            assert.deepEqual(read(keep('v').replace('[0, 0.25]', '[5, 6]')), [[5, 6], 2])
            const saved = unparse({ ...program, vars: [] })
            assert.deepEqual(read(saved), [[0, 0.25], 2])
            for (const marker of ['/* root */', '/* list */', '/* end */']) assert.equal(saved.split(marker).length, 2)
            const reopened = compile(saved)
            assert.deepEqual(reopened.diagnostics, [])
            assert.deepEqual(reopened.compileDecisions, program.compileDecisions)
            assert.equal(unparse(reopened), saved)
            assert.equal(unparse(program), live)
        })
    }

    it('requires agreement per leaf across shared uses', () => {
        const save = literal => {
            const program = compile('search synth\nlet v = [1, 2]\nlet w = 3\n' +
                'part p { if (true) { return {outer: {items: v, weight: w}} } }\nmaybe(0) { use(p, _id: "first") }\n' +
                'let v = ' + literal + '\nuse(p, _id: "last")\nrender(o0)')
            assert.deepEqual(program.diagnostics, [])
            return unparse({ ...program, vars: [] })
        }
        assert.match(save('[1, 2]'), /items: \[1, 2\], weight: 3/)
        assert.match(save('[3, 4]'), /items: v, weight: 3/)
    })

    it('keeps local references, unsupported arrays and deeper objects intact', () => {
        for (const body of [
            'let v = [1, true]\nreturn {outer: {items: v}}',
            'let v = [1, 2]\nlet obj = {items: v}\nreturn {outer: obj}',
            'let v = [[1, 2]]\nreturn {outer: {items: v}}',
            'let v = [1, 2]\nreturn {outer: {deeper: {items: v}}}',
            'let v = [1, 2]\nmaybe(1) { let v = [3, 4]\nreturn {outer: {items: v}} }'
        ]) {
            const program = compile('search synth\n' + body + '\nrender(o0)')
            assert.deepEqual(program.diagnostics, [])
            assert.match(unparse({ ...program, vars: [] }), body.includes('outer: obj') ? /outer: obj\b/ : /items: v\b/)
        }
    })
})

describe('positional colorMix aliases in direct object returns', () => {
    for (const [scope, body] of [
        ['compiled', 'RETURN'],
        ['branch', 'if (true) { RETURN }'],
        ['active', 'maybe(1) { RETURN }'],
        ['skipped', 'maybe(0) { RETURN }'],
        ['part', 'part p { if (true) { RETURN } }\nuse(p)'],
        ['skipped part', 'part p { if (true) { RETURN } }\nmaybe(0) { use(p) }']
    ]) {
        it('retains the colorMix call in ' + scope + ' returns', () => {
            const statement = 'return /* root */ {/* mix */ tint: v, weight: w /* end */}'
            const program = compile('search synth\nlet v = colorMix(#0080ff80, #112233, 0.25)\nlet w = 2\n' + body.replace('RETURN', statement) + '\nrender(o0)')
            assert.deepEqual(program.diagnostics, [])
            const read = source => {
                const active = compile(source.replace('maybe(0)', 'maybe(1)'))
                assert.deepEqual(active.diagnostics, [])
                const { tint, weight } = findReturnPlan(active).value.properties
                assert.equal(tint.type, 'Call')
                assert.equal(tint.name, 'colorMix')
                assert.deepEqual(tint.args.map(arg => arg.type), ['Color', 'Color', 'Number'])
                assert.equal(weight.type, 'Number')
                return [tint.args[0].value[3], tint.args[1].value[0], tint.args[2].value, weight.value]
            }
            const live = unparse(program)
            assert.deepEqual(read(live.replace('0.25', '0.5')), [128 / 255, 17 / 255, 0.5, 2])
            const keep = name => unparse({ ...program, vars: program.vars.filter(variable => variable.name === name) })
            assert.deepEqual(read(keep('w').replace('w = 2', 'w = 4')), [128 / 255, 17 / 255, 0.25, 4])
            assert.deepEqual(read(keep('v').replace('0.25', '0.75')), [128 / 255, 17 / 255, 0.75, 2])
            const saved = unparse({ ...program, vars: [] })
            assert.deepEqual(read(saved), [128 / 255, 17 / 255, 0.25, 2])
            for (const marker of ['/* root */', '/* mix */', '/* end */']) assert.equal(saved.split(marker).length, 2)
            if (scope === 'compiled') {
                const clone = structuredClone(program)
                const copy = unparse({ ...clone, vars: [], plans: clone.plans.map(plan => ({ ...plan, source: undefined })) })
                assert.deepEqual(read(copy), read(saved))
            }
            const reopened = compile(saved)
            assert.deepEqual(reopened.diagnostics, [])
            assert.deepEqual(reopened.compileDecisions, program.compileDecisions)
            assert.equal(unparse(reopened), saved)
            assert.equal(unparse(program), live)
        })
    }

    it('requires agreement per property across shared uses', () => {
        const save = literal => {
            const program = compile('search synth\nlet v = colorMix(#000, #fff, 0.25)\nlet w = 3\n' +
                'part p { if (true) { return {tint: v, weight: w} } }\nmaybe(0) { use(p, _id: "first") }\n' +
                'let v = colorMix(#000, #fff, ' + literal + ')\nuse(p, _id: "last")\nrender(o0)')
            assert.deepEqual(program.diagnostics, [])
            return unparse({ ...program, vars: [] })
        }
        assert.match(save('0.25'), /tint: colorMix\(#000000, #ffffff, 0\.25\), weight: 3/)
        assert.match(save('0.5'), /tint: v, weight: 3/)
    })

    it('leaves nonliteral, local and unsupported mixes alone', () => {
        for (const body of [
            'let v = colorMix(#000, #fff, amount: 0.5)\nreturn {tint: v}',
            'let v = colorMix(#000, #fff, 0.5, "hsl")\nreturn {tint: v}',
            'let t = 0.5\nlet v = colorMix(#000, #fff, t)\nreturn {tint: v}',
            'let a = #000\nlet v = colorMix(a, #fff, 0.5)\nreturn {tint: v}',
            'let v = colorMix(#000, #fff, 0.5)\nreturn {outer: {tint: v}}',
            'let v = 0\nmaybe(1) { let v = colorMix(#000, #fff, 0.5)\nreturn {tint: v} }'
        ]) {
            const program = compile('search synth\n' + body + '\nrender(o0)')
            assert.deepEqual(program.diagnostics, [])
            assert.match(unparse({ ...program, vars: [] }), /tint: v\b/)
        }
    })
})


describe('inline positional colorMix amounts in direct object returns', () => {
    for (const [scope, body] of [
        ['compiled', 'RETURN'],
        ['branch', 'if (true) { RETURN }'],
        ['active', 'maybe(1) { RETURN }'],
        ['skipped', 'maybe(0) { RETURN }'],
        ['part', 'part p { if (true) { RETURN } }\nuse(p)'],
        ['skipped part', 'part p { if (true) { RETURN } }\nmaybe(0) { use(p) }']
    ]) {
        it('retains the colorMix call in ' + scope + ' returns', () => {
            const statement = 'return /* root */ {/* mix */ tint: colorMix(#0080ff80, #112233, /* amount */ v), weight: w /* end */}'
            const program = compile('search synth\nlet v = 0.25\nlet w = 2\n' + body.replace('RETURN', statement) + '\nrender(o0)')
            assert.deepEqual(program.diagnostics, [])
            const read = source => {
                const active = compile(source.replace('maybe(0)', 'maybe(1)'))
                assert.deepEqual(active.diagnostics, [])
                const { tint, weight } = findReturnPlan(active).value.properties
                assert.equal(tint.type, 'Call')
                assert.equal(tint.name, 'colorMix')
                assert.deepEqual(tint.args.map(arg => arg.type), ['Color', 'Color', 'Number'])
                assert.equal(weight.type, 'Number')
                return [tint.args[0].value[3], tint.args[1].value[0], tint.args[2].value, weight.value]
            }
            const live = unparse(program)
            assert.deepEqual(read(live.replace('0.25', '0.5')), [128 / 255, 17 / 255, 0.5, 2])
            const keep = name => unparse({ ...program, vars: program.vars.filter(variable => variable.name === name) })
            assert.deepEqual(read(keep('w').replace('w = 2', 'w = 4')), [128 / 255, 17 / 255, 0.25, 4])
            assert.deepEqual(read(keep('v').replace('0.25', '0.75')), [128 / 255, 17 / 255, 0.75, 2])
            const saved = unparse({ ...program, vars: [] })
            assert.deepEqual(read(saved), [128 / 255, 17 / 255, 0.25, 2])
            for (const marker of ['/* root */', '/* mix */', '/* amount */', '/* end */']) assert.equal(saved.split(marker).length, 2)
            if (scope === 'compiled') {
                const clone = structuredClone(program)
                const copy = unparse({ ...clone, vars: [], plans: clone.plans.map(plan => ({ ...plan, source: undefined })) })
                assert.deepEqual(read(copy), read(saved))
            }
            const reopened = compile(saved)
            assert.deepEqual(reopened.diagnostics, [])
            assert.deepEqual(reopened.compileDecisions, program.compileDecisions)
            assert.equal(unparse(reopened), saved)
            assert.equal(unparse(program), live)
        })
    }

    it('captures a skipped amount with no sibling references', () => {
        const program = compile('search synth\nlet v = 0.25\nmaybe(0) { return {tint: colorMix(#000, #fff, v)} }\nrender(o0)')
        assert.deepEqual(program.diagnostics, [])
        const saved = unparse({ ...program, vars: [] })
        assert.match(saved, /tint: colorMix\(#000000, #ffffff, 0\.25\)/)
        assert.equal(unparse(compile(saved)), saved)
    })

    it('keeps literal colorMix siblings while detaching the amount and weight', () => {
        for (const body of ['RETURN', 'if (true) { RETURN }', 'maybe(0) { RETURN }']) {
            const statement = 'return {tint: colorMix(#000, #fff, v), fixed: colorMix(#111, #222, 0.5), weight: w}'
            const program = compile('search synth\nlet v = 0.25\nlet w = 2\n' + body.replace('RETURN', statement) + '\nrender(o0)')
            assert.deepEqual(program.diagnostics, [])
            const saved = unparse({ ...program, vars: [] })
            assert.match(saved, /tint: colorMix\(#000000, #ffffff, 0\.25\), fixed: colorMix\(#111111, #222222, 0\.5\), weight: 2/)
            const reopened = compile(saved)
            assert.deepEqual(reopened.diagnostics, [])
            assert.deepEqual(reopened.compileDecisions, program.compileDecisions)
            assert.equal(unparse(reopened), saved)
        }
    })

    it('recovers zero only from the matching binding', () => {
        const program = compile('search synth\nlet v = 0\nreturn {tint: colorMix(#000, #fff, v)}\nrender(o0)')
        assert.deepEqual(program.diagnostics, [])
        assert.match(unparse({ ...program, vars: [] }), /tint: colorMix\(#000000, #ffffff, 0\)/)
        findReturnPlan(program).value.properties.tint.args[2]._varRef = 'other'
        assert.match(unparse({ ...program, vars: [] }), /tint: colorMix\(#000000, #ffffff, v\)/)
    })

    it('requires agreement per property across shared uses', () => {
        const save = literal => {
            const program = compile('search synth\nlet v = 0.25\nlet w = 3\n' +
                'part p { if (true) { return {tint: colorMix(#000, #fff, v), weight: w} } }\nmaybe(0) { use(p, _id: "first") }\n' +
                'let v = ' + literal + '\nuse(p, _id: "last")\nrender(o0)')
            assert.deepEqual(program.diagnostics, [])
            return unparse({ ...program, vars: [] })
        }
        assert.match(save('0.25'), /tint: colorMix\(#000000, #ffffff, 0\.25\), weight: 3/)
        assert.match(save('0.5'), /tint: colorMix\(#000000, #ffffff, v\), weight: 3/)
    })

    it('keeps local names, extra controls, automation and deeper objects unchanged', () => {
        for (const body of [
            'let v = 0.5\nreturn {tint: colorMix(#000, #fff, amount: v)}',
            'let v = 0.5\nreturn {tint: colorMix(#000, #fff, v, "hsl")}',
            'let v = midi(channel: 2)\nreturn {tint: colorMix(#000, #fff, v)}',
            'let v = 0.5\nreturn {outer: {tint: colorMix(#000, #fff, v)}}',
            'let v = 0\nmaybe(1) { let v = 0.5\nreturn {tint: colorMix(#000, #fff, v)} }'
        ]) {
            const program = compile('search synth\n' + body + '\nrender(o0)')
            assert.deepEqual(program.diagnostics, [])
            assert.match(unparse({ ...program, vars: [] }), /colorMix\([^)]*\bv\b/)
        }
    })
})

describe('detached positional range references in direct map returns', () => {
    const ranges = source => {
        const active = compile(source.replace('maybe(0)', 'maybe(1)'))
        assert.deepEqual(active.diagnostics, [])
        const call = findReturnPlan(active).value
        assert.equal(call.name, 'map')
        const [x, from, to] = call.args
        assert.equal(x.type, 'Number')
        return [x.value, ...[from, to].map(range => {
            assert.equal(range.type, 'Call')
            assert.equal(range.name, 'vec2')
            return range.args.map(n => n.value)
        })]
    }
    for (const body of ['RETURN', 'if (true) { RETURN }', 'maybe(1) { RETURN }', 'maybe(0) { RETURN }']) {
        it('restores detached vec2 ranges in ' + body, () => {
            for (const expr of ['map(0.4, v, vec2(0, 10))', 'map(0, vec2(0, 1), w)',
                'map(0.4, /* from */ v, /* to */ w /* end */)']) {
                const source = 'search synth\nlet v = vec2(0, 1)\nlet w = vec2(2, 10)\n' +
                    body.replace('RETURN', 'return ' + expr) + '\nrender(o0)'
                const original = compile(source)
                assert.deepEqual(original.diagnostics, [])
                for (const compiled of body.includes('maybe') ? [original] : [original, structuredClone(original)]) {
                    const live = unparse(compiled)
                    const edit = text => text.replace('v = vec2(0, 1)', 'v = vec2(3, 4)').replace('w = vec2(2, 10)', 'w = vec2(8, 5)')
                    assert.deepEqual(ranges(edit(live)), ranges(edit(source)))
                    const partial = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'w') })
                    assert.deepEqual(ranges(edit(partial)), ranges(source.replace('w = vec2(2, 10)', 'w = vec2(8, 5)')))
                    const saved = unparse({ ...compiled, vars: [] })
                    assert.deepEqual(ranges(saved), ranges(source))
                    if (compiled === original && expr.includes('/* from */')) {
                        for (const note of ['/* from */', '/* to */', '/* end */']) assert.equal(saved.split(note).length, 2)
                    }
                    const reopened = compile(saved)
                    assert.deepEqual(reopened.diagnostics, [])
                    assert.deepEqual(reopened.compileDecisions, original.compileDecisions)
                    if (body.includes('maybe(0)')) assert.equal(findReturnPlan(reopened), null)
                    assert.equal(unparse(reopened), saved)
                    assert.equal(unparse(compiled), live)
                }
            }
        })
    }

    it('preserves local edits and detaches only ranges that agree across part uses', () => {
        const program = compile('search synth\nlet v = vec2(0, 1)\nif (true) { let v = vec2(1, 2)\n' +
            'return map(0.4, v, vec2(0, 10)) }\nrender(o0)')
        assert.deepEqual(program.diagnostics, [])
        const saved = unparse({ ...program, vars: [] })
        assert.match(saved, /map\(0\.4, v,/)
        assert.deepEqual(ranges(saved.replace('1, 2', '2, 3')), [0.4, [2, 3], [0, 10]])
        const save = n => {
            const compiled = compile('search synth\nlet v = vec2(0, 1)\nlet w = vec2(0, 10)\n' +
                'part p { if (true) { return map(0.4, v, w) } }\nmaybe(0) { use(p, _id: "first") }\n' +
                'let v = vec2(0, ' + n + ')\nuse(p, _id: "last")\nrender(o0)')
            assert.deepEqual(compiled.diagnostics, [])
            return unparse({ ...compiled, vars: [] })
        }
        assert.match(save(1), /map\(0\.4, vec2\(0, 1\), vec2\(0, 10\)\)/)
        assert.match(save(2), /map\(0\.4, v, vec2\(0, 10\)\)/)
    })

    it('keeps numeric input detachment separate from editable range aliases', () => {
        const compiled = compile('search synth\nlet x = 0.4\nlet v = vec2(0, 1)\nreturn map(x, v, v)\nrender(o0)')
        assert.deepEqual(compiled.diagnostics, [])
        const saved = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'v') })
        assert.match(saved, /map\(0\.4, v, v\)/)
        assert.deepEqual(ranges(saved.replace('0, 1', '2, 5')), [0.4, [2, 5], [2, 5]])
    })

    it('restores a whole range and a scalar component on the opposite side', () => {
        const compiled = compile('search synth\nlet v = vec2(0, 1)\nlet n = 2\nreturn map(0, v, vec2(n, 1))\nrender(o0)')
        assert.deepEqual(compiled.diagnostics, [])
        assert.deepEqual(ranges(unparse({ ...compiled, vars: [] })), [0, [0, 1], [2, 1]])
    })

    it('leaves named controls, extra arguments, automation and malformed ranges alone', () => {
        for (const expr of ['map(0, from: v, to: v)', 'map(0, v, v, true)', 'map(m, v, v)',
            'map(0, m, v)', 'map(0, v, vec2(x: n, y: 1))', 'map(0, v, vec3(0, 1, 2))', 'map(0, v, vec2(1 / 0, 1))']) {
            const compiled = compile('search synth\nlet v = vec2(0, 1)\nlet m = midi(channel: 3)\nlet n = 2\nreturn ' + expr + '\nrender(o0)')
            assert.deepEqual(compiled.diagnostics, [])
            assert.equal(unparse({ ...compiled, vars: [] }).split('return ')[1], unparse(compiled).split('return ')[1])
        }
    })
})

describe('inline map range aliases in direct object returns', () => {
    for (const [scope, body] of [
        ['compiled', 'RETURN'],
        ['branch', 'if (true) { RETURN }'],
        ['active', 'maybe(1) { RETURN }'],
        ['skipped', 'maybe(0) { RETURN }'],
        ['part', 'part p { if (true) { RETURN } }\nuse(p)'],
        ['skipped part', 'part p { if (true) { RETURN } }\nmaybe(0) { use(p) }']
    ]) {
        it('recovers map ranges in ' + scope + ' returns', () => {
            const statement = 'return {/* field */ c: map(0.4, /* from */ a, /* to */ b), fixed: map(0, vec2(0, 1), vec2(1, 2))}'
            const program = compile('search synth\nlet a = vec2(0, 1)\nlet b = vec2(2, 5)\n' +
                body.replace('RETURN', statement) + '\nrender(o0)')
            assert.deepEqual(program.diagnostics, [])
            const read = source => {
                const reopened = compile(source.replace('maybe(0)', 'maybe(1)'))
                assert.deepEqual(reopened.diagnostics, [])
                const { c, fixed } = findReturnPlan(reopened).value.properties
                assert.equal(c.name, 'map')
                assert.equal(c.args[0].value, 0.4)
                assert.equal(fixed.args[1].name, 'vec2')
                return c.args.slice(1).map(range => {
                    assert.equal(range.type, 'Call')
                    assert.equal(range.name, 'vec2')
                    return range.args.map(arg => arg.value)
                })
            }
            const live = unparse(program)
            assert.deepEqual(read(live.replace('0, 1', '3, 4')), [[3, 4], [2, 5]])
            const keep = name => unparse({ ...program, vars: program.vars.filter(variable => variable.name === name) })
            assert.deepEqual(read(keep('a').replace('0, 1', '0, 6')), [[0, 6], [2, 5]])
            assert.deepEqual(read(keep('b').replace('2, 5', '2, 9')), [[0, 1], [2, 9]])
            const saved = unparse({ ...program, vars: [] })
            assert.deepEqual(read(saved), [[0, 1], [2, 5]])
            for (const marker of ['/* field */', '/* from */', '/* to */']) assert.equal(saved.split(marker).length, 2)
            if (scope === 'compiled') {
                const clone = structuredClone(program)
                const noSource = { ...clone, plans: clone.plans.map(plan => ({ ...plan, source: undefined })) }
                assert.deepEqual(read(unparse(noSource).replace('2, 5', '2, 6')), [[0, 1], [2, 6]])
                const copy = unparse({ ...noSource, vars: [] })
                assert.deepEqual(read(copy), read(saved))
            }
            const reopened = compile(saved)
            assert.deepEqual(reopened.diagnostics, [])
            assert.deepEqual(reopened.compileDecisions, program.compileDecisions)
            assert.equal(unparse(reopened), saved)
            assert.equal(unparse(program), live)
        })
    }

    it('retains agreed properties across skipped and active uses', () => {
        const save = endpoint => {
            const program = compile('search synth\nlet a = vec2(0, 1)\nlet w = 2\n' +
                'part p { if (true) { return {c: map(0.4, a, vec2(2, 5)), weight: w} } }\n' +
                'maybe(0) { use(p, _id: "first") }\nlet a = vec2(0, ' + endpoint + ')\nuse(p, _id: "last")\nrender(o0)')
            assert.deepEqual(program.diagnostics, [])
            return unparse({ ...program, vars: [] })
        }
        assert.match(save(1), /c: map\(0\.4, vec2\(0, 1\), vec2\(2, 5\)\), weight: 2/)
        assert.match(save(3), /c: map\(0\.4, a, vec2\(2, 5\)\), weight: 2/)
    })

    it('does not replace a range with another binding', () => {
        const program = compile('search synth\nlet a = vec2(2, 5)\nreturn {c: map(0.4, vec2(0, 1), a)}\nrender(o0)')
        assert.deepEqual(program.diagnostics, [])
        assert.match(unparse({ ...program, vars: [] }), /c: map\(0\.4, vec2\(0, 1\), vec2\(2, 5\)\)/)
        findReturnPlan(program).value.properties.c.args[2]._varRef = 'other'
        assert.match(unparse({ ...program, vars: [] }), /c: map\(0\.4, vec2\(0, 1\), a\)/)
    })

    it('leaves local names, other shapes, nested objects and extra controls alone', () => {
        for (const body of [
            'let a = vec2(1, 2)\nreturn {c: map(0.4, a, vec2(2, 5), true)}',
            'let a = vec2(1, 2)\nreturn {outer: {c: map(0.4, a, vec2(2, 5))}}',
            'let a = vec3(1, 2, 3)\nreturn {c: map(0.4, a, vec2(2, 5))}',
            'let a = midi(channel: 2)\nreturn {c: map(0.4, a, vec2(2, 5))}',
            'let a = vec2(1, 2)\nif (true) { let a = vec2(3, 4)\nreturn {c: map(0.4, a, vec2(2, 5))} }'
        ]) {
            const program = compile('search synth\n' + body + '\nrender(o0)')
            assert.deepEqual(program.diagnostics, [])
            assert.match(unparse({ ...program, vars: [] }), /map\(0\.4, a, vec2/)
        }
    })
})

describe('editable numeric components in inline map return ranges', () => {
    const read = source => {
        const compiled = compile(source.replace('maybe(0)', 'maybe(1)'))
        assert.deepEqual(compiled.diagnostics, [])
        const call = findReturnPlan(compiled).value
        assert.equal(call.name, 'map')
        const [x, from, to] = call.args
        const values = range => {
            assert.equal(range.name, 'vec2')
            assert.deepEqual(range.args.map(arg => arg.type), ['Number', 'Number'])
            return range.args.map(arg => arg.value)
        }
        return [x.value, values(from), values(to)]
    }
    for (const body of ['RETURN', 'if (true) { RETURN }', 'maybe(0) { RETURN }', 'maybe(1) { RETURN }']) {
        it('retains numeric range edits in ' + body, () => {
            for (const expr of ['map(0.5, vec2(0, v), vec2(0, 10))', 'map(0, vec2(0, 1), vec2(v, 0))',
                'map(0.5, /* from */ vec2(/* first */ w, v /* end */), vec2(v, /* last */ w))']) {
                const source = 'search synth\nlet v = 0.4\nlet w = 2\n' +
                    body.replace('RETURN', 'return ' + expr) + '\nrender(o0)'
                const original = compile(source)
                assert.deepEqual(original.diagnostics, [])
                for (const compiled of body.includes('maybe') ? [original] : [original, structuredClone(original)]) {
                    const live = unparse(compiled)
                    assert.deepEqual(read(live.replace('v = 0.4', 'v = 0')), read(source.replace('v = 0.4', 'v = 0')))
                    const partial = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'w') })
                    assert.deepEqual(read(partial.replace('w = 2', 'w = 4')), read(source.replace('w = 2', 'w = 4')))
                    const saved = unparse({ ...compiled, vars: [] })
                    assert.deepEqual(read(saved), read(source))
                    if (compiled === original && expr.includes('/* from */')) {
                        for (const marker of ['/* from */', '/* first */', '/* end */', '/* last */']) assert.equal(saved.split(marker).length, 2)
                    }
                    const reopened = compile(saved)
                    assert.deepEqual(reopened.diagnostics, [])
                    assert.deepEqual(reopened.compileDecisions, original.compileDecisions)
                    if (body.includes('maybe(0)')) assert.equal(findReturnPlan(reopened), null)
                    assert.equal(unparse(reopened), saved)
                    assert.equal(unparse(compiled), live)
                }
            }
        })
    }

    it('keeps local components editable and requires per-component agreement', () => {
        const local = compile('search synth\nlet v = 1\nif (true) { let v = 2\nreturn map(0, vec2(v, 1), vec2(0, 10)) }\nrender(o0)')
        assert.deepEqual(local.diagnostics, [])
        const saved = unparse({ ...local, vars: [] })
        assert.match(saved, /vec2\(v, 1\)/)
        assert.deepEqual(read(saved.replace('v = 2', 'v = 4')), [0, [4, 1], [0, 10]])
        const save = n => {
            const compiled = compile('search synth\nlet v = 1\nlet w = 2\n' +
                'part p { if (true) { return map(0, vec2(v, w), vec2(0, 10)) } }\nmaybe(0) { use(p, _id: "first") }\n' +
                'let v = ' + n + '\nuse(p, _id: "last")\nrender(o0)')
            assert.deepEqual(compiled.diagnostics, [])
            return unparse({ ...compiled, vars: [] })
        }
        assert.match(save(1), /map\(0, vec2\(1, 2\), vec2\(0, 10\)\)/)
        assert.match(save(3), /map\(0, vec2\(v, 2\), vec2\(0, 10\)\)/)
    })

    it('keeps a source component when its resolved binding differs', () => {
        const compiled = compile('search synth\nlet v = 0.4\nreturn map(0.5, vec2(0, v), vec2(0, 10))\nrender(o0)')
        assert.deepEqual(compiled.diagnostics, [])
        findReturnPlan(compiled).value.args[1].args[1]._varRef = 'other'
        assert.match(unparse({ ...compiled, vars: [] }), /map\(0\.5, vec2\(0, v\), vec2\(0, 10\)\)/)
    })

    it('leaves extra and named controls, automation and unsupported ranges unchanged', () => {
        for (const expr of ['map(0, vec2(v, 1), to: vec2(0, 10))', 'map(0, vec2(v, 1), vec2(0, 10), false)',
            'map(0, vec2(v, 1), vec3(0, 1, 2))', 'map(0, vec2(v, 1), vec2(m, 2))',
            'map(m, vec2(0, v), vec2(0, 10))', 'map(0, vec2(v, 1 / 0), vec2(0, 1))']) {
            const compiled = compile('search synth\nlet v = 2\nlet m = midi(channel: 3)\nreturn ' + expr + '\nrender(o0)')
            assert.deepEqual(compiled.diagnostics, [])
            assert.equal(unparse({ ...compiled, vars: [] }).split('return ')[1], unparse(compiled).split('return ')[1])
        }
    })
})

describe('detached direct aliases of positional numeric and color calls', () => {
    const program = source => {
        const compiled = compile(source)
        assert.deepEqual(compiled.diagnostics, [])
        return compiled
    }
    const defs = 'search synth\nlet v = 0.4\nlet x = 0.8\n'
    const read = text => findReturnPlan(program(text.replace('maybe(0)', 'maybe(1)'))).value
    const part = 'part q { if (true) { return /* keep */ a } }\nmaybe(0) { use(q, _id: "first") }'
    for (const [call, values] of [
        ['rgb(x, 1, v)', [0.8, 1, 0.4]],
        ['rgba(x, 1, v, 1)', [0.8, 1, 0.4, 1]],
        ['hsl(v, 1, x)', [0.4, 1, 0.8]],
        ['rgb(0, 1, 0)', [0, 1, 0]],
        ['sin(v)', [0.4]],
        ['snoise(x, v)', [0.8, 0.4]]
    ]) {
        const build = body => program(defs + 'let a = ' + call + '\n' + body + '\nrender(o0)')
        const check = (text, v) => {
            const result = read(text)
            assert.equal(result.type, 'Call')
            assert.equal(result.name, call.split('(')[0])
            assert.deepEqual(result.args.map(arg => arg.value), values.map(n => n === 0.4 ? v : n))
        }
        for (const body of ['return /* keep */ a', part]) {
            it('restores ' + call + (body === part ? ' in a skipped part' : ' directly'), () => {
                const compiled = build(body)
                const live = unparse(compiled)
                assert.match(live, /return a\b/)
                check(live.replace('v = 0.4', 'v = 0.7'), 0.7)
                const saved = unparse({ ...compiled, vars: [] })
                check(saved, 0.4)
                assert.equal(saved.split('/* keep */').length, 2)
                const reopened = program(saved)
                assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                assert.equal(unparse(reopened), saved)
                const partial = unparse({ ...compiled, vars: compiled.vars.filter(v => v.name === 'v') })
                check(partial.replace('v = 0.4', 'v = 0.6'), 0.6)
                assert.equal(unparse(compiled), live)
                if (body !== part) {
                    const plans = compiled.plans.map(plan => ({ ...plan, source: undefined }))
                    check(unparse({ ...compiled, ast: undefined, plans, vars: [] }), 0.4)
                }
            })
        }
        it('respects local shadows and shared values for ' + call, () => {
            const save = body => unparse({ ...build(body), vars: [] })
            check(save('if (true) { let v = 0.9\nreturn a }'), 0.4)
            check(save(part + '\nuse(q, _id: "last")'), 0.4)
            assert.match(save(part + '\nlet a = cos(1)\nuse(q, _id: "last")'), /return a\b/)
        })
    }
    it('retains unsupported calls and incomplete numeric inputs', () => {
        for (const expr of ['sin(cos(v))', 'rgb(cos(sin(x)), 0, 1)', 'map(sin(x), vec2(0, 1), vec2(2, 3))', 'colorMix(#000000, #ffffff, v)']) {
            const compiled = program(defs + 'let a = ' + expr + '\nreturn a\nrender(o0)')
            assert.match(unparse({ ...compiled, vars: [] }), /return a\b/)
        }
        const sparse = program(defs + 'let a = snoise(x, v)\nreturn a\nrender(o0)')
        delete findReturnPlan(sparse).value.args[0]
        assert.match(unparse({ ...sparse, vars: [] }), /return a\b/)
        for (const mutate of [
            node => { delete node.args[0] },
            node => { node.args[1].value = Infinity },
            node => { node.args.push({ type: 'Number', value: 1 }) }
        ]) {
            const compiled = program(defs + 'let a = rgb(x, 1, v)\nreturn a\nrender(o0)')
            mutate(findReturnPlan(compiled).value)
            assert.match(unparse({ ...compiled, vars: [] }), /return a\b/)
        }
    })
})

describe('whole vector return aliases with scalar signal components', () => {
    const program = (body, vector = 'vec2(sin(x), v)', extra = '') => {
        const source = ['search synth', 'let x = 0.8', 'let v = 0.4', extra + 'let a = ' + vector, body, 'render(o0)']
        const compiled = compile(source.join('\n'))
        assert.deepEqual(compiled.diagnostics, [])
        return compiled
    }
    for (const inline of [false, true]) {
        const mode = inline ? 'inline' : 'direct'
        const stmt = inline ? 'return { c: /* value */ a }' : 'return /* value */ a'
        const vectorOf = compiled => {
            const value = findReturnPlan(compiled).value
            return inline ? value.properties.c : value
        }
        for (const [expr, literal, extra = ''] of [
            ['vec2(sin(x), v)', 'vec2(sin(0.8), 0.4)'],
            ['vec3(x, snoise(v), 1)', 'vec3(0.8, snoise(0.4), 1)'],
            ['vec4(x, v, cos(x), 1)', 'vec4(0.8, 0.4, cos(0.8), 1)'],
            ['vec2(w, v)', 'vec2(sin(0.4), 0.4)', 'let w = sin(v)\n'],
            ['vec3(x, w, 1)', 'vec3(0.8, sin(0.4), 1)', 'let w = sin(v)\n'],
            ['vec4(x, v, w, 1)', 'vec4(0.8, 0.4, sin(0.4), 1)', 'let w = sin(v)\n'],
            ['vec2(w, v)', 'vec2(sin(0.8), 0.4)', 'let w = sin(x)\n'],
            ['vec2(v, w)', 'vec2(0.4, snoise(1, 0.8))', 'let w = snoise(1, x)\n']
        ]) {
            const label = extra ? extra.trim() + ' ' + expr : expr
            it('reopens ' + mode + ' ' + label + ' from active, skipped and source-free returns', () => {
                for (const body of [stmt, 'maybe(0) { ' + stmt + ' }', 'part p { if (true) { ' + stmt + ' } }\nmaybe(0) { use(p) }']) {
                    const original = program(body, expr, extra)
                    const saved = unparse({ ...original, vars: [] })
                    const active = compile(saved.replace('maybe(0)', 'maybe(1)'))
                    assert.deepEqual(active.diagnostics, [])
                    assert.equal(vectorOf(active).type, 'Call')
                    assert.ok(saved.includes(literal), saved)
                    assert.equal(saved.split('/* value */').length, 2)
                    const reopened = compile(saved)
                    assert.deepEqual(reopened.compileDecisions, original.compileDecisions)
                    assert.equal(unparse(reopened), saved)
                    if (body === stmt) {
                        const stripped = JSON.parse(JSON.stringify(original))
                        assert.equal(findReturnPlan(stripped).source, undefined)
                        assert.ok(unparse({ ...stripped, vars: [] }).includes(literal))
                    }
                }
            })
        }
        it('keeps ' + mode + ' vector names editable without capturing shadowed inputs', () => {
            const original = program(stmt)
            const detached = { ...original, vars: [] }
            const ref = inline ? /c:\s*a\b/ : /return a\b/
            assert.match(unparse(original), ref)
            assert.match(unparse(detached, {}, { visibleLets: ['a'] }), ref)
            const partial = unparse({ ...original, vars: original.vars.filter(item => item.name === 'x') })
            assert.ok(partial.includes('vec2(sin(x), 0.4)'), partial)
            assert.equal(vectorOf(compile(partial.replace('x = 0.8', 'x = 0.1'))).args[0].args[0].value, 0.1)
            for (const block of ['if (true)', 'maybe(1)']) {
                const shadow = program(block + ' { let x = 0.2\n' + stmt + ' }')
                const saved = unparse({ ...shadow, vars: shadow.vars.filter(item => item.name === 'x') })
                assert.ok(saved.includes('vec2(sin(0.8), 0.4)'), saved)
                const local = program(block + ' { let a = vec2(cos(1), 0)\n' + stmt + ' }')
                assert.match(unparse({ ...local, vars: [] }), ref)
            }
        })
        it('requires agreement across ' + mode + ' shared vector returns', () => {
            const part = 'part p { if (true) { ' + stmt + ' } }\nmaybe(0) { use(p, _id: "first") }\n'
            const share = expr => unparse({ ...program(part + 'let a = ' + expr + '\nuse(p, _id: "last")'), vars: [] })
            assert.ok(share('vec2(sin(x), v)').includes('vec2(sin(0.8), 0.4)'))
            assert.match(share('vec2(sin(v), v)'), inline ? /c:\s*a\b/ : /return a\b/)
        })
        it('preserves named ' + mode + ' vector inputs and excludes local shadows', () => {
            const build = body => program(body, 'vec2(w, v)', 'let w = sin(x)\n')
            const original = build(stmt)
            const keep = names => unparse({ ...original, vars: original.vars.filter(item => names.includes(item.name)) })
            assert.ok(keep(['x', 'w']).includes('vec2(w, 0.4)'))
            assert.ok(keep(['x']).includes('vec2(sin(x), 0.4)'))
            const edited = compile(keep(['x', 'w']).replace('sin(x)', 'cos(x)'))
            assert.equal(vectorOf(edited).args[0].name, 'cos')
            const shadow = build('if (true) { let w = cos(1)\nlet x = 0.2\n' + stmt + ' }')
            const saved = unparse({ ...shadow, vars: shadow.vars.filter(item => item.name !== 'a') })
            assert.ok(saved.includes('vec2(sin(0.8), v)'), saved)
            const part = 'part p { if (true) { ' + stmt + ' } }\nmaybe(0) { use(p, _id: "first") }\n'
            const shared = arg => unparse({ ...build(part + 'let w = sin(' + arg + ')\nlet a = vec2(w, v)\nuse(p, _id: "last")'), vars: [] })
            assert.ok(shared('x').includes('vec2(sin(0.8), 0.4)'))
            assert.match(shared('v'), inline ? /c:\s*a\b/ : /return a\b/)
        })
        it('rejects malformed, nested and dependent inputs in ' + mode + ' vectors', () => {
            const check = compiled => assert.match(unparse({ ...compiled, vars: [] }), inline ? /c:\s*a\b/ : /return a\b/)
            for (const arg of ['sin(x: x)', 'sin(x, 1)', 'sin(cos(x))', 'sin(1 / 0)']) {
                check(program(stmt, 'vec2(' + arg + ', v)'))
            }
            for (const call of ['sin(x: x)', 'sin(x, 1)', 'sin(cos(x))', 'sin(1 / 0)', 'cos(u)']) {
                check(program(stmt, 'vec2(w, v)', 'let u = sin(x)\nlet w = ' + call + '\n'))
            }
            const named = program(stmt, 'vec2(w, v)', 'let w = sin(x)\n')
            delete vectorOf(named).args[0].args[0]
            check(named)
            const mismatch = program(stmt)
            vectorOf(mismatch)._varRef = 'other'
            check(mismatch)
            const sparse = program(stmt)
            delete vectorOf(sparse).args[0].args[0]
            check(sparse)
        })
    }
})

describe('detached numeric signal aliases with named signal inputs', () => {
    const program = source => {
        const compiled = compile(source)
        assert.deepEqual(compiled.diagnostics, [])
        return compiled
    }
    const defs = 'search synth\nlet x = 0.8\nlet v = 0.4\n'
    for (const inline of [false, true]) {
        const label = inline ? 'inline' : 'direct'
        const stmt = inline ? 'return { c: /* keep */ a }' : 'return /* keep */ a'
        const part = 'part q { if (true) { ' + stmt + ' } }\nmaybe(0) { use(q, _id: "first") }'
        const read = text => {
            const value = findReturnPlan(program(text.replace('maybe(0)', 'maybe(1)'))).value
            return inline ? value.properties.c : value
        }
        for (const [inner, outer, index] of [
            ['sin(v)', 'cos(w)', 0],
            ['snoise(1, v)', 'snoise(w, x)', 0],
            ['sin(v)', 'max(x, w)', 1]
        ]) {
            const prefix = defs + 'let w = ' + inner + '\nlet a = ' + outer + '\n'
            const build = body => program(prefix + body + '\nrender(o0)')
            const check = (text, scalar) => {
                const call = read(text)
                assert.equal(call.type, 'Call')
                assert.equal(call.name, outer.split('(')[0])
                const child = call.args[index]
                assert.equal(child.name, inner.split('(')[0])
                assert.deepEqual(child.args.map(arg => arg.value), child.name === 'sin' ? [scalar] : [1, scalar])
                if (call.name !== 'cos') assert.equal(call.args[1 - index].value, 0.8)
            }
            for (const body of [stmt, part]) {
                it('restores ' + label + ' ' + outer + (body === part ? ' in a skipped part' : ''), () => {
                    const compiled = build(body)
                    const live = unparse(compiled)
                    const save = names => unparse({ ...compiled, vars: compiled.vars.filter(v => names.includes(v.name)) })
                    check(live.replace('v = 0.4', 'v = 0.7'), 0.7)
                    const saved = save([])
                    check(saved, 0.4)
                    const reopened = program(saved)
                    assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                    assert.equal(unparse(reopened), saved)
                    assert.equal(saved.split('/* keep */').length, 2)
                    check(save(['v']).replace('v = 0.4', 'v = 0.6'), 0.6)
                    assert.equal(read(save(['v', 'w'])).args[index]._varRef, 'w')
                    assert.equal(unparse(compiled), live)
                    if (body === stmt) {
                        const plans = compiled.plans.map(plan => ({ ...plan, source: undefined }))
                        check(unparse({ ...compiled, ast: undefined, plans, vars: [] }), 0.4)
                    }
                })
            }
            it('respects local and shared bindings in ' + label + ' ' + outer, () => {
                const save = body => unparse({ ...build(body), vars: [] })
                check(save('if (true) { let v = 0.9\nlet w = cos(v)\n' + stmt + ' }'), 0.4)
                check(save(part + '\nuse(q, _id: "last")'), 0.4)
                const conflict = save(part + '\nlet a = sin(1)\nuse(q, _id: "last")')
                assert.match(conflict, /(?:return|c:) (?:\/\* keep \*\/ )?a\b/)
            })
        }
        it('retains malformed or unsupported ' + label + ' input calls', () => {
            for (const definition of ['let a = cos(sin(v))', 'let w = sin(v)\nlet u = cos(w)\nlet a = max(x, u)']) {
                const compiled = program(defs + definition + '\n' + stmt + '\nrender(o0)')
                assert.equal(read(unparse({ ...compiled, vars: [] })).type, 'Ident')
            }
            const mismatched = program(defs + 'let w = sin(v)\nlet a = cos(w)\n' + stmt + '\nrender(o0)')
            const root = findReturnPlan(mismatched).value
            const alias = inline ? root.properties.c : root
            alias._varRef = 'other'
            assert.equal(read(unparse({ ...mismatched, vars: [] })).type, 'Ident')
            for (const mutate of [
                arg => { delete arg.args[0] },
                arg => { arg.args[0].value = Infinity },
                arg => { delete arg._varRef }
            ]) {
                const compiled = program(defs + 'let w = snoise(1, v)\nlet a = cos(w)\n' + stmt + '\nrender(o0)')
                const value = findReturnPlan(compiled).value
                mutate((inline ? value.properties.c : value).args[0])
                assert.equal(read(unparse({ ...compiled, vars: [] })).type, 'Ident')
            }
        })
    }
})

function retainedReturnCases(inline) {
    const statement = inline ? 'return {out: a}' : 'return a'
    const field = plan => inline ? plan.value.properties.out : plan.value
    const program = source => {
        const compiled = compile(source)
        assert.deepEqual(compiled.diagnostics, [])
        return compiled
    }
    const defs = 'search synth\nlet x = 0.8\nlet v = 0.4\n'
    const part = 'part q { if (true) { ' + statement + ' } }\nmaybe(0) { use(q, _id: "first") }'
    const save = (compiled, names = ['a']) => unparse({ ...compiled, vars: compiled.vars.filter(v => names.includes(v.name)) })
    const inputs = expr => expr.args ?? expr.elements ?? Object.values(expr.properties)
    const read = text => inputs(program(text).vars.find(v => v.name === 'a').expr)
    for (const [expr, expected] of [
        ['rgb(x, 1, v)', [0.8, 1, 0.4]], ['sin(v)', [0.4]], ['snoise(x, v)', [0.8, 0.4]],
        ['vec2(x, v)', [0.8, 0.4]], ['[x, v]', [0.8, 0.4]], ['{c: x, d: v}', [0.8, 0.4]]
    ]) {
        const build = body => program(defs + 'let a = ' + expr.replace(/\bv\b/, '/* keep */ v') + '\n' + body + '\nrender(o0)')
        for (const body of [statement, part, part + '\nuse(q, _id: "last")']) {
            it('saves ' + expr + ' in ' + (body === part ? 'a skipped part' : body === statement ? 'a top-level return' : 'a shared part'), () => {
                const compiled = build(body)
                const live = unparse(compiled)
                const text = save(compiled)
                assert.deepEqual(read(text).map(input => input.value), expected)
                assert.match(text, inline ? /return \{out: a\}/ : /return a\b/)
                assert.equal(text.split('/* keep */').length, 2)
                const reopened = program(text)
                assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                assert.equal(unparse(reopened), text)
                const partial = read(save(compiled, ['v', 'a']))
                assert.equal(partial.at(-1).name, 'v')
                if (partial.length > 1) assert.equal(partial[0].value, 0.8)
                assert.equal(unparse(compiled), live)
            })
        }
        it('uses declaration scope for ' + expr, () => {
            const compiled = build('let v = 0.9\nif (true) { let x = 0.2\n' + statement + ' }')
            assert.deepEqual(read(save(compiled)).map(input => input.value), expected)
            const edited = build(statement)
            inputs(edited.vars.at(-1).expr).at(-1).name = 'changed'
            assert.equal(read(save(edited)).at(-1).name, 'changed')
        })
    }
    it('distinguishes a removed rebinding from an edited live input and a later declaration', () => {
        const compiled = program(defs + 'let v = 0.7\nlet a = sin(v)\n' + statement + '\nrender(o0)')
        const vars = compiled.vars.filter((_, index) => index !== 2)
        assert.match(unparse({ ...compiled, vars }), /let a = sin\(0\.7\)/)
        compiled.vars[2].expr.value = 0.2
        assert.match(unparse(compiled), /let a = sin\(v\)/)
        const edited = compiled.vars.map(v => v.name === 'v' ? { ...v, expr: { type: 'Number', value: 0.3 } } : v)
        assert.match(unparse({ ...compiled, vars: edited }), /let a = sin\(v\)/)
        const late = program('search synth\nlet a = sin(v)\nlet v = 0.4\n' + statement + '\nrender(o0)')
        assert.match(unparse(late), /let a = sin\(v\)/)
    })
    it('rejects malformed, mismatched and conflicting compiled inputs', () => {
        for (const mutate of [
            plan => { delete field(plan).args[0] },
            plan => { field(plan).args[0].value = Infinity },
            plan => { field(plan).args[0]._varRef = 'other' },
            plan => { field(plan)._varRef = 'other' },
            plan => { field(plan.source).name = 'other' }
        ]) {
            const compiled = program(defs + 'let a = sin(v)\n' + statement + '\nrender(o0)')
            mutate(findReturnPlan(compiled))
            assert.match(save(compiled), /let a = sin\(v\)/)
        }
        const shared = program(defs + 'let a = sin(v)\n' + part + '\nuse(q, _id: "last")\nrender(o0)')
        field(findReturnPlan(shared)).args[0].value = 0.7
        assert.match(save(shared), /let a = sin\(v\)/)
        const array = program(defs + 'let a = [x, v]\n' + statement + '\nrender(o0)')
        delete field(findReturnPlan(array)).elements[0]
        assert.match(save(array), /let a = \[x, v\]/)
    })
    it('restores removed scalar inputs beside and inside a signal', () => {
        const compiled = program(defs + 'let a = vec2(v, sin(x))\n' + statement + '\nrender(o0)')
        const text = save(compiled)
        assert.ok(text.includes('let a = vec2(0.4, sin(0.8))'), text)
        assert.equal(unparse(program(text)), text)
    })
    it('leaves other declarations, local returns and deeper expressions alone', () => {
        for (const tail of ['sin(v)\nreturn x', 'sin(v)\nif (true) { let a = sin(x)\n' + statement + ' }',
            'cos(sin(cos(v)))\n' + statement, 'vec2(v, sin(cos(x)))\n' + statement]) {
            const compiled = program(defs + 'let a = ' + tail + '\nrender(o0)')
            assert.match(save(compiled), /let a = .*?\bv\b/)
        }
    })
}

describe('retained return declarations with removed scalar inputs', () => retainedReturnCases(false))
describe('retained inline return declarations with removed scalar inputs', () => {
    retainedReturnCases(true)

    it('retains bindings for property names shared with the object prototype', () => {
        const compiled = compile('search synth\nlet x = 0.8\nlet a = sin(x)\nreturn {__proto__: a, constructor: a, toString: a}\nrender(o0)')
        assert.deepEqual(compiled.diagnostics, [])
        const text = unparse({ ...compiled, vars: compiled.vars.slice(1) })
        assert.match(text, /let a = sin\(0\.8\)/)
        const reopened = compile(text)
        assert.deepEqual(reopened.diagnostics, [])
        const fields = findReturnPlan(reopened).value.properties
        for (const key of ['__proto__', 'constructor', 'toString']) {
            assert.ok(Object.hasOwn(fields, key))
            assert.equal(fields[key].args[0].value, 0.8)
        }
        assert.equal(unparse(reopened), text)
    })

    it('keeps distinct property bindings and skips nested aliases', () => {
        const compiled = compile('search synth\nlet x = 0.8\nlet v = 0.4\nlet a = sin(v)\nlet b = vec2(x, v)\nlet d = cos(x)\nreturn {first: a, second: b, again: /* keep */ a, nested: {c: d}}\nrender(o0)')
        assert.deepEqual(compiled.diagnostics, [])
        const save = () => unparse({ ...compiled, vars: compiled.vars.slice(2) })
        const text = save()
        assert.match(text, /let a = sin\(0\.4\)/)
        assert.match(text, /let b = vec2\(0\.8, 0\.4\)/)
        assert.match(text, /let d = cos\(x\)/)
        assert.equal(text.split('/* keep */').length, 2)
        findReturnPlan(compiled).value.properties.again.args[0].value = 0.1
        assert.match(save(), /let a = sin\(v\)/)
        assert.match(save(), /let b = vec2\(0\.8, 0\.4\)/)
    })
})

describe('detached map aliases with scalar inputs and bounds', () => {
    const expr = 'map(v, vec2(0, x), vec2(v, 1))'
    const expanded = 'map(0.4, vec2(0, 0.8), vec2(0.4, 1))'
    const program = (body, call = expr, extra = '') => {
        const source = ['search synth', 'let v = 0.4', 'let x = 0.8', extra + 'let a = ' + call, body, 'render(o0)']
        const compiled = compile(source.join('\n'))
        assert.deepEqual(compiled.diagnostics, [])
        return compiled
    }
    for (const inline of [false, true]) {
        const mode = inline ? 'inline' : 'direct'
        const stmt = inline ? 'return { c: /* value */ a }' : 'return /* value */ a'
        const ref = inline ? /c:\s*a\b/ : /return a\b/
        const mapOf = compiled => {
            const value = findReturnPlan(compiled).value
            return inline ? value.properties.c : value
        }
        for (const [call, expected] of [
            ['map(0.5, vec2(0, 1), vec2(0, 1))', 'map(0.5, vec2(0, 1), vec2(0, 1))'],
            ['map(v, vec2(0, 1), vec2(0, 1))', 'map(0.4, vec2(0, 1), vec2(0, 1))'],
            ['map(x, vec2(0, 1), vec2(2, 3))', 'map(0.8, vec2(0, 1), vec2(2, 3))'],
            ['map(0.5, vec2(v, 1), vec2(0, x))', 'map(0.5, vec2(0.4, 1), vec2(0, 0.8))'],
            [expr, expanded]
        ]) {
            it('restores ' + mode + ' ' + call + ' without its declaration', () => {
                for (const body of [stmt, 'maybe(0) { ' + stmt + ' }', 'part p { if (true) { ' + stmt + ' } }\nmaybe(0) { use(p) }']) {
                    const original = program(body, call)
                    const saved = unparse({ ...original, vars: [] })
                    const active = compile(saved.replace('maybe(0)', 'maybe(1)'))
                    assert.deepEqual(active.diagnostics, [])
                    assert.equal(mapOf(active).type, 'Call')
                    assert.ok(saved.includes(expected), saved)
                    assert.equal(saved.split('/* value */').length, 2)
                    const reopened = compile(saved)
                    assert.deepEqual(reopened.compileDecisions, original.compileDecisions)
                    assert.equal(unparse(reopened), saved)
                    if (body === stmt) {
                        const stripped = JSON.parse(JSON.stringify(original))
                        assert.ok(unparse({ ...stripped, vars: [] }).includes(expected))
                    }
                }
            })
        }
        it('keeps visible ' + mode + ' map inputs editable without capturing local bindings', () => {
            const original = program(stmt)
            assert.match(unparse(original), ref)
            assert.match(unparse({ ...original, vars: [] }, {}, { visibleLets: ['a'] }), ref)
            const partial = unparse({ ...original, vars: original.vars.filter(item => item.name === 'v') })
            assert.ok(partial.includes('map(v, vec2(0, 0.8), vec2(v, 1))'), partial)
            const edited = mapOf(compile(partial.replace('v = 0.4', 'v = 0.2')))
            assert.equal(edited.args[0].value, 0.2)
            assert.equal(edited.args[2].args[0].value, 0.2)
            const shadow = program('if (true) { let v = 0.2\nlet x = 0.1\n' + stmt + ' }')
            const saved = unparse({ ...shadow, vars: shadow.vars.filter(item => item.name !== 'a') })
            assert.ok(saved.includes(expanded), saved)
            assert.match(unparse({ ...program('maybe(1) { let a = 0.9\n' + stmt + ' }'), vars: [] }), ref)
        })
        it('preserves ' + mode + ' map declarations when scalar inputs disappear', () => {
            const original = program(stmt)
            const keep = names => unparse({ ...original, vars: original.vars.filter(item => names.includes(item.name)) })
            const saved = keep(['a'])
            assert.match(saved, ref)
            assert.ok(saved.includes('let a = ' + expanded), saved)
            const reopened = compile(saved)
            assert.deepEqual(reopened.diagnostics, [])
            assert.equal(mapOf(reopened).args[0].value, 0.4)
            assert.equal(mapOf(reopened).args[1].args[1].value, 0.8)
            assert.equal(unparse(reopened), saved)
            const partial = keep(['v', 'a'])
            assert.ok(partial.includes('let a = map(v, vec2(0, 0.8), vec2(v, 1))'), partial)
            const edited = mapOf(compile(partial.replace('v = 0.4', 'v = 0.2')))
            assert.equal(edited.args[0].value, 0.2)
            assert.equal(edited.args[2].args[0].value, 0.2)
            const commented = program(stmt, 'map(/* input */ v, vec2(0, /* limit */ x), vec2(v, 1))')
            const text = unparse({ ...commented, vars: commented.vars.filter(item => item.name === 'a') })
            assert.match(text, /\/\* input \*\/\s*0\.4/)
            assert.match(text, /\/\* limit \*\/\s*0\.8/)
        })
        it('restores missing ' + mode + ' bound references for a retained map with a constant input', () => {
            const call = 'map(0.5, vec2(v, 1), vec2(0, x))'
            for (const body of [stmt, 'maybe(0) { ' + stmt + ' }']) {
                const original = program(body, call)
                const saved = unparse({ ...original, vars: original.vars.filter(item => item.name === 'a') })
                assert.ok(saved.includes('let a = map(0.5, vec2(0.4, 1), vec2(0, 0.8))'), saved)
                const reopened = compile(saved.replace('maybe(0)', 'maybe(1)'))
                assert.deepEqual(reopened.diagnostics, [])
                assert.equal(mapOf(reopened).args[1].args[0].value, 0.4)
                assert.equal(mapOf(reopened).args[2].args[1].value, 0.8)
                assert.equal(unparse(compile(saved)), saved)
            }
        })
        it('uses the original ' + mode + ' map declaration scope and rejects mismatched bounds', () => {
            const source = program(stmt, expr, 'let x = 0.7\n')
            const rebound = unparse({ ...source, vars: source.vars.filter((_, i) => i !== 2) })
            assert.ok(rebound.includes('let a = map(v, vec2(0, 0.7), vec2(v, 1))'), rebound)
            const retain = compiled => unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'a') })
            const edited = program(stmt)
            edited.vars.at(-1).expr.args[1].args[1].name = 'changed'
            assert.ok(retain(edited).includes('let a = map(v, vec2(0, changed), vec2(v, 1))'))
            const invalid = program(stmt)
            mapOf(invalid).args[2].args[0]._varRef = 'other'
            assert.ok(retain(invalid).includes('let a = ' + expr))
            const shared = program('part p { if (true) { ' + stmt + ' } }\nmaybe(0) { use(p, _id: "first") }\nuse(p, _id: "last")')
            mapOf(shared).args[1].args[1].value = 0.9
            assert.ok(retain(shared).includes('let a = ' + expr))
        })
        it('compares ' + mode + ' map inputs and bounds across shared uses', () => {
            const part = 'part p { if (true) { ' + stmt + ' } }\nmaybe(0) { use(p, _id: "first") }\n'
            const save = call => unparse({ ...program(part + 'let a = ' + call + '\nuse(p, _id: "last")'), vars: [] })
            assert.ok(save(expr).includes(expanded))
            assert.match(save(expr.replace('map(v', 'map(x')), ref)
            assert.match(save(expr.replace('vec2(v, 1)', 'vec2(x, 1)')), ref)
        })
        it('excludes malformed ' + mode + ' maps, whole range aliases and signal inputs', () => {
            const check = compiled => assert.match(unparse({ ...compiled, vars: [] }), ref)
            for (const call of ['map(sin(x), vec2(0, 1), vec2(0, 1))', 'map(x, vec2(sin(v), 1), vec2(0, 1))',
                'map(x, vec3(0, 1, 2), vec2(0, 1))', 'map(1 / 0, vec2(0, 1), vec2(0, 1))']) check(program(stmt, call))
            check(program(stmt, 'map(x, span, vec2(0, 1))', 'let span = vec2(0, 1)\n'))
            const sparse = program(stmt)
            delete mapOf(sparse).args[1].args[0]
            check(sparse)
            const badInput = program(stmt)
            mapOf(badInput).args[0]._varRef = 42
            check(badInput)
            const badBound = program(stmt)
            mapOf(badBound).args[2].args[0]._varRef = 42
            check(badBound)
            const mismatch = program(stmt)
            mapOf(mismatch)._varRef = 'other'
            check(mismatch)
        })
    }
})

describe('retained return aliases of scalar literals', () => {
    const program = (lit, body, before = '') => {
        const compiled = compile('search synth\n' + before + 'let v = ' + lit + '\nlet a = /* alias */ v\n' + body + '\nrender(o0)')
        assert.deepEqual(compiled.diagnostics, [])
        return compiled
    }
    const keepAlias = compiled => unparse({ ...compiled, vars: compiled.vars.filter(v => v.name === 'a') })
    const inputs = ['0.4', 'true', '"abc"', '#00ff00', '0', '-0.5', 'false', '""', '#00ff00ff', '#12345678']
    for (const inline of [false, true]) {
        const mode = inline ? 'property' : 'direct'
        const stmt = inline ? 'return { c: /* result */ a }' : 'return /* result */ a'
        const read = compiled => {
            const value = findReturnPlan(compiled).value
            return inline ? value.properties.c : value
        }
        const part = 'part q { if (true) { ' + stmt + ' } }\nmaybe(0) { use(q, _id: "first") }'
        const shared = part + '\nuse(q, _id: "last")'
        for (const lit of inputs) {
            it('retains ' + mode + ' alias of ' + lit + ' after removing its source', () => {
                for (const body of [stmt, 'maybe(0) { ' + stmt + ' }', part, shared]) {
                    const compiled = program(lit, body)
                    const live = unparse(compiled)
                    assert.match(live, /let a = v\b/)
                    const saved = keepAlias(compiled)
                    const reopened = compile(saved)
                    assert.deepEqual(reopened.diagnostics, [], saved)
                    assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                    assert.equal(unparse(reopened), saved)
                    assert.ok(saved.includes('let a = ' + lit), saved)
                    assert.match(saved, inline ? /c:\s*a\b/ : /return a\b/)
                    for (const comment of ['/* alias */', '/* result */']) assert.equal(saved.split(comment).length, 2)
                    const active = read(compile(saved.replace('maybe(0)', 'maybe(1)')))
                    assert.equal(active.type, compiled.vars[0].expr.type)
                    assert.deepEqual(active.value, compiled.vars[0].expr.value)
                    assert.equal(unparse(compiled), live)
                }
            })
        }
        it('keeps editable ' + mode + ' names and respects declaration scope', () => {
            const original = program('0.4', stmt)
            const vars = original.vars.slice(-1)
            assert.match(unparse({ ...original, vars }, {}, { visibleLets: ['v'] }), /let a = v\b/)
            original.vars[0].expr.value = 0.9
            assert.equal(read(compile(unparse(original))).value, 0.9)
            original.vars[1].expr.name = 'changed'
            assert.match(keepAlias(original), /let a = changed\b/)
            const rebound = program('0.6', stmt, 'let v = 0.2\n')
            const saved = unparse({ ...rebound, vars: rebound.vars.filter((_, index) => index !== 1) })
            assert.match(saved, /let a = 0\.6\b/)
            const local = program('0.4', 'let v = 0.9\nif (true) { let v = 0.8\n' + stmt + ' }')
            assert.equal(read(compile(keepAlias(local))).value, 0.4)
            assert.match(keepAlias(program('0.4', 'if (true) { let a = 0.7\n' + stmt + ' }')), /let a = v\b/)
        })
        it('leaves unsupported ' + mode + ' aliases and ambiguous uses alone', () => {
            for (const lit of ['sin(cos(1))', 'rgb(sin(0), 1, 0)', 'vec2(sin(0), 1)', 'midi(channel: 1)', '[1, true]', '{ x: false }', 'rand(0, 1)', 'randInt(0, 4)', 'pick(0.1, 0.9)']) {
                assert.match(keepAlias(program(lit, stmt)), /let a = v\b/)
            }
            assert.match(keepAlias(program('x', stmt, 'let x = 0.4\n')), /let a = v\b/)
            assert.match(keepAlias(program('0.4', 'return { inner: { c: a } }')), /let a = v\b/)
            for (const [lit, value] of [['0.4', Infinity], ['true', 1], ['"abc"', false], ['#00ff00', [0, NaN, 0, 1]]]) {
                const malformed = program(lit, stmt)
                read(malformed).value = value
                assert.match(keepAlias(malformed), /let a = v\b/)
            }
            const sparse = program('#00ff00', stmt)
            delete read(sparse).value[1]
            assert.match(keepAlias(sparse), /let a = v\b/)
            const renamed = program('true', stmt)
            const written = findReturnPlan(renamed).source.value
            const alias = inline ? written.properties.c : written
            alias.name = 'other'
            assert.match(keepAlias(renamed), /let a = v\b/)
            const mismatch = program('true', stmt)
            read(mismatch)._varRef = 'other'
            assert.match(keepAlias(mismatch), /let a = v\b/)
            const conflict = program('0.4', shared)
            read(conflict).value = 0.8
            assert.match(keepAlias(conflict), /let a = v\b/)
        })
    }
})

describe('retained aliases of flat numeric collections', () => {
    const program = source => {
        const compiled = compile(source)
        assert.deepEqual(compiled.diagnostics, [])
        return compiled
    }
    const save = p => unparse({ ...p, vars: p.vars.filter(v => v.name === 'a') })
    for (const expr of ['[0.2, 0.3]', '{x: 0.2, y: 0.3}']) {
        const prefix = 'search synth\nlet v = ' + expr + '\nlet a = v\n'
        for (const statement of ['return a', 'return {c: a}']) {
            const part = 'part q { if (true) { ' + statement + ' } }\nmaybe(0) { use(q, _id: "first") }'
            for (const body of [statement, part, part + '\nuse(q, _id: "last")']) {
                it('retains ' + expr + ' in ' + statement + (body === part ? ' skipped' : body === statement ? '' : ' shared'), () => {
                    const compiled = program(prefix + body + '\nrender(o0)')
                    const live = unparse(compiled)
                    assert.match(live, /let a = v\b/)
                    const text = save(compiled)
                    const reopened = program(text)
                    assert.ok(text.includes('let a = ' + expr), text)
                    assert.ok(text.includes(statement), text)
                    assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                    assert.equal(unparse(reopened), text)
                    assert.equal(unparse(compiled), live)
                })
            }
        }
        it('preserves edits, scope and rebindings for ' + expr, () => {
            const source = prefix + 'return a\nrender(o0)'
            const live = program(source)
            assert.match(unparse({ ...live, vars: live.vars.slice(-1) }, {}, { visibleLets: ['v'] }), /let a = v\b/)
            const field = node => node.elements ? node.elements[0] : node.properties.x
            field(live.vars[0].expr).value = 0.8
            assert.equal(field(findReturnPlan(program(unparse(live))).value).value, 0.8)
            live.vars[1].expr.name = 'other'
            assert.match(save(live), /let a = other\b/)
            const rebound = program(source.replace('let v = ', 'let v = 0.7\nlet v = '))
            const text = unparse({ ...rebound, vars: rebound.vars.filter((_, i) => i !== 1) })
            assert.ok(text.includes('let a = ' + expr), text)
            const shadow = program(prefix + 'if (true) { let a = 1\nreturn a }\nrender(o0)')
            assert.match(save(shadow), /let a = v\b/)
        })
        it('rejects malformed or mismatched ' + expr, () => {
            for (const value of [NaN, Infinity, 0.7]) {
                const p = program(prefix + 'return a\nrender(o0)')
                const node = findReturnPlan(p).value
                if (node.elements) node.elements = [{ type: 'Number', value }, node.elements[1]]
                else node.properties = { ...node.properties, x: { type: 'Number', value } }
                assert.match(save(p), /let a = v\b/)
            }
        })
    }
    it('keeps literal and alias comments through repeated saves', () => {
        for (const expr of ['[1, /* item */ 2]', '{x: /* item */ 1}']) {
            const p = program('search synth\nlet v = ' + expr + '\nlet a = /* alias */ v\nreturn a\nrender(o0)')
            const text = save(p)
            for (const comment of ['/* item */', '/* alias */']) assert.equal(text.split(comment).length, 2)
            assert.equal(unparse(program(text)), text)
        }
    })
    it('rejects sparse arrays and nonliteral or nested inputs', () => {
        const p = program('search synth\nlet v = [1, 2]\nlet a = v\nreturn a\nrender(o0)')
        delete findReturnPlan(p).value.elements[0]
        assert.match(save(p), /let a = v\b/)
        for (const expr of ['[x, 2]', '{x: x}', '[sin(1), 1]', '{x: {y: 1}}', '{x: true}']) {
            const source = 'search synth\nlet x = 1\nlet v = ' + expr + '\nlet a = v\nreturn a\nrender(o0)'
            assert.match(save(program(source)), /let a = v\b/)
        }
    })
})

describe('retained return declarations with removed signal inputs', () => {
    const build = (body, outer, signal = 'sin(v)', before = '', after = '') => {
        const source = ['search synth', 'let v = 0.4', 'let x = 0.8', before + 'let w = ' + signal,
            after + 'let a = ' + outer, body, 'render(o0)']
        const compiled = compile(source.join('\n'))
        assert.deepEqual(compiled.diagnostics, [])
        return compiled
    }
    const save = (compiled, names = ['a']) => unparse({ ...compiled, vars: compiled.vars.filter(v => names.includes(v.name)) })
    for (const inline of [false, true]) {
        const mode = inline ? 'property' : 'direct'
        const stmt = inline ? 'return { c: /* result */ a }' : 'return /* result */ a'
        const part = 'part q { if (true) { ' + stmt + ' } }\nmaybe(0) { use(q, _id: "first") }'
        const shared = part + '\nuse(q, _id: "last")'
        const read = compiled => {
            const value = findReturnPlan(compiled).value
            return inline ? value.properties.c : value
        }
        for (const name of ['vec2', 'rgb']) {
            const components = name === 'vec2' ? ['0', '1'] : ['0', '1', '0']
            const wrap = (expr, pos = 0) => name + '(' + components.map((c, i) => i === pos ? expr : c).join(', ') + ')'
            for (let pos = 0; pos < components.length; pos++) {
                for (const [child, index] of [['cos(w)', 0], ['snoise(1, w)', 1], ['snoise(w, 1)', 0], ['max(w, x)', 0], ['max(x, w)', 1]]) {
                    const outer = wrap(child, pos)
                    it('restores removed signal arguments of retained ' + mode + ' ' + outer, () => {
                        for (const signal of ['sin(v)', 'snoise(1, v)', 'cos(0.4)']) {
                            const p = build(stmt, outer, signal)
                            const saved = save(p)
                            const reopened = compile(saved)
                            assert.deepEqual(reopened.diagnostics, [])
                            const arg = read(reopened).args[pos].args[index]
                            assert.equal(arg.type, 'Call', saved)
                            assert.equal(arg.name, signal.split('(')[0])
                            assert.ok(saved.includes(outer.replace('w', signal.replace('v', '0.4')).replace(/\bx\b/, '0.8')), saved)
                            assert.equal(unparse(reopened), saved)
                            assert.ok(unparse(p).includes(outer))
                            if (/\bx\b/.test(child)) {
                                assert.ok(save(p, ['w', 'v', 'a']).includes(outer.replace(/\bx\b/, '0.8')))
                            }
                            assert.ok(save(p, ['v', 'x', 'a']).includes(outer.replace('w', signal)))
                            const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['w', 'x'] })
                            assert.ok(visible.includes(outer), visible)
                        }
                    })
                }
            }
            it('keeps repeated and distinct signal arguments in a retained ' + mode + ' ' + name, () => {
                const p = build(stmt, wrap('snoise(w, u, w)'), 'sin(v)', '', 'let u = cos(x)\n')
                const saved = save(p)
                assert.ok(saved.includes(wrap('snoise(sin(0.4), cos(0.8), sin(0.4))')), saved)
                assert.equal(unparse(compile(saved)), saved)
                assert.ok(save(p, ['x', 'u', 'a']).includes(wrap('snoise(sin(0.4), u, sin(0.4))')))
                assert.ok(save(p, ['v', 'w', 'a']).includes(wrap('snoise(w, cos(0.8), w)')))
            })
            it('keeps aliases editable through local shadows, rebinding and skipped ' + mode + ' ' + name, () => {
                const expr = wrap('snoise(w, x)')
                const p = build(stmt, expr)
                const edited = compile(save(p, ['v', 'x', 'a']).replace('v = 0.4', 'v = 0.9').replace('x = 0.8', 'x = 0.6'))
                assert.equal(read(edited).args[0].args[0].args[0].value, 0.9)
                assert.equal(read(edited).args[0].args[1].value, 0.6)
                const rebound = build(stmt, expr, 'sin(v)', 'let w = cos(0.7)\n')
                const text = unparse({ ...rebound, vars: [rebound.vars.find(v => v.name === 'w'), rebound.vars.at(-1)] })
                assert.ok(text.includes(wrap('snoise(sin(0.4), 0.8)')), text)
                for (const body of [part, shared, 'maybe(0) { ' + stmt + ' }', 'if (true) { let w = cos(1)\n' + stmt + ' }']) {
                    const original = build(body, wrap('/* component */ cos(/* input */ w)'))
                    const saved = save(original)
                    for (const tag of ['/* input */', '/* component */', '/* result */']) assert.equal(saved.split(tag).length, 2)
                    const reopened = compile(saved)
                    assert.deepEqual(reopened.compileDecisions, original.compileDecisions)
                    assert.equal(unparse(reopened), saved)
                    const active = compile(saved.replace('maybe(0)', 'maybe(1)'))
                    assert.deepEqual(active.diagnostics, [])
                    assert.equal(read(active).args[0].args[0].args[0].value, 0.4)
                }
                p.vars.at(-1).expr.args[0].args[0].name = 'edited'
                assert.ok(save(p).includes(wrap('snoise(edited, x)')))
            })
            it('rejects ambiguous or malformed ' + mode + ' ' + name + ' signal arguments', () => {
                const expr = wrap('cos(w)')
                for (const mutate of [
                    n => { delete n.args[0] },
                    n => { n.args[0]._varRef = 'other' },
                    n => { n.args[0].args[0].value = Infinity },
                    n => { n.args[0].args[0].value = 0.7 },
                    n => { n.args[0].name = 'cos' },
                    n => { n.args[0].kwargs = { x: 1 } },
                    n => { n._varRef = 'other' }
                ]) {
                    const p = build(shared, expr)
                    mutate(read(p).args[0])
                    assert.ok(save(p).includes(expr))
                }
                for (const bad of ['sin(cos(v))', 'midi(channel: 1)']) assert.ok(save(build(stmt, expr, bad)).includes(expr))
                for (const child of ['sin(cos(w))', 'snoise(x: w)']) assert.ok(save(build(stmt, wrap(child))).includes(wrap(child)))
            })
        }
        for (const [signal, outer, index] of [
            ['sin(v)', 'rgb(w, 1, 0)', 0], ['sin(v)', 'vec2(w, 1)', 0],
            ['sin(v)', 'snoise(w, 0.2)', 0], ['sin(v)', 'cos(w)', 0],
            ['snoise(1, v)', 'vec3(x, w, 0)', 1], ['snoise(1, v)', 'rgb(x, 1, w)', 2],
            ['snoise(1, v)', 'max(x, w)', 1], ['snoise(1, v)', 'snoise(x, w)', 1],
            ['sin(0.4)', 'cos(w)', 0]
        ]) {
            it('restores ' + signal + ' in a retained ' + mode + ' ' + outer, () => {
                for (const body of [stmt, part, shared]) {
                    const compiled = build(body, outer.replace('w', '/* input */ w'), signal)
                    const live = unparse(compiled)
                    const saved = save(compiled)
                    const active = compile(saved.replace('maybe(0)', 'maybe(1)'))
                    assert.deepEqual(active.diagnostics, [])
                    const child = read(active).args[index]
                    assert.equal(child.type, 'Call', saved)
                    assert.equal(child.name, signal.split('(')[0])
                    assert.deepEqual(child.args.map(arg => arg.value), child.name === 'sin' ? [0.4] : [1, 0.4])
                    assert.match(saved, inline ? /c:\s*a\b/ : /return a\b/)
                    for (const comment of ['/* input */', '/* result */']) assert.equal(saved.split(comment).length, 2)
                    const reopened = compile(saved)
                    assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                    assert.equal(unparse(reopened), saved)
                    assert.equal(unparse(compiled), live)
                    if (body !== stmt) continue
                    const partial = save(compiled, ['v', 'x', 'a'])
                    const edited = read(compile(partial.replace('v = 0.4', 'v = 0.9').replace('x = 0.8', 'x = 0.6')))
                    assert.equal(edited.args[index].args.at(-1).value, signal.includes('v') ? 0.9 : 0.4)
                    if (outer.includes('x')) assert.equal(edited.args[0].value, 0.6)
                    assert.equal(read(compile(live)).args[index]._varRef, 'w')
                }
            })
        }
        it('preserves ' + mode + ' signal scope and rebinding order', () => {
            const original = build(stmt, 'cos(w)')
            assert.match(unparse({ ...original, vars: original.vars.slice(-1) }, {}, { visibleLets: ['w'] }), /let a = cos\(w\)/)
            const rebound = build(stmt, 'cos(w)', 'sin(v)', 'let w = sin(0.8)\n')
            assert.match(unparse({ ...rebound, vars: rebound.vars.filter((_, i) => i !== 3) }), /let a = cos\(sin\(v\)\)/)
            const later = build(stmt, 'cos(w)', 'sin(v)', '', 'let v = 0.7\n')
            assert.match(save(later, ['v', 'a']), /let a = cos\(sin\(0\.4\)\)/)
            const shadow = build('if (true) { let w = sin(0.1)\n' + stmt + ' }', 'cos(w)')
            assert.match(save(shadow), /let a = cos\(sin\(0\.4\)\)/)
            const edited = build(stmt, 'cos(w)')
            edited.vars.at(-1).expr.args[0].name = 'changed'
            assert.match(save(edited), /let a = cos\(changed\)/)
        })
        it('keeps distinct and repeated ' + mode + ' signal inputs in order', () => {
            const separate = build(stmt, 'vec3(w, u, w)', 'sin(v)', '', 'let u = cos(x)\n')
            const saved = save(separate)
            assert.ok(saved.includes('let a = vec3(sin(0.4), cos(0.8), sin(0.4))'), saved)
            assert.equal(unparse(compile(saved)), saved)
            const partial = save(separate, ['x', 'u', 'a'])
            assert.ok(partial.includes('let a = vec3(sin(0.4), u, sin(0.4))'), partial)
            const deeper = build(stmt, 'max(n, x)', 'sin(v)', '', 'let n = cos(w)\n')
            assert.match(save(deeper), /let a = max\(n, x\)/)
        })
        it('restores a removed signal in the second component of a ' + mode + ' map range', () => {
            const outer = 'map(0.5, vec2(0, sin(w)), vec2(0, 1))'
            const saved = save(build(stmt, outer))
            assert.ok(saved.includes('let a = map(0.5, vec2(0, sin(sin(0.4))), vec2(0, 1))'), saved)
            const reopened = compile(saved)
            assert.deepEqual(reopened.diagnostics, [])
            const input = read(reopened).args[1].args[1].args[0]
            assert.equal(input.name, 'sin')
            assert.equal(input.args[0].value, 0.4)
            assert.equal(unparse(reopened), saved)
            assert.ok(save(build(stmt, outer, 'sin(cos(v))')).includes('let a = ' + outer))
        })
        it('rejects ambiguous and malformed ' + mode + ' inputs', () => {
            for (const mutate of [
                node => { delete node.args[0] },
                node => { node.args[0].value = Infinity },
                node => { node.args[0]._varRef = 'other' },
                node => { node._varRef = 'other' },
                node => { node.name = 'cos' },
                node => { node.kwargs = { x: 0 } }
            ]) {
                const original = build(stmt, 'cos(w)')
                mutate(read(original).args[0])
                assert.match(save(original), /let a = cos\(w\)/)
            }
            const altered = build(stmt, 'cos(w)', 'sin(0.4)')
            read(altered).args[0].args[0].value = 0.7
            assert.match(save(altered), /let a = cos\(w\)/)
            const renamed = build(stmt, 'cos(w)')
            renamed.vars.find(v => v.name === 'w').name = 'other'
            assert.match(save(renamed), /let a = cos\(w\)/)
            const conflict = build(shared, 'cos(w)')
            read(conflict).args[0].args[0].value = 0.9
            assert.match(save(conflict), /let a = cos\(w\)/)
            for (const signal of ['sin(cos(v))', 'vec2(v, 1)', 'midi(channel: 1)', 'rgb(v, 1, 0)']) {
                assert.match(save(build(stmt, 'cos(w)', signal)), /let a = cos\(w\)/)
            }
            for (const outer of ['cos(sin(cos(v)))', 'colorMix(#000000, #ffffff, w)']) {
                assert.ok(save(build(stmt, outer)).includes('let a = ' + outer))
            }
        })
    }
})

describe('retained return declarations with nested positional scalar inputs', () => {
    const program = source => {
        const p = compile(source)
        assert.deepEqual(p.diagnostics, [])
        return p
    }
    const save = p => unparse({ ...p, vars: p.vars.filter(v => v.name === 'a') })
    for (const call of ['rgb(sin(v), 1, 0)', 'vec2(sin(v), 1)', 'cos(sin(v))', 'snoise(sin(v), 0.2)']) {
        const prefix = 'search synth\nlet v = 0.4\nlet a = ' + call + '\n'
        for (const stmt of ['return a', 'return {c: a}']) {
            const part = 'part q { if (true) { ' + stmt + ' } }\nmaybe(0) { use(q, _id: "first") }'
            const skipped = 'maybe(0) { ' + stmt + ' }'
            for (const body of [stmt, skipped, part, part + '\nuse(q, _id: "last")']) {
                it(call + ' in ' + stmt + (body === stmt ? '' : body === skipped ? ' skipped' : body === part ? ' skipped part' : ' shared'), () => {
                    const p = program(prefix + body + '\nrender(o0)')
                    const live = unparse(p)
                    assert.match(live, /sin\(v\)/)
                    const text = save(p)
                    const reopened = program(text)
                    const enabled = program(text.replace('maybe(0)', 'maybe(1)'))
                    const value = findReturnPlan(enabled).value
                    const inner = (value.properties?.c ?? value).args[0]
                    assert.equal(inner.name, 'sin')
                    assert.equal(inner.args[0].value, 0.4)
                    assert.ok(text.includes(stmt), text)
                    assert.equal(unparse(reopened), text)
                    assert.deepEqual(reopened.compileDecisions, p.compileDecisions)
                    assert.equal(unparse(p), live)
                })
            }
        }
    }
    const fixture = expr => program('search synth\nlet v = 0.4\nlet x = 0.3\nlet a = ' + expr + '\nreturn a\nrender(o0)')
    it('preserves a retained snoise component and editable names', () => {
        const p = fixture('vec2(snoise(v, x), 1)')
        const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['v'] })
        assert.match(visible, /snoise\(v, 0\.3\)/)
        const partial = unparse({ ...p, vars: p.vars.slice(1) })
        assert.match(partial, /snoise\(0\.4, x\)/)
        assert.equal(unparse(program(partial)), partial)
        assert.match(save(p), /snoise\(0\.4, 0\.3\)/)
        p.vars[0].expr.value = 0.9
        assert.equal(findReturnPlan(program(unparse(p))).value.args[0].args[0].value, 0.9)
    })
    it('keeps comments on the child signal and removed scalar', () => {
        const text = save(fixture('rgb(/* outer */ sin(/* inner */ v), 1, 0)'))
        for (const comment of ['/* outer */', '/* inner */']) assert.equal(text.split(comment).length, 2)
        assert.equal(unparse(program(text)), text)
    })
    it('leaves deeper calls and nonfinite inputs untouched', () => {
        assert.match(save(fixture('cos(sin(cos(v)))')), /cos\(sin\(cos\(v\)\)\)/)
        const p = fixture('cos(sin(v))')
        findReturnPlan(p).value.args[0].args[0].value = Infinity
        assert.match(save(p), /cos\(sin\(v\)\)/)
    })
    for (const expr of ['cos(sin(v))', 'rgb(sin(v), 1, 0)', 'snoise(sin(v), 1)']) {
        it('respects competing declarations and shared disagreement in ' + expr, () => {
            const prefix = 'search synth\nlet v = 0.4\nlet a = ' + expr + '\n'
            const part = 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")'
            const p = program(prefix + part + '\nrender(o0)')
            findReturnPlan(p).value.args[0].args[0].value = 0.7
            assert.match(save(p), /sin\(v\)/)
            const rebound = program(prefix.replace('let v = 0.4', 'let v = 0.7\nlet v = 0.4') + 'return a\nrender(o0)')
            const text = unparse({ ...rebound, vars: rebound.vars.filter((_, i) => i !== 1) })
            assert.match(text, /sin\(0\.4\)/)
        })
    }
    it('preserves edits, local shadows and malformed signal children', () => {
        const renamed = fixture('cos(sin(v))')
        renamed.vars.at(-1).expr.args[0].args[0].name = 'other'
        assert.match(save(renamed), /cos\(sin\(other\)\)/)
        const shadow = program('search synth\nlet v = 0.4\nlet a = cos(sin(v))\nif (true) { let a = 1\nreturn a }\nrender(o0)')
        assert.match(save(shadow), /cos\(sin\(v\)\)/)
        for (const change of [
            child => { delete child.args[0] },
            child => { child.args[0]._varRef = 'other' },
            child => { child._varRef = 'other' },
            child => { child.kwargs = { x: 1 } },
            child => { child.name = 'cos' }
        ]) {
            const p = fixture('cos(sin(v))')
            change(findReturnPlan(p).value.args[0])
            assert.match(save(p), /cos\(sin\(v\)\)/)
        }
    })
})


describe('inline signal inputs of retained map and colorMix returns', () => {
    const save = (compiled, names = ['a']) => unparse({ ...compiled, vars: compiled.vars.filter(v => names.includes(v.name)) })
    const defs = 'search synth\nlet v = 0.4\nlet x = 0.8\n'
    for (const inline of [false, true]) {
        const mode = inline ? 'property' : 'direct'
        const stmt = inline ? 'return { c: /* result */ a }' : 'return /* result */ a'
        const part = 'part p { if (true) { ' + stmt + ' } }\nmaybe(0) { use(p, _id: "first") }'
        const shared = part + '\nuse(p, _id: "last")'
        for (const name of ['map', 'colorMix']) {
            const idx = name === 'map' ? 0 : 2
            const call = signal => name === 'map' ? 'map(' + signal + ', vec2(0, 1), vec2(0, 1))'
                : 'colorMix(rgb(1, 0, 0), rgb(0, 1, 0), ' + signal + ')'
            const build = (signal, body = stmt, prefix = '') => {
                const original = compile(defs + prefix + 'let a = ' + call(signal) + '\n' + body + '\nrender(o0)')
                assert.deepEqual(original.diagnostics, [])
                return original
            }
            const read = compiled => {
                const value = findReturnPlan(compiled).value
                return (inline ? value.properties.c : value).args[idx]
            }
            for (const signal of ['sin(v)', 'snoise(1, v)', 'max(x, v)', 'snoise(x, v)']) {
                it('restores ' + signal + ' in a retained ' + mode + ' ' + name, () => {
                    for (const body of [stmt, 'maybe(0) { ' + stmt + ' }', part, shared]) {
                        const original = build(signal.replace('v', '/* number */ v'), body)
                        const live = unparse(original)
                        const saved = save(original)
                        const active = compile(saved.replace('maybe(0)', 'maybe(1)'))
                        assert.deepEqual(active.diagnostics, [])
                        const child = read(active)
                        assert.equal(child.name, signal.split('(')[0])
                        assert.equal(child.args.at(-1).type, 'Number', saved)
                        assert.equal(child.args.at(-1).value, 0.4)
                        if (child.args.length === 2) assert.equal(child.args[0].value, signal.includes('x,') ? 0.8 : 1)
                        assert.match(saved, inline ? /c:\s*a\b/ : /return a\b/)
                        for (const comment of ['/* number */', '/* result */']) assert.equal(saved.split(comment).length, 2)
                        const reopened = compile(saved)
                        assert.deepEqual(reopened.compileDecisions, original.compileDecisions)
                        assert.equal(unparse(reopened), saved)
                        assert.equal(unparse(original), live)
                        if (body === stmt) {
                            const partial = save(original, ['v', 'a'])
                            const edited = read(compile(partial.replace('v = 0.4', 'v = 0.6')))
                            assert.equal(edited.args.at(-1).value, 0.6)
                            if (signal.includes('x,')) assert.equal(edited.args[0].value, 0.8)
                        }
                    }
                })
            }
            it('matches the original input declaration in a ' + mode + ' ' + name, () => {
                const signal = 'sin(v)'
                const rebound = build(signal, stmt, 'let v = 0.7\n')
                const saved = unparse({ ...rebound, vars: rebound.vars.filter((_, i) => i !== 2) })
                assert.equal(read(compile(saved)).args[0].value, 0.7)
                const shadow = build(signal, 'if (true) { let v = 0.2\n' + stmt + ' }')
                assert.equal(read(compile(save(shadow))).args[0].value, 0.4)
                const original = build(signal)
                assert.match(save(original, []), inline ? /c:\s*a\b/ : /return a\b/)
                const visible = unparse({ ...original, vars: original.vars.slice(-1) }, {}, { visibleLets: ['v'] })
                assert.ok(visible.includes('let a = ' + call(signal)), visible)
                original.vars.at(-1).expr.args[idx].args[0].name = 'changed'
                assert.ok(save(original).includes('let a = ' + call('sin(changed)')))
            })
            it('rejects malformed, conflicting and nested inputs in a ' + mode + ' ' + name, () => {
                for (const change of [
                    node => { delete node.args[0] },
                    node => { node.args[0].value = Infinity },
                    node => { node.args[0]._varRef = 'other' },
                    node => { node._varRef = 'other' },
                    node => { node.args.length++ },
                    node => { node.name = 'cos' },
                    node => { node.kwargs = { x: 1 } }
                ]) {
                    const original = build('sin(v)')
                    change(read(original))
                    assert.ok(save(original).includes('let a = ' + call('sin(v)')))
                }
                const mixed = call('sin(v)').replace('0, 1', 'x, 1')
                const bound = compile(defs + 'let a = ' + mixed + '\n' + stmt + '\nrender(o0)')
                assert.deepEqual(bound.diagnostics, [])
                const savedBound = save(bound)
                assert.ok(savedBound.includes('let a = ' + call('sin(0.4)').replace('0, 1', '0.8, 1')), savedBound)
                assert.equal(unparse(compile(savedBound)), savedBound)
                const conflict = build('sin(v)', shared)
                read(conflict).args[0].value = 0.9
                assert.ok(save(conflict).includes('let a = ' + call('sin(v)')))
                for (const signal of ['sin(cos(v))', 'sin(midi(channel: 1))', 'snoise(x: v)']) {
                    assert.ok(save(build(signal)).includes('let a = ' + call(signal)))
                }
            })
        }
    }
})

describe('retained return declarations with inline signals in ranges and color endpoints', () => {
    const program = source => {
        const p = compile(source)
        assert.deepEqual(p.diagnostics, [])
        return p
    }
    const save = p => unparse({ ...p, vars: p.vars.filter(v => v.name === 'a') })
    for (const call of [
        'map(0.5, vec2(0, sin(v)), vec2(0, 1))',
        'map(0.5, vec2(0, 1), vec2(sin(v), 1))',
        'colorMix(rgb(1, sin(v), 0), rgb(0, 1, 0), 0.4)',
        'colorMix(rgb(1, 0, 0), rgb(0, 1, sin(v)), 0.4)'
    ]) {
        const prefix = 'search synth\nlet v = 0.4\nlet a = ' + call + '\n'
        for (const stmt of ['return a', 'return {c: a}']) {
            const part = 'part q { if (true) { ' + stmt + ' } }\nmaybe(0) { use(q, _id: "first") }'
            const skipped = 'maybe(0) { ' + stmt + ' }'
            for (const body of [stmt, skipped, part, part + '\nuse(q, _id: "last")']) {
                it(call + ' in ' + stmt + (body === stmt ? '' : body === skipped ? ' skipped' : body === part ? ' skipped part' : ' shared'), () => {
                    const p = program(prefix + body + '\nrender(o0)')
                    const live = unparse(p)
                    assert.match(live, /sin\(v\)/)
                    const text = save(p)
                    const reopened = program(text)
                    const enabled = program(text.replace('maybe(0)', 'maybe(1)'))
                    const value = findReturnPlan(enabled).value
                    const target = value.properties?.c ?? value
                    const inner = target.args.flatMap(arg => arg.args ?? []).find(arg => arg.type === 'Call')
                    assert.equal(inner.name, 'sin')
                    assert.equal(inner.args[0].value, 0.4)
                    assert.ok(text.includes(stmt), text)
                    assert.equal(unparse(reopened), text)
                    assert.deepEqual(reopened.compileDecisions, p.compileDecisions)
                    assert.equal(unparse(p), live)
                })
            }
        }
    }
    for (const call of ['map(0.5, vec2(0, CHILD), vec2(0, 1))', 'colorMix(rgb(1, CHILD, 0), rgb(0, 1, 0), 0.4)']) {
        const build = (child, body = 'return a') => program('search synth\nlet v = 0.4\nlet x = 0.3\nlet a = '
            + call.replace('CHILD', child) + '\n' + body + '\nrender(o0)')
        const signal = p => findReturnPlan(p).value.args[call.startsWith('map') ? 1 : 0].args[1]
        it('keeps partial inputs and comments for ' + call, () => {
            const p = build('snoise(v, x)')
            const text = unparse({ ...p, vars: p.vars.slice(1) })
            assert.match(text, /snoise\(0\.4, x\)/)
            assert.equal(unparse(program(text)), text)
            assert.match(save(p), /snoise\(0\.4, 0\.3\)/)
            const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['v'] })
            assert.match(visible, /snoise\(v, 0\.3\)/)
            const annotated = save(build('/* signal */ sin(/* inner */ v)'))
            for (const comment of ['/* signal */', '/* inner */']) assert.equal(annotated.split(comment).length, 2)
            assert.equal(unparse(program(annotated)), annotated)
        })
        it('respects scope, edits and rebindings for ' + call, () => {
            const live = build('sin(v)')
            live.vars[0].expr.value = 0.7
            assert.equal(signal(program(unparse(live))).args[0].value, 0.7)
            const nested = live.vars[2].expr.args[call.startsWith('map') ? 1 : 0].args[1]
            nested.args[0].name = 'edited'
            assert.match(save(live), /sin\(edited\)/)
            const shadow = build('sin(v)', 'if (true) { let a = 1\nreturn a }')
            assert.match(save(shadow), /sin\(v\)/)
            const rebound = program('search synth\nlet v = 0.7\nlet v = 0.4\nlet a = '
                + call.replace('CHILD', 'sin(v)') + '\nreturn a\nrender(o0)')
            const text = unparse({ ...rebound, vars: rebound.vars.filter((_, i) => i !== 1) })
            assert.equal(signal(program(text)).args[0].value, 0.4)
        })
        it('leaves deeper, malformed and conflicting calls unchanged in ' + call, () => {
            assert.match(save(build('sin(cos(v))')), /sin\(cos\(v\)\)/)
            const shared = build('sin(v)', 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")')
            signal(shared).args[0].value = 0.7
            assert.match(save(shared), /sin\(v\)/)
            for (const change of [
                child => { delete child.args[0] },
                child => { child.args[0].value = Infinity },
                child => { child.args[0]._varRef = 'other' },
                child => { child._varRef = 'other' },
                child => { child.kwargs = { x: 1 } },
                child => { child.name = 'cos' }
            ]) {
                const p = build('sin(v)')
                change(signal(p))
                assert.match(save(p), /sin\(v\)/)
            }
        })
    }
})

describe('whole literal vec2 ranges in retained map declarations', () => {
    const save = (p, names = ['a']) => unparse({ ...p, vars: p.vars.filter(v => names.includes(v.name)) })
    const ranges = 'let w = vec2(0, 2)\nlet x = vec2(-1, 1)\n'
    for (const inline of [false, true]) {
        const mode = inline ? 'property' : 'direct'
        const stmt = inline ? 'return { c: /* result */ a }' : 'return /* result */ a'
        const part = 'part p { if (true) { ' + stmt + ' } }\nmaybe(0) { use(p, _id: "first") }'
        const shared = part + '\nuse(p, _id: "last")'
        const build = (pair, body = stmt, defs = ranges, input = '0.5') => {
            const p = compile('search synth\n' + defs + 'let a = map(' + input + ', ' + pair + ')\n' + body + '\nrender(o0)')
            assert.deepEqual(p.diagnostics, [])
            return p
        }
        const read = p => {
            const value = findReturnPlan(p).value
            return (inline ? value.properties.c : value).args
        }
        for (const pair of ['w, vec2(0, 1)', 'vec2(0, 1), w', 'w, w', 'w, x']) {
            it('restores ' + pair + ' in a retained ' + mode + ' map', () => {
                for (const body of [stmt, 'maybe(0) { ' + stmt + ' }', part, shared]) {
                    const p = build(pair.replace('w', '/* range */ w'), body)
                    const live = unparse(p)
                    const saved = save(p)
                    const active = compile(saved.replace('maybe(0)', 'maybe(1)'))
                    assert.deepEqual(active.diagnostics, [])
                    const args = read(active)
                    assert.equal(args[0].value, 0.5)
                    for (const i of [1, 2]) {
                        const which = i === 1 ? pair[0] : pair.at(-1)
                        assert.equal(args[i].type, 'Call', saved)
                        assert.equal(args[i].name, 'vec2')
                        assert.deepEqual(args[i].args.map(v => v.value), which === 'w' ? [0, 2] : which === 'x' ? [-1, 1] : [0, 1])
                    }
                    for (const comment of ['/* range */', '/* result */']) assert.equal(saved.split(comment).length, 2)
                    assert.match(saved, inline ? /c:\s*a\b/ : /return a\b/)
                    const reopened = compile(saved)
                    assert.deepEqual(reopened.compileDecisions, p.compileDecisions)
                    assert.equal(unparse(reopened), saved)
                    assert.equal(unparse(p), live)
                }
            })
        }
        it('preserves visible ranges and edits in a retained ' + mode + ' map', () => {
            const p = build('w, x')
            assert.match(save(p, []), inline ? /c:\s*a\b/ : /return a\b/)
            const partial = save(p, ['a', 'w'])
            assert.match(partial, /map\(0.5, w, vec2\(-1, 1\)\)/)
            const edited = compile(partial.replace('vec2(0, 2)', 'vec2(0, 3)'))
            assert.equal(read(edited)[1].args[1].value, 3)
            const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['w', 'x'] })
            assert.match(visible, /map\(0.5, w, x\)/)
            const rebound = build('w, w', stmt, ranges + 'let w = vec2(3, 4)\n')
            const saved = unparse({ ...rebound, vars: rebound.vars.filter((_, i) => i !== 2) })
            assert.equal(read(compile(saved))[1].args[1].value, 4)
            const shadow = build('w, w', 'if (true) { let w = vec2(0, 9)\n' + stmt + ' }')
            assert.equal(read(compile(save(shadow)))[1].args[1].value, 2)
            p.vars.at(-1).expr.args[1].name = 'other'
            assert.match(save(p), /map\(0.5, other, x\)/)
        })
        it('preserves conflicting or malformed ranges in a retained ' + mode + ' map', () => {
            for (const change of [
                node => { delete node.args[1] },
                node => { node.args.length++ },
                node => { node.args[0].value = Infinity },
                node => { node.args[1].value = 3 },
                node => { node.args[0]._varRef = 'changed' },
                node => { node._varRef = 'other' },
                node => { node.kwargs = { x: 1 } },
                node => { node.name = 'vec3' }
            ]) {
                const p = build('w, w')
                change(read(p)[1])
                assert.match(save(p), /map\(0.5, w, w\)/)
            }
            const zero = build('w, vec2(0, 1)', stmt, 'let w = vec2(/* inner */ -0, 2)\n')
            const saved = save(zero)
            assert.ok(Object.is(read(compile(saved))[1].args[0].value, -0))
            assert.equal(saved.split('/* inner */').length, 2)
            const conflict = build('w, w', shared)
            read(conflict)[1].args[1].value = 7
            assert.match(save(conflict), /map\(0.5, w, w\)/)
            assert.ok(save(build('w, w', stmt, 'let v = 0.5\n' + ranges, 'v')).includes('map(0.5, vec2(0, 2), vec2(0, 2))'))
            assert.ok(save(build('w, w', stmt, 'let v = 0.5\n' + ranges, 'sin(v)')).includes('map(sin(0.5), vec2(0, 2), vec2(0, 2))'))
            for (const input of ['sin(cos(v))', 'midi(channel: 1)']) {
                assert.ok(save(build('w, w', stmt, 'let v = 0.5\n' + ranges, input)).includes('map(' + input + ', w, w)'))
            }
            for (const bound of ['v', 'sin(v)', 'sin(cos(v))']) {
                const defs = 'let v = 0.5\nlet w = vec2(0, ' + bound + ')\n'
                const text = save(build('w, w', stmt, defs))
                if (bound === 'v') assert.ok(text.includes('map(0.5, vec2(0, 0.5), vec2(0, 0.5))'), text)
                else if (bound === 'sin(v)') assert.ok(text.includes('map(0.5, vec2(0, sin(0.5)), vec2(0, sin(0.5)))'), text)
                else assert.match(text, /map\(0\.5, w, w\)/)
                const pair = 'w, vec2(0, ' + bound + ')'
                const saved = save(build(pair, stmt, 'let v = 0.5\n' + ranges))
                if (bound === 'v') assert.ok(saved.includes('map(0.5, vec2(0, 2), vec2(0, 0.5))'), saved)
                else if (bound === 'sin(v)') assert.ok(saved.includes('map(0.5, vec2(0, 2), vec2(0, sin(0.5)))'), saved)
                else assert.ok(saved.includes('map(0.5, ' + pair + ')'), saved)
            }
        })
    }
})

describe('retained return declarations with scalar inputs in removed ranges and endpoints', () => {
    const program = source => {
        const p = compile(source)
        assert.deepEqual(p.diagnostics, [])
        return p
    }
    const save = (p, ...names) => unparse({ ...p, vars: p.vars.filter(v => v.name === 'a' || names.includes(v.name)) })
    for (const [name, base, alias, offset] of [
        ['map', 'vec2(0, 1)', 'vec2(x, v)', 1],
        ['colorMix', 'rgb(0, 1, 0)', 'rgb(x, v, 0)', 0]
    ]) {
        const call = (l, r) => name === 'map' ? 'map(0.5, ' + l + ', ' + r + ')' : 'colorMix(' + l + ', ' + r + ', 0.4)'
        const build = (expr, body, w = alias) => program('search synth\nlet x = 0.8\nlet v = 0.4\nlet w = ' + w
            + '\nlet a = ' + expr + '\n' + body + '\nrender(o0)')
        const value = p => {
            const result = findReturnPlan(p).value
            return result.properties?.c ?? result
        }
        it('retains visible names and component comments in ' + name, () => {
            const expr = call('w', base)
            const p = build(expr, 'return a')
            const partial = save(p, 'x')
            assert.ok(partial.includes(alias.replace(/\bv\b/, '0.4')), partial)
            assert.equal(unparse(program(partial)), partial)
            assert.ok(save(p, 'w').includes(expr))
            const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['w'] })
            assert.ok(visible.includes(expr))
            const text = save(build(call('/* ref */ w', base), 'return a', alias.replace('x', '/* input */ x')))
            for (const comment of ['/* input */', '/* ref */']) assert.equal(text.split(comment).length, 2)
            assert.equal(unparse(program(text)), text)
        })
        it('preserves edits and ignores shadowed references in ' + name, () => {
            const expr = call('w', base)
            const p = build(expr, 'return a')
            p.vars[0].expr.value = 0.7
            assert.equal(value(program(unparse(p))).args[offset].args[0].value, 0.7)
            p.vars[2].expr.args[0].name = 'edited'
            assert.ok(save(p).includes(expr))
            const shadow = build(expr, 'if (true) { let a = 1\nreturn a }')
            assert.ok(save(shadow).includes(expr))
        })
        it('excludes malformed and conflicting removed ' + name + ' arguments', () => {
            const expr = call('w', base)
            for (const change of [
                node => { delete node.args[0] },
                node => { node.args[1].value = Infinity },
                node => { node.args[1]._varRef = 'other' },
                node => { node._varRef = 'other' },
                node => { node.kwargs = { x: 1 } },
                node => { node.name = 'other' }
            ]) {
                const p = build(expr, 'return a')
                change(value(p).args[offset])
                assert.ok(save(p).includes(expr))
            }
            const shared = build(expr, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")')
            value(shared).args[offset].args[0].value = 0.2
            assert.ok(save(shared).includes(expr))
        })
        it('restores a single scalar and checks adjacent literals in ' + name, () => {
            const expr = call('w', 'w')
            const mixed = offset ? 'vec2(-0, v)' : 'rgb(-0, v, 0)'
            const make = () => build(expr, 'return a', mixed)
            const text = save(make())
            const args = value(program(text)).args
            for (const i of [offset, offset + 1]) {
                assert.ok(Object.is(args[i].args[0].value, -0))
                assert.equal(args[i].args[1].value, 0.4)
            }
            assert.equal(unparse(program(text)), text)
            for (const change of [
                node => { node.args[0].value = 0.7 },
                node => { node.args[0]._varRef = 'x' },
                node => { node.args[1]._varRef = 'x' }
            ]) {
                const p = make()
                change(value(p).args[offset])
                assert.ok(save(p).includes(expr), save(p))
            }
            for (const child of ['sin(cos(v))', 'midi(channel: 1)']) {
                const w = mixed.replace(/\bv\b/, child)
                const p = build(expr, 'return a', w)
                assert.ok(save(p).includes(expr))
            }
        })
        for (const stmt of ['return a', 'return {c: a}']) {
            const part = 'part q { if (true) { ' + stmt + ' } }\nmaybe(0) { use(q, _id: "first") }'
            for (const [l, r] of [['w', base], [base, 'w'], ['w', 'w']]) {
                const expr = call(l, r)
                it(expr + ' saved with ' + stmt, () => {
                    for (const body of [stmt, 'maybe(0) { ' + stmt + ' }', part, part + '\nuse(q, _id: "last")']) {
                        const p = build(expr, body)
                        const live = unparse(p)
                        assert.ok(live.includes('let a = ' + expr))
                        const text = save(p)
                        const reopened = program(text)
                        const args = value(program(text.replace('maybe(0)', 'maybe(1)'))).args
                        for (const i of [0, 1]) {
                            if ([l, r][i] !== 'w') continue
                            const arg = args[i + offset]
                            assert.equal(arg.name, alias.split('(')[0], text)
                            assert.deepEqual(arg.args.map(a => a.value), offset ? [0.8, 0.4] : [0.8, 0.4, 0])
                        }
                        assert.ok(text.includes(stmt))
                        assert.equal(unparse(reopened), text)
                        assert.deepEqual(reopened.compileDecisions, p.compileDecisions)
                        assert.equal(unparse(p), live)
                    }
                })
            }
        }
    }
})

describe('named numeric signals in whole ranges and endpoints of retained returns', () => {
    const save = (p, names = ['a']) => unparse({ ...p, vars: p.vars.filter(v => names.includes(v.name)) })
    const prefix = 'search synth\nlet v = 0.4\nlet x = 0.7\n'
    for (const inline of [false, true]) {
        const mode = inline ? 'property' : 'direct'
        const stmt = inline ? 'return { c: /* result */ a }' : 'return /* result */ a'
        const part = 'part p { if (true) { ' + stmt + ' } }\nmaybe(0) { use(p, _id: "first") }'
        const shared = part + '\nuse(p, _id: "last")'
        for (const map of [true, false]) {
            const name = map ? 'map' : 'colorMix'
            const bound = signal => map ? 'vec2(0, ' + signal + ')' : 'rgb(1, ' + signal + ', 0)'
            const call = (left, right) => map ? 'map(0.5, ' + left + ', ' + right + ')' : 'colorMix(' + left + ', ' + right + ', 0.4)'
            const literal = map ? 'vec2(0, 1)' : 'rgb(0, 1, 0)'
            const build = (signal, body = stmt, left = 'w', right = literal, component = 's', extra = '') => {
                const p = compile(prefix + 'let s = ' + signal + '\nlet w = ' + bound(component) + '\n' + extra
                    + 'let a = ' + call(left, right) + '\n' + body + '\nrender(o0)')
                assert.deepEqual(p.diagnostics, [])
                return p
            }
            const read = (p, side = 0) => {
                const value = findReturnPlan(p).value
                return (inline ? value.properties.c : value).args[side + (map ? 1 : 0)]
            }
            for (const signal of ['sin(v)', 'snoise(1, v)', 'max(x, v)', 'cos(0.4)']) {
                it('restores ' + signal + ' inside a ' + mode + ' ' + name + ' operand', () => {
                    for (const body of [stmt, 'maybe(0) { ' + stmt + ' }', part, shared]) {
                        const p = build(signal, body, '/* range */ w', literal, '/* signal */ s')
                        const live = unparse(p)
                        const saved = save(p)
                        const active = compile(saved.replace('maybe(0)', 'maybe(1)'))
                        assert.deepEqual(active.diagnostics, [])
                        const child = read(active)
                        assert.equal(child.type, 'Call', saved)
                        assert.equal(child.name, map ? 'vec2' : 'rgb')
                        assert.equal(child.args[1].name, signal.split('(')[0])
                        assert.equal(child.args[1].args.at(-1).value, 0.4)
                        for (const comment of ['/* range */', '/* signal */', '/* result */']) assert.equal(saved.split(comment).length, 2)
                        assert.match(saved, inline ? /c:\s*a\b/ : /return a\b/)
                        const reopened = compile(saved)
                        assert.deepEqual(reopened.compileDecisions, p.compileDecisions)
                        assert.equal(unparse(reopened), saved)
                        assert.equal(unparse(p), live)
                    }
                })
            }
            it('keeps the correct visible declarations and edits for a ' + mode + ' ' + name, () => {
                const p = build('sin(v)', stmt, literal, 'w')
                assert.match(save(p, ['v', 's', 'a']), map ? /vec2\(0, s\)/ : /rgb\(1, s, 0\)/)
                const partial = save(p, ['v', 'a'])
                assert.equal(read(compile(partial.replace('v = 0.4', 'v = 0.6')), 1).args[1].args[0].value, 0.6)
                assert.ok(save(p, ['v', 's', 'w', 'a']).includes(call(literal, 'w')))
                assert.match(save(p, []), inline ? /c:\s*a\b/ : /return a\b/)
                const rebound = build('sin(v)', stmt, 'w', literal, 's', 'let s = cos(x)\n')
                const saved = unparse({ ...rebound, vars: rebound.vars.filter((_, i) => i >= 4) })
                assert.equal(read(compile(saved)).args[1].name, 'sin')
                const local = build('sin(v)', 'if (true) { let w = ' + literal + '\n' + stmt + ' }')
                assert.equal(read(compile(save(local))).args[1].args[0].value, 0.4)
                p.vars.at(-1).expr.args[map ? 2 : 1].name = 'edited'
                assert.ok(save(p).includes(call(literal, 'edited')))
            })
            it('matches a single named signal by position in a ' + mode + ' ' + name, () => {
                const declaration = map ? 'vec2(s, 1)' : 'rgb(1, 0, s)'
                const defs = 'let w = ' + declaration + '\n'
                const p = build('snoise(x, v)', stmt, 'w', literal, 's', defs)
                const child = read(compile(save(p, ['a', 'v']))).args[map ? 0 : 2]
                assert.equal(child.name, 'snoise')
                assert.equal(child.args[0].value, 0.7)
                assert.equal(child.args[1]._varRef, 'v')
                const other = build('sin(v)', stmt, 'w', literal, 's', 'let w = ' + (map ? 'vec2(s, s)' : 'rgb(s, s, 0)') + '\n')
                const savedOther = save(other)
                assert.ok(savedOther.includes(call(map ? 'vec2(sin(0.4), sin(0.4))' : 'rgb(sin(0.4), sin(0.4), 0)', literal)), savedOther)
                assert.equal(unparse(compile(savedOther)), savedOther)
            })
            it('rejects conflicts and unsupported inputs for a ' + mode + ' ' + name, () => {
                const stale = build('sin(v)')
                read(stale).args[0].value = 0.2
                assert.ok(save(stale).includes(call('w', literal)))
                const conflict = build('sin(v)', shared)
                read(conflict).args[1].args[0].value = 0.9
                assert.ok(save(conflict).includes(call('w', literal)))
                for (const change of [
                    node => { delete node.args[0] },
                    node => { node.args[0].value = Infinity },
                    node => { node.args[0]._varRef = 'other' },
                    node => { node._varRef = 'other' },
                    node => { node.kwargs = { x: 1 } },
                    node => { node.name = 'cos' }
                ]) {
                    const p = build('sin(v)')
                    change(read(p).args[1])
                    assert.ok(save(p).includes(call('w', literal)))
                }
                for (const signal of ['sin(cos(v))', 'snoise(x: v)', 'sin(midi(channel: 1))']) {
                    assert.ok(save(build(signal)).includes(call('w', literal)))
                }
                const dependent = save(build('sin(v)', stmt, 'w', literal, 'sin(s)'))
                assert.ok(dependent.includes(call(map ? bound('sin(sin(0.4))') : 'w', literal)), dependent)
            })
        }
    }
})

describe('retained return declarations with scalar amounts alongside removed literal ranges and endpoints', () => {
    const program = source => {
        const p = compile(source)
        assert.deepEqual(p.diagnostics, [])
        return p
    }
    const save = (p, ...names) => unparse({ ...p, vars: p.vars.filter(v => v.name === 'a' || names.includes(v.name)) })
    for (const [name, base, alias, offset] of [
        ['map', 'vec2(0, 1)', 'vec2(0, 2)', 1],
        ['colorMix', 'rgb(0, 1, 0)', 'rgb(1, 0.2, 0)', 0]
    ]) {
        const call = (l, r) => name === 'map' ? 'map(v, ' + l + ', ' + r + ')' : 'colorMix(' + l + ', ' + r + ', v)'
        const build = (expr, body, w = alias) => program('search synth\nlet v = 0.4\nlet w = ' + w
            + '\nlet a = ' + expr + '\n' + body + '\nrender(o0)')
        const value = p => {
            const result = findReturnPlan(p).value
            return result.properties?.c ?? result
        }
        it('retains each visible name independently in ' + name, () => {
            const expr = call('w', base)
            const p = build(expr, 'return a')
            const resolved = expr.replace('v, ', '0.4, ').replace(', v)', ', 0.4)')
            assert.ok(save(p, 'w').includes(resolved))
            assert.ok(save(p, 'v').includes(call(alias, base)))
            const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['w', 'v'] })
            assert.ok(visible.includes(expr))
            assert.equal(unparse(program(save(p, 'w'))), save(p, 'w'))
            assert.equal(unparse(program(save(p, 'v'))), save(p, 'v'))
        })
        it('respects rebinding, scope, comments and edits in ' + name, () => {
            const expr = call('w', base)
            const live = build(expr, 'return a')
            live.vars[0].expr.value = 0.7
            assert.equal(value(program(unparse(live))).args[offset ? 0 : 2].value, 0.7)
            const shadow = build(expr, 'if (true) { let a = 1\nreturn a }')
            assert.ok(save(shadow).includes(expr))
            const rebound = program('search synth\nlet v = 0.1\nlet v = 0.4\nlet w = ' + alias
                + '\nlet a = ' + expr + '\nreturn a\nrender(o0)')
            const text = unparse({ ...rebound, vars: [rebound.vars[0], rebound.vars[3]] })
            assert.equal(value(program(text)).args[offset ? 0 : 2].value, 0.4)
            const annotated = save(build(call('/* ref */ w', base).replace(/\bv\b/, '/* amount */ v'), 'return a'))
            for (const comment of ['/* ref */', '/* amount */']) assert.equal(annotated.split(comment).length, 2)
            assert.equal(unparse(program(annotated)), annotated)
        })
        it('does not replace malformed, changed or conflicting inputs in ' + name, () => {
            const expr = call('w', base)
            for (const change of [
                arg => { arg.value = Infinity },
                arg => { arg._varRef = 'other' },
                arg => { delete arg._varRef }
            ]) {
                const p = build(expr, 'return a')
                change(value(p).args[offset ? 0 : 2])
                assert.ok(save(p).includes(expr))
            }
            const p = build(expr, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")')
            value(p).args[offset ? 0 : 2].value = 0.9
            assert.ok(save(p).includes(expr))
        })
        it('keeps unresolved non-literal aliases and complex amounts unchanged in ' + name, () => {
            const expr = call('w', base)
            const dependent = offset ? 'vec2(0, sin(v))' : 'rgb(1, sin(v), 0)'
            const restored = save(build(expr, 'return a', dependent))
            assert.ok(restored.includes(call(dependent.replace(/\bv\b/, '0.4'), base).replace(/\bv\b/, '0.4')), restored)
            assert.equal(unparse(program(restored)), restored)
            assert.ok(save(build(expr, 'return a', dependent.replace('sin(v)', 'sin(cos(v))'))).includes(expr))
            for (const amount of ['midi(channel: 1)', 'sin(cos(v))']) {
                const source = expr.replace(/\bv\b/, amount)
                assert.ok(save(build(source, 'return a')).includes(source))
            }
            const edited = build(expr, 'return a')
            edited.vars[2].expr.args[offset ? 0 : 2].name = 'renamed'
            assert.ok(save(edited).includes(expr.replace(/\bv\b/, 'renamed')))
        })
        for (const stmt of ['return a', 'return {c: a}']) {
            const part = 'part q { if (true) { ' + stmt + ' } }\nmaybe(0) { use(q, _id: "first") }'
            for (const [l, r] of [['w', base], [base, 'w'], ['w', 'w']]) {
                const expr = call(l, r)
                it(expr + ' saved with ' + stmt, () => {
                    for (const body of [stmt, 'maybe(0) { ' + stmt + ' }', part, part + '\nuse(q, _id: "last")']) {
                        const p = build(expr, body)
                        const live = unparse(p)
                        assert.ok(live.includes('let a = ' + expr))
                        const text = save(p)
                        const reopened = program(text)
                        const args = value(program(text.replace('maybe(0)', 'maybe(1)'))).args
                        assert.equal(args[offset ? 0 : 2].value, 0.4, text)
                        for (const i of [0, 1]) {
                            if ([l, r][i] !== 'w') continue
                            const arg = args[i + offset]
                            assert.equal(arg.name, alias.split('(')[0], text)
                            assert.deepEqual(arg.args.map(a => a.value), offset ? [0, 2] : [1, 0.2, 0])
                        }
                        assert.ok(text.includes(stmt))
                        assert.equal(unparse(reopened), text)
                        assert.deepEqual(reopened.compileDecisions, p.compileDecisions)
                        assert.equal(unparse(p), live)
                    }
                })
            }
        }
    }
})

describe('retained named signal with whole ranges and endpoints', () => {
    const save = (p, keep = ['a']) => unparse({ ...p, vars: p.vars.filter(v => keep.includes(v.name)) })
    for (const property of [false, true]) {
        const stmt = property ? 'return { c: /* value */ a }' : 'return /* value */ a'
        const part = 'part p { if (true) { ' + stmt + ' } }\nmaybe(0) { use(p, _id: "first") }'
        const shared = part + '\nuse(p, _id: "last")'
        for (const map of [true, false]) {
            const mode = (property ? 'property ' : 'direct ') + (map ? 'map' : 'colorMix')
            const index = map ? 0 : 2
            const side = map ? 1 : 0
            const whole = map ? 'vec2(0, 2)' : 'rgb(1, 0.2, 0)'
            const other = map ? 'vec2(0, 1)' : 'rgb(0, 1, 0)'
            const call = (s, w, r = other) => map ? 'map(' + s + ', ' + w + ', ' + r + ')' : 'colorMix(' + w + ', ' + r + ', ' + s + ')'
            const build = (signal, expr = call('s', 'w'), body = stmt, bound = whole, right = other) => {
                const p = compile('search synth\nlet v = 0.4\nlet x = 0.7\nlet s = ' + signal + '\nlet w = ' + bound
                    + '\nlet r = ' + right + '\nlet a = ' + expr + '\n' + body + '\nrender(o0)')
                assert.deepEqual(p.diagnostics, [])
                return p
            }
            const read = p => {
                const value = findReturnPlan(p).value
                return (property ? value.properties.c : value).args
            }
            for (const signal of ['sin(v)', 'snoise(x, v)', 'max(v, 0.4)', 'cos(0.4)']) {
                it('restores ' + signal + ' and the literal operands in ' + mode, () => {
                    for (const body of [stmt, 'maybe(0) { ' + stmt + ' }', part, shared]) {
                        const p = build(signal, call('/* signal */ s', '/* bound */ w'), body)
                        const original = unparse(p)
                        const saved = save(p)
                        const active = compile(saved.replace('maybe(0)', 'maybe(1)'))
                        assert.deepEqual(active.diagnostics, [])
                        const args = read(active)
                        assert.equal(args[index].type, 'Call', saved)
                        assert.equal(args[index].name, signal.split('(')[0])
                        assert.equal(args[index].args.at(-1).value, 0.4)
                        assert.equal(args[side].type, 'Call')
                        assert.equal(args[side].name, map ? 'vec2' : 'rgb')
                        assert.equal(args[side].args[1].value, map ? 2 : 0.2)
                        for (const tag of ['/* value */', '/* signal */', '/* bound */']) assert.equal(saved.split(tag).length, 2)
                        const reopened = compile(saved)
                        assert.deepEqual(reopened.compileDecisions, p.compileDecisions)
                        assert.equal(unparse(reopened), saved)
                        assert.equal(unparse(p), original)
                    }
                })
            }
            it('preserves partial dependencies, shadowing and live edits in ' + mode, () => {
                const p = build('snoise(x, v)', call('s', 'w', 'r'))
                assert.ok(save(p).includes(call('snoise(0.7, 0.4)', whole)))
                assert.ok(save(p, ['v', 'a', 'w']).includes(call('snoise(0.7, v)', 'w')))
                assert.ok(save(p, ['s', 'a', 'r', 'v', 'x']).includes(call('s', whole, 'r')))
                assert.ok(save(p, ['a', 'w', 'r']).includes(call('snoise(0.7, 0.4)', 'w', 'r')))
                assert.match(save(p, []), property ? /c:\s*a\b/ : /return a\b/)
                const edited = compile(save(p, ['v', 'a']).replace('v = 0.4', 'v = 0.6'))
                assert.equal(read(edited)[index].args[1].value, 0.6)
                const shadow = build('sin(v)', call('s', other, 'w'), 'if (true) { let s = cos(x)\n' + stmt + ' }')
                assert.ok(save(shadow).includes(call('sin(0.4)', other, whole)))
                const rebound = build('sin(v)', call('s', 'w') + '\nlet s = cos(x)\nlet w = ' + other)
                const saved = unparse({ ...rebound, vars: rebound.vars.slice(-3) })
                assert.ok(saved.includes(call('sin(0.4)', whole)))
                p.vars.at(-1).expr.args[index].name = 'edited'
                assert.ok(save(p).includes(call('edited', 'w', 'r')))
            })
            it('restores scalar components with a named signal in ' + mode, () => {
                const bound = map ? 'vec2(0, x)' : 'rgb(1, x, 0)'
                const literal = map ? 'vec2(0, 0.7)' : 'rgb(1, 0.7, 0)'
                for (const body of [stmt, 'maybe(0) { ' + stmt + ' }', part, shared]) {
                    const p = build('sin(v)', call('/* input */ s', '/* bound */ w'), body, bound)
                    const live = unparse(p)
                    const saved = save(p)
                    const active = compile(saved.replace('maybe(0)', 'maybe(1)'))
                    assert.deepEqual(active.diagnostics, [])
                    const args = read(active)
                    assert.equal(args[index].type, 'Call', saved)
                    assert.equal(args[index].name, 'sin')
                    assert.equal(args[index].args[0].value, 0.4)
                    assert.equal(args[side].type, 'Call')
                    assert.equal(args[side].args[1].value, 0.7)
                    for (const tag of ['/* input */', '/* bound */', '/* value */']) assert.equal(saved.split(tag).length, 2)
                    const reopened = compile(saved)
                    assert.deepEqual(reopened.compileDecisions, p.compileDecisions)
                    assert.equal(unparse(reopened), saved)
                    assert.equal(unparse(p), live)
                }
                const p = build('snoise(v, 1)', call('s', 'r', 'w'), stmt, bound)
                assert.ok(save(p, ['a', 'v', 'x']).includes(call('snoise(v, 1)', other, bound)))
                assert.ok(save(p, ['v', 's', 'r', 'a']).includes(call('s', 'r', literal)))
                assert.ok(save(p, ['w', 'x', 'a']).includes(call('snoise(0.4, 1)', other, 'w')))
                assert.match(save(p, []), property ? /c:\s*a\b/ : /return a\b/)
                const local = build('cos(0.5)', call('s', 'w'), 'if (true) { let x = 0.2\n' + stmt + ' }', bound)
                assert.ok(save(local).includes(call('cos(0.5)', literal)))
                const both = build('sin(v)', call('s', 'w', 'w'), stmt, bound)
                assert.ok(save(both).includes(call('sin(0.4)', literal, literal)))
                const mixed = build('sin(v)', call('s', 'w'), stmt, map ? 'vec2(v, 2)' : 'rgb(v, 0.2, 0)')
                assert.ok(save(mixed).includes(call('sin(0.4)', map ? 'vec2(0.4, 2)' : 'rgb(0.4, 0.2, 0)')))
                const rebound = build('sin(v)', call('s', 'w') + '\nlet x = 0.2', stmt, bound)
                assert.ok(unparse({ ...rebound, vars: rebound.vars.slice(-2) }).includes(call('sin(0.4)', literal)))
                p.vars.at(-1).expr.args[side + 1].name = 'edited'
                assert.ok(save(p).includes(call('s', 'r', 'edited')))
            })
            it('preserves unsupported or conflicting signal and component pairs in ' + mode, () => {
                const bound = map ? 'vec2(0, x)' : 'rgb(1, x, 0)'
                for (const change of [
                    arg => { arg._varRef = 'other' },
                    arg => { arg.value = Infinity },
                    arg => { arg.type = 'Boolean' }
                ]) {
                    const p = build('sin(v)', call('s', 'w'), stmt, bound)
                    change(read(p)[side].args[1])
                    assert.ok(save(p).includes(call('s', 'w')))
                }
                const conflict = build('sin(v)', call('s', 'w'), shared, bound)
                read(conflict)[side].args[1].value = 0.2
                assert.ok(save(conflict).includes(call('s', 'w')))
                for (const [component, expected] of [['sin(x)', 'sin(0.7)'], ['s', 'sin(0.4)']]) {
                    const saved = save(build('sin(v)', call('s', 'w'), stmt, bound.replace('x', component)))
                    assert.ok(saved.includes(call('sin(0.4)', bound.replace('x', expected))), saved)
                    assert.equal(unparse(compile(saved)), saved)
                }
                for (const component of ['sin(cos(x))', 'midi(channel: 1)']) {
                    const operand = bound.replace('x', component)
                    assert.ok(save(build('sin(v)', call('s', 'w'), stmt, operand)).includes(call('s', 'w')))
                }
                for (const signal of ['sin(cos(v))', 'sin(midi(channel: 1))']) {
                    assert.ok(save(build(signal, call('s', 'w'), stmt, bound)).includes(call('s', 'w')))
                }
            })
            const operand = value => map ? 'vec2(0, ' + value + ')' : 'rgb(1, ' + value + ', 0)'
            const pair = (a, b) => map ? 'vec2(' + a + ', ' + b + ')' : 'rgb(' + a + ', ' + b + ', 0)'
            const named = (amount, expr, body = stmt, signal = 'sin(v)', left = pair('x', '1'), right = pair('t', '0')) =>
                build(signal + '\nlet t = cos(x)\nlet u = ' + amount, expr, body, left, right)
            for (const [amount, component] of [
                ['cos(s)', 'sin(s)'], ['snoise(x, s)', 'max(s, x)'],
                ['max(s, s)', 'snoise(x, s)'], ['sin(s)', 'max(s, s)']
            ]) {
                it('restores the same signal in ' + amount + ' and ' + component + ' in ' + mode, () => {
                    for (const [signal, literal] of [['sin(v)', 'sin(0.4)'], ['snoise(v, x)', 'snoise(0.4, 0.7)']]) {
                        const expand = text => text.replace(/\bx\b/g, '0.7').replace(/\bs\b/g, literal)
                        for (const reverse of [false, true]) {
                            const order = (value, c) => reverse ? call(value, other, pair('0', c)) : call(value, pair('0', c))
                            const expr = order(amount, component)
                            const p = build(signal, expr)
                            const saved = save(p)
                            const q = compile(saved)
                            assert.deepEqual(q.diagnostics, [])
                            const args = read(q)
                            const nested = args[side + Number(reverse)].args[1]
                            assert.equal(nested.args.at(-1).type, component === 'max(s, x)' ? 'Number' : 'Call', saved)
                            assert.ok(saved.includes(order(expand(amount), expand(component))), saved)
                            assert.equal(unparse(q), saved)
                            assert.ok(unparse(p).includes(expr))
                            assert.ok(save(p, ['s', 'x', 'v', 'a']).includes(expr))
                        }
                    }
                })
            }
            it('preserves both references through edits, comments and shared uses in ' + mode, () => {
                const expr = call('cos(s)', pair('0', 'sin(s)'))
                const p = build('sin(v)', expr)
                const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['s'] })
                assert.ok(visible.includes(expr), visible)
                const partial = save(p, ['v', 'a'])
                const edited = compile(partial.replace('v = 0.4', 'v = 0.8'))
                const args = read(edited)
                assert.equal(args[index].args[0].args[0].value, 0.8)
                assert.equal(args[side].args[1].args[0].args[0].value, 0.8)
                const rebound = build('sin(v)', expr + '\nlet s = cos(1)')
                const restored = unparse({ ...rebound, vars: rebound.vars.slice(-2) })
                assert.ok(restored.includes(call('cos(sin(0.4))', pair('0', 'sin(sin(0.4))'))), restored)
                for (const body of [part, shared, 'maybe(0) { ' + stmt + ' }', 'if (true) { let s = cos(1)\n' + stmt + ' }']) {
                    const original = build('sin(v)', call('cos(/* amount */ s)', pair('0', 'sin(/* component */ s)')), body)
                    const text = save(original)
                    for (const tag of ['/* amount */', '/* component */', '/* value */']) assert.equal(text.split(tag).length, 2, text)
                    const reopened = compile(text)
                    assert.deepEqual(reopened.diagnostics, [])
                    assert.deepEqual(reopened.compileDecisions, original.compileDecisions)
                    assert.equal(unparse(reopened), text)
                    const active = compile(text.replace('maybe(0)', 'maybe(1)'))
                    assert.deepEqual(active.diagnostics, [])
                    assert.equal(read(active)[index].args[0].args[0].value, 0.4)
                    assert.equal(read(active)[side].args[1].args[0].args[0].value, 0.4)
                }
                const conflict = build('sin(v)', expr, shared)
                read(conflict)[side].args[1].args[0].args[0].value = 0.1
                assert.ok(save(conflict).includes(expr))
            })
            it('keeps unrelated and inconsistent inline signal inputs intact in ' + mode, () => {
                const expr = call('cos(s)', pair('0', 'sin(s)'))
                for (const change of [
                    a => { a[side].args[1].args[0]._varRef = 't' },
                    a => { a[index].args[0].args[0].value = 0.75 },
                    a => { a[side].args[1].args[0].args[0].value = Infinity },
                    a => { delete a[index].args[0] }
                ]) {
                    const p = build('sin(v)', expr)
                    change(read(p))
                    assert.ok(save(p).includes(expr))
                }
                for (const unsupported of [
                    call('cos(t)', pair('0', 'sin(s)')),
                    call('max(t, s)', pair('0', 'sin(s)')),
                    call('cos(s)', pair('0', 'max(s, t)')),
                    call('cos(s)', pair('cos(s)', 'sin(s)')),
                    call('cos(s)', pair('sin(x)', 'cos(s)')),
                    call('cos(s)', pair('sin(s)', '1'), pair('sin(0.4)', '1')),
                    call('cos(s)', pair('0', 'sin(s)'), pair('cos(s)', '1')),
                    call('cos(s)', pair('0', 'snoise(x: s)')),
                    call('cos(s)', pair('0', 'sin(cos(s))')),
                    call('u', pair('0', 'sin(s)'))
                ]) assert.ok(save(named('cos(s)', unsupported)).includes(unsupported))
            })
            it('restores the shared first component without accepting unrelated aliases in ' + mode, () => {
                for (const [amount, expanded] of [['cos(s)', 'cos(sin(0.4))'], ['snoise(x, s)', 'snoise(0.7, sin(0.4))']]) {
                    const expr = call(amount, pair('cos(s)', '1'))
                    const p = build('sin(v)\nlet t = cos(x)', expr)
                    const text = save(p)
                    assert.ok(text.includes(call(expanded, pair('cos(sin(0.4))', '1'))), text)
                    const q = compile(text)
                    assert.deepEqual(q.diagnostics, [])
                    assert.equal(unparse(q), text)
                    const otherInput = call(amount, pair('cos(t)', '1'))
                    assert.ok(save(build('sin(v)\nlet t = cos(x)', otherInput)).includes(otherInput))
                    assert.ok(save(build('sin(v)\nlet t = sin(v)', otherInput)).includes(otherInput))
                    const namedInput = call('u', pair('cos(s)', '1'))
                    assert.ok(save(named(amount, namedInput)).includes(namedInput))
                }
            })
            for (const namedInput of [false, true]) {
                const kind = namedInput ? 'named' : 'inline'
                const amount = value => namedInput ? 'u' : value
                const make = (value, expr, body = stmt, signal = 'sin(v)') => namedInput
                    ? named(value, expr, body, signal)
                    : build(signal + '\nlet t = cos(x)', expr, body)
                for (const [component, pos] of [
                    ['cos(s)', 0], ['snoise(s, x)', 0], ['snoise(x, s)', 1],
                    ['max(s, t)', 0], ['max(t, s)', 1], ['max(s, s)', 0], ['snoise(t, s, t)', 1]
                ]) {
                    for (const [signal, literal] of [['sin(v)', 'sin(0.4)'], ['snoise(v, x)', 'snoise(0.4, 0.7)']]) {
                        it('restores component ' + component + ' using ' + signal + ' with ' + kind + ' amount in ' + mode, () => {
                            const expanded = component.replace(/\bx\b/g, '0.7').replace(/\bt\b/g, 'cos(0.7)').replace(/\bs\b/g, literal)
                            const visible = component.replace(/\bt\b/g, 'cos(x)').replace(/\bs\b/g, signal)
                            const plain = map ? 'vec2(1, 2)' : 'rgb(1, 0, 0)'
                            for (const [value, resolved] of [
                                ['sin(x)', 'sin(0.7)'], ['cos(v)', 'cos(0.4)'], ['cos(x)', 'cos(0.7)'],
                                ['snoise(v, x)', 'snoise(0.4, 0.7)'], ['sin(1)', 'sin(1)']
                            ]) {
                                for (const reverse of [false, true]) {
                                    const order = (u, c) => reverse
                                        ? call(u, plain, map ? pair('1', c) : 'rgb(0, 0, ' + c + ')')
                                        : call(u, pair(c, map ? '1' : '0'), plain)
                                    const expr = order(amount(value), component)
                                    const original = make(value, expr, stmt, signal)
                                    const saved = save(original)
                                    const reopened = compile(saved)
                                    assert.deepEqual(reopened.diagnostics, [])
                                    const args = read(reopened)
                                    assert.equal(args[index].type, 'Call', saved)
                                    const operandArgs = args[side + Number(reverse)].args
                                    assert.equal(operandArgs.at(reverse ? -1 : 0).args[pos].type, 'Call', saved)
                                    assert.ok(saved.includes(order(resolved, expanded)), saved)
                                    assert.equal(unparse(reopened), saved)
                                    assert.ok(unparse(original).includes(expr))
                                    assert.ok(save(original, ['v', 'x', 's', 't', 'a']).includes(order(value, component)))
                                    assert.ok(save(original, ['v', 'x', 'u', 'a']).includes(order(amount(value), visible)))
                                }
                            }
                        })
                    }
                }
                const input = amount('cos(x)')
                it('preserves scope, comments and edits with ' + kind + ' amount in ' + mode, () => {
                    const expr = call(input, pair('snoise(x, s)', '1'))
                    const p = make('cos(x)', expr)
                    const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['s', 'u'] })
                    assert.ok(visible.includes(call(amount('cos(0.7)'), pair('snoise(0.7, s)', '1'))), visible)
                    const mixed = make('cos(x)', call(input, pair('0', 'max(t, s)')))
                    const vars = mixed.vars.filter(v => v.name === 't' || v.name === 'a')
                    const scoped = unparse({ ...mixed, vars }, {}, { visibleLets: new Set(['x']) })
                    assert.ok(scoped.includes(call('cos(x)', pair('0', 'max(t, sin(0.4))'))), scoped)
                    const restored = compile(scoped.replace('search synth', 'search synth\nlet x = 0.8'))
                    assert.deepEqual(restored.diagnostics, [])
                    const operands = read(restored)[side].args[1].args
                    assert.equal(operands[0].args[0].value, 0.8)
                    assert.equal(operands[1].args[0].value, 0.4)
                    const partial = save(p, ['x', 'v', 'a'])
                    assert.ok(partial.includes(call('cos(x)', pair('snoise(x, sin(v))', '1'))), partial)
                    const edited = compile(partial.replace('x = 0.7', 'x = 0.6').replace('v = 0.4', 'v = 0.9'))
                    assert.equal(read(edited)[index].args[0].value, 0.6)
                    const args = read(edited)[side].args[0].args
                    assert.equal(args[0].value, 0.6)
                    assert.equal(args[1].args[0].value, 0.9)
                    const rebound = make('cos(x)', expr + '\nlet s = cos(x)\nlet x = 1\nlet u = sin(1)')
                    const saved = unparse({ ...rebound, vars: rebound.vars.slice(-4) })
                    assert.ok(saved.includes(call('cos(0.7)', pair('snoise(0.7, sin(0.4))', '1'))), saved)
                    for (const body of [part, shared, 'maybe(0) { ' + stmt + ' }', 'if (true) { let s = sin(1)\n' + stmt + ' }']) {
                        const original = make('cos(x)', call('/* amount */ ' + input, pair('/* first */ cos(/* input */ s)', '1')), body)
                        const text = save(original)
                        for (const tag of ['/* first */', '/* input */', '/* amount */', '/* value */']) {
                            assert.equal(text.split(tag).length, 2, text)
                        }
                        const reopened = compile(text)
                        assert.deepEqual(reopened.compileDecisions, original.compileDecisions)
                        assert.equal(unparse(reopened), text)
                        const active = compile(text.replace('maybe(0)', 'maybe(1)'))
                        assert.deepEqual(active.diagnostics, [])
                        assert.equal(read(active)[side].args[0].args[0].args[0].value, 0.4)
                    }
                    p.vars.at(-1).expr.args[side].args[0].args[1].name = 'edited'
                    assert.ok(save(p).includes(call(input, pair('snoise(x, edited)', '1'))))
                })
                it('preserves conflicting and unsupported components with ' + kind + ' amount in ' + mode, () => {
                    const expr = call(input, pair('cos(s)', '1'))
                    for (const mutate of [
                        a => { a[index]._varRef = 'other' },
                        a => { a[side].args[0].args[0]._varRef = 'other' },
                        a => { delete a[side].args[0].args[0] },
                        a => { a[side].args[0].args[0].name = 'cos' },
                        a => { a[side].args[0].args[0].args[0].value = Infinity },
                        a => { a[side].args[0].args[0].args[0].value = 0.6 },
                        a => { a[side].args[0].args[0].kwargs = { x: 1 } },
                        a => { delete a[side + 1].args[0] }
                    ]) {
                        const original = make('cos(x)', expr, shared)
                        mutate(read(original))
                        assert.ok(save(original).includes(expr))
                    }
                    const both = call(input, pair('cos(s)', '1'), pair('1', 'sin(s)'))
                    assert.ok(save(make('cos(x)', both)).includes(both))
                    const same = call(input, pair('cos(s)', 'sin(s)'))
                    assert.ok(save(make('cos(x)', same)).includes(same))
                    for (const mixed of [
                        call(input, pair('sin(x)', 'cos(s)')),
                        call(input, pair('cos(s)', '1'), pair('sin(0.4)', '1'))
                    ]) assert.ok(save(make('cos(x)', mixed)).includes(mixed))
                    for (const signal of ['sin(cos(v))', 'midi(channel: 1)']) assert.ok(save(make('cos(x)', expr, stmt, signal)).includes(expr))
                    for (const component of ['sin(cos(s))', 'snoise(x: s)']) {
                        const unsupported = call(input, pair(component, '1'))
                        assert.ok(save(make('cos(x)', unsupported)).includes(unsupported))
                    }
                })
            }
            for (const amount of ['cos(s)', 'snoise(s, x)', 'snoise(x, s)', 'max(s, t)', 'max(t, s)', 'max(s, s)', 'snoise(t, s, t)']) {
                for (const [signal, literal] of [['sin(v)', 'sin(0.4)'], ['snoise(v, x)', 'snoise(0.4, 0.7)']]) {
                    it('restores named ' + amount + ' using ' + signal + ' with whole operands in ' + mode, () => {
                        const expanded = amount.replace(/\bx\b/g, '0.7').replace(/\bt\b/g, 'cos(0.7)').replace(/\bs\b/g, literal)
                        for (const [l, r] of [['w', 'r'], ['w', pair('t', '0')], [pair('x', '1'), 'r']]) {
                            for (const reverse of [false, true]) {
                                const order = (u, a, b) => reverse ? call(u, b, a) : call(u, a, b)
                                const expr = order('u', l, r)
                                const original = named(amount, expr, stmt, signal)
                                const saved = save(original)
                                const reopened = compile(saved)
                                assert.deepEqual(reopened.diagnostics, [])
                                assert.equal(read(reopened)[index].type, 'Call', saved)
                                assert.ok(saved.includes(order(expanded, pair('0.7', '1'), pair('cos(0.7)', '0'))), saved)
                                assert.equal(unparse(reopened), saved)
                                assert.ok(unparse(original).includes(expr))
                                assert.ok(save(original, ['v', 'x', 's', 't', 'a']).includes(order(amount, pair('x', '1'), pair('t', '0'))))
                                assert.ok(save(original, ['v', 'x', 's', 't', 'u', 'a']).includes(order('u', pair('x', '1'), pair('t', '0'))))
                            }
                        }
                    })
                }
            }
            it('keeps named amounts and whole operands editable through changes of scope in ' + mode, () => {
                const expr = call('u', 'w', 'r')
                const p = named('snoise(x, s)', expr)
                const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['u', 'x', 'r'] })
                assert.ok(visible.includes(call('u', pair('x', '1'), 'r')), visible)
                const partial = save(p, ['x', 'v', 't', 'w', 'r', 'a'])
                assert.ok(partial.includes(call('snoise(x, sin(v))', 'w', 'r')), partial)
                const edited = compile(partial.replace('x = 0.7', 'x = 0.6').replace('v = 0.4', 'v = 0.9'))
                const args = read(edited)
                assert.equal(args[index].args[0].value, 0.6)
                assert.equal(args[index].args[1].args[0].value, 0.9)
                assert.equal(args[side].args[0].value, 0.6)
                const rebound = named('cos(s)', expr + '\nlet s = cos(x)\nlet u = sin(1)')
                const saved = unparse({ ...rebound, vars: rebound.vars.slice(-3) })
                assert.ok(saved.includes('cos(sin(0.4))'), saved)
                for (const body of [part, shared, 'maybe(0) { ' + stmt + ' }', 'if (true) { let u = cos(1)\n' + stmt + ' }']) {
                    const original = named('cos(/* arg */ s)', call('/* amount */ u', '/* first */ w', '/* last */ r'), body)
                    const text = save(original)
                    for (const tag of ['/* amount */', '/* arg */', '/* first */', '/* last */', '/* value */']) {
                        assert.equal(text.split(tag).length, 2, text)
                    }
                    const reopened = compile(text)
                    assert.deepEqual(reopened.compileDecisions, original.compileDecisions)
                    assert.equal(unparse(reopened), text)
                    const active = compile(text.replace('maybe(0)', 'maybe(1)'))
                    assert.deepEqual(active.diagnostics, [])
                    assert.equal(read(active)[index].args[0].args[0].value, 0.4)
                }
                p.vars.at(-1).expr.args[index].name = 'edited'
                assert.ok(save(p).includes(call('edited', 'w', 'r')))
            })
            it('preserves the named amount on conflict or malformed operands in ' + mode, () => {
                const expr = call('u', 'w', 'r')
                for (const mutate of [
                    a => { a[index]._varRef = 'other' },
                    a => { a[index].args[0]._varRef = 'other' },
                    a => { delete a[index].args[0] },
                    a => { a[index].args[0].name = 'cos' },
                    a => { a[index].args[0].args[0].value = Infinity },
                    a => { a[index].args[0].args[0].value = 0.6 },
                    a => { a[index].args[0].kwargs = { x: 1 } },
                    a => { a[side]._varRef = 'r' },
                    a => { delete a[side + 1].args[0] }
                ]) {
                    const original = named('cos(s)', expr, shared)
                    mutate(read(original))
                    assert.ok(save(original).includes(expr))
                }
                for (const amount of ['cos(sin(s))', 'snoise(x: s)']) assert.ok(save(named(amount, expr)).includes(expr))
                for (const bad of ['sin(cos(v))', 'midi(channel: 1)']) assert.ok(save(named('cos(s)', expr, stmt, bad)).includes(expr))
            })
            for (const [amount, pos] of [
                ['cos(s)', 0], ['snoise(s, x)', 0], ['snoise(x, s)', 1],
                ['max(s, t)', 0], ['max(t, s)', 1], ['snoise(s, t, s)', 0], ['max(s, s)', 0]
            ]) {
                it('restores ' + amount + ' alongside dependent inline operands in ' + mode, () => {
                    for (const [signal, resolved] of [['sin(v)', 'sin(0.4)'], ['snoise(v, x)', 'snoise(0.4, 0.7)']]) {
                        const expanded = amount.replace(/\bx\b/g, '0.7').replace(/\bt\b/g, 'cos(0.7)').replace(/\bs\b/g, resolved)
                        for (const [left, right, a, b] of [
                            [pair('x', '1'), pair('t', '0'), pair('0.7', '1'), pair('cos(0.7)', '0')],
                            [pair('0', '1'), pair('x', '0'), pair('0', '1'), pair('0.7', '0')],
                            [pair('s', 't'), pair('0', '1'), pair(resolved, 'cos(0.7)'), pair('0', '1')],
                            [pair('cos(x)', '1'), pair('sin(v)', 'x'), pair('cos(0.7)', '1'), pair('sin(0.4)', '0.7')]
                        ]) {
                            const expr = call(amount, left, right)
                            const original = build(signal + '\nlet t = cos(x)', expr)
                            const saved = save(original)
                            const reopened = compile(saved)
                            assert.deepEqual(reopened.diagnostics, [])
                            assert.equal(read(reopened)[index].args[pos].type, 'Call', saved)
                            assert.ok(saved.includes(call(expanded, a, b)), saved)
                            assert.equal(unparse(reopened), saved)
                            assert.ok(unparse(original).includes(expr))
                            assert.ok(save(original, ['v', 'x', 't', 'a']).includes(amount.replace(/\bs\b/g, signal)))
                        }
                    }
                })
            }
            it('preserves scope, edits and comments on dependent operands and amount arguments in ' + mode, () => {
                const signal = 'sin(v)\nlet t = cos(x)'
                const expr = call('snoise(x, s)', pair('x', '1'), pair('t', '0'))
                const p = build(signal, expr)
                const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['v', 's', 'x'] })
                assert.ok(visible.includes(call('snoise(x, s)', pair('x', '1'), pair('cos(x)', '0'))), visible)
                const edited = compile(save(p, ['v', 'x', 'a']).replace('v = 0.4', 'v = 0.9').replace('x = 0.7', 'x = 0.6'))
                const args = read(edited)
                assert.equal(args[index].args[0].value, 0.6)
                assert.equal(args[index].args[1].args[0].value, 0.9)
                assert.equal(args[side + 1].args[0].args[0].value, 0.6)
                const rebound = build(signal, expr + '\nlet s = cos(1)')
                const saved = unparse({ ...rebound, vars: rebound.vars.slice(-2) })
                assert.ok(saved.includes('snoise(0.7, sin(0.4))'), saved)
                const marked = call('/* amount */ cos(/* argument */ s)', pair('/* source */ x', '1'), pair('t', '1'))
                for (const body of [part, shared, 'maybe(0) { ' + stmt + ' }', 'if (true) { let s = cos(1)\n' + stmt + ' }']) {
                    const original = build(signal, marked, body)
                    const text = save(original)
                    for (const tag of ['/* amount */', '/* argument */', '/* source */', '/* value */']) assert.equal(text.split(tag).length, 2)
                    const reopened = compile(text)
                    assert.deepEqual(reopened.compileDecisions, original.compileDecisions)
                    assert.equal(unparse(reopened), text)
                    const active = compile(text.replace('maybe(0)', 'maybe(1)'))
                    assert.deepEqual(active.diagnostics, [])
                    assert.equal(read(active)[index].args[0].args[0].value, 0.4)
                }
                p.vars.at(-1).expr.args[index].args[1].name = 'edited'
                assert.ok(save(p).includes('snoise(x, edited)'))
            })
            it('rejects damaged or conflicting argument aliases alongside dependent operands in ' + mode, () => {
                const expr = call('cos(s)', pair('x', '1'), pair('0', '1'))
                for (const mutate of [
                    a => { delete a[index].args[0] },
                    a => { a[index].args[0]._varRef = 'other' },
                    a => { a[index].args[0].name = 'cos' },
                    a => { a[index].args[0].args[0].value = 0.9 },
                    a => { a[index].args[0].args[0].value = Infinity },
                    a => { a[index].args[0].kwargs = { x: 1 } },
                    a => { delete a[side].args[0] },
                    a => { a[side].args[0]._varRef = 'other' }
                ]) {
                    const original = build('sin(v)', expr, shared)
                    mutate(read(original))
                    assert.ok(save(original).includes(expr))
                }
                for (const bad of ['sin(cos(v))', 'midi(channel: 1)']) assert.ok(save(build(bad, expr)).includes(expr))
                for (const bad of ['sin(cos(s))', 'snoise(x: s)']) {
                    const original = expr.replace('cos(s)', bad)
                    assert.ok(save(build('sin(v)', original)).includes(original))
                }
            })
            const paired = (left, right, expr, body = stmt) => build('sin(v)\nlet t = cos(x)', expr, body, left, right)
            for (const [a, b, first, second] of [
                ['s', 't', 'sin(0.4)', 'cos(0.7)'],
                ['s', 'cos(x)', 'sin(0.4)', 'cos(0.7)'],
                ['sin(v)', 'cos(x)', 'sin(0.4)', 'cos(0.7)'],
                ['s', 'x', 'sin(0.4)', '0.7'],
                ['snoise(1, v)', 'x', 'snoise(1, 0.4)', '0.7']
            ]) {
                const left = pair(a, b)
                const expanded = pair(first, second)
                for (const [input, amount] of [['0.5', '0.5'], ['v', '0.4'], ['s', 'sin(0.4)'], ['sin(x)', 'sin(0.7)'], ['snoise(x, v)', 'snoise(0.7, 0.4)']]) {
                    it('restores paired aliases with ' + left + ' at ' + input + ' in ' + mode, () => {
                        for (const reverse of [false, true]) {
                            const order = (s, w, r) => reverse ? call(s, r, w) : call(s, w, r)
                            for (const [right, result] of [[pair('x', '1'), pair('0.7', '1')], [pair('t', 's'), pair('cos(0.7)', 'sin(0.4)')]]) {
                                const expr = order(input, 'w', 'r')
                                const p = paired(left, right, expr)
                                const saved = save(p)
                                const reopened = compile(saved)
                                assert.deepEqual(reopened.diagnostics, [])
                                assert.equal(read(reopened)[reverse ? side + 1 : side].type, 'Call', saved)
                                assert.ok(saved.includes(order(amount, expanded, result)), saved)
                                assert.equal(unparse(reopened), saved)
                                assert.ok(unparse(p).includes(expr))
                                assert.ok(save(p, ['x', 'v', 's', 't', 'w', 'a']).includes(order(input, 'w', right)))
                                assert.ok(save(p, ['x', 'v', 's', 't', 'r', 'a']).includes(order(input, left, 'r')))
                            }
                        }
                    })
                }
            }
            it('preserves visible and rebound names, edits and skips for two dependent aliases in ' + mode, () => {
                const left = pair('s', 't')
                const right = pair('x', '1')
                const expr = call('v', 'w', 'r')
                const p = paired(left, right, expr)
                const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['v', 'r', 't'] })
                assert.ok(visible.includes(call('v', pair('sin(v)', 't'), 'r')), visible)
                const edited = compile(save(p, ['x', 'v', 'a']).replace('x = 0.7', 'x = 0.8'))
                assert.equal(read(edited)[side].args[1].args[0].value, 0.8)
                assert.equal(read(edited)[side + 1].args[0].value, 0.8)
                const rebound = paired(left, right, expr + '\nlet t = sin(v)')
                const saved = unparse({ ...rebound, vars: rebound.vars.slice(-2) })
                assert.ok(saved.includes(call('0.4', pair('sin(0.4)', 'cos(0.7)'), pair('0.7', '1'))), saved)
                for (const body of ['maybe(0) { ' + stmt + ' }', part, shared, 'if (true) { let x = 0.2\n' + stmt + ' }']) {
                    const original = paired(pair('s', '/* t */ t'), right, call('v', '/* w */ w', '/* r */ r'), body)
                    const text = save(original)
                    for (const tag of ['/* w */', '/* r */', '/* t */', '/* value */']) assert.equal(text.split(tag).length, 2)
                    const reopened = compile(text)
                    assert.deepEqual(reopened.compileDecisions, original.compileDecisions)
                    assert.equal(unparse(reopened), text)
                    const active = compile(text.replace('maybe(0)', 'maybe(1)'))
                    assert.deepEqual(active.diagnostics, [])
                    assert.equal(read(active)[side].args[1].args[0].value, 0.7)
                }
                p.vars.at(-1).expr.args[side + 1].name = 'edited'
                assert.ok(save(p).includes(call('v', 'w', 'edited')))
            })
            it('rejects conflicts and damaged components in paired aliases in ' + mode, () => {
                const expr = call('s', 'w', 'r')
                for (const mutate of [
                    args => { delete args[side].args[1] },
                    args => { args[side].args[1]._varRef = 's' },
                    args => { args[side].args[1].args[0].value = 0.9 },
                    args => { args[side + 1].args[0].args[0].value = Infinity }
                ]) {
                    const p = paired(pair('s', 't'), pair('t', 's'), expr, shared)
                    mutate(read(p))
                    assert.ok(save(p).includes(expr))
                }
                for (const bad of ['sin(cos(v))', 'midi(channel: 1)']) {
                    assert.ok(save(paired(pair('s', 't'), pair(bad, '1'), expr)).includes(expr))
                }
            })
            const withPair = (value, expr, body = stmt) => build('sin(v)\nlet t = cos(x)', expr, body, operand(value))
            for (const value of ['x', 's', 'sin(v)']) {
                const wholeValue = value === 'x' ? '0.7' : 'sin(0.4)'
                for (const [input, amount] of [['0.5', '0.5'], ['v', '0.4'], ['s', 'sin(0.4)'], ['sin(x)', 'sin(0.7)']]) {
                    for (const [a, b, first, second] of [
                        ['s', 't', 'sin(0.4)', 'cos(0.7)'],
                        ['s', 'cos(x)', 'sin(0.4)', 'cos(0.7)'],
                        ['sin(v)', 'cos(x)', 'sin(0.4)', 'cos(0.7)'],
                        ['s', 'x', 'sin(0.4)', '0.7'],
                        ['x', 'snoise(1, v)', '0.7', 'snoise(1, 0.4)']
                    ]) {
                        it('resolves ' + pair(a, b) + ' opposite ' + operand(value) + ' at ' + input + ' in ' + mode, () => {
                            for (const reverse of [false, true]) {
                                const order = (s, w, r) => reverse ? call(s, r, w) : call(s, w, r)
                                const expr = order(input, 'w', pair(a, b))
                                const p = withPair(value, expr)
                                const saved = save(p)
                                const reopened = compile(saved)
                                assert.deepEqual(reopened.diagnostics, [])
                                assert.equal(read(reopened)[reverse ? side + 1 : side].type, 'Call', saved)
                                assert.ok(saved.includes(order(amount, operand(wholeValue), pair(first, second))), saved)
                                assert.equal(unparse(reopened), saved)
                                assert.ok(unparse(p).includes(expr))
                                const retained = save(p, ['x', 'v', 's', 't', 'a'])
                                assert.ok(retained.includes(order(input, operand(value), pair(a, b))), retained)
                            }
                        })
                    }
                }
                it('keeps scope, edits and skipped sibling pairs opposite ' + operand(value) + ' in ' + mode, () => {
                    const expr = call('v', 'w', pair('s', 't'))
                    const p = withPair(value, expr)
                    const saved = save(p, ['v', 'x', 'a'])
                    assert.ok(saved.includes(call('v', operand(value === 'x' ? 'x' : 'sin(v)'), pair('sin(v)', 'cos(x)'))), saved)
                    const edited = compile(saved.replace('x = 0.7', 'x = 0.8'))
                    assert.equal(read(edited)[side + 1].args[1].args[0].value, 0.8)
                    const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['w', 'v', 't'] })
                    assert.ok(visible.includes(call('v', 'w', pair('sin(v)', 't'))), visible)
                    const rebound = withPair(value, expr + '\nlet t = sin(v)')
                    const text = unparse({ ...rebound, vars: rebound.vars.slice(-2) })
                    assert.ok(text.includes(call('0.4', operand(wholeValue), pair('sin(0.4)', 'cos(0.7)'))), text)
                    for (const body of ['maybe(0) { ' + stmt + ' }', part, shared, 'if (true) { let t = sin(0.2)\n' + stmt + ' }']) {
                        const original = withPair(value, call('v', '/* w */ w', pair('/* s */ s', '/* t */ t')), body)
                        const detached = save(original)
                        const reopened = compile(detached)
                        assert.deepEqual(reopened.compileDecisions, original.compileDecisions)
                        assert.equal(unparse(reopened), detached)
                        for (const tag of ['/* w */', '/* s */', '/* t */', '/* value */']) assert.equal(detached.split(tag).length, 2)
                        const active = compile(detached.replace('maybe(0)', 'maybe(1)'))
                        assert.deepEqual(active.diagnostics, [])
                        assert.equal(read(active)[side + 1].args[1].args[0].value, 0.7)
                    }
                    p.vars.at(-1).expr.args[side + 1].args[1].name = 'other'
                    assert.ok(save(p).includes(call('v', 'w', pair('s', 'other'))))
                })
                it('preserves conflicting or unsupported pairs opposite ' + operand(value) + ' in ' + mode, () => {
                    const expr = call('s', 'w', pair('s', 't'))
                    for (const mutate of [
                        a => { delete a[1] },
                        a => { a[1].args[0].value = 0.9 },
                        a => { a[1]._varRef = 's' },
                        a => { a[0].args[0].value = Infinity }
                    ]) {
                        const p = withPair(value, expr, shared)
                        mutate(read(p)[side + 1].args)
                        assert.ok(save(p).includes(expr))
                    }
                    for (const bad of ['sin(cos(v))', 'midi(channel: 1)']) {
                        const unsupported = call('s', 'w', pair('s', bad))
                        assert.ok(save(withPair(value, unsupported)).includes(unsupported))
                    }
                })
            }
            it('keeps different numeric signals and the scalar in scope in ' + mode, () => {
                const range = map ? 'vec2(0, x)' : 'rgb(1, x, 0)'
                const sibling = x => map ? 'vec2(' + x + ', 1)' : 'rgb(' + x + ', 1, 0)'
                const expr = call('s', 'w', sibling('cos(x)'))
                const p = build('sin(v)', expr, 'if (true) { let x = 0.1\n' + stmt + ' }', range)
                const saved = save(p)
                assert.ok(saved.includes(call('sin(0.4)', range.replace('x', '0.7'), sibling('cos(0.7)'))), saved)
                assert.equal(unparse(compile(saved)), saved)
                assert.match(save(p, []), property ? /c:\s*a\b/ : /return a\b/)
                const multiple = call('s', 'w', map ? 'vec2(s, cos(x))' : 'rgb(s, cos(x), 0)')
                const restored = save(build('sin(v)', multiple, stmt, range))
                assert.ok(restored.includes(call('sin(0.4)', range.replace('x', '0.7'), pair('sin(0.4)', 'cos(0.7)'))), restored)
                assert.equal(unparse(compile(restored)), restored)
            })
            for (const signal of ['sin(v)', 'snoise(1, v)']) {
                const range = x => map ? 'vec2(0, ' + x + ')' : 'rgb(1, ' + x + ', 0)'
                const sibling = x => map ? 'vec2(' + x + ', 1)' : 'rgb(' + x + ', 1, 0)'
                const resolved = signal.replace('v', '0.4')
                for (const input of ['s', signal]) {
                    for (const value of ['s', signal]) {
                        it('restores ' + input + ' with ' + value + ' inside the removed operand for ' + signal + ' in ' + mode, () => {
                            for (const reverse of [false, true]) {
                                const order = (s, w, x) => reverse ? call(s, sibling(x), w) : call(s, w, sibling(x))
                                const i = reverse ? side + 1 : side
                                for (const component of ['x', 's', signal]) {
                                    const expr = order(input, 'w', component)
                                    const p = build(signal, expr, stmt, range(value))
                                    const saved = save(p)
                                    const reopened = compile(saved)
                                    assert.deepEqual(reopened.diagnostics, [])
                                    assert.equal(read(reopened)[i].type, 'Call', saved)
                                    assert.ok(saved.includes(order(resolved, range(resolved), component === 'x' ? '0.7' : resolved)), saved)
                                    assert.equal(unparse(reopened), saved)
                                    assert.ok(save(p, ['v', 's', 'x', 'a']).includes(order(input, range(value), component)))
                                    assert.ok(save(p, ['w', 'v', 's', 'a']).includes(order(input, 'w', component === 'x' ? '0.7' : component)))
                                    assert.ok(unparse(p).includes(expr))
                                    const edited = compile(save(p, ['v', 'a']).replace('v = 0.4', 'v = 0.3'))
                                    assert.equal(read(edited)[i].args[1].args.at(-1).value, 0.3)
                                    p.vars.at(-1).expr.args[i].name = 'edited'
                                    assert.ok(save(p).includes(order(input, 'edited', component)))
                                }
                            }
                        })
                    }
                    it('retains agreement across skipped and shared signal operands for ' + input + ' from ' + signal + ' in ' + mode, () => {
                        const expr = call(input, 'w', sibling('s'))
                        const rebound = build(signal, expr + '\nlet s = sin(x)', stmt, range('s'))
                        assert.ok(unparse({ ...rebound, vars: rebound.vars.slice(-2) }).includes(call(resolved, range(resolved), sibling(resolved))))
                        for (const body of ['maybe(0) { ' + stmt + ' }', part, shared, 'if (true) { let v = 0.2\n' + stmt + ' }']) {
                            const p = build(signal, call(input, '/* operand */ w', sibling('s')), body, range('/* component */ s'))
                            const saved = save(p)
                            for (const tag of ['/* operand */', '/* component */', '/* value */']) assert.equal(saved.split(tag).length, 2)
                            const reopened = compile(saved)
                            assert.deepEqual(reopened.compileDecisions, p.compileDecisions)
                            assert.equal(unparse(reopened), saved)
                            const active = compile(saved.replace('maybe(0)', 'maybe(1)'))
                            assert.deepEqual(active.diagnostics, [])
                            assert.equal(read(active)[side].args[1].args.at(-1).value, 0.4)
                        }
                        for (const mutate of [
                            a => { a.args.at(-1).value = 0.8 },
                            a => { a._varRef = 'v' },
                            a => { a.args[0].value = Infinity },
                            a => { delete a.args[0] }
                        ]) {
                            const p = build(signal, expr, shared, range('s'))
                            mutate(read(p)[side].args[1])
                            assert.ok(save(p).includes(expr))
                        }
                        for (const x of ['cos(sin(v))', 'midi(channel: 1)']) {
                            assert.ok(save(build(signal, expr, stmt, range(x))).includes(expr))
                        }
                    })
                    for (const component of ['x', 's', signal]) {
                        it('restores ' + input + ' from ' + signal + ' with a scalar alias and ' + component + ' in ' + mode, () => {
                            for (const reverse of [false, true]) {
                                const order = (s, w, x) => reverse ? call(s, sibling(x), w) : call(s, w, sibling(x))
                                const i = reverse ? side + 1 : side
                                const j = reverse ? side : side + 1
                                const expr = order(input, 'w', component)
                                const expanded = component === 'x' ? '0.7' : resolved
                                const p = build(signal, expr, stmt, range('x'))
                                const saved = save(p)
                                const reopened = compile(saved)
                                assert.deepEqual(reopened.diagnostics, [])
                                assert.equal(read(reopened)[i].type, 'Call', saved)
                                assert.ok(saved.includes(order(resolved, range('0.7'), expanded)), saved)
                                assert.equal(unparse(reopened), saved)
                                assert.ok(save(p, ['x', 'a']).includes(order(resolved, range('x'), component === 'x' ? 'x' : resolved)))
                                assert.ok(save(p, ['v', 's', 'a']).includes(order(input, range('0.7'), component === 'x' ? '0.7' : component)))
                                assert.ok(save(p, ['w', 'x', 'a']).includes(order(resolved, 'w', component === 'x' ? 'x' : resolved)))
                                assert.ok(unparse(p).includes(expr))
                                const edited = compile(save(p, ['x', 'a']).replace('x = 0.7', 'x = 0.8'))
                                assert.equal(read(edited)[i].args[1].value, 0.8)
                                p.vars.at(-1).expr.args[j].args[0].name = 'edited'
                                assert.ok(save(p).includes(order(input, 'w', component === signal ? signal.replace(/^[^(]+/, 'edited') : 'edited')))
                            }
                        })
                    }
                    it('keeps comments, scope and shared uses with ' + input + ' from ' + signal + ' in ' + mode, () => {
                        const expr = call(input, 'w', sibling('s'))
                        const rebound = build(signal, expr + '\nlet x = 0.2', stmt, range('x'))
                        assert.ok(unparse({ ...rebound, vars: rebound.vars.slice(-2) }).includes(call(resolved, range('0.7'), sibling(resolved))))
                        for (const body of ['maybe(0) { ' + stmt + ' }', part, shared]) {
                            const p = build(signal, call('/* in */ ' + input, '/* w */ w', sibling('/* out */ s')), body, range('x'))
                            const saved = save(p)
                            for (const tag of ['/* in */', '/* w */', '/* out */', '/* value */']) assert.equal(saved.split(tag).length, 2)
                            const reopened = compile(saved)
                            assert.deepEqual(reopened.compileDecisions, p.compileDecisions)
                            assert.equal(unparse(reopened), saved)
                            const active = compile(saved.replace('maybe(0)', 'maybe(1)'))
                            assert.deepEqual(active.diagnostics, [])
                            const args = read(active)
                            assert.equal(args[side].type, 'Call', saved)
                            assert.equal(args[side].args[1].value, 0.7)
                            assert.equal(args[index].args.at(-1).value, 0.4)
                            assert.equal(args[side + 1].args[0].args.at(-1).value, 0.4)
                        }
                        const conflict = build(signal, expr, shared, range('x'))
                        read(conflict)[side].args[1].value = 0.6
                        assert.ok(save(conflict).includes(expr))
                    })
                    it('rejects unsupported or damaged scalar aliases with ' + input + ' from ' + signal + ' in ' + mode, () => {
                        const expr = call(input, 'w', sibling('s'))
                        for (const change of [
                            a => { delete a[1] },
                            a => { a[1]._varRef = 'v' },
                            a => { a[1].value = Infinity },
                            a => { a[0].value = 0.5 }
                        ]) {
                            const p = build(signal, expr, stmt, range('x'))
                            change(read(p)[side].args)
                            assert.ok(save(p).includes(expr))
                        }
                        for (const x of ['s', 'sin(v)']) {
                            const expected = x === 's' ? resolved : 'sin(0.4)'
                            const saved = save(build(signal, expr, stmt, range(x)))
                            assert.ok(saved.includes(call(resolved, range(expected), sibling(resolved))), saved)
                        }
                        for (const x of ['sin(cos(v))', 'midi(channel: 1)']) {
                            assert.ok(save(build(signal, expr, stmt, range(x))).includes(expr))
                        }
                    })
                }
            }
            it('restores scalar siblings at a named signal input in ' + mode, () => {
                const numeric = call('s', 'w', map ? 'vec2(x, 2)' : 'rgb(x, 0, 1)')
                assert.ok(save(build('sin(v)', numeric)).includes(call('sin(0.4)', whole, map ? 'vec2(0.7, 2)' : 'rgb(0.7, 0, 1)')))
            })
            for (const named of [true, false]) {
                const kind = named ? 'a named' : 'an inline'
                const sibling = x => map ? 'vec2(' + x + ', 1)' : 'rgb(' + x + ', 1, 0)'
                it('restores ' + kind + ' signal and a scalar sibling in ' + mode, () => {
                    for (const signal of ['sin(v)', 'snoise(1, v)']) {
                        const input = named ? 's' : signal
                        for (const reverse of [false, true]) {
                            const order = (s, w, x) => reverse ? call(s, sibling(x), w) : call(s, w, sibling(x))
                            const i = reverse ? side : side + 1
                            for (const body of [stmt, 'maybe(0) { ' + stmt + ' }', part, shared]) {
                                const p = build(signal, order('/* amount */ ' + input, '/* range */ w', '/* x */ x'), body)
                                const original = unparse(p)
                                const saved = save(p)
                                const active = compile(saved.replace('maybe(0)', 'maybe(1)'))
                                assert.deepEqual(active.diagnostics, [])
                                const args = read(active)
                                assert.equal(args[reverse ? side + 1 : side].type, 'Call', saved)
                                assert.equal(args[index].name, signal.split('(')[0])
                                assert.equal(args[index].args.at(-1).value, 0.4)
                                assert.equal(args[i].args[0].value, 0.7)
                                for (const tag of ['/* amount */', '/* range */', '/* x */', '/* value */']) {
                                    assert.equal(saved.split(tag).length, 2)
                                }
                                const reopened = compile(saved)
                                assert.deepEqual(reopened.compileDecisions, p.compileDecisions)
                                assert.equal(unparse(reopened), saved)
                                assert.equal(unparse(p), original)
                            }
                            const p = build(signal, order(input, 'w', 'x'))
                            assert.ok(save(p, ['v', 'w', 'a']).includes(order(signal, 'w', '0.7')))
                            assert.ok(save(p, ['x', 'a']).includes(order(signal.replace('v', '0.4'), whole, 'x')))
                            assert.ok(save(p, ['s', 'v', 'a']).includes(order(input, whole, '0.7')))
                            assert.match(save(p, []), property ? /c:\s*a\b/ : /return a\b/)
                            const edited = compile(save(p, ['x', 'a']).replace('x = 0.7', 'x = 0.8'))
                            assert.equal(read(edited)[i].args[0].value, 0.8)
                            p.vars.at(-1).expr.args[i].args[0].name = 'edited'
                            assert.ok(save(p).includes(order(input, 'w', 'edited')))
                        }
                    }
                    const input = named ? 's' : 'sin(v)'
                    const expr = call(input, 'w', sibling('x'))
                    const rebound = build('sin(v)', expr + '\nlet x = 0.2')
                    assert.ok(unparse({ ...rebound, vars: rebound.vars.slice(-2) }).includes(call('sin(0.4)', whole, sibling('0.7'))))
                })
                it('rejects conflicting or unsupported siblings alongside ' + kind + ' signal in ' + mode, () => {
                    const input = named ? 's' : 'sin(v)'
                    const expr = call(input, 'w', sibling('x'))
                    for (const change of [
                        a => { delete a[0] },
                        a => { a[0]._varRef = 'other' },
                        a => { a[0].value = Infinity },
                        a => { a[1].value = 0.2 }
                    ]) {
                        const p = build('sin(v)', expr)
                        change(read(p)[side + 1].args)
                        assert.ok(save(p).includes(expr))
                    }
                    const conflict = build('sin(v)', expr, shared)
                    read(conflict)[side + 1].args[0].value = 0.8
                    assert.ok(save(conflict).includes(expr))
                    const expanded = save(build('sin(v)', expr, stmt, sibling('v')))
                    assert.ok(expanded.includes(call('sin(0.4)', sibling('0.4'), sibling('0.7'))), expanded)
                    for (const [component, restored] of [['sin(x)', 'sin(0.7)'], ['s', 'sin(0.4)']]) {
                        const supported = call(input, 'w', sibling(component))
                        assert.ok(save(build('sin(v)', supported)).includes(call('sin(0.4)', whole, sibling(restored))), supported)
                    }
                    for (const component of ['sin(cos(x))', 'midi(channel: 1)']) {
                        const unsupported = call(input, 'w', sibling(component))
                        assert.ok(save(build('sin(v)', unsupported)).includes(unsupported))
                    }
                })
            }
            it('rejects mismatched and unsupported declarations in ' + mode, () => {
                for (const change of [
                    args => { args[index].name = 'cos' },
                    args => { args[index].args[0].value = Infinity },
                    args => { delete args[index].args[0] },
                    args => { args[index]._varRef = 'x' },
                    args => { args[side].args[0].value = 0.2 },
                    args => { args[side].args[0]._varRef = 'v' },
                    args => { args[side].kwargs = { x: 0 } }
                ]) {
                    const p = build('sin(v)')
                    change(read(p))
                    assert.ok(save(p).includes(call('s', 'w')))
                }
                for (const i of [index, side]) {
                    const p = build('sin(v)', call('s', 'w'), shared)
                    read(p)[i].args[0].value = 0.3
                    assert.ok(save(p).includes(call('s', 'w')))
                }
                for (const signal of ['sin(cos(v))', 'snoise(x: v)', 'sin(midi(channel: 1))']) {
                    assert.ok(save(build(signal)).includes(call('s', 'w')))
                }
                for (const sibling of map ? ['vec3(0, 1, 2)'] : ['rgba(1, 0, 0, 1)', 'hsl(0, 1, 1)']) {
                    const expr = call('s', 'w', sibling)
                    assert.ok(save(build('sin(v)', expr)).includes(expr), expr)
                }
            })
        }
    }
})

describe('retained return declarations with scalar amounts and named components inside removed ranges and endpoints', () => {
    const program = source => {
        const p = compile(source)
        assert.deepEqual(p.diagnostics, [])
        return p
    }
    const save = (p, ...names) => unparse({ ...p, vars: p.vars.filter(v => v.name === 'a' || names.includes(v.name)) })
    for (const [name, base, alias, offset] of [
        ['map', 'vec2(0, 1)', 'vec2(0, x)', 1],
        ['colorMix', 'rgb(0, 1, 0)', 'rgb(1, x, 0)', 0]
    ]) {
        const call = (l, r) => name === 'map' ? 'map(v, ' + l + ', ' + r + ')' : 'colorMix(' + l + ', ' + r + ', v)'
        const build = (expr, body, w = alias) => program('search synth\nlet x = 0.2\nlet v = 0.4\nlet w = ' + w
            + '\nlet a = ' + expr + '\n' + body + '\nrender(o0)')
        const value = p => {
            const result = findReturnPlan(p).value
            return result.properties?.c ?? result
        }
        it('restores only missing inputs in ' + name, () => {
            const expr = call('w', base)
            const p = build(expr, 'return a')
            const resolved = expr.replace(/\bv\b/, '0.4')
            assert.ok(save(p, 'w', 'x').includes(resolved))
            assert.ok(save(p, 'v', 'x').includes(call(alias, base)))
            assert.ok(save(p, 'x').includes(resolved.replace(/\bw\b/, alias)))
            assert.ok(save(p, 'v').includes(call(alias.replace('x', '0.2'), base)))
            const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['x', 'v'] })
            assert.ok(visible.includes(call(alias, base)))
            const text = save(build(call('/* ref */ w', base).replace(/\bv\b/, '/* amount */ v'), 'return a', alias.replace('x', '/* inner */ x')))
            for (const comment of ['/* ref */', '/* amount */', '/* inner */']) assert.equal(text.split(comment).length, 2)
            assert.equal(unparse(program(text)), text)
        })
        it('respects edited and conflicting scalar inputs in ' + name, () => {
            const expr = call('w', base)
            const p = build(expr, 'return a')
            p.vars[0].expr.value = 0.7
            p.vars[1].expr.value = 0.6
            const args = value(program(unparse(p))).args
            assert.equal(args[offset].args[1].value, 0.7)
            assert.equal(args[offset ? 0 : 2].value, 0.6)
            p.vars[2].expr.args[1].name = 'edited'
            assert.ok(save(p).includes(expr))
            const shared = build(expr, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")')
            value(shared).args[offset].args[1].value = 0.8
            assert.ok(save(shared).includes(expr))
            const rebound = build(expr, 'let x = 0.8\nlet v = 0.7\nlet w = ' + base + '\nreturn a')
            const text = unparse({ ...rebound, vars: rebound.vars.slice(3) })
            const restored = value(program(text)).args
            assert.equal(restored[offset].args[1].value, 0.2, text)
            assert.equal(restored[offset ? 0 : 2].value, 0.4, text)
            assert.equal(unparse(program(text)), text)
            const shadow = build(expr, 'if (true) { let a = 1\nreturn a }')
            assert.ok(save(shadow).includes(expr))
        })
        it('rejects invalid components and signal inputs in ' + name, () => {
            const expr = call('w', base)
            for (const change of [
                node => { node.args[0].value = Infinity },
                node => { node.args[1]._varRef = 'other' },
                node => { delete node.args[1] },
                node => { node.kwargs = { x: 1 } },
                node => { node._varRef = 'changed' }
            ]) {
                const p = build(expr, 'return a')
                change(value(p).args[offset])
                assert.ok(save(p).includes(expr))
            }
            const signal = expr.replace(/\bv\b/, 'sin(v)')
            assert.ok(save(build(signal, 'return a')).includes(signal.replace('sin(v)', 'sin(0.4)').replace('w', alias.replace('x', '0.2'))))
            const nested = expr.replace(/\bv\b/, 'sin(cos(v))')
            assert.ok(save(build(nested, 'return a')).includes(nested))
            const wholeSignal = save(build(expr, 'return a', alias.replace('x', 'sin(x)')))
            assert.ok(wholeSignal.includes(expr.replace(/\bv\b/, '0.4').replace('w', alias.replace('x', 'sin(0.2)'))), wholeSignal)
            assert.equal(unparse(program(wholeSignal)), wholeSignal)
            assert.ok(save(build(expr, 'return a', alias.replace('x', 'sin(cos(x))'))).includes(expr))
        })
        for (const stmt of ['return a', 'return {c: a}']) {
            const part = 'part q { if (true) { ' + stmt + ' } }\nmaybe(0) { use(q, _id: "first") }'
            for (const [l, r] of [['w', base], [base, 'w'], ['w', 'w']]) {
                const expr = call(l, r)
                it(expr + ' saved with ' + stmt, () => {
                    for (const body of [stmt, 'maybe(0) { ' + stmt + ' }', part, part + '\nuse(q, _id: "last")']) {
                        const p = build(expr, body)
                        const live = unparse(p)
                        assert.ok(live.includes('let a = ' + expr))
                        const text = save(p)
                        const reopened = program(text)
                        const args = value(program(text.replace('maybe(0)', 'maybe(1)'))).args
                        assert.equal(args[offset ? 0 : 2].value, 0.4, text)
                        for (const i of [0, 1]) {
                            if ([l, r][i] !== 'w') continue
                            const arg = args[i + offset]
                            assert.equal(arg.name, alias.split('(')[0], text)
                            assert.deepEqual(arg.args.map(a => a.value), offset ? [0, 0.2] : [1, 0.2, 0])
                        }
                        assert.ok(text.includes(stmt))
                        assert.equal(unparse(reopened), text)
                        assert.deepEqual(reopened.compileDecisions, p.compileDecisions)
                        assert.equal(unparse(p), live)
                    }
                })
            }
        }
    }
})

describe('scalar components opposite a whole literal operand in a retained return', () => {
    const save = (p, names = ['a']) => unparse({ ...p, vars: p.vars.filter(v => names.includes(v.name)) })
    for (const property of [false, true]) {
        const stmt = property ? 'return { c: /* result */ a }' : 'return /* result */ a'
        const part = 'part p { if (true) { ' + stmt + ' } }\nmaybe(0) { use(p, _id: "first") }'
        const shared = part + '\nuse(p, _id: "last")'
        for (const map of [true, false]) {
            const mode = (property ? 'property ' : 'direct ') + (map ? 'map' : 'colorMix')
            const index = map ? 1 : 0
            const whole = map ? 'vec2(0, 2)' : 'rgb(1, 0.2, 0)'
            const sibling = (first = 'v', last = '1') => map ? 'vec2(' + first + ', ' + last + ')' : 'rgb(' + first + ', ' + last + ', 0)'
            const call = (a, b) => map ? 'map(0.5, ' + a + ', ' + b + ')' : 'colorMix(' + a + ', ' + b + ', 0.4)'
            const build = (expr, body = stmt, operand = whole, extra = '') => {
                const p = compile('search synth\nlet v = 0.4\nlet x = 0.8\nlet w = ' + operand + '\n' + extra + 'let a = ' + expr + '\n' + body + '\nrender(o0)')
                assert.deepEqual(p.diagnostics, [])
                return p
            }
            const read = p => {
                const value = findReturnPlan(p).value
                return (property ? value.properties.c : value).args
            }
            for (const reverse of [false, true]) {
                it('restores the ' + (reverse ? 'left' : 'right') + ' scalar in ' + mode, () => {
                    const order = (a, b) => reverse ? call(b, a) : call(a, b)
                    const side = reverse ? index : index + 1
                    for (const body of [stmt, 'maybe(0) { ' + stmt + ' }', part, shared]) {
                        const p = build(order('/* whole */ w', sibling('/* scalar */ v')), body)
                        const live = unparse(p)
                        const saved = save(p)
                        const active = compile(saved.replace('maybe(0)', 'maybe(1)'))
                        assert.deepEqual(active.diagnostics, [])
                        const args = read(active)
                        assert.equal(args[reverse ? index + 1 : index].type, 'Call', saved)
                        assert.equal(args[side].args[0].type, 'Number')
                        assert.equal(args[side].args[0].value, 0.4)
                        for (const tag of ['/* whole */', '/* scalar */', '/* result */']) assert.equal(saved.split(tag).length, 2)
                        const reopened = compile(saved)
                        assert.deepEqual(reopened.compileDecisions, p.compileDecisions)
                        assert.equal(unparse(reopened), saved)
                        assert.equal(unparse(p), live)
                    }
                    const p = build(order('w', sibling('x', 'v')))
                    assert.ok(save(p, ['v', 'a']).includes(order(whole, sibling('0.8', 'v'))))
                    assert.ok(save(p, ['w', 'a']).includes(order('w', sibling('0.8', '0.4'))))
                    const edited = compile(save(p, ['x', 'a']).replace('x = 0.8', 'x = 0.1'))
                    assert.equal(read(edited)[side].args[0].value, 0.1)
                    assert.match(save(p, []), property ? /c:\s*a\b/ : /return a\b/)
                })
            }
            it('keeps bindings at the declaration site and preserves edits for ' + mode, () => {
                const expr = call('w', sibling())
                const expected = call(whole, sibling('0.4'))
                const local = build(expr, 'if (true) { let v = 0.7\n' + stmt + ' }')
                assert.ok(save(local).includes(expected))
                const rebound = build(expr, 'let v = 0.7\n' + stmt)
                assert.ok(unparse({ ...rebound, vars: rebound.vars.slice(-2) }).includes(expected))
                const p = build(expr)
                p.vars.at(-1).expr.args[index + 1].args[0].name = 'edited'
                assert.ok(save(p).includes(call('w', sibling('edited'))))
                if (!map) assert.ok(save(build(call('rgb(1, 0, v)', 'w'))).includes(call('rgb(1, 0, 0.4)', whole)))
            })
            it('rejects conflicting, malformed and unsupported siblings in ' + mode, () => {
                const expr = call('w', sibling())
                for (const change of [
                    args => { args[0]._varRef = 'other' },
                    args => { args[0].value = Infinity },
                    args => { args[1].value = 0.1 },
                    args => { delete args[0] }
                ]) {
                    const p = build(expr)
                    change(read(p)[index + 1].args)
                    assert.ok(save(p).includes(expr))
                }
                const conflict = build(expr, shared)
                read(conflict)[index + 1].args[0].value = 0.3
                assert.ok(save(conflict).includes(expr))
                const mixed = build(expr, stmt, sibling('x'))
                const mixedSave = save(mixed)
                assert.ok(mixedSave.includes(call(sibling('0.8'), sibling('0.4'))), mixedSave)
                assert.equal(unparse(compile(mixedSave)), mixedSave)
                const amount = map ? 'map(v, w, vec2(x, 1))' : 'colorMix(w, rgb(x, 1, 0), v)'
                const restored = save(build(amount))
                assert.ok(restored.includes(map ? 'map(0.4, vec2(0, 2), vec2(0.8, 1))' : 'colorMix(rgb(1, 0.2, 0), rgb(0.8, 1, 0), 0.4)'), restored)
                assert.equal(unparse(compile(restored)), restored)
                const named = call('w', sibling('s'))
                assert.ok(save(build(named, stmt, whole, 'let s = sin(v)\n')).includes(call(whole, sibling('sin(0.4)'))))
                assert.ok(save(build(named, stmt, whole, 'let s = sin(cos(v))\n')).includes(named))
                const automation = call('w', sibling('midi(channel: 1)'))
                assert.ok(save(build(automation)).includes(automation))
            })
            it('restores inline sibling signal inputs in ' + mode, () => {
                for (const value of ['sin(v)', 'snoise(0.2, v)']) {
                    const text = save(build(call('w', sibling(value))))
                    const expected = call(whole, sibling(value.replace('v', '0.4')))
                    assert.ok(text.includes(expected), text)
                    assert.equal(unparse(compile(text)), text)
                }
            })
        }
    }
})

describe('inline numeric signals opposite removed whole literal ranges and endpoints in retained returns', () => {
    const program = source => {
        const p = compile(source)
        assert.deepEqual(p.diagnostics, [])
        return p
    }
    const save = (p, ...names) => unparse({ ...p, vars: p.vars.filter(v => v.name === 'a' || names.includes(v.name)) })
    const argsOf = p => {
        const result = findReturnPlan(p).value
        return (result.properties?.c ?? result).args
    }
    for (const [name, whole, offset] of [['map', 'vec2(0, 2)', 1], ['colorMix', 'rgb(1, 0.2, 0)', 0]]) {
        const bound = signal => offset ? 'vec2(' + signal + ', 1)' : 'rgb(' + signal + ', 1, 0)'
        const call = (l, r) => offset ? 'map(0.5, ' + l + ', ' + r + ')' : 'colorMix(' + l + ', ' + r + ', 0.4)'
        const build = (expr, body, w = whole) => program('search synth\nlet x = 0.7\nlet v = 0.4\nlet w = ' + w
            + '\nlet a = ' + expr + '\n' + body + '\nrender(o0)')
        it('keeps partial declarations, visible inputs and comments in ' + name, () => {
            const expr = call('w', bound('snoise(v, x)'))
            const p = build(expr, 'return a')
            assert.ok(save(p, 'x').includes(call(whole, bound('snoise(0.4, x)'))))
            assert.ok(save(p, 'w', 'v').includes(call('w', bound('snoise(v, 0.7)'))))
            const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['v', 'w'] })
            assert.ok(visible.includes(call('w', bound('snoise(v, 0.7)'))))
            const annotated = save(build(call('/* ref */ w', bound('/* signal */ sin(/* input */ v)')), 'return a'))
            for (const comment of ['/* ref */', '/* signal */', '/* input */']) assert.equal(annotated.split(comment).length, 2)
            assert.equal(unparse(program(annotated)), annotated)
            p.vars[1].expr.value = 0.6
            assert.equal(argsOf(program(unparse(p)))[offset + 1].args[0].args[0].value, 0.6)
            const rebound = build(expr, 'let v = 0.2\nlet w = ' + bound('0') + '\nreturn a')
            assert.ok(unparse({ ...rebound, vars: rebound.vars.slice(3) }).includes(call(whole, bound('snoise(0.4, 0.7)'))))
        })
        it('preserves changed and conflicting sibling components in ' + name, () => {
            const expr = call('w', bound('sin(v)'))
            for (const change of [
                node => { node.args[0].value = Infinity },
                node => { node.args[0]._varRef = 'other' },
                node => { delete node.args[0] },
                node => { node.kwargs = { x: 1 } },
                node => { node._varRef = 'changed' }
            ]) {
                const p = build(expr, 'return a')
                change(argsOf(p)[offset + 1].args[0])
                assert.ok(save(p).includes(expr))
            }
            const shadow = build(expr, 'if (true) { let a = 1\nreturn a }')
            assert.ok(save(shadow).includes(expr))
            const shared = build(expr, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")')
            argsOf(shared)[offset + 1].args[0].args[0].value = 0.8
            assert.ok(save(shared).includes(expr))
            for (const signal of ['sin(cos(v))', 'midi(channel: 1)']) {
                const nested = call('w', bound(signal))
                assert.ok(save(build(nested, 'return a')).includes(nested))
            }
            const mixed = save(build(expr, 'return a', bound('x')))
            assert.ok(mixed.includes(call(bound('0.7'), bound('sin(0.4)'))), mixed)
            assert.equal(unparse(compile(mixed)), mixed)
        })
        for (const stmt of ['return a', 'return {c: a}']) {
            const part = 'part q { if (true) { ' + stmt + ' } }\nmaybe(0) { use(q, _id: "first") }'
            for (const side of [0, 1]) {
                for (const [signal, values] of [['sin(v)', [0.4]], ['snoise(v, x)', [0.4, 0.7]]]) {
                    const expr = side ? call('w', bound(signal)) : call(bound(signal), 'w')
                    it(expr + ' saved with ' + stmt, () => {
                        for (const body of [stmt, 'maybe(0) { ' + stmt + ' }', part, part + '\nuse(q, _id: "last")']) {
                            const p = build(expr, body)
                            const live = unparse(p)
                            assert.ok(live.includes('let a = ' + expr))
                            const text = save(p)
                            const reopened = program(text)
                            const args = argsOf(program(text.replace('maybe(0)', 'maybe(1)')))
                            const component = args[offset + side].args[0]
                            assert.equal(component.name, signal.split('(')[0], text)
                            assert.deepEqual(component.args.map(arg => arg.value), values, text)
                            assert.deepEqual(args[offset + 1 - side].args.map(arg => arg.value), offset ? [0, 2] : [1, 0.2, 0], text)
                            assert.ok(text.includes(stmt))
                            assert.equal(unparse(reopened), text)
                            assert.deepEqual(reopened.compileDecisions, p.compileDecisions)
                            assert.equal(unparse(p), live)
                        }
                    })
                }
            }
        }
    }
})

describe('scalar amounts and sibling components opposite removed literal ranges and endpoints', () => {
    const program = source => {
        const p = compile(source)
        assert.deepEqual(p.diagnostics, [])
        return p
    }
    const save = (p, ...names) => unparse({ ...p, vars: p.vars.filter(v => v.name === 'a' || names.includes(v.name)) })
    const argsOf = p => {
        const result = findReturnPlan(p).value
        return (result.properties?.c ?? result).args
    }
    for (const [name, whole, offset] of [['map', 'vec2(0, 2)', 1], ['colorMix', 'rgb(1, 0.2, 0)', 0]]) {
        const bound = signal => offset ? 'vec2(' + signal + ', 1)' : 'rgb(' + signal + ', 1, 0)'
        const call = (l, r) => offset ? 'map(v, ' + l + ', ' + r + ')' : 'colorMix(' + l + ', ' + r + ', v)'
        const build = (expr, body, w = whole) => program('search synth\nlet x = 0.7\nlet v = 0.4\nlet s = sin(v)\nlet w = ' + w
            + '\nlet a = ' + expr + '\n' + body + '\nrender(o0)')
        it('retains partial, visible and rebound dependencies in ' + name, () => {
            const expr = call('w', bound('s'))
            const p = build(expr, 'return a')
            assert.ok(save(p, 'v').includes(call(whole, bound('sin(v)'))))
            assert.ok(save(p, 'v', 's').includes(call(whole, bound('s'))))
            assert.ok(save(p, 'w').includes(call('w', bound('sin(0.4)')).replace(/\bv\b/, '0.4')))
            const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['w', 'v'] })
            assert.ok(visible.includes(call('w', bound('sin(v)'))))
            const rebound = build(expr, 'let v = 0.2\nlet s = cos(v)\nlet w = ' + bound('0') + '\nreturn a')
            const text = unparse({ ...rebound, vars: rebound.vars.slice(4) })
            assert.ok(text.includes(call(whole, bound('sin(0.4)')).replace(/\bv\b/, '0.4')), text)
            assert.equal(unparse(program(text)), text)
            p.vars[1].expr.value = 0.8
            const args = argsOf(program(unparse(p)))
            assert.equal(args[offset ? 0 : 2].value, 0.8)
            assert.equal(args[offset + 1].args[0].args[0].value, 0.8)
            const annotated = save(build(call('/* ref */ w', bound('/* component */ s')).replace(/\bv\b/, '/* amount */ v'), 'return a'))
            for (const comment of ['/* ref */', '/* amount */', '/* component */']) assert.equal(annotated.split(comment).length, 2)
            assert.equal(unparse(program(annotated)), annotated)
        })
        it('rejects changed, shared-conflicting or unsupported combinations in ' + name, () => {
            const expr = call('w', bound('x'))
            const shadow = build(expr, 'if (true) { let a = 1\nreturn a }')
            assert.ok(save(shadow).includes(expr))
            for (const change of [
                node => { node.args[0].value = Infinity },
                node => { node.args[0]._varRef = 'other' },
                node => { delete node.args[0] },
                node => { node.kwargs = { x: 1 } }
            ]) {
                const other = build(expr, 'return a')
                change(argsOf(other)[offset + 1])
                assert.ok(save(other).includes(expr))
            }
            const shared = build(expr, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")')
            argsOf(shared)[offset + 1].args[0].value = 0.8
            assert.ok(save(shared).includes(expr))
            const p = build(expr, 'return a')
            argsOf(p)[offset ? 0 : 2]._varRef = 'changed'
            assert.ok(save(p).includes(expr))
            const mixed = save(build(expr, 'return a', bound('v')))
            assert.ok(mixed.includes(call(bound('0.4'), bound('0.7')).replace(/\bv\b/, '0.4')), mixed)
            assert.equal(unparse(compile(mixed)), mixed)
            for (const sibling of ['sin(cos(v))', 'midi(channel: 1)']) {
                const other = call('w', bound(sibling))
                assert.ok(save(build(other, 'return a')).includes(other))
            }
            for (const amount of ['s', 'sin(v)']) {
                const other = expr.replace(/\bv\b/, amount)
                const saved = save(build(other, 'return a'))
                assert.ok(saved.includes(call(whole, bound('0.7')).replace(/\bv\b/, 'sin(0.4)')), saved)
                assert.equal(unparse(program(saved)), saved)
                const supported = call('w', bound('sin(x)')).replace(/\bv\b/, amount)
                const savedSignal = save(build(supported, 'return a'))
                assert.ok(savedSignal.includes(call(whole, bound('sin(0.7)')).replace(/\bv\b/, 'sin(0.4)')), savedSignal)
                assert.equal(unparse(program(savedSignal)), savedSignal)
                const unsupported = call('w', bound('sin(cos(x))')).replace(/\bv\b/, amount)
                assert.ok(save(build(unsupported, 'return a')).includes(unsupported))
            }
        })
        for (const stmt of ['return a', 'return {c: a}']) {
            const part = 'part q { if (true) { ' + stmt + ' } }\nmaybe(0) { use(q, _id: "first") }'
            for (const side of [0, 1]) {
                for (const [signal, expected] of [['x', '0.7'], ['s', 'sin(0.4)'], ['snoise(v, x)', 'snoise(0.4, 0.7)']]) {
                    const expr = side ? call('w', bound(signal)) : call(bound(signal), 'w')
                    it(expr + ' saved with ' + stmt, () => {
                        for (const body of [stmt, 'maybe(0) { ' + stmt + ' }', part, part + '\nuse(q, _id: "last")']) {
                            const p = build(expr, body)
                            const live = unparse(p)
                            assert.ok(live.includes('let a = ' + expr))
                            const text = save(p)
                            const reopened = program(text)
                            const args = argsOf(program(text.replace('maybe(0)', 'maybe(1)')))
                            const component = args[offset + side].args[0]
                            assert.equal(args[offset ? 0 : 2].value, 0.4, text)
                            assert.ok(text.includes(bound(expected)), text)
                            if (signal === 'x') assert.equal(component.value, 0.7)
                            else {
                                assert.equal(component.name, signal === 's' ? 'sin' : 'snoise')
                                assert.deepEqual(component.args.map(arg => arg.value), signal === 's' ? [0.4] : [0.4, 0.7])
                            }
                            assert.deepEqual(args[offset + 1 - side].args.map(arg => arg.value), offset ? [0, 2] : [1, 0.2, 0], text)
                            assert.ok(text.includes(stmt))
                            assert.equal(unparse(reopened), text)
                            assert.deepEqual(reopened.compileDecisions, p.compileDecisions)
                            assert.equal(unparse(p), live)
                        }
                    })
                }
            }
        }
    }
})

describe('scalar components in removed ranges and endpoints opposite sibling dependencies', () => {
    const program = source => {
        const p = compile(source)
        assert.deepEqual(p.diagnostics, [])
        return p
    }
    const save = (p, ...names) => unparse({ ...p, vars: p.vars.filter(v => v.name === 'a' || names.includes(v.name)) })
    const argsOf = p => {
        const result = findReturnPlan(p).value
        return (result.properties?.c ?? result).args
    }
    for (const [name, whole, offset] of [['map', 'vec2(0, x)', 1], ['colorMix', 'rgb(1, x, 0)', 0]]) {
        const bound = signal => offset ? 'vec2(' + signal + ', 1)' : 'rgb(' + signal + ', 1, 0)'
        const call = (l, r, amount) => offset ? 'map(' + amount + ', ' + l + ', ' + r + ')' : 'colorMix(' + l + ', ' + r + ', ' + amount + ')'
        const build = (expr, body, w = whole) => program('search synth\nlet x = 0.7\nlet v = 0.4\nlet s = sin(v)\nlet w = ' + w
            + '\nlet a = ' + expr + '\n' + body + '\nrender(o0)')
        it('retains partial, visible and rebound dependencies in ' + name, () => {
            const expr = call('w', bound('s'), 'v')
            const p = build(expr, 'return a')
            assert.ok(save(p, 'v').includes(call(whole.replace('x', '0.7'), bound('sin(v)'), 'v')))
            assert.ok(save(p, 'v', 's').includes(call(whole.replace('x', '0.7'), bound('s'), 'v')))
            assert.ok(save(p, 'w', 'x').includes(call('w', bound('sin(0.4)'), '0.4')))
            const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['w', 'v'] })
            assert.ok(visible.includes(call('w', bound('sin(v)'), 'v')))
            const rebound = build(expr, 'let v = 0.2\nlet s = cos(v)\nlet w = ' + bound('0') + '\nreturn a')
            const text = unparse({ ...rebound, vars: rebound.vars.slice(4) })
            assert.ok(text.includes(call(whole.replace('x', '0.7'), bound('sin(0.4)'), '0.4')), text)
            assert.equal(unparse(program(text)), text)
            p.vars[1].expr.value = 0.8
            const args = argsOf(program(unparse(p)))
            assert.equal(args[offset ? 0 : 2].value, 0.8)
            assert.equal(args[offset + 1].args[0].args[0].value, 0.8)
            const annotated = save(build(call('/* ref */ w', bound('/* component */ s'), '/* amount */ v'), 'return a'))
            for (const comment of ['/* ref */', '/* amount */', '/* component */']) assert.equal(annotated.split(comment).length, 2)
            assert.equal(unparse(program(annotated)), annotated)
        })
        it('rejects changed, shared-conflicting or unsupported combinations in ' + name, () => {
            const expr = call('w', bound('x'), 'v')
            const shared = build(expr, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")')
            argsOf(shared)[offset + 1].args[0].value = 0.8
            assert.ok(save(shared).includes(expr))
            const p = build(expr, 'return a')
            argsOf(p)[offset ? 0 : 2]._varRef = 'changed'
            assert.ok(save(p).includes(expr))
            const wholeSignal = save(build(expr, 'return a', bound('sin(v)')))
            assert.ok(wholeSignal.includes(call(bound('sin(0.4)'), bound('0.7'), '0.4')), wholeSignal)
            assert.equal(unparse(program(wholeSignal)), wholeSignal)
            assert.ok(save(build(expr, 'return a', bound('sin(cos(v))'))).includes(expr))
            for (const sibling of ['sin(cos(v))', 'midi(channel: 1)']) {
                const other = call('w', bound(sibling), 'v')
                assert.ok(save(build(other, 'return a')).includes(other))
            }
            for (const amount of ['s', 'sin(v)']) {
                const other = expr.replace(/\bv\b/, amount)
                const restored = save(build(other, 'return a'))
                assert.ok(restored.includes(call(whole.replace('x', '0.7'), bound('0.7'), 'sin(0.4)')), restored)
                assert.equal(unparse(program(restored)), restored)
                const signal = save(build(other, 'return a', bound('sin(v)')))
                assert.ok(signal.includes(call(bound('sin(0.4)'), bound('0.7'), 'sin(0.4)')), signal)
                assert.equal(unparse(program(signal)), signal)
            }
        })
        for (const stmt of ['return a', 'return {c: a}']) {
            const part = 'part q { if (true) { ' + stmt + ' } }\nmaybe(0) { use(q, _id: "first") }'
            for (const side of [0, 1]) {
                for (const [signal, expected] of [['x', '0.7'], ['s', 'sin(0.4)'], ['snoise(v, x)', 'snoise(0.4, 0.7)']]) {
                    for (const amount of ['0.5', 'v']) {
                        const expr = side ? call('w', bound(signal), amount) : call(bound(signal), 'w', amount)
                        it(expr + ' saved with ' + stmt, () => {
                            for (const body of [stmt, 'maybe(0) { ' + stmt + ' }', part, part + '\nuse(q, _id: "last")']) {
                                const p = build(expr, body)
                                const live = unparse(p)
                                assert.ok(live.includes('let a = ' + expr))
                                const text = save(p)
                                const reopened = program(text)
                                const args = argsOf(program(text.replace('maybe(0)', 'maybe(1)')))
                                const component = args[offset + side].args[0]
                                assert.equal(args[offset ? 0 : 2].value, amount === 'v' ? 0.4 : 0.5, text)
                                assert.ok(text.includes(bound(expected)), text)
                                if (signal === 'x') assert.equal(component.value, 0.7)
                                else {
                                    assert.equal(component.name, signal === 's' ? 'sin' : 'snoise')
                                    assert.deepEqual(component.args.map(arg => arg.value), signal === 's' ? [0.4] : [0.4, 0.7])
                                }
                                assert.deepEqual(args[offset + 1 - side].args.map(arg => arg.value), offset ? [0, 0.7] : [1, 0.7, 0], text)
                                assert.ok(text.includes(stmt))
                                assert.equal(unparse(reopened), text)
                                assert.deepEqual(reopened.compileDecisions, p.compileDecisions)
                                assert.equal(unparse(p), live)
                            }
                        })
                    }
                }
            }
        }
    }
})

describe('signal inputs with a signal component inside a removed range or endpoint and a literal sibling', () => {
    const program = source => {
        const p = compile(source)
        assert.deepEqual(p.diagnostics, [])
        return p
    }
    const save = (p, ...names) => unparse({ ...p, vars: p.vars.filter(v => v.name === 'a' || names.includes(v.name)) })
    const argsOf = p => {
        const result = findReturnPlan(p).value
        return (result.properties?.c ?? result).args
    }
    for (const [name, whole, offset] of [['map', 'vec2(0, s)', 1], ['colorMix', 'rgb(1, s, 0)', 0]]) {
        const bound = signal => offset ? 'vec2(' + signal + ', 1)' : 'rgb(' + signal + ', 1, 0)'
        const call = (l, r, amount) => offset ? 'map(' + amount + ', ' + l + ', ' + r + ')' : 'colorMix(' + l + ', ' + r + ', ' + amount + ')'
        const build = (expr, body, w = whole) => program('search synth\nlet x = 0.7\nlet v = 0.4\nlet s = sin(v)\nlet w = ' + w
            + '\nlet a = ' + expr + '\n' + body + '\nrender(o0)')
        it('retains partial, visible and rebound dependencies in ' + name, () => {
            const expr = call('w', bound('0'), 's')
            const p = build(expr, 'return a')
            assert.ok(save(p, 'v').includes(call(whole.replace('s', 'sin(v)'), bound('0'), 'sin(v)')))
            assert.ok(save(p, 'v', 's').includes(call(whole, bound('0'), 's')))
            assert.ok(save(p, 'w').includes(call('w', bound('0'), 'sin(0.4)')))
            const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['w', 'v'] })
            assert.ok(visible.includes(call('w', bound('0'), 'sin(v)')))
            const rebound = build(expr, 'let v = 0.2\nlet s = cos(v)\nlet w = ' + bound('0') + '\nreturn a')
            const text = unparse({ ...rebound, vars: rebound.vars.slice(4) })
            assert.ok(text.includes(call(whole.replace('s', 'sin(0.4)'), bound('0'), 'sin(0.4)')), text)
            assert.equal(unparse(program(text)), text)
            p.vars[1].expr.value = 0.8
            const args = argsOf(program(unparse(p)))
            assert.equal(args[offset ? 0 : 2].args[0].value, 0.8)
            assert.equal(args[offset].args[1].args[0].value, 0.8)
            const annotated = save(build(call('/* ref */ w', bound('/* component */ 0'), '/* amount */ s'), 'return a'))
            for (const comment of ['/* ref */', '/* amount */', '/* component */']) assert.equal(annotated.split(comment).length, 2)
            assert.equal(unparse(program(annotated)), annotated)
        })
        it('rejects changed, shared-conflicting or unsupported combinations in ' + name, () => {
            const expr = call('w', bound('0'), 's')
            const shared = build(expr, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")')
            argsOf(shared)[offset].args[1].args[0].value = 0.8
            assert.ok(save(shared).includes(expr))
            const p = build(expr, 'return a')
            argsOf(p)[offset ? 0 : 2]._varRef = 'changed'
            assert.ok(save(p).includes(expr))
            for (const signal of ['sin(cos(v))', 'midi(channel: 1)']) {
                assert.ok(save(build(expr, 'return a', bound(signal))).includes(expr))
            }
            for (const sibling of ['sin(cos(v))', 'midi(channel: 1)']) {
                const other = call('w', bound(sibling), 's')
                assert.ok(save(build(other, 'return a')).includes(other))
            }
            for (const amount of ['sin(cos(v))', 'midi(channel: 1)']) {
                const other = call('w', bound('0'), amount)
                assert.ok(save(build(other, 'return a')).includes(other))
            }
        })
        for (const stmt of ['return a', 'return {c: a}']) {
            const part = 'part q { if (true) { ' + stmt + ' } }\nmaybe(0) { use(q, _id: "first") }'
            for (const side of [0, 1]) {
                for (const signal of ['s', 'sin(x)', 'snoise(v, x)']) {
                    for (const amount of ['s', 'cos(x)', 'snoise(x, v)']) {
                        const expr = side ? call('w', bound('0'), amount) : call(bound('0'), 'w', amount)
                        it(expr + ' containing ' + signal + ' saved with ' + stmt, () => {
                            for (const body of [stmt, 'maybe(0) { ' + stmt + ' }', part, part + '\nuse(q, _id: "last")']) {
                                const p = build(expr, body, whole.replace('s', signal))
                                const live = unparse(p)
                                assert.ok(live.includes('let a = ' + expr))
                                const text = save(p)
                                const reopened = program(text)
                                const args = argsOf(program(text.replace('maybe(0)', 'maybe(1)')))
                                assert.equal(args[offset + 1 - side].type, 'Call', text)
                                const component = args[offset + 1 - side].args[1]
                                const input = args[offset ? 0 : 2]
                                assert.equal(input.name, amount === 's' ? 'sin' : amount.startsWith('cos') ? 'cos' : 'snoise', text)
                                assert.deepEqual(input.args.map(arg => arg.value), amount === 's' ? [0.4] : amount.startsWith('cos') ? [0.7] : [0.7, 0.4])
                                assert.equal(component.name, signal.startsWith('snoise') ? 'snoise' : 'sin', text)
                                assert.deepEqual(component.args.map(arg => arg.value), signal === 's' ? [0.4] : signal.startsWith('sin') ? [0.7] : [0.4, 0.7])
                                assert.deepEqual(args[offset + side].args.map(arg => arg.value), offset ? [0, 1] : [0, 1, 0])
                                assert.ok(text.includes(stmt))
                                assert.equal(unparse(reopened), text)
                                assert.deepEqual(reopened.compileDecisions, p.compileDecisions)
                                assert.equal(unparse(p), live)
                            }
                        })
                    }
                }
            }
        }
    }
})

describe('multiple dependent sibling components opposite removed literal ranges and endpoints', () => {
    const program = source => {
        const p = compile(source)
        assert.deepEqual(p.diagnostics, [])
        return p
    }
    const save = (p, ...names) => unparse({ ...p, vars: p.vars.filter(v => v.name === 'a' || names.includes(v.name)) })
    const argsOf = p => {
        const result = findReturnPlan(p).value
        return (result.properties?.c ?? result).args
    }
    for (const [name, whole, offset] of [['map', 'vec2(0, 2)', 1], ['colorMix', 'rgb(1, 0.2, 0)', 0]]) {
        const bound = pair => offset ? 'vec2(' + pair + ')' : 'rgb(' + pair + ', 0)'
        const call = (l, r, amount) => offset ? 'map(' + amount + ', ' + l + ', ' + r + ')' : 'colorMix(' + l + ', ' + r + ', ' + amount + ')'
        const build = (expr, body, w = whole) => program('search synth\nlet x = 0.7\nlet v = 0.4\nlet s = sin(v)\nlet t = cos(x)\nlet w = ' + w
            + '\nlet a = ' + expr + '\n' + body + '\nrender(o0)')
        it('retains partial, visible and rebound dependencies in ' + name, () => {
            const expr = call('w', bound('s, t'), 's')
            const p = build(expr, 'return a')
            assert.ok(save(p, 'v').includes(call(whole, bound('sin(v), cos(0.7)'), 'sin(v)')))
            assert.ok(save(p, 'v', 's').includes(call(whole, bound('s, cos(0.7)'), 's')))
            assert.ok(save(p, 'w').includes(call('w', bound('sin(0.4), cos(0.7)'), 'sin(0.4)')))
            const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['w', 'v'] })
            assert.ok(visible.includes(call('w', bound('sin(v), cos(0.7)'), 'sin(v)')))
            const rebound = build(expr, 'let v = 0.2\nlet s = cos(v)\nlet w = ' + bound('0, 1') + '\nreturn a')
            const text = unparse({ ...rebound, vars: rebound.vars.slice(5) })
            assert.ok(text.includes(call(whole, bound('sin(0.4), cos(0.7)'), 'sin(0.4)')), text)
            assert.equal(unparse(program(text)), text)
            p.vars[1].expr.value = 0.8
            const args = argsOf(program(unparse(p)))
            assert.equal(args[offset ? 0 : 2].args[0].value, 0.8)
            assert.equal(args[offset + 1].args[0].args[0].value, 0.8)
            const annotated = save(build(call('/* ref */ w', bound('/* component */ s, t'), '/* amount */ s'), 'return a'))
            for (const comment of ['/* ref */', '/* amount */', '/* component */']) assert.equal(annotated.split(comment).length, 2)
            assert.equal(unparse(program(annotated)), annotated)
        })
        it('rejects changed, shared-conflicting or unsupported combinations in ' + name, () => {
            const expr = call('w', bound('s, t'), 's')
            const shared = build(expr, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")')
            argsOf(shared)[offset + 1].args[1].args[0].value = 0.8
            assert.ok(save(shared).includes(expr))
            const p = build(expr, 'return a')
            argsOf(p)[offset ? 0 : 2]._varRef = 'changed'
            assert.ok(save(p).includes(expr))
            for (const change of [
                args => { args[0]._varRef = 'other' },
                args => { args[1].args[0].value = Infinity },
                args => { delete args[1].args[0] },
                args => { args[0].kwargs = { x: 1 } }
            ]) {
                const damaged = build(expr, 'return a')
                change(argsOf(damaged)[offset + 1].args)
                assert.ok(save(damaged).includes(expr))
            }
            for (const signal of ['sin(cos(v))', 'midi(channel: 1)']) {
                assert.ok(save(build(expr, 'return a', bound(signal + ', 1'))).includes(expr))
            }
            for (const sibling of ['sin(cos(v))', 'midi(channel: 1)']) {
                const other = call('w', bound(sibling + ', t'), 's')
                assert.ok(save(build(other, 'return a')).includes(other))
            }
            for (const amount of ['sin(cos(v))', 'midi(channel: 1)']) {
                const other = call('w', bound('s, t'), amount)
                assert.ok(save(build(other, 'return a')).includes(other))
            }
        })
        for (const stmt of ['return a', 'return {c: a}']) {
            const part = 'part q { if (true) { ' + stmt + ' } }\nmaybe(0) { use(q, _id: "first") }'
            for (const side of [0, 1]) {
                for (const [pair, resolved] of [
                    ['s, t', 'sin(0.4), cos(0.7)'],
                    ['s, x', 'sin(0.4), 0.7'],
                    ['x, sin(v)', '0.7, sin(0.4)'],
                    ['s, cos(x)', 'sin(0.4), cos(0.7)'],
                    ['sin(v), snoise(v, x)', 'sin(0.4), snoise(0.4, 0.7)']
                ]) {
                    for (const [amount, expected] of [['0.5', '0.5'], ['v', '0.4'], ['s', 'sin(0.4)'], ['sin(x)', 'sin(0.7)']]) {
                        const expr = side ? call('w', bound(pair), amount) : call(bound(pair), 'w', amount)
                        const restored = side ? call(whole, bound(resolved), expected) : call(bound(resolved), whole, expected)
                        it(expr + ' saved with ' + stmt, () => {
                            for (const body of [stmt, 'maybe(0) { ' + stmt + ' }', part, part + '\nuse(q, _id: "last")']) {
                                const p = build(expr, body)
                                const live = unparse(p)
                                assert.ok(live.includes('let a = ' + expr))
                                const text = save(p)
                                const reopened = program(text)
                                const args = argsOf(program(text.replace('maybe(0)', 'maybe(1)')))
                                assert.ok(text.includes('let a = ' + restored), text)
                                assert.deepEqual(args[offset + 1 - side].args.map(arg => arg.value), offset ? [0, 2] : [1, 0.2, 0])
                                const values = args[offset + side].args.slice(0, 2)
                                assert.equal(values.some(arg => arg.type === 'Ident'), false)
                                assert.ok(text.includes(stmt))
                                assert.equal(unparse(reopened), text)
                                assert.deepEqual(reopened.compileDecisions, p.compileDecisions)
                                assert.equal(unparse(p), live)
                            }
                        })
                    }
                }
            }
        }
    }
})

describe('multiple dependent components within removed ranges and endpoints opposite inline dependencies', () => {
    const program = source => {
        const p = compile(source)
        assert.deepEqual(p.diagnostics, [])
        return p
    }
    const save = (p, ...names) => unparse({ ...p, vars: p.vars.filter(v => v.name === 'a' || names.includes(v.name)) })
    const argsOf = p => {
        const result = findReturnPlan(p).value
        return (result.properties?.c ?? result).args
    }
    for (const [name, offset] of [['map', 1], ['colorMix', 0]]) {
        const bound = pair => offset ? 'vec2(' + pair + ')' : 'rgb(' + pair + ', 0)'
        const call = (l, r, amount) => offset ? 'map(' + amount + ', ' + l + ', ' + r + ')' : 'colorMix(' + l + ', ' + r + ', ' + amount + ')'
        const build = (expr, body, w = bound('s, t')) => program('search synth\nlet x = 0.7\nlet v = 0.4\nlet s = sin(v)\nlet t = cos(x)\nlet w = ' + w
            + '\nlet a = ' + expr + '\n' + body + '\nrender(o0)')
        for (const stmt of ['return a', 'return {c: a}']) {
            const part = 'part q { if (true) { ' + stmt + ' } }\nmaybe(0) { use(q, _id: "first") }'
            for (const side of [0, 1]) {
                for (const [pair, resolved] of [
                    ['s, t', 'sin(0.4), cos(0.7)'],
                    ['s, x', 'sin(0.4), 0.7'],
                    ['x, sin(v)', '0.7, sin(0.4)'],
                    ['s, cos(x)', 'sin(0.4), cos(0.7)'],
                    ['sin(v), snoise(v, x)', 'sin(0.4), snoise(0.4, 0.7)']
                ]) {
                    for (const [amount, expected] of [['0.5', '0.5'], ['v', '0.4'], ['s', 'sin(0.4)'], ['sin(x)', 'sin(0.7)']]) {
                        const sibling = bound('x, 1')
                        const value = bound('0.7, 1')
                        const expr = side ? call('w', sibling, amount) : call(sibling, 'w', amount)
                        const restored = side ? call(bound(resolved), value, expected) : call(value, bound(resolved), expected)
                        it(expr + ' with w = ' + bound(pair) + ' saved with ' + stmt, () => {
                            for (const body of [stmt, 'maybe(0) { ' + stmt + ' }', part, part + '\nuse(q, _id: "last")']) {
                                const p = build(expr, body, bound(pair))
                                const live = unparse(p)
                                assert.ok(live.includes('let a = ' + expr))
                                const text = save(p)
                                const reopened = program(text)
                                const args = argsOf(program(text.replace('maybe(0)', 'maybe(1)')))
                                assert.ok(text.includes('let a = ' + restored), text)
                                assert.deepEqual(args[offset + side].args.map(arg => arg.value), offset ? [0.7, 1] : [0.7, 1, 0])
                                const values = args[offset + 1 - side].args.slice(0, 2)
                                assert.equal(values.some(arg => arg.type === 'Ident'), false)
                                assert.ok(text.includes(stmt))
                                assert.equal(unparse(reopened), text)
                                assert.deepEqual(reopened.compileDecisions, p.compileDecisions)
                                assert.equal(unparse(p), live)
                            }
                        })
                    }
                }
            }
        }
        it('restores the inner inputs alongside signal dependencies in ' + name, () => {
            for (const [source, resolved] of [
                ['s, 1', 'sin(0.4), 1'],
                ['snoise(x, v), 1', 'snoise(0.7, 0.4), 1'],
                ['s, x', 'sin(0.4), 0.7'],
                ['t, sin(v)', 'cos(0.7), sin(0.4)']
            ]) {
                for (const [amount, expected] of [['v', '0.4'], ['s', 'sin(0.4)']]) {
                    const expr = call('w', bound(source), amount)
                    const text = save(build(expr, 'return a'))
                    const restored = call(bound('sin(0.4), cos(0.7)'), bound(resolved), expected)
                    assert.ok(text.includes('let a = ' + restored), text)
                    assert.equal(unparse(program(text)), text)
                }
            }
        })
        it('retains partial, visible and rebound dependencies in ' + name, () => {
            const expr = call('w', bound('x, 1'), 's')
            const p = build(expr, 'return a')
            assert.ok(save(p, 'v').includes(call(bound('sin(v), cos(0.7)'), bound('0.7, 1'), 'sin(v)')))
            assert.ok(save(p, 'v', 's').includes(call(bound('s, cos(0.7)'), bound('0.7, 1'), 's')))
            assert.ok(save(p, 'w').includes(call('w', bound('0.7, 1'), 'sin(0.4)')))
            const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['w', 'v'] })
            assert.ok(visible.includes(call('w', bound('0.7, 1'), 'sin(v)')))
            const rebound = build(expr, 'let v = 0.2\nlet s = cos(v)\nlet w = ' + bound('0, 1') + '\nreturn a')
            const text = unparse({ ...rebound, vars: rebound.vars.slice(5) })
            assert.ok(text.includes(call(bound('sin(0.4), cos(0.7)'), bound('0.7, 1'), 'sin(0.4)')), text)
            assert.equal(unparse(program(text)), text)
            p.vars[1].expr.value = 0.8
            const args = argsOf(program(unparse(p)))
            assert.equal(args[offset ? 0 : 2].args[0].value, 0.8)
            assert.equal(args[offset].args[0].args[0].value, 0.8)
            const annotated = save(build(call('/* ref */ w', bound('/* component */ x, 1'), '/* amount */ s'), 'return a'))
            for (const comment of ['/* ref */', '/* amount */', '/* component */']) assert.equal(annotated.split(comment).length, 2)
            assert.equal(unparse(program(annotated)), annotated)
        })
        it('rejects changed, shared-conflicting or unsupported combinations in ' + name, () => {
            const expr = call('w', bound('x, 1'), 's')
            const shared = build(expr, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")')
            argsOf(shared)[offset].args[1].args[0].value = 0.8
            assert.ok(save(shared).includes(expr))
            const p = build(expr, 'return a')
            argsOf(p)[offset ? 0 : 2]._varRef = 'changed'
            assert.ok(save(p).includes(expr))
            for (const change of [
                args => { args[0]._varRef = 'other' },
                args => { args[1].args[0].value = Infinity },
                args => { delete args[1].args[0] },
                args => { args[0].kwargs = { x: 1 } }
            ]) {
                const damaged = build(expr, 'return a')
                change(argsOf(damaged)[offset].args)
                assert.ok(save(damaged).includes(expr))
            }
            for (const signal of ['sin(cos(v))', 'midi(channel: 1)']) {
                assert.ok(save(build(expr, 'return a', bound(signal + ', t'))).includes(expr))
            }
            for (const sibling of ['sin(cos(v))', 'midi(channel: 1)']) {
                const other = call('w', bound(sibling + ', t'), 's')
                assert.ok(save(build(other, 'return a')).includes(other))
            }
            for (const amount of ['sin(cos(v))', 'midi(channel: 1)']) {
                const other = call('w', bound('x, 1'), amount)
                assert.ok(save(build(other, 'return a')).includes(other))
            }
        })

    }
})

describe('retained vector and color signal arguments with dependent siblings', () => {
    const program = source => {
        const p = compile(source)
        assert.deepEqual(p.diagnostics, [])
        return p
    }
    const save = (p, ...names) => unparse({ ...p, vars: p.vars.filter(v => v.name === 'a' || names.includes(v.name)) })
    const argsOf = p => {
        const result = findReturnPlan(p).value
        return (result.properties?.c ?? result).args
    }
    const build = (expr, body, signal = 'sin(v)') => program('search synth\nlet x = 0.7\nlet v = 0.4\nlet s = ' + signal
        + '\nlet t = cos(x)\nlet a = ' + expr + '\n' + body + '\nrender(o0)')
    for (const name of ['vec2', 'rgb']) {
        const count = name === 'vec2' ? 2 : 3
        const call = (index, a, b) => {
            const components = Array(count).fill('0')
            components[index] = a
            components[(index + 1) % count] = b
            return name + '(' + components.join(', ') + ')'
        }
        const named = (expr, body, value = 'cos(s)', signal = 'sin(v)') =>
            build(expr, body, signal + '\nlet u = ' + value)
        for (const stmt of ['return a', 'return {c: a}']) {
            const part = 'part q { if (true) { ' + stmt + ' } }\nmaybe(0) { use(q, _id: "first") }'
            for (let index = 0; index < count; index++) {
                it('restores named signal inputs in ' + name + ' component ' + index + ' with ' + stmt, () => {
                    for (const [value, resolved] of [
                        ['cos(s)', 'cos(sin(0.4))'],
                        ['snoise(x, s)', 'snoise(0.7, sin(0.4))'],
                        ['max(s, s)', 'max(sin(0.4), sin(0.4))']
                    ]) {
                        for (const [sibling, expected] of [
                            ['1', '1'], ['x', '0.7'], ['t', 'cos(0.7)'], ['u', resolved], ['sin(x)', 'sin(0.7)']
                        ]) {
                            const expr = call(index, 'u', sibling)
                            const restored = call(index, resolved, expected)
                            for (const body of [stmt, 'maybe(0) { ' + stmt + ' }', part + '\nuse(q, _id: "last")']) {
                                const p = named(expr, body, value)
                                const live = unparse(p)
                                assert.ok(live.includes('let a = ' + expr))
                                const text = save(p)
                                assert.ok(text.includes('let a = ' + restored), text)
                                const reopened = program(text)
                                const arg = argsOf(program(text.replace('maybe(0)', 'maybe(1)')))[index]
                                assert.equal(arg.type, 'Call')
                                assert.equal(arg.args.at(-1).name, 'sin')
                                assert.equal(arg.args.at(-1).args[0].value, 0.4)
                                assert.deepEqual(reopened.compileDecisions, p.compileDecisions)
                                assert.equal(unparse(reopened), text)
                                assert.equal(unparse(p), live)
                            }
                        }
                    }
                })
            }
        }
        it('keeps visible dependencies of a named component in ' + name, () => {
            const expr = call(0, 'u', 't')
            const p = named(expr, 'return a')
            assert.ok(save(p, 'v').includes(call(0, 'cos(sin(v))', 'cos(0.7)')))
            assert.ok(save(p, 'v', 's', 'x').includes(call(0, 'cos(s)', 'cos(x)')))
            assert.ok(save(p, 'v', 's', 'u').includes(call(0, 'u', 'cos(0.7)')))
            const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['s', 'x'] })
            assert.ok(visible.includes(call(0, 'cos(s)', 'cos(x)')))
            const restored = call(0, 'cos(sin(0.4))', 'cos(0.7)')
            const rebound = named(expr, 'let s = cos(1)\nlet u = sin(1)\nreturn a')
            const text = unparse({ ...rebound, vars: rebound.vars.slice(-3) })
            assert.ok(text.includes(restored), text)
            assert.equal(unparse(program(text)), text)
            const local = save(named(expr, 'if (true) { let s = cos(1)\nreturn a }'))
            assert.ok(local.includes(restored), local)
            const edited = program(save(p, 'v').replace('v = 0.4', 'v = 0.8'))
            assert.equal(argsOf(edited)[0].args[0].args[0].value, 0.8)
            const comments = save(named(call(0, '/* component */ u', 't'), 'return a', 'cos(/* inner */ s)'))
            for (const tag of ['/* component */', '/* inner */']) assert.equal(comments.split(tag).length, 2, comments)
            assert.equal(unparse(program(comments)), comments)
            if (name === 'rgb') {
                const trio = save(named('rgb(s, u, t)', 'return {c: a}'))
                assert.ok(trio.includes('rgb(sin(0.4), cos(sin(0.4)), cos(0.7))'), trio)
                assert.equal(unparse(program(trio)), trio)
            }
            const noise = save(named(expr, 'return a', 'cos(s)', 'snoise(v, x)'))
            assert.ok(noise.includes(call(0, 'cos(snoise(0.4, 0.7))', 'cos(0.7)')))
        })
        it('keeps conflicting or unsupported named components in ' + name, () => {
            const expr = call(0, 'u', 't')
            const shared = named(expr, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")')
            argsOf(shared)[0].args[0].args[0].value = 0.9
            assert.ok(save(shared).includes(expr))
            for (const change of [
                arg => { arg._varRef = 'other' },
                arg => { arg.args[0]._varRef = 'changed' },
                arg => { arg.args[0].args[0].value = Infinity },
                arg => { delete arg.args[0].args[0] },
                arg => { arg.kwargs = { x: 1 } }
            ]) {
                const p = named(expr, 'return a')
                change(argsOf(p)[0])
                assert.ok(save(p).includes(expr))
            }
            for (const [signal, value] of [
                ['sin(cos(v))', 'cos(s)'], ['midi(channel: 1)', 'cos(s)'], ['sin(v)\nlet z = cos(s)', 'cos(z)']
            ]) {
                assert.ok(save(named(expr, 'return a', value, signal)).includes(expr))
            }
        })
        for (const stmt of ['return a', 'return {c: a}']) {
            const part = 'part q { if (true) { ' + stmt + ' } }\nmaybe(0) { use(q, _id: "first") }'
            for (let index = 0; index < count; index++) {
                for (const [arg, resolved] of [
                    ['cos(s)', 'cos(sin(0.4))'],
                    ['snoise(s, x)', 'snoise(sin(0.4), 0.7)'],
                    ['snoise(x, s)', 'snoise(0.7, sin(0.4))']
                ]) {
                    for (const [sibling, expected] of [['x', '0.7'], ['t', 'cos(0.7)'], ['sin(x)', 'sin(0.7)']]) {
                        const expr = call(index, arg, sibling)
                        const restored = call(index, resolved, expected)
                        it(expr + ' saved with ' + stmt, () => {
                            for (const body of [stmt, 'maybe(0) { ' + stmt + ' }', part, part + '\nuse(q, _id: "last")']) {
                                const p = build(expr, body)
                                const live = unparse(p)
                                assert.ok(live.includes('let a = ' + expr))
                                const text = save(p)
                                assert.ok(text.includes('let a = ' + restored), text)
                                const reopened = program(text)
                                const args = argsOf(program(text.replace('maybe(0)', 'maybe(1)')))
                                const inner = args[index].args[arg.startsWith('snoise(x') ? 1 : 0]
                                assert.equal(inner.type, 'Call')
                                assert.equal(inner.name, 'sin')
                                assert.equal(inner.args[0].value, 0.4)
                                assert.ok(text.includes(stmt))
                                assert.equal(unparse(reopened), text)
                                assert.deepEqual(reopened.compileDecisions, p.compileDecisions)
                                assert.equal(unparse(p), live)
                            }
                        })
                    }
                }
            }
        }
        it('preserves visible, rebound, partial and edited inputs in ' + name, () => {
            const expr = call(0, 'cos(s)', 't')
            const p = build(expr, 'return a')
            assert.ok(save(p, 'v').includes(call(0, 'cos(sin(v))', 'cos(0.7)')))
            assert.ok(save(p, 'v', 's', 'x').includes(call(0, 'cos(s)', 'cos(x)')))
            assert.ok(save(p, 'x', 't').includes(call(0, 'cos(sin(0.4))', 't')))
            const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['s', 'x'] })
            assert.ok(visible.includes(call(0, 'cos(s)', 'cos(x)')))
            const rebound = build(expr, 'let v = 0.1\nlet s = cos(v)\nlet t = sin(v)\nreturn a')
            const text = unparse({ ...rebound, vars: rebound.vars.slice(4) })
            assert.ok(text.includes(call(0, 'cos(sin(0.4))', 'cos(0.7)')), text)
            assert.equal(unparse(program(text)), text)
            p.vars[1].expr.value = 0.8
            assert.equal(argsOf(program(unparse(p)))[0].args[0].args[0].value, 0.8)
            const annotated = save(build(call(0, 'cos(/* inner */ s)', '/* sibling */ t'), 'return a'))
            for (const comment of ['/* inner */', '/* sibling */']) assert.equal(annotated.split(comment).length, 2)
            assert.equal(unparse(program(annotated)), annotated)
        })
        it('restores repeated inputs and dependent noise aliases in ' + name, () => {
            for (const [a, b, left, right] of [
                ['cos(s)', 's', 'cos(snoise(0.4, 0.7))', 'snoise(0.4, 0.7)'],
                ['snoise(s, s)', 'x', 'snoise(snoise(0.4, 0.7), snoise(0.4, 0.7))', '0.7'],
                ['snoise(t, s)', 'v', 'snoise(cos(0.7), snoise(0.4, 0.7))', '0.4']
            ]) {
                const text = save(build(call(0, a, b), 'return a', 'snoise(v, x)'))
                assert.ok(text.includes(call(0, left, right)), text)
                assert.equal(unparse(program(text)), text)
            }
        })
        it('rejects conflicting, malformed or unsupported inputs in ' + name, () => {
            const expr = call(0, 'cos(s)', 't')
            const shared = build(expr, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")')
            argsOf(shared)[0].args[0].args[0].value = 0.9
            assert.ok(save(shared).includes(expr))
            for (const change of [
                args => { args[0].args[0]._varRef = 'changed' },
                args => { args[0].args[0].args[0].value = Infinity },
                args => { delete args[0].args[0].args[0] },
                args => { args[0].kwargs = { x: 1 } },
                args => { args[1]._varRef = 'other' }
            ]) {
                const p = build(expr, 'return a')
                change(argsOf(p))
                assert.ok(save(p).includes(expr))
            }
            for (const signal of ['sin(cos(v))', 'midi(channel: 1)']) {
                assert.ok(save(build(expr, 'return a', signal)).includes(expr))
            }
        })
    }
})

describe('retained signal amount arguments with removed whole operands', () => {
    const program = source => {
        const p = compile(source)
        assert.deepEqual(p.diagnostics, [])
        return p
    }
    const save = (p, ...names) => unparse({ ...p, vars: p.vars.filter(v => v.name === 'a' || names.includes(v.name)) })
    const argsOf = p => {
        const result = findReturnPlan(p).value
        return (result.properties?.c ?? result).args
    }
    for (const [name, offset] of [['map', 1], ['colorMix', 0]]) {
        const bound = pair => offset ? 'vec2(' + pair + ')' : 'rgb(' + pair + ', 0)'
        const call = (l, r, amount) => offset ? 'map(' + amount + ', ' + l + ', ' + r + ')' : 'colorMix(' + l + ', ' + r + ', ' + amount + ')'
        const build = (expr, body, signal = 'sin(v)') => program('search synth\nlet x = 0.7\nlet v = 0.4\nlet s = ' + signal
            + '\nlet t = cos(x)\nlet w = ' + bound('x, 1') + '\nlet r = ' + bound('t, 2') + '\nlet a = ' + expr + '\n' + body + '\nrender(o0)')
        for (const stmt of ['return a', 'return {c: a}']) {
            const part = 'part q { if (true) { ' + stmt + ' } }\nmaybe(0) { use(q, _id: "first") }'
            for (const [left, right, l, r] of [
                ['w', 'r', '0.7, 1', 'cos(0.7), 2'],
                ['r', 'w', 'cos(0.7), 2', '0.7, 1'],
                ['w', bound('t, 2'), '0.7, 1', 'cos(0.7), 2'],
                [bound('x, 1'), 'r', '0.7, 1', 'cos(0.7), 2'],
                [bound('0, 1'), 'w', '0, 1', '0.7, 1']
            ]) {
                for (const [amount, expected] of [
                    ['cos(s)', 'cos(sin(0.4))'],
                    ['snoise(x, s)', 'snoise(0.7, sin(0.4))'],
                    ['snoise(s, 0.7)', 'snoise(sin(0.4), 0.7)'],
                    ['snoise(s, t)', 'snoise(sin(0.4), cos(0.7))'],
                    ['snoise(s, s)', 'snoise(sin(0.4), sin(0.4))']
                ]) {
                    const expr = call(left, right, amount)
                    const restored = call(bound(l), bound(r), expected)
                    it(expr + ' saved with ' + stmt, () => {
                        for (const body of [stmt, 'maybe(0) { ' + stmt + ' }', part, part + '\nuse(q, _id: "last")']) {
                            const p = build(expr, body)
                            const live = unparse(p)
                            assert.ok(live.includes('let a = ' + expr))
                            const text = save(p)
                            assert.ok(text.includes('let a = ' + restored), text)
                            const reopened = program(text)
                            const args = argsOf(program(text.replace('maybe(0)', 'maybe(1)')))
                            const inner = args[offset ? 0 : 2].args[amount.startsWith('snoise(x') ? 1 : 0]
                            assert.equal(inner.type, 'Call')
                            assert.equal(inner.name, 'sin')
                            assert.equal(inner.args[0].value, 0.4)
                            assert.equal(args[offset].type, 'Call')
                            assert.equal(args[offset + 1].type, 'Call')
                            assert.equal(unparse(reopened), text)
                            assert.deepEqual(reopened.compileDecisions, p.compileDecisions)
                            assert.equal(unparse(p), live)
                        }
                    })
                }
            }
        }
        it('preserves partially retained and rebound names for ' + name, () => {
            const expr = call('w', 'r', 'snoise(s, t)')
            const p = build(expr, 'return a')
            assert.ok(save(p, 'v', 's').includes(call(bound('0.7, 1'), bound('cos(0.7), 2'), 'snoise(s, cos(0.7))')))
            assert.ok(save(p, 'x', 'w', 't').includes(call('w', bound('t, 2'), 'snoise(sin(0.4), t)')))
            const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['w', 'r', 'v', 't'] })
            assert.ok(visible.includes(call('w', 'r', 'snoise(sin(v), t)')), visible)
            const expected = call(bound('0.7, 1'), bound('cos(0.7), 2'), 'snoise(sin(0.4), cos(0.7))')
            const rebound = build(expr, 'let v = 0.9\nlet s = cos(v)\nlet t = sin(v)\nreturn a')
            const text = unparse({ ...rebound, vars: rebound.vars.slice(6) })
            assert.ok(text.includes(expected), text)
            assert.equal(unparse(program(text)), text)
            const local = save(build(expr, 'if (true) { let s = sin(0.9)\nreturn a }'))
            assert.ok(local.includes(expected), local)
            p.vars[1].expr.value = 0.8
            assert.equal(argsOf(program(unparse(p)))[offset ? 0 : 2].args[0].args[0].value, 0.8)
        })
        it('restores positional noise dependencies and comments for ' + name, () => {
            const expr = call('/* whole */ w', 'r', '/* amount */ cos(/* input */ s)')
            const text = save(build(expr, 'return a', 'snoise(v, x)'))
            for (const tag of ['/* whole */', '/* amount */', '/* input */']) assert.equal(text.split(tag).length, 2)
            const reopened = program(text)
            const input = argsOf(reopened)[offset ? 0 : 2].args[0]
            assert.equal(input.name, 'snoise')
            assert.deepEqual(input.args.map(arg => arg.value), [0.4, 0.7])
            assert.equal(unparse(reopened), text)
        })
        it('rejects conflicting, malformed and unsupported signal arguments for ' + name, () => {
            const expr = call('w', 'r', 'cos(s)')
            const amount = p => argsOf(p)[offset ? 0 : 2]
            const shared = build(expr, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")')
            amount(shared).args[0].args[0].value = 0.9
            assert.ok(save(shared).includes(expr))
            for (const change of [
                node => { node.args[0]._varRef = 'changed' },
                node => { node.args[0].args[0].value = Infinity },
                node => { delete node.args[0].args[0] },
                node => { node.kwargs = { x: 1 } },
                node => { node._varRef = 'other' }
            ]) {
                const damaged = build(expr, 'return a')
                change(amount(damaged))
                assert.ok(save(damaged).includes(expr))
            }
            for (const signal of ['sin(cos(v))', 'midi(channel: 1)']) {
                assert.ok(save(build(expr, 'return a', signal)).includes(expr))
            }
            for (const nested of ['sin(cos(s))', 'snoise(x: s)']) {
                const other = call('w', 'r', nested)
                assert.ok(save(build(other, 'return a')).includes(other))
            }
        })
    }
})

describe('dependent signals alongside a removed vec2 range of a retained numeric map', () => {
    const program = source => {
        const p = compile(source)
        assert.deepEqual(p.diagnostics, [])
        return p
    }
    const save = (p, ...names) => unparse({ ...p, vars: p.vars.filter(v => v.name === 'a' || names.includes(v.name)) })
    const argsOf = p => {
        const result = findReturnPlan(p).value
        return (result.properties?.c ?? result).args
    }
    const build = (range, expr, body, value = 'cos(s)', signal = 'sin(v)') =>
        program('search synth\nlet x = 0.7\nlet v = 0.4\nlet s = ' + signal + '\nlet t = cos(x)\nlet u = ' + value
            + '\nlet r = ' + range + '\nlet a = ' + expr + '\n' + body + '\nrender(o0)')
    const call = (side, range, amount) => side ? 'map(' + amount + ', vec2(0, 1), ' + range + ')'
        : 'map(' + amount + ', ' + range + ', vec2(1, 2))'
    const vector = (side, item, both) => 'vec2(' + (side && !both ? '1' : item) + ', ' + (!side && !both ? '1' : item) + ')'
    const literal = side => side ? 'vec2(0, 1)' : 'vec2(1, 2)'
    const opposite = (side, range, amount) => side ? 'map(' + amount + ', r, ' + range + ')' : 'map(' + amount + ', ' + range + ', r)'
    const paired = (side, amount) => side ? 'map(' + amount + ', y, r)' : 'map(' + amount + ', r, y)'
    const withLiteral = (value, side) => value + '\nlet y = ' + literal(side)
    const scalarRange = (side, range, amount, ref = 'x') => side ? 'map(' + amount + ', vec2(' + ref + ', 1), ' + range + ')'
        : 'map(' + amount + ', ' + range + ', vec2(1, ' + ref + '))'
    const removedScalar = side => side ? 'vec2(x, 1)' : 'vec2(1, x)'
    const withScalar = (value, side) => value + '\nlet y = ' + removedScalar(side)
    const adjacent = (slot, item, ref) => slot ? 'vec2(' + ref + ', ' + item + ')' : 'vec2(' + item + ', ' + ref + ')'
    for (const stmt of ['return a', 'return {c: a}']) {
        for (const [value, expected] of [
            ['cos(s)', 'cos(sin(0.4))'],
            ['snoise(s, x)', 'snoise(sin(0.4), 0.7)'],
            ['snoise(s, t)', 'snoise(sin(0.4), cos(0.7))'],
            ['snoise(s, s)', 'snoise(sin(0.4), sin(0.4))']
        ]) {
            for (const side of [0, 1]) {
                for (const both of [false, true]) {
                    for (const item of ['u', value]) {
                        const range = vector(side, item, both)
                        const repeat = (repeated, ref, index) => (pos, output, input) => {
                            const sibling = ref ? adjacent(index ?? (1 - pos), expected, ref) : vector(1 - pos, expected, repeated)
                            return 'map(' + input + ', ' + (pos ? sibling + ', ' + output : output + ', ' + sibling) + ')'
                        }
                        for (const amount of ['sin(x)', 'cos(x)']) {
                            const slot = both ? 1 - side : side
                            for (const [removed, expr, source = value, restored = call, output = vector(side, expected, both)] of [
                                [range, paired(side, amount), value + '\nlet y = ' + vector(1 - side, item, false), repeat(false)],
                                [range, paired(side, amount), value + '\nlet y = ' + vector(1 - side, item, true), repeat(true)],
                                [range, opposite(1 - side, vector(1 - side, item, false), amount), value, repeat(false)],
                                [range, opposite(1 - side, vector(1 - side, item, true), amount), value, repeat(true)],
                                [adjacent(slot, item, 'x'), paired(side, amount), value + '\nlet y = ' + vector(1 - side, item, false),
                                    repeat(false), adjacent(slot, expected, '0.7')],
                                [vector(slot, item, false), paired(side, amount), value + '\nlet y = ' + adjacent(1 - side, item, 'v'),
                                    repeat(false, '0.4'), vector(slot, expected, false)],
                                [adjacent(slot, item, 'x'), opposite(1 - side, vector(1 - side, item, false), amount),
                                    value, repeat(false), adjacent(slot, expected, '0.7')],
                                [vector(slot, item, false), opposite(1 - side, adjacent(1 - side, item, 'v'), amount),
                                    value, repeat(false, '0.4'), vector(slot, expected, false)],
                                [adjacent(slot, item, 'x'), paired(side, amount), value + '\nlet y = ' + adjacent(1 - side, item, 'x'),
                                    repeat(false, '0.7'), adjacent(slot, expected, '0.7')],
                                [adjacent(slot, item, 'x'), paired(side, amount), value + '\nlet y = ' + vector(1 - side, item, true),
                                    repeat(true), adjacent(slot, expected, '0.7')],
                                [vector(side, item, true), paired(side, amount), value + '\nlet y = ' + adjacent(slot, item, 'x'),
                                    repeat(false, '0.7', slot), vector(side, expected, true)],
                                [adjacent(slot, item, 'x'), opposite(1 - side, vector(1 - side, item, true), amount),
                                    value, repeat(true), adjacent(slot, expected, '0.7')],
                                [vector(side, item, true), opposite(1 - side, adjacent(slot, item, 'x'), amount),
                                    value, repeat(false, '0.7', slot), vector(side, expected, true)],
                                [adjacent(slot, item, 'x'), opposite(1 - side, adjacent(1 - side, item, 'x'), amount),
                                    value, repeat(false, '0.7'), adjacent(slot, expected, '0.7')],
                                [adjacent(slot, item, 'x'), opposite(1 - side, adjacent(side, item, 'x'), amount),
                                    value, repeat(false, '0.7', side), adjacent(slot, expected, '0.7')],
                                [range, call(side, 'r', amount)],
                                [adjacent(slot, item, 'x'), call(side, 'r', amount), value, call, adjacent(slot, expected, '0.7')],
                                [literal(side), opposite(side, range, amount)],
                                [literal(side), opposite(side, adjacent(slot, item, 'x'), amount), value, call, adjacent(slot, expected, '0.7')],
                                [range, paired(side, amount), withLiteral(value, side)],
                                [adjacent(slot, item, 'x'), paired(side, amount), withLiteral(value, side), call, adjacent(slot, expected, '0.7')],
                                [adjacent(slot, item, 'x'), scalarRange(side, 'r', amount), value, scalarRange, adjacent(slot, expected, '0.7')],
                                [removedScalar(side), opposite(side, adjacent(slot, item, 'x'), amount), value, scalarRange, adjacent(slot, expected, '0.7')],
                                [range, scalarRange(side, 'r', amount), value, scalarRange],
                                [removedScalar(side), opposite(side, range, amount), value, scalarRange],
                                [range, paired(side, amount), withScalar(value, side), scalarRange],
                                [adjacent(slot, item, 'x'), paired(side, amount), withScalar(value, side), scalarRange, adjacent(slot, expected, '0.7')]
                            ]) {
                                const expanded = restored(side, output, amount.replace('x', '0.7'), '0.7')
                                it('restores ' + removed + ' in ' + expr + ' with ' + source.replace('\n', ', ') + ' and ' + stmt, () => {
                                    const part = 'part q { if (true) { ' + stmt + ' } }\nmaybe(0) { use(q, _id: "first") }'
                                    for (const body of [stmt, 'maybe(0) { ' + stmt + ' }', part, part + '\nuse(q, _id: "last")']) {
                                        const p = build(removed, expr, body, source)
                                        const live = unparse(p)
                                        assert.ok(live.includes(expr))
                                        const text = save(p)
                                        assert.ok(text.includes(expanded), text)
                                        const reopened = program(text)
                                        assert.equal(unparse(reopened), text)
                                        assert.equal(unparse(p), live)
                                        assert.deepEqual(reopened.compileDecisions, p.compileDecisions)
                                    }
                                })
                            }
                        }
                        for (const amount of ['0.5', 'x']) {
                            const slot = both ? 1 - side : side
                            const other = vector(1 - side, item, !both)
                            for (const [removed, expr, source = value, restored = call, index = side, output = vector(side, expected, both)] of [
                                [range, paired(side, amount), value + '\nlet y = ' + other, repeat(!both)],
                                [range, opposite(1 - side, other, amount), value, repeat(!both)],
                                [adjacent(slot, item, 'x'), paired(side, amount), value + '\nlet y = ' + vector(1 - side, item, false),
                                    repeat(false), slot, adjacent(slot, expected, '0.7')],
                                [adjacent(slot, item, 'x'), paired(side, amount), value + '\nlet y = ' + vector(1 - side, item, true),
                                    repeat(true), slot, adjacent(slot, expected, '0.7')],
                                [adjacent(slot, item, 'x'), opposite(1 - side, vector(1 - side, item, true), amount), value,
                                    repeat(true), slot, adjacent(slot, expected, '0.7')],
                                [vector(1 - side, item, true), opposite(side, adjacent(slot, item, 'x'), amount), value,
                                    repeat(true), slot, adjacent(slot, expected, '0.7')],
                                [adjacent(slot, item, 'x'), paired(side, amount), value + '\nlet y = ' + adjacent(1 - side, item, 'x'),
                                    repeat(false, '0.7'), slot, adjacent(slot, expected, '0.7')],
                                [adjacent(slot, item, 'x'), opposite(1 - side, adjacent(1 - side, item, 'x'), amount), value,
                                    repeat(false, '0.7'), slot, adjacent(slot, expected, '0.7')],
                                [adjacent(slot, item, 'x'), opposite(1 - side, vector(1 - side, item, false), amount), value,
                                    repeat(false), slot, adjacent(slot, expected, '0.7')],
                                [vector(1 - side, item, false), opposite(side, adjacent(slot, item, 'x'), amount), value,
                                    repeat(false), slot, adjacent(slot, expected, '0.7')],
                                [range, call(side, 'r', amount)],
                                [literal(side), opposite(side, range, amount)],
                                [range, paired(side, amount), withLiteral(value, side)],
                                [range, scalarRange(side, 'r', amount), value, scalarRange],
                                [removedScalar(side), opposite(side, range, amount), value, scalarRange],
                                [range, paired(side, amount), withScalar(value, side), scalarRange],
                                [adjacent(slot, item, 'x'), call(side, 'r', amount), value, call, slot, adjacent(slot, expected, '0.7')],
                                [literal(side), opposite(side, adjacent(slot, item, 'x'), amount), value, call, slot, adjacent(slot, expected, '0.7')],
                                [adjacent(slot, item, 'x'), paired(side, amount), withLiteral(value, side), call, slot, adjacent(slot, expected, '0.7')],
                                [adjacent(slot, item, 'x'), scalarRange(side, 'r', amount), value, scalarRange, slot, adjacent(slot, expected, '0.7')],
                                [removedScalar(side), opposite(side, adjacent(slot, item, 'x'), amount), value, scalarRange, slot, adjacent(slot, expected, '0.7')],
                                [adjacent(slot, item, 'x'), paired(side, amount), withScalar(value, side), scalarRange, slot, adjacent(slot, expected, '0.7')]
                            ]) {
                                it('restores ' + removed + ' in ' + expr + ' for ' + source.replace('\n', ', ') + ' and ' + stmt, () => {
                                    const part = 'part q { if (true) { ' + stmt + ' } }\nmaybe(0) { use(q, _id: "first") }'
                                    for (const body of [stmt, 'maybe(0) { ' + stmt + ' }', part, part + '\nuse(q, _id: "last")']) {
                                        const p = build(removed, expr, body, source)
                                        const live = unparse(p)
                                        assert.ok(live.includes('let a = ' + expr))
                                        const text = save(p)
                                        const reopened = program(text)
                                        const node = argsOf(program(text.replace('maybe(0)', 'maybe(1)')))[side + 1]
                                        assert.equal(node.type, 'Call', text)
                                        assert.equal(node.args[index].type, 'Call', text)
                                        assert.equal(node.args[index].args[0].name, 'sin')
                                        assert.ok(text.includes(restored(side, output, amount === 'x' ? '0.7' : amount, '0.7')), text)
                                        assert.equal(unparse(reopened), text)
                                        assert.equal(unparse(p), live)
                                        assert.deepEqual(reopened.compileDecisions, p.compileDecisions)
                                    }
                                })
                            }
                        }
                    }
                }
            }
        }
    }
    for (const [item, inline] of [['u', false], ['cos(s)', false], ['u', true], ['cos(s)', true]]) {
        const range = vector(0, item, false)
        const removed = inline ? literal(0) : range
        const expr = inline ? opposite(0, range, 'x') : call(0, 'r', 'x')
        const expanded = call(0, vector(0, 'cos(sin(0.4))', false), '0.7')
        it('preserves partial, visible and rebound inputs for ' + range + ' in ' + expr, () => {
            const p = build(removed, expr, 'return a')
            assert.ok(save(p, 'x', 'v', 's').includes(call(0, 'vec2(cos(s), 1)', 'x')))
            assert.ok(save(p, 'v', 's', 'u').includes(call(0, range, '0.7')))
            const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: inline ? ['r', 'x', 'u', 's'] : ['r', 'x'] })
            assert.ok(visible.includes(expr), visible)
            const local = save(build(removed, expr, 'if (true) { let s = cos(1)\nreturn a }'))
            assert.ok(local.includes(expanded), local)
            const rebound = build(removed, expr, 'let r = vec2(2, 2)\nlet u = sin(1)\nlet s = sin(v)\nreturn a')
            const text = unparse({ ...rebound, vars: rebound.vars.slice(-4) })
            assert.ok(text.includes(expanded), text)
            assert.equal(unparse(program(text)), text)
            const marked = range.replace(item, '/* item */ ' + item)
            const annotated = inline ? build(removed, opposite(0, marked, 'x').replace(', r)', ', /* ref */ r)'), 'return a')
                : build(marked, call(0, '/* ref */ r', 'x'), 'return a')
            const saved = save(annotated)
            for (const tag of ['/* item */', '/* ref */']) assert.equal(saved.split(tag).length, 2)
            assert.equal(unparse(program(saved)), saved)
        })
        it('keeps the original map for conflicting or malformed ' + range + ' in ' + expr, () => {
            const shared = build(removed, expr, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")')
            argsOf(shared)[1].args[0].args[0].args[0].value = 0.9
            assert.ok(save(shared).includes(expr))
            for (const change of [
                node => { node._varRef = 'other' },
                node => { node.args[0].args[0]._varRef = 'other' },
                node => { delete node.args[0].args[0].args[0] },
                node => { node.args[0].kwargs = { x: 1 } },
                node => { node.args[1].value = 2 }
            ]) {
                const damaged = build(removed, expr, 'return a')
                change(argsOf(damaged)[1])
                assert.ok(save(damaged).includes(expr))
            }
            if (inline) {
                const numeric = build('vec2(x, 2)', expr, 'return a')
                assert.ok(save(numeric).includes(expanded.replace('vec2(1, 2)', 'vec2(0.7, 2)')))
                for (const other of ['vec2(x, v)', 'vec2(u, 1)', 'vec2(1, cos(x))']) {
                    const expected = item === 'u' && other === 'vec2(u, 1)'
                        ? 'map(0.7, vec2(cos(sin(0.4)), 1), vec2(cos(sin(0.4)), 1))' : expr
                    assert.ok(save(build(other, expr, 'return a')).includes(expected))
                }
                const signal = opposite(0, range, 'sin(x)')
                assert.ok(save(build(removed, signal, 'return a')).includes('map(sin(0.7), vec2(cos(sin(0.4)), 1), vec2(1, 2))'))
            } else {
                const alias = 'map(x, r, vec2(x, 2))'
                assert.ok(save(build(removed, alias, 'return a')).includes(expanded.replace('vec2(1, 2)', 'vec2(0.7, 2)')))
                const twice = save(build(range, 'map(x, r, r)', 'return a'))
                assert.ok(twice.includes('map(0.7, vec2(cos(sin(0.4)), 1), vec2(cos(sin(0.4)), 1))'))
                const signal = call(0, 'r', 'sin(x)')
                assert.ok(save(build(removed, signal, 'return a')).includes('map(sin(0.7), vec2(cos(sin(0.4)), 1), vec2(1, 2))'))
                const unsupported = 'map(x, r, vec2(s, 2))'
                assert.ok(save(build(removed, unsupported, 'return a')).includes(unsupported))
            }
        })
    }
    for (const [item, alias] of [['u', false], ['cos(s)', false], ['u', true], ['cos(s)', true]]) {
        const range = vector(0, item, false)
        const expr = paired(0, 'x')
        const source = alias ? withScalar('cos(s)', 0) : withLiteral('cos(s)', 0)
        const expected = alias ? scalarRange : call
        const expanded = expected(0, 'vec2(cos(sin(0.4)), 1)', '0.7', '0.7')
        const label = item + ' and ' + (alias ? removedScalar(0) : literal(0))
        it('preserves partial bindings, comments and shadowing with two removed ranges for ' + label, () => {
            const p = build(range, expr, 'return a', source)
            assert.ok(save(p, 'r', 'x', 'v', 's', 'u').includes(expected(0, 'r', 'x')))
            assert.ok(save(p, 'y', 'x', 'v', 's').includes('map(x, vec2(cos(s), 1), y)'))
            const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['r', 'y', 'x'] })
            assert.ok(visible.includes(expr), visible)
            const local = save(build(range, expr, 'if (true) { let y = vec2(2, 3)\nreturn a }', source))
            assert.ok(local.includes(expanded), local)
            const rebound = build(range, expr, 'let y = vec2(1, 2)\nlet r = vec2(2, 2)\nlet s = sin(v)\nreturn a', source)
            const text = unparse({ ...rebound, vars: rebound.vars.slice(-4) })
            assert.ok(text.includes(expanded), text)
            assert.equal(unparse(program(text)), text)
            const annotated = build(range, 'map(x, /* r */ r, /* y */ y)', 'return a', source)
            const saved = save(annotated)
            for (const tag of ['/* r */', '/* y */']) assert.equal(saved.split(tag).length, 2)
            assert.equal(unparse(program(saved)), saved)
        })
        it('preserves both references when the ranges disagree for ' + label, () => {
            const shared = build(range, expr, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")', source)
            argsOf(shared)[1].args[0].args[0].args[0].value = 0.9
            assert.ok(save(shared).includes(expr))
            for (const change of [
                args => { args[2].args[alias ? 0 : 1].value = 3 },
                args => { args[2].args[1]._varRef = 'v' },
                args => { args[1]._varRef = 'y' },
                args => { args[1].args[0].args[0]._varRef = 't' },
                args => { delete args[1].args[0].args[0] }
            ]) {
                const p = build(range, expr, 'return a', source)
                change(argsOf(p))
                assert.ok(save(p).includes(expr))
            }
            const numeric = build(range, expr, 'return a', 'cos(s)\nlet y = vec2(x, 2)')
            assert.ok(save(numeric).includes('map(0.7, vec2(cos(sin(0.4)), 1), vec2(0.7, 2))'))
            for (const second of ['vec2(1, u)', 'vec2(x, v)', 'vec2(x, x)']) {
                const p = build(range, expr, 'return a', 'cos(s)\nlet y = ' + second)
                const expected = item === 'u' && second === 'vec2(1, u)'
                    ? 'map(0.7, vec2(cos(sin(0.4)), 1), vec2(1, cos(sin(0.4))))' : expr
                assert.ok(save(p).includes(expected))
            }
            const signal = paired(0, 'sin(x)')
            const restored = expected(0, 'vec2(cos(sin(0.4)), 1)', 'sin(0.7)', '0.7')
            assert.ok(save(build(range, signal, 'return a', source)).includes(restored))
        })
    }
    for (const item of ['u', 'snoise(s, x)']) {
        const range = vector(0, item, false)
        const expr = scalarRange(0, 'r', 'x')
        const value = 'snoise(s, x)'
        const expanded = scalarRange(0, 'vec2(snoise(sin(0.4), 0.7), 1)', '0.7', '0.7')
        it('preserves visible and shadowed scalar aliases opposite ' + range, () => {
            const p = build(range, expr, 'return a', value)
            assert.ok(save(p, 'x', 's', 'v').includes(scalarRange(0, 'vec2(snoise(s, x), 1)', 'x')))
            const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['r', 'x'] })
            assert.ok(visible.includes(expr), visible)
            const local = save(build(range, expr, 'if (true) { let x = 0.2\nreturn a }', value))
            assert.ok(local.includes(expanded), local)
            const rebound = build(range, expr, 'let x = 0.7\nlet r = vec2(1, 1)\nreturn a', value)
            const text = unparse({ ...rebound, vars: rebound.vars.slice(-3) })
            assert.ok(text.includes(expanded), text)
            assert.equal(unparse(program(text)), text)
            const marked = build(range, scalarRange(0, '/* range */ r', 'x', '/* child */ x'), 'return a', value)
            const saved = save(marked)
            for (const tag of ['/* range */', '/* child */']) assert.equal(saved.split(tag).length, 2)
            assert.equal(unparse(program(saved)), saved)
        })
        it('preserves the original map for conflicting scalar ranges opposite ' + range, () => {
            const shared = build(range, expr, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")', value)
            argsOf(shared)[2].args[1].value = 0.2
            assert.ok(save(shared).includes(expr))
            for (const change of [
                args => { args[2].args[1]._varRef = 'v' },
                args => { args[2].args[0].value = 3 },
                args => { args[1].args[0].args[0]._varRef = 't' },
                args => { delete args[2].args[1] }
            ]) {
                const p = build(range, expr, 'return a', value)
                change(argsOf(p))
                assert.ok(save(p).includes(expr))
            }
            for (const excluded of [scalarRange(0, 'r', 'x', 'cos(x)'), 'map(x, r, vec2(x, v))']) {
                assert.ok(save(build(range, excluded, 'return a', value)).includes(excluded))
            }
        })
    }
    for (const item of ['u', 'snoise(s, x)']) {
        const range = vector(0, item, false)
        const expr = opposite(0, range, 'x')
        const buildScalar = body => build(removedScalar(0), expr, body, 'snoise(s, x)')
        const expanded = scalarRange(0, 'vec2(snoise(sin(0.4), 0.7), 1)', '0.7', '0.7')
        it('preserves scalar range bindings opposite inline ' + item, () => {
            const p = buildScalar('return a')
            assert.ok(save(p, 'x', 'v', 's').includes(scalarRange(0, 'vec2(snoise(s, x), 1)', 'x')))
            const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['r', 'x', 's', 'u'] })
            assert.ok(visible.includes(expr), visible)
            const local = save(buildScalar('if (true) { let x = 0.9\nreturn a }'))
            assert.ok(local.includes(expanded), local)
            const rebound = buildScalar('let x = 0.7\nlet r = vec2(2, 2)\nreturn a')
            const text = unparse({ ...rebound, vars: rebound.vars.slice(-3) })
            assert.ok(text.includes(expanded), text)
            assert.equal(unparse(program(text)), text)
            const marked = build('vec2(1, /* child */ x)', expr.replace(', r)', ', /* range */ r)'), 'return a', 'snoise(s, x)')
            const saved = save(marked)
            for (const tag of ['/* range */', '/* child */']) assert.equal(saved.split(tag).length, 2)
            assert.equal(unparse(program(saved)), saved)
        })
        it('retains conflicting scalar range references opposite inline ' + item, () => {
            const shared = buildScalar('part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")')
            argsOf(shared)[2].args[1].value = 0.2
            assert.ok(save(shared).includes(expr))
            for (const change of [
                args => { args[2].args[1]._varRef = 'v' },
                args => { args[2].args[0].value = 3 },
                args => { args[1].args[0].args[0]._varRef = 't' },
                args => { delete args[2].args[1] }
            ]) {
                const p = buildScalar('return a')
                change(argsOf(p))
                assert.ok(save(p).includes(expr))
            }
            const signal = opposite(0, range, 'sin(x)')
            const restored = scalarRange(0, 'vec2(snoise(sin(0.4), 0.7), 1)', 'sin(0.7)', '0.7')
            assert.ok(save(build(removedScalar(0), signal, 'return a', 'snoise(s, x)')).includes(restored))
        })
    }
    for (const [item, inline, whole] of [
        ['u', false], ['snoise(s, x)', false], ['u', true], ['snoise(s, x)', true],
        ['u', false, true], ['snoise(s, x)', false, true]
    ]) {
        const range = adjacent(0, item, 'x')
        const removed = inline ? literal(0) : range
        const expr = whole ? paired(0, 'x') : inline ? opposite(0, range, 'x') : call(0, 'r', 'x')
        const value = whole ? withLiteral('snoise(s, x)', 0) : 'snoise(s, x)'
        const expanded = call(0, 'vec2(snoise(sin(0.4), 0.7), 0.7)', '0.7')
        it('preserves the scalar beside a dependent signal in ' + range + ' in ' + expr, () => {
            const p = build(removed, expr, 'return a', value)
            assert.ok(save(p, 'x', 'v', 's').includes(call(0, 'vec2(snoise(s, x), x)', 'x')))
            const names = whole ? ['x', 'r', 'y'] : inline ? ['x', 'r', 'u', 's'] : ['x', 'r']
            const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: names })
            assert.ok(visible.includes(expr), visible)
            const local = save(build(removed, expr, 'if (true) { let x = 0.8\nreturn a }', value))
            assert.ok(local.includes(expanded), local)
            for (const replacement of ['0.7', '0.2']) {
                const rebound = build(removed, expr, 'let x = ' + replacement + '\nreturn a', value)
                const text = unparse({ ...rebound, vars: rebound.vars.slice(-2) })
                assert.ok(text.includes(expanded), text)
                assert.equal(unparse(program(text)), text)
            }
            const marked = adjacent(0, item, '/* scalar */ x')
            const annotated = inline
                ? build(removed, opposite(0, marked, 'x').replace(', r)', ', /* range */ r)'), 'return a', value)
                : build(marked, expr.replace(', r,', ', /* range */ r,'), 'return a', value)
            const text = save(annotated)
            for (const tag of ['/* scalar */', '/* range */']) assert.equal(text.split(tag).length, 2)
            assert.equal(unparse(program(text)), text)
        })
        it('keeps conflicting and unsupported adjacent references in ' + range + ' in ' + expr, () => {
            const shared = build(removed, expr, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")', value)
            argsOf(shared)[1].args[1].value = 0.2
            assert.ok(save(shared).includes(expr))
            for (const change of [
                args => { args[1].args[1]._varRef = 'v' },
                args => { args[1].args[1].value = 0.4 },
                args => { delete args[1].args[1] },
                args => { args[2].args[1].value = 3 },
                args => { args[1].args[0].args[0]._varRef = 't' }
            ]) {
                const p = build(removed, expr, 'return a', value)
                change(argsOf(p))
                assert.ok(save(p).includes(expr))
            }
            if (inline) {
                for (const other of ['vec2(1, v)', 'vec2(x, v)', 'vec2(s, 1)']) {
                    assert.ok(save(build(other, expr, 'return a', value)).includes(expr))
                }
                const signal = opposite(0, range, 'sin(x)')
                assert.ok(save(build(removed, signal, 'return a', value)).includes(call(0, 'vec2(snoise(sin(0.4), 0.7), 0.7)', 'sin(0.7)')))
                return
            }
            if (whole) {
                for (const other of ['vec2(1, v)', 'vec2(x, x)', 'vec2(1, s)']) {
                    const p = build(range, expr, 'return a', 'snoise(s, x)\nlet y = ' + other)
                    assert.ok(save(p).includes(expr))
                }
                const signal = paired(0, 'sin(x)')
                assert.ok(save(build(range, signal, 'return a', value)).includes(call(0, 'vec2(snoise(sin(0.4), 0.7), 0.7)', 'sin(0.7)')))
                return
            }
            for (const excluded of [scalarRange(0, 'r', 'x', 'v'), 'map(x, r, vec2(x, v))']) {
                assert.ok(save(build(range, excluded, 'return a', value)).includes(excluded))
            }
            const signal = call(0, 'r', 'sin(x)')
            assert.ok(save(build(range, signal, 'return a', value)).includes(call(0, 'vec2(snoise(sin(0.4), 0.7), 0.7)', 'sin(0.7)')))
        })
    }
    for (const [item, inverse, whole] of [
        ['u', false], ['snoise(s, x)', false], ['snoise(s, t)', false],
        ['u', true], ['snoise(s, x)', true], ['snoise(s, t)', true],
        ['u', false, true], ['snoise(s, x)', false, true], ['snoise(s, t)', false, true]
    ]) {
        const range = adjacent(0, item, 'x')
        const removed = inverse ? removedScalar(0) : range
        const expr = whole ? paired(0, 'x') : inverse ? opposite(0, range, 'x') : scalarRange(0, 'r', 'x')
        const label = item + ' in ' + expr
        const value = whole ? withScalar('snoise(s, x)', 0) : 'snoise(s, x)'
        const nested = item === 'snoise(s, t)' ? 'cos(0.7)' : '0.7'
        const expanded = 'vec2(snoise(sin(0.4), ' + nested + '), 0.7)'
        it('keeps each scalar captured across ranges for ' + label, () => {
            const p = build(removed, expr, 'return a', value)
            assert.ok(save(p, 'x', 'v', 's', 'u', 't').includes(scalarRange(0, range, 'x')))
            const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['x', 'r', 'y', 's', 't', 'u'] })
            assert.ok(visible.includes(expr), visible)
            const local = save(build(removed, expr, 'if (true) { let x = 0.9\nreturn a }', value))
            assert.ok(local.includes(scalarRange(0, expanded, '0.7', '0.7')), local)
            for (const replacement of ['0.2', '0.7']) {
                const rebound = build(removed + '\nlet x = ' + replacement, expr, 'return a', value)
                const text = save(rebound)
                const captured = inverse ? adjacent(0, 'snoise(sin(0.4), ' + (item === value ? replacement : nested) + ')', replacement) : expanded
                assert.ok(text.includes(scalarRange(0, captured, replacement, inverse || whole ? '0.7' : replacement)), text)
                assert.equal(unparse(program(text)), text)
                if (whole) {
                    const beforeRange = build(range, expr, 'return a', value + '\nlet x = ' + replacement)
                    const saved = save(beforeRange)
                    const inner = item === 'snoise(s, x)' ? replacement : nested
                    const expected = adjacent(0, 'snoise(sin(0.4), ' + inner + ')', replacement)
                    assert.ok(saved.includes(scalarRange(0, expected, replacement, '0.7')), saved)
                    assert.equal(unparse(program(saved)), saved)
                }
            }
            const marked = adjacent(0, item, '/* a */ x')
            const annotated = whole
                ? build(marked, expr, 'return a', 'snoise(s, x)\nlet y = vec2(1, /* b */ x)')
                : inverse
                ? build('vec2(1, /* b */ x)', opposite(0, marked, 'x'), 'return a', value)
                : build(marked, scalarRange(0, 'r', 'x', '/* b */ x'), 'return a', value)
            const text = save(annotated)
            for (const tag of ['/* a */', '/* b */']) assert.equal(text.split(tag).length, 2)
            assert.equal(unparse(program(text)), text)
        })
        it('rejects conflicting reads across the map ranges for ' + label, () => {
            const shared = build(removed, expr, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")', value)
            argsOf(shared)[2].args[1].value = 42
            assert.ok(save(shared).includes(expr))
            for (const change of [
                args => { args[1].args[1].value = 42 },
                args => { args[2].args[1].value = 42 },
                args => { args[2].args[1]._varRef = 'v' },
                args => { args[2].args[0].value = 42 },
                args => { delete args[1].args[1] },
                args => {
                    const input = args[1].args[0].args[1]
                    const x = input.type === 'Call' ? input.args[0] : input
                    x.value = 42
                }
            ]) {
                const p = build(removed, expr, 'return a', value)
                change(argsOf(p))
                assert.ok(save(p).includes(expr))
            }
            const signal = whole ? paired(0, 'sin(x)') : inverse ? opposite(0, range, 'sin(x)') : scalarRange(0, 'r', 'sin(x)')
            const restored = scalarRange(0, expanded, 'sin(0.7)', '0.7')
            assert.ok(save(build(removed, signal, 'return a', value)).includes(restored))
        })
    }
    for (const item of ['u', 'cos(s)']) {
        const range = vector(0, item, false)
        const source = 'cos(s)\nlet y = ' + vector(1, item, false)
        const expr = paired(0, 'x')
        it('preserves the captured inputs of two ranges sharing ' + item, () => {
            const p = build(range, expr, 'return a', source)
            const expanded = 'map(0.7, vec2(cos(sin(0.4)), 1), vec2(1, cos(sin(0.4))))'
            assert.ok(save(p).includes(expanded))
            assert.ok(save(p, 'x', 'v', 's', 'u', 'r').includes('map(x, r, ' + vector(1, item, false) + ')'))
            assert.ok(save(p, 'x', 'v', 's', 'u', 'y').includes('map(x, ' + range + ', y)'))
            const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['x', 'r', 'y'] })
            assert.ok(visible.includes(expr))
            const local = build(range, expr, 'if (true) { let y = vec2(2, 3)\nreturn a }', source)
            assert.ok(save(local).includes(expanded))
            const rebound = build(range, expr, 'let y = vec2(1, 2)\nlet u = sin(v)\nreturn a', source)
            assert.ok(unparse({ ...rebound, vars: rebound.vars.slice(-3) }).includes(expanded))
            const marked = save(build(range, 'map(x, /* r */ r, /* y */ y)', 'return a', source))
            for (const tag of ['/* r */', '/* y */']) assert.equal(marked.split(tag).length, 2)
            assert.equal(unparse(program(marked)), marked)
        })
        it('requires the same signal and matching captures across both ranges for ' + item, () => {
            const rebind = item === 'u' ? 'u = cos(s)' : 's = sin(v)'
            for (const other of [source + '\nlet ' + rebind, 'cos(s)\nlet y = vec2(1, ' + (item === 'u' ? 'cos(s)' : 'u') + ')',
                'cos(s)\nlet y = vec2(1, sin(s))']) {
                assert.ok(save(build(range, expr, 'return a', other)).includes(expr))
            }
            const scalar = build(range, expr, 'return a', 'cos(s)\nlet y = vec2(x, ' + item + ')')
            assert.ok(save(scalar).includes('map(0.7, vec2(cos(sin(0.4)), 1), vec2(0.7, cos(sin(0.4))))'))
            const shared = build(range, expr, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")', source)
            argsOf(shared)[1].args[0].args[0].args[0].value = 42
            assert.ok(save(shared).includes(expr))
            for (const change of [
                args => { args[0].value = 42 },
                args => { args[1].args[1].value = 42 },
                args => { args[2].args[1].args[0]._varRef = 't' },
                args => { delete args[2].args[1].args[0] },
                args => {
                    args[1].args[0].args[0].args[0].value = 42
                    args[2].args[1].args[0].args[0].value = 42
                }
            ]) {
                const p = build(range, expr, 'return {c: a}', source)
                change(argsOf(p))
                assert.ok(save(p).includes(expr))
            }
        })
    }
    for (const item of ['u', 'cos(s)']) {
        const range = vector(0, item, false)
        const inline = vector(1, item, false)
        const expr = opposite(1, inline, 'x')
        it('preserves visible and local inputs shared with an inline range for ' + item, () => {
            const p = build(range, expr, 'return a')
            const expanded = 'map(0.7, vec2(cos(sin(0.4)), 1), vec2(1, cos(sin(0.4))))'
            assert.ok(save(p, 'v', 's', 'u', 'x', 'r').includes(expr))
            assert.ok(save(p, 'v', 's', 'x').includes('map(x, vec2(cos(s), 1), vec2(1, cos(s)))'))
            const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['x', 'r', 'u', 's'] })
            assert.ok(visible.includes(expr))
            assert.ok(save(build(range, expr, 'if (true) { let r = vec2(2, 3)\nreturn a }')).includes(expanded))
            const rebound = build(range, expr, 'let r = vec2(1, 2)\nlet u = sin(v)\nreturn a')
            assert.ok(unparse({ ...rebound, vars: rebound.vars.slice(-3) }).includes(expanded))
            const marked = save(build(range, expr.replace(', r, ', ', /* r */ r, ').replace('1, ', '1, /* i */ '), 'return a'))
            for (const tag of ['/* r */', '/* i */']) assert.equal(marked.split(tag).length, 2)
            assert.equal(unparse(program(marked)), marked)
        })
        it('rejects different captures or conflicting edits in an inline range for ' + item, () => {
            const shared = build(range, expr, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")')
            argsOf(shared)[2].args[1].args[0].args[0].value = 42
            assert.ok(save(shared).includes(expr))
            const visible = build(range, expr, 'return a', 'cos(s)', 'sin(1)')
            const args = argsOf(visible)
            args[1].args[0].args[0].args[0].value = 2
            args[2].args[1].args[0].args[0].value = 2
            assert.ok(save(visible, 'x', 's', 'u').includes(expr))
            const rebind = item === 'u' ? 'u = cos(s)' : 's = sin(v)'
            assert.ok(save(build(range + '\nlet ' + rebind, expr, 'return a')).includes(expr))
            for (const other of [item === 'u' ? 'cos(s)' : 'u', 'sin(s)', 'w']) {
                const mixed = opposite(1, vector(1, other, false), 'x')
                assert.ok(save(build(range, mixed, 'return a', 'cos(s)\nlet w = cos(s)')).includes(mixed))
            }
            const scalar = opposite(1, adjacent(1, item, 'x'), 'x')
            assert.ok(save(build(range, scalar, 'return a')).includes('map(0.7, vec2(cos(sin(0.4)), 1), vec2(0.7, cos(sin(0.4))))'))
            const amount = opposite(1, inline, 'sin(x)')
            assert.ok(save(build(range, amount, 'return a')).includes('map(sin(0.7), vec2(cos(sin(0.4)), 1), vec2(1, cos(sin(0.4))))'))
            for (const change of [
                args => { args[0].value = 42 },
                args => { args[2].args[0].value = 42 },
                args => { args[2].args[1].args[0]._varRef = 't' },
                args => { delete args[2].args[1].args[0] },
                args => {
                    args[1].args[0].args[0].args[0].value = 42
                    args[2].args[1].args[0].args[0].value = 42
                }
            ]) {
                const p = build(range, expr, 'return {c: a}')
                change(argsOf(p))
                assert.ok(save(p).includes(expr))
            }
        })
    }
    for (const item of ['u', 'snoise(s, x)']) {
        const range = adjacent(0, item, 'x')
        const expr = paired(0, 'x')
        const source = 'snoise(s, x)\nlet y = ' + vector(1, item, false)
        it('keeps separate amount, adjacent and signal captures for ' + item, () => {
            const p = build(range, expr, 'return a', source)
            assert.ok(save(p, 'r', 'v', 'x', 's', 'u').includes('map(x, r, ' + vector(1, item, false) + ')'))
            const signal = 'snoise(sin(0.4), 0.7)'
            const expanded = 'vec2(' + signal + ', 0.7), vec2(1, ' + signal + ')'
            const local = build(range, expr, 'if (true) { let x = 0.2\nreturn a }', source)
            assert.ok(save(local).includes('map(0.7, ' + expanded + ')'))
            const rebound = build(range + '\nlet x = 0.2', expr, 'return a', source)
            const saved = save(rebound)
            assert.ok(saved.includes('map(0.2, ' + expanded + ')'), saved)
            assert.equal(unparse(program(saved)), saved)
            const changed = build(range, expr, 'return a', source + '\nlet x = 0.2')
            if (item === 'u') {
                assert.ok(save(changed).includes('map(0.2, vec2(' + signal + ', 0.2), vec2(1, ' + signal + '))'))
            } else assert.ok(save(changed).includes(expr))
            const marked = save(build(adjacent(0, item, '/* scalar */ x'), expr, 'return a', source))
            assert.equal(marked.split('/* scalar */').length, 2)
            assert.equal(unparse(program(marked)), marked)
        })
        it('rejects mismatches around an adjacent scalar with two copies of ' + item, () => {
            const shared = build(range, expr, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")', source)
            argsOf(shared)[1].args[1].value = 42
            assert.ok(save(shared).includes(expr))
            for (const change of [
                args => { args[0].value = 42 },
                args => { args[1].args[1].value = 42 },
                args => { args[2].args[0].value = 42 },
                args => { delete args[1].args[1] },
                args => {
                    args[1].args[0].args[1].value = 42
                    args[2].args[1].args[1].value = 42
                }
            ]) {
                const p = build(range, expr, 'return {c: a}', source)
                change(argsOf(p))
                assert.ok(save(p).includes(expr))
                assert.ok(save(p, 'v', 'x', 's', 'u').includes(expr))
            }
            const different = build(range, expr, 'return a', 'snoise(s, x)\nlet y = ' + adjacent(1, item, 'v'))
            assert.ok(save(different).includes(expr))
            const visible = build(range, expr, 'return a', source, 'sin(1)')
            const nodes = argsOf(visible)
            nodes[1].args[0].args[0].args[0].value = 2
            nodes[2].args[1].args[0].args[0].value = 2
            assert.ok(save(visible, 'x', 's', 'u').includes(expr))
            const mixed = item === 'u' ? 'snoise(s, x)' : 'u'
            assert.ok(save(build(range, expr, 'return a', 'snoise(s, x)\nlet y = ' + vector(1, mixed, false))).includes(expr))
            const amount = paired(0, 'sin(x)')
            const signal = 'snoise(sin(0.4), 0.7)'
            assert.ok(save(build(range, amount, 'return a', source)).includes('map(sin(0.7), vec2(' + signal + ', 0.7), vec2(1, ' + signal + '))'))
        })
        const duplicate = vector(1, item, true)
        const repeatedSource = 'snoise(s, x)\nlet y = ' + duplicate
        it('preserves three matching signal captures beside an alias for ' + item, () => {
            const p = build(range, expr, 'return a', repeatedSource)
            const signal = 'snoise(sin(0.4), 0.7)'
            const expanded = (amount, left) => 'map(' + amount + ', vec2(' + signal + ', ' + left + '), ' + vector(1, signal, true) + ')'
            assert.ok(save(p).includes(expanded('0.7', '0.7')))
            assert.ok(save(p, 'r', 'v', 'x', 's', 'u').includes('map(x, r, ' + duplicate + ')'))
            const local = build(range, expr, 'if (true) { let u = sin(v)\nreturn a }', repeatedSource)
            assert.ok(save(local).includes(expanded('0.7', '0.7')))
            const rebound = build(range + '\nlet x = 0.3', expr, 'return a', repeatedSource)
            assert.ok(save(rebound).includes(expanded('0.3', '0.7')))
            const changed = build(range + '\nlet x = 0.3', expr, 'return a', repeatedSource + '\nlet x = 0.2')
            assert.ok(save(changed).includes(item === 'u' ? expanded('0.3', '0.2') : expr))
            const marked = save(build(range, expr, 'return a', 'snoise(s, x)\nlet y = vec2(' + item + ', /* second */ ' + item + ')'))
            assert.equal(marked.split('/* second */').length, 2)
            assert.equal(unparse(program(marked)), marked)
        })
        const tripleConflicts = [
            args => { args[0].value = 42 },
            args => { args[1].args[1].value = 42 },
            args => { args[1].args[0].args[1].value = 42 },
            args => { args[2].args[0].args[1].value = 42 },
            args => { args[2].args[1].args[1].value = 42 },
            args => { delete args[2].args[1] },
            args => {
                for (const input of [args[1].args[0], ...args[2].args]) input.args[0].args[0].value = 2
            }
        ]
        it('checks every copy of ' + item + ' against both retained range captures', () => {
            const shared = build(range, expr, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")', repeatedSource)
            argsOf(shared)[2].args[1].args[1].value = 42
            assert.ok(save(shared).includes(expr))
            for (const change of tripleConflicts) {
                const p = build(range, expr, 'return {c: a}', repeatedSource, 'sin(1)')
                change(argsOf(p))
                assert.ok(save(p).includes(expr))
                assert.ok(save(p, 'x', 's', 'u').includes(expr))
            }
            for (const other of [item === 'u' ? 'snoise(s, x)' : 'u', 'sin(s)', 'w']) {
                const mixed = 'snoise(s, x)\nlet w = snoise(s, x)\nlet y = vec2(' + item + ', ' + other + ')'
                assert.ok(save(build(range, expr, 'return a', mixed)).includes(expr))
            }
            const amount = paired(0, 'sin(x)')
            const signal = 'snoise(sin(0.4), 0.7)'
            const restored = 'map(sin(0.7), ' + adjacent(0, signal, '0.7') + ', ' + vector(1, signal, true) + ')'
            assert.ok(save(build(range, amount, 'return a', repeatedSource)).includes(restored))
        })
        for (const side of [0, 1]) {
            const value = 'snoise(s, x)'
            const sibling = adjacent(1, item, 'x')
            const captured = value + '\nlet y = ' + sibling
            const call = paired(side, 'cos(x)')
            const signals = args => [...args[1 + side].args, args[2 - side].args[1]]
            it('preserves distinct amount and range captures for ' + duplicate + ' in ' + call, () => {
                const p = build(duplicate, call, 'return a', captured)
                assert.ok(save(p, 'x', 'v', 's', 'u', 'r').includes(call.replace('y', sibling)))
                assert.ok(save(p, 'x', 'v', 's', 'u', 'y').includes(call.replace('r', duplicate)))
                const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['r', 'y', 'x'] })
                assert.ok(visible.includes(call))
                const signal = 'snoise(sin(0.4), 0.7)'
                const expanded = x => call.replace('x', x).replace('r', vector(0, signal, true)).replace('y', adjacent(1, signal, '0.7'))
                const local = save(build(duplicate, call, 'if (true) { let x = 0.3\nreturn a }', captured))
                assert.ok(local.includes(expanded('0.7')), local)
                const rebound = save(build(duplicate + '\nlet x = 0.2', call, 'return a', captured))
                assert.ok(rebound.includes(expanded('0.2')), rebound)
                assert.equal(unparse(program(rebound)), rebound)
                for (const x of ['0.3', '0.7']) {
                    const split = save(build(duplicate, call, 'return a', captured + '\nlet x = ' + x))
                    assert.ok(split.includes(item === 'u' ? expanded(x) : call), split)
                }
                const marked = save(build('vec2(' + item + ', /* second */ ' + item + ')',
                    call.replace('x', '/* x */ x').replace('r', '/* r */ r').replace('y', '/* y */ y'), 'return a', captured))
                for (const tag of ['/* x */', '/* r */', '/* y */', '/* second */']) assert.equal(marked.split(tag).length, 2)
                assert.equal(unparse(program(marked)), marked)
            })
            const checkConflicts = (removed, expr, source) => {
                const shared = build(removed, expr, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")', source)
                signals(argsOf(shared))[1].args[1].value = 42
                assert.ok(save(shared).includes(expr))
                const conflicts = [
                    args => { args[0].args[0].value = 42 },
                    args => { args[0].args[0]._varRef = 'v' },
                    args => { args[2 - side].args[0].value = 42 },
                    args => { args[2 - side].args[0]._varRef = 'v' },
                    args => { delete args[2 - side].args[0] },
                    args => { delete args[1 + side].args[1] },
                    args => {
                        for (const input of signals(args)) input.args[0].args[0].value = 2
                    },
                    args => {
                        args[0].args[0].value = args[2 - side].args[0].value = 42
                        for (const input of signals(args)) input.args[1].value = 42
                    }
                ]
                for (const index of [0, 1, 2]) {
                    conflicts.push(
                        args => { signals(args)[index].args[1].value = 42 },
                        args => { signals(args)[index].args[0]._varRef = 't' },
                        args => { signals(args)[index].args[0].args[0].value = 2 },
                        args => { delete signals(args)[index].args[1] }
                    )
                }
                for (const change of conflicts) {
                    const p = build(removed, expr, 'return {c: a}', source, 'sin(1)')
                    change(argsOf(p))
                    assert.ok(save(p).includes(expr))
                    assert.ok(save(p, 'x', 's', 'u').includes(expr))
                }
            }
            it('checks every signal and scalar capture in ' + call + ' with ' + duplicate, () => checkConflicts(duplicate, call, captured))
            it('requires matching signals in distinct detached ranges for ' + duplicate + ' in ' + call, () => {
                const rebind = item === 'u' ? 'u = ' + value : 's = sin(v)'
                assert.ok(save(build(duplicate, call, 'return a', captured + '\nlet ' + rebind)).includes(call))
                for (const other of [item === 'u' ? value : 'u', 'w', 'sin(s)', 'snoise(s, v)']) {
                    const mixed = value + '\nlet w = ' + value + '\nlet y = '
                    assert.ok(save(build(duplicate, call, 'return a', mixed + adjacent(1, other, 'x'))).includes(call))
                    for (const pair of [item + ', ' + other, other + ', ' + item]) {
                        assert.ok(save(build('vec2(' + pair + ')', call, 'return a', mixed + sibling)).includes(call))
                    }
                }
                for (const amount of ['t', 'sin(s)', 'sin(0.5)']) {
                    const excluded = paired(side, amount)
                    assert.ok(save(build(duplicate, excluded, 'return a', captured)).includes(excluded))
                }
            })
            for (const inlineDuplicate of [true, false]) {
                const removed = inlineDuplicate ? sibling : duplicate
                const inline = inlineDuplicate ? duplicate : sibling
                const pos = inlineDuplicate ? side : 1 - side
                const expr = opposite(pos, inline, 'cos(x)')
                it('keeps the scalar and signal captures in ' + expr + ' with ' + removed, () => {
                    const p = build(removed, expr, 'return a', value)
                    assert.ok(save(p, 'x', 'v', 's', 'u', 'r').includes(expr))
                    assert.ok(save(p, 'x', 'v', 's', 'u').includes(expr.replace('r', removed)))
                    const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['r', 'x', 's', 'u'] })
                    assert.ok(visible.includes(expr))
                    const signal = 'snoise(sin(0.4), 0.7)'
                    const expanded = x => call.replace('x', x).replace('r', vector(0, signal, true))
                        .replace('y', adjacent(1, signal, inlineDuplicate ? '0.7' : x))
                    const local = save(build(removed, expr, 'if (true) { let x = 0.3\nreturn a }', value))
                    assert.ok(local.includes(expanded('0.7')), local)
                    for (const x of ['0.2', '0.7']) {
                        const rebound = save(build(removed + '\nlet x = ' + x, expr, 'return a', value))
                        assert.ok(rebound.includes(item === 'u' ? expanded(x) : expr), rebound)
                        if (item === 'u') assert.equal(unparse(program(rebound)), rebound)
                    }
                    const marked = save(build(removed, expr.replace('x', '/* x */ x').replace('r', '/* r */ r'), 'return a', value))
                    for (const tag of ['/* x */', '/* r */']) assert.equal(marked.split(tag).length, 2)
                    assert.equal(unparse(program(marked)), marked)
                })
                it('rejects conflicting captures in ' + expr + ' with ' + removed, () => {
                    checkConflicts(removed, expr, value)
                    const rebind = item === 'u' ? 'u = ' + value : 's = sin(v)'
                    assert.ok(save(build(removed + '\nlet ' + rebind, expr, 'return a', value)).includes(expr))
                    for (const other of [item === 'u' ? value : 'u', 'w', 'sin(s)', 'snoise(s, v)']) {
                        const mixed = 'vec2(' + item + ', ' + other + ')'
                        const changed = inlineDuplicate ? opposite(pos, mixed, 'cos(x)') : expr
                        assert.ok(save(build(inlineDuplicate ? removed : mixed, changed, 'return a', value + '\nlet w = ' + value)).includes(changed))
                    }
                })
            }
        }
        for (const inlineDuplicate of [true, false]) {
            const removed = inlineDuplicate ? range : duplicate
            const inline = inlineDuplicate ? duplicate : range
            const call = opposite(inlineDuplicate ? 1 : 0, inline, 'x')
            const value = 'snoise(s, x)'
            const signal = 'snoise(sin(0.4), 0.7)'
            const expanded = amount => 'map(' + amount + ', ' + adjacent(0, signal, inlineDuplicate ? '0.7' : amount)
                + ', ' + vector(1, signal, true) + ')'
            it('preserves three signal captures across a removed range and ' + call, () => {
                const p = build(removed, call, 'return a', value)
                assert.ok(save(p).includes(expanded('0.7')))
                assert.ok(save(p, 'x', 'v', 's', 'u').includes('map(x, ' + range + ', ' + duplicate + ')'))
                const local = build(removed, call, 'if (true) { let u = sin(v)\nreturn a }', value)
                assert.ok(save(local).includes(expanded('0.7')))
                for (const amount of ['0.2', '0.7']) {
                    const rebound = save(build(removed + '\nlet x = ' + amount, call, 'return a', value))
                    assert.ok(rebound.includes(item === 'u' ? expanded(amount) : call), rebound)
                }
                const marked = save(build(removed, call.replace('r', '/* ref */ r'), 'return a', value))
                assert.equal(marked.split('/* ref */').length, 2)
                assert.equal(unparse(program(marked)), marked)
            })
            it('validates each of three signal slots in ' + call, () => {
                const shared = build(removed, call, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")', value)
                argsOf(shared)[2].args[1].args[1].value = 42
                assert.ok(save(shared).includes(call))
                for (const change of tripleConflicts) {
                    const p = build(removed, call, 'return {c: a}', value, 'sin(1)')
                    change(argsOf(p))
                    assert.ok(save(p).includes(call))
                    assert.ok(save(p, 'x', 's', 'u').includes(call))
                }
                for (const other of [item === 'u' ? value : 'u', 'sin(s)', 'w']) {
                    const mixed = 'vec2(' + item + ', ' + other + ')'
                    const expr = inlineDuplicate ? opposite(1, mixed, 'x') : call
                    assert.ok(save(build(inlineDuplicate ? range : mixed, expr, 'return a', value + '\nlet w = ' + value)).includes(expr))
                }
                for (const amount of ['t', 'sin(s)', 'sin(0.5)']) {
                    const excluded = opposite(inlineDuplicate ? 1 : 0, inline, amount)
                    assert.ok(save(build(removed, excluded, 'return a', value)).includes(excluded))
                }
            })
        }
    }
    for (const item of ['u', 'snoise(s, x)']) {
        const range = adjacent(0, item, 'x')
        const other = adjacent(1, item, 'x')
        const expr = paired(0, 'x')
        const source = 'snoise(s, x)\nlet y = ' + other
        const signal = 'snoise(sin(0.4), 0.7)'
        const expected = (amount, left) => 'map(' + amount + ', vec2(' + signal + ', ' + left + '), vec2(0.7, ' + signal + '))'
        it('checks each captured scalar in two removed ranges sharing ' + item, () => {
            const p = build(range, expr, 'return a', source)
            assert.ok(save(p).includes(expected('0.7', '0.7')))
            assert.ok(save(p, 'r', 'v', 'x', 's', 'u').includes('map(x, r, ' + other + ')'))
            const local = build(range, expr, 'if (true) { let x = 0.2\nreturn a }', source)
            assert.ok(save(local).includes(expected('0.7', '0.7')))
            const rebound = build(range + '\nlet x = 0.3', expr, 'return a', source)
            assert.ok(save(rebound).includes(expected('0.3', '0.7')))
            for (const replacement of ['0.2', '0.7']) {
                const changed = build(range + '\nlet x = 0.3', expr, 'return a', source + '\nlet x = ' + replacement)
                const text = save(changed)
                assert.ok(text.includes(item === 'u' ? expected('0.3', replacement) : expr), text)
                if (item === 'u') assert.equal(unparse(program(text)), text)
            }
            const marked = save(build(adjacent(0, item, '/* x */ x'), expr, 'return a', source))
            assert.equal(marked.split('/* x */').length, 2)
            assert.equal(unparse(program(marked)), marked)
        })
        it('rejects conflicting or unrelated scalar pairs with ' + item, () => {
            const shared = build(range, expr, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")', source)
            argsOf(shared)[2].args[0].value = 42
            assert.ok(save(shared).includes(expr))
            for (const change of [
                args => { args[0].value = 42 },
                args => { args[1].args[1].value = 42 },
                args => { args[2].args[0].value = 42 },
                args => { delete args[2].args[0] },
                args => {
                    args[1].args[0].args[1].value = 42
                    args[2].args[1].args[1].value = 42
                }
            ]) {
                const p = build(range, expr, 'return {c: a}', source)
                change(argsOf(p))
                assert.ok(save(p).includes(expr))
                assert.ok(save(p, 'v', 'x', 's', 'u').includes(expr))
            }
            const visible = build(range, expr, 'return a', source, 'sin(1)')
            const nodes = argsOf(visible)
            nodes[1].args[0].args[0].args[0].value = 2
            nodes[2].args[1].args[0].args[0].value = 2
            assert.ok(save(visible, 'x', 's', 'u').includes(expr))
            const different = build(range, expr, 'return a', 'snoise(s, x)\nlet z = 0.7\nlet y = ' + adjacent(1, item, 'z'))
            assert.ok(save(different).includes(expr))
            const mixed = item === 'u' ? 'snoise(s, x)' : 'u'
            assert.ok(save(build(range, expr, 'return a', 'snoise(s, x)\nlet y = ' + adjacent(1, mixed, 'x'))).includes(expr))
            const inline = build(range, opposite(1, other, 'x'), 'return a', source)
            assert.ok(save(inline).includes(expected('0.7', '0.7')))
            const amount = paired(0, 'sin(x)')
            assert.ok(save(build(range, amount, 'return a', source)).includes(expected('sin(0.7)', '0.7')))
        })
    }
    for (const item of ['u', 'snoise(s, x)']) {
        for (const [wholeScalar, inlineScalar] of [[true, false], [false, true], [true, true]]) {
            const range = adjacent(0, item, wholeScalar ? 'x' : '1')
            const inline = adjacent(1, item, inlineScalar ? 'x' : '1')
            const expr = opposite(1, inline, 'x')
            const value = 'snoise(s, x)'
            const expected = (amount, input = amount) => 'map(' + input + ', vec2(snoise(sin(0.4), 0.7), '
                + (wholeScalar ? '0.7' : '1') + '), vec2(' + (inlineScalar ? amount : '1') + ', snoise(sin(0.4), 0.7)))'
            it('restores captured aliases in ' + expr + ' with ' + range, () => {
                const p = build(range, expr, 'return a', value)
                assert.ok(save(p, 'x', 'v', 's', 'u', 'r').includes(expr))
                assert.ok(save(p, 'x', 'v', 's', 'u').includes('map(x, ' + range + ', ' + inline + ')'))
                const local = build(range, expr, 'if (true) { let x = 0.2\nreturn a }', value)
                assert.ok(save(local).includes(expected('0.7')))
                for (const replacement of ['0.2', '0.7']) {
                    const rebound = save(build(range + '\nlet x = ' + replacement, expr, 'return a', value))
                    assert.ok(rebound.includes(item === 'u' ? expected(replacement) : expr), rebound)
                }
                const marked = save(build(range, expr.replace(', r, ', ', /* ref */ r, '), 'return a', value))
                assert.equal(marked.split('/* ref */').length, 2)
                assert.equal(unparse(program(marked)), marked)
            })
            it('rejects conflicts in ' + expr + ' with ' + range, () => {
                const shared = build(range, expr, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")', value)
                argsOf(shared)[2].args[0].value = 42
                assert.ok(save(shared).includes(expr))
                for (const change of [
                    args => { args[0].value = 42 },
                    args => { args[1].args[1].value = 42 },
                    args => { args[2].args[0].value = 42 },
                    args => { delete args[2].args[0] },
                    args => {
                        args[1].args[0].args[1].value = 42
                        args[2].args[1].args[1].value = 42
                    }
                ]) {
                    const p = build(range, expr, 'return {c: a}', value)
                    change(argsOf(p))
                    assert.ok(save(p).includes(expr))
                    assert.ok(save(p, 'x', 'v', 's', 'u').includes(expr))
                }
                const different = opposite(1, adjacent(1, item, 'z'), 'x')
                const distinct = build(adjacent(0, item, 'x'), different, 'return a', value + '\nlet z = 0.7')
                assert.ok(save(distinct).includes(different))
                const changed = opposite(1, inline.replace(item, item === 'u' ? value : 'u'), 'x')
                assert.ok(save(build(range, changed, 'return a', value)).includes(changed))
                const amount = opposite(1, inline, 'sin(x)')
                const saved = save(build(range, amount, 'return a', value))
                assert.ok(saved.includes(expected('0.7', 'sin(0.7)')), saved)
                const visible = build(range, expr, 'return a', value, 'sin(1)')
                const nodes = argsOf(visible)
                nodes[1].args[0].args[0].args[0].value = 2
                nodes[2].args[1].args[0].args[0].value = 2
                assert.ok(save(visible, 'x', 's', 'u').includes(expr))
            })
        }
    }
    for (const [value, expanded] of [
        ['cos(s)', 'cos(sin(0.4))'],
        ['snoise(s, x)', 'snoise(sin(0.4), 0.7)'],
        ['snoise(s, t)', 'snoise(sin(0.4), cos(0.7))'],
        ['snoise(s, s)', 'snoise(sin(0.4), sin(0.4))']
    ]) {
        for (const item of ['u', value]) {
            for (const [range, text, inlineAmount] of [
                [vector(0, item, false), vector(0, expanded, false)],
                [adjacent(1, item, '0'), adjacent(1, expanded, '0')],
                [adjacent(0, item, 'x'), adjacent(0, expanded, '0.7'), true],
                [adjacent(1, item, 'x'), adjacent(1, expanded, '0.7'), true],
                [vector(0, item, true), vector(0, expanded, true), true]
            ]) {
                it('restores both uses of ' + range + ' for ' + value, () => {
                    const amounts = ['0.5', 'x']
                    if (inlineAmount) amounts.push('sin(x)', 'cos(x)')
                    for (const amount of amounts) {
                        const expr = 'map(' + amount + ', r, r)'
                        const expected = 'map(' + amount.replace('x', '0.7') + ', ' + text + ', ' + text + ')'
                        for (const stmt of ['return a', 'return {c: a}']) {
                            for (const body of [stmt, 'maybe(0) { ' + stmt + ' }']) {
                                const p = build(range, expr, body, value)
                                const live = unparse(p)
                                assert.ok(live.includes(expr))
                                const saved = save(p)
                                assert.ok(saved.includes(expected), saved)
                                const reopened = program(saved)
                                assert.equal(unparse(reopened), saved)
                                assert.deepEqual(reopened.compileDecisions, p.compileDecisions)
                                assert.equal(unparse(p), live)
                            }
                        }
                    }
                })
            }
        }
    }
    for (const item of ['u', 'snoise(s, x)']) {
        const value = 'snoise(s, x)'
        const repeated = (input, text) => 'map(' + input + ', ' + text + ', ' + text + ')'
        for (const [slot, amount, both] of [[0, 'x'], [0, 'sin(x)'], [1, 'cos(x)'], [0, 'sin(x)', true]]) {
            const signal = 'snoise(sin(0.4), 0.7)'
            const range = both ? vector(slot, item, true) : adjacent(slot, item, 'x')
            const full = both ? vector(slot, signal, true) : adjacent(slot, signal, '0.7')
            const expr = repeated(amount, 'r')
            it('retains both copies of ' + range + ' in ' + expr, () => {
                const p = build(range, expr, 'return a', value)
                assert.ok(save(p, 'v', 'x', 's', 'u', 'r').includes(expr))
                assert.ok(save(p, 'v', 'x', 's', 'u').includes(repeated(amount, range)))
                const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['r', 'x'] })
                assert.ok(visible.includes(expr))
                const local = build(range, expr, 'if (true) { let r = vec2(2, 3)\nreturn a }', value)
                assert.ok(save(local).includes(repeated(amount.replace('x', '0.7'), full)))
                const rebound = save(build(range + '\nlet x = 0.2', expr, 'return a', value))
                assert.ok(rebound.includes(repeated(amount.replace('x', '0.2'), full)), rebound)
                assert.equal(unparse(program(rebound)), rebound)
                const marked = save(build(range, 'map(' + amount.replace('x', '/* x */ x') + ', /* left */ r, /* right */ r)', 'return a', value))
                for (const tag of ['/* x */', '/* left */', '/* right */']) assert.equal(marked.split(tag).length, 2)
                assert.equal(unparse(program(marked)), marked)
            })
            it('rejects conflicting copies or simultaneous edits to ' + range + ' in ' + expr, () => {
                const shared = build(range, expr, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")', value)
                argsOf(shared)[2].args[both ? 1 : slot].args[1].value = 42
                assert.ok(save(shared).includes(expr))
                const reject = change => {
                    const p = build(range, expr, 'return {c: a}', value, 'sin(1)')
                    change(argsOf(p))
                    assert.ok(save(p).includes(expr))
                    assert.ok(save(p, 'x', 's', 'u').includes(expr))
                }
                const siblingInput = node => both ? node.args[1 - slot].args[1] : node.args[1 - slot]
                const changes = [
                    node => { node._varRef = 'other' },
                    node => { siblingInput(node).value = 42 },
                    node => { siblingInput(node)._varRef = 'v' },
                    node => { node.args[slot].args[1].value = 42 },
                    node => { node.args[slot].args[0].args[0].value = 2 },
                    node => { delete node.args[1 - slot] },
                    node => { delete node.args[slot].args[1] }
                ]
                if (both) {
                    changes.push(
                        node => { node.args[1].args[0].args[0].value = 2 },
                        node => { delete node.args[1].args[1] },
                        node => { node.args[0].args[1].value = node.args[1].args[1].value = 42 },
                        node => { node.args[0].args[0]._varRef = node.args[1].args[0]._varRef = 't' }
                    )
                }
                for (const indices of [[1], [2], [1, 2]]) {
                    for (const change of changes) {
                        reject(args => {
                            for (const index of indices) change(args[index])
                        })
                    }
                }
                const input = args => amount === 'x' ? args[0] : args[0].args[0]
                reject(args => { input(args).value = 42 })
                reject(args => { input(args)._varRef = 'v' })
                if (amount !== 'x') reject(args => { delete args[0].args[0] })
                reject(args => {
                    input(args).value = 42
                    for (const node of args.slice(1)) siblingInput(node).value = node.args[slot].args[1].value = 42
                })
                for (const other of [item === 'u' ? value : 'u', 'sin(s)', 'w']) {
                    const mixed = adjacent(slot, item, other)
                    assert.ok(save(build(mixed, expr, 'return a', value + '\nlet w = ' + value)).includes(expr))
                }
                for (const other of ['t', 'sin(s)', 'sin(0.5)']) {
                    const excluded = repeated(other, 'r')
                    assert.ok(save(build(range, excluded, 'return a', value)).includes(excluded))
                }
            })
        }
    }
    const amountRangeConflicts = [
        args => { args[0].args[0].value = 42 },
        args => { args[0].args[0]._varRef = 'v' },
        args => { args[1].args[0].args[1].value = 42 },
        args => { args[1].args[0].args[0].args[0].value = 2 },
        args => { args[1].args[1].value = 42 },
        args => { args[2].args[0].value = 42 },
        args => { delete args[1].args[0].args[1] }
    ]
    const adjacentConflicts = [
        ...amountRangeConflicts,
        args => { args[1].args[1]._varRef = 'v' },
        args => { delete args[1].args[1] },
        args => { args[0].args[0].value = args[1].args[1].value = args[1].args[0].args[1].value = 42 }
    ]
    const sharedScalarConflicts = [
        ...adjacentConflicts,
        args => { args[2].args[1].value = 42 },
        args => { args[2].args[1]._varRef = 'v' },
        args => { delete args[2].args[1] },
        args => { args[0].args[0].value = args[1].args[1].value = args[1].args[0].args[1].value = args[2].args[1].value = 42 }
    ]
    const scalarRangeConflicts = [
        ...amountRangeConflicts,
        args => { args[2].args[1].value = 42 },
        args => { args[2].args[1]._varRef = 'v' },
        args => { delete args[2].args[1] },
        args => { args[0].args[0].value = args[1].args[0].args[1].value = args[2].args[1].value = 42 }
    ]
    for (const item of ['u', 'snoise(s, x)']) {
        const value = 'snoise(s, x)'
        const range = vector(0, item, false)
        const expr = call(0, 'r', 'sin(x)')
        const expanded = x => call(0, 'vec2(snoise(sin(0.4), 0.7), 1)', 'sin(' + x + ')')
        it('keeps inline amount inputs separate from the captured range ' + range, () => {
            const p = build(range, expr, 'return a', value)
            assert.ok(save(p, 'x', 's', 'v').includes(call(0, 'vec2(snoise(s, x), 1)', 'sin(x)')))
            assert.ok(save(p, 'x', 's', 'v', 'u', 'r').includes(expr))
            const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['x', 'r'] })
            assert.ok(visible.includes(expr))
            assert.ok(save(build(range, expr, 'if (true) { let x = 0.3\nreturn a }', value)).includes(expanded('0.7')))
            const rebound = save(build(range + '\nlet x = 0.2', expr, 'return a', value))
            assert.ok(rebound.includes(expanded('0.2')), rebound)
            assert.equal(unparse(program(rebound)), rebound)
            const marked = save(build(range, 'map(sin(/* x */ x), /* r */ r, vec2(1, 2))', 'return a', value))
            for (const tag of ['/* x */', '/* r */']) assert.equal(marked.split(tag).length, 2)
            assert.equal(unparse(program(marked)), marked)
        })
        it('checks each scalar and literal beside an inline amount for ' + item, () => {
            const shared = build(range, expr, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")', value)
            argsOf(shared)[0].args[0].value = 42
            assert.ok(save(shared).includes(expr))
            for (const change of amountRangeConflicts) {
                const p = build(range, expr, 'return {c: a}', value, 'sin(1)')
                change(argsOf(p))
                assert.ok(save(p).includes(expr))
                assert.ok(save(p, 'x', 's', 'u').includes(expr))
            }
            for (const amount of ['t', 'sin(s)', 'sin(0.5)']) {
                const excluded = call(0, 'r', amount)
                assert.ok(save(build(range, excluded, 'return a', value)).includes(excluded))
            }
        })
        const beside = adjacent(0, item, 'x')
        it('preserves separate scalar declarations beside the signal in ' + beside, () => {
            const p = build(beside, expr, 'return a', value)
            assert.ok(save(p, 'x', 's', 'v').includes(call(0, 'vec2(snoise(s, x), x)', 'sin(x)')))
            const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['x', 'r'] })
            assert.ok(visible.includes(expr))
            const local = save(build(beside, expr, 'if (true) { let x = 0.5\nreturn a }', value))
            assert.ok(local.includes(call(0, 'vec2(snoise(sin(0.4), 0.7), 0.7)', 'sin(0.7)')))
            const rebound = build(beside + '\nlet x = 0.2', expr, 'return a', value + '\nlet x = 0.3')
            const captured = item === 'u' ? '0.7' : '0.3'
            const text = save(rebound)
            assert.ok(text.includes(call(0, 'vec2(snoise(sin(0.4), ' + captured + '), 0.3)', 'sin(0.2)')), text)
            assert.equal(unparse(program(text)), text)
            argsOf(rebound)[1].args[1].value = 0.2
            assert.ok(save(rebound).includes(expr))
            const marked = save(build(adjacent(0, item, '/* b */ x'), call(0, '/* r */ r', 'sin(/* a */ x)'), 'return a', value))
            for (const tag of ['/* a */', '/* b */', '/* r */']) assert.equal(marked.split(tag).length, 2)
            assert.equal(unparse(program(marked)), marked)
        })
        it('rejects mismatched amounts and adjacent scalars in ' + beside, () => {
            const shared = build(beside, expr, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")', value)
            argsOf(shared)[1].args[1].value = 42
            assert.ok(save(shared).includes(expr))
            for (const change of adjacentConflicts) {
                const p = build(beside, expr, 'return {c: a}', value, 'sin(1)')
                change(argsOf(p))
                assert.ok(save(p).includes(expr))
                assert.ok(save(p, 'x', 's', 'u').includes(expr))
            }
            for (const amount of ['t', 'sin(s)', 'sin(0.5)']) {
                const excluded = call(0, 'r', amount)
                assert.ok(save(build(beside, excluded, 'return a', value)).includes(excluded))
            }
            const other = scalarRange(0, 'r', 'sin(x)', 'v')
            assert.ok(save(build(beside, other, 'return a', value)).includes(other))
        })
        const scalar = scalarRange(0, 'r', 'sin(x)')
        it('separates the captured range from the inline amount and opposite scalar for ' + range, () => {
            const restored = x => scalarRange(0, 'vec2(snoise(sin(0.4), 0.7), 1)', 'sin(' + x + ')', x)
            const p = build(range, scalar, 'return a', value)
            assert.ok(save(p).includes(restored('0.7')))
            assert.ok(save(p, 'r', 'x').includes(scalar))
            assert.ok(save(p, 'x', 's', 'v').includes(scalarRange(0, 'vec2(snoise(s, x), 1)', 'sin(x)')))
            const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['r', 'x'] })
            assert.ok(visible.includes(scalar))
            const local = save(build(range, scalar, 'if (true) { let x = 0.3\nreturn a }', value))
            assert.ok(local.includes(restored('0.7')), local)
            const rebound = save(build(range + '\nlet x = 0.2', scalar, 'return a', value))
            assert.ok(rebound.includes(restored('0.2')), rebound)
            assert.equal(unparse(program(rebound)), rebound)
            const marked = save(build(range, scalarRange(0, '/* r */ r', 'sin(/* a */ x)', '/* b */ x'), 'return a', value))
            for (const tag of ['/* r */', '/* a */', '/* b */']) assert.equal(marked.split(tag).length, 2)
            assert.equal(unparse(program(marked)), marked)
        })
        it('rejects conflicting and matching edits to the inline amount and opposite scalar for ' + range, () => {
            const shared = build(range, scalar, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")', value)
            argsOf(shared)[2].args[1].value = 42
            assert.ok(save(shared).includes(scalar))
            for (const change of scalarRangeConflicts) {
                const p = build(range, scalar, 'return {c: a}', value, 'sin(1)')
                change(argsOf(p))
                assert.ok(save(p).includes(scalar))
                assert.ok(save(p, 'x', 's', 'u').includes(scalar))
            }
            for (const amount of ['t', 'sin(s)', 'sin(0.5)']) {
                const excluded = scalarRange(0, 'r', amount)
                assert.ok(save(build(range, excluded, 'return a', value)).includes(excluded))
            }
            const aliases = 'map(sin(x), r, vec2(x, v))'
            assert.ok(save(build(range, aliases, 'return a', value)).includes(aliases))
        })
        it('preserves the adjacent scalar across a removed range and an inline range for ' + beside, () => {
            const restored = scalarRange(0, 'vec2(snoise(sin(0.4), 0.7), 0.7)', 'sin(0.7)', '0.7')
            const p = build(beside, scalar, 'return a', value)
            assert.ok(save(p).includes(restored))
            assert.ok(save(p, 'r', 'x').includes(scalar))
            assert.ok(save(p, 'x', 'v', 's').includes(scalarRange(0, 'vec2(snoise(s, x), x)', 'sin(x)')))
            const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['x', 'r'] })
            assert.ok(visible.includes(scalar))
            const local = save(build(beside, scalar, 'if (true) { let x = 0.5\nreturn a }', value))
            assert.ok(local.includes(restored), local)
            const rebound = build(beside + '\nlet x = 0.2', scalar, 'return a', value + '\nlet x = 0.3')
            const inner = item === 'u' ? '0.7' : '0.3'
            const text = save(rebound)
            assert.ok(text.includes(scalarRange(0, 'vec2(snoise(sin(0.4), ' + inner + '), 0.3)', 'sin(0.2)', '0.2')), text)
            assert.equal(unparse(program(text)), text)
            argsOf(rebound)[1].args[1].value = 0.2
            assert.ok(save(rebound).includes(scalar))
            const marked = save(build(adjacent(0, item, '/* b */ x'), scalarRange(0, '/* r */ r', 'sin(/* a */ x)', '/* c */ x'), 'return a', value))
            for (const tag of ['/* a */', '/* b */', '/* c */', '/* r */']) assert.equal(marked.split(tag).length, 2)
            assert.equal(unparse(program(marked)), marked)
        })
        it('rejects conflicts across the amount, adjacent signal and inline range for ' + beside, () => {
            const shared = build(beside, scalar, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")', value)
            argsOf(shared)[1].args[1].value = 42
            assert.ok(save(shared).includes(scalar))
            for (const change of sharedScalarConflicts) {
                const p = build(beside, scalar, 'return {c: a}', value, 'sin(1)')
                change(argsOf(p))
                assert.ok(save(p).includes(scalar))
                assert.ok(save(p, 'x', 's', 'u').includes(scalar))
            }
            for (const amount of ['t', 'sin(s)', 'sin(0.5)']) {
                const excluded = scalarRange(0, 'r', amount)
                assert.ok(save(build(beside, excluded, 'return a', value)).includes(excluded))
            }
            const distinct = scalarRange(0, 'r', 'sin(x)', 'z')
            assert.ok(save(build(beside, distinct, 'return a', value + '\nlet z = 0.7')).includes(distinct))
            const aliases = 'map(sin(x), r, vec2(x, v))'
            assert.ok(save(build(beside, aliases, 'return a', value)).includes(aliases))
        })
        const both = paired(0, 'sin(x)')
        const source = withLiteral(value, 0)
        const other = vector(1, item, false)
        const repeated = value + '\nlet y = ' + other
        it('preserves independent captures for two ranges sharing ' + item + ' with an inline amount', () => {
            const p = build(range, both, 'return a', repeated)
            const signal = 'snoise(sin(0.4), 0.7)'
            const expanded = x => 'map(sin(' + x + '), vec2(' + signal + ', 1), vec2(1, ' + signal + '))'
            assert.ok(save(p, 'x', 's', 'u', 'v', 'r').includes('map(sin(x), r, ' + other + ')'))
            assert.ok(save(p, 'x', 's', 'u', 'v', 'y').includes('map(sin(x), ' + range + ', y)'))
            const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['r', 'y', 'x'] })
            assert.ok(visible.includes(both))
            const local = save(build(range, both, 'if (true) { let y = vec2(0, 2)\nreturn a }', repeated))
            assert.ok(local.includes(expanded('0.7')), local)
            const rebound = save(build(range + '\nlet x = 0.2', both, 'return a', repeated))
            assert.ok(rebound.includes(expanded('0.2')), rebound)
            assert.equal(unparse(program(rebound)), rebound)
            const marked = save(build(range, 'map(sin(/* x */ x), /* r */ r, /* y */ y)', 'return a', repeated))
            for (const tag of ['/* x */', '/* r */', '/* y */']) assert.equal(marked.split(tag).length, 2)
            assert.equal(unparse(program(marked)), marked)
        })
        const inlinePair = opposite(1, other, 'sin(x)')
        it('preserves captures across a detached and an inline range sharing ' + item + ' with an inline amount', () => {
            const p = build(range, inlinePair, 'return a', value)
            assert.ok(save(p, 'x', 's', 'u', 'v', 'r').includes(inlinePair))
            assert.ok(save(p, 'x', 's', 'u', 'v').includes('map(sin(x), ' + range + ', ' + other + ')'))
            const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['x', 'u', 's', 'r'] })
            assert.ok(visible.includes(inlinePair))
            const signal = 'snoise(sin(0.4), 0.7)'
            const expanded = x => 'map(sin(' + x + '), vec2(' + signal + ', 1), vec2(1, ' + signal + '))'
            const local = save(build(range, inlinePair, 'if (true) { let r = vec2(0, 2)\nreturn a }', value))
            assert.ok(local.includes(expanded('0.7')), local)
            const rebound = save(build(range + '\nlet x = 0.2', inlinePair, 'return a', value))
            assert.ok(rebound.includes(item === 'u' ? expanded('0.2') : inlinePair), rebound)
            if (item === 'u') assert.equal(unparse(program(rebound)), rebound)
            const marked = save(build(range, inlinePair.replace(', r, ', ', /* r */ r, ').replace('1, ', '1, /* i */ '), 'return a', value))
            for (const tag of ['/* r */', '/* i */']) assert.equal(marked.split(tag).length, 2)
            assert.equal(unparse(program(marked)), marked)
        })
        const repeatedConflicts = [
            ...amountRangeConflicts,
            args => { args[2].args[1].args[1].value = 42 },
            args => { args[2].args[1].args[0]._varRef = 't' },
            args => { delete args[2].args[1].args[0] },
            args => { args[0].args[0].value = args[1].args[0].args[1].value = args[2].args[1].args[1].value = 42 },
            args => { args[1].args[0].args[0].args[0].value = args[2].args[1].args[0].args[0].value = 42 }
        ]
        const besideConflicts = [
            ...repeatedConflicts,
            args => { args[1].args[1]._varRef = 'v' },
            args => { delete args[1].args[1] },
            args => { args[0].args[0].value = args[1].args[1].value = args[1].args[0].args[1].value = args[2].args[1].args[1].value = 42 }
        ]
        const inlineBeside = opposite(1, adjacent(1, item, 'x'), 'sin(x)')
        const inlineScalarConflicts = [
            args => { args[2].args[0]._varRef = 'v' },
            args => { delete args[2].args[0] },
            args => { args[0].args[0].value = args[2].args[0].value = args[1].args[0].args[1].value = args[2].args[1].args[1].value = 42 }
        ]
        const inlineConflicts = [...repeatedConflicts, ...inlineScalarConflicts]
        const matching = value + '\nlet y = ' + adjacent(1, item, 'x')
        const matchingConflicts = [
            ...besideConflicts,
            ...inlineScalarConflicts,
            args => { args[1].args[1].value = args[2].args[0].value = 42 },
            args => { args[1].args[1]._varRef = args[2].args[0]._varRef = 'v' },
            args => {
                args[0].args[0].value = args[1].args[1].value = args[2].args[0].value = 42
                args[1].args[0].args[1].value = args[2].args[1].args[1].value = 42
            }
        ]
        for (const [expr, captured, left, conflicts] of [
            [both, repeated, range, repeatedConflicts],
            [inlinePair, value, range, repeatedConflicts],
            [inlinePair, value, beside, besideConflicts],
            [inlineBeside, value, range, inlineConflicts],
            [inlineBeside, value, beside, matchingConflicts],
            [both, repeated, beside, besideConflicts],
            [both, matching, beside, matchingConflicts]
        ]) {
            it('rejects conflicting edits to ' + expr + ' with ' + left + ' and ' + captured.replace('\n', ', '), () => {
                const shared = build(left, expr, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")', captured)
                argsOf(shared)[2].args[1].args[1].value = 42
                assert.ok(save(shared).includes(expr))
                for (const change of conflicts) {
                    const p = build(left, expr, 'return {c: a}', captured, 'sin(1)')
                    change(argsOf(p))
                    assert.ok(save(p).includes(expr))
                    assert.ok(save(p, 'x', 's', 'u').includes(expr))
                }
            })
        }
        it('keeps the scalar beside ' + item + ' independent of the inline amount across two captured ranges', () => {
            const p = build(beside, both, 'return a', repeated)
            assert.ok(save(p, 'x', 's', 'u', 'v', 'r').includes('map(sin(x), r, ' + other + ')'))
            assert.ok(save(p, 'x', 's', 'u', 'v', 'y').includes('map(sin(x), ' + beside + ', y)'))
            const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['r', 'y', 'x'] })
            assert.ok(visible.includes(both))
            const signal = 'snoise(sin(0.4), 0.7)'
            const expanded = (x, ref) => 'map(sin(' + x + '), vec2(' + signal + ', ' + ref + '), vec2(1, ' + signal + '))'
            const local = save(build(beside, both, 'if (true) { let x = 0.3\nreturn a }', repeated))
            assert.ok(local.includes(expanded('0.7', '0.7')), local)
            const rebound = save(build(beside + '\nlet x = 0.2', both, 'return a', repeated))
            assert.ok(rebound.includes(expanded('0.2', '0.7')), rebound)
            assert.equal(unparse(program(rebound)), rebound)
            const split = save(build(beside, both, 'return a', repeated + '\nlet x = 0.3'))
            assert.ok(split.includes(item === 'u' ? expanded('0.3', '0.3') : both), split)
            const marked = save(build(beside, 'map(sin(/* x */ x), /* r */ r, /* y */ y)', 'return a', repeated))
            for (const tag of ['/* x */', '/* r */', '/* y */']) assert.equal(marked.split(tag).length, 2)
            assert.equal(unparse(program(marked)), marked)
        })
        for (const [left, expr, right] of [
            [beside, inlinePair, other],
            [range, inlineBeside, adjacent(1, item, 'x')],
            [beside, inlineBeside, adjacent(1, item, 'x')]
        ]) {
            it('keeps the adjacent scalar capture in ' + expr + ' with ' + left, () => {
                const p = build(left, expr, 'return a', value)
                assert.ok(save(p, 'x', 's', 'u', 'v', 'r').includes(expr))
                assert.ok(save(p, 'x', 's', 'u', 'v').includes('map(sin(x), ' + left + ', ' + right + ')'))
                const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['r', 'x', 's', 'u'] })
                assert.ok(visible.includes(expr))
                const signal = 'snoise(sin(0.4), 0.7)'
                const expanded = x => 'map(sin(' + x + '), ' + adjacent(0, signal, left === beside ? '0.7' : '1')
                    + ', ' + adjacent(1, signal, expr === inlineBeside ? x : '1') + ')'
                const local = save(build(left, expr, 'if (true) { let x = 0.3\nreturn a }', value))
                assert.ok(local.includes(expanded('0.7')), local)
                for (const x of ['0.2', '0.7']) {
                    const rebound = save(build(left + '\nlet x = ' + x, expr, 'return a', value))
                    assert.ok(rebound.includes(item === 'u' ? expanded(x) : expr), rebound)
                    if (item === 'u') assert.equal(unparse(program(rebound)), rebound)
                }
                const marked = save(build(left, expr.replace(', r, ', ', /* r */ r, ').replace('sin(x)', 'sin(/* x */ x)'), 'return a', value))
                for (const tag of ['/* x */', '/* r */']) assert.equal(marked.split(tag).length, 2)
                assert.equal(unparse(program(marked)), marked)
            })
        }
        it('preserves separate captures of the same scalar beside ' + item + ' in both detached ranges', () => {
            const p = build(beside, both, 'return a', matching)
            assert.ok(save(p, 'x', 's', 'u', 'v', 'r').includes('map(sin(x), r, ' + adjacent(1, item, 'x') + ')'))
            assert.ok(save(p, 'x', 's', 'u', 'v', 'y').includes('map(sin(x), ' + beside + ', y)'))
            const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['r', 'y', 'x'] })
            assert.ok(visible.includes(both))
            const signal = 'snoise(sin(0.4), 0.7)'
            const expanded = (amount, left) => 'map(sin(' + amount + '), ' + adjacent(0, signal, left) + ', ' + adjacent(1, signal, '0.7') + ')'
            const local = save(build(beside, both, 'if (true) { let x = 0.3\nreturn a }', matching))
            assert.ok(local.includes(expanded('0.7', '0.7')), local)
            for (const x of ['0.2', '0.7']) {
                const rebound = save(build(beside + '\nlet x = 0.3', both, 'return a', matching + '\nlet x = ' + x))
                assert.ok(rebound.includes(item === 'u' ? expanded('0.3', x) : both), rebound)
                if (item === 'u') assert.equal(unparse(program(rebound)), rebound)
            }
            const marked = save(build(beside, 'map(sin(/* x */ x), /* r */ r, /* y */ y)', 'return a', matching))
            for (const tag of ['/* x */', '/* r */', '/* y */']) assert.equal(marked.split(tag).length, 2)
            assert.equal(unparse(program(marked)), marked)
        })
        it('requires identical signals across both ranges for ' + item + ' with an inline amount', () => {
            const rebind = item === 'u' ? 'u = snoise(s, x)' : 'x = 0.7'
            assert.ok(save(build(range, both, 'return a', repeated + '\nlet ' + rebind)).includes(both))
            assert.ok(save(build(beside, both, 'return a', repeated + '\nlet ' + rebind)).includes(both))
            assert.ok(save(build(beside, both, 'return a', matching + '\nlet ' + rebind)).includes(both))
            assert.ok(save(build(range + '\nlet ' + rebind, inlinePair, 'return a', value)).includes(inlinePair))
            assert.ok(save(build(beside + '\nlet ' + rebind, inlineBeside, 'return a', value)).includes(inlineBeside))
            for (const different of [item === 'u' ? value : 'u', 'w', 'sin(s)', 'snoise(s, v)']) {
                const mixed = value + '\nlet w = ' + value + '\nlet y = ' + vector(1, different, false)
                assert.ok(save(build(range, both, 'return a', mixed)).includes(both))
                assert.ok(save(build(beside, both, 'return a', mixed)).includes(both))
                const aliases = value + '\nlet w = ' + value + '\nlet y = ' + adjacent(1, different, 'x')
                assert.ok(save(build(beside, both, 'return a', aliases)).includes(both))
                const expr = opposite(1, vector(1, different, false), 'sin(x)')
                assert.ok(save(build(range, expr, 'return a', value + '\nlet w = ' + value)).includes(expr))
                assert.ok(save(build(beside, expr, 'return a', value + '\nlet w = ' + value)).includes(expr))
                const scalar = opposite(1, adjacent(1, different, 'x'), 'sin(x)')
                assert.ok(save(build(range, scalar, 'return a', value + '\nlet w = ' + value)).includes(scalar))
                assert.ok(save(build(beside, scalar, 'return a', value + '\nlet w = ' + value)).includes(scalar))
            }
            for (const amount of ['t', 'sin(s)', 'sin(0.5)']) {
                const excluded = paired(0, amount)
                assert.ok(save(build(range, excluded, 'return a', repeated)).includes(excluded))
                assert.ok(save(build(beside, excluded, 'return a', repeated)).includes(excluded))
                assert.ok(save(build(beside, excluded, 'return a', matching)).includes(excluded))
                const expr = opposite(1, other, amount)
                assert.ok(save(build(range, expr, 'return a', value)).includes(expr))
                assert.ok(save(build(beside, expr, 'return a', value)).includes(expr))
                const scalar = opposite(1, adjacent(1, item, 'x'), amount)
                assert.ok(save(build(range, scalar, 'return a', value)).includes(scalar))
                assert.ok(save(build(beside, scalar, 'return a', value)).includes(scalar))
            }
            const same = 'map(sin(x), r, r)'
            assert.ok(save(build(range, same, 'return a', value)).includes(same))
            const unsupported = 'map(sin(s), r, r)'
            assert.ok(save(build(beside, unsupported, 'return a', value)).includes(unsupported))
            const distinct = value + '\nlet z = 0.7\nlet y = ' + adjacent(1, item, 'z')
            assert.ok(save(build(beside, both, 'return a', distinct)).includes(both))
            const distinctInline = opposite(1, adjacent(1, item, 'z'), 'sin(x)')
            assert.ok(save(build(beside, distinctInline, 'return a', value + '\nlet z = 0.7')).includes(distinctInline))
            const otherScalar = adjacent(1, item, 'v')
            assert.ok(save(build(beside, both, 'return a', value + '\nlet y = ' + otherScalar)).includes(both))
            const expr = opposite(1, otherScalar, 'sin(x)')
            assert.ok(save(build(beside, expr, 'return a', value)).includes(expr))
        })
        it('restores two detached ranges independently of the inline amount for ' + range, () => {
            const p = build(range, both, 'return a', source)
            assert.ok(save(p).includes(expanded('0.7')))
            assert.ok(save(p, 'y', 'x', 's', 'v').includes('map(sin(x), vec2(snoise(s, x), 1), y)'))
            assert.ok(save(p, 'r', 'x').includes(call(0, 'r', 'sin(x)')))
            const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['x', 'r', 'y'] })
            assert.ok(visible.includes(both))
            const local = save(build(range, both, 'if (true) { let y = vec2(4, 5)\nreturn a }', source))
            assert.ok(local.includes(expanded('0.7')), local)
            const rebound = save(build(range + '\nlet x = 0.2', both, 'return a', source))
            assert.ok(rebound.includes(expanded('0.2')), rebound)
            assert.equal(unparse(program(rebound)), rebound)
            const marked = save(build(range, 'map(sin(/* x */ x), /* r */ r, /* y */ y)', 'return a', source))
            for (const tag of ['/* x */', '/* r */', '/* y */']) assert.equal(marked.split(tag).length, 2)
            assert.equal(unparse(program(marked)), marked)
        })
        it('keeps both ranges on conflicting captures beside an inline amount for ' + range, () => {
            const shared = build(range, both, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")', source)
            argsOf(shared)[2].args[1].value = 42
            assert.ok(save(shared).includes(both))
            for (const change of [
                ...amountRangeConflicts,
                args => { args[1]._varRef = 'y' },
                args => { args[2]._varRef = 'r' },
                args => { args[2].args[1]._varRef = 'x' },
                args => { args[0].args[0].value = args[1].args[0].args[1].value = 42 }
            ]) {
                const p = build(range, both, 'return {c: a}', source, 'sin(1)')
                change(argsOf(p))
                assert.ok(save(p).includes(both))
                assert.ok(save(p, 'x', 's', 'u').includes(both))
            }
            for (const amount of ['t', 'sin(s)', 'sin(0.5)']) {
                const excluded = paired(0, amount)
                assert.ok(save(build(range, excluded, 'return a', source)).includes(excluded))
            }
        })
        it('preserves adjacent scalar declarations opposite a detached literal range for ' + beside, () => {
            const p = build(beside, both, 'return a', source)
            assert.ok(save(p, 'r', 'x').includes(call(0, 'r', 'sin(x)')))
            assert.ok(save(p, 'y', 'x', 's', 'v').includes('map(sin(x), vec2(snoise(s, x), x), y)'))
            const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['x', 'r', 'y'] })
            assert.ok(visible.includes(both))
            const local = save(build(beside, both, 'if (true) { let x = 0.2\nreturn a }', source))
            assert.ok(local.includes(call(0, 'vec2(snoise(sin(0.4), 0.7), 0.7)', 'sin(0.7)')))
            const rebound = build(beside + '\nlet x = 0.2', both, 'return a', source + '\nlet x = 0.3')
            const captured = item === 'u' ? '0.7' : '0.3'
            const text = save(rebound)
            assert.ok(text.includes(call(0, 'vec2(snoise(sin(0.4), ' + captured + '), 0.3)', 'sin(0.2)')), text)
            assert.equal(unparse(program(text)), text)
            argsOf(rebound)[1].args[1].value = 0.2
            assert.ok(save(rebound).includes(both))
            const marked = save(build(adjacent(0, item, '/* b */ x'), 'map(sin(/* x */ x), /* r */ r, /* y */ y)', 'return a', source))
            for (const tag of ['/* b */', '/* x */', '/* r */', '/* y */']) assert.equal(marked.split(tag).length, 2)
            assert.equal(unparse(program(marked)), marked)
        })
        it('rejects adjacent scalar conflicts opposite a detached literal range for ' + beside, () => {
            const shared = build(beside, both, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")', source)
            argsOf(shared)[1].args[1].value = 42
            assert.ok(save(shared).includes(both))
            for (const change of [
                ...adjacentConflicts,
                args => { args[1]._varRef = 'y' },
                args => { args[2]._varRef = 'r' },
                args => { args[2].args[1].value = 42 }
            ]) {
                const p = build(beside, both, 'return {c: a}', source, 'sin(1)')
                change(argsOf(p))
                assert.ok(save(p).includes(both))
                assert.ok(save(p, 'x', 's', 'u').includes(both))
            }
            for (const amount of ['t', 'sin(s)', 'sin(0.5)']) {
                const excluded = paired(0, amount)
                assert.ok(save(build(beside, excluded, 'return a', source)).includes(excluded))
            }
            assert.ok(save(build(beside, both, 'return a', value + '\nlet y = vec2(v, x)')).includes(both))
        })
        const scalarSource = withScalar(value, 0)
        it('restores the amount and both ranges from their own scalar declarations for ' + range, () => {
            const p = build(range, both, 'return a', scalarSource)
            const restored = scalarRange(0, 'vec2(snoise(sin(0.4), 0.7), 1)', 'sin(0.7)', '0.7')
            assert.ok(save(p).includes(restored))
            assert.ok(save(p, 'r', 'x').includes(scalarRange(0, 'r', 'sin(x)')))
            assert.ok(save(p, 'y', 'x', 's', 'v').includes('map(sin(x), vec2(snoise(s, x), 1), y)'))
            const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['r', 'y', 'x'] })
            assert.ok(visible.includes(both))
            const local = save(build(range, both, 'if (true) { let x = 0.2\nreturn a }', scalarSource))
            assert.ok(local.includes(restored), local)
            const rebound = build(range + '\nlet x = 0.2', both, 'return a', scalarSource + '\nlet x = 0.5')
            const captured = item === 'u' ? '0.7' : '0.5'
            const text = save(rebound)
            assert.ok(text.includes(scalarRange(0, 'vec2(snoise(sin(0.4), ' + captured + '), 1)', 'sin(0.2)', '0.7')), text)
            assert.equal(unparse(program(text)), text)
            argsOf(rebound)[2].args[1].value = 0.2
            assert.ok(save(rebound).includes(both))
            const marked = save(build(range, 'map(sin(/* x */ x), /* r */ r, /* y */ y)', 'return a', scalarSource))
            for (const tag of ['/* x */', '/* r */', '/* y */']) assert.equal(marked.split(tag).length, 2)
            assert.equal(unparse(program(marked)), marked)
        })
        it('retains both scalar-dependent ranges when any capture conflicts for ' + range, () => {
            const shared = build(range, both, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")', scalarSource)
            argsOf(shared)[2].args[1].value = 42
            assert.ok(save(shared).includes(both))
            for (const change of [
                ...scalarRangeConflicts,
                args => { args[1]._varRef = 'y' },
                args => { args[2]._varRef = 'r' }
            ]) {
                const p = build(range, both, 'return {c: a}', scalarSource, 'sin(1)')
                change(argsOf(p))
                assert.ok(save(p).includes(both))
                assert.ok(save(p, 'x', 's', 'u').includes(both))
            }
            for (const amount of ['t', 'sin(s)', 'sin(0.5)']) {
                const excluded = paired(0, amount)
                assert.ok(save(build(range, excluded, 'return a', scalarSource)).includes(excluded))
            }
            assert.ok(save(build(range, both, 'return a', value + '\nlet y = vec2(x, v)')).includes(both))
        })
        it('keeps separate scalar captures for two detached ranges with ' + beside, () => {
            const p = build(beside, both, 'return a', scalarSource)
            assert.ok(save(p, 'r', 'x').includes(scalarRange(0, 'r', 'sin(x)')))
            assert.ok(save(p, 'y', 'x', 's', 'v').includes('map(sin(x), vec2(snoise(s, x), x), y)'))
            const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['r', 'y', 'x'] })
            assert.ok(visible.includes(both))
            const local = save(build(beside, both, 'if (true) { let x = 0.5\nreturn a }', scalarSource))
            assert.ok(local.includes(scalarRange(0, 'vec2(snoise(sin(0.4), 0.7), 0.7)', 'sin(0.7)', '0.7')))
            const source = withScalar(value + '\nlet x = 0.5', 0) + '\nlet x = 0.3'
            const rebound = build(beside + '\nlet x = 0.2', both, 'return a', source)
            const inner = item === 'u' ? '0.7' : '0.3'
            const text = save(rebound)
            assert.ok(text.includes(scalarRange(0, 'vec2(snoise(sin(0.4), ' + inner + '), 0.3)', 'sin(0.2)', '0.5')), text)
            assert.equal(unparse(program(text)), text)
            argsOf(rebound)[2].args[1].value = 0.3
            assert.ok(save(rebound).includes(both))
            const marked = save(build(adjacent(0, item, '/* b */ x'), 'map(sin(/* x */ x), /* r */ r, /* y */ y)', 'return a', scalarSource))
            for (const tag of ['/* b */', '/* x */', '/* r */', '/* y */']) assert.equal(marked.split(tag).length, 2)
            assert.equal(unparse(program(marked)), marked)
        })
        it('requires agreement across the amount and both detached ranges with ' + beside, () => {
            const shared = build(beside, both, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")', scalarSource)
            argsOf(shared)[1].args[1].value = 42
            assert.ok(save(shared).includes(both))
            for (const change of [
                ...sharedScalarConflicts,
                args => { args[1]._varRef = 'y' },
                args => { args[2]._varRef = 'r' }
            ]) {
                const p = build(beside, both, 'return {c: a}', scalarSource, 'sin(1)')
                change(argsOf(p))
                assert.ok(save(p).includes(both))
                assert.ok(save(p, 'x', 's', 'u').includes(both))
            }
            for (const amount of ['t', 'sin(s)', 'sin(0.5)']) {
                const excluded = paired(0, amount)
                assert.ok(save(build(beside, excluded, 'return a', scalarSource)).includes(excluded))
            }
            for (const other of ['vec2(1, z)', 'vec2(x, v)']) {
                const distinct = build(beside, both, 'return a', value + '\nlet z = 0.7\nlet y = ' + other)
                assert.ok(save(distinct).includes(both))
            }
        })
    }
    for (const [item, alias, beside] of [
        ['u', false], ['snoise(s, x)', false], ['u', true], ['snoise(s, x)', true],
        ['u', false, true], ['snoise(s, x)', false, true], ['u', true, true], ['snoise(s, x)', true, true]
    ]) {
        const value = 'snoise(s, x)'
        const range = beside ? adjacent(0, item, 'x') : vector(0, item, false)
        const expr = opposite(0, range, 'sin(x)')
        const removed = alias ? removedScalar(0) : literal(0)
        const restored = alias ? scalarRange : call
        const output = (signal, scalar) => beside ? adjacent(0, signal, scalar) : vector(0, signal, false)
        it('keeps captured signals and inline inputs separate in ' + expr + ' opposite ' + removed, () => {
            const p = build(removed, expr, 'return a', value)
            assert.ok(save(p, 'v', 'x', 's').includes(restored(0, output('snoise(s, x)', 'x'), 'sin(x)')))
            assert.ok(save(p, 'v', 'x', 's', 'u', 'r').includes(expr))
            const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['x', 's', 'u', 'r'] })
            assert.ok(visible.includes(expr))
            const local = save(build(removed, expr, 'if (true) { let x = 0.3\nreturn a }', value))
            assert.ok(local.includes(restored(0, output('snoise(sin(0.4), 0.7)', '0.7'), 'sin(0.7)', '0.7')))
            const rebound = save(build(removed + '\nlet x = 0.2', expr, 'return a', value))
            const captured = item === 'u' ? '0.7' : '0.2'
            assert.ok(rebound.includes(restored(0, output('snoise(sin(0.4), ' + captured + ')', '0.2'), 'sin(0.2)', '0.7')), rebound)
            assert.equal(unparse(program(rebound)), rebound)
            const marked = save(build(removed, 'map(sin(/* x */ x), ' + range + ', /* r */ r)', 'return a', value))
            for (const tag of ['/* x */', '/* r */']) assert.equal(marked.split(tag).length, 2)
            assert.equal(unparse(program(marked)), marked)
        })
        it('rejects invalid or conflicting inputs in ' + expr + ' opposite ' + removed, () => {
            const shared = build(removed, expr, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")', value)
            argsOf(shared)[1].args[0].args[1].value = 42
            assert.ok(save(shared).includes(expr))
            const conflicts = alias && beside ? sharedScalarConflicts : beside ? adjacentConflicts : scalarRangeConflicts
            for (const change of conflicts) {
                const p = build(removed, expr, 'return {c: a}', value, 'sin(1)')
                change(argsOf(p))
                assert.ok(save(p).includes(expr))
                assert.ok(save(p, 'x', 's', 'u').includes(expr))
            }
            for (const amount of ['t', 'sin(s)', 'sin(0.5)']) {
                const excluded = opposite(0, range, amount)
                assert.ok(save(build(removed, excluded, 'return a', value)).includes(excluded))
            }
            if (alias && beside) {
                const distinct = build('vec2(1, z)', expr, 'return a', value + '\nlet z = 0.7')
                assert.ok(save(distinct).includes(expr))
                const rebound = build(removed + '\nlet x = 0.2', expr, 'return a', value)
                argsOf(rebound)[2].args[1].value = 0.2
                assert.ok(save(rebound).includes(expr))
            }
            assert.ok(save(build('vec2(v, x)', expr, 'return a', value)).includes(expr))
        })
    }
    it('checks matching edits against literals inside visible shared signals', () => {
        const expr = paired(0, 'x')
        for (const [value, signal] of [['snoise(s, 1)', 'sin(v)'], ['cos(s)', 'sin(1)']]) {
            const p = build('vec2(u, 1)', expr, 'return a', value + '\nlet y = vec2(1, u)', signal)
            const args = argsOf(p)
            for (const u of [args[1].args[0], args[2].args[1]]) {
                const literal = u.args[1] ?? u.args[0].args[0]
                assert.equal(literal.value, 1)
                literal.value = 2
            }
            assert.ok(save(p, 'x', 'v', 's', 'u').includes(expr))
            assert.ok(save(p, 'x', 'v', 's').includes(expr))
        }
    })
    it('rejects equal values from distinct signal aliases or shadowed scalar inputs across ranges', () => {
        const expr = paired(0, 'x')
        const distinct = build('vec2(u, 1)', expr, 'return a', 'cos(s)\nlet w = cos(s)\nlet y = vec2(1, w)')
        assert.ok(save(distinct).includes(expr))
        const changed = build('vec2(snoise(s, x), 1)', expr, 'return a', 'cos(s)\nlet y = vec2(1, snoise(s, x))\nlet x = 0.7')
        assert.ok(save(changed).includes(expr))
    })
    it('checks the map amount against its own declaration when both ranges share a scalar', () => {
        for (const item of ['u', 'cos(s)', 'snoise(s, x)', 'snoise(s, t)']) {
            for (const side of [0, 1]) {
                for (const slot of [0, 1]) {
                    for (const body of ['return a', 'return {c: a}']) {
                        const range = adjacent(slot, item, 'x')
                        const expr = scalarRange(side, 'r', 'x')
                        const p = build(range, expr, body)
                        const amount = argsOf(p)[0]
                        assert.equal(amount._varRef, 'x')
                        amount.value = 42
                        assert.ok(save(p).includes(expr))
                        const inverse = opposite(side, range, 'x')
                        const other = build(removedScalar(side), inverse, body)
                        const input = argsOf(other)[0]
                        assert.equal(input._varRef, 'x')
                        input.value = 42
                        assert.ok(save(other).includes(inverse))
                        const both = paired(side, 'x')
                        const pair = build(range, both, body, withScalar('cos(s)', side))
                        const pairAmount = argsOf(pair)[0]
                        assert.equal(pairAmount._varRef, 'x')
                        pairAmount.value = 42
                        assert.ok(save(pair).includes(both))
                    }
                }
            }
        }
    })
    it('keeps a dependent range intact when a nested read disagrees with its captured scalar', () => {
        for (const item of ['u', 'snoise(s, x)', 'snoise(s, t)']) {
            for (const side of [0, 1]) {
                for (const slot of [0, 1]) {
                    for (const body of ['return a', 'return {c: a}']) {
                        const expr = call(side, 'r', '0.5')
                        const p = build(adjacent(slot, item, 'x'), expr, body, 'snoise(s, x)')
                        const component = argsOf(p)[side + 1].args[slot]
                        const nested = component.args[1]
                        const ref = nested.type === 'Call' ? nested.args[0] : nested
                        assert.equal(ref._varRef, 'x')
                        ref.value = 42
                        assert.ok(save(p).includes(expr))
                        const inline = opposite(side, adjacent(slot, item, 'x'), '0.5')
                        const inverse = build(literal(side), inline, body, 'snoise(s, x)')
                        const input = argsOf(inverse)[side + 1].args[slot].args[1]
                        const scalar = input.type === 'Call' ? input.args[0] : input
                        assert.equal(scalar._varRef, 'x')
                        scalar.value = 42
                        assert.ok(save(inverse).includes(inline))
                        const both = paired(side, '0.5')
                        for (const mutateAdjacent of [false, true]) {
                            const pair = build(adjacent(slot, item, 'x'), both, body, withLiteral('snoise(s, x)', side))
                            const args = argsOf(pair)[side + 1].args
                            const child = args[slot].args[1]
                            const read = child.type === 'Call' ? child.args[0] : child
                            const changed = mutateAdjacent ? args[1 - slot] : read
                            assert.equal(changed._varRef, 'x')
                            changed.value = 42
                            assert.ok(save(pair).includes(both))
                        }
                    }
                }
            }
        }
        const rebound = build('vec2(u, x)', call(0, 'r', '0.5'), 'return a', 'snoise(s, x)\nlet x = 0.2')
        assert.ok(save(rebound).includes('vec2(snoise(sin(0.4), 0.7), 0.2)'))
    })
    it('rejects a changed literal inside a dependent range signal', () => {
        const expr = call(0, 'r', 'x')
        for (const item of ['u', 'snoise(s, 1)']) {
            const p = build(vector(0, item, false), expr, 'return a', 'snoise(s, 1)')
            argsOf(p)[1].args[0].args[1].value = 2
            assert.ok(save(p).includes(expr))
            const beside = build(adjacent(0, item, 'x'), expr, 'return a', 'snoise(s, 1)')
            argsOf(beside)[1].args[0].args[1].value = 2
            assert.ok(save(beside).includes(expr))
            const oppositeAlias = scalarRange(0, 'r', 'x')
            const across = build(adjacent(0, item, 'x'), oppositeAlias, 'return a', 'snoise(s, 1)')
            argsOf(across)[1].args[0].args[1].value = 2
            assert.ok(save(across).includes(oppositeAlias))
            const inverseAlias = opposite(0, adjacent(0, item, 'x'), 'x')
            const inverseScalar = build(removedScalar(0), inverseAlias, 'return a', 'snoise(s, 1)')
            argsOf(inverseScalar)[1].args[0].args[1].value = 2
            assert.ok(save(inverseScalar).includes(inverseAlias))
            const both = paired(0, 'x')
            const removed = build(adjacent(0, item, 'x'), both, 'return a', withLiteral('snoise(s, 1)', 0))
            argsOf(removed)[1].args[0].args[1].value = 2
            assert.ok(save(removed).includes(both))
            const bothShared = build(adjacent(0, item, 'x'), both, 'return a', withScalar('snoise(s, 1)', 0))
            argsOf(bothShared)[1].args[0].args[1].value = 2
            assert.ok(save(bothShared).includes(both))
            const inlineBeside = opposite(0, adjacent(0, item, 'x'), 'x')
            const detached = build(literal(0), inlineBeside, 'return a', 'snoise(s, 1)')
            argsOf(detached)[1].args[0].args[1].value = 2
            assert.ok(save(detached).includes(inlineBeside))
            const inline = opposite(0, vector(0, item, false), 'x')
            const other = build(literal(0), inline, 'return a', 'snoise(s, 1)')
            argsOf(other)[1].args[0].args[1].value = 2
            assert.ok(save(other).includes(inline))
            const pair = build(vector(0, item, false), paired(0, 'x'), 'return a', withLiteral('snoise(s, 1)', 0))
            argsOf(pair)[1].args[0].args[1].value = 2
            assert.ok(save(pair).includes(paired(0, 'x')))
            const scalarPair = build(vector(0, item, false), paired(0, 'x'), 'return a', withScalar('snoise(s, 1)', 0))
            argsOf(scalarPair)[1].args[0].args[1].value = 2
            assert.ok(save(scalarPair).includes(paired(0, 'x')))
            const alias = scalarRange(0, 'r', 'x')
            const scalar = build(vector(0, item, false), alias, 'return a', 'snoise(s, 1)')
            argsOf(scalar)[1].args[0].args[1].value = 2
            assert.ok(save(scalar).includes(alias))
            const inverse = build(removedScalar(0), inline, 'return a', 'snoise(s, 1)')
            argsOf(inverse)[1].args[0].args[1].value = 2
            assert.ok(save(inverse).includes(inline))
        }
    })
    it('keeps distinct signals and unsupported dependencies in their original ranges', () => {
        const expr = call(0, 'r', '0.5')
        for (const range of ['vec2(u, cos(s))', 'vec2(cos(s), sin(t))', 'vec2(cos(s), cos(z))', 'vec2(u, w)']) {
            assert.ok(save(build(range, expr, 'return a', 'cos(s)\nlet w = cos(s)\nlet z = sin(v)')).includes(expr))
            const inline = opposite(0, range, '0.5')
            assert.ok(save(build(literal(0), inline, 'return a', 'cos(s)\nlet w = cos(s)\nlet z = sin(v)')).includes(inline))
            const source = withLiteral('cos(s)\nlet w = cos(s)\nlet z = sin(v)', 0)
            assert.ok(save(build(removedScalar(0), inline, 'return a', source)).includes(inline))
            assert.ok(save(build(range, paired(0, '0.5'), 'return a', source)).includes(paired(0, '0.5')))
            const scalarSource = withScalar('cos(s)\nlet w = cos(s)\nlet z = sin(v)', 0)
            assert.ok(save(build(range, paired(0, '0.5'), 'return a', scalarSource)).includes(paired(0, '0.5')))
            const alias = scalarRange(0, 'r', '0.5')
            assert.ok(save(build(range, alias, 'return a', source)).includes(alias))
        }
        for (const value of ['sin(cos(s))', 'snoise(x: s)', 'midi(channel: 1)']) {
            assert.ok(save(build('vec2(u, 1)', expr, 'return a', value)).includes(expr))
            assert.ok(save(build('vec2(u, x)', expr, 'return a', value)).includes(expr))
            const both = paired(0, '0.5')
            assert.ok(save(build('vec2(u, x)', both, 'return a', withLiteral(value, 0))).includes(both))
            const inlineBeside = opposite(0, 'vec2(u, x)', '0.5')
            assert.ok(save(build(literal(0), inlineBeside, 'return a', value)).includes(inlineBeside))
            const inline = opposite(0, 'vec2(u, 1)', '0.5')
            assert.ok(save(build(literal(0), inline, 'return a', value)).includes(inline))
            assert.ok(save(build(removedScalar(0), inline, 'return a', value)).includes(inline))
            assert.ok(save(build('vec2(u, 1)', paired(0, '0.5'), 'return a', withLiteral(value, 0))).includes(paired(0, '0.5')))
            assert.ok(save(build('vec2(u, 1)', paired(0, '0.5'), 'return a', withScalar(value, 0))).includes(paired(0, '0.5')))
        }
        const rebound = build('vec2(u, 1)', expr, 'return a', 'cos(s)\nlet s = sin(v)')
        const text = unparse({ ...rebound, vars: rebound.vars.slice(-3).filter(v => v.name !== 'r') })
        assert.ok(text.includes('vec2(cos(sin(0.4)), 1)'), text)
    })
})

describe('signal aliases inside retained inline range and endpoint components', () => {
    const program = source => {
        const p = compile(source)
        assert.deepEqual(p.diagnostics, [])
        return p
    }
    const save = (p, ...names) => unparse({ ...p, vars: p.vars.filter(v => v.name === 'a' || names.includes(v.name)) })
    const argsOf = p => {
        const result = findReturnPlan(p).value
        return (result.properties?.c ?? result).args
    }
    for (const [name, offset] of [['map', 1], ['colorMix', 0]]) {
        const build = (expr, body, signal = 'sin(v)', value) => program('search synth\nlet x = 0.7\nlet v = 0.4\nlet s = ' + signal
            + '\nlet t = cos(x)' + (value ? '\nlet u = ' + value : '') + '\nlet a = ' + expr + '\n' + body + '\nrender(o0)')
        const call = (side, component, amount = '0.5') => {
            const left = side ? '0' : component
            const right = side ? component : '2'
            return offset ? 'map(' + amount + ', vec2(' + left + ', 1), vec2(1, ' + right + '))'
                : 'colorMix(rgb(' + left + ', 1, 0), rgb(1, 0, ' + right + '), ' + amount + ')'
        }
        const componentOf = (p, side = 0, operand = side) => argsOf(p)[offset + operand].args[side ? offset ? 1 : 2 : 0]
        const named = (expr, body, value = 'cos(s)', signal = 'sin(v)') =>
            build(expr, body, signal, value)
        const both = (amount, left = 'u', right = 'u') => offset
            ? 'map(' + amount + ', vec2(' + left + ', 1), vec2(1, ' + right + '))'
            : 'colorMix(rgb(' + left + ', 1, 0), rgb(1, 0, ' + right + '), ' + amount + ')'
        const amountsFor = value => {
            const amounts = [['0.5'], ['x'], ['cos(x)'], ['sin(x)'], ['cos(x)', 'w'], ['sin(x)', 'w']]
            if (value !== 'snoise(s, t)') amounts.push(['cos(s)'], ['snoise(x, s)'])
            return amounts
        }
        for (const stmt of ['return a', 'return {c: a}']) {
            for (const value of ['cos(s)', 'snoise(s, x)', 'snoise(s, t)', 'snoise(s, s)']) {
                for (const [signal, ref] of amountsFor(value)) {
                    const amount = ref ?? signal
                    for (const side of [0, 1, 2, 3]) {
                        const full = offset ? 'vec2(' + value + ', ' + value + ')'
                            : 'rgb(' + value + ', ' + value + ', ' + value + ')'
                        const left = side === 1 ? offset ? 'vec2(0, 1)' : 'rgb(0, 1, 0)' : full
                        const right = side === 0 ? offset ? 'vec2(1, 2)' : 'rgb(1, 0, 2)' : full
                        const expr = side === 3 ? both(amount, value, value)
                            : offset ? 'map(' + amount + ', ' + left + ', ' + right + ')'
                            : 'colorMix(' + left + ', ' + right + ', ' + amount + ')'
                        it('restores repeated inline calls in ' + expr + (ref ? ' with ' + signal : '') + ' and ' + stmt, () => {
                            const part = 'part q { if (true) { ' + stmt + ' } }\nmaybe(0) { use(q, _id: "first") }'
                            for (const body of [stmt, 'maybe(0) { ' + stmt + ' }', part, part + '\nuse(q, _id: "last")']) {
                                const p = build(expr, body, ref ? 'sin(v)\nlet w = ' + signal : 'sin(v)')
                                const live = unparse(p)
                                assert.ok(live.includes('let a = ' + expr))
                                const text = save(p)
                                const reopened = program(text)
                                const active = program(text.replace('maybe(0)', 'maybe(1)'))
                                const args = argsOf(active)
                                if (signal.includes('(')) assert.equal(args[offset ? 0 : 2].type, 'Call', text)
                                for (const i of [0, 1]) {
                                    if (side < 2 && side !== i) continue
                                    for (const node of side === 3 ? [componentOf(active, i)] : args[offset + i].args) {
                                        assert.equal(node.args[0].type, 'Call', text)
                                        assert.equal(node.args[0].name, 'sin', text)
                                        assert.equal(node.args[0].args[0].value, 0.4)
                                    }
                                }
                                assert.equal(unparse(reopened), text)
                                assert.deepEqual(reopened.compileDecisions, p.compileDecisions)
                                assert.equal(unparse(p), live)
                            }
                        })
                    }
                }
            }
        }
        it('preserves alias bindings for repeated inline components of ' + name, () => {
            const repeated = value => offset ? 'map(0.5, vec2(' + value + ', ' + value + '), vec2(1, 2))'
                : 'colorMix(rgb(' + value + ', 1, ' + value + '), rgb(1, 0, 2), 0.5)'
            const expr = repeated('cos(s)')
            const expanded = repeated('cos(sin(0.4))')
            const p = build(expr, 'return a')
            assert.ok(save(p, 's', 'v').includes(expr))
            assert.ok(save(p, 'v').includes(repeated('cos(sin(v))')))
            const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['s'] })
            assert.ok(visible.includes(expr), visible)
            const local = save(build(expr, 'if (true) { let s = sin(1)\nreturn a }'))
            assert.ok(local.includes(expanded), local)
            const rebound = build(expr, 'let s = sin(v)\nreturn a')
            const text = unparse({ ...rebound, vars: rebound.vars.slice(-2) })
            assert.ok(text.includes(expanded), text)
            assert.equal(unparse(program(text)), text)
            const saved = save(build(expr.replace('cos(s)', '/* first */ cos(/* input */ s)'), 'return a'))
            for (const tag of ['/* first */', '/* input */']) assert.equal(saved.split(tag).length, 2)
            assert.equal(unparse(program(saved)), saved)
            const shared = build(expr, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")')
            componentOf(shared).args[0].args[0].value = 0.9
            assert.ok(save(shared).includes(expr))
            const malformed = build(expr, 'return a')
            delete argsOf(malformed)[offset].args[offset ? 1 : 2].args[0].args[0]
            assert.ok(save(malformed).includes(expr))
            const scalar = expr.replace('cos(s)', 'sin(x)')
            assert.ok(save(build(scalar, 'return a')).includes(expanded.replace('cos(sin(0.4))', 'sin(0.7)')))
            for (const other of ['cos(z)', 'sin(s)', 'cos(t)', 'u']) {
                const mixed = expr.replace('cos(s)', other)
                assert.ok(save(named(mixed, 'return a', 'cos(s)\nlet z = sin(v)')).includes(mixed), mixed)
            }
            for (const other of ['sin(s)', 'cos(z)', 'u', 'sin(x)', 'cos(1)']) {
                const mixed = expr.replace(', 2)', ', ' + other + ')')
                assert.ok(save(named(mixed, 'return a', 'cos(s)\nlet z = sin(v)')).includes(mixed), mixed)
            }
            for (const amount of ['sin(x)', 't', 'cos(s)']) {
                const varied = expr.replace('0.5', amount)
                const resolved = expanded.replace('0.5', amount === 'sin(x)' ? 'sin(0.7)'
                    : amount === 't' ? 'cos(0.7)' : 'cos(sin(0.4))')
                const original = build(varied, 'return a')
                assert.ok(save(original).includes(resolved), resolved)
                assert.ok(save(original, 'v', 'x', 's', 't').includes(varied))
                const visible = unparse({ ...original, vars: original.vars.slice(-1) }, {}, { visibleLets: ['s', 't', 'x'] })
                assert.ok(visible.includes(varied), visible)
                const local = save(build(varied, 'if (true) { let s = sin(1)\nreturn a }'))
                assert.ok(local.includes(resolved), local)
                const rebound = build(varied, 'let s = sin(v)\nreturn a')
                assert.ok(unparse({ ...rebound, vars: rebound.vars.slice(-2) }).includes(resolved))
                const annotated = save(build(varied.replace('cos(s)', '/* call */ cos(/* input */ s)'), 'return a'))
                for (const tag of ['/* call */', '/* input */']) assert.equal(annotated.split(tag).length, 2)
                assert.equal(unparse(program(annotated)), annotated)
                const conflict = build(varied, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")')
                componentOf(conflict).args[0].args[0].value = 0.9
                assert.ok(save(conflict).includes(varied))
                const damaged = build(varied, 'return a')
                delete argsOf(damaged)[offset].args[offset ? 1 : 2].args[0].args[0]
                assert.ok(save(damaged).includes(varied))
                for (const other of ['cos(z)', 'sin(s)', 'u', 'sin(x)']) {
                    const mixed = expr.replace('cos(s)', other).replace('0.5', amount)
                    assert.ok(save(named(mixed, 'return a', 'cos(s)\nlet z = sin(v)')).includes(mixed), mixed)
                }
            }
            for (const amount of ['cos(t)', 'cos(z)', 'snoise(s, t)', 'snoise(x: s)', 'w']) {
                const unsupported = expr.replace('0.5', amount)
                assert.ok(save(named(unsupported, 'return a', 'cos(s)\nlet z = sin(v)\nlet w = cos(s)')).includes(unsupported))
            }
        })
        for (const stmt of ['return a', 'return {c: a}']) {
            for (const value of ['cos(s)', 'snoise(s, x)', 'snoise(s, t)', 'snoise(s, s)']) {
                for (const [signal, ref] of amountsFor(value)) {
                    const amount = ref ?? signal
                    for (const all of [false, true]) {
                        const expr = offset
                            ? 'map(' + amount + ', vec2(u, u), vec2(u, ' + (all ? 'u' : '2') + '))'
                            : 'colorMix(rgb(u, u, u), rgb(u, ' + (all ? 'u, u' : '1, 0') + '), ' + amount + ')'
                        it('restores ' + value + ' in ' + expr + (ref ? ' with ' + signal : '') + ' and ' + stmt, () => {
                            const part = 'part q { if (true) { ' + stmt + ' } }\nmaybe(0) { use(q, _id: "first") }'
                            for (const body of [stmt, 'maybe(0) { ' + stmt + ' }', part, part + '\nuse(q, _id: "last")']) {
                                const p = named(expr, body, ref ? value + '\nlet w = ' + signal : value)
                                const live = unparse(p)
                                assert.ok(live.includes('let a = ' + expr))
                                const text = save(p)
                                const reopened = program(text)
                                const args = argsOf(program(text.replace('maybe(0)', 'maybe(1)')))
                                if (signal.includes('(')) assert.equal(args[offset ? 0 : 2].type, 'Call', text)
                                for (const side of [0, 1]) {
                                    const nodes = args[offset + side].args
                                    for (const node of side && !all ? nodes.slice(0, 1) : nodes) {
                                        assert.equal(node.type, 'Call', text)
                                        assert.equal(node.args[0].name, 'sin', text)
                                        assert.equal(node.args[0].args[0].value, 0.4)
                                    }
                                }
                                assert.equal(unparse(reopened), text)
                                assert.deepEqual(reopened.compileDecisions, p.compileDecisions)
                                assert.equal(unparse(p), live)
                            }
                        })
                    }
                }
            }
        }
        it('preserves one captured signal in every component of ' + name, () => {
            const fill = c => offset ? 'map(0.5, vec2(' + c + ', ' + c + '), vec2(' + c + ', ' + c + '))'
                : 'colorMix(rgb(' + c + ', ' + c + ', ' + c + '), rgb(' + c + ', ' + c + ', ' + c + '), 0.5)'
            const expr = fill('u')
            const expanded = fill('cos(sin(0.4))')
            const p = named(expr, 'return a')
            assert.ok(save(p, 'v', 's').includes(fill('cos(s)')))
            assert.ok(save(p, 'v', 's', 'u').includes(expr))
            const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['s'] })
            assert.ok(visible.includes(fill('cos(s)')), visible)
            const local = save(named(expr, 'if (true) { let u = cos(1)\nreturn a }'))
            assert.ok(local.includes(expanded), local)
            const rebound = named(expr, 'return a', 'cos(s)\nlet s = sin(v)')
            const text = unparse({ ...rebound, vars: rebound.vars.slice(-2) })
            assert.ok(text.includes(expanded), text)
            assert.equal(unparse(program(text)), text)
            const saved = save(named(expr.replace('u', '/* first */ u'), 'return a'))
            assert.equal(saved.split('/* first */').length, 2)
            assert.equal(unparse(program(saved)), saved)
            const shared = named(expr, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")')
            componentOf(shared, 1).args[0].args[0].value = 0.9
            assert.ok(save(shared).includes(expr))
            const damaged = named(expr, 'return a')
            delete componentOf(damaged, 1).args[0].args[0]
            assert.ok(save(damaged).includes(expr))
            for (const other of ['w', 'cos(s)', 'sin(x)', 't']) {
                const mixed = expr.replace('u)', other + ')')
                assert.ok(save(named(mixed, 'return a', 'cos(s)\nlet w = cos(s)')).includes(mixed))
            }
        })
        for (const [first, last] of [[0, 1], [0, 0], [1, 1]]) {
            const placement = first === last ? 'operand ' + first : 'both operands'
            const pair = (amount, left = 'u', right = 'u') => {
                if (first !== last) return both(amount, left, right)
                const range = offset ? 'vec2(' + left + ', ' + right + ')' : 'rgb(' + left + ', 1, ' + right + ')'
                const from = first ? offset ? 'vec2(0, 1)' : 'rgb(0, 1, 0)' : range
                const to = first ? range : offset ? 'vec2(1, 2)' : 'rgb(1, 0, 2)'
                return offset ? 'map(' + amount + ', ' + from + ', ' + to + ')'
                    : 'colorMix(' + from + ', ' + to + ', ' + amount + ')'
            }
            const at = (p, side) => componentOf(p, side, side ? last : first)
            const thirdUse = expr => first !== last ? expr.replace('u, 1', 'u, u')
                : first ? expr.replace('(0, 1', '(u, 1') : expr.replace(', 2)', ', u)')
            for (const stmt of ['return a', 'return {c: a}']) {
                const part = 'part q { if (true) { ' + stmt + ' } }\nmaybe(0) { use(q, _id: "first") }'
                for (const [value, expected] of [
                    ['cos(s)', 'cos(sin(0.4))'],
                    ['snoise(s, x)', 'snoise(sin(0.4), 0.7)'],
                    ['snoise(s, t)', 'snoise(sin(0.4), cos(0.7))'],
                    ['snoise(s, s)', 'snoise(sin(0.4), sin(0.4))']
                ]) {
                    const amounts = [
                        ['0.5'], ['x'], ['sin(x)'], ['cos(x)'], ['sin(x)', 'w'], ['cos(x)', 'w']
                    ]
                    if (value !== 'snoise(s, t)') amounts.push(['cos(s)'], ['snoise(s, x)'])
                    for (const [amount, ref] of amounts) {
                        const label = ref ? ref + ' = ' + amount : amount
                        it('restores ' + value + ' in ' + placement + ' of ' + name + ' with ' + label + ' and ' + stmt, () => {
                            const expr = pair(ref ?? amount)
                            const expanded = pair(amount.replace(/\bs\b/, 'sin(0.4)').replace('x', '0.7'), expected, expected)
                            for (const body of [stmt, 'maybe(0) { ' + stmt + ' }', part, part + '\nuse(q, _id: "last")']) {
                                const p = named(expr, body, ref ? value + '\nlet ' + label : value)
                                const live = unparse(p)
                                assert.ok(live.includes('let a = ' + expr))
                                const text = save(p)
                                const reopened = program(text)
                                const active = program(text.replace('maybe(0)', 'maybe(1)'))
                                for (const side of [0, 1]) {
                                    const node = at(active, side)
                                    assert.equal(node.type, 'Call', text)
                                    assert.equal(node.args[0].name, 'sin')
                                    assert.equal(node.args[0].args[0].value, 0.4)
                                }
                                assert.ok(text.includes(expanded), text)
                                assert.equal(unparse(reopened), text)
                                assert.deepEqual(reopened.compileDecisions, p.compileDecisions)
                                assert.equal(unparse(p), live)
                            }
                        })
                    }
                }
            }
            it('preserves the captured component in ' + placement + ' of ' + name, () => {
                const expr = pair('x')
                const expanded = pair('0.7', 'cos(sin(0.4))', 'cos(sin(0.4))')
                if (!offset && first === last) {
                    const adjacent = pair('0.5').replace('u, 1, u', 'u, u, 0')
                    const saved = save(named(adjacent, 'return a'))
                    assert.ok(saved.includes('rgb(cos(sin(0.4)), cos(sin(0.4)), 0)'), saved)
                    assert.equal(unparse(program(saved)), saved)
                }
                const p = named(expr, 'return a')
                assert.ok(save(p, 'x', 'v', 's').includes(pair('x', 'cos(s)', 'cos(s)')))
                assert.ok(save(p, 'x', 'v', 's', 'u').includes(expr))
                const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['s'] })
                assert.ok(visible.includes(pair('0.7', 'cos(s)', 'cos(s)')), visible)
                const edited = program(save(p, 'v').replace('v = 0.4', 'v = 0.8'))
                for (const side of [0, 1]) assert.equal(at(edited, side).args[0].args[0].value, 0.8)
                const local = save(named(expr, 'if (true) { let u = sin(1)\nreturn a }'))
                assert.ok(local.includes(expanded), local)
                const rebound = named(expr, 'let s = cos(1)\nlet u = sin(1)\nreturn a')
                const text = unparse({ ...rebound, vars: rebound.vars.slice(-3) })
                assert.ok(text.includes(expanded), text)
                assert.equal(unparse(program(text)), text)
                const replaced = named(expr, 'return a', 'cos(s)\nlet s = sin(v)')
                const after = unparse({ ...replaced, vars: replaced.vars.slice(-2) })
                assert.ok(after.includes(expanded), after)
                const annotated = named(pair('x', '/* left */ u', '/* right */ u'), 'return a', 'cos(/* input */ s)')
                const saved = save(annotated)
                for (const tag of ['/* left */', '/* right */']) assert.equal(saved.split(tag).length, 2)
                assert.ok(saved.includes('/* input */'))
                assert.equal(unparse(program(saved)), saved)
            })
            it('rejects distinct or conflicting component signals in ' + placement + ' of ' + name, () => {
                const expr = pair('0.5')
                const shared = named(expr, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")')
                at(shared, 1).args[0].args[0].value = 0.9
                assert.ok(save(shared).includes(expr))
                for (const change of [
                    node => { node._varRef = 'other' },
                    node => { node.args[0]._varRef = 'changed' },
                    node => { node.args[0].args[0].value = 0.8 },
                    node => { delete node.args[0].args[0] },
                    node => { node.kwargs = { x: 1 } }
                ]) {
                    const damaged = named(expr, 'return a')
                    change(at(damaged, 1))
                    assert.ok(save(damaged).includes(expr))
                }
                if (!offset && first === last) {
                    const triple = expr.replace('u, 1, u', 'u, u, u')
                    assert.ok(save(named(triple, 'return a')).includes(triple.replaceAll('u', 'cos(sin(0.4))')))
                }
                const third = thirdUse(expr)
                assert.ok(save(named(third, 'return a')).includes(third.replaceAll('u', 'cos(sin(0.4))')))
                for (const unsupported of [
                    pair('0.5', 'u', 'w'), pair('0.5', 'cos(s)', 'u'), pair('0.5', 'u', 'cos(s)'),
                    pair('sin(t)'), third.replace('u', 'w'), pair('0.5', 't', 'u')
                ]) assert.ok(save(named(unsupported, 'return a', 'cos(s)\nlet w = cos(s)')).includes(unsupported), unsupported)
                for (const [value, signal] of [
                    ['snoise(x: s)', 'sin(v)'], ['cos(s)', 'midi(channel: 1)'], ['cos(z)', 'sin(v)\nlet z = cos(s)']
                ]) assert.ok(save(named(expr, 'return a', value, signal)).includes(expr))
            })
            it('preserves shared components in ' + placement + ' with an inline scalar-fed amount in ' + name, () => {
                const expr = pair('sin(x)')
                const p = named(expr, 'return a')
                const expanded = pair('sin(0.7)', 'cos(sin(0.4))', 'cos(sin(0.4))')
                assert.ok(save(p, 'v', 's', 'u').includes(pair('sin(0.7)')))
                assert.ok(save(p, 'x', 'v', 's').includes(pair('sin(x)', 'cos(s)', 'cos(s)')))
                const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['s'] })
                assert.ok(visible.includes(pair('sin(0.7)', 'cos(s)', 'cos(s)')), visible)
                const local = save(named(expr, 'if (true) { let u = sin(1)\nreturn a }'))
                assert.ok(local.includes(expanded), local)
                const rebound = named(expr, 'let s = cos(1)\nlet u = sin(1)\nreturn a')
                const text = unparse({ ...rebound, vars: rebound.vars.slice(-3) })
                assert.ok(text.includes(expanded), text)
                assert.equal(unparse(program(text)), text)
                const annotated = named(pair('sin(/* amount */ x)', '/* left */ u', '/* right */ u'), 'return a')
                const saved = save(annotated)
                for (const tag of ['/* left */', '/* right */', '/* amount */']) assert.equal(saved.split(tag).length, 2)
                assert.equal(unparse(program(saved)), saved)
                const shared = named(expr, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")')
                at(shared, 1).args[0].args[0].value = 0.9
                assert.ok(save(shared).includes(expr))
                for (const change of [
                    node => { node._varRef = 'other' },
                    node => { node.args[0]._varRef = 'changed' },
                    node => { node.args[0].args[0].value = 0.8 },
                    node => { delete node.args[0].args[0] },
                    node => { node.kwargs = { x: 1 } }
                ]) {
                    const damaged = named(expr, 'return a')
                    change(at(damaged, 1))
                    assert.ok(save(damaged).includes(expr))
                }
                if (!offset && first === last) {
                    const triple = expr.replace('u, 1, u', 'u, u, u')
                    assert.ok(save(named(triple, 'return a')).includes(triple.replaceAll('u', 'cos(sin(0.4))').replace('sin(x)', 'sin(0.7)')))
                }
                const third = thirdUse(expr)
                assert.ok(save(named(third, 'return a')).includes(third.replaceAll('u', 'cos(sin(0.4))').replace('sin(x)', 'sin(0.7)')))
                for (const unsupported of [
                    pair('sin(x)', 'u', 'w'), pair('sin(x)', 'cos(s)', 'u'), pair('sin(x)', 'u', 'cos(s)'),
                    pair('sin(t)'), pair('w'), pair('snoise(x: x)'), third.replace('u', 'w')
                ]) assert.ok(save(named(unsupported, 'return a', 'cos(s)\nlet w = cos(s)')).includes(unsupported), unsupported)
            })
            it('shares one signal between an inline amount and both uses in ' + placement + ' of ' + name, () => {
                const expr = pair('sin(s)')
                const p = named(expr, 'return a')
                const expanded = pair('sin(sin(0.4))', 'cos(sin(0.4))', 'cos(sin(0.4))')
                const partial = pair('sin(s)', 'cos(s)', 'cos(s)')
                assert.ok(save(p, 'v', 's').includes(partial))
                assert.ok(save(p, 'v', 's', 'u').includes(expr))
                const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['s'] })
                assert.ok(visible.includes(partial), visible)
                const local = save(named(expr, 'if (true) { let s = cos(1)\nreturn a }'))
                assert.ok(local.includes(expanded), local)
                const rebinding = named(expr, 'let s = cos(1)\nlet u = sin(1)\nreturn a')
                const text = unparse({ ...rebinding, vars: rebinding.vars.slice(-3) })
                assert.ok(text.includes(expanded), text)
                assert.equal(unparse(program(text)), text)
                const annotated = named(pair('sin(/* amount */ s)', '/* left */ u', '/* right */ u'), 'return a')
                const saved = save(annotated)
                for (const tag of ['/* left */', '/* right */', '/* amount */']) assert.equal(saved.split(tag).length, 2)
                assert.equal(unparse(program(saved)), saved)
                const shared = named(expr, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")')
                at(shared, 1).args[0].args[0].value = 0.9
                assert.ok(save(shared).includes(expr))
                for (const value of ['cos(s)', 'snoise(s, x)', 'snoise(s, s)']) {
                    const rebound = named(expr, 'return a', value + '\nlet s = sin(v)')
                    assert.ok(save(rebound).includes(expr))
                }
                assert.ok(save(named(expr, 'return a', 'snoise(s, t)')).includes(expr))
                const third = thirdUse(expr)
                const extended = named(third, 'return a')
                assert.ok(save(extended, 'v', 's').includes(third.replaceAll('u', 'cos(s)')))
                assert.ok(save(named(third, 'return a', 'cos(s)\nlet s = sin(v)')).includes(third))
                const conflict = named(third, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")')
                at(conflict, 1).args[0].args[0].value = 0.9
                assert.ok(save(conflict).includes(third))
                for (const unsupported of [
                    pair('sin(s)', 'u', 'w'), pair('sin(s)', 'cos(s)', 'u'), pair('sin(z)'),
                    pair('snoise(s, t)'), pair('snoise(x: s)'), pair('w'), third.replace('u', 'w'), third.replace('u', 'cos(s)')
                ]) assert.ok(save(named(unsupported, 'return a', 'cos(s)\nlet w = cos(s)\nlet z = sin(v)')).includes(unsupported), unsupported)
            })
            it('preserves shared components in ' + placement + ' with a named scalar-fed amount in ' + name, () => {
                const expr = pair('w')
                const value = 'cos(s)\nlet w = cos(x)'
                const p = named(expr, 'return a', value)
                const expanded = pair('cos(0.7)', 'cos(sin(0.4))', 'cos(sin(0.4))')
                assert.ok(save(named(pair('t'), 'return a')).includes(expanded))
                assert.ok(save(p, 'x', 'w').includes(pair('w', 'cos(sin(0.4))', 'cos(sin(0.4))')))
                assert.ok(save(p, 'v', 's', 'u').includes(pair('cos(0.7)')))
                const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['s', 'w'] })
                assert.ok(visible.includes(pair('w', 'cos(s)', 'cos(s)')), visible)
                const local = save(named(expr, 'if (true) { let w = sin(1)\nreturn a }', value))
                assert.ok(local.includes(expanded), local)
                const rebound = named(expr, 'let w = sin(1)\nlet u = sin(1)\nreturn a', value)
                const text = unparse({ ...rebound, vars: rebound.vars.slice(-3) })
                assert.ok(text.includes(expanded), text)
                assert.equal(unparse(program(text)), text)
                const annotated = named(pair('/* amount */ w', '/* left */ u', '/* right */ u'), 'return a', value)
                const saved = save(annotated)
                for (const tag of ['/* left */', '/* right */', '/* amount */']) assert.equal(saved.split(tag).length, 2)
                assert.equal(unparse(program(saved)), saved)
                const shared = named(expr, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")', value)
                at(shared, 1).args[0].args[0].value = 0.9
                assert.ok(save(shared).includes(expr))
                const damaged = named(expr, 'return a', value)
                at(damaged, 1)._varRef = 'other'
                assert.ok(save(damaged).includes(expr))
                for (const amount of ['cos(s)', 'snoise(x, s)', 'sin(cos(v))', 'snoise(x: v)', 'midi(channel: 1)']) {
                    assert.ok(save(named(expr, 'return a', 'cos(s)\nlet w = ' + amount)).includes(expr))
                }
                const third = thirdUse(expr)
                assert.ok(save(named(third, 'return a', value), 'x', 'w').includes(third.replaceAll('u', 'cos(sin(0.4))')))
                assert.ok(save(named(third, 'return a', 'cos(s)\nlet w = sin(s)')).includes(third))
                for (const unsupported of [pair('w', 'u', 'z'), pair('w', 'cos(s)', 'u'), third.replace('u', 'z')]) {
                    assert.ok(save(named(unsupported, 'return a', value + '\nlet z = cos(s)')).includes(unsupported))
                }
            })
        }
        for (const stmt of ['return a', 'return {c: a}']) {
            const part = 'part q { if (true) { ' + stmt + ' } }\nmaybe(0) { use(q, _id: "first") }'
            for (const side of [0, 1]) {
                for (const [value, expected] of [
                    ['cos(s)', 'cos(sin(0.4))'],
                    ['snoise(s, x)', 'snoise(sin(0.4), 0.7)'],
                    ['snoise(s, t)', 'snoise(sin(0.4), cos(0.7))'],
                    ['snoise(s, s)', 'snoise(sin(0.4), sin(0.4))']
                ]) {
                    it('restores ' + value + ' through a named component of ' + name + ' side ' + side + ' with ' + stmt, () => {
                        for (const [amount, resolved, ref] of [
                            ['0.5', '0.5'], ['x', '0.7'], ['sin(x)', 'sin(0.7)'],
                            ['cos(x)', 'cos(0.7)'], ['cos(v)', 'cos(0.4)'], ['sin(1)', 'sin(1)'],
                            ['snoise(v, x)', 'snoise(0.4, 0.7)'],
                            ['cos(x)', 'cos(0.7)', 'w'], ['cos(v)', 'cos(0.4)', 'w'],
                            ['sin(1)', 'sin(1)', 'w'], ['sin(x)', 'sin(0.7)', 'w'],
                            ['snoise(x, v)', 'snoise(0.7, 0.4)', 'w'],
                            ...(value === 'snoise(s, t)' ? [] : [
                                ['cos(s)', 'cos(sin(0.4))'], ['snoise(s, x)', 'snoise(sin(0.4), 0.7)'],
                                ['snoise(x, s)', 'snoise(0.7, sin(0.4))'], ['max(s, s)', 'max(sin(0.4), sin(0.4))']
                            ])
                        ]) {
                            const expr = call(side, 'u', ref || amount)
                            for (const body of [stmt, 'maybe(0) { ' + stmt + ' }', part, part + '\nuse(q, _id: "last")']) {
                                const p = named(expr, body, ref ? value + '\nlet w = ' + amount : value)
                                const live = unparse(p)
                                assert.ok(live.includes('let a = ' + expr))
                                const text = save(p)
                                const reopened = program(text)
                                const node = componentOf(program(text.replace('maybe(0)', 'maybe(1)')), side)
                                assert.equal(node.type, 'Call', text)
                                assert.equal(node.args[0].name, 'sin')
                                assert.equal(node.args[0].args[0].value, 0.4)
                                assert.ok(text.includes(call(side, expected, resolved)), text)
                                assert.equal(unparse(reopened), text)
                                assert.deepEqual(reopened.compileDecisions, p.compileDecisions)
                                assert.equal(unparse(p), live)
                            }
                        }
                    })
                }
            }
        }
        it('retains one shared signal in the amount and named component of ' + name, () => {
            const expr = call(0, 'u', 'cos(s)')
            const p = named(expr, 'return a')
            const expanded = call(0, 'cos(sin(0.4))', 'cos(sin(0.4))')
            assert.ok(save(p, 'v', 's').includes(call(0, 'cos(s)', 'cos(s)')))
            assert.ok(save(p, 'v', 's', 'u').includes(expr))
            const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['s'] })
            assert.ok(visible.includes(call(0, 'cos(s)', 'cos(s)')), visible)
            const edited = program(save(p, 'v').replace('v = 0.4', 'v = 0.8'))
            assert.equal(componentOf(edited).args[0].args[0].value, 0.8)
            assert.equal(argsOf(edited)[offset ? 0 : 2].args[0].args[0].value, 0.8)
            const local = save(named(expr, 'if (true) { let s = sin(1)\nreturn a }'))
            assert.ok(local.includes(expanded), local)
            const rebound = named(expr, 'let s = cos(1)\nlet u = sin(1)\nreturn a')
            const text = unparse({ ...rebound, vars: rebound.vars.slice(-3) })
            assert.ok(text.includes(expanded), text)
            assert.equal(unparse(program(text)), text)
            const annotated = named(call(1, '/* comp */ u', 'cos(/* amount */ s)'), 'return a',
                'cos(/* input */ s)', 'snoise(v, x)')
            const saved = save(annotated)
            for (const tag of ['/* comp */', '/* input */', '/* amount */']) assert.equal(saved.split(tag).length, 2)
            assert.equal(componentOf(program(saved), 1).args[0].name, 'snoise')
            assert.equal(unparse(program(saved)), saved)
        })
        it('keeps mismatched or unsupported shared signals in ' + name, () => {
            const expr = call(0, 'u', 'cos(s)')
            for (const body of ['return a', 'return {c: a}']) {
                for (const side of [0, 1]) {
                    const use = call(side, 'u', 'cos(s)')
                    for (const value of ['cos(s)', 'snoise(x, s)', 'max(s, s)']) {
                        const rebound = named(use, body, value + '\nlet s = sin(v)')
                        assert.ok(save(rebound).includes(use))
                    }
                }
            }
            const shared = named(expr, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")')
            componentOf(shared).args[0].args[0].value = 0.9
            assert.ok(save(shared).includes(expr))
            for (const change of [
                node => { node._varRef = 'other' },
                node => { node.args[0]._varRef = 'changed' },
                node => { node.args[0].args[0].value = 0.8 },
                node => { delete node.args[0].args[0] },
                node => { node.kwargs = { x: 1 } }
            ]) {
                const damaged = named(expr, 'return a')
                change(componentOf(damaged))
                assert.ok(save(damaged).includes(expr))
            }
            for (const [value, signal] of [
                ['cos(t)', 'sin(v)'], ['cos(z)', 'sin(v)\nlet z = sin(v)'],
                ['snoise(s, t)', 'sin(v)'], ['cos(z)', 'sin(v)\nlet z = cos(s)'],
                ['snoise(x: s)', 'sin(v)'], ['cos(s)', 'midi(channel: 1)']
            ]) assert.ok(save(named(expr, 'return a', value, signal)).includes(expr))
            for (const unsupported of [
                call(0, 'u', 'max(t, s)'), call(0, 'u', 'w'), call(0, 'u', 'snoise(x: s)'),
                expr.replace('u, 1', 'u, cos(x)'),
                both('cos(s)', 'u', 'w')
            ]) assert.ok(save(named(unsupported, 'return a', 'cos(s)\nlet w = cos(s)')).includes(unsupported))
        })
        it('retains the correct names for a signal component with a named amount in ' + name, () => {
            const expr = call(0, 'u', 'w')
            const value = 'cos(s)\nlet w = snoise(x, v)'
            const p = named(expr, 'return a', value)
            const expanded = call(0, 'cos(sin(0.4))', 'snoise(0.7, 0.4)')
            assert.ok(save(p, 'x', 'v', 'w').includes(call(0, 'cos(sin(v))', 'w')))
            assert.ok(save(p, 's', 'v', 'u').includes(call(0, 'u', 'snoise(0.7, v)')))
            const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['v', 's', 'x'] })
            assert.ok(visible.includes(call(0, 'cos(s)', 'snoise(x, v)')), visible)
            const edited = program(save(p, 'v', 'x').replace('v = 0.4', 'v = 0.8'))
            assert.equal(componentOf(edited).args[0].args[0].value, 0.8)
            assert.equal(argsOf(edited)[offset ? 0 : 2].args[1].value, 0.8)
            const local = save(named(expr, 'if (true) { let w = cos(1)\nreturn a }', value))
            assert.ok(local.includes(expanded), local)
            const rebound = named(expr, 'let w = cos(1)\nlet u = sin(1)\nreturn a', value)
            const text = unparse({ ...rebound, vars: rebound.vars.slice(-3) })
            assert.ok(text.includes(expanded), text)
            assert.equal(unparse(program(text)), text)
            const annotated = named(call(1, '/* comp */ u', '/* amount */ w'), 'return a', value)
            const saved = save(annotated)
            for (const tag of ['/* comp */', '/* amount */']) assert.equal(saved.split(tag).length, 2)
            assert.equal(unparse(program(saved)), saved)
            const existing = save(named(call(1, 'u', 't'), 'return a'))
            assert.ok(existing.includes(call(1, 'cos(sin(0.4))', 'cos(0.7)')), existing)
        })
        it('keeps conflicting or unsupported named signals in ' + name, () => {
            const expr = call(0, 'u', 'w')
            const value = 'cos(s)\nlet w = cos(x)'
            const shared = named(expr, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")', value)
            componentOf(shared).args[0].args[0].value = 0.9
            assert.ok(save(shared).includes(expr))
            for (const change of [
                node => { node._varRef = 'other' },
                node => { node.args[0]._varRef = 'changed' },
                node => { node.args[0].args[0].value = Infinity },
                node => { delete node.args[0].args[0] },
                node => { node.kwargs = { x: 1 } }
            ]) {
                const damaged = named(expr, 'return a', value)
                change(componentOf(damaged))
                assert.ok(save(damaged).includes(expr))
            }
            for (const amount of ['cos(s)', 'snoise(x, s)', 'sin(cos(v))', 'snoise(x: v)', 'midi(channel: 1)']) {
                assert.ok(save(named(expr, 'return a', 'cos(s)\nlet w = ' + amount)).includes(expr))
            }
            for (const unsupported of [
                expr.replace('u, 1', 'u, cos(x)'),
                both('w', 'u', 't')
            ]) assert.ok(save(named(unsupported, 'return a', value)).includes(unsupported))
        })
        it('keeps a named component independent of its inline amount in ' + name, () => {
            const expr = call(0, 'u', 'cos(x)')
            const p = named(expr, 'return a')
            const expanded = call(0, 'cos(sin(0.4))', 'cos(0.7)')
            assert.ok(save(p, 'x', 's', 'v').includes(call(0, 'cos(s)', 'cos(x)')))
            const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['v', 'x'] })
            assert.ok(visible.includes(call(0, 'cos(sin(v))', 'cos(x)')), visible)
            const edited = program(save(p, 'v', 'x').replace('v = 0.4', 'v = 0.8').replace('x = 0.7', 'x = 0.9'))
            assert.equal(componentOf(edited).args[0].args[0].value, 0.8)
            assert.equal(argsOf(edited)[offset ? 0 : 2].args[0].value, 0.9)
            const local = save(named(expr, 'if (true) { let u = cos(1)\nreturn a }'))
            assert.ok(local.includes(expanded), local)
            const rebound = named(expr, 'let s = cos(1)\nlet u = sin(1)\nreturn a')
            const text = unparse({ ...rebound, vars: rebound.vars.slice(-3) })
            assert.ok(text.includes(expanded), text)
            assert.equal(unparse(program(text)), text)
            const annotated = named(call(1, '/* comp */ u', 'cos(/* amount */ x)'), 'return a', 'cos(/* inner */ s)')
            const saved = save(annotated)
            for (const tag of ['/* comp */', '/* amount */', '/* inner */']) assert.equal(saved.split(tag).length, 2)
            assert.equal(unparse(program(saved)), saved)
        })
        it('rejects incompatible components and unsupported amounts in ' + name, () => {
            const expr = call(0, 'u', 'sin(x)')
            const shared = named(expr, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")')
            componentOf(shared).args[0].args[0].value = 0.9
            assert.ok(save(shared).includes(expr))
            for (const change of [
                node => { node._varRef = 'other' },
                node => { node.args[0]._varRef = 'changed' },
                node => { node.args[0].args[0].value = Infinity },
                node => { delete node.args[0].args[0] },
                node => { node.kwargs = { x: 1 } }
            ]) {
                const damaged = named(expr, 'return a')
                change(componentOf(damaged))
                assert.ok(save(damaged).includes(expr))
            }
            for (const [value, signal] of [
                ['sin(cos(s))', 'sin(v)'], ['snoise(x: s)', 'sin(v)'],
                ['cos(s)', 'midi(channel: 1)'], ['cos(z)', 'sin(v)\nlet z = cos(s)']
            ]) assert.ok(save(named(expr, 'return a', value, signal)).includes(expr))
            for (const unsupported of [
                call(0, 'u', 'snoise(x: x)'), call(0, 'u', 'cos(sin(x))'),
                expr.replace('u, 1', 'u, sin(x)'),
                both('sin(x)', 'u', 't')
            ]) assert.ok(save(named(unsupported, 'return a')).includes(unsupported))
        })
        it('preserves visible and rebound inputs of a named component in ' + name, () => {
            const expr = call(0, 'u', 'x')
            const p = named(expr, 'return a', 'snoise(s, t)')
            assert.ok(save(p, 'v', 's').includes(call(0, 'snoise(s, cos(0.7))', '0.7')))
            assert.ok(save(p, 'x', 't').includes(call(0, 'snoise(sin(0.4), t)', 'x')))
            assert.ok(save(p, 'v', 's', 't', 'x', 'u').includes(expr))
            const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['v', 't'] })
            assert.ok(visible.includes(call(0, 'snoise(sin(v), t)', '0.7')), visible)
            const expected = call(0, 'cos(sin(0.4))', '0.7')
            const rebound = named(expr, 'let s = cos(1)\nlet u = sin(1)\nreturn a')
            const text = unparse({ ...rebound, vars: rebound.vars.slice(-3) })
            assert.ok(text.includes(expected), text)
            assert.equal(unparse(program(text)), text)
            const local = save(named(expr, 'if (true) { let s = sin(0.9)\nreturn a }'))
            assert.ok(local.includes(expected), local)
            const edited = program(save(p, 'v').replace('v = 0.4', 'v = 0.8'))
            assert.equal(componentOf(edited).args[0].args[0].value, 0.8)
            const annotated = named(call(1, '/* component */ u'), 'return a', 'cos(/* input */ s)', 'snoise(v, x)')
            const saved = save(annotated)
            for (const tag of ['/* component */', '/* input */']) assert.equal(saved.split(tag).length, 2)
            assert.equal(componentOf(program(saved), 1).args[0].name, 'snoise')
            assert.equal(unparse(program(saved)), saved)
        })
        it('rejects conflicts and unsupported named components in ' + name, () => {
            const expr = call(0, 'u')
            const shared = named(expr, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")')
            componentOf(shared).args[0].args[0].value = 0.9
            assert.ok(save(shared).includes(expr))
            for (const change of [
                node => { node.args[0]._varRef = 'changed' },
                node => { node.args[0].args[0].value = Infinity },
                node => { delete node.args[0].args[0] },
                node => { node.kwargs = { x: 1 } },
                node => { node._varRef = 'other' }
            ]) {
                const damaged = named(expr, 'return a')
                change(componentOf(damaged))
                assert.ok(save(damaged).includes(expr))
            }
            for (const [value, signal] of [
                ['sin(cos(s))', 'sin(v)'], ['snoise(x: s)', 'sin(v)'],
                ['cos(s)', 'midi(channel: 1)'], ['cos(z)', 'sin(v)\nlet z = cos(s)']
            ]) assert.ok(save(named(expr, 'return a', value, signal)).includes(expr))
            for (const unsupported of [
                expr.replace('u, 1', 'u, cos(x)'),
                both('0.5', 'u', 't'),
                call(1, 'u').replace(offset ? 'vec2(0, 1)' : 'rgb(0, 1, 0)', offset ? 'vec2(t, 1)' : 'rgb(t, 1, 0)')
            ]) assert.ok(save(named(unsupported, 'return a')).includes(unsupported))
        })
        for (const stmt of ['return a', 'return {c: a}']) {
            const part = 'part q { if (true) { ' + stmt + ' } }\nmaybe(0) { use(q, _id: "first") }'
            for (const side of [0, 1]) {
                for (const [component, expected] of [
                    ['cos(s)', 'cos(sin(0.4))'],
                    ['snoise(x, s)', 'snoise(0.7, sin(0.4))'],
                    ['snoise(s, 0.7)', 'snoise(sin(0.4), 0.7)'],
                    ['snoise(s, t)', 'snoise(sin(0.4), cos(0.7))'],
                    ['snoise(s, s)', 'snoise(sin(0.4), sin(0.4))']
                ]) {
                    for (const amount of ['0.5', 'x']) {
                        const expr = call(side, component, amount)
                        const restored = call(side, expected, amount === 'x' ? '0.7' : amount)
                        it(expr + ' saved with ' + stmt, () => {
                            for (const body of [stmt, 'maybe(0) { ' + stmt + ' }', part, part + '\nuse(q, _id: "last")']) {
                                const p = build(expr, body)
                                const live = unparse(p)
                                assert.ok(live.includes('let a = ' + expr))
                                const text = save(p)
                                assert.ok(text.includes('let a = ' + restored), text)
                                const reopened = program(text)
                                const node = componentOf(program(text.replace('maybe(0)', 'maybe(1)')), side)
                                const inner = node.args[component.startsWith('snoise(x') ? 1 : 0]
                                assert.equal(inner.type, 'Call')
                                assert.equal(inner.name, 'sin')
                                assert.equal(inner.args[0].value, 0.4)
                                assert.equal(unparse(reopened), text)
                                assert.deepEqual(reopened.compileDecisions, p.compileDecisions)
                                assert.equal(unparse(p), live)
                            }
                        })
                    }
                }
            }
        }
        it('preserves partial, visible, rebound and edited inputs in ' + name, () => {
            const expr = call(0, 'snoise(s, t)', 'x')
            const p = build(expr, 'return a')
            assert.ok(save(p, 'v', 's').includes(call(0, 'snoise(s, cos(0.7))', '0.7')))
            assert.ok(save(p, 'x', 't').includes(call(0, 'snoise(sin(0.4), t)', 'x')))
            const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['v', 't'] })
            assert.ok(visible.includes(call(0, 'snoise(sin(v), t)', '0.7')), visible)
            const expected = call(0, 'snoise(sin(0.4), cos(0.7))', '0.7')
            const rebound = build(expr, 'let v = 0.9\nlet s = cos(v)\nlet t = sin(v)\nreturn a')
            const text = unparse({ ...rebound, vars: rebound.vars.slice(4) })
            assert.ok(text.includes(expected), text)
            assert.equal(unparse(program(text)), text)
            const local = save(build(expr, 'if (true) { let s = sin(0.9)\nreturn a }'))
            assert.ok(local.includes(expected), local)
            p.vars[1].expr.value = 0.8
            assert.equal(componentOf(program(unparse(p))).args[0].args[0].value, 0.8)
        })
        it('restores positional noise dependencies and comments for ' + name, () => {
            const expr = call(1, '/* component */ cos(/* input */ s)')
            const text = save(build(expr, 'return a', 'snoise(v, x)'))
            for (const tag of ['/* component */', '/* input */']) assert.equal(text.split(tag).length, 2)
            const reopened = program(text)
            const input = componentOf(reopened, 1).args[0]
            assert.equal(input.name, 'snoise')
            assert.deepEqual(input.args.map(arg => arg.value), [0.4, 0.7])
            assert.equal(unparse(reopened), text)
        })
        const paired = (left = 'cos(s)', right = 'sin(t)', amount = '0.5') => offset
            ? 'map(' + amount + ', vec2(' + left + ', 1), vec2(1, ' + right + '))'
            : 'colorMix(rgb(' + left + ', 1, 0), rgb(1, 0, ' + right + '), ' + amount + ')'
        it('restores a detached signal input in each inline operand of ' + name, () => {
            for (const stmt of ['return a', 'return {c: a}']) {
                const shared = 'part q { if (true) { ' + stmt + ' } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")'
                for (const [right, expected] of [
                    ['sin(t)', 'sin(cos(0.7))'],
                    ['sin(s)', 'sin(sin(0.4))'],
                    ['snoise(s, t)', 'snoise(sin(0.4), cos(0.7))']
                ]) {
                    for (const amount of ['0.5', 'x']) {
                        const expr = paired('cos(s)', right, amount)
                        const restored = paired('cos(sin(0.4))', expected, amount === 'x' ? '0.7' : amount)
                        for (const body of [stmt, 'maybe(0) { ' + stmt + ' }', shared]) {
                            const p = build(expr, body)
                            const live = unparse(p)
                            const text = save(p)
                            assert.ok(text.includes('let a = ' + restored), text)
                            const reopened = program(text)
                            assert.equal(unparse(reopened), text)
                            assert.deepEqual(reopened.compileDecisions, p.compileDecisions)
                            assert.equal(unparse(p), live)
                        }
                    }
                }
            }
        })
        it('preserves partial scope and rejects conflicting paired operands in ' + name, () => {
            const expr = paired()
            const p = build(expr, 'return a')
            assert.ok(save(p, 'x', 't').includes(paired('cos(sin(0.4))', 'sin(t)')))
            assert.ok(save(p, 'v', 's').includes(paired('cos(s)', 'sin(cos(0.7))')))
            const visible = unparse({ ...p, vars: p.vars.slice(-1) }, {}, { visibleLets: ['s', 'x'] })
            assert.ok(visible.includes(paired('cos(s)', 'sin(cos(x))')), visible)
            const shared = build(expr, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")')
            componentOf(shared, 1).args[0].args[0].value = 0.9
            assert.ok(save(shared).includes(expr))
            for (const side of [0, 1]) {
                const damaged = build(expr, 'return a')
                delete componentOf(damaged, side).args[0].args[0]
                assert.ok(save(damaged).includes(expr))
            }
            const same = offset ? 'map(0.5, vec2(cos(s), sin(t)), vec2(1, 2))'
                : 'colorMix(rgb(cos(s), sin(t), 0), rgb(1, 0, 2), 0.5)'
            assert.ok(save(build(same, 'return a')).includes(same))
        })
        it('keeps comments bound to both operands of ' + name + ' when signal names are rebound', () => {
            const expr = paired('/* left */ cos(/* first */ s)', '/* right */ sin(/* second */ t)')
            const p = build(expr, 'let s = cos(0.8)\nlet t = sin(0.9)\nreturn a')
            const text = unparse({ ...p, vars: p.vars.slice(4) })
            for (const tag of ['left', 'first', 'right', 'second']) {
                assert.equal(text.split('/* ' + tag + ' */').length, 2, text)
            }
            const reopened = program(text)
            assert.equal(componentOf(reopened).args[0].args[0].value, 0.4)
            assert.equal(componentOf(reopened, 1).args[0].args[0].value, 0.7)
            assert.equal(unparse(reopened), text)
        })
        it('rejects extra signals alongside distinct paired alias calls in ' + name, () => {
            for (const extra of ['sin(v)', 'sin(0.4)', 's']) {
                const left = paired().replace('cos(s), 1', 'cos(s), ' + extra)
                const right = paired().replace(offset ? 'vec2(1,' : 'rgb(1,', (offset ? 'vec2(' : 'rgb(') + extra + ',')
                for (const expr of [left, right]) {
                    assert.ok(save(build(expr, 'return a')).includes(expr))
                }
            }
        })
        it('rejects conflicting, malformed and unsupported signal arguments for ' + name, () => {
            const expr = call(0, 'cos(s)')
            const shared = build(expr, 'part q { if (true) { return a } }\nmaybe(0) { use(q, _id: "first") }\nuse(q, _id: "last")')
            componentOf(shared).args[0].args[0].value = 0.9
            assert.ok(save(shared).includes(expr))
            for (const change of [
                node => { node.args[0]._varRef = 'changed' },
                node => { node.args[0].args[0].value = Infinity },
                node => { delete node.args[0].args[0] },
                node => { node.kwargs = { x: 1 } },
                node => { node._varRef = 'other' }
            ]) {
                const damaged = build(expr, 'return a')
                change(componentOf(damaged))
                assert.ok(save(damaged).includes(expr))
            }
            for (const signal of ['sin(cos(v))', 'midi(channel: 1)']) {
                assert.ok(save(build(expr, 'return a', signal)).includes(expr))
            }
            for (const nested of ['sin(cos(s))', 'snoise(x: s)']) {
                const other = call(0, nested)
                assert.ok(save(build(other, 'return a')).includes(other))
            }
        })
    }
})
