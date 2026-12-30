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

function readMapCall(text, propKey = null) {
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

describe('detached math arguments in positional vec2 ranges of direct and inline map returns', () => {
    const forms = [
        {
            label: 'direct from unary sin',
            wrap: expr => `return /* root */ ${expr}`,
            propKey: null,
            expr: 'map(0.5, /* from */ vec2(/* fn */ sin(/* arg */ v), 1), /* to */ vec2(0, 1) /* end */)',
            rangeIndex: 1,
            componentIndex: 0,
            mathName: 'sin',
            argIndex: 0,
            expectPattern: /map\(\s*0\.5,\s*\/\* from \*\/\s*vec2\(\s*\/\* fn \*\/\s*sin\(\s*\/\* arg \*\/\s*0\.4\s*\),\s*1\s*\),\s*\/\* to \*\/\s*vec2\(0, 1\)\s*\/\* end \*\/\s*\)/
        },
        {
            label: 'direct to unary cos',
            wrap: expr => `return /* root */ ${expr}`,
            propKey: null,
            expr: 'map(0.5, /* from */ vec2(0, 1), /* to */ vec2(0, /* fn */ cos(/* arg */ v)) /* end */)',
            rangeIndex: 2,
            componentIndex: 1,
            mathName: 'cos',
            argIndex: 0,
            expectPattern: /map\(\s*0\.5,\s*\/\* from \*\/\s*vec2\(0, 1\),\s*\/\* to \*\/\s*vec2\(\s*0,\s*\/\* fn \*\/\s*cos\(\s*\/\* arg \*\/\s*0\.4\s*\)\s*\)\s*\/\* end \*\/\s*\)/
        },
        {
            label: 'direct from binary pow',
            wrap: expr => `return /* root */ ${expr}`,
            propKey: null,
            expr: 'map(0.5, /* from */ vec2(/* fn */ pow(/* arg */ v, 2), 1), /* to */ vec2(0, 10) /* end */)',
            rangeIndex: 1,
            componentIndex: 0,
            mathName: 'pow',
            argIndex: 0,
            expectPattern: /map\(\s*0\.5,\s*\/\* from \*\/\s*vec2\(\s*\/\* fn \*\/\s*pow\(\s*\/\* arg \*\/\s*0\.4,\s*2\s*\),\s*1\s*\),\s*\/\* to \*\/\s*vec2\(0, 10\)\s*\/\* end \*\/\s*\)/
        },
        {
            label: 'inline from unary sin',
            wrap: expr => `return /* root */ { /* prop */ c: ${expr} }`,
            propKey: 'c',
            expr: 'map(0.5, /* from */ vec2(/* fn */ sin(/* arg */ v), 1), /* to */ vec2(0, 1) /* end */)',
            rangeIndex: 1,
            componentIndex: 0,
            mathName: 'sin',
            argIndex: 0,
            expectPattern: /c: map\(\s*0\.5,\s*\/\* from \*\/\s*vec2\(\s*\/\* fn \*\/\s*sin\(\s*\/\* arg \*\/\s*0\.4\s*\),\s*1\s*\),\s*\/\* to \*\/\s*vec2\(0, 1\)\s*\/\* end \*\/\s*\)/
        },
        {
            label: 'inline to unary cos',
            wrap: expr => `return /* root */ { /* prop */ c: ${expr} }`,
            propKey: 'c',
            expr: 'map(0.5, /* from */ vec2(0, 1), /* to */ vec2(0, /* fn */ cos(/* arg */ v)) /* end */)',
            rangeIndex: 2,
            componentIndex: 1,
            mathName: 'cos',
            argIndex: 0,
            expectPattern: /c: map\(\s*0\.5,\s*\/\* from \*\/\s*vec2\(0, 1\),\s*\/\* to \*\/\s*vec2\(\s*0,\s*\/\* fn \*\/\s*cos\(\s*\/\* arg \*\/\s*0\.4\s*\)\s*\)\s*\/\* end \*\/\s*\)/
        },
        {
            label: 'inline to binary max',
            wrap: expr => `return /* root */ { /* prop */ c: ${expr} }`,
            propKey: 'c',
            expr: 'map(0.5, /* from */ vec2(0, 1), /* to */ vec2(0, /* fn */ max(1, /* arg */ v)) /* end */)',
            rangeIndex: 2,
            componentIndex: 1,
            mathName: 'max',
            argIndex: 1,
            expectPattern: /c: map\(\s*0\.5,\s*\/\* from \*\/\s*vec2\(0, 1\),\s*\/\* to \*\/\s*vec2\(\s*0,\s*\/\* fn \*\/\s*max\(\s*1,\s*\/\* arg \*\/\s*0\.4\s*\)\s*\)\s*\/\* end \*\/\s*\)/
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
                    const edited = readMapCall(live.replace('let v = 0.4', 'let v = 0.85'), entry.propKey)
                    const fnCall = edited?.args?.[entry.rangeIndex]?.args?.[entry.componentIndex]
                    assert.equal(fnCall?.name, entry.mathName, variant)
                    assert.equal(fnCall?.args?.[entry.argIndex]?.value, 0.85, variant)
                }

                const saved = unparse({ ...compiled, vars: [] })
                const savedMap = readMapCall(saved, entry.propKey)
                const fnCall = savedMap?.args?.[entry.rangeIndex]?.args?.[entry.componentIndex]
                assert.equal(savedMap?.name, 'map', variant)
                assert.equal(savedMap?.args?.[entry.rangeIndex]?.name, 'vec2', variant)
                assert.equal(fnCall?.name, entry.mathName, variant)
                assert.equal(fnCall?.args?.[entry.argIndex]?.type, 'Number', variant)
                assert.equal(fnCall?.args?.[entry.argIndex]?.value, 0.4, variant)
                assert.doesNotMatch(saved, /\bv\b/, variant)

                if (variant === 'live') {
                    assert.match(saved, entry.expectPattern)
                    const markers = entry.propKey
                        ? ['/* root */', '/* prop */', '/* from */', '/* to */', '/* fn */', '/* arg */', '/* end */']
                        : ['/* root */', '/* from */', '/* to */', '/* fn */', '/* arg */', '/* end */']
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
                const edited = readMapCall(live.replace('let v = 0.4', 'let v = 0.85'), entry.propKey)
                assert.equal(edited?.args?.[entry.rangeIndex]?.args?.[entry.componentIndex]?.args?.[entry.argIndex]?.value, 0.85, scope)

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

    it('preserves partial visibility, signed zero, combined ranges, sibling scalars, and existing map forms', () => {
        for (const [label, wrap, propKey] of [
            ['direct', expr => `return ${expr}`, null],
            ['inline', expr => `return { c: ${expr}, whole: w }`, 'c']
        ]) {
            const partial = compile([
                'search synth',
                'let a = 0.4',
                'let b = 2',
                'let s = 0.25',
                'let w = map(0.3, vec2(-1, 1), vec2(0, 5))',
                wrap('map(0.5, vec2(pow(a, b), s), vec2(0, cos(a)))'),
                'render(o0)'
            ].join('\n'))
            assert.deepEqual(partial.diagnostics, [], label)

            const keepB = unparse({ ...partial, vars: partial.vars.filter(item => item.name === 'b') })
            assert.match(keepB, /map\(0\.5, vec2\(pow\(0\.4, b\), 0\.25\), vec2\(0, cos\(0\.4\)\)\)/, label)
            if (propKey) assert.match(keepB, /whole: map\(0\.3, vec2\(-1, 1\), vec2\(0, 5\)\)/, label)
            assert.equal(readMapCall(keepB.replace('let b = 2', 'let b = 5'), propKey)?.args?.[1]?.args?.[0]?.args?.[1]?.value, 5, label)

            const saved = unparse({ ...partial, vars: [] })
            assert.match(saved, /map\(0\.5, vec2\(pow\(0\.4, 2\), 0\.25\), vec2\(0, cos\(0\.4\)\)\)/, label)
            assert.equal(unparse(compile(saved)), saved, label)

            const negZero = compile([
                'search synth',
                'let v = -0',
                'let w = map(0.3, vec2(0, 1), vec2(0, 5))',
                wrap('map(0.5, vec2(sin(v), 1), vec2(0, cos(v)))'),
                'render(o0)'
            ].join('\n'))
            assert.deepEqual(negZero.diagnostics, [], label)
            const negZeroSaved = unparse({ ...negZero, vars: [] })
            assert.match(negZeroSaved, /map\(0\.5, vec2\(sin\(-0\), 1\), vec2\(0, cos\(-0\)\)\)/, label)
            assert.equal(unparse(compile(negZeroSaved)), negZeroSaved, label)
        }
    })

    it('preserves local shadowing and per-argument shared-part consensus across live and skipped uses', () => {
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
                `  ${wrap('map(0.5, vec2(sin(v), 1), vec2(0, cos(v)))')}`,
                '}',
                'render(o0)'
            ].join('\n'))
            assert.deepEqual(shadowed.diagnostics, [], label)
            const savedShadow = unparse({ ...shadowed, vars: [] })
            assert.match(savedShadow, /map\(0\.5, vec2\(sin\(v\), 1\), vec2\(0, cos\(v\)\)\)/, label)
            assert.equal(readMapCall(savedShadow.replace('v = 0.9', 'v = 0.25'), propKey)?.args?.[1]?.args?.[0]?.args?.[0]?.value, 0.25, label)

            const shared = secondB => {
                const compiled = compile([
                    'search synth',
                    'let a = 0.4',
                    'let b = 2',
                    'let d = 0.3',
                    'let g = 0.5',
                    'part p {',
                    '  if (true) {',
                    `    ${wrap('map(0.5, vec2(pow(a, b), 1), vec2(0, cos(d)))')}`,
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
            assert.match(shared(2), /map\(0\.5, vec2\(pow\(0\.4, 2\), 1\), vec2\(0, cos\(0\.3\)\)\)/, label)
            assert.match(shared(5), /map\(0\.5, vec2\(pow\(0\.4, b\), 1\), vec2\(0, cos\(0\.3\)\)\)/, label)

            const zeroConflict = compile([
                'search synth',
                'let v = -0',
                'let g = 0.5',
                'part p {',
                '  if (true) {',
                `    ${wrap('map(0.5, vec2(sin(v), 1), vec2(0, 1))')}`,
                '  }',
                '}',
                'maybe(0) { use(p, _id: "neg") }',
                'let v = 0',
                'use(p, _id: "pos")',
                'render(o0)'
            ].join('\n'))
            assert.deepEqual(zeroConflict.diagnostics, [], label)
            assert.match(unparse({ ...zeroConflict, vars: [] }), /vec2\(sin\(v\), 1\)/, label)

            const nonFiniteConflict = compile([
                'search synth',
                'let v = 0.4',
                'let g = 0.5',
                'part p {',
                '  if (true) {',
                `    ${wrap('map(0.5, vec2(0, 1), vec2(0, cos(v)))')}`,
                '  }',
                '}',
                'maybe(0) { use(p, _id: "finite") }',
                'let v = 1 / 0',
                'use(p, _id: "inf")',
                'render(o0)'
            ].join('\n'))
            assert.deepEqual(nonFiniteConflict.diagnostics, [], label)
            assert.match(unparse({ ...nonFiniteConflict, vars: [] }), /vec2\(0, cos\(v\)\)/, label)
        }
    })

    it('excludes snoise, deeper/named/malformed calls, non-vec2/non-3-arg/named map, nested objects, automation, and aliases', () => {
        const excluded = [
            ['named snoise in from range direct', 'let v = 0.4\nreturn map(0.5, vec2(snoise(x: v), 1), vec2(0, 1))', /snoise\(x: v\)/],
            ['named snoise in to range inline', 'let v = 0.4\nreturn { c: map(0.5, vec2(0, 1), vec2(0, snoise(x: v))) }', /snoise\(x: v\)/],
            ['deeper math in from direct', 'let v = 0.4\nreturn map(0.5, vec2(abs(sin(v)), 1), vec2(0, 1))', /sin\(v\)/],
            ['deeper math in to inline', 'let v = 0.4\nreturn { c: map(0.5, vec2(0, 1), vec2(0, sin(cos(v)))) }', /cos\(v\)/],
            ['named math in from direct', 'let v = 0.4\nreturn map(0.5, vec2(sin(x: v), 1), vec2(0, 1))', /sin\(x: v\)/],
            ['named math in to inline', 'let v = 0.4\nreturn { c: map(0.5, vec2(0, 1), vec2(0, pow(a: v, b: 2))) }', /pow\(a: v, b: 2\)/],
            ['wrong arity unary direct', 'let v = 0.4\nreturn map(0.5, vec2(sin(v, 1), 1), vec2(0, 1))', /sin\(v, 1\)/],
            ['wrong arity binary inline', 'let v = 0.4\nreturn { c: map(0.5, vec2(0, 1), vec2(0, pow(v))) }', /pow\(v\)/],
            ['non-math atan2 direct', 'let v = 0.4\nreturn map(0.5, vec2(atan2(v, 1), 1), vec2(0, 1))', /atan2\(v, 1\)/],
            ['unknown call inline', 'let v = 0.4\nreturn { c: map(0.5, vec2(0, 1), vec2(0, foo(v))) }', /foo\(v\)/],
            ['non-vec2 range direct', 'let v = 0.4\nreturn map(0.5, vec3(sin(v), 1, 2), vec2(0, 1))', /sin\(v\)/],
            ['malformed 1-arg vec2 inline', 'let v = 0.4\nreturn { c: map(0.5, vec2(sin(v)), vec2(0, 1)) }', /sin\(v\)/],
            ['named vec2 range direct', 'let v = 0.4\nreturn map(0.5, vec2(x: sin(v), y: 1), vec2(0, 1))', /sin\(v\)/],
            ['2-arg map direct', 'let v = 0.4\nreturn map(0.5, vec2(sin(v), 1))', /sin\(v\)/],
            ['4-arg map inline', 'let v = 0.4\nreturn { c: map(0.5, vec2(sin(v), 1), vec2(0, 1), true) }', /sin\(v\)/],
            ['named map direct', 'let v = 0.4\nreturn map(x: 0.5, from: vec2(sin(v), 1), to: vec2(0, 1))', /sin\(v\)/],
            ['mixed clamp map inline', 'let v = 0.4\nreturn { c: map(0.5, vec2(sin(v), 1), vec2(0, 1), clamp: true) }', /sin\(v\)/],
            ['nested object compiled', 'let v = 0.4\nreturn { outer: { c: map(0.5, vec2(sin(v), 1), vec2(0, 1)) } }', /sin\(v\)/],
            ['nested object skipped', 'let v = 0.4\nmaybe(0) { return { outer: { c: map(0.5, vec2(0, 1), vec2(0, cos(v))) } } }', /cos\(v\)/],
            ['non-finite Infinity direct', 'let v = 1 / 0\nreturn map(0.5, vec2(sin(v), 1), vec2(0, 1))', /sin\(v\)/],
            ['non-finite NaN inline', 'let v = 0 / 0\nreturn { c: map(0.5, vec2(0, 1), vec2(0, cos(v))) }', /cos\(v\)/],
            ['automation inside math direct', 'let m = midi(channel: 3)\nreturn map(0.5, vec2(sin(m), 1), vec2(0, 1))', /sin\(m\)/],
            ['nested aliased math inside range', 'let v = 0.4\nlet s = sin(cos(v))\nreturn map(0.5, vec2(s, 1), vec2(0, 1))', /vec2\(s, 1\)/],
            ['deeper aliased vec2 range', 'let v = 0.4\nlet r = vec2(abs(sin(v)), 1)\nreturn map(0.5, r, vec2(0, 1))', /map\(0\.5, r,/],
            ['aliased map direct', 'let v = 0.4\nlet m = map(0.5, vec2(sin(v), 1), vec2(0, 1))\nreturn m', /return m/],
            ['aliased map inline', 'let v = 0.4\nlet m = map(0.5, vec2(sin(v), 1), vec2(0, 1))\nreturn { c: m }', /c: m/],
            ['non-finite map input inline', 'let a = 1 / 0\nlet v = 0.4\nreturn { c: map(a, vec2(sin(v), 1), vec2(0, 1)) }', /sin\(v\)/]
        ]

        for (const [label, body, pattern] of excluded) {
            const compiled = compile(`search synth\n${body}\nrender(o0)`)
            assert.deepEqual(compiled.diagnostics, [], label)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, `expected exclusion for ${label}, got:\n${saved}`)
        }
    })
})

describe('range signals paired with a scalar map input', () => {
    for (const [label, wrap] of [['direct', expr => expr], ['inline', expr => '{c: ' + expr + '}']]) {
        const build = text => {
            const result = compile(text)
            assert.deepEqual(result.diagnostics, [])
            return result
        }
        const program = body => build('search synth\nlet x = 0.8\nlet v = 0.4\nlet u = 2\n' + body + '\nrender(o0)')
        for (const [expr, range, slot] of [
            ['map(x, vec2(sin(/* value */ v), 1), vec2(0, 10))', 1, 0],
            ['map(x, vec2(0, 1), vec2(0, snoise(/* value */ v)))', 2, 1]
        ]) {
            for (const [name, body] of [
                ['compiled', 'RETURN'], ['branch', 'if (true) { RETURN }'], ['active', 'maybe(1) { RETURN }'],
                ['skipped', 'maybe(0) { RETURN }'], ['skipped part', 'part p { if (true) { RETURN } }\nmaybe(0) { use(p) }']
            ]) {
                it('retains ' + label + ' ' + expr + ' in ' + name + ' returns', () => {
                    const compiled = program(body.replace('RETURN', 'return ' + wrap(expr)))
                    const read = text => {
                        const args = readMapCall(text, label === 'inline' ? 'c' : null).args
                        const input = args[range].args[slot].args[0]
                        assert.equal(input.type, 'Number')
                        return [args[0].value, input.value]
                    }
                    assert.deepEqual(read(unparse(compiled).replace('v = 0.4', 'v = 0.9')), [0.8, 0.9])
                    const saved = unparse({ ...compiled, vars: [] })
                    assert.deepEqual(read(saved), [0.8, 0.4])
                    assert.equal(saved.split('/* value */').length, 2)
                    const partial = unparse({ ...compiled, vars: compiled.vars.filter(v => v.name === 'x') })
                    assert.deepEqual(read(partial.replace('x = 0.8', 'x = 0.6')), [0.6, 0.4])
                    const reopened = build(saved)
                    assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                    assert.equal(unparse(reopened), saved)
                })
            }
        }

        it('keeps local and disputed arguments in ' + label + ' range signals', () => {
            const stmt = 'return ' + wrap('map(x, vec2(pow(v, u), 1), vec2(0, snoise(v, u)))')
            const compiled = program(stmt)
            const detached = unparse({ ...stripSources(compiled), vars: [] })
            assert.match(detached, /map\(0\.8, vec2\(pow\(0\.4, 2\), 1\), vec2\(0, snoise\(0\.4, 2\)\)\)/)
            const save = body => unparse({ ...program(body), vars: [] })
            assert.match(save('if (true) { let v = 0.9\n' + stmt + ' }'), /pow\(v, 2\).*snoise\(v, 2\)/)
            const part = 'part p { if (true) { ' + stmt + ' } }\nmaybe(0) { use(p, _id: "first") }\n'
            const shared = decl => save(part + 'let ' + decl + '\nuse(p, _id: "last")')
            assert.match(shared('x = 0.1'), /map\(x, vec2\(pow\(0\.4, 2\), 1\), vec2\(0, snoise\(0\.4, 2\)\)\)/)
            assert.match(shared('v = 0.3'), /map\(0\.8, vec2\(pow\(v, 2\), 1\), vec2\(0, snoise\(v, 2\)\)\)/)
            assert.match(shared('u = 8'), /map\(0\.8, vec2\(pow\(0\.4, u\), 1\), vec2\(0, snoise\(0\.4, u\)\)\)/)
        })
    }
})

describe('whole vec2 bindings opposite scalar range components', () => {
    for (const [label, wrap] of [['direct', expr => expr], ['inline', expr => '{c: ' + expr + '}']]) {
        const program = (body, bounds = 'vec2(0, 1)') => {
            const result = compile('search synth\nlet u = 0\nlet bounds = ' + bounds + '\nlet v = 0.4\n' + body + '\nrender(o0)')
            assert.deepEqual(result.diagnostics, [])
            return result
        }
        const read = source => readMapCall(source, label === 'inline' ? 'c' : null).args.slice(1).map(range => {
            assert.equal(range.type, 'Call')
            assert.equal(range.name, 'vec2')
            return range.args.map(arg => {
                assert.equal(arg.type, 'Number')
                return arg.value
            })
        })
        for (const [position, expr, expected] of [
            ['from', 'map(0.5, /* bounds */ bounds, vec2(0, /* value */ v))', (a, b) => [[0, a], [0, b]]],
            ['to', 'map(0.5, vec2(/* value */ v, 1), /* bounds */ bounds)', (a, b) => [[b, 1], [0, a]]]
        ]) {
            for (const [name, body] of [
                ['compiled', 'RETURN'], ['branch', 'if (true) { RETURN }'], ['active', 'maybe(1) { RETURN }'],
                ['skipped', 'maybe(0) { RETURN }'], ['skipped part', 'part p { if (true) { RETURN } }\nmaybe(0) { use(p) }']
            ]) {
                it('preserves ' + label + ' ' + position + ' bindings in ' + name + ' returns', () => {
                    const compiled = program(body.replace('RETURN', 'return ' + wrap(expr)))
                    const save = key => unparse({ ...compiled, vars: compiled.vars.filter(v => v.name === key) })
                    const edit = text => text.replace('bounds = vec2(0, 1)', 'bounds = vec2(0, 3)').replace('v = 0.4', 'v = 0.2')
                    assert.deepEqual(read(edit(unparse(compiled))), expected(3, 0.2))
                    assert.deepEqual(read(edit(save('v'))), expected(1, 0.2))
                    assert.deepEqual(read(edit(save('bounds'))), expected(3, 0.4))
                    const saved = save()
                    assert.deepEqual(read(saved), expected(1, 0.4))
                    for (const marker of ['/* bounds */', '/* value */']) assert.equal(saved.split(marker).length, 2)
                    const reopened = compile(saved)
                    assert.deepEqual(reopened.diagnostics, [])
                    assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                    assert.equal(unparse(reopened), saved)
                })
            }
        }

        it('keeps local and disputed ' + label + ' ranges editable', () => {
            const stmt = 'return ' + wrap('map(0.5, bounds, vec2(0, v))')
            const save = body => unparse({ ...program(body), vars: [] })
            const compiled = program(stmt)
            assert.deepEqual(read(unparse({ ...stripSources(compiled), vars: [] })), [[0, 1], [0, 0.4]])
            assert.match(save('if (true) { let v = 0.8\n' + stmt + ' }'), /map\(0\.5, vec2\(0, 1\), vec2\(0, v\)\)/)
            assert.match(save('if (true) { let bounds = vec2(1, 2)\n' + stmt + ' }'), /map\(0\.5, bounds, vec2\(0, 0\.4\)\)/)
            const part = 'part p { if (true) { ' + stmt + ' } }\nmaybe(0) { use(p, _id: "first") }\n'
            const shared = decl => save(part + 'let ' + decl + '\nuse(p, _id: "last")')
            assert.match(shared('bounds = vec2(0, 1)'), /map\(0\.5, vec2\(0, 1\), vec2\(0, 0\.4\)\)/)
            assert.match(shared('bounds = vec2(0, 3)'), /map\(0\.5, bounds, vec2\(0, 0\.4\)\)/)
            assert.match(shared('v = 0.2'), /map\(0\.5, vec2\(0, 1\), vec2\(0, v\)\)/)
            const middle = 'let bounds = vec2(0, 3)\nuse(p, _id: "middle")\n'
            const last = 'let bounds = vec2(0, 1)\nuse(p, _id: "last")'
            assert.match(save(part + middle + last), /map\(0\.5, bounds, vec2\(0, 0\.4\)\)/)
        })

        it('preserves unsupported ' + label + ' map shapes with a whole range', () => {
            for (const [bounds, expr] of [
                ['vec2(abs(sin(u)), 1)', 'map(0.5, bounds, vec2(0, v))'],
                ['vec2(0, 1 / 0)', 'map(0.5, vec2(v, 1), bounds)'],
                ['vec2(0, 1)', 'map(0.5, bounds, vec2(0, sin(cos(v))))'],
                ['vec2(0, 1)', 'map(0.5, bounds, vec2(x: 0, y: v))'],
                ['vec2(0, 1)', 'map(0.5, bounds, vec2(v))'],
                ['vec2(0, 1)', 'map(0.5, bounds, vec2(v, 1), true)']
            ]) {
                const compiled = program('return ' + wrap(expr), bounds)
                assert.ok(unparse({ ...compiled, vars: [] }).includes(expr), expr)
            }
        })
    }
})

describe('whole map ranges paired with positional signals on the opposite side', () => {
    for (const [label, key] of [['direct', null], ['inline', 'c']]) {
        const program = body => {
            const result = compile('search synth\nlet x = 0.8\nlet bounds = vec2(0, 1)\nlet v = 0.4\n' + body + '\nrender(o0)')
            assert.deepEqual(result.diagnostics, [])
            return result
        }
        for (const [position, range, slot, signal] of [['from', 2, 1, 'sin'], ['to', 1, 0, 'snoise']]) {
            const statement = input => {
                const args = range === 2 ? 'bounds, vec2(0, sin(/* value */ v))' : 'vec2(snoise(/* value */ v), 1), bounds'
                const call = 'map(' + input + ', ' + args + ')'
                return 'return ' + (key ? '{c: ' + call + '}' : call)
            }
            const read = source => {
                const args = readMapCall(source, key).args
                const whole = args[3 - range]
                assert.equal(whole.type, 'Call')
                assert.equal(whole.name, 'vec2')
                const nested = args[range].args[slot]
                assert.equal(nested.name, signal)
                assert.equal(nested.args[0].type, 'Number')
                return [args[0].value, ...whole.args.map(arg => arg.value), nested.args[0].value]
            }
            for (const input of ['0.5', 'x']) {
                const stmt = statement(input)
                for (const [name, body] of [
                    ['compiled', 'RETURN'], ['branch', 'if (true) { RETURN }'], ['active', 'maybe(1) { RETURN }'],
                    ['skipped', 'maybe(0) { RETURN }'], ['skipped part', 'part p { if (true) { RETURN } }\nmaybe(0) { use(p) }']
                ]) {
                    it('retains ' + label + ' ' + position + ' with ' + input + ' in ' + name + ' returns', () => {
                        const compiled = program(body.replace('RETURN', stmt))
                        const save = name => unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === name) })
                        const edit = text => text.replace('bounds = vec2(0, 1)', 'bounds = vec2(0, 3)')
                            .replace('x = 0.8', 'x = 0.6').replace('v = 0.4', 'v = 0.2')
                        const x = input === 'x' ? 0.8 : 0.5
                        assert.deepEqual(read(edit(unparse(compiled))), [input === 'x' ? 0.6 : 0.5, 0, 3, 0.2])
                        assert.deepEqual(read(edit(save('bounds'))), [x, 0, 3, 0.4])
                        assert.deepEqual(read(edit(save('v'))), [x, 0, 1, 0.2])
                        const saved = save()
                        assert.deepEqual(read(saved), [x, 0, 1, 0.4])
                        assert.equal(saved.split('/* value */').length, 2)
                        const reopened = compile(saved)
                        assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                        assert.equal(unparse(reopened), saved)
                    })
                }
            }
        }

        it('preserves only disputed or local names in ' + label + ' mixed ranges', () => {
            const stmt = 'return ' + (key ? '{c: ' : '') + 'map(x, bounds, vec2(0, pow(v, 2)))' + (key ? '}' : '')
            const compiled = program(stmt)
            const save = body => unparse({ ...program(body), vars: [] })
            const detached = unparse({ ...stripSources(compiled), vars: [] })
            assert.match(detached, /map\(0\.8, vec2\(0, 1\), vec2\(0, pow\(0\.4, 2\)\)\)/)
            assert.match(save('if (true) { let v = 0.9\n' + stmt + ' }'), /map\(0\.8, vec2\(0, 1\), vec2\(0, pow\(v, 2\)\)\)/)
            const part = 'part p { if (true) { ' + stmt + ' } }\nmaybe(0) { use(p, _id: "first") }\n'
            const shared = decl => save(part + 'let ' + decl + '\nuse(p, _id: "last")')
            assert.match(shared('x = 0.3'), /map\(x, vec2\(0, 1\), vec2\(0, pow\(0\.4, 2\)\)\)/)
            assert.match(shared('v = 0.3'), /map\(0\.8, vec2\(0, 1\), vec2\(0, pow\(v, 2\)\)\)/)
            assert.match(shared('bounds = vec2(0, 3)'), /map\(0\.8, bounds, vec2\(0, pow\(0\.4, 2\)\)\)/)
        })

        it('preserves unsupported ' + label + ' signals opposite a whole range', () => {
            for (const call of ['sin(cos(v))', 'sin(x: v)', 'sin(v, 2)', 'snoise(x: v)', 'snoise(sin(v))', 'pow(v, 1 / 0)']) {
                const expr = 'map(0.5, bounds, vec2(0, ' + call + '))'
                const compiled = program('return ' + (key ? '{c: ' + expr + '}' : expr))
                assert.ok(unparse({ ...compiled, vars: [] }).includes(expr), expr)
            }
        })
    }
})

