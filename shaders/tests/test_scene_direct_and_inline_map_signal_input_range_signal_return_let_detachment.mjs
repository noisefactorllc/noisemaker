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

describe('detached math and snoise arguments in map ranges alongside positional signal inputs', () => {
    const forms = [
        {
            label: 'direct cos(x) with from sin(v)',
            wrap: expr => `return /* root */ ${expr}`,
            propKey: null,
            expr: 'map(/* in */ cos(/* arg */ x), /* from */ vec2(/* fn */ sin(/* comp */ v), 1), /* to */ vec2(0, 10) /* end */)',
            inName: 'cos',
            rangeIndex: 1,
            componentIndex: 0,
            rangeFn: 'sin',
            rangeArgIndex: 0,
            expectPattern: /map\(\s*\/\* in \*\/\s*cos\(\s*\/\* arg \*\/\s*0\.8\s*\),\s*\/\* from \*\/\s*vec2\(\s*\/\* fn \*\/\s*sin\(\s*\/\* comp \*\/\s*0\.4\s*\),\s*1\s*\),\s*\/\* to \*\/\s*vec2\(0, 10\)\s*\/\* end \*\/\s*\)/
        },
        {
            label: 'direct snoise(x) with to snoise(v)',
            wrap: expr => `return /* root */ ${expr}`,
            propKey: null,
            expr: 'map(/* in */ snoise(/* arg */ x), /* from */ vec2(0, 1), /* to */ vec2(0, /* fn */ snoise(/* comp */ v)) /* end */)',
            inName: 'snoise',
            rangeIndex: 2,
            componentIndex: 1,
            rangeFn: 'snoise',
            rangeArgIndex: 0,
            expectPattern: /map\(\s*\/\* in \*\/\s*snoise\(\s*\/\* arg \*\/\s*0\.8\s*\),\s*\/\* from \*\/\s*vec2\(0, 1\),\s*\/\* to \*\/\s*vec2\(\s*0,\s*\/\* fn \*\/\s*snoise\(\s*\/\* comp \*\/\s*0\.4\s*\)\s*\)\s*\/\* end \*\/\s*\)/
        },
        {
            label: 'direct cos(x) with from snoise(1, v)',
            wrap: expr => `return /* root */ ${expr}`,
            propKey: null,
            expr: 'map(/* in */ cos(/* arg */ x), /* from */ vec2(/* fn */ snoise(1, /* comp */ v), 1), /* to */ vec2(0, 10) /* end */)',
            inName: 'cos',
            rangeIndex: 1,
            componentIndex: 0,
            rangeFn: 'snoise',
            rangeArgIndex: 1,
            expectPattern: /map\(\s*\/\* in \*\/\s*cos\(\s*\/\* arg \*\/\s*0\.8\s*\),\s*\/\* from \*\/\s*vec2\(\s*\/\* fn \*\/\s*snoise\(\s*1,\s*\/\* comp \*\/\s*0\.4\s*\),\s*1\s*\),\s*\/\* to \*\/\s*vec2\(0, 10\)\s*\/\* end \*\/\s*\)/
        },
        {
            label: 'direct snoise(x, 2) with to pow(v, 2)',
            wrap: expr => `return /* root */ ${expr}`,
            propKey: null,
            expr: 'map(/* in */ snoise(/* arg */ x, 2), /* from */ vec2(0, 1), /* to */ vec2(0, /* fn */ pow(/* comp */ v, 2)) /* end */)',
            inName: 'snoise',
            rangeIndex: 2,
            componentIndex: 1,
            rangeFn: 'pow',
            rangeArgIndex: 0,
            expectPattern: /map\(\s*\/\* in \*\/\s*snoise\(\s*\/\* arg \*\/\s*0\.8,\s*2\s*\),\s*\/\* from \*\/\s*vec2\(0, 1\),\s*\/\* to \*\/\s*vec2\(\s*0,\s*\/\* fn \*\/\s*pow\(\s*\/\* comp \*\/\s*0\.4,\s*2\s*\)\s*\)\s*\/\* end \*\/\s*\)/
        },
        {
            label: 'inline cos(x) with from sin(v)',
            wrap: expr => `return /* root */ { /* prop */ c: ${expr} }`,
            propKey: 'c',
            expr: 'map(/* in */ cos(/* arg */ x), /* from */ vec2(/* fn */ sin(/* comp */ v), 1), /* to */ vec2(0, 10) /* end */)',
            inName: 'cos',
            rangeIndex: 1,
            componentIndex: 0,
            rangeFn: 'sin',
            rangeArgIndex: 0,
            expectPattern: /c: map\(\s*\/\* in \*\/\s*cos\(\s*\/\* arg \*\/\s*0\.8\s*\),\s*\/\* from \*\/\s*vec2\(\s*\/\* fn \*\/\s*sin\(\s*\/\* comp \*\/\s*0\.4\s*\),\s*1\s*\),\s*\/\* to \*\/\s*vec2\(0, 10\)\s*\/\* end \*\/\s*\)/
        },
        {
            label: 'inline snoise(x) with to snoise(v)',
            wrap: expr => `return /* root */ { /* prop */ c: ${expr} }`,
            propKey: 'c',
            expr: 'map(/* in */ snoise(/* arg */ x), /* from */ vec2(0, 1), /* to */ vec2(0, /* fn */ snoise(/* comp */ v)) /* end */)',
            inName: 'snoise',
            rangeIndex: 2,
            componentIndex: 1,
            rangeFn: 'snoise',
            rangeArgIndex: 0,
            expectPattern: /c: map\(\s*\/\* in \*\/\s*snoise\(\s*\/\* arg \*\/\s*0\.8\s*\),\s*\/\* from \*\/\s*vec2\(0, 1\),\s*\/\* to \*\/\s*vec2\(\s*0,\s*\/\* fn \*\/\s*snoise\(\s*\/\* comp \*\/\s*0\.4\s*\)\s*\)\s*\/\* end \*\/\s*\)/
        },
        {
            label: 'inline cos(x) with from snoise(1, v)',
            wrap: expr => `return /* root */ { /* prop */ c: ${expr} }`,
            propKey: 'c',
            expr: 'map(/* in */ cos(/* arg */ x), /* from */ vec2(/* fn */ snoise(1, /* comp */ v), 1), /* to */ vec2(0, 10) /* end */)',
            inName: 'cos',
            rangeIndex: 1,
            componentIndex: 0,
            rangeFn: 'snoise',
            rangeArgIndex: 1,
            expectPattern: /c: map\(\s*\/\* in \*\/\s*cos\(\s*\/\* arg \*\/\s*0\.8\s*\),\s*\/\* from \*\/\s*vec2\(\s*\/\* fn \*\/\s*snoise\(\s*1,\s*\/\* comp \*\/\s*0\.4\s*\),\s*1\s*\),\s*\/\* to \*\/\s*vec2\(0, 10\)\s*\/\* end \*\/\s*\)/
        },
        {
            label: 'inline snoise(x, 2) with to pow(v, 2)',
            wrap: expr => `return /* root */ { /* prop */ c: ${expr} }`,
            propKey: 'c',
            expr: 'map(/* in */ snoise(/* arg */ x, 2), /* from */ vec2(0, 1), /* to */ vec2(0, /* fn */ pow(/* comp */ v, 2)) /* end */)',
            inName: 'snoise',
            rangeIndex: 2,
            componentIndex: 1,
            rangeFn: 'pow',
            rangeArgIndex: 0,
            expectPattern: /c: map\(\s*\/\* in \*\/\s*snoise\(\s*\/\* arg \*\/\s*0\.8,\s*2\s*\),\s*\/\* from \*\/\s*vec2\(0, 1\),\s*\/\* to \*\/\s*vec2\(\s*0,\s*\/\* fn \*\/\s*pow\(\s*\/\* comp \*\/\s*0\.4,\s*2\s*\)\s*\)\s*\/\* end \*\/\s*\)/
        }
    ]

    for (const entry of forms) {
        it(`retains detached scalars in compiled ${entry.label} with and without source`, () => {
            const source = `search synth\nlet x = 0.8\nlet v = 0.4\n${entry.wrap(entry.expr)}\nrender(o0)`
            const result = compile(source)
            assert.deepEqual(result.diagnostics, [])

            for (const [variant, compiled] of [
                ['live', result],
                ['cloned', structuredClone(result)],
                ['noSource', stripSources(result)]
            ]) {
                const live = unparse(compiled)
                if (variant !== 'noSource') {
                    const edited = readMapCall(live.replace('let v = 0.4', 'let v = 0.75'), entry.propKey)
                    assert.equal(edited?.args?.[entry.rangeIndex]?.args?.[entry.componentIndex]?.args?.[entry.rangeArgIndex]?.value, 0.75, variant)
                }

                const saved = unparse({ ...compiled, vars: [] })
                const savedMap = readMapCall(saved, entry.propKey)
                const fnCall = savedMap?.args?.[entry.rangeIndex]?.args?.[entry.componentIndex]
                assert.equal(savedMap?.name, 'map', variant)
                assert.equal(savedMap?.args?.[0]?.name, entry.inName, variant)
                assert.equal(savedMap?.args?.[0]?.args?.[0]?.value, 0.8, variant)
                assert.equal(savedMap?.args?.[entry.rangeIndex]?.name, 'vec2', variant)
                assert.equal(fnCall?.name, entry.rangeFn, variant)
                assert.equal(fnCall?.args?.[entry.rangeArgIndex]?.type, 'Number', variant)
                assert.equal(fnCall?.args?.[entry.rangeArgIndex]?.value, 0.4, variant)
                assert.doesNotMatch(saved, /\bv\b/, variant)
                assert.doesNotMatch(saved, /\bx\b/, variant)

                if (variant === 'live') {
                    assert.match(saved, entry.expectPattern)
                    const markers = entry.propKey
                        ? ['/* root */', '/* prop */', '/* in */', '/* arg */', '/* from */', '/* fn */', '/* comp */', '/* to */', '/* end */']
                        : ['/* root */', '/* in */', '/* arg */', '/* from */', '/* fn */', '/* comp */', '/* to */', '/* end */']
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

        it(`retains detached scalars in if (true), maybe(1), maybe(0) and parts for ${entry.label}`, () => {
            const stmt = entry.wrap(entry.expr)
            for (const [scope, body] of [
                ['if (true)', `if (true) {\n  ${stmt}\n}`],
                ['maybe(1)', `maybe(1) {\n  ${stmt}\n}`],
                ['maybe(0)', `maybe(0) {\n  ${stmt}\n}`],
                ['active part', `part p {\n  if (true) {\n    ${stmt}\n  }\n}\nuse(p)`],
                ['skipped part', `part p {\n  if (true) {\n    ${stmt}\n  }\n}\nmaybe(0) {\n  use(p)\n}`]
            ]) {
                const source = `search synth\nlet x = 0.8\nlet v = 0.4\n${body}\nrender(o0)`
                const compiled = compile(source)
                assert.deepEqual(compiled.diagnostics, [], scope)

                const live = unparse(compiled)
                const edited = readMapCall(live.replace('let v = 0.4', 'let v = 0.75'), entry.propKey)
                assert.equal(edited?.args?.[entry.rangeIndex]?.args?.[entry.componentIndex]?.args?.[entry.rangeArgIndex]?.value, 0.75, scope)

                const saved = unparse({ ...compiled, vars: [] })
                assert.match(saved, entry.expectPattern, scope)
                assert.doesNotMatch(saved, /\bv\b/, scope)
                assert.doesNotMatch(saved, /\bx\b/, scope)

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

    it('preserves partial visibility, signed zero, combined ranges, literal signal inputs, and sibling properties', () => {
        for (const [label, wrap, propKey] of [
            ['direct', expr => `return ${expr}`, null],
            ['inline', expr => `return { c: ${expr}, other: g }`, 'c']
        ]) {
            const partial = compile([
                'search synth',
                'let a = 0.8',
                'let b = 2',
                'let u = 0.4',
                'let w = 3',
                'let g = 0.5',
                wrap('map(snoise(a, b), vec2(pow(u, w), 1), vec2(0, snoise(1, u)))'),
                'render(o0)'
            ].join('\n'))
            assert.deepEqual(partial.diagnostics, [], label)

            const keepSome = unparse({
                ...partial,
                vars: partial.vars.filter(item => item.name === 'b' || item.name === 'w')
            })
            assert.match(keepSome, /map\(snoise\(0\.8, b\), vec2\(pow\(0\.4, w\), 1\), vec2\(0, snoise\(1, 0\.4\)\)\)/, label)
            if (propKey) assert.match(keepSome, /other: 0\.5/, label)

            const saved = unparse({ ...partial, vars: [] })
            assert.match(saved, /map\(snoise\(0\.8, 2\), vec2\(pow\(0\.4, 3\), 1\), vec2\(0, snoise\(1, 0\.4\)\)\)/, label)
            assert.equal(unparse(compile(saved)), saved, label)

            const negZero = compile([
                'search synth',
                'let x = -0',
                'let v = -0',
                'let g = 0.5',
                wrap('map(cos(x), vec2(sin(v), 1), vec2(0, snoise(v)))'),
                'render(o0)'
            ].join('\n'))
            assert.deepEqual(negZero.diagnostics, [], label)
            const negZeroSaved = unparse({ ...negZero, vars: [] })
            assert.match(negZeroSaved, /map\(cos\(-0\), vec2\(sin\(-0\), 1\), vec2\(0, snoise\(-0\)\)\)/, label)
            assert.equal(unparse(compile(negZeroSaved)), negZeroSaved, label)

            const litIn = compile([
                'search synth',
                'let v = 0.4',
                'let g = 0.5',
                `maybe(0) { ${wrap('map(snoise(0.8), vec2(0, 1), vec2(0, snoise(v)))')} }`,
                'render(o0)'
            ].join('\n'))
            assert.deepEqual(litIn.diagnostics, [], label)
            assert.match(unparse({ ...litIn, vars: [] }), /map\(snoise\(0\.8\), vec2\(0, 1\), vec2\(0, snoise\(0\.4\)\)\)/, label)
        }
    })

    it('preserves local shadowing and per-argument shared-part consensus across live and skipped uses', () => {
        for (const [label, wrap, propKey] of [
            ['direct', expr => `return ${expr}`, null],
            ['inline', expr => `return { c: ${expr}, other: g }`, 'c']
        ]) {
            const shadowed = compile([
                'search synth',
                'let x = 0.8',
                'let v = 0.4',
                'let g = 0.5',
                'maybe(1) {',
                '  let v = 0.9',
                `  ${wrap('map(cos(x), vec2(sin(v), 1), vec2(0, snoise(v)))')}`,
                '}',
                'render(o0)'
            ].join('\n'))
            assert.deepEqual(shadowed.diagnostics, [], label)
            const savedShadow = unparse({ ...shadowed, vars: [] })
            assert.match(savedShadow, /map\(cos\(0\.8\), vec2\(sin\(v\), 1\), vec2\(0, snoise\(v\)\)\)/, label)
            assert.equal(readMapCall(savedShadow.replace('v = 0.9', 'v = 0.25'), propKey)?.args?.[1]?.args?.[0]?.args?.[0]?.value, 0.25, label)

            const shared = (secondB, secondW) => {
                const compiled = compile([
                    'search synth',
                    'let a = 0.8',
                    'let b = 2',
                    'let u = 0.4',
                    'let w = 3',
                    'let g = 0.5',
                    'part p {',
                    '  if (true) {',
                    `    ${wrap('map(snoise(a, b), vec2(pow(u, w), 1), vec2(0, snoise(u, w)))')}`,
                    '  }',
                    '}',
                    'maybe(0) { use(p, _id: "first") }',
                    `let b = ${secondB}`,
                    `let w = ${secondW}`,
                    'use(p, _id: "last")',
                    'render(o0)'
                ].join('\n'))
                assert.deepEqual(compiled.diagnostics, [], label)
                return unparse({ ...compiled, vars: [] })
            }
            assert.match(shared(2, 3), /map\(snoise\(0\.8, 2\), vec2\(pow\(0\.4, 3\), 1\), vec2\(0, snoise\(0\.4, 3\)\)\)/, label)
            assert.match(shared(5, 7), /map\(snoise\(0\.8, b\), vec2\(pow\(0\.4, w\), 1\), vec2\(0, snoise\(0\.4, w\)\)\)/, label)

            const zeroConflict = compile([
                'search synth',
                'let x = 0.8',
                'let v = -0',
                'let g = 0.5',
                'part p {',
                '  if (true) {',
                `    ${wrap('map(cos(x), vec2(sin(v), 1), vec2(0, 10))')}`,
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
                'let x = 0.8',
                'let v = 0.4',
                'let g = 0.5',
                'part p {',
                '  if (true) {',
                `    ${wrap('map(snoise(x), vec2(0, 1), vec2(0, snoise(v)))')}`,
                '  }',
                '}',
                'maybe(0) { use(p, _id: "finite") }',
                'let v = 1 / 0',
                'use(p, _id: "inf")',
                'render(o0)'
            ].join('\n'))
            assert.deepEqual(nonFiniteConflict.diagnostics, [], label)
            assert.match(unparse({ ...nonFiniteConflict, vars: [] }), /vec2\(0, snoise\(v\)\)/, label)
        }
    })

    it('excludes deeper/named/malformed signal inputs and range calls, non-vec2/4-arg/named map, nested objects, automation, and aliases', () => {
        const excluded = [
            ['deeper math input direct', 'let x = 0.8\nlet v = 0.4\nreturn map(abs(cos(x)), vec2(sin(v), 1), vec2(0, 10))', /sin\(v\)/],
            ['deeper snoise input inline', 'let x = 0.8\nlet v = 0.4\nreturn { c: map(snoise(snoise(x)), vec2(0, 1), vec2(0, snoise(v))) }', /snoise\(v\)/],
            ['deeper math in range direct', 'let x = 0.8\nlet v = 0.4\nreturn map(cos(x), vec2(abs(sin(v)), 1), vec2(0, 10))', /sin\(v\)/],
            ['deeper snoise in range inline', 'let x = 0.8\nlet v = 0.4\nreturn { c: map(snoise(x), vec2(0, 1), vec2(0, snoise(snoise(v)))) }', /snoise\(v\)/],
            ['named input signal direct', 'let x = 0.8\nlet v = 0.4\nreturn map(snoise(x: x), vec2(sin(v), 1), vec2(0, 10))', /sin\(v\)/],
            ['named range signal inline', 'let x = 0.8\nlet v = 0.4\nreturn { c: map(cos(x), vec2(0, 1), vec2(0, snoise(x: v))) }', /snoise\(x: v\)/],
            ['malformed 5-arg snoise input direct', 'let x = 0.8\nlet v = 0.4\nreturn map(snoise(1, 2, 3, 4, x), vec2(sin(v), 1), vec2(0, 10))', /sin\(v\)/],
            ['malformed 5-arg snoise range inline', 'let x = 0.8\nlet v = 0.4\nreturn { c: map(cos(x), vec2(0, 1), vec2(0, snoise(1, 2, 3, 4, v))) }', /snoise\(1, 2, 3, 4, v\)/],
            ['wrong arity math range direct', 'let x = 0.8\nlet v = 0.4\nreturn map(cos(x), vec2(pow(v), 1), vec2(0, 10))', /pow\(v\)/],
            ['unknown range call inline', 'let x = 0.8\nlet v = 0.4\nreturn { c: map(snoise(x), vec2(0, 1), vec2(0, foo(v))) }', /foo\(v\)/],
            ['non-finite input arg direct', 'let x = 1 / 0\nlet v = 0.4\nreturn map(cos(x), vec2(sin(v), 1), vec2(0, 10))', /sin\(v\)/],
            ['non-finite range arg inline', 'let x = 0.8\nlet v = 1 / 0\nreturn { c: map(snoise(x), vec2(0, 1), vec2(0, snoise(v))) }', /snoise\(v\)/],
            ['automation inside input signal direct', 'let m = midi(channel: 3)\nlet v = 0.4\nreturn map(cos(m), vec2(sin(v), 1), vec2(0, 10))', /sin\(v\)/],
            ['automation inside range signal inline', 'let x = 0.8\nlet m = midi(channel: 3)\nreturn { c: map(snoise(x), vec2(0, 1), vec2(0, snoise(m))) }', /snoise\(m\)/],
            ['non-vec2 range direct', 'let x = 0.8\nlet v = 0.4\nreturn map(cos(x), vec3(sin(v), 1, 2), vec2(0, 10))', /sin\(v\)/],
            ['2-arg map direct', 'let x = 0.8\nlet v = 0.4\nreturn map(cos(x), vec2(sin(v), 1))', /sin\(v\)/],
            ['4-arg map inline', 'let x = 0.8\nlet v = 0.4\nreturn { c: map(snoise(x), vec2(0, 1), vec2(0, snoise(v)), true) }', /snoise\(v\)/],
            ['named map direct', 'let x = 0.8\nlet v = 0.4\nreturn map(x: cos(x), from: vec2(sin(v), 1), to: vec2(0, 10))', /sin\(v\)/],
            ['mixed clamp map inline', 'let x = 0.8\nlet v = 0.4\nreturn { c: map(cos(x), vec2(sin(v), 1), vec2(0, 10), clamp: true) }', /sin\(v\)/],
            ['nested object compiled', 'let x = 0.8\nlet v = 0.4\nreturn { outer: { c: map(cos(x), vec2(sin(v), 1), vec2(0, 10)) } }', /sin\(v\)/],
            ['nested object skipped', 'let x = 0.8\nlet v = 0.4\nmaybe(0) { return { outer: { c: map(snoise(x), vec2(0, 1), vec2(0, snoise(v))) } } }', /snoise\(v\)/],
            ['aliased deeper input signal direct', 'let x = 0.8\nlet s = abs(cos(x))\nlet v = 0.4\nreturn map(s, vec2(sin(v), 1), vec2(0, 10))', /sin\(v\)/],
            ['nested aliased range signal direct', 'let x = 0.8\nlet v = 0.4\nlet s = sin(cos(v))\nreturn map(cos(x), vec2(s, 1), vec2(0, 10))', /vec2\(s, 1\)/],
            ['aliased vec2 range with deeper signal direct', 'let x = 0.8\nlet v = 0.4\nlet r = vec2(abs(sin(v)), 1)\nreturn map(cos(x), r, vec2(0, 10))', /map\(cos\(0\.8\), r,/],
            ['aliased map direct', 'let x = 0.8\nlet v = 0.4\nlet m = map(cos(x), vec2(sin(v), 1), vec2(0, 10))\nreturn m', /return m/],
            ['aliased map inline', 'let x = 0.8\nlet v = 0.4\nlet m = map(snoise(x), vec2(0, 1), vec2(0, snoise(v)))\nreturn { c: m }', /c: m/]
        ]

        for (const [label, body, pattern] of excluded) {
            const compiled = compile(`search synth\n${body}\nrender(o0)`)
            assert.deepEqual(compiled.diagnostics, [], label)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, `expected exclusion for ${label}, got:\n${saved}`)
        }
    })
})
