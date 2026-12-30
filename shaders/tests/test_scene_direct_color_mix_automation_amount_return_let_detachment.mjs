import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { compile, unparse } from '../src/lang/index.js'

function findReturnPlan(compiled) {
    const visit = plans => {
        for (const plan of plans || []) {
            if (plan.type === 'Return') return plan
            const inner = visit(plan.then) || visit(plan.else)
            if (inner) return inner
            for (const branch of plan.elif || []) {
                const found = visit(branch.then)
                if (found) return found
            }
        }
        return null
    }
    return visit(compiled.plans)
}

function readColorMix(text) {
    const compiled = compile(text.replace('maybe(0)', 'maybe(1)'))
    assert.deepEqual(compiled.diagnostics, [])
    const call = findReturnPlan(compiled)?.value
    assert.equal(call?.type, 'Call')
    assert.equal(call?.name, 'colorMix')
    return call
}

const AUTOMATIONS = [
    [
        'midi(channel: 3)',
        'let v = midi(channel: 3)',
        'let v = midi(channel: 7)',
        node => {
            assert.equal(node?.type, 'Midi')
            assert.equal(node.channel?.value, 3)
        },
        node => {
            assert.equal(node?.type, 'Midi')
            assert.equal(node.channel?.value, 7)
        }
    ],
    [
        'osc(type: tri, speed: 2)',
        'let v = osc(type: tri, speed: 2)',
        'let v = osc(type: saw, speed: 4)',
        node => {
            assert.equal(node?.type, 'Oscillator')
            assert.equal(node.oscType?.name, 'tri')
            assert.equal(node.speed?.value, 2)
        },
        node => {
            assert.equal(node?.type, 'Oscillator')
            assert.equal(node.oscType?.name, 'saw')
            assert.equal(node.speed?.value, 4)
        }
    ],
    [
        'audio(band: mid, channel: 2)',
        'let v = audio(band: mid, channel: 2)',
        'let v = audio(band: high, channel: 4)',
        node => {
            assert.equal(node?.type, 'Audio')
            assert.equal(node.band?.name, 'mid')
            assert.equal(node.channel?.value, 2)
        },
        node => {
            assert.equal(node?.type, 'Audio')
            assert.equal(node.band?.name, 'high')
            assert.equal(node.channel?.value, 4)
        }
    ]
]