describe('scalar inputs with a named range built from scalar bindings', () => {
    for (const [label, key] of [['direct', null], ['inline', 'c']]) {
        const program = body => {
            const result = compile('search synth\nlet x = 0.8\nlet v = 0.4\nlet span = vec2(v, 1)\n' + body + '\nrender(o0)')
            assert.deepEqual(result.diagnostics, [])
            return result
        }
        for (const [side, expr, slot] of [
            ['from', 'map(x, /* span */ span, vec2(0, 10))', 1],
            ['to', 'map(x, vec2(0, 10), /* span */ span)', 2]
        ]) {
            const stmt = 'return ' + (key ? '{c: ' + expr + '}' : expr)
            const read = src => {
                const args = readMapCall(src, key).args
                assert.equal(args[slot].type, 'Call')
                assert.equal(args[slot].name, 'vec2')
                assert.equal(args[slot].args[0].type, 'Number')
                return [args[0].value, ...args[slot].args.map(arg => arg.value)]
            }
            for (const [name, body] of [
                ['compiled', 'RETURN'], ['branch', 'if (true) { RETURN }'], ['active', 'maybe(1) { RETURN }'],
                ['skipped', 'maybe(0) { RETURN }'], ['skipped part', 'part p { if (true) { RETURN } }\nmaybe(0) { use(p) }']
            ]) {
                it('retains ' + label + ' ' + side + ' values in ' + name + ' returns', () => {
                    const compiled = program(body.replace('RETURN', stmt))
                    const save = (...keys) => unparse({ ...compiled, vars: compiled.vars.filter(item => keys.includes(item.name)) })
                    const edit = text => text.replace('x = 0.8', 'x = 0.6').replace('v = 0.4', 'v = 0.2')
                    assert.deepEqual(read(edit(unparse(compiled))), [0.6, 0.2, 1])
                    const detached = save()
                    assert.deepEqual(read(detached), [0.8, 0.4, 1])
                    assert.equal(detached.split('/* span */').length, 2)
                    assert.deepEqual(read(edit(save('x'))), [0.6, 0.4, 1])
                    assert.deepEqual(read(edit(save('v'))), [0.8, 0.2, 1])
                    assert.deepEqual(read(edit(save('v', 'span'))), [0.8, 0.2, 1])
                    const reopened = compile(detached)
                    assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                    assert.equal(unparse(reopened), detached)
                })
            }
            it('restores ' + label + ' ' + side + ' values from the plan', () => {
                const compiled = stripSources(program(stmt))
                assert.deepEqual(read(unparse({ ...compiled, vars: [] })), [0.8, 0.4, 1])
            })
        }

        it('preserves visible, shadowed and shared ' + label + ' range components', () => {
            const stmt = 'return ' + (key ? '{c: ' : '') + 'map(x, span, vec2(0, 10))' + (key ? '}' : '')
            const save = body => unparse({ ...program(body), vars: [] })
            const local = program('if (true) { let v = 0.2\n' + stmt + ' }')
            const shadowed = unparse({ ...local, vars: local.vars.filter(item => item.name === 'v') })
            assert.equal(readMapCall(shadowed, key).args[1].args[0].value, 0.4)
            const visible = unparse({ ...program(stmt), vars: [] }, {}, { visibleLets: ['v'] })
            assert.match(visible, /map\(0\.8, vec2\(v, 1\), vec2\(0, 10\)\)/)
            const part = 'part p { if (true) { ' + stmt + ' } }\nmaybe(0) { use(p, _id: "first") }\n'
            const shared = decl => save(part + 'let ' + decl + '\nuse(p, _id: "last")')
            assert.match(shared('x = 0.3'), /map\(x, vec2\(0\.4, 1\), vec2\(0, 10\)\)/)
            assert.match(shared('span = vec2(v, 1)'), /map\(0\.8, vec2\(0\.4, 1\), vec2\(0, 10\)\)/)
            assert.match(shared('span = vec2(v, 2)'), /map\(0\.8, span, vec2\(0, 10\)\)/)
        })

        it('keeps invalid or unsupported ' + label + ' range bindings', () => {
            const expr = 'map(x, span, vec2(0, 10))'
            const stmt = 'return ' + (key ? '{c: ' + expr + '}' : expr)
            for (const vector of ['vec2(v)', 'vec3(v, 1, 2)', 'vec2(v, 1 / 0)', 'vec2(abs(sin(v)), 1)', 'vec2(x: v, y: 1)']) {
                const compiled = compile('search synth\nlet x = 0.8\nlet v = 0.4\nlet span = ' + vector + '\n' + stmt + '\nrender(o0)')
                assert.deepEqual(compiled.diagnostics, [], vector)
                assert.match(unparse({ ...compiled, vars: [] }), /, span, vec2\(0, 10\)/, vector)
            }
        })
    }
})

