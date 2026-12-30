import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { compile, unparse } from '../src/lang/index.js'
import { MATH_ARITY } from '../src/scene/signal-specs.js'

function findReturnPlan(compiled) {
    let found = null
    const visit = (plans) => {
        for (const plan of plans || []) {
            if (!plan || typeof plan !== 'object') continue
            if (plan.type === 'Return' && found === null) {
                found = plan
                return
            }
            if (plan.type === 'Branch') {
                visit(plan.then)
                for (const arm of plan.elif || []) visit(arm.then)
                visit(plan.else)
            }
        }
    }
    visit(compiled.plans)
    return found
}

describe('detached scalar returns inside skipped maybe blocks', () => {
    for (const [scope, body] of [
        ['direct', 'maybe(0) { return /* value */ v }'],
        ['nested-if', 'maybe(0) { if (true) { return /* value */ v } }'],
        ['part-use', 'part p { if (true) { return /* value */ v } }\nmaybe(0) { use(p) }']
    ]) {
        it(`preserves detached scalar returns in skipped ${scope} maybe(0) blocks across all scalar types`, () => {
            for (const [literal, expectedType, expectedValue] of [
                ['2', 'Number', 2],
                ['0', 'Number', 0],
                ['-3.5', 'Number', -3.5],
                ['true', 'Boolean', true],
                ['false', 'Boolean', false],
                ['"ready"', 'String', 'ready']
            ]) {
                const compiled = compile(`search synth\nlet v = ${literal}\n${body}\nrender(o0)`)
                assert.deepEqual(compiled.diagnostics, [])
                const enable = source => source.replace('maybe(0)', 'maybe(1)')

                // Live save keeps v editable
                const live = unparse(compiled)
                assert.match(live, /return v\b/)
                const liveEdited = compile(enable(live.replace(`= ${literal}`, '= 9')))
                assert.deepEqual(liveEdited.diagnostics, [])
                assert.deepEqual([findReturnPlan(liveEdited).value.type, findReturnPlan(liveEdited).value.value], ['Number', 9])

                // Detached save recovers resolved scalar, preserves skipped state, decisions, comments, and round-trips stably
                const detached = { ...compiled, vars: [] }
                const saved = unparse(detached)
                const reopened = compile(saved)
                assert.deepEqual(reopened.diagnostics, [])
                assert.equal(findReturnPlan(reopened), null)
                assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                assert.equal(saved.split('/* value */').length, 2)
                assert.equal(unparse(reopened), saved)

                const enabled = compile(enable(saved))
                assert.deepEqual(enabled.diagnostics, [])
                const ret = findReturnPlan(enabled)
                assert.ok(ret)
                assert.deepEqual([ret.value.type, ret.value.value], [expectedType, expectedValue])
                assert.match(unparse(detached, {}, { visibleLets: ['v'] }), /return v\b/)
                assert.equal(unparse(compiled), live)
            }
        })
    }

    it('preserves block-local lets, bare returns, and shared-part consensus across skipped and live uses', () => {
        const enable = source => source.replace('maybe(0)', 'maybe(1)')

        // Block-local let inside maybe(0) stays live; bare return stays bare
        const localCompiled = compile([
            'search synth',
            'let unused = 5',
            'maybe(0) {',
            '  let local = false',
            '  if (true) { return local } else { return }',
            '}',
            'render(o0)'
        ].join('\n'))
        assert.deepEqual(localCompiled.diagnostics, [])
        const localSaved = unparse({ ...localCompiled, vars: [] })
        assert.match(localSaved, /return local\b/)
        assert.match(localSaved, /else \{\s*return\s*\}/)
        const localEnabled = compile(enable(localSaved.replace('= false', '= true')))
        assert.deepEqual(localEnabled.diagnostics, [])
        assert.deepEqual([findReturnPlan(localEnabled).value.type, findReturnPlan(localEnabled).value.value], ['Boolean', true])
        assert.equal(unparse(compile(localSaved)), localSaved)

        // Shared part across skipped and live uses: common value recovers, conflicting values do not guess
        const sharedCompiled = compile([
            'search synth',
            'let v = 2',
            'part p { if (true) { return v } }',
            'maybe(0) { use(p, _id: "skipped") }',
            'use(p, _id: "live")',
            'render(o0)'
        ].join('\n'))
        assert.deepEqual(sharedCompiled.diagnostics, [])
        const sharedSaved = unparse({ ...sharedCompiled, vars: [] })
        assert.match(sharedSaved, /return 2\b/)
        assert.doesNotMatch(sharedSaved, /\bv\b/)
        assert.equal(unparse(compile(sharedSaved)), sharedSaved)

        const conflictCompiled = compile([
            'search synth',
            'let v = 2',
            'part p { if (true) { return v } }',
            'maybe(0) { use(p, _id: "skipped") }',
            'let v = 3',
            'use(p, _id: "live")',
            'render(o0)'
        ].join('\n'))
        assert.deepEqual(conflictCompiled.diagnostics, [])
        assert.match(unparse({ ...conflictCompiled, vars: [] }), /return v\b/)
    })
})