describe('detached automation amounts in direct colorMix returns', () => {
    for (const [label, decl, editedDecl, verifyOrig, verifyEdited] of AUTOMATIONS) {
        for (const [form, expr, readAmount] of [
            ['positional', 'colorMix(#000, #fff, v)', call => call.args?.[2]],
            ['named', 'colorMix(#000, #fff, amount: v)', call => call.kwargs?.amount]
        ]) {
            for (const [scope, wrap] of [
                ['top-level compiled', body => `return ${body}`],
                ['if (true) compiled', body => `if (true) {\n  return ${body}\n}`],
                ['active maybe(1)', body => `maybe(1) {\n  return ${body}\n}`],
                ['skipped maybe(0)', body => `maybe(0) {\n  return ${body}\n}`],
                ['active part', body => `part p {\n  if (true) {\n    return ${body}\n  }\n}\nuse(p)`],
                ['skipped part', body => `part p {\n  if (true) {\n    return ${body}\n  }\n}\nmaybe(0) {\n  use(p)\n}`]
            ]) {
                it(`retains ${form} ${label} in ${scope} returns`, () => {
                    const source = `search synth\n${decl}\n${wrap(expr)}\nrender(o0)`
                    const program = compile(source)
                    assert.deepEqual(program.diagnostics, [])

                    const live = unparse(program)
                    verifyEdited(readAmount(readColorMix(live.replace(decl, editedDecl))))

                    const saved = unparse({ ...program, vars: [] })
                    const reopened = compile(saved)
                    assert.deepEqual(reopened.diagnostics, [])
                    assert.deepEqual(reopened.compileDecisions, program.compileDecisions)
                    verifyOrig(readAmount(readColorMix(saved)))
                    assert.equal(unparse(reopened), saved)
                    assert.equal(unparse(program), live)
                })
            }
        }
    }

    it('preserves comments, color operands, partial removal, and stable saves together', () => {
        for (const [label, expr, readAmount] of [
            ['positional', 'colorMix(/* a */ c, #112233, /* amt */ v /* end */)', call => call.args?.[2]],
            ['named', 'colorMix(a: /* a */ c, b: #112233, amount: /* amt */ v /* end */)', call => call.kwargs?.amount]
        ]) {
            for (const [scope, wrap] of [
                ['compiled', body => `if (true) {\n  return /* ret */ ${body}\n}`],
                ['skipped maybe', body => `maybe(0) {\n  if (true) {\n    return /* ret */ ${body}\n  }\n}`]
            ]) {
                const source = `search synth\nlet c = #0080ff80\nlet v = midi(channel: 3)\n${wrap(expr)}\nrender(o0)`
                const program = compile(source)
                assert.deepEqual(program.diagnostics, [])

                const keepColor = unparse({ ...program, vars: program.vars.filter(item => item.name === 'c') })
                const editedColor = readColorMix(keepColor.replace('#0080ff80', '#ff008080'))
                assert.equal(readAmount(editedColor)?.type, 'Midi')
                assert.equal(readAmount(editedColor)?.channel?.value, 3)

                const keepAmount = unparse({ ...program, vars: program.vars.filter(item => item.name === 'v') })
                const editedAmount = readColorMix(keepAmount.replace('channel: 3', 'channel: 9'))
                assert.equal(readAmount(editedAmount)?.type, 'Midi')
                assert.equal(readAmount(editedAmount)?.channel?.value, 9)

                const saved = unparse({ ...program, vars: [] })
                const reopened = compile(saved)
                assert.deepEqual(reopened.diagnostics, [])
                const call = readColorMix(saved)
                assert.equal(readAmount(call)?.type, 'Midi')
                assert.equal(readAmount(call)?.channel?.value, 3)
                assert.match(saved, /#0080ff80/)
                for (const comment of ['/* ret */', '/* a */', '/* amt */', '/* end */']) {
                    assert.equal(saved.split(comment).length, 2, `${label}/${scope}: ${comment}`)
                }
                assert.equal(unparse(reopened), saved, `${label}/${scope}`)
            }
        }
    })

    it('retains detached automation amounts in no-source compiled colorMix returns', () => {
        for (const [expr, readAmount] of [
            ['colorMix(#000, #fff, v)', call => call.args?.[2]],
            ['colorMix(#000, #fff, amount: v)', call => call.kwargs?.amount]
        ]) {
            const program = compile(`search synth\nlet v = osc(type: tri, speed: 2)\nreturn ${expr}\nrender(o0)`)
            assert.deepEqual(program.diagnostics, [])
            const noSource = {
                ...program,
                ast: undefined,
                plans: program.plans.map(plan => ({ ...plan, source: undefined }))
            }
            const saved = unparse({ ...noSource, vars: [] })
            const node = readAmount(readColorMix(saved))
            assert.equal(node?.type, 'Oscillator')
            assert.equal(node?.oscType?.name, 'tri')
            assert.equal(node?.speed?.value, 2)
            assert.equal(unparse(compile(saved)), saved)
        }
    })

    it('preserves local references, shadowed lets, and shared part consensus/disagreement', () => {
        const localShadow = compile('search synth\nlet v = midi(channel: 3)\nif (true) {\n  let v = midi(channel: 5)\n  return colorMix(#000, #fff, v)\n}\nrender(o0)')
        assert.deepEqual(localShadow.diagnostics, [])
        const savedShadow = unparse({ ...localShadow, vars: [] })
        assert.match(savedShadow, /let v = midi\(channel: 5\)/)
        const editedShadow = readColorMix(savedShadow.replace('channel: 5', 'channel: 8'))
        assert.equal(editedShadow.args[2]?.type, 'Midi')
        assert.equal(editedShadow.args[2]?.channel?.value, 8)

        for (const [form, expr] of [
            ['positional', 'colorMix(c, #112233, v)'],
            ['named', 'colorMix(a: c, b: #112233, amount: v)']
        ]) {
            const disagree = compile(`search synth
let c = #0080ff80
let v = midi(channel: 3)
part p {
  if (true) {
    return ${expr}
  }
}
maybe(0) { use(p, _id: "skipped") }
let v = midi(channel: 6)
use(p, _id: "live")
render(o0)`)
            assert.deepEqual(disagree.diagnostics, [])
            const savedDisagree = unparse({ ...disagree, vars: [] })
            assert.match(savedDisagree, /#0080ff80/, form)
            assert.match(savedDisagree, /\bv\b/, form)
            assert.doesNotMatch(savedDisagree, /midi\(/, form)

            const agree = compile(`search synth
let c = #0080ff80
let v = midi(channel: 3)
part p {
  if (true) {
    return ${expr}
  }
}
maybe(0) { use(p, _id: "skipped") }
use(p, _id: "live")
render(o0)`)
            assert.deepEqual(agree.diagnostics, [])
            const savedAgree = unparse({ ...agree, vars: [] })
            assert.match(savedAgree, /#0080ff80/, form)
            assert.match(savedAgree, /midi\(channel: 3\)/, form)
        }
    })

    it('preserves numeric amount stability and excludes space, non-amount slots, and arbitrary calls', () => {
        const numericNamed = compile('search synth\nlet t = 0.25\nreturn colorMix(#000, #fff, amount: t)\nrender(o0)')
        assert.match(unparse({ ...numericNamed, vars: [] }), /amount: 0\.25/)

        const numericPos = compile('search synth\nlet t = 0.25\nreturn colorMix(#000, #fff, t)\nrender(o0)')
        assert.match(unparse({ ...numericPos, vars: [] }), /colorMix\(#000000, #ffffff, 0\.25\)/)

        const spaceNamed = compile('search synth\nlet sp = "srgb"\nlet v = midi(channel: 3)\nreturn colorMix(#000, #fff, amount: v, space: sp)\nrender(o0)')
        const savedSpaceNamed = unparse({ ...spaceNamed, vars: [] })
        assert.match(savedSpaceNamed, /amount: midi\(channel: 3\)/)
        assert.match(savedSpaceNamed, /space: sp/)

        const spacePos = compile('search synth\nlet sp = "srgb"\nlet v = midi(channel: 3)\nreturn colorMix(#000, #fff, v, sp)\nrender(o0)')
        const savedSpacePos = unparse({ ...spacePos, vars: [] })
        assert.match(savedSpacePos, /midi\(channel: 3\)/)
        assert.match(savedSpacePos, /\bsp\b/)

        const nonAmountOperand = compile('search synth\nlet v = midi(channel: 3)\nreturn colorMix(v, #fff, 0.5)\nrender(o0)')
        assert.match(unparse({ ...nonAmountOperand, vars: [] }), /colorMix\(v, #ffffff, 0\.5\)/)

        const arbitraryCall = compile('search synth\nlet v = midi(channel: 3)\nreturn other(#000, #fff, amount: v)\nrender(o0)')
        assert.match(unparse({ ...arbitraryCall, vars: [] }), /amount: v/)
    })
})

describe('detached numeric math arguments in positional colorMix amounts', () => {
    const check = source => {
        const result = compile(source)
        assert.deepEqual(result.diagnostics, [])
        return result
    }

    it('leaves amounts within nested objects unchanged', () => {
        const compiled = check('search synth\nlet v = 0.4\nreturn {outer: {c: colorMix(#000000, #ffffff, sin(v))}}\nrender(o0)')
        assert.match(unparse({ ...compiled, vars: [] }), /sin\(v\)/)
    })

    for (const [shape, wrap, read] of [
        ['direct', call => call, value => value],
        ['property', call => '{ /* property */ c: ' + call + ' }', value => value.properties.c]
    ]) {
        const amount = text => read(findReturnPlan(check(text.replace('maybe(0)', 'maybe(1)'))).value).args[2]
        for (const [name, body] of [
            ['compiled', 'RETURN'],
            ['branch', 'if (true) { RETURN }'],
            ['active', 'maybe(1) { RETURN }'],
            ['skipped', 'maybe(0) { RETURN }'],
            ['part', 'part p { if (true) { RETURN } }\nuse(p)'],
            ['skipped part', 'part p { if (true) { RETURN } }\nmaybe(0) { use(p) }']
        ]) {
            it('retains ' + shape + ' amounts in ' + name + ' returns', () => {
                const statement = 'return /* mix */ ' + wrap('colorMix(#000000, #ffffff, /* amount */ pow(/* base */ v, u))')
                const compiled = check('search synth\nlet v = 0.4\nlet u = 2\n' + body.replace('RETURN', statement) + '\nrender(o0)')
                const live = unparse(compiled)
                assert.equal(amount(live.replace('v = 0.4', 'v = 0.7')).args[0].value, 0.7)
                const partial = unparse({ ...compiled, vars: compiled.vars.filter(variable => variable.name === 'u') })
                assert.deepEqual(amount(partial.replace('u = 2', 'u = 3')).args.map(arg => arg.value), [0.4, 3])
                const saved = unparse({ ...compiled, vars: [] })
                assert.deepEqual(amount(saved).args.map(arg => arg.value), [0.4, 2])
                for (const marker of statement.match(/\/\*.*?\*\//g)) assert.equal(saved.split(marker).length, 2)
                const reopened = check(saved)
                assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                assert.equal(unparse(reopened), saved)
                assert.equal(unparse(compiled), live)
            })
        }

        it('preserves color operands and source-free ' + shape + ' amounts', () => {
            const statement = 'return ' + wrap('colorMix(a, #ffffff, sin(v))')
            const compiled = check('search synth\nlet a = #112233\nlet v = 0.4\n' + statement + '\nrender(o0)')
            const plans = compiled.plans.map(plan => ({ ...plan, source: undefined }))
            const saved = unparse({ ...compiled, plans, vars: [] })
            assert.equal(amount(saved).args[0].value, 0.4)
            assert.match(saved, /colorMix\(#112233, #ffffff, sin\(0\.4\)\)/)
            assert.equal(unparse(check(saved)), saved)
            const visible = unparse({ ...compiled, vars: [] }, {}, { visibleLets: ['v'] })
            assert.match(visible, /sin\(v\)/)
        })

        it('checks shared ' + shape + ' amounts across skipped and active parts', () => {
            const save = value => {
                const statement = 'return ' + wrap('colorMix(#000000, #ffffff, sin(v))')
                const compiled = check('search synth\nlet v = 0.4\npart p { if (true) { ' + statement + ' } }\n' +
                    'maybe(0) { use(p, _id: "first") }\nlet v = ' + value + '\nuse(p, _id: "last")\nrender(o0)')
                return unparse({ ...compiled, vars: [] })
            }
            assert.match(save(0.4), /sin\(0\.4\)/)
            assert.match(save(0.7), /sin\(v\)/)
        })

        it('keeps ' + shape + ' local bindings and unsupported amount forms intact', () => {
            for (const args of ['sin(cos(v))', 'sin(v, 0)', 'sin(x: v)', 'unknown(v)', 'amount: sin(v)', 'sin(v), space: 1']) {
                const statement = 'return ' + wrap('colorMix(#000000, #ffffff, ' + args + ')')
                const compiled = check('search synth\nlet v = 0.4\n' + statement + '\nrender(o0)')
                assert.match(unparse({ ...compiled, vars: [] }), /\bv\b/)
            }
            for (const value of ['midi(channel: 2)', '1 / 0']) {
                const statement = 'return ' + wrap('colorMix(#000000, #ffffff, sin(v))')
                const compiled = check('search synth\nlet v = ' + value + '\n' + statement + '\nrender(o0)')
                assert.match(unparse({ ...compiled, vars: [] }), /sin\(v\)/)
            }
            const local = check('search synth\nlet v = 0.4\nif (true) { let v = 0.7\nreturn ' +
                wrap('colorMix(#000000, #ffffff, sin(v))') + ' }\nrender(o0)')
            assert.match(unparse({ ...local, vars: [] }), /sin\(v\)/)
        })
    }
})

for (const inline of [false, true]) {
    const wrap = expr => inline ? '{ /* prop */ c: ' + expr + ' }' : expr
    const read = text => {
        const reopened = compile(text.replace('maybe(0)', 'maybe(1)'))
        assert.deepEqual(reopened.diagnostics, [])
        const value = findReturnPlan(reopened).value
        return inline ? value.properties.c : value
    }
    const program = src => {
        const compiled = compile('search synth\nlet v = 0.4\nlet u = 2\n' + src + '\nrender(o0)')
        assert.deepEqual(compiled.diagnostics, [])
        return compiled
    }

    describe('signal aliases inside ' + (inline ? 'inline' : 'direct') + ' colorMix amounts', () => {
        const statement = expr => 'return ' + wrap('colorMix(#000000, #ffffff, ' + expr + ')')
        for (const [name, init] of [['sin', 'sin(v)'], ['snoise', 'snoise(1, v)']]) {
            const build = body => program('let w = ' + init + '\n' + body)
            for (const [amount, slot] of [['cos(w)', 0], ['pow(u, w)', 1], ['snoise(w, u)', 0], ['snoise(u, v, 0, w)', 3]]) {
                it('restores ' + init + ' inside ' + amount, () => {
                    const stmt = statement(amount.replace(/\bw\b/, '/* binding */ w'))
                    const value = text => {
                        const outer = read(text).args[2]
                        assert.equal(outer.name, amount.split('(')[0])
                        const child = outer.args[slot]
                        assert.equal(child.type, 'Call')
                        assert.equal(child.name, name)
                        return child.args.at(-1).value
                    }
                    for (const body of [stmt, 'if (true) { ' + stmt + ' }', 'maybe(0) { ' + stmt + ' }',
                        'part p { if (true) { ' + stmt + ' } }\nmaybe(0) { use(p) }']) {
                        const compiled = build(body)
                        const save = (...names) => unparse({ ...compiled, vars: compiled.vars.filter(item => names.includes(item.name)) })
                        assert.equal(value(unparse(compiled).replace('v = 0.4', 'v = 0.6')), 0.6)
                        const saved = save()
                        assert.equal(value(saved), 0.4)
                        assert.equal(saved.split('/* binding */').length, 2)
                        assert.equal(value(save('v').replace('v = 0.4', 'v = 0.7')), 0.7)
                        assert.match(save('v', 'w'), /\/\* binding \*\/\s*w\b/)
                        const reopened = compile(saved)
                        assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                        assert.equal(unparse(reopened), saved)
                        if (body === stmt) {
                            const plans = compiled.plans.map(plan => ({ ...plan, source: undefined }))
                            const detached = { ...compiled, vars: [], plans, ast: undefined }
                            assert.equal(value(unparse(detached)), 0.4)
                            assert.match(unparse(detached, {}, { visibleLets: ['w'] }), /\bw\b/)
                        }
                    }
                })
            }
            it('separates local and shared ' + name + ' aliases from sibling inputs', () => {
                const stmt = statement('snoise(w, u)')
                const local = build('if (true) { let v = 0.8\n' + stmt + ' }')
                const saved = unparse({ ...local, vars: local.vars.filter(item => item.name === 'v') })
                const child = read(saved).args[2].args[0]
                assert.equal(child.type, 'Call')
                assert.equal(child.args.at(-1).value, 0.4)
                const shadow = build('if (true) { let w = cos(v)\n' + stmt + ' }')
                assert.match(unparse({ ...shadow, vars: [] }), /snoise\(w, 2\)/)
                const part = 'part p { if (true) { ' + stmt + ' } }\nmaybe(0) { use(p, _id: "first") }\n'
                const shared = decl => unparse({ ...build(part + decl + '\nuse(p, _id: "last")'), vars: [] })
                assert.equal(read(shared('let w = ' + init)).args[2].args[0].name, name)
                assert.match(shared('let w = cos(v)'), /snoise\(w, 2\)/)
                assert.match(shared('let w = ' + init.replace('v', '0.9')), /snoise\(w, 2\)/)
                assert.match(shared('let u = 4'), /snoise\((sin|snoise)\(.*\), u\)/)
            })
        }
        it('keeps repeated aliases inside amount arguments independent of the endpoints', () => {
            const compiled = program('let w = pow(v, u)\nlet b = #ffffff\nreturn '
                + wrap('colorMix(rgb(v, 0, 1), b, snoise(w, w))'))
            const saved = unparse({ ...compiled, vars: [] })
            const amount = read(saved).args[2]
            assert.equal(amount.name, 'snoise')
            assert.equal(amount.args.length, 2)
            for (const signal of amount.args) {
                assert.equal(signal.type, 'Call')
                assert.equal(signal.name, 'pow')
                assert.deepEqual(signal.args.map(arg => arg.value), [0.4, 2])
            }
            assert.match(saved, /colorMix\(rgb\(0\.4, 0, 1\), #ffffff,/)
            assert.equal(unparse(compile(saved)), saved)
        })
        it('preserves excluded alias shapes inside amount signals', () => {
            const save = (signal, expr) => unparse({ ...program('let w = ' + signal + '\n' + statement(expr)), vars: [] })
            for (const init of ['sin(x: v)', 'sin(v, 1)', 'sin(cos(v))', 'snoise(x: v)', 'sin(1 / 0)']) {
                assert.match(save(init, 'cos(w)'), /cos\(w\)/)
            }
            for (const amount of ['cos(x: w)', 'cos(w, u)', 'snoise(w, 1, 2, 3, 4)', 'sin(cos(w))']) {
                assert.match(save('sin(v)', amount), /\bw\b/)
            }
            for (const expr of ['colorMix(#000000, #ffffff, cos(w), "hsl")',
                'colorMix(#000000, #ffffff, cos(w), space: "hsl")', 'colorMix(a: #000000, b: #ffffff, amount: cos(w))']) {
                const compiled = program('let w = sin(v)\nreturn ' + wrap(expr))
                assert.match(unparse({ ...compiled, vars: [] }), /cos\(w\)/)
            }
        })
    })

    describe('detached snoise inputs in ' + (inline ? 'inline' : 'direct') + ' colorMix amounts', () => {
        for (const [name, body] of [
            ['compiled', 'RETURN'], ['branch', 'if (true) { RETURN }'], ['active', 'maybe(1) { RETURN }'],
            ['skipped', 'maybe(0) { RETURN }'], ['part', 'part p { if (true) { RETURN } }\nuse(p)'],
            ['skipped part', 'part p { if (true) { RETURN } }\nmaybe(0) { use(p) }']
        ]) {
            it('restores both arguments in ' + name + ' returns', () => {
                const statement = 'return /* root */ ' + wrap('colorMix(#000000, #ffffff, /* call */ snoise(/* base */ v, u))')
                const compiled = program(body.replace('RETURN', statement))
                const values = text => read(text).args[2].args.map(arg => arg.value)
                const live = unparse(compiled)
                assert.deepEqual(values(live.replace('v = 0.4', 'v = 0.7')), [0.7, 2])
                const partial = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'u') })
                assert.deepEqual(values(partial.replace('u = 2', 'u = 3')), [0.4, 3])
                const saved = unparse({ ...compiled, vars: [] })
                assert.deepEqual(values(saved), [0.4, 2])
                for (const marker of statement.match(/\/\*.*?\*\//g)) assert.equal(saved.split(marker).length, 2)
                const reopened = compile(saved)
                assert.deepEqual(reopened.diagnostics, [])
                assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                assert.equal(unparse(reopened), saved)
                assert.equal(unparse(compiled), live)
            })
        }

        it('preserves colorMix agreement rules across skipped and active uses', () => {
            const save = value => {
                const compiled = program('part p { if (true) { return ' + wrap('colorMix(#000000, #ffffff, snoise(v, u, 1))') + ' } }\n' +
                    'maybe(0) { use(p, _id: "first") }\nlet u = ' + value + '\nuse(p, _id: "last")')
                return unparse({ ...compiled, vars: [] })
            }
            assert.match(save(2), /snoise\(0\.4, 2, 1\)\)/)
            assert.match(save(3), inline ? /snoise\(v, u, 1\)\)/ : /snoise\(0\.4, u, 1\)\)/)
        })

        it('retains inputs in source-free plans and respects visible bindings', () => {
            const compiled = program('return ' + wrap('colorMix(#000000, #ffffff, snoise(v))'))
            const plans = compiled.plans.map(plan => ({ ...plan, source: undefined }))
            const saved = unparse({ ...compiled, plans, vars: [], ast: undefined })
            assert.equal(read(saved).args[2].args[0].value, 0.4)
            assert.match(unparse({ ...compiled, vars: [] }, {}, { visibleLets: ['v'] }), /snoise\(v\)/)
        })

        it('detaches finite inputs only and preserves visible amount names', () => {
            const compiled = program('let bad = 1 / 0\nreturn ' + wrap('colorMix(#000000, #ffffff, snoise(v, u, bad, v))'))
            assert.match(unparse({ ...compiled, vars: [] }), /snoise\(0\.4, 2, bad, 0\.4\)\)/)
            const aliased = program('let s = snoise(v)\nreturn ' + wrap('colorMix(#000000, #ffffff, s)'))
            assert.match(unparse(aliased), /colorMix\(.*?, s\)/)
            assert.match(unparse({ ...aliased, vars: [] }), /colorMix\(#000000, #ffffff, snoise\(0\.4\)\)/)
        })

        it('preserves local bindings, unsupported math and deeper expressions', () => {
            for (const body of [
                'if (true) { let v = 0.7\nreturn ' + wrap('colorMix(#000000, #ffffff, snoise(v))') + ' }',
                'return ' + wrap('colorMix(#000000, #ffffff, sin(snoise(v)))'),
                'return ' + wrap('colorMix(#000000, #ffffff, snoise(x: v))'),
                'return ' + wrap('colorMix(#000000, #ffffff, snoise(v), 1)'),
                'return ' + wrap('colorMix(#000000, #ffffff, snoise(v, 2, 3, 4, 5))'),
                'return ' + wrap('colorMix(a: #000000, b: #ffffff, amount: snoise(v))')
            ]) {
                assert.match(unparse({ ...program(body), vars: [] }), /snoise\((?:x: )?v\b/)
            }
        })
    })
}