describe('two named literal ranges with scalar and signal map inputs', () => {
    for (const [label, key] of [['direct', null], ['inline', 'c']]) {
        const statement = expr => 'return ' + (key ? '{c: ' + expr + '}' : expr)
        const program = body => {
            const compiled = compile('search synth\nlet x = 0.8\nlet a = vec2(0, 1)\nlet b = vec2(2, 10)\n' + body + '\nrender(o0)')
            assert.deepEqual(compiled.diagnostics, [])
            return compiled
        }
        for (const input of ['x', 'sin(x)', 'snoise(x)']) {
            const read = text => {
                const [x, from, to] = readMapCall(text, key).args
                assert.equal(from.type, 'Call')
                assert.equal(to.type, 'Call')
                assert.equal(from.name, 'vec2')
                assert.equal(to.name, 'vec2')
                if (input !== 'x') assert.equal(x.name, input.split('(')[0])
                return [(x.args?.[0] ?? x).value, ...from.args.map(a => a.value), ...to.args.map(a => a.value)]
            }
            const stmt = statement('map(' + input + ', /* from */ a, /* to */ b)')
            for (const [name, body] of [
                ['compiled', 'RETURN'], ['branch', 'if (true) { RETURN }'], ['active', 'maybe(1) { RETURN }'],
                ['skipped', 'maybe(0) { RETURN }'], ['skipped part', 'part p { if (true) { RETURN } }\nmaybe(0) { use(p) }']
            ]) {
                it('preserves ' + label + ' ' + input + ' with two ranges in ' + name + ' returns', () => {
                    const compiled = program(body.replace('RETURN', stmt))
                    const save = (...names) => unparse({ ...compiled, vars: compiled.vars.filter(item => names.includes(item.name)) })
                    const edit = text => text.replace('x = 0.8', 'x = 0.6').replace('a = vec2(0, 1)', 'a = vec2(0, 3)')
                        .replace('b = vec2(2, 10)', 'b = vec2(4, 10)')
                    assert.deepEqual(read(edit(unparse(compiled))), [0.6, 0, 3, 4, 10])
                    const saved = save()
                    assert.deepEqual(read(saved), [0.8, 0, 1, 2, 10])
                    assert.deepEqual(read(edit(save('x', 'a'))), [0.6, 0, 3, 2, 10])
                    assert.deepEqual(read(edit(save('b'))), [0.8, 0, 1, 4, 10])
                    for (const marker of ['/* from */', '/* to */']) assert.equal(saved.split(marker).length, 2)
                    const reopened = compile(saved)
                    assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                    assert.equal(unparse(reopened), saved)
                })
            }
            it('retains agreeing values across ' + label + ' uses with ' + input, () => {
                const call = statement('map(' + input + ', a, b)')
                const part = 'part p { if (true) { ' + call + ' } }\nmaybe(0) { use(p, _id: "first") }\n'
                const shared = decl => unparse({ ...program(part + decl + '\nuse(p, _id: "last")'), vars: [] })
                assert.match(shared('let a = vec2(0, 2)'), /, a, vec2\(2, 10\)\)/)
                assert.match(shared('let b = vec2(1, 2)'), /, vec2\(0, 1\), b\)/)
                assert.match(shared('let x = 0.3'), /x\)?, vec2\(0, 1\), vec2\(2, 10\)\)/)
                const conflict = shared('let a = vec2(0, 2)\nlet b = vec2(1, 3)')
                assert.match(conflict, /0\.8\)?, a, b\)/)
                const local = program('if (true) { let a = vec2(0, 7)\n' + call + ' }')
                assert.deepEqual(read(unparse({ ...local, vars: [] })), [0.8, 0, 7, 2, 10])
            })

            it('keeps repeated ' + label + ' ranges editable for ' + input, () => {
                const compiled = program(statement('map(' + input + ', a, a)'))
                for (const plan of [compiled, stripSources(compiled)]) {
                    assert.deepEqual(read(unparse({ ...plan, vars: [] })), [0.8, 0, 1, 0, 1])
                    const saved = unparse({ ...plan, vars: plan.vars.filter(item => item.name === 'a') })
                    assert.deepEqual(read(saved.replace('a = vec2(0, 1)', 'a = vec2(0, 5)')), [0.8, 0, 5, 0, 5])
                }
            })
        }
    }
})