describe('detached vector returns in skipped scenes', () => {
    for (const [scope, body] of [
        ['statement', 'return /* result */ v'],
        ['branch', 'if (true) { return /* result */ v }'],
        ['nested', 'maybe(1) { return /* result */ v }']
    ]) {
        it(`restores the ${scope} vector only on re-enable`, () => {
            for (const values of [[0.25, 0.8], [-1, 0, 1], [0.123456, 0.4, 0.7, 1]]) {
                const name = `vec${values.length}`
                const literal = `${name}(${values.join(', ')})`
                const compiled = compile(`search synth\nlet v = ${literal}\nmaybe(0) { ${body} }\nrender(o0)`)
                assert.deepEqual(compiled.diagnostics, [])
                const enable = source => {
                    const active = compile(source.replace('maybe(0)', 'maybe(1)'))
                    assert.deepEqual(active.diagnostics, [])
                    return findReturnPlan(active).value
                }
                const live = unparse(compiled)
                assert.match(live, /return v\b/)
                const edited = enable(live.replace(`= ${literal}`, '= vec2(2, 3)'))
                assert.deepEqual(edited.args.map(arg => arg.value), [2, 3])
                const saved = unparse({ ...compiled, vars: [] })
                const reopened = compile(saved)
                assert.deepEqual(reopened.diagnostics, [])
                assert.equal(findReturnPlan(reopened), null)
                assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                assert.equal(saved.split('/* result */').length, 2)
                assert.equal(unparse(reopened), saved)
                const restored = enable(saved)
                assert.equal(restored.type, 'Call')
                assert.equal(restored.name, name)
                assert.deepEqual(restored.args.map(arg => arg.value), values)
                assert.equal(unparse(compiled), live)
            }
        })
    }

    it('leaves an unresolved skipped return untouched', () => {
        const compiled = compile('search synth\nmaybe(0) { return missing }\nrender(o0)')
        assert.deepEqual(compiled.diagnostics, [])
        const saved = unparse(compiled)
        assert.match(saved, /return missing\b/)
        const active = compile(saved.replace('maybe(0)', 'maybe(1)'))
        assert.deepEqual(active.diagnostics, [])
        assert.equal(findReturnPlan(active).value.type, 'Ident')
    })
})

