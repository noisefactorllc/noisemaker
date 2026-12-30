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

function readColorMix(text, propKey = null) {
    const active = compile(text.replace('maybe(0)', 'maybe(1)'))
    assert.deepEqual(active.diagnostics, [])
    const val = findReturnPlan(active)?.value
    return propKey ? val?.properties?.[propKey] : val
}

function stripSources(compiled) {
    const clear = plans => (plans || []).map(plan => ({
        ...plan,
        source: undefined,
        then: plan.then ? clear(plan.then) : undefined,
        else: plan.else ? clear(plan.else) : undefined,
        elif: plan.elif ? plan.elif.map(branch => ({ ...branch, then: clear(branch.then) })) : undefined
    }))
    return { ...compiled, ast: undefined, plans: clear(compiled.plans) }
}

describe('detached math arguments within positional colorMix color components in direct and inline returns', () => {
    const forms = [
        {
            label: 'direct op1 rgb sin',
            wrap: expr => `return /* root */ ${expr}`,
            propKey: null,
            expr: 'colorMix(/* op */ rgb(/* fn */ sin(/* arg */ v), 0, 1), #ffffff, 0.5 /* end */)',
            operandIndex: 0,
            colorName: 'rgb',
            channelIndex: 0,
            mathName: 'sin',
            argIndex: 0,
            expectPattern: /colorMix\(\s*\/\* op \*\/\s*rgb\(\s*\/\* fn \*\/\s*sin\(\s*\/\* arg \*\/\s*0\.4\s*\),\s*0,\s*1\s*\),\s*#ffffff,\s*0\.5\s*\/\* end \*\/\s*\)/
        },
        {
            label: 'direct op1 rgba cos',
            wrap: expr => `return /* root */ ${expr}`,
            propKey: null,
            expr: 'colorMix(/* op */ rgba(/* fn */ cos(/* arg */ v), 0, 1, 1), #ffffff, 0.5 /* end */)',
            operandIndex: 0,
            colorName: 'rgba',
            channelIndex: 0,
            mathName: 'cos',
            argIndex: 0,
            expectPattern: /colorMix\(\s*\/\* op \*\/\s*rgba\(\s*\/\* fn \*\/\s*cos\(\s*\/\* arg \*\/\s*0\.4\s*\),\s*0,\s*1,\s*1\s*\),\s*#ffffff,\s*0\.5\s*\/\* end \*\/\s*\)/
        },
        {
            label: 'direct op2 hsl pow',
            wrap: expr => `return /* root */ ${expr}`,
            propKey: null,
            expr: 'colorMix(#000000, /* op */ hsl(/* fn */ pow(/* arg */ v, 2), 0.2, 0.5), 0.5 /* end */)',
            operandIndex: 1,
            colorName: 'hsl',
            channelIndex: 0,
            mathName: 'pow',
            argIndex: 0,
            expectPattern: /colorMix\(\s*#000000,\s*\/\* op \*\/\s*hsl\(\s*\/\* fn \*\/\s*pow\(\s*\/\* arg \*\/\s*0\.4,\s*2\s*\),\s*0\.2,\s*0\.5\s*\),\s*0\.5\s*\/\* end \*\/\s*\)/
        },
        {
            label: 'inline op1 rgb sin',
            wrap: expr => `return /* root */ { /* prop */ c: ${expr} }`,
            propKey: 'c',
            expr: 'colorMix(/* op */ rgb(/* fn */ sin(/* arg */ v), 0, 1), #ffffff, 0.5 /* end */)',
            operandIndex: 0,
            colorName: 'rgb',
            channelIndex: 0,
            mathName: 'sin',
            argIndex: 0,
            expectPattern: /c: colorMix\(\s*\/\* op \*\/\s*rgb\(\s*\/\* fn \*\/\s*sin\(\s*\/\* arg \*\/\s*0\.4\s*\),\s*0,\s*1\s*\),\s*#ffffff,\s*0\.5\s*\/\* end \*\/\s*\)/
        },
        {
            label: 'inline op1 rgba cos',
            wrap: expr => `return /* root */ { /* prop */ c: ${expr} }`,
            propKey: 'c',
            expr: 'colorMix(/* op */ rgba(/* fn */ cos(/* arg */ v), 0, 1, 1), #ffffff, 0.5 /* end */)',
            operandIndex: 0,
            colorName: 'rgba',
            channelIndex: 0,
            mathName: 'cos',
            argIndex: 0,
            expectPattern: /c: colorMix\(\s*\/\* op \*\/\s*rgba\(\s*\/\* fn \*\/\s*cos\(\s*\/\* arg \*\/\s*0\.4\s*\),\s*0,\s*1,\s*1\s*\),\s*#ffffff,\s*0\.5\s*\/\* end \*\/\s*\)/
        },
        {
            label: 'inline op2 hsl pow',
            wrap: expr => `return /* root */ { /* prop */ c: ${expr} }`,
            propKey: 'c',
            expr: 'colorMix(#000000, /* op */ hsl(/* fn */ pow(/* arg */ v, 2), 0.2, 0.5), 0.5 /* end */)',
            operandIndex: 1,
            colorName: 'hsl',
            channelIndex: 0,
            mathName: 'pow',
            argIndex: 0,
            expectPattern: /c: colorMix\(\s*#000000,\s*\/\* op \*\/\s*hsl\(\s*\/\* fn \*\/\s*pow\(\s*\/\* arg \*\/\s*0\.4,\s*2\s*\),\s*0\.2,\s*0\.5\s*\),\s*0\.5\s*\/\* end \*\/\s*\)/
        }
    ]

    for (const entry of forms) {
        it(`retains detached scalar alias in compiled ${entry.label} with and without source`, () => {
            const source = `search synth\nlet v = 0.4\n${entry.wrap(entry.expr)}\nrender(o0)`
            const result = compile(source)
            assert.deepEqual(result.diagnostics, [])

            for (const [variant, compiled] of [
                ['live', result],
                ['cloned', structuredClone(result)],
                ['noSource', stripSources(result)]
            ]) {
                const live = unparse(compiled)
                if (variant !== 'noSource') {
                    const edited = readColorMix(live.replace('let v = 0.4', 'let v = 0.85'), entry.propKey)
                    const fnCall = edited?.args?.[entry.operandIndex]?.args?.[entry.channelIndex]
                    assert.equal(fnCall?.name, entry.mathName, variant)
                    assert.equal(fnCall?.args?.[entry.argIndex]?.value, 0.85, variant)
                }

                const saved = unparse({ ...compiled, vars: [] })
                const savedMix = readColorMix(saved, entry.propKey)
                const fnCall = savedMix?.args?.[entry.operandIndex]?.args?.[entry.channelIndex]
                assert.equal(savedMix?.name, 'colorMix', variant)
                assert.equal(savedMix?.args?.[entry.operandIndex]?.name, entry.colorName, variant)
                assert.equal(fnCall?.name, entry.mathName, variant)
                assert.equal(fnCall?.args?.[entry.argIndex]?.type, 'Number', variant)
                assert.equal(fnCall?.args?.[entry.argIndex]?.value, 0.4, variant)
                assert.doesNotMatch(saved, /\bv\b/, variant)

                if (variant === 'live') {
                    assert.match(saved, entry.expectPattern)
                    const markers = entry.propKey
                        ? ['/* root */', '/* prop */', '/* op */', '/* fn */', '/* arg */', '/* end */']
                        : ['/* root */', '/* op */', '/* fn */', '/* arg */', '/* end */']
                    for (const marker of markers) {
                        assert.equal(saved.split(marker).length, 2, `${entry.label}: ${marker}`)
                    }
                }

                const reopened = compile(saved)
                assert.deepEqual(reopened.diagnostics, [])
                assert.deepEqual(reopened.compileDecisions, result.compileDecisions)
                assert.equal(unparse(reopened), saved, variant)
                assert.equal(unparse(compiled), live, variant)
            }
        })

        it(`retains detached scalar alias in if (true), maybe(1), maybe(0) and parts for ${entry.label}`, () => {
            const stmt = entry.wrap(entry.expr)
            for (const [scope, body] of [
                ['if (true)', `if (true) {\n  ${stmt}\n}`],
                ['maybe(1)', `maybe(1) {\n  ${stmt}\n}`],
                ['maybe(0)', `maybe(0) {\n  ${stmt}\n}`],
                ['active part', `part p {\n  if (true) {\n    ${stmt}\n  }\n}\nuse(p)`],
                ['skipped part', `part p {\n  if (true) {\n    ${stmt}\n  }\n}\nmaybe(0) {\n  use(p)\n}`]
            ]) {
                const source = `search synth\nlet v = 0.4\n${body}\nrender(o0)`
                const compiled = compile(source)
                assert.deepEqual(compiled.diagnostics, [], scope)

                const live = unparse(compiled)
                const edited = readColorMix(live.replace('let v = 0.4', 'let v = 0.85'), entry.propKey)
                assert.equal(edited?.args?.[entry.operandIndex]?.args?.[entry.channelIndex]?.args?.[entry.argIndex]?.value, 0.85, scope)

                const saved = unparse({ ...compiled, vars: [] })
                assert.match(saved, entry.expectPattern, scope)
                assert.doesNotMatch(saved, /\bv\b/, scope)

                const reopened = compile(saved)
                assert.deepEqual(reopened.diagnostics, [], scope)
                if (scope.includes('maybe(0)') || scope === 'skipped part') {
                    assert.equal(findReturnPlan(reopened), null, scope)
                }
                assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions, scope)
                assert.equal(unparse(reopened), saved, scope)
                assert.equal(unparse(compiled), live, scope)
            }
        })
    }

    it('preserves partial visibility, signed zero, both operands, amount signals, and sibling properties', () => {
        for (const [label, wrap, propKey] of [
            ['direct', expr => `return ${expr}`, null],
            ['inline', expr => `return { c: ${expr}, other: g }`, 'c']
        ]) {
            const partial = compile([
                'search synth',
                'let a = 0.4',
                'let b = 2',
                'let t = 0.25',
                'let g = 0.8',
                wrap('colorMix(rgb(pow(a, b), 0, 1), hsl(cos(a), 0.2, 0.5), sin(t))'),
                'render(o0)'
            ].join('\n'))
            assert.deepEqual(partial.diagnostics, [], label)

            const keepB = unparse({ ...partial, vars: partial.vars.filter(item => item.name === 'b') })
            assert.match(keepB, /colorMix\(rgb\(pow\(0\.4, b\), 0, 1\), hsl\(cos\(0\.4\), 0\.2, 0\.5\), sin\(0\.25\)\)/, label)
            if (propKey) assert.match(keepB, /other: 0\.8/, label)
            assert.equal(readColorMix(keepB.replace('let b = 2', 'let b = 5'), propKey)?.args?.[0]?.args?.[0]?.args?.[1]?.value, 5, label)

            const saved = unparse({ ...partial, vars: [] })
            assert.match(saved, /colorMix\(rgb\(pow\(0\.4, 2\), 0, 1\), hsl\(cos\(0\.4\), 0\.2, 0\.5\), sin\(0\.25\)\)/, label)
            assert.equal(unparse(compile(saved)), saved, label)

            const negZero = compile([
                'search synth',
                'let v = -0',
                'let g = 0.8',
                wrap('colorMix(rgb(sin(v), 0, 1), #ffffff, 0.5)'),
                'render(o0)'
            ].join('\n'))
            assert.deepEqual(negZero.diagnostics, [], label)
            const negZeroSaved = unparse({ ...negZero, vars: [] })
            assert.match(negZeroSaved, /rgb\(sin\(-0\), 0, 1\)/, label)
            assert.equal(unparse(compile(negZeroSaved)), negZeroSaved, label)
        }
    })

    it('preserves local shadowing and shared-part consensus rules across live and skipped uses', () => {
        for (const [label, wrap, propKey] of [
            ['direct', expr => `return ${expr}`, null],
            ['inline', expr => `return { c: ${expr}, other: g }`, 'c']
        ]) {
            const shadowed = compile([
                'search synth',
                'let v = 0.4',
                'let g = 0.5',
                'maybe(1) {',
                '  let v = 0.9',
                `  ${wrap('colorMix(rgb(sin(v), 0, 1), #ffffff, 0.5)')}`,
                '}',
                'render(o0)'
            ].join('\n'))
            assert.deepEqual(shadowed.diagnostics, [], label)
            const savedShadow = unparse({ ...shadowed, vars: [] })
            assert.match(savedShadow, /rgb\(sin\(v\), 0, 1\)/, label)
            assert.equal(readColorMix(savedShadow.replace('v = 0.9', 'v = 0.25'), propKey)?.args?.[0]?.args?.[0]?.args?.[0]?.value, 0.25, label)

            const shared = secondB => {
                const compiled = compile([
                    'search synth',
                    'let a = 0.4',
                    'let b = 2',
                    'let g = 0.5',
                    'part p {',
                    '  if (true) {',
                    `    ${wrap('colorMix(rgb(pow(a, b), 0, 1), #ffffff, 0.5)')}`,
                    '  }',
                    '}',
                    'maybe(0) { use(p, _id: "first") }',
                    `let b = ${secondB}`,
                    'use(p, _id: "last")',
                    'render(o0)'
                ].join('\n'))
                assert.deepEqual(compiled.diagnostics, [], label)
                return unparse({ ...compiled, vars: [] })
            }
            assert.match(shared(2), /rgb\(pow\(0\.4, 2\), 0, 1\)/, label)
            assert.match(shared(5), /rgb\(pow\(0\.4, b\), 0, 1\)/, label)

            const zeroConflict = compile([
                'search synth',
                'let v = -0',
                'let g = 0.5',
                'part p {',
                '  if (true) {',
                `    ${wrap('colorMix(rgb(sin(v), 0, 1), #ffffff, 0.5)')}`,
                '  }',
                '}',
                'maybe(0) { use(p, _id: "neg") }',
                'let v = 0',
                'use(p, _id: "pos")',
                'render(o0)'
            ].join('\n'))
            assert.deepEqual(zeroConflict.diagnostics, [], label)
            assert.match(unparse({ ...zeroConflict, vars: [] }), /rgb\(sin\(v\), 0, 1\)/, label)

            const nonFiniteConflict = compile([
                'search synth',
                'let v = 0.4',
                'let g = 0.5',
                'part p {',
                '  if (true) {',
                `    ${wrap('colorMix(#000000, hsl(cos(v), 0.2, 0.5), 0.5)')}`,
                '  }',
                '}',
                'maybe(0) { use(p, _id: "finite") }',
                'let v = 1 / 0',
                'use(p, _id: "inf")',
                'render(o0)'
            ].join('\n'))
            assert.deepEqual(nonFiniteConflict.diagnostics, [], label)
            assert.match(unparse({ ...nonFiniteConflict, vars: [] }), /hsl\(cos\(v\), 0\.2, 0\.5\)/, label)
        }
    })

    it('excludes named snoise, deeper/named/malformed calls, 4-arg/named colorMix, nested objects, automation, and aliases', () => {
        const excluded = [
            ['named snoise in op1 rgb direct', 'let v = 0.4\nreturn colorMix(rgb(snoise(x: v), 0, 1), #ffffff, 0.5)', /snoise\(x: v\)/],
            ['named snoise in op2 hsl inline', 'let v = 0.4\nreturn { c: colorMix(#000000, hsl(snoise(x: v), 0.2, 0.5), 0.5) }', /snoise\(x: v\)/],
            ['deeper math in rgb direct', 'let v = 0.4\nreturn colorMix(rgb(abs(sin(v)), 0, 1), #ffffff, 0.5)', /sin\(v\)/],
            ['deeper math in hsl inline', 'let v = 0.4\nreturn { c: colorMix(#000000, hsl(sin(cos(v)), 0.2, 0.5), 0.5) }', /cos\(v\)/],
            ['named math in rgb direct', 'let v = 0.4\nreturn colorMix(rgb(sin(x: v), 0, 1), #ffffff, 0.5)', /sin\(x: v\)/],
            ['named math in rgba inline', 'let v = 0.4\nreturn { c: colorMix(rgba(pow(a: v, b: 2), 0, 1, 1), #ffffff, 0.5) }', /pow\(a: v, b: 2\)/],
            ['wrong arity unary direct', 'let v = 0.4\nreturn colorMix(rgb(sin(v, 1), 0, 1), #ffffff, 0.5)', /sin\(v, 1\)/],
            ['wrong arity binary inline', 'let v = 0.4\nreturn { c: colorMix(#000000, hsl(pow(v), 0.2, 0.5), 0.5) }', /pow\(v\)/],
            ['non-math atan2 direct', 'let v = 0.4\nreturn colorMix(rgb(atan2(v, 1), 0, 1), #ffffff, 0.5)', /atan2\(v, 1\)/],
            ['unknown call inline', 'let v = 0.4\nreturn { c: colorMix(rgba(foo(v), 0, 1, 1), #ffffff, 0.5) }', /foo\(v\)/],
            ['malformed 2-arg rgb direct', 'let v = 0.4\nreturn colorMix(rgb(sin(v), 0), #ffffff, 0.5)', /sin\(v\)/],
            ['malformed 3-arg rgba inline', 'let v = 0.4\nreturn { c: colorMix(rgba(cos(v), 0, 1), #ffffff, 0.5) }', /cos\(v\)/],
            ['named rgb channel direct', 'let v = 0.4\nreturn colorMix(rgb(r: sin(v), g: 0, b: 1), #ffffff, 0.5)', /sin\(v\)/],
            ['2-arg colorMix direct', 'let v = 0.4\nreturn colorMix(rgb(sin(v), 0, 1), #ffffff)', /sin\(v\)/],
            ['4-arg colorMix with space direct', 'let v = 0.4\nreturn colorMix(rgb(sin(v), 0, 1), #ffffff, 0.5, "hsl")', /sin\(v\)/],
            ['4-arg colorMix with space inline', 'let v = 0.4\nreturn { c: colorMix(rgb(sin(v), 0, 1), #ffffff, 0.5, "hsl") }', /sin\(v\)/],
            ['named colorMix direct', 'let v = 0.4\nreturn colorMix(a: rgb(sin(v), 0, 1), b: #ffffff, amount: 0.5)', /sin\(v\)/],
            ['mixed space colorMix inline', 'let v = 0.4\nreturn { c: colorMix(rgb(sin(v), 0, 1), #ffffff, 0.5, space: "hsl") }', /sin\(v\)/],
            ['nested object compiled', 'let v = 0.4\nreturn { outer: { c: colorMix(rgb(sin(v), 0, 1), #ffffff, 0.5) } }', /sin\(v\)/],
            ['nested object skipped', 'let v = 0.4\nmaybe(0) { return { outer: { c: colorMix(#000000, hsl(cos(v), 0.2, 0.5), 0.5) } } }', /cos\(v\)/],
            ['non-finite Infinity direct', 'let v = 1 / 0\nreturn colorMix(rgb(sin(v), 0, 1), #ffffff, 0.5)', /sin\(v\)/],
            ['non-finite NaN inline', 'let v = 0 / 0\nreturn { c: colorMix(#000000, hsl(cos(v), 0.2, 0.5), 0.5) }', /cos\(v\)/],
            ['automation inside math direct', 'let m = midi(channel: 3)\nreturn colorMix(rgb(sin(m), 0, 1), #ffffff, 0.5)', /sin\(m\)/],
            ['automation direct channel in rgb', 'let m = midi(channel: 3)\nreturn colorMix(rgb(m, 0, 1), #ffffff, 0.5)', /rgb\(m, 0, 1\)/],
            ['deeper aliased math inside rgb', 'let v = 0.4\nlet s = sin(cos(v))\nreturn colorMix(rgb(s, 0, 1), #ffffff, 0.5)', /rgb\(s, 0, 1\)/],
            ['deeper aliased rgb operand', 'let v = 0.4\nlet col = rgb(sin(cos(v)), 0, 1)\nreturn colorMix(col, #ffffff, 0.5)', /colorMix\(col,/],
            ['aliased colorMix direct', 'let v = 0.4\nlet m = colorMix(rgb(sin(v), 0, 1), #ffffff, 0.5)\nreturn m', /return m/],
            ['aliased colorMix inline', 'let v = 0.4\nlet m = colorMix(rgb(sin(v), 0, 1), #ffffff, 0.5)\nreturn { c: m }', /c: m/]
        ]

        for (const [label, body, pattern] of excluded) {
            const compiled = compile(`search synth\n${body}\nrender(o0)`)
            assert.deepEqual(compiled.diagnostics, [], label)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, `expected exclusion for ${label}, got:\n${saved}`)
        }
    })
})

describe('positional colorMix amount aliases', () => {
    for (const [label, key] of [['direct', null], ['inline', 'c']]) {
        const statement = expr => 'return ' + (key ? '{c: ' + expr + '}' : expr)
        const program = (body, signal) => {
            const compiled = compile('search synth\nlet v = 0.4\nlet w = ' + signal
                + '\nlet a = #ff0000\nlet b = #00ff00\n' + body + '\nrender(o0)')
            assert.deepEqual(compiled.diagnostics, [])
            return compiled
        }
        it('keeps excluded ' + label + ' amount forms unchanged', () => {
            const render = (signal, expr) => {
                const compiled = program(statement(expr), signal)
                return unparse({ ...compiled, vars: [] })
            }
            for (const signal of ['sin(x: v)', 'sin(v, 1)', 'sin(cos(v))', 'snoise(x: v)', 'sin(1 / 0)']) {
                assert.match(render(signal, 'colorMix(#ff0000, #00ff00, w)'), /, w\)/)
            }
            for (const mix of ['colorMix(#ff0000, #00ff00, w, "hsl")', 'colorMix(#ff0000, #00ff00, w, space: "hsl")',
                'colorMix(a: #ff0000, b: #00ff00, amount: w)', '{ nested: { c: colorMix(#ff0000, #00ff00, w) } }']) {
                assert.match(render('sin(v)', mix), /\bw\b/)
            }
            const compiled = program(statement('colorMix(#ff0000, #00ff00, w)'), 'sin(v)')
            const val = findReturnPlan(compiled).value
            const mix = key ? val.properties[key] : val
            mix.args[2]._varRef = 'other'
            assert.match(unparse({ ...compiled, vars: [] }), /, w\)/)
        })
        for (const [fn, signal] of [['sin', 'sin(v)'], ['snoise', 'snoise(1, v)']]) {
            const read = text => {
                const mix = readColorMix(text, key)
                assert.equal(mix.name, 'colorMix')
                const amount = mix.args[2]
                assert.equal(amount.type, 'Call')
                assert.equal(amount.name, fn)
                if (fn === 'snoise') assert.equal(amount.args[0].value, 1)
                return amount.args.at(-1).value
            }
            for (const colors of ['rgb(1, 0, 0), rgb(0, 1, 0)', '#ff0000, #00ff00', 'a, b', 'a, rgb(0, 1, 0)']) {
                const stmt = statement('colorMix(' + colors + ', /* amount */ w)')
                it('restores ' + label + ' ' + signal + ' with ' + colors, () => {
                    for (const body of [stmt, 'if (true) { ' + stmt + ' }', 'maybe(0) { ' + stmt + ' }',
                        'part p { if (true) { ' + stmt + ' } }\nmaybe(0) { use(p) }']) {
                        const compiled = program(body, signal)
                        const save = (...names) => unparse({ ...compiled, vars: compiled.vars.filter(item => names.includes(item.name)) })
                        const live = unparse(compiled)
                        assert.match(live, /\/\* amount \*\/\s*w\s*\)/)
                        assert.equal(read(live.replace('v = 0.4', 'v = 0.7')), 0.7)
                        const saved = save()
                        assert.equal(read(saved), 0.4)
                        assert.equal(saved.split('/* amount */').length, 2)
                        assert.equal(read(save('v').replace('v = 0.4', 'v = 0.6')), 0.6)
                        assert.match(save('v', 'w'), /\/\* amount \*\/\s*w\s*\)/)
                        const reopened = compile(saved)
                        assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                        assert.equal(unparse(reopened), saved)
                        if (colors === 'a, b') {
                            assert.match(saved, /colorMix\(\s*#ff0000,\s*#00ff00,/)
                            assert.match(save('a', 'b'), /colorMix\(\s*a,\s*b,/)
                        }
                        if (body === stmt) {
                            const plan = { ...stripSources(compiled), vars: [] }
                            assert.equal(read(unparse(plan)), 0.4)
                            assert.match(unparse(plan, {}, { visibleLets: ['w'] }), /, w\)/)
                            assert.match(unparse(plan, {}, { visibleLets: ['v'] }), /v\)\)/)
                        }
                    }
                })
            }
            it('preserves local and shared ' + label + ' ' + signal + ' amounts', () => {
                const call = statement('colorMix(rgb(1, 0, 0), #00ff00, w)')
                const local = program('if (true) { let v = 0.9\n' + call + ' }', signal)
                assert.equal(read(unparse({ ...local, vars: local.vars.filter(item => item.name === 'v') })), 0.4)
                const shadow = program('if (true) { let w = cos(0.7)\n' + call + ' }', signal)
                assert.match(unparse({ ...shadow, vars: [] }), /, w\)/)
                const part = 'part p { if (true) { ' + call + ' } }\nmaybe(0) { use(p, _id: "first") }\n'
                const shared = expr => unparse({ ...program(part + 'let w = ' + expr + '\nuse(p, _id: "last")', signal), vars: [] })
                assert.equal(read(shared(signal)), 0.4)
                assert.match(shared(signal.replace('v', '0.5')), /, w\s*\)/)
                assert.match(shared('cos(v)'), /, w\s*\)/)
                const both = part.replace('rgb(1, 0, 0), #00ff00', 'a, b')
                const override = decl => unparse({ ...program(both + decl + '\nuse(p, _id: "last")', signal), vars: [] })
                assert.match(override('let a = #ffffff'), /colorMix\(a, #00ff00, (sin|snoise)\(/)
                assert.match(override('let w = cos(v)'), /colorMix\(#ff0000, #00ff00, w\)/)
            })
        }
    }
})

describe('detached signal aliases within positional colorMix endpoints', () => {
    const program = source => {
        const result = compile(source)
        assert.deepEqual(result.diagnostics, [])
        return result
    }
    for (const inline of [false, true]) {
        const shape = inline ? 'inline' : 'direct'
        const read = text => readColorMix(text, inline ? 'c' : null)
        const wrap = expr => 'return ' + (inline ? '{ c: ' + expr + ' }' : expr)
        const defs = 'search synth\nlet x = 0.8\nlet v = 0.4\nlet w = sin(v)\nlet u = snoise(1, v)\n'

        it('preserves ' + shape + ' local names without rebinding an expanded outer color', () => {
            const body = wrap('colorMix(a, rgb(w, 0, 0), x)')
            const source = defs + 'let a = rgb(w, 0, 0)\nif (true) { let v = 0.9\nlet w = cos(v)\n' + body + ' }\nrender(o0)'
            const compiled = program(source)
            const saved = unparse({ ...compiled, vars: compiled.vars.filter(item => ['v', 'w'].includes(item.name)) })
            assert.match(saved, /colorMix\(rgb\(sin\(0\.4\), 0, 0\), rgb\(w, 0, 0\), 0\.8\)/)
            assert.equal(unparse(program(saved)), saved)
        })

        it('keeps ' + shape + ' conflicting shared aliases and expands the agreeing opposite endpoint', () => {
            const shared = (left, rebind) => {
                const stmt = wrap('colorMix(' + left + ', b, x)')
                const source = defs + 'let a = rgb(w, 0, 0)\nlet b = rgb(0, u, 0)\npart p { if (true) { ' + stmt
                    + ' } }\nmaybe(0) { use(p, _id: "first") }\n' + rebind + '\nuse(p, _id: "last")\nrender(o0)'
                return unparse({ ...program(source), vars: [] })
            }
            assert.match(shared('a', 'let a = rgb(u, 0, 0)'), /colorMix\(a, rgb\(0, snoise\(1, 0\.4\), 0\), 0\.8\)/)
            assert.match(shared('rgb(w, 0, 0)', 'let w = cos(v)'), /colorMix\(rgb\(w, 0, 0\), rgb\(0, snoise\(1, 0\.4\), 0\), 0\.8\)/)
            assert.match(shared('a', 'let a = rgb(w, 0, 0)'), /colorMix\(rgb\(sin\(0\.4\), 0, 0\), rgb\(0, snoise\(1, 0\.4\), 0\), 0\.8\)/)
        })

        it('leaves unsupported ' + shape + ' aliases untouched', () => {
            for (const signal of ['sin(v, 1)', 'sin(cos(v))', 'snoise(x: v)', 'sin(1 / 0)']) {
                const source = defs + 'let t = ' + signal + '\nlet a = rgb(t, 0, 1)\n'
                const compiled = program(source + wrap('colorMix(a, #ffffff, 0.5)') + '\nrender(o0)')
                assert.match(unparse({ ...compiled, vars: [] }), /colorMix\(a, #ffffff, 0\.5\)/)
            }
        })

        for (const color of ['rgb', 'rgba', 'hsl']) {
            const tail = color === 'rgba' ? ', 0, 1)' : ', 0)'
            const left = color + '(w, 0' + tail
            const right = color + '(0, u' + tail
            const build = body => program(defs + 'let a = ' + left + '\nlet b = ' + right + '\n' + body + '\nrender(o0)')
            for (const pair of [left + ', ' + right, 'a, ' + right, left + ', b', 'a, b']) {
                for (const amount of ['0.8', 'x']) {
                    it('restores ' + shape + ' ' + color + ' endpoints ' + pair + ' with ' + amount, () => {
                        const compiled = build(wrap('colorMix(/* keep */ ' + pair + ', ' + amount + ')'))
                        const live = unparse(compiled)
                        const saved = unparse({ ...compiled, vars: [] })
                        const [a, b, mix] = read(saved).args
                        assert.equal(a.name, color)
                        assert.equal(b.name, color)
                        assert.equal(a.args[0].name, 'sin')
                        assert.equal(a.args[0].args[0].value, 0.4)
                        assert.equal(b.args[1].name, 'snoise')
                        assert.deepEqual(b.args[1].args.map(arg => arg.value), [1, 0.4])
                        assert.equal(mix.value, 0.8)
                        assert.equal(saved.split('/* keep */').length, 2)
                        assert.equal(unparse(program(saved)), saved)
                        assert.equal(unparse(compiled), live)
                    })
                }
            }
            it('keeps live ' + shape + ' ' + color + ' operand bindings and detached children distinct', () => {
                const compiled = build(wrap('colorMix(a, b, x)'))
                const save = names => unparse({ ...compiled, vars: compiled.vars.filter(item => names.includes(item.name)) })
                const visible = save(['v', 'u', 'w'])
                assert.ok(visible.includes('colorMix(' + left + ', ' + right + ', 0.8)'))
                const [a, b] = read(visible.replace('v = 0.4', 'v = 0.9')).args
                assert.equal(a.args[0].args[0].value, 0.9)
                assert.equal(b.args[1].args[1].value, 0.9)
                const child = save(['v'])
                assert.ok(child.includes('sin(v)'))
                assert.ok(child.includes('snoise(1, v)'))
                assert.equal(unparse(program(child)), child)
                const plan = { ...stripSources(compiled), vars: [] }
                assert.match(unparse(plan, {}, { visibleLets: ['a', 'b'] }), /colorMix\(a, b, 0\.8\)/)
                assert.ok(unparse(plan, {}, { visibleLets: ['w', 'u'] }).includes('colorMix(' + left + ', ' + right + ', 0.8)'))
                const sourceFree = unparse(plan)
                assert.equal(read(sourceFree).args[0].args[0].args[0].value, 0.4)
            })

            it('retains skipped ' + shape + ' ' + color + ' endpoints on reopen', () => {
                const expr = wrap('colorMix(a, b, 0.8)')
                const compiled = build('part p { if (true) { ' + expr + ' } }\nmaybe(0) { use(p) }')
                const saved = unparse({ ...compiled, vars: [] })
                assert.ok(saved.includes('sin(0.4)'))
                assert.ok(saved.includes('snoise(1, 0.4)'))
                assert.deepEqual(program(saved).compileDecisions, compiled.compileDecisions)
                assert.equal(unparse(program(saved)), saved)
            })
        }
    }
})

describe('aliases inside colorMix endpoint signals', () => {
    for (const [label, key] of [['direct', null], ['inline', 'c']]) {
        const statement = expr => 'return ' + (key ? '{c: ' + expr + '}' : expr)
        const program = (init, body) => {
            const compiled = compile('search synth\nlet v = 0.4\nlet x = 0.8\nlet w = ' + init + '\n' + body + '\nrender(o0)')
            assert.deepEqual(compiled.diagnostics, [])
            return compiled
        }
        for (const [name, signal] of [['sin', 'sin(v)'], ['snoise', 'snoise(1, v)']]) {
            for (const [endpoint, channel, input] of [
                ['rgb(cos(w), 0, 0)', 0, 0], ['hsl(0, snoise(w, x), 1)', 1, 0],
                ['rgba(0, 0, 0, pow(x, w))', 3, 1]
            ]) {
                for (const side of [0, 1]) {
                    const colors = ['#000000', '#ffffff']
                    colors[side] = endpoint.replace(/\bw\b/, '/* alias */ w')
                    const stmt = statement('colorMix(' + colors.join(', ') + ', x)')
                    const read = text => {
                        const mix = readColorMix(text, key)
                        const call = mix.args[side].args[channel].args[input]
                        assert.equal(call.type, 'Call')
                        assert.equal(call.name, name)
                        return call.args.at(-1).value
                    }
                    it('restores ' + label + ' ' + signal + ' in ' + endpoint + ' at ' + side, () => {
                        for (const body of [stmt, 'if (true) { ' + stmt + ' }', 'maybe(0) { ' + stmt + ' }',
                            'part p { if (true) { ' + stmt + ' } }\nmaybe(0) { use(p) }']) {
                            const compiled = program(signal, body)
                            const save = (...names) => unparse({ ...compiled, vars: compiled.vars.filter(item => names.includes(item.name)) })
                            assert.equal(read(unparse(compiled).replace('v = 0.4', 'v = 0.7')), 0.7)
                            const saved = save()
                            assert.equal(read(saved), 0.4)
                            assert.equal(saved.split('/* alias */').length, 2)
                            assert.equal(read(save('v').replace('v = 0.4', 'v = 0.6')), 0.6)
                            assert.match(save('v', 'w'), /\/\* alias \*\/\s*w\b/)
                            const reopened = compile(saved)
                            assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                            assert.equal(unparse(reopened), saved)
                            if (body === stmt) {
                                const stripped = { ...stripSources(compiled), vars: [] }
                                assert.equal(read(unparse(stripped)), 0.4)
                                assert.match(unparse(stripped, {}, { visibleLets: ['w'] }), /\bw\b/)
                            }
                        }
                    })
                }
            }
            it('preserves local and shared ' + label + ' ' + signal + ' inputs', () => {
                const stmt = statement('colorMix(#ffffff, hsl(snoise(w, x), 0, 1), 0.5)')
                const local = program(signal, 'if (true) { let v = 0.9\n' + stmt + ' }')
                const saved = unparse({ ...local, vars: local.vars.filter(item => item.name === 'v') })
                const child = readColorMix(saved, key).args[1].args[0].args[0]
                assert.equal(child.type, 'Call')
                assert.equal(child.args.at(-1).value, 0.4)
                const part = 'part p { if (true) { ' + stmt + ' } }\nmaybe(0) { use(p, _id: "first") }\n'
                const shared = decl => unparse({ ...program(signal, part + decl + '\nuse(p, _id: "last")'), vars: [] })
                assert.equal(readColorMix(shared('let w = ' + signal), key).args[1].args[0].args[0].name, name)
                assert.match(shared('let w = cos(v)'), /snoise\(w, 0\.8\)/)
                assert.match(shared('let w = ' + signal.replace('v', '0.9')), /snoise\(w, 0\.8\)/)
                assert.match(shared('let x = 0.7'), /snoise\((sin|snoise)\(.*\), x\)/)
            })
        }
        it('retains excluded ' + label + ' endpoint aliases', () => {
            const save = (signal, expr) => unparse({ ...program(signal, statement('colorMix(rgb(' + expr + ', 0, 0), #ffffff, 0.5)')), vars: [] })
            for (const init of ['sin(x: v)', 'sin(v, 1)', 'sin(cos(v))', 'snoise(x: v)', 'sin(1 / 0)']) {
                assert.match(save(init, 'cos(w)'), /cos\(w\)/)
            }
            for (const input of ['cos(x: w)', 'cos(w, x)', 'snoise(w, 1, 2, 3, 4)', 'sin(cos(w))']) {
                assert.match(save('sin(v)', input), /\bw\b/)
            }
        })
    }
})

describe('detached signal aliases with aliased inputs in inline ranges and endpoints', () => {
    const program = source => {
        const compiled = compile(source)
        assert.deepEqual(compiled.diagnostics, [])
        return compiled
    }
    for (const inline of [false, true]) {
        const shape = inline ? 'inline' : 'direct'
        const wrap = expr => 'return ' + (inline ? '{ c: ' + expr + ' }' : expr)
        const inner = text => {
            const value = findReturnPlan(program(text.replace('maybe(0)', 'maybe(1)')))?.value
            return inline ? value.properties.c : value
        }
        const defs = 'search synth\nlet x = 0.8\nlet v = 0.4\nlet w = sin(v)\nlet t = snoise(1, v)\nlet u = cos(w)\nlet p = snoise(t, x)\n'
        for (const [expr, offset] of [
            ['map(x, vec2(u, 1), vec2(2, p))', 1],
            ['colorMix(rgb(u, 0, 1), hsl(0, p, 0), x)', 0],
            ['colorMix(rgba(u, 0, 1, 1), rgb(1, p, 0), 0.8)', 0]
        ]) {
            const call = wrap(expr.replace('u,', '/* keep */ u,'))
            const check = (text, number) => {
                const root = inner(text)
                const a = root.args[offset].args[0]
                const b = root.args[offset + 1].args[1]
                assert.equal(a.name, 'cos')
                assert.equal(a.args[0].name, 'sin')
                assert.equal(a.args[0].args[0].value, number)
                assert.equal(b.name, 'snoise')
                assert.equal(b.args[0].name, 'snoise')
                assert.deepEqual(b.args[0].args.map(item => item.value), [1, number])
                assert.equal(b.args[1].value, 0.8)
                assert.equal(root.args[offset ? 0 : 2].value, 0.8)
            }
            for (const mode of ['active', 'skipped']) {
                it('restores ' + mode + ' ' + shape + ' ' + expr, () => {
                    const body = mode === 'active' ? call : 'part q { if (true) { ' + call + ' } }\nmaybe(0) { use(q) }'
                    const compiled = program(defs + body + '\nrender(o0)')
                    const save = names => unparse({ ...compiled, vars: compiled.vars.filter(v => names.includes(v.name)) })
                    const live = unparse(compiled)
                    check(live.replace('v = 0.4', 'v = 0.9'), 0.9)
                    const saved = save([])
                    check(saved, 0.4)
                    assert.equal(saved.split('/* keep */').length, 2)
                    const reopened = program(saved)
                    assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                    assert.equal(unparse(reopened), saved)
                    check(save(['v']).replace('v = 0.4', 'v = 0.7'), 0.7)
                    assert.equal(unparse(compiled), live)
                    if (mode === 'active') check(unparse({ ...stripSources(compiled), vars: [] }), 0.4)
                })
            }
        }
        for (const [expr, prefix] of [
            ['map(x, vec2(u, 1), vec2(2, 3))', 'vec2'],
            ['colorMix(rgb(u, 0, 1), #ffffff, x)', 'rgb']
        ]) {
            const stmt = wrap(expr)
            const save = (body, keep = []) => {
                const compiled = program(defs + body + '\nrender(o0)')
                return unparse({ ...compiled, vars: compiled.vars.filter(v => keep.includes(v.name)) })
            }
            it('retains only contested names in shared ' + shape + ' ' + prefix, () => {
                const part = 'part q { if (true) { ' + stmt + ' } }\nmaybe(0) { use(q, _id: "first") }\n'
                const shared = decl => save(part + decl + '\nuse(q, _id: "last")')
                const conflict = shared('let v = 0.9\nlet w = sin(v)\nlet u = cos(w)')
                assert.ok(conflict.includes(prefix + '(u,'))
                assert.match(conflict, /map\(0\.8,|, 0\.8\)/)
                const inverse = shared('let x = 0.6')
                assert.ok(inverse.includes(prefix + '(cos(sin(0.4)),'))
                assert.match(inverse, /map\(x,|, x\)/)
            })
            it('respects live and shadowed names in ' + shape + ' ' + prefix, () => {
                assert.ok(save(stmt, ['v', 'w']).includes(prefix + '(cos(w),'))
                for (const name of ['w', 'v']) {
                    const text = save('if (true) { let ' + name + ' = 0.9\n' + stmt + ' }', name === 'w' ? ['v', 'w'] : ['v'])
                    const root = inner(text)
                    const value = root.args[prefix === 'rgb' ? 0 : 1].args[0]
                    assert.equal(value.args[0].args[0].value, 0.4)
                }
            })
            it('requires valid resolved components in ' + shape + ' ' + prefix, () => {
                const saved = mutate => {
                    const compiled = program(defs + stmt + '\nrender(o0)')
                    const root = findReturnPlan(compiled).value
                    const arg = (inline ? root.properties.c : root).args[prefix === 'rgb' ? 0 : 1].args[0]
                    mutate(arg)
                    return unparse({ ...compiled, vars: [] })
                }
                assert.ok(saved(arg => { arg._varRef = 'other' }).includes(prefix + '(u,'))
                assert.ok(saved(arg => { delete arg.args[0].args[0] }).includes(prefix + '(u,'))
                assert.ok(saved(arg => { arg.args[0].args[0].value = Infinity }).includes(prefix + '(u,'))
            })
        }
    }
})

describe('dependent aliases in positional map input and colorMix amount signals', () => {
    const program = source => {
        const compiled = compile(source)
        assert.deepEqual(compiled.diagnostics, [])
        return compiled
    }
    for (const inline of [false, true]) {
        const shape = inline ? 'inline' : 'direct'
        const wrap = expr => 'return ' + (inline ? '{ c: ' + expr + ' }' : expr)
        const defs = 'search synth\nlet x = 0.8\nlet v = 0.4\nlet w = sin(v)\nlet t = snoise(1, v)\nlet u = cos(w)\nlet p = snoise(t, x)\n'
        for (const [expr, offset] of [
            ['map(cos(u), vec2(0, 1), vec2(1, 2))', 0],
            ['map(snoise(u, p), vec2(0, 1), vec2(1, 2))', 0],
            ['colorMix(#ffffff, #000000, sin(u))', 2],
            ['colorMix(#ffffff, #000000, snoise(u, p))', 2]
        ]) {
            const stmt = wrap(expr.replace('(u', '(/* keep */ u'))
            const check = (text, number) => {
                const value = findReturnPlan(program(text.replace('maybe(0)', 'maybe(1)'))).value
                const args = (inline ? value.properties.c : value).args[offset].args
                assert.equal(args[0].name, 'cos')
                assert.equal(args[0].args[0].name, 'sin')
                assert.equal(args[0].args[0].args[0].value, number)
                if (expr.includes('snoise')) {
                    assert.equal(args[1].name, 'snoise')
                    assert.equal(args[1].args[0].name, 'snoise')
                    assert.deepEqual(args[1].args[0].args.map(item => item.value), [1, number])
                    assert.equal(args[1].args[1].value, 0.8)
                }
            }
            for (const mode of ['active', 'skipped']) {
                it('restores ' + mode + ' ' + shape + ' ' + expr, () => {
                    const body = mode === 'active' ? stmt : 'part q { if (true) { ' + stmt + ' } }\nmaybe(0) { use(q) }'
                    const compiled = program(defs + body + '\nrender(o0)')
                    const save = names => unparse({ ...compiled, vars: compiled.vars.filter(v => names.includes(v.name)) })
                    const live = unparse(compiled)
                    check(live.replace('v = 0.4', 'v = 0.9'), 0.9)
                    const saved = save([])
                    check(saved, 0.4)
                    assert.equal(saved.split('/* keep */').length, 2)
                    const reopened = program(saved)
                    assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                    assert.equal(unparse(reopened), saved)
                    check(save(['v']).replace('v = 0.4', 'v = 0.7'), 0.7)
                    assert.equal(unparse(compiled), live)
                    if (mode === 'active') check(unparse({ ...stripSources(compiled), vars: [] }), 0.4)
                })
            }
            it('respects shadowed and shared names in ' + shape + ' ' + expr, () => {
                const save = (body, keep = []) => {
                    const compiled = program(defs + body + '\nrender(o0)')
                    return unparse({ ...compiled, vars: compiled.vars.filter(v => keep.includes(v.name)) })
                }
                assert.match(save(stmt, ['w', 'v']), /cos\(w\)/)
                check(save('if (true) { let w = 0.7\n' + stmt + ' }', ['v', 'w']), 0.4)
                check(save('if (true) { let v = 0.7\n' + stmt + ' }', ['v']), 0.4)
                const part = 'part q { if (true) { ' + stmt + ' } }\nmaybe(0) { use(q, _id: "first") }\n'
                const shared = decl => save(part + decl + '\nuse(q, _id: "last")')
                check(shared('let u = cos(w)'), 0.4)
                const changed = shared('let v = 0.7\nlet w = sin(v)\nlet u = cos(w)')
                assert.match(changed, /\*\/\s*u\b/)
                if (expr.includes('snoise')) assert.match(changed, /snoise\(snoise\(1, 0\.4\), 0\.8\)/)
            })
            it('requires matching finite aliases in ' + shape + ' ' + expr, () => {
                const saved = mutate => {
                    const compiled = program(defs + stmt + '\nrender(o0)')
                    const value = findReturnPlan(compiled).value
                    mutate((inline ? value.properties.c : value).args[offset].args[0])
                    return unparse({ ...compiled, vars: [] })
                }
                assert.match(saved(arg => { arg._varRef = 'other' }), /\*\/\s*u\b/)
                assert.match(saved(arg => { delete arg.args[0].args[0] }), /\*\/\s*u\b/)
                assert.match(saved(arg => { arg.args[0].args[0].value = Infinity }), /\*\/\s*u\b/)
                const deep = program(defs + 'let z = cos(u)\n' + wrap(expr.replace('(u', '(z')) + '\nrender(o0)')
                assert.match(unparse({ ...deep, vars: [] }), /\(z[,)]/)
            })
        }
    }
})

describe('detached whole scalar color constructors in colorMix returns', () => {
    const program = source => {
        const compiled = compile(source)
        assert.deepEqual(compiled.diagnostics, [])
        return compiled
    }
    const defs = 'search synth\nlet v = 0.4\nlet x = 0.8\n'
    for (const inline of [false, true]) {
        const shape = inline ? 'inline' : 'direct'
        const wrap = expr => 'return ' + (inline ? '{ c: ' + expr + ' }' : expr)
        const read = text => readColorMix(text, inline ? 'c' : null)
        const stmt = wrap('colorMix(/* keep */ a, b, x)')
        for (const [ctor, channels] of [
            ['rgb(0, 1, 1)', [0, 1, 1]],
            ['rgba(0, 1, 1, 1)', [0, 1, 1, 1]],
            ['hsl(0, 1, 0)', [0, 1, 0]],
            ['rgb(x, 1, v)', [0.8, 1, 0.4]]
        ]) {
            for (const skipped of [false, true]) {
                it('restores ' + shape + ' ' + ctor + (skipped ? ' in skipped part' : ''), () => {
                    const body = skipped ? 'part q { if (true) { ' + stmt + ' } }\nmaybe(0) { use(q) }' : stmt
                    const compiled = program(defs + 'let a = ' + ctor + '\nlet b = rgb(v, 0, 0)\n' + body + '\nrender(o0)')
                    const save = names => unparse({ ...compiled, vars: compiled.vars.filter(v => names.includes(v.name)) })
                    const check = (text, value) => {
                        const [a, b, amount] = read(text).args
                        assert.equal(a.name, ctor.split('(')[0])
                        assert.deepEqual(a.args.map(arg => arg.value), channels.map(n => n === 0.4 ? value : n))
                        assert.equal(b.name, 'rgb')
                        assert.deepEqual(b.args.map(arg => arg.value), [value, 0, 0])
                        assert.equal(amount.value, 0.8)
                    }
                    const live = unparse(compiled)
                    check(live.replace('v = 0.4', 'v = 0.9'), 0.9)
                    const saved = save([])
                    check(saved, 0.4)
                    assert.equal(saved.split('/* keep */').length, 2)
                    const reopened = program(saved)
                    assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                    assert.equal(unparse(reopened), saved)
                    check(save(['v']).replace('v = 0.4', 'v = 0.7'), 0.7)
                    assert.equal(unparse(compiled), live)
                    if (!skipped) check(unparse({ ...stripSources(compiled), vars: [] }), 0.4)
                })
            }
        }
        const prefix = defs + 'let a = rgb(x, 1, v)\n'
        const single = wrap('colorMix(a, #ffffff, 0.5)')
        const save = (body, keep = []) => {
            const compiled = program(prefix + body + '\nrender(o0)')
            return unparse({ ...compiled, vars: compiled.vars.filter(v => keep.includes(v.name)) })
        }
        it('respects visible and shadowed names in ' + shape, () => {
            assert.match(save(single, ['x', 'v', 'a']), /colorMix\(a, #ffffff, 0\.5\)/i)
            const text = save('if (true) { let v = 0.9\n' + single + ' }', ['v'])
            assert.deepEqual(read(text).args[0].args.map(arg => arg.value), [0.8, 1, 0.4])
        })
        it('keeps partial ' + shape + ' bindings at either endpoint', () => {
            const body = 'let b = rgba(0, v, 1, 1)\n' + wrap('colorMix(a, b, x)')
            const left = save(body, ['a', 'x', 'v'])
            assert.match(left, /colorMix\(a, rgba\(0, v, 1, 1\), x\)/)
            const right = save(body, ['b', 'v'])
            assert.match(right, /colorMix\(rgb\(0\.8, 1, v\), b, 0\.8\)/)
            const saved = save(wrap('colorMix(#ffffff, a, x)'))
            assert.deepEqual(read(saved).args[1].args.map(arg => arg.value), [0.8, 1, 0.4])
        })
        it('preserves conflicting ' + shape + ' aliases in shared parts', () => {
            const part = 'part q { if (true) { ' + single + ' } }\nmaybe(0) { use(q, _id: "first") }\n'
            const text = save(part + 'let a = rgb(0, 0, 1)\nuse(q, _id: "last")')
            assert.match(text, /colorMix\(a, #ffffff, 0\.5\)/i)
        })
        it('requires valid finite ' + shape + ' constructor arguments', () => {
            for (const mutate of [
                a => { delete a.args[1] },
                a => { a.args[0].value = Infinity },
                a => { a._varRef = 'other' }
            ]) {
                const compiled = program(prefix + single + '\nrender(o0)')
                const root = findReturnPlan(compiled).value
                mutate((inline ? root.properties.c : root).args[0])
                assert.match(unparse({ ...compiled, vars: [] }), /colorMix\(a, #ffffff, 0\.5\)/i)
            }
        })
    }
})

describe('whole colorMix endpoints with positional signals on scalar inputs', () => {
    const colors = 'let a = rgb(sin(x), 1, v)\nlet b = rgb(0, snoise(1, v), 1)'
    const program = (body, defs = colors) => {
        const compiled = compile(['search synth', 'let x = 0.8', 'let v = 0.4', defs, body, 'render(o0)'].join('\n'))
        assert.deepEqual(compiled.diagnostics, [])
        return compiled
    }

    it('expands a single aliased rgb operand opposite a literal color', () => {
        const source = 'search synth\nlet v = 0.4\nlet col = rgb(sin(v), 0, 1)\nreturn colorMix(col, #ffffff, 0.5)\nrender(o0)'
        const compiled = compile(source)
        assert.deepEqual(compiled.diagnostics, [])
        const saved = unparse({ ...compiled, vars: [] })
        assert.match(saved, /colorMix\(rgb\(sin\(0\.4\), 0, 1\), #ffffff, 0\.5\)/)
        assert.equal(unparse(compile(saved)), saved)
    })

    for (const inline of [false, true]) {
        const mode = inline ? 'inline' : 'direct'
        const read = text => readColorMix(text, inline ? 'c' : null)
        const expr = 'colorMix(/* from */ a, /* to */ b, x)'
        const stmt = 'return ' + (inline ? '{ c: ' + expr + ' }' : expr)
        const check = saved => {
            const [a, b, amount] = read(saved).args
            assert.equal(a.type, 'Call')
            assert.equal(b.type, 'Call')
            assert.equal(a.args[0].name, 'sin')
            assert.equal(a.args[0].args[0].value, 0.8)
            assert.equal(a.args[2].value, 0.4)
            assert.equal(b.args[1].name, 'snoise')
            assert.deepEqual(b.args[1].args.map(arg => arg.value), [1, 0.4])
            assert.equal(amount.value, 0.8)
        }
        it('reopens ' + mode + ' scalar signals on both endpoints after removing lets', () => {
            for (const body of [stmt, 'maybe(0) { ' + stmt + ' }']) {
                const original = program(body)
                const saved = unparse({ ...original, vars: [] })
                check(saved)
                assert.match(saved, /\/\* from \*\/\s*rgb\(sin\(0\.8\), 1, 0\.4\),\s*\/\* to \*\/\s*rgb\(0, snoise\(1, 0\.4\), 1\)/)
                const reopened = compile(saved)
                assert.deepEqual(reopened.compileDecisions, original.compileDecisions)
                assert.equal(unparse(reopened), saved)
            }
        })
        it('keeps literal inputs and scalar references in ' + mode + ' rgba and hsl endpoints', () => {
            const pair = 'let a = rgba(max(0, x), 0, 1, 1)\nlet b = hsl(0, cos(0.3), 1)'
            const saved = unparse({ ...program(stmt, pair), vars: [] })
            assert.match(saved, /rgba\(max\(0, 0\.8\), 0, 1, 1\),\s*\/\* to \*\/\s*hsl\(0, cos\(0\.3\), 1\)/)
            assert.equal(unparse(compile(saved)), saved)
        })
        it('respects edits, partial visibility and local shadows in ' + mode + ' signals', () => {
            const original = program(stmt)
            const live = read(unparse(original).replace('v = 0.4', 'v = 0.7'))
            assert.equal(live.args[1].args[1].args[1].value, 0.7)
            const partial = unparse({ ...original, vars: original.vars.filter(item => item.name !== 'b') })
            assert.match(partial, /\/\* from \*\/\s*a,\s*\/\* to \*\/\s*rgb\(0, snoise\(1, v\), 1\)/)
            const stripped = { ...stripSources(original), vars: [] }
            check(unparse(stripped))
            assert.match(unparse(stripped, {}, { visibleLets: ['x'] }), /rgb\(sin\(x\), 1, 0\.4\)/)
            const shadow = program('if (true) { let v = 0.9\n' + stmt + ' }')
            check(unparse({ ...shadow, vars: shadow.vars.filter(item => item.name === 'v') }))
        })
        it('compares ' + mode + ' endpoints independently across skipped and active uses', () => {
            const part = 'part p { if (true) { ' + stmt + ' } }\nmaybe(0) { use(p, _id: "one") }\n'
            const shared = defs => unparse({ ...program(part + defs + '\nuse(p, _id: "two")'), vars: [] })
            check(shared(colors))
            const changed = shared('let b = rgb(0, snoise(2, v), 1)')
            assert.match(changed, /rgb\(sin\(0\.8\), 1, 0\.4\),\s*\/\* to \*\/\s*b\b/)
        })
        it('leaves malformed and deeper ' + mode + ' endpoints unresolved', () => {
            for (const call of ['sin(x: x)', 'sin(x, 1)', 'cos(sin(x))', 'sin(1 / 0)']) {
                const compiled = program(stmt, colors.replace('sin(x)', call))
                assert.match(unparse({ ...compiled, vars: [] }), /\/\* from \*\/\s*a\b/)
            }
            const sparse = program(stmt)
            const value = findReturnPlan(sparse).value
            delete (inline ? value.properties.c : value).args[1].args[1].args[0]
            assert.match(unparse({ ...sparse, vars: [] }), /\/\* to \*\/\s*b\b/)
        })
    }
})