describe('named map ranges sharing scalar bindings', () => {
    for (const [label, key] of [['direct', null], ['inline', 'c']]) {
        for (const input of ['x', 'sin(x)', 'snoise(x)']) {
            const expr = 'map(' + input + ', /* from */ a, /* to */ b)'
            const stmt = 'return ' + (key ? '{c: ' + expr + '}' : expr)
            const program = body => {
                const compiled = compile('search synth\nlet x = 0.8\nlet v = 0.4\nlet a = vec2(v, 1)\nlet b = vec2(2, v)\n' + body + '\nrender(o0)')
                assert.deepEqual(compiled.diagnostics, [])
                return compiled
            }
            const read = text => {
                const [x, a, b] = readMapCall(text, key).args
                for (const range of [a, b]) {
                    assert.equal(range.type, 'Call')
                    assert.equal(range.name, 'vec2')
                }
                if (input !== 'x') assert.equal(x.name, input.split('(')[0])
                return [(x.args?.[0] ?? x).value, ...a.args.map(arg => arg.value), ...b.args.map(arg => arg.value)]
            }
            for (const [name, body] of [
                ['active', stmt], ['branch', 'if (true) { ' + stmt + ' }'],
                ['skipped', 'maybe(0) { ' + stmt + ' }'], ['skipped part', 'part p { if (true) { ' + stmt + ' } }\nmaybe(0) { use(p) }']
            ]) {
                it('recovers ' + label + ' ' + input + ' in ' + name + ' returns', () => {
                    const compiled = program(body)
                    const save = (...vars) => unparse({ ...compiled, vars: compiled.vars.filter(item => vars.includes(item.name)) })
                    const edit = text => text.replace('x = 0.8', 'x = 0.6').replace('v = 0.4', 'v = 0.9')
                        .replace('a = vec2(v, 1)', 'a = vec2(v, 3)').replace('b = vec2(2, v)', 'b = vec2(4, v)')
                    assert.deepEqual(read(edit(unparse(compiled))), [0.6, 0.9, 3, 4, 0.9])
                    const saved = save()
                    assert.deepEqual(read(saved), [0.8, 0.4, 1, 2, 0.4])
                    assert.deepEqual(read(edit(save('v', 'a'))), [0.8, 0.9, 3, 2, 0.9])
                    assert.deepEqual(read(edit(save('x', 'v', 'b'))), [0.6, 0.9, 1, 4, 0.9])
                    assert.deepEqual(read(edit(save('v'))), [0.8, 0.9, 1, 2, 0.9])
                    for (const marker of ['/* from */', '/* to */']) assert.equal(saved.split(marker).length, 2)
                    const reopened = compile(saved)
                    assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                    assert.equal(unparse(reopened), saved)
                })
            }
            const call = stmt.replace('/* from */ ', '').replace('/* to */ ', '')
            it('preserves shared and local scalar ranges for ' + label + ' ' + input, () => {
                const part = 'part p { if (true) { ' + call + ' } }\nmaybe(0) { use(p, _id: "first") }\n'
                const shared = decl => unparse({ ...program(part + decl + '\nuse(p, _id: "second")\nuse(p, _id: "last")'), vars: [] })
                assert.deepEqual(read(shared('')), [0.8, 0.4, 1, 2, 0.4])
                assert.match(shared('let v = 0.9\nlet a = vec2(v, 1)'), /, a, vec2\(2, 0\.4\)\)/)
                assert.match(shared('let v = 0.9\nlet b = vec2(2, v)'), /, vec2\(0\.4, 1\), b\)/)
                assert.match(shared('let x = 0.3'), /x\)?, vec2\(0\.4, 1\), vec2\(2, 0\.4\)\)/)
                assert.match(shared('let v = 0.9\nlet a = vec2(v, 1)\nlet b = vec2(2, v)'), /0\.8\)?, a, b\)/)
                const local = program('if (true) { let v = 0.9\n' + call + ' }')
                const saved = unparse({ ...local, vars: local.vars.filter(item => item.name === 'v') })
                assert.deepEqual(read(saved), [0.8, 0.4, 1, 2, 0.4])
            })
            it('keeps repeated and invalid range bindings distinct for ' + label + ' ' + input, () => {
                const repeated = program(call.replace(', a, b)', ', a, a)'))
                assert.deepEqual(read(unparse({ ...stripSources(repeated), vars: [] })), [0.8, 0.4, 1, 0.4, 1])
                for (const invalid of ['vec2(v)', 'vec2(v, 1 / 0)', 'vec2(x: v, y: 1)', 'vec3(v, 1, 2)']) {
                    const compiled = program('let b = ' + invalid + '\n' + call)
                    assert.match(unparse({ ...compiled, vars: [] }), /, a, b\)/)
                }
            })
        }
    }
})