describe('direct vector components in skipped returns', () => {
    for (const [scope, wrap] of [
        ['statement', expr => `maybe(0) { return /* value */ ${expr} }`],
        ['branch', expr => `maybe(0) { if (true) { return /* value */ ${expr} } }`],
        ['part', expr => `part p { if (true) { return /* value */ ${expr} } }\nmaybe(0) { use(p) }`]
    ]) {
        it(`restores detached components when a skipped ${scope} is re-enabled`, () => {
            for (const [expr, expected] of [
                ['vec2(v, 0.25)', [0.1, 0.25]],
                ['vec3(0, u, v)', [0, 0.8, 0.1]],
                ['vec4(/* first */ v, u, v, 1 /* last */)', [0.1, 0.8, 0.1, 1]]
            ]) {
                const body = wrap(expr)
                const compiled = compile(`search synth\nlet v = 0.1\nlet u = 0.8\n${body}\nrender(o0)`)
                assert.deepEqual(compiled.diagnostics, [])
                const enable = source => {
                    const active = compile(source.replace('maybe(0)', 'maybe(1)'))
                    assert.deepEqual(active.diagnostics, [])
                    return findReturnPlan(active).value.args.map(arg => arg.value)
                }
                const live = unparse(compiled)
                assert.deepEqual(enable(live.replace('v = 0.1', 'v = 0.2')), expected.map(n => n === 0.1 ? 0.2 : n))
                const saved = unparse({ ...compiled, vars: compiled.vars.filter(variable => variable.name !== 'v') })
                assert.deepEqual(enable(saved), expected)
                assert.deepEqual(enable(saved.replace('u = 0.8', 'u = 0.5')), expected.map(n => n === 0.8 ? 0.5 : n))
                const reopened = compile(saved)
                assert.deepEqual(reopened.diagnostics, [])
                assert.equal(findReturnPlan(reopened), null)
                assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                for (const comment of body.match(/\/\*.*?\*\//g)) assert.equal(saved.split(comment).length, 2)
                assert.equal(unparse(reopened), saved)
                assert.equal(unparse(compiled), live)
            }
        })
    }

    it('preserves block-local and unresolved names next to a detached zero', () => {
        const compiled = compile('search synth\nlet v = 0\nmaybe(0) { let u = 1\nreturn vec3(u, v, missing) }\nrender(o0)')
        assert.deepEqual(compiled.diagnostics, [])
        const saved = unparse({ ...compiled, vars: [] })
        assert.match(saved, /return vec3\(u, 0, missing\)/)
        const enabled = compile(saved.replace('maybe(0)', 'maybe(1)').replace('u = 1', 'u = 2'))
        assert.deepEqual(enabled.diagnostics, [])
        const { args } = findReturnPlan(enabled).value
        assert.equal(args[0].value, 2)
        assert.equal(args[1].value, 0)
        assert.equal(args[2].name, 'missing')
    })

    it('uses only components common to active and skipped instances of a part', () => {
        const compiled = compile(`search synth
let v = 0.1
let u = 0.2
part p { if (true) { return vec2(v, u) } }
maybe(0) { use(p, _id: "skipped") }
let v = 0.3
use(p, _id: "live")
render(o0)`)
        assert.deepEqual(compiled.diagnostics, [])
        const saved = unparse({ ...compiled, vars: [] })
        assert.match(saved, /return vec2\(v, 0\.2\)/)
    })
})

describe('direct color arguments in structured returns', () => {
    for (const [name, wrap] of [
        ['active', expr => `maybe(1) { return /* value */ ${expr} }`],
        ['skipped', expr => `maybe(0) { if (true) { return /* value */ ${expr} } }`],
        ['part', expr => `part p { if (true) { return /* value */ ${expr} } }\nuse(p)`],
        ['skipped part', expr => `part p { if (true) { return /* value */ ${expr} } }\nmaybe(0) { use(p) }`]
    ]) {
        it(`restores only detached numeric color arguments in the ${name} body`, () => {
            for (const [expr, expected] of [
                ['rgb(r, 0.2, u)', [0.5, 0.2, 0.8]],
                ['rgba(/* first */ r, u, r, 0 /* last */)', [0.5, 0.8, 0.5, 0]],
                ['hsl(u, r, 0.2)', [0.8, 0.5, 0.2]]
            ]) {
                const source = `search synth\nlet r = 0.5\nlet u = 0.8\n${wrap(expr)}\nrender(o0)`
                const program = compile(source)
                assert.deepEqual(program.diagnostics, [])
                const read = text => {
                    const enabled = compile(text.replace('maybe(0)', 'maybe(1)'))
                    assert.deepEqual(enabled.diagnostics, [])
                    const call = findReturnPlan(enabled).value
                    assert.equal(call.name, expr.split('(')[0])
                    return call.args.map(arg => arg.value)
                }
                const live = unparse(program)
                assert.deepEqual(read(live.replace('r = 0.5', 'r = 0.3')), expected.map(n => n === 0.5 ? 0.3 : n))
                const partial = unparse({ ...program, vars: program.vars.filter(v => v.name === 'u') })
                assert.deepEqual(read(partial), expected)
                assert.deepEqual(read(partial.replace('u = 0.8', 'u = 0.6')), expected.map(n => n === 0.8 ? 0.6 : n))
                const saved = unparse({ ...program, vars: [] })
                assert.deepEqual(read(saved), expected)
                const reopened = compile(saved)
                assert.deepEqual(reopened.diagnostics, [])
                assert.deepEqual(reopened.compileDecisions, program.compileDecisions)
                for (const comment of source.match(/\/\*.*?\*\//g)) assert.equal(saved.split(comment).length, 2)
                assert.equal(unparse(reopened), saved)
                assert.equal(unparse(program), live)
            }
        })
    }

    it('retains local and unresolved names and ignores unrelated calls', () => {
        const program = compile('search synth\nlet v = 0\nmaybe(0) { let u = 1\nreturn rgb(u, v, missing) }\nrender(o0)')
        assert.deepEqual(program.diagnostics, [])
        assert.match(unparse({ ...program, vars: [] }), /return rgb\(u, 0, missing\)/)
        const other = compile('search synth\nlet v = 0\nmaybe(1) { return other(v, 1, 2) }\nrender(o0)')
        assert.match(unparse({ ...other, vars: [] }), /return other\(v, 1, 2\)/)
    })

    it('substitutes only agreed arguments of a shared color return', () => {
        const program = compile(`search synth
let r = 0.1
let u = 0.2
part p { if (true) { return rgb(r, u, 0) } }
maybe(0) { use(p, _id: "skipped") }
let r = 0.3
use(p, _id: "live")
render(o0)`)
        assert.deepEqual(program.diagnostics, [])
        assert.match(unparse({ ...program, vars: [] }), /return rgb\(r, 0\.2, 0\)/)
    })
})

describe('named HSL arguments in structured returns', () => {
    for (const [scope, wrap] of [
        ['active', expr => `maybe(1) { return /* value */ ${expr} }`],
        ['skipped', expr => `maybe(0) { if (true) { return /* value */ ${expr} } }`],
        ['part', expr => `part p { if (true) { return /* value */ ${expr} } }\nuse(p)`],
        ['skipped part', expr => `part p { if (true) { return /* value */ ${expr} } }\nmaybe(0) { use(p) }`]
    ]) {
        it(`retains detached, visible and edited arguments in the ${scope} return`, () => {
            const expr = 'hsl(l: /* light */ level, h: hue, s: level /* last */)'
            const source = `search synth\nlet hue = 0.5\nlet level = 0\n${wrap(expr)}\nrender(o0)`
            const program = compile(source)
            assert.deepEqual(program.diagnostics, [])
            const read = text => {
                const compiled = compile(text.replace('maybe(0)', 'maybe(1)'))
                assert.deepEqual(compiled.diagnostics, [])
                const call = findReturnPlan(compiled).value
                assert.equal(call.name, 'hsl')
                return ['h', 's', 'l'].map(key => call.kwargs[key].value)
            }
            const live = unparse(program)
            assert.deepEqual(read(live.replace('level = 0', 'level = 0.3')), [0.5, 0.3, 0.3])
            const partial = unparse({ ...program, vars: program.vars.filter(v => v.name === 'hue') })
            assert.deepEqual(read(partial.replace('hue = 0.5', 'hue = 0.1')), [0.1, 0, 0])
            const saved = unparse({ ...program, vars: [] })
            const reopened = compile(saved)
            assert.deepEqual(read(saved), [0.5, 0, 0])
            assert.deepEqual(reopened.diagnostics, [])
            assert.deepEqual(reopened.compileDecisions, program.compileDecisions)
            for (const comment of ['/* value */', '/* light */', '/* last */']) {
                assert.equal(saved.split(comment).length, 2)
            }
            assert.equal(unparse(reopened), saved)
            assert.equal(unparse(program), live)
        })
    }

    it('retains local and unknown names beside a detached argument', () => {
        const compiled = compile('search synth\nlet v = 0.5\nmaybe(0) { let u = 1\nreturn hsl(h: missing, s: u, l: v) }\nrender(o0)')
        assert.deepEqual(compiled.diagnostics, [])
        const saved = unparse({ ...compiled, vars: [] })
        assert.match(saved, /h: missing/)
        assert.match(saved, /s: u/)
        assert.match(saved, /l: 0\.5/)
        const other = compile('search synth\nlet v = 0.5\nmaybe(1) { return other(h: v) }\nrender(o0)')
        assert.match(unparse({ ...other, vars: [] }), /h: v/)
    })

    it('substitutes only matching arguments across shared part uses', () => {
        const program = compile(`search synth
let r = 0.1
let u = 0.2
part p { if (true) { return hsl(h: r, s: u, l: 0) } }
maybe(0) { use(p, _id: "skipped") }
let r = 0.3
use(p, _id: "live")
render(o0)`)
        assert.deepEqual(program.diagnostics, [])
        const saved = unparse({ ...program, vars: [] })
        assert.match(saved, /h: r/)
        assert.match(saved, /s: 0\.2/)
    })
})

describe('named colorMix amount in structured returns', () => {
    for (const [scope, wrap] of [
        ['active', expr => `maybe(1) { return /* value */ ${expr} }`],
        ['skipped', expr => `maybe(0) { if (true) { return /* value */ ${expr} } }`],
        ['part', expr => `part p { if (true) { return /* value */ ${expr} } }\nuse(p)`],
        ['skipped part', expr => `part p { if (true) { return /* value */ ${expr} } }\nmaybe(0) { use(p) }`]
    ]) {
        it(`restores amount without changing colors in the ${scope} return`, () => {
            for (const colors of ['#112233, #778899', '#112233, b: #778899', 'a: #112233, b: #778899']) {
                const body = wrap(`colorMix(${colors}, amount: /* blend */ v)`)
                const source = `search synth\nlet v = 0\n${body}\nrender(o0)`
                const program = compile(source)
                assert.deepEqual(program.diagnostics, [])
                const read = text => {
                    const compiled = compile(text.replace('maybe(0)', 'maybe(1)'))
                    assert.deepEqual(compiled.diagnostics, [])
                    const call = findReturnPlan(compiled).value
                    assert.equal(call.name, 'colorMix')
                    assert.equal(call.kwargs.amount.type, 'Number')
                    return [call.kwargs.amount.value, (call.args[0] ?? call.kwargs.a).value, (call.args[1] ?? call.kwargs.b).value]
                }
                const live = unparse(program)
                assert.equal(read(live.replace('v = 0', 'v = 0.4'))[0], 0.4)
                const detached = { ...program, vars: [] }
                const saved = unparse(detached)
                assert.deepEqual(read(saved), read(source))
                const reopened = compile(saved)
                assert.deepEqual(reopened.diagnostics, [])
                assert.deepEqual(reopened.compileDecisions, program.compileDecisions)
                for (const comment of ['/* value */', '/* blend */']) assert.equal(saved.split(comment).length, 2)
                assert.match(unparse(detached, {}, { visibleLets: ['v'] }), /amount: v\b/)
                assert.equal(unparse(reopened), saved)
                assert.equal(unparse(program), live)
            }
        })
    }

    it('keeps local bindings and unresolved names editable', () => {
        for (const declaration of ['let v = 0.5', '']) {
            const program = compile(`search synth\nlet unused = 1\nmaybe(0) { ${declaration}\nreturn colorMix(#000, #fff, amount: v) }\nrender(o0)`)
            assert.deepEqual(program.diagnostics, [])
            assert.match(unparse({ ...program, vars: [] }), /amount: v\b/)
        }
    })

    it('only detaches a shared amount when active and skipped uses agree', () => {
        const save = value => {
            const program = compile(`search synth
let v = 0.1
part p { if (true) { return colorMix(#000, #fff, amount: v) } }
maybe(0) { use(p, _id: "skipped") }
let v = ${value}
use(p, _id: "live")
render(o0)`)
            assert.deepEqual(program.diagnostics, [])
            return unparse({ ...program, vars: [] })
        }
        assert.match(save(0.1), /amount: 0\.1/)
        assert.match(save(0.2), /amount: v\b/)
    })
})

describe('positional colorMix amount in direct returns', () => {
    for (const [scope, wrap] of [
        ['compiled', expr => `return /* value */ ${expr}`],
        ['active', expr => `maybe(1) { return /* value */ ${expr} }`],
        ['skipped', expr => `maybe(0) { if (true) { return /* value */ ${expr} } }`],
        ['part', expr => `part p { if (true) { return /* value */ ${expr} } }\nuse(p)`],
        ['skipped part', expr => `part p { if (true) { return /* value */ ${expr} } }\nmaybe(0) { use(p) }`]
    ]) {
        it(`restores amount without changing colors in the ${scope} return`, () => {
            for (const suffix of ['', ', "hsl"', ', space: "hsl"']) {
                const body = wrap(`colorMix(#112233, #778899, /* blend */ v${suffix})`)
                const source = `search synth\nlet v = 0\n${body}\nrender(o0)`
                const program = compile(source)
                assert.deepEqual(program.diagnostics, [])
                const read = text => {
                    const compiled = compile(text.replace('maybe(0)', 'maybe(1)'))
                    assert.deepEqual(compiled.diagnostics, [])
                    const call = findReturnPlan(compiled).value
                    assert.equal(call.name, 'colorMix')
                    assert.equal(call.args[2].type, 'Number')
                    return [call.args[2].value, call.args[0].value, call.args[1].value, (call.args[3] ?? call.kwargs?.space)?.value]
                }
                const live = unparse(program)
                assert.equal(read(live.replace('v = 0', 'v = 0.4'))[0], 0.4)
                const detached = { ...program, vars: [] }
                const saved = unparse(detached)
                assert.deepEqual(read(saved), read(source))
                const reopened = compile(saved)
                assert.deepEqual(reopened.diagnostics, [])
                assert.deepEqual(reopened.compileDecisions, program.compileDecisions)
                for (const comment of ['/* value */', '/* blend */']) assert.equal(saved.split(comment).length, 2)
                assert.match(unparse(detached, {}, { visibleLets: ['v'] }), /\bv\b/)
                assert.equal(unparse(reopened), saved)
                assert.equal(unparse(program), live)
            }
        })
    }

    it('keeps local bindings and unresolved names editable', () => {
        for (const declaration of ['let v = 0.5', '']) {
            const program = compile(`search synth\nlet unused = 1\nmaybe(0) { ${declaration}\nreturn colorMix(#000, #fff, v) }\nrender(o0)`)
            assert.deepEqual(program.diagnostics, [])
            assert.match(unparse({ ...program, vars: [] }), /\bv\b/)
        }
    })

    it('only detaches a shared amount when active and skipped uses agree', () => {
        const save = value => {
            const program = compile(`search synth
let v = 0.1
part p { if (true) { return colorMix(#000, #fff, v) } }
maybe(0) { use(p, _id: "skipped") }
let v = ${value}
use(p, _id: "live")
render(o0)`)
            assert.deepEqual(program.diagnostics, [])
            return unparse({ ...program, vars: [] })
        }
        assert.match(save(0.1), /0\.1\)/)
        assert.match(save(0.2), /\bv\b/)
    })

    it('restores colors and amount together without detaching space', () => {
        const program = compile('search synth\nlet c = #0080ff80\nlet t = 0.25\nlet sp = "hsl"\nmaybe(0) { return colorMix(c, #fff, t, sp) }\nrender(o0)')
        assert.deepEqual(program.diagnostics, [])
        const saved = unparse({ ...program, vars: [] })
        assert.match(saved, /colorMix\(#0080ff80, #ffffff, 0\.25, sp\)/)
        assert.match(unparse({ ...program, vars: [] }, {}, { visibleLets: ['t'] }), /colorMix\(#0080ff80, #ffffff, t, sp\)/)
    })
})

describe('positional numeric math arguments in direct returns', () => {
    for (const [scope, wrap] of [
        ['compiled', expr => `return /* value */ ${expr}`],
        ['active', expr => `maybe(1) { return /* value */ ${expr} }`],
        ['skipped', expr => `maybe(0) { if (true) { return /* value */ ${expr} } }`],
        ['part', expr => `part p { if (true) { return /* value */ ${expr} } }\nuse(p)`],
        ['skipped part', expr => `part p { if (true) { return /* value */ ${expr} } }\nmaybe(0) { use(p) }`]
    ]) {
        it(`restores numeric math arguments in the ${scope} return`, () => {
            for (const [name, arity] of Object.entries(MATH_ARITY)) {
                const body = wrap(`${name}(/* input */ v${arity === 2 ? ', 2' : ''})`)
                const source = `search synth\nlet v = 0\n${body}\nrender(o0)`
                const program = compile(source)
                assert.deepEqual(program.diagnostics, [])
                const read = text => {
                    const compiled = compile(text.replace('maybe(0)', 'maybe(1)'))
                    assert.deepEqual(compiled.diagnostics, [])
                    const call = findReturnPlan(compiled).value
                    assert.equal(call.name, name)
                    assert.equal(call.args.length, arity)
                    assert.equal(call.args[0].type, 'Number')
                    return call.args.map(arg => arg.value)
                }
                const live = unparse(program)
                assert.equal(read(live.replace('v = 0', 'v = 0.4'))[0], 0.4)
                const detached = { ...program, vars: [] }
                const saved = unparse(detached)
                assert.deepEqual(read(saved), read(source))
                const reopened = compile(saved)
                assert.deepEqual(reopened.diagnostics, [])
                assert.deepEqual(reopened.compileDecisions, program.compileDecisions)
                for (const comment of ['/* value */', '/* input */']) assert.equal(saved.split(comment).length, 2)
                assert.match(unparse(detached, {}, { visibleLets: ['v'] }), /\bv\b/)
                assert.equal(unparse(reopened), saved)
                assert.equal(unparse(program), live)
            }
        })
    }

    it('keeps local bindings and unresolved names editable', () => {
        for (const declaration of ['let v = 0.5', '']) {
            const program = compile(`search synth\nlet unused = 1\nmaybe(0) { ${declaration}\nreturn sin(v) }\nrender(o0)`)
            assert.deepEqual(program.diagnostics, [])
            assert.match(unparse({ ...program, vars: [] }), /\bv\b/)
        }
    })

    it('only detaches a shared argument when active and skipped uses agree', () => {
        const save = value => {
            const program = compile(`search synth
let v = 0.1
part p { if (true) { return sin(v) } }
maybe(0) { use(p, _id: "skipped") }
let v = ${value}
use(p, _id: "live")
render(o0)`)
            assert.deepEqual(program.diagnostics, [])
            return unparse({ ...program, vars: [] })
        }
        assert.match(save(0.1), /0\.1\)/)
        assert.match(save(0.2), /\bv\b/)
    })

    it('leaves other shapes and nonnumeric references alone', () => {
        for (const [value, expr] of [
            ['1', 'sin(v, 1)'], ['1', 'pow(v)'], ['1', 'sin(x: v)'],
            ['1', 'foo(v)'], ['midi(channel: 3)', 'cos(v)']
        ]) {
            const program = compile(`search synth\nlet v = ${value}\nreturn ${expr}\nrender(o0)`)
            assert.deepEqual(program.diagnostics, [])
            assert.match(unparse({ ...program, vars: [] }), /\bv\b/)
        }
    })

    it('resolves each argument independently when one binding remains', () => {
        const program = compile('search synth\nlet x = 2\nlet y = 3\nreturn pow(x, y)\nrender(o0)')
        assert.deepEqual(program.diagnostics, [])
        const saved = unparse({ ...program, vars: program.vars.slice(0, 1) })
        assert.match(saved, /pow\(x, 3\)/)
        assert.equal(unparse(compile(saved)), saved)
    })
})
