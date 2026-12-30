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

describe('detached scalar range components alongside positional math inputs of direct and inline map returns', () => {
    const forms = [
        {
            label: 'direct sin(x) with from scalar v',
            wrap: expr => `return /* root */ ${expr}`,
            propKey: null,
            expr: 'map(/* in */ sin(/* arg */ x), /* from */ vec2(/* comp */ v, 1), /* to */ vec2(0, 10) /* end */)',
            mathName: 'sin',
            rangeIndex: 1,
            componentIndex: 0,
            expectPattern: /map\(\s*\/\* in \*\/\s*sin\(\s*\/\* arg \*\/\s*0\.8\s*\),\s*\/\* from \*\/\s*vec2\(\s*\/\* comp \*\/\s*0\.4,\s*1\s*\),\s*\/\* to \*\/\s*vec2\(0, 10\)\s*\/\* end \*\/\s*\)/
        },
        {
            label: 'direct pow(x, 2) with to scalar v',
            wrap: expr => `return /* root */ ${expr}`,
            propKey: null,
            expr: 'map(/* in */ pow(/* arg */ x, 2), /* from */ vec2(0, 1), /* to */ vec2(0, /* comp */ v) /* end */)',
            mathName: 'pow',
            rangeIndex: 2,
            componentIndex: 1,
            expectPattern: /map\(\s*\/\* in \*\/\s*pow\(\s*\/\* arg \*\/\s*0\.8,\s*2\s*\),\s*\/\* from \*\/\s*vec2\(0, 1\),\s*\/\* to \*\/\s*vec2\(\s*0,\s*\/\* comp \*\/\s*0\.4\s*\)\s*\/\* end \*\/\s*\)/
        },
        {
            label: 'direct literal math sin(0.8) with from scalar v',
            wrap: expr => `return /* root */ ${expr}`,
            propKey: null,
            expr: 'map(/* in */ sin(/* arg */ 0.8), /* from */ vec2(/* comp */ v, 1), /* to */ vec2(0, 10) /* end */)',
            mathName: 'sin',
            literalInput: true,
            rangeIndex: 1,
            componentIndex: 0,
            expectPattern: /map\(\s*\/\* in \*\/\s*sin\(\s*\/\* arg \*\/\s*0\.8\s*\),\s*\/\* from \*\/\s*vec2\(\s*\/\* comp \*\/\s*0\.4,\s*1\s*\),\s*\/\* to \*\/\s*vec2\(0, 10\)\s*\/\* end \*\/\s*\)/
        },
        {
            label: 'inline sin(x) with from scalar v',
            wrap: expr => `return /* root */ { /* prop */ c: ${expr} }`,
            propKey: 'c',
            expr: 'map(/* in */ sin(/* arg */ x), /* from */ vec2(/* comp */ v, 1), /* to */ vec2(0, 10) /* end */)',
            mathName: 'sin',
            rangeIndex: 1,
            componentIndex: 0,
            expectPattern: /c: map\(\s*\/\* in \*\/\s*sin\(\s*\/\* arg \*\/\s*0\.8\s*\),\s*\/\* from \*\/\s*vec2\(\s*\/\* comp \*\/\s*0\.4,\s*1\s*\),\s*\/\* to \*\/\s*vec2\(0, 10\)\s*\/\* end \*\/\s*\)/
        },
        {
            label: 'inline pow(x, 2) with to scalar v',
            wrap: expr => `return /* root */ { /* prop */ c: ${expr} }`,
            propKey: 'c',
            expr: 'map(/* in */ pow(/* arg */ x, 2), /* from */ vec2(0, 1), /* to */ vec2(0, /* comp */ v) /* end */)',
            mathName: 'pow',
            rangeIndex: 2,
            componentIndex: 1,
            expectPattern: /c: map\(\s*\/\* in \*\/\s*pow\(\s*\/\* arg \*\/\s*0\.8,\s*2\s*\),\s*\/\* from \*\/\s*vec2\(0, 1\),\s*\/\* to \*\/\s*vec2\(\s*0,\s*\/\* comp \*\/\s*0\.4\s*\)\s*\/\* end \*\/\s*\)/
        },
        {
            label: 'inline literal math sin(0.8) with to scalar v',
            wrap: expr => `return /* root */ { /* prop */ c: ${expr} }`,
            propKey: 'c',
            expr: 'map(/* in */ sin(/* arg */ 0.8), /* from */ vec2(0, 1), /* to */ vec2(0, /* comp */ v) /* end */)',
            mathName: 'sin',
            literalInput: true,
            rangeIndex: 2,
            componentIndex: 1,
            expectPattern: /c: map\(\s*\/\* in \*\/\s*sin\(\s*\/\* arg \*\/\s*0\.8\s*\),\s*\/\* from \*\/\s*vec2\(0, 1\),\s*\/\* to \*\/\s*vec2\(\s*0,\s*\/\* comp \*\/\s*0\.4\s*\)\s*\/\* end \*\/\s*\)/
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
                    assert.equal(edited?.args?.[entry.rangeIndex]?.args?.[entry.componentIndex]?.value, 0.75, variant)
                }

                const saved = unparse({ ...compiled, vars: [] })
                const savedMap = readMapCall(saved, entry.propKey)
                assert.equal(savedMap?.name, 'map', variant)
                assert.equal(savedMap?.args?.[0]?.name, entry.mathName, variant)
                assert.equal(savedMap?.args?.[0]?.args?.[0]?.value, 0.8, variant)
                assert.equal(savedMap?.args?.[entry.rangeIndex]?.name, 'vec2', variant)
                assert.equal(savedMap?.args?.[entry.rangeIndex]?.args?.[entry.componentIndex]?.type, 'Number', variant)
                assert.equal(savedMap?.args?.[entry.rangeIndex]?.args?.[entry.componentIndex]?.value, 0.4, variant)
                assert.doesNotMatch(saved, /\bv\b/, variant)
                if (!entry.literalInput) assert.doesNotMatch(saved, /\bx\b/, variant)

                if (variant === 'live') {
                    assert.match(saved, entry.expectPattern)
                    const markers = entry.propKey
                        ? ['/* root */', '/* prop */', '/* in */', '/* arg */', '/* from */', '/* comp */', '/* to */', '/* end */']
                        : ['/* root */', '/* in */', '/* arg */', '/* from */', '/* comp */', '/* to */', '/* end */']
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
                assert.equal(edited?.args?.[entry.rangeIndex]?.args?.[entry.componentIndex]?.value, 0.75, scope)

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

    it('preserves partial visibility, signed zero, both ranges, binding checks, and sibling properties', () => {
        for (const [label, wrap, propKey] of [
            ['direct', expr => `return ${expr}`, null],
            ['inline', expr => `return { c: ${expr}, other: g }`, 'c']
        ]) {
            const partial = compile([
                'search synth',
                'let a = 0.8',
                'let b = 2',
                'let lo = 0.4',
                'let hi = 9',
                'let g = 0.5',
                wrap('map(pow(a, b), vec2(lo, 1), vec2(0, hi))'),
                'render(o0)'
            ].join('\n'))
            assert.deepEqual(partial.diagnostics, [], label)

            const keepSome = unparse({
                ...partial,
                vars: partial.vars.filter(item => item.name === 'b' || item.name === 'hi')
            })
            assert.match(keepSome, /map\(pow\(0\.8, b\), vec2\(0\.4, 1\), vec2\(0, hi\)\)/, label)
            if (propKey) assert.match(keepSome, /other: 0\.5/, label)
            const edited = readMapCall(keepSome.replace('let b = 2', 'let b = 3').replace('let hi = 9', 'let hi = 12'), propKey)
            assert.equal(edited?.args?.[0]?.args?.[1]?.value, 3, label)
            assert.equal(edited?.args?.[2]?.args?.[1]?.value, 12, label)

            const saved = unparse({ ...partial, vars: [] })
            assert.match(saved, /map\(pow\(0\.8, 2\), vec2\(0\.4, 1\), vec2\(0, 9\)\)/, label)
            assert.equal(unparse(compile(saved)), saved, label)

            const negZero = compile([
                'search synth',
                'let x = -0',
                'let v = -0',
                'let g = 0.5',
                wrap('map(sin(x), vec2(v, 1), vec2(0, 10))'),
                'render(o0)'
            ].join('\n'))
            assert.deepEqual(negZero.diagnostics, [], label)
            const negZeroSaved = unparse({ ...negZero, vars: [] })
            assert.match(negZeroSaved, /map\(sin\(-0\), vec2\(-0, 1\), vec2\(0, 10\)\)/, label)
            assert.equal(unparse(compile(negZeroSaved)), negZeroSaved, label)

            // Mismatched _varRef binding must not detach
            const mismatch = compile([
                'search synth',
                'let x = 0.8',
                'let v = 0.4',
                'let g = 0.5',
                wrap('map(sin(x), vec2(v, 1), vec2(0, 10))'),
                'render(o0)'
            ].join('\n'))
            const mapNode = propKey ? mismatch.plans[0].value.properties.c : mismatch.plans[0].value
            mapNode.args[1].args[0]._varRef = 'other'
            assert.match(unparse({ ...mismatch, vars: [] }), /map\(sin\(0\.8\), vec2\(v, 1\), vec2\(0, 10\)\)/, label)
        }
    })

    it('preserves local shadowing and per-argument/per-component shared-part consensus across live and skipped uses', () => {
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
                `  ${wrap('map(sin(x), vec2(v, 1), vec2(0, 10))')}`,
                '}',
                'render(o0)'
            ].join('\n'))
            assert.deepEqual(shadowed.diagnostics, [], label)
            const savedShadow = unparse({ ...shadowed, vars: [] })
            assert.match(savedShadow, /map\(sin\(0\.8\), vec2\(v, 1\), vec2\(0, 10\)\)/, label)
            assert.equal(readMapCall(savedShadow.replace('v = 0.9', 'v = 0.25'), propKey)?.args?.[1]?.args?.[0]?.value, 0.25, label)

            const shared = (secondB, secondW) => {
                const compiled = compile([
                    'search synth',
                    'let a = 0.8',
                    'let b = 2',
                    'let v = 0.4',
                    'let w = 1',
                    'let g = 0.5',
                    'part p {',
                    '  if (true) {',
                    `    ${wrap('map(pow(a, b), vec2(v, w), vec2(0, 10))')}`,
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
            assert.match(shared(2, 1), /map\(pow\(0\.8, 2\), vec2\(0\.4, 1\), vec2\(0, 10\)\)/, label)
            assert.match(shared(5, 3), /map\(pow\(0\.8, b\), vec2\(0\.4, w\), vec2\(0, 10\)\)/, label)

            const zeroConflict = compile([
                'search synth',
                'let x = 0.8',
                'let v = -0',
                'let g = 0.5',
                'part p {',
                '  if (true) {',
                `    ${wrap('map(sin(x), vec2(v, 1), vec2(0, 10))')}`,
                '  }',
                '}',
                'maybe(0) { use(p, _id: "neg") }',
                'let v = 0',
                'use(p, _id: "pos")',
                'render(o0)'
            ].join('\n'))
            assert.deepEqual(zeroConflict.diagnostics, [], label)
            assert.match(unparse({ ...zeroConflict, vars: [] }), /map\(sin\(0\.8\), vec2\(v, 1\), vec2\(0, 10\)\)/, label)

            const nonFiniteConflict = compile([
                'search synth',
                'let x = 0.8',
                'let v = 0.4',
                'let g = 0.5',
                'part p {',
                '  if (true) {',
                `    ${wrap('map(sin(x), vec2(v, 1), vec2(0, 10))')}`,
                '  }',
                '}',
                'maybe(0) { use(p, _id: "finite") }',
                'let v = 1 / 0',
                'use(p, _id: "inf")',
                'render(o0)'
            ].join('\n'))
            assert.deepEqual(nonFiniteConflict.diagnostics, [], label)
            assert.match(unparse({ ...nonFiniteConflict, vars: [] }), /vec2\(v, 1\)/, label)
        }
    })

    it('excludes named snoise and deeper, named or invalid math inputs, nested calls in ranges, non-vec2/4-arg/named map, nested objects, automation, and aliases', () => {
        const excluded = [
            ['named snoise input direct', 'let x = 0.8\nlet v = 0.4\nreturn map(snoise(x: x), vec2(v, 1), vec2(0, 10))', /vec2\(v, 1\)/],
            ['named snoise input inline', 'let x = 0.8\nlet v = 0.4\nreturn { c: map(snoise(x: x), vec2(v, 1), vec2(0, 10)) }', /vec2\(v, 1\)/],
            ['math inside range with math input direct', 'let x = 0.8\nlet v = 0.4\nreturn map(sin(x), vec2(cos(v), 1), vec2(0, 10))', /cos\(v\)/],
            ['math inside range with math input inline', 'let x = 0.8\nlet v = 0.4\nreturn { c: map(sin(x), vec2(0, 1), vec2(0, cos(v))) }', /cos\(v\)/],
            ['snoise inside range with math input direct', 'let x = 0.8\nlet v = 0.4\nreturn map(sin(x), vec2(snoise(v), 1), vec2(0, 10))', /snoise\(v\)/],
            ['deeper math input direct', 'let x = 0.8\nlet v = 0.4\nreturn map(abs(sin(x)), vec2(v, 1), vec2(0, 10))', /vec2\(v, 1\)/],
            ['deeper math input inline', 'let x = 0.8\nlet v = 0.4\nreturn { c: map(abs(sin(x)), vec2(v, 1), vec2(0, 10)) }', /vec2\(v, 1\)/],
            ['named math input direct', 'let x = 0.8\nlet v = 0.4\nreturn map(sin(x: x), vec2(v, 1), vec2(0, 10))', /vec2\(v, 1\)/],
            ['wrong arity math input inline', 'let x = 0.8\nlet v = 0.4\nreturn { c: map(sin(x, 1), vec2(v, 1), vec2(0, 10)) }', /vec2\(v, 1\)/],
            ['unknown math input direct', 'let x = 0.8\nlet v = 0.4\nreturn map(foo(x), vec2(v, 1), vec2(0, 10))', /vec2\(v, 1\)/],
            ['non-finite math input direct', 'let x = 1 / 0\nlet v = 0.4\nreturn map(sin(x), vec2(v, 1), vec2(0, 10))', /vec2\(v, 1\)/],
            ['automation inside math input inline', 'let m = midi(channel: 3)\nlet v = 0.4\nreturn { c: map(sin(m), vec2(v, 1), vec2(0, 10)) }', /vec2\(v, 1\)/],
            ['automation range component direct', 'let x = 0.8\nlet m = midi(channel: 3)\nlet v = 0.4\nreturn map(sin(x), vec2(v, m), vec2(0, 10))', /vec2\(v, m\)/],
            ['non-finite range component inline', 'let x = 0.8\nlet v = 0.4\nreturn { c: map(sin(x), vec2(v, 1 / 0), vec2(0, 10)) }', /vec2\(v, 1 \/ 0\)/],
            ['non-vec2 range direct', 'let x = 0.8\nlet v = 0.4\nreturn map(sin(x), vec3(v, 1, 2), vec2(0, 10))', /vec3\(v, 1, 2\)/],
            ['2-arg map direct', 'let x = 0.8\nlet v = 0.4\nreturn map(sin(x), vec2(v, 1))', /vec2\(v, 1\)/],
            ['4-arg map inline', 'let x = 0.8\nlet v = 0.4\nreturn { c: map(sin(x), vec2(v, 1), vec2(0, 10), true) }', /vec2\(v, 1\)/],
            ['named map direct', 'let x = 0.8\nlet v = 0.4\nreturn map(x: sin(x), from: vec2(v, 1), to: vec2(0, 10))', /vec2\(v, 1\)/],
            ['mixed clamp map inline', 'let x = 0.8\nlet v = 0.4\nreturn { c: map(sin(x), vec2(v, 1), vec2(0, 10), clamp: true) }', /vec2\(v, 1\)/],
            ['nested object compiled', 'let x = 0.8\nlet v = 0.4\nreturn { outer: { c: map(sin(x), vec2(v, 1), vec2(0, 10)) } }', /vec2\(v, 1\)/],
            ['nested object skipped', 'let x = 0.8\nlet v = 0.4\nmaybe(0) { return { outer: { c: map(sin(x), vec2(v, 1), vec2(0, 10)) } } }', /vec2\(v, 1\)/],
            ['aliased math input direct', 'let x = 0.8\nlet s = sin(x)\nlet v = 0.4\nreturn map(s, vec2(v, 1), vec2(0, 10))', /vec2\(v, 1\)/],
            ['aliased vec2 range direct', 'let x = 0.8\nlet v = 0.4\nlet r = vec2(v, 1)\nreturn map(sin(x), r, vec2(0, 10))', /map\(sin\(0\.8\), r,/],
            ['aliased map direct', 'let x = 0.8\nlet v = 0.4\nlet m = map(sin(x), vec2(v, 1), vec2(0, 10))\nreturn m', /return m/],
            ['aliased map inline', 'let x = 0.8\nlet v = 0.4\nlet m = map(sin(x), vec2(v, 1), vec2(0, 10))\nreturn { c: m }', /c: m/]
        ]

        for (const [label, body, pattern] of excluded) {
            const compiled = compile(`search synth\n${body}\nrender(o0)`)
            assert.deepEqual(compiled.diagnostics, [], label)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, `expected exclusion for ${label}, got:\n${saved}`)
        }
    })
})