describe('positional math and noise in paired map range aliases', () => {
    for (const [label, key] of [['direct', null], ['inline', 'c']]) {
        for (const input of ['0.5', 'x', 'sin(x)', 'snoise(x)']) {
            const statement = expr => 'return ' + (key ? '{c: ' + expr + '}' : expr)
            const program = (body, from, to) => {
                const compiled = compile('search synth\nlet x = 0.8\nlet v = 0.4\nlet a = vec2(' + from + ', 1)\nlet b = vec2(2, ' + to + ')\n' + body + '\nrender(o0)')
                assert.deepEqual(compiled.diagnostics, [])
                return compiled
            }
            const call = statement('map(' + input + ', a, b)')
            const stmt = statement('map(' + input + ', /* from */ a, /* to */ b)')
            for (const [from, to] of [['sin(v)', '10'], ['0', 'snoise(v)'], ['sin(v)', 'snoise(v)'], ['sin(v)', 'v'], ['snoise(v)', 'v'], ['snoise(v)', '10']]) {
                const read = text => {
                    const [x, a, b] = readMapCall(text, key).args
                    for (const range of [a, b]) {
                        assert.equal(range.type, 'Call')
                        assert.equal(range.name, 'vec2')
                    }
                    if (input.includes('(')) assert.equal(x.name, input.split('(')[0])
                    if (from !== '0') assert.equal(a.args[0].name, from.split('(')[0])
                    if (to === 'snoise(v)') assert.equal(b.args[1].name, 'snoise')
                    const value = arg => (arg.args?.[0] ?? arg).value
                    return [value(x), ...a.args.map(value), ...b.args.map(value)]
                }
                const values = (x, v) => [input === '0.5' ? 0.5 : x, from === '0' ? 0 : v, 1, 2, to === '10' ? 10 : v]
                it('restores ' + label + ' ' + input + ' across ' + from + ' and ' + to, () => {
                    for (const body of [stmt, 'maybe(0) { ' + stmt + ' }', 'part p { if (true) { ' + stmt + ' } }\nmaybe(0) { use(p) }']) {
                        const compiled = program(body, from, to)
                        const save = (...names) => unparse({ ...compiled, vars: compiled.vars.filter(item => names.includes(item.name)) })
                        const edit = text => text.replace('v = 0.4', 'v = 0.9').replace('x = 0.8', 'x = 0.7')
                        assert.deepEqual(read(edit(unparse(compiled))), values(0.7, 0.9))
                        const saved = save()
                        assert.deepEqual(read(saved), values(0.8, 0.4))
                        assert.deepEqual(read(edit(save('x', 'v', 'a'))), values(0.7, 0.9))
                        assert.deepEqual(read(edit(save('v', 'b'))), values(0.8, 0.9))
                        for (const marker of ['/* from */', '/* to */']) assert.equal(saved.split(marker).length, 2)
                        const reopened = compile(saved)
                        assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                        assert.equal(unparse(reopened), saved)
                    }
                    const stripped = stripSources(program(stmt, from, to))
                    assert.deepEqual(read(unparse({ ...stripped, vars: [] })), values(0.8, 0.4))
                })
            }
            it('keeps each visible range name editable with ' + label + ' ' + input, () => {
                const compiled = program(call, 'sin(v)', 'snoise(v)')
                const save = (...names) => unparse({ ...compiled, vars: compiled.vars.filter(item => names.includes(item.name)) })
                assert.match(unparse(compiled), /, a, b\)/)
                assert.match(save('v', 'a'), /, a, vec2\(2, snoise\(v\)\)\)/)
                assert.match(save('v', 'b'), /, vec2\(sin\(v\), 1\), b\)/)
                const binary = program(call, 'max(0, v)', 'snoise(v)')
                assert.match(unparse({ ...binary, vars: [] }), /, vec2\(max\(0, 0\.4\), 1\), vec2\(2, snoise\(0\.4\)\)\)/)
            })
            it('keeps ' + label + ' ' + input + ' signal ranges independent across uses', () => {
                const pair = body => program(body, 'sin(v)', 'snoise(v)')
                const part = 'part p { if (true) { ' + call + ' } }\nmaybe(0) { use(p, _id: "first") }\n'
                const shared = decl => unparse({ ...pair(part + decl + '\nuse(p, _id: "last")'), vars: [] })
                assert.match(shared(''), /, vec2\(sin\(0\.4\), 1\), vec2\(2, snoise\(0\.4\)\)\)/)
                assert.match(shared('let a = vec2(sin(0.2), 1)'), /, a, vec2\(2, snoise\(0\.4\)\)\)/)
                assert.match(shared('let b = vec2(2, snoise(0.3))'), /, vec2\(sin\(0\.4\), 1\), b\)/)
                const shadow = pair('if (true) { let v = 0.9\n' + call + ' }')
                const saved = unparse({ ...shadow, vars: shadow.vars.filter(item => item.name === 'v') })
                assert.match(saved, /, vec2\(sin\(0\.4\), 1\), vec2\(2, snoise\(0\.4\)\)\)/)
                const repeated = pair(statement('map(' + input + ', a, a)'))
                assert.match(unparse({ ...repeated, vars: [] }), /, vec2\(sin\(0\.4\), 1\), vec2\(sin\(0\.4\), 1\)\)/)
                for (const invalid of ['snoise(x: v)', 'cos(sin(v))', 'sin(1 / 0)', 'midi(channel: 3)']) {
                    assert.match(unparse({ ...program(call, 'sin(v)', invalid), vars: [] }), /, a, b\)/)
                }
            })
        }
    }
})

describe('signal input aliases and inline scalar map ranges', () => {
    for (const [label, key] of [['direct', null], ['inline', 'c']]) {
        const statement = expr => 'return ' + (key ? '{c: ' + expr + '}' : expr)
        for (const fn of ['sin', 'snoise']) {
            const program = body => {
                const compiled = compile('search synth\nlet x = 0.8\nlet v = 0.4\nlet w = ' + fn + '(x)\n' + body + '\nrender(o0)')
                assert.deepEqual(compiled.diagnostics, [])
                return compiled
            }
            const read = text => {
                const [input, from, to] = readMapCall(text, key).args
                assert.equal(input.type, 'Call')
                assert.equal(input.name, fn)
                return [input.args[0].value, ...from.args.map(a => a.value), ...to.args.map(a => a.value)]
            }
            for (const [from, to] of [['v', '10'], ['0', 'v'], ['v', 'v']]) {
                const stmt = statement('map(/* input */ w, vec2(/* lower */ ' + from + ', 1), vec2(2, /* upper */ ' + to + '))')
                const values = (x, v) => [x, from === 'v' ? v : 0, 1, 2, to === 'v' ? v : 10]
                for (const [name, body] of [
                    ['active', stmt], ['branch', 'if (true) { ' + stmt + ' }'],
                    ['skipped', 'maybe(0) { ' + stmt + ' }'], ['skipped part', 'part p { if (true) { ' + stmt + ' } }\nmaybe(0) { use(p) }']
                ]) {
                    it('keeps ' + label + ' ' + fn + ' with ' + from + ' and ' + to + ' in ' + name + ' returns', () => {
                        const compiled = program(body)
                        const save = (...names) => unparse({ ...compiled, vars: compiled.vars.filter(item => names.includes(item.name)) })
                        const edit = text => text.replace('x = 0.8', 'x = 0.6').replace('v = 0.4', 'v = 0.9')
                        const live = unparse(compiled)
                        assert.match(live, /\/\* input \*\/\s*w,/)
                        assert.deepEqual(read(edit(live)), values(0.6, 0.9))
                        const saved = save()
                        assert.deepEqual(read(saved), values(0.8, 0.4))
                        assert.deepEqual(read(edit(save('v'))), values(0.8, 0.9))
                        assert.deepEqual(read(edit(save('x'))), values(0.6, 0.4))
                        assert.deepEqual(read(edit(save('x', 'w'))), values(0.6, 0.4))
                        for (const marker of ['/* input */', '/* lower */', '/* upper */']) assert.equal(saved.split(marker).length, 2)
                        const reopened = compile(saved)
                        assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                        assert.equal(unparse(reopened), saved)
                        if (name === 'active') assert.deepEqual(read(unparse({ ...stripSources(compiled), vars: [] })), values(0.8, 0.4))
                    })
                }
            }
            const call = statement('map(w, vec2(v, 1), vec2(2, v))')
            it('keeps ' + label + ' ' + fn + ' input and range conflicts independent', () => {
                const part = 'part p { if (true) { ' + call + ' } }\nmaybe(0) { use(p, _id: "first") }\n'
                const shared = decl => unparse({ ...program(part + decl + '\nuse(p, _id: "last")'), vars: [] })
                assert.deepEqual(read(shared('')), [0.8, 0.4, 1, 2, 0.4])
                assert.match(shared('let w = ' + fn + '(0.7)'), /map\(w, vec2\(0\.4, 1\), vec2\(2, 0\.4\)\)/)
                assert.ok(shared('let v = 0.3').includes('map(' + fn + '(0.8), vec2(v, 1), vec2(2, v))'))
            })
            it('avoids capture of ' + label + ' ' + fn + ' arguments by local declarations', () => {
                const shadow = program('if (true) { let x = 0.2\nlet v = 0.9\n' + call + ' }')
                const saved = unparse({ ...shadow, vars: shadow.vars.filter(item => item.name === 'x') })
                assert.deepEqual(read(saved), [0.8, 0.9, 1, 2, 0.9])
                const local = program('if (true) { let w = ' + fn + '(0.3)\n' + call + ' }')
                assert.deepEqual(read(unparse({ ...local, vars: [] })), [0.3, 0.4, 1, 2, 0.4])
            })
            it('excludes malformed ranges paired with ' + label + ' ' + fn + ' input aliases', () => {
                const sparse = program(call)
                const value = findReturnPlan(sparse).value
                delete (key ? value.properties[key] : value).args[1].args[1]
                assert.match(unparse({ ...sparse, vars: [] }), /map\(w, /)
                for (const range of ['vec2(v)', 'vec3(v, 1, 2)', 'vec2(x: v, y: 1)', 'vec2(v, 1 / 0)', 'vec2(v, midi(channel: 3))']) {
                    const compiled = program(statement('map(w, ' + range + ', vec2(2, v))'))
                    assert.match(unparse({ ...compiled, vars: [] }), /map\(w, /)
                }
            })
        }
    }
})

describe('signal input aliases and named scalar map ranges', () => {
    for (const [label, key] of [['direct', null], ['inline', 'c']]) {
        const statement = expr => 'return ' + (key ? '{c: ' + expr + '}' : expr)
        for (const fn of ['sin', 'snoise']) {
            const program = (body, from = 'v', to = 'v') => {
                const compiled = compile('search synth\nlet x = 0.8\nlet v = 0.4\nlet w = ' + fn + '(x)\nlet a = vec2('
                    + from + ', 1)\nlet b = vec2(2, ' + to + ')\n' + body + '\nrender(o0)')
                assert.deepEqual(compiled.diagnostics, [])
                return compiled
            }
            const read = text => {
                const [w, a, b] = readMapCall(text, key).args
                for (const arg of [w, a, b]) assert.equal(arg.type, 'Call')
                assert.deepEqual([w.name, a.name, b.name], [fn, 'vec2', 'vec2'])
                return [w.args[0].value, ...a.args.map(x => x.value), ...b.args.map(x => x.value)]
            }
            for (const [from, to, a, b] of [
                ['v', '10', 'a', 'b'], ['0', 'v', 'a', 'b'], ['v', 'v', 'a', 'b'],
                ['v', '10', 'a', 'vec2(2, 10)'], ['0', 'v', 'vec2(0, 1)', 'b']
            ]) {
                const stmt = statement('map(/* input */ w, /* from */ ' + a + ', /* to */ ' + b + ')')
                const values = (x, v) => [x, from === 'v' ? v : 0, 1, 2, to === 'v' ? v : 10]
                it('restores ' + label + ' ' + fn + ' with ' + a + ' and ' + b + ' using ' + from + ' and ' + to, () => {
                    for (const body of [stmt, 'maybe(0) { ' + stmt + ' }', 'part p { if (true) { ' + stmt + ' } }\nmaybe(0) { use(p) }']) {
                        const compiled = program(body, from, to)
                        const save = (...names) => unparse({ ...compiled, vars: compiled.vars.filter(item => names.includes(item.name)) })
                        const edit = text => text.replace('x = 0.8', 'x = 0.6').replace('v = 0.4', 'v = 0.9')
                        const live = unparse(compiled)
                        assert.match(live, /\/\* input \*\/\s*w,/)
                        assert.deepEqual(read(edit(live)), values(0.6, 0.9))
                        const saved = save()
                        assert.deepEqual(read(saved), values(0.8, 0.4))
                        assert.deepEqual(read(edit(save('v', 'a'))), values(0.8, 0.9))
                        assert.deepEqual(read(edit(save('x', 'v', 'b'))), values(0.6, 0.9))
                        assert.deepEqual(read(edit(save('x', 'w'))), values(0.6, 0.4))
                        for (const marker of ['/* input */', '/* from */', '/* to */']) assert.equal(saved.split(marker).length, 2)
                        const reopened = compile(saved)
                        assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                        assert.equal(unparse(reopened), saved)
                        if (body === stmt) assert.deepEqual(read(unparse({ ...stripSources(compiled), vars: [] })), values(0.8, 0.4))
                    }
                })
            }
            const call = statement('map(w, a, b)')
            it('keeps ' + label + ' ' + fn + ' bindings across locally shadowed and shared uses', () => {
                const local = program('if (true) { let x = 0.2\nlet v = 0.9\n' + call + ' }')
                const saved = unparse({ ...local, vars: local.vars.filter(item => item.name === 'x' || item.name === 'v') })
                assert.deepEqual(read(saved), [0.8, 0.4, 1, 2, 0.4])
                const part = 'part p { if (true) { ' + call + ' } }\nmaybe(0) { use(p, _id: "first") }\n'
                const shared = decl => unparse({ ...program(part + decl + '\nuse(p, _id: "last")'), vars: [] })
                assert.deepEqual(read(shared('')), [0.8, 0.4, 1, 2, 0.4])
                assert.match(shared('let w = ' + fn + '(0.7)'), /map\(w, vec2\(0\.4, 1\), vec2\(2, 0\.4\)\)/)
                assert.match(shared('let a = vec2(0, 2)'), /, a, vec2\(2, 0\.4\)\)/)
                assert.match(shared('let b = vec2(1, 2)'), /, vec2\(0\.4, 1\), b\)/)
            })
            it('preserves visible range names and rejects invalid ' + label + ' ' + fn + ' ranges', () => {
                const compiled = program(call)
                const save = (...names) => unparse({ ...compiled, vars: compiled.vars.filter(item => names.includes(item.name)) })
                assert.match(save('x', 'w', 'v', 'a'), /map\(w, a, vec2\(2, v\)\)/)
                assert.match(save('x', 'v', 'b'), /, vec2\(v, 1\), b\)/)
                const repeat = program(statement('map(w, a, a)'))
                assert.deepEqual(read(unparse({ ...repeat, vars: [] })), [0.8, 0.4, 1, 0.4, 1])
                for (const invalid of ['vec2(v)', 'vec2(v, 1 / 0)', 'vec2(x: v, y: 1)', 'vec3(v, 1, 2)']) {
                    const bad = program('let a = ' + invalid + '\n' + call)
                    assert.match(unparse({ ...bad, vars: [] }), /map\(w, a, b\)/)
                }
            })
        }
    }
})

describe('signal aliases inside positional map ranges', () => {
    const program = source => {
        const compiled = compile(source)
        assert.deepEqual(compiled.diagnostics, [])
        return compiled
    }
    for (const inline of [false, true]) {
        const readMap = text => readMapCall(text, inline ? 'c' : null)
        const shape = inline ? 'inline' : 'direct'
        const wrap = expr => 'return ' + (inline ? '{ c: ' + expr + ' }' : expr)
        const defs = 'search synth\nlet x = 0.8\nlet v = 0.4\nlet w = sin(v)\nlet u = snoise(1, v)\nlet a = vec2(w, 1)\nlet b = vec2(2, u)\nlet s = cos(x)\n'
        const build = body => program(defs + body + '\nrender(o0)')
        for (const input of ['0.8', 'x', 'cos(x)', 's']) {
            for (const ranges of ['vec2(w, 1), vec2(2, u)', 'a, vec2(2, u)', 'vec2(w, 1), b', 'a, b']) {
                const expr = wrap('map(' + input + ', /* keep */ ' + ranges + ')')
                it('restores ' + shape + ' input ' + input + ' with ' + ranges, () => {
                    const compiled = build(expr)
                    const live = unparse(compiled)
                    const partial = unparse({ ...compiled, vars: compiled.vars.filter(item => ['v', 'w', 'u'].includes(item.name)) })
                    const [, first, second] = readMap(partial.replace('v = 0.4', 'v = 0.6')).args
                    assert.equal(first.args[0].args[0].value, 0.6)
                    assert.equal(second.args[1].args[1].value, 0.6)
                    const saved = unparse({ ...compiled, vars: [] })
                    const [signal, from, to] = readMap(saved).args
                    assert.equal(signal.type === 'Call' ? signal.args[0].value : signal.value, 0.8)
                    assert.equal(from.args[0].name, 'sin')
                    assert.equal(from.args[0].args[0].value, 0.4)
                    assert.equal(to.args[1].name, 'snoise')
                    assert.deepEqual(to.args[1].args.map(arg => arg.value), [1, 0.4])
                    assert.equal(saved.split('/* keep */').length, 2)
                    assert.equal(unparse(program(saved)), saved)
                    assert.equal(unparse(compiled), live)
                })
            }
        }
        for (const ranges of ['vec2(w, 1), vec2(2, u)', 'a, b']) {
            const statement = wrap('map(x, ' + ranges + ')')
            const rule = /map\(0\.8, vec2\(sin\(0\.4\), 1\), vec2\(2, snoise\(1, 0\.4\)\)\)/
            it('preserves skipped, shadowed and source-free ' + shape + ' ranges ' + ranges, () => {
                const compiled = build(statement)
                const detached = { ...stripSources(compiled), ast: undefined, vars: [] }
                assert.match(unparse(detached), rule)
                const skipped = build('part p { if (true) { ' + statement + ' } }\nmaybe(0) { use(p) }')
                const saved = unparse({ ...skipped, vars: [] })
                assert.match(saved, rule)
                assert.deepEqual(program(saved).compileDecisions, skipped.compileDecisions)
                assert.equal(unparse(program(saved)), saved)
                const shadow = build('if (true) { let v = 0.9\n' + statement + ' }')
                assert.match(unparse({ ...shadow, vars: [] }), rule)
            })

            it('requires agreement across shared ' + shape + ' uses of ' + ranges, () => {
                const part = 'part p { if (true) { ' + statement + ' } }\nmaybe(0) { use(p, _id: "first") }\n'
                const save = update => unparse({ ...build(part + update + '\nuse(p, _id: "last")'), vars: [] })
                assert.match(save(''), rule)
                if (ranges === 'a, b') {
                    assert.match(save('let a = vec2(u, 1)'), /map\(0\.8, a, vec2\(2, snoise\(1, 0\.4\)\)\)/)
                } else {
                    assert.match(save('let w = cos(v)'), /map\(0\.8, vec2\(w, 1\), vec2\(2, snoise\(1, 0\.4\)\)\)/)
                }
            })
        }

        it('leaves malformed and unrelated ' + shape + ' range signals untouched', () => {
            for (const signal of ['sin(cos(v))', 'sin(x: v)', 'sin(v, 0)', 'snoise(1 / 0)', 'snoise(v, 0, 1, 2, 3)']) {
                const expr = wrap('map(0.5, vec2(w, 1), vec2(2, 10))')
                const compiled = build('let w = ' + signal + '\n' + expr)
                assert.match(unparse({ ...compiled, vars: [] }), /vec2\(w, 1\)/, signal)
            }
            const compiled = build(wrap('map(0.5, vec2(w, 1), vec2(2, 10))'))
            const result = findReturnPlan(compiled).value
            const call = inline ? result.properties.c : result
            call.args[1].args[0]._varRef = 'other'
            assert.match(unparse({ ...compiled, vars: [] }), /vec2\(w, 1\)/)
        })

        it('preserves visible ' + shape + ' range signal names and their child lets', () => {
            for (const ranges of ['vec2(w, 1), vec2(2, u)', 'a, b']) {
                const compiled = build(wrap('map(x, ' + ranges + ')'))
                const save = names => unparse({ ...compiled, vars: compiled.vars.filter(item => names.includes(item.name)) })
                assert.match(save(['v']), /map\(0\.8, vec2\(sin\(v\), 1\), vec2\(2, snoise\(1, v\)\)\)/)
                assert.match(save(['v', 'w', 'u']), /map\(0\.8, vec2\(w, 1\), vec2\(2, u\)\)/)
                const shadow = build('if (true) { let v = 0.9\n' + wrap('map(x, ' + ranges + ')') + ' }')
                assert.match(unparse({ ...shadow, vars: shadow.vars.filter(item => item.name === 'v') }),
                    /map\(0\.8, vec2\(sin\(0\.4\), 1\), vec2\(2, snoise\(1, 0\.4\)\)\)/)
            }
        })
        it('handles repeated ' + shape + ' aliases and both range orders', () => {
            for (const ranges of ['vec2(u, w), vec2(w, u)', 'low, high', 'low, vec2(w, u)', 'vec2(u, w), high']) {
                const body = 'let low = vec2(u, w)\nlet high = vec2(w, u)\n' + wrap('map(s, ' + ranges + ')')
                const compiled = build(body)
                const saved = unparse({ ...compiled, vars: [] })
                assert.match(saved, /map\(cos\(0\.8\), vec2\(snoise\(1, 0\.4\), sin\(0\.4\)\), vec2\(sin\(0\.4\), snoise\(1, 0\.4\)\)\)/)
                assert.equal(unparse(program(saved)), saved)
            }
        })
    }
})
