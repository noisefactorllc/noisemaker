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

function readMapValues(source, inline = false, key = 'c') {
    const active = compile(source.replace('maybe(0)', 'maybe(1)'))
    assert.deepEqual(active.diagnostics, [])
    const value = findReturnPlan(active)?.value
    const call = inline ? value?.properties?.[key] : value
    assert.equal(call?.type, 'Call')
    assert.equal(call.name, 'map')
    assert.equal(call.args?.length, 3)
    const [x, from, to] = call.args
    assert.equal(x.type, 'Number')
    const vector = range => {
        assert.equal(range.type, 'Call')
        assert.equal(range.name, 'vec2')
        assert.equal(range.args?.length, 2)
        for (const item of range.args) assert.equal(item.type, 'Number')
        return range.args.map(item => item.value)
    }
    return [x.value, vector(from), vector(to)]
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

describe('detached vec2 range aliases built from scalar lets with literal map input', () => {
    const cases = [
        {
            name: 'child-let alias from + literal vec2 to',
            vars: ['let v = 0.4', 'let span = vec2(v, 1)'],
            expr: 'map(0.5, /* from */ span, /* to */ vec2(0, 10) /* end */)',
            expected: [0.5, [0.4, 1], [0, 10]],
            pattern: /map\(\s*0\.5,\s*\/\* from \*\/\s*vec2\(0\.4, 1\),\s*\/\* to \*\/\s*vec2\(0, 10\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* from */', '/* to */', '/* end */'],
            forbidden: /\b(span|v)\b/
        },
        {
            name: 'literal vec2 from + child-let alias to',
            vars: ['let v = 0.4', 'let span = vec2(0, v)'],
            expr: 'map(0.5, /* from */ vec2(0, 1), /* to */ span /* end */)',
            expected: [0.5, [0, 1], [0, 0.4]],
            pattern: /map\(\s*0\.5,\s*\/\* from \*\/\s*vec2\(0, 1\),\s*\/\* to \*\/\s*vec2\(0, 0\.4\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* from */', '/* to */', '/* end */'],
            forbidden: /\b(span|v)\b/
        },
        {
            name: 'both ranges built from scalar-let vec2 aliases',
            vars: ['let v = 0.4', 'let u = 2', 'let spanA = vec2(v, 1)', 'let spanB = vec2(0, u)'],
            expr: 'map(0.5, /* from */ spanA, /* to */ spanB /* end */)',
            expected: [0.5, [0.4, 1], [0, 2]],
            pattern: /map\(\s*0\.5,\s*\/\* from \*\/\s*vec2\(0\.4, 1\),\s*\/\* to \*\/\s*vec2\(0, 2\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* from */', '/* to */', '/* end */'],
            forbidden: /\b(spanA|spanB|v|u)\b/
        },
        {
            name: 'child-let alias from + opposite positional vec2 with scalar alias',
            vars: ['let v = 0.4', 'let w = 10', 'let span = vec2(v, 1)'],
            expr: 'map(0.5, /* from */ span, /* to */ vec2(0, /* comp */ w) /* end */)',
            expected: [0.5, [0.4, 1], [0, 10]],
            pattern: /map\(\s*0\.5,\s*\/\* from \*\/\s*vec2\(0\.4, 1\),\s*\/\* to \*\/\s*vec2\(\s*0,\s*\/\* comp \*\/\s*10\s*\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* from */', '/* to */', '/* comp */', '/* end */'],
            forbidden: /\b(span|v|w)\b/
        },
        {
            name: 'opposite positional vec2 with scalar alias from + child-let alias to',
            vars: ['let v = 0.4', 'let u = -2', 'let w = 0.2', 'let span = vec2(u, v)'],
            expr: 'map(0.5, /* from */ vec2(/* comp */ w, 1), /* to */ span /* end */)',
            expected: [0.5, [0.2, 1], [-2, 0.4]],
            pattern: /map\(\s*0\.5,\s*\/\* from \*\/\s*vec2\(\s*\/\* comp \*\/\s*0\.2,\s*1\s*\),\s*\/\* to \*\/\s*vec2\(-2, 0\.4\)\s*\/\* end \*\/\s*\)/,
            markers: ['/* from */', '/* to */', '/* comp */', '/* end */'],
            forbidden: /\b(span|u|v|w)\b/
        }
    ]

    const scopes = [
        ['top-level', 'RETURN'],
        ['branch', 'if (true) {\n  RETURN\n}'],
        ['active maybe', 'maybe(1) {\n  RETURN\n}'],
        ['skipped maybe', 'maybe(0) {\n  RETURN\n}'],
        ['active part', 'part p {\n  if (true) {\n    RETURN\n  }\n}\nuse(p)'],
        ['skipped part', 'part p {\n  if (true) {\n    RETURN\n  }\n}\nmaybe(0) {\n  use(p)\n}']
    ]

    for (const [inline, mode, wrap] of [
        [false, 'direct', expr => `// before return\nreturn ${expr}`],
        [true, 'inline', expr => `// before return\nreturn /* root */ { /* prop */ c: /* call */ ${expr}, other: o }`]
    ]) {
        for (const entry of cases) {
            it(`retains ${entry.name} in ${mode} returns across all scopes`, () => {
                for (const [scopeName, body] of scopes) {
                    const decls = inline ? [...entry.vars, 'let o = 5'] : entry.vars
                    const source = ['search synth', ...decls, body.replace('RETURN', wrap(entry.expr)), 'render(o0)'].join('\n')
                    const original = compile(source)
                    assert.deepEqual(original.diagnostics, [], `${mode} ${scopeName}`)

                    const variants = body.includes('maybe') || body.includes('part')
                        ? [original]
                        : [original, structuredClone(original)]
                    for (const compiled of variants) {
                        const live = unparse(compiled)
                        assert.deepEqual(readMapValues(live, inline), entry.expected, `${mode} ${scopeName} live`)

                        const saved = unparse({ ...compiled, vars: [] })
                        assert.doesNotMatch(saved, entry.forbidden, `${mode} ${scopeName} detached`)
                        assert.deepEqual(readMapValues(saved, inline), entry.expected, `${mode} ${scopeName} values`)
                        if (inline) assert.match(saved, /other: 5/, `${mode} ${scopeName} sibling`)

                        if (compiled === original) {
                            assert.match(saved, entry.pattern, `${mode} ${scopeName} saved`)
                            assert.equal(saved.split('// before return').length, 2, `${mode} ${scopeName} leading`)
                            for (const marker of entry.markers) {
                                assert.equal(saved.split(marker).length, 2, `${mode} ${scopeName} ${marker}`)
                            }
                            if (inline) {
                                for (const marker of ['/* root */', '/* prop */', '/* call */']) {
                                    assert.equal(saved.split(marker).length, 2, `${mode} ${scopeName} ${marker}`)
                                }
                            }
                        }

                        const reopened = compile(saved)
                        assert.deepEqual(reopened.diagnostics, [], `${mode} ${scopeName} reopened`)
                        if (body.includes('maybe(0)')) {
                            assert.equal(findReturnPlan(reopened), null, `${mode} ${scopeName} still skipped`)
                        }
                        assert.deepEqual(reopened.compileDecisions, original.compileDecisions, `${mode} ${scopeName} decisions`)
                        assert.equal(unparse(reopened), saved, `${mode} ${scopeName} stable`)
                        assert.equal(unparse(compiled), live, `${mode} ${scopeName} unmutated`)
                    }
                }
            })
        }
    }

    it('preserves live parent and child edits, partial visibility, source-free plans, and signed zero', () => {
        for (const [inline, mode, wrap] of [
            [false, 'direct', expr => expr],
            [true, 'inline', expr => `{ c: ${expr}, whole: w, fixed: map(0.2, vec2(0, 1), vec2(2, 4)) }`]
        ]) {
            const source = [
                'search synth',
                'let v = 0.4',
                'let u = 2',
                'let spanA = vec2(v, 1)',
                'let spanB = vec2(0, u)',
                ...(inline ? ['let w = map(0.3, vec2(-1, 1), vec2(0, 5))'] : []),
                `return ${wrap('map(0.5, spanA, spanB)')}`,
                'render(o0)'
            ].join('\n')
            const compiled = compile(source)
            assert.deepEqual(compiled.diagnostics, [], mode)

            const live = unparse(compiled)
            assert.deepEqual(readMapValues(live.replace('v = 0.4', 'v = 0.75'), inline), [0.5, [0.75, 1], [0, 2]], `${mode} live child edit`)
            assert.deepEqual(readMapValues(live.replace('spanA = vec2(v, 1)', 'spanA = vec2(v, 3)'), inline), [0.5, [0.4, 3], [0, 2]], `${mode} live parent edit`)

            for (const subject of [compiled, stripSources(compiled)]) {
                // Keep child v, drop parent spanA and spanB/u
                const keepV = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'v') })
                assert.match(keepV, /vec2\(v, 1\)/, `${mode} keepV keeps child ref`)
                assert.doesNotMatch(keepV, /\b(spanA|spanB|u)\b/, `${mode} keepV detaches parents`)
                assert.deepEqual(readMapValues(keepV.replace('v = 0.4', 'v = 0.9'), inline), [0.5, [0.9, 1], [0, 2]], `${mode} keepV edit`)

                // Keep spanA + v, drop spanB + u
                const keepA = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'v' || item.name === 'spanA') })
                assert.match(keepA, /map\(0\.5, spanA, vec2\(0, 2\)\)/, `${mode} keepA`)
                assert.deepEqual(readMapValues(keepA.replace('v = 0.4', 'v = 0.65'), inline), [0.5, [0.65, 1], [0, 2]], `${mode} keepA edit`)

                // Keep u only, drop spanA + v + spanB
                const keepU = unparse({ ...subject, vars: subject.vars.filter(item => item.name === 'u') })
                assert.match(keepU, /map\(0\.5, vec2\(0\.4, 1\), vec2\(0, u\)\)/, `${mode} keepU`)
                assert.deepEqual(readMapValues(keepU.replace('u = 2', 'u = 9'), inline), [0.5, [0.4, 1], [0, 9]], `${mode} keepU edit`)

                const saved = unparse({ ...subject, vars: [] })
                assert.doesNotMatch(saved, /\b(spanA|spanB|v|u)\b/, `${mode} full detach`)
                assert.deepEqual(readMapValues(saved, inline), [0.5, [0.4, 1], [0, 2]], `${mode} full detach values`)
                if (inline) {
                    assert.match(saved, /whole: map\(0\.3, vec2\(-1, 1\), vec2\(0, 5\)\)/)
                    assert.match(saved, /fixed: map\(0\.2, vec2\(0, 1\), vec2\(2, 4\)\)/)
                }
                assert.equal(unparse(compile(saved)), saved, `${mode} stable`)
            }

            const negZero = compile([
                'search synth',
                'let v = -0',
                'let span = vec2(v, 1)',
                ...(inline ? ['let w = map(0.3, vec2(-1, 1), vec2(0, 5))'] : []),
                `return ${wrap('map(0.5, span, vec2(0, 10))')}`,
                'render(o0)'
            ].join('\n'))
            assert.deepEqual(negZero.diagnostics, [], `${mode} negZero`)
            const [, from] = readMapValues(unparse({ ...negZero, vars: [] }), inline)
            assert.ok(Object.is(from[0], -0), `${mode} negZero`)
        }
    })

    it('preserves local shadowing without capturing shadowed child lets, and enforces shared-part consensus', () => {
        for (const [inline, mode, wrap] of [
            [false, 'direct', expr => expr],
            [true, 'inline', expr => `{ c: ${expr}, other: o }`]
        ]) {
            // Local span shadows outer span -> stays span
            const localSpan = compile([
                'search synth',
                'let v = 0.4',
                'let span = vec2(v, 1)',
                'let o = 5',
                'if (true) {',
                '  let span = vec2(2, 3)',
                `  return ${wrap('map(0.5, span, vec2(0, 10))')}`,
                '}',
                'render(o0)'
            ].join('\n'))
            assert.deepEqual(localSpan.diagnostics, [], `${mode} localSpan`)
            const savedLocalSpan = unparse({ ...localSpan, vars: [] })
            assert.match(savedLocalSpan, /map\(0\.5, span, vec2\(0, 10\)\)/, `${mode} localSpan`)
            assert.deepEqual(readMapValues(savedLocalSpan.replace('2, 3', '4, 5'), inline), [0.5, [4, 5], [0, 10]])

            // Local v shadows outer v while outer span is detached -> MUST NOT capture local v = 0.9!
            for (const block of [
                'if (true) {\n  let v = 0.9\n  RETURN\n}',
                'maybe(1) {\n  let v = 0.9\n  RETURN\n}'
            ]) {
                const shadowedChild = compile([
                    'search synth',
                    'let v = 0.4',
                    'let span = vec2(v, 1)',
                    'let o = 5',
                    block.replace('RETURN', `return ${wrap('map(0.5, span, vec2(0, 10))')}`),
                    'render(o0)'
                ].join('\n'))
                assert.deepEqual(shadowedChild.diagnostics, [], `${mode} shadowedChild`)
                const savedAll = unparse({ ...shadowedChild, vars: [] })
                assert.match(savedAll, /map\(0\.5, vec2\(0\.4, 1\), vec2\(0, 10\)\)/, `${mode} shadowedChild vars=[]`)
                assert.deepEqual(readMapValues(savedAll, inline), [0.5, [0.4, 1], [0, 10]], `${mode} shadowedChild values`)

                const savedKeepV = unparse({ ...shadowedChild, vars: shadowedChild.vars.filter(item => item.name === 'v') })
                assert.match(savedKeepV, /map\(0\.5, vec2\(0\.4, 1\), vec2\(0, 10\)\)/, `${mode} shadowedChild keep outer v`)
                assert.deepEqual(readMapValues(savedKeepV, inline), [0.5, [0.4, 1], [0, 10]], `${mode} shadowedChild keepV values`)
            }

            // Shared part consensus and partial disagreement across spanA, spanB, and opposite scalar range
            const sharedTwo = (overrideLines, thirdUse = false) => {
                const program = compile([
                    'search synth',
                    'let v = 0.4',
                    'let u = 2',
                    'let spanA = vec2(v, 1)',
                    'let spanB = vec2(0, u)',
                    'let o = 5',
                    `part p { if (true) { return ${wrap('map(0.5, spanA, spanB)')} } }`,
                    'maybe(0) { use(p, _id: "first") }',
                    ...overrideLines,
                    'use(p, _id: "second")',
                    ...(thirdUse ? ['let v = 0.4', 'let spanA = vec2(v, 1)', 'use(p, _id: "third")'] : []),
                    'render(o0)'
                ].join('\n'))
                assert.deepEqual(program.diagnostics, [], `${mode} sharedTwo`)
                return unparse({ ...program, vars: [] })
            }
            assert.match(sharedTwo([]), /map\(0\.5, vec2\(0\.4, 1\), vec2\(0, 2\)\)/, `${mode} shared agree`)
            assert.match(sharedTwo(['let v = 0.9', 'let spanA = vec2(v, 1)']), /map\(0\.5, spanA, vec2\(0, 2\)\)/, `${mode} spanA disagrees`)
            assert.match(sharedTwo(['let v = 0.9', 'let spanA = vec2(v, 1)'], true), /map\(0\.5, spanA, vec2\(0, 2\)\)/, `${mode} spanA disagrees 3 uses`)
            assert.match(sharedTwo(['let u = 7', 'let spanB = vec2(0, u)']), /map\(0\.5, vec2\(0\.4, 1\), spanB\)/, `${mode} spanB disagrees`)
            if (inline) {
                assert.match(sharedTwo(['let v = 0.9', 'let spanA = vec2(v, 1)']), /other: 5/, `${mode} sibling preserved`)
            }

            const sharedOpp = overrideLines => {
                const program = compile([
                    'search synth',
                    'let v = 0.4',
                    'let w = 10',
                    'let span = vec2(v, 1)',
                    'let o = 5',
                    `part p { if (true) { return ${wrap('map(0.5, span, vec2(0, w))')} } }`,
                    'maybe(0) { use(p, _id: "first") }',
                    ...overrideLines,
                    'use(p, _id: "second")',
                    'render(o0)'
                ].join('\n'))
                assert.deepEqual(program.diagnostics, [], `${mode} sharedOpp`)
                return unparse({ ...program, vars: [] })
            }
            assert.match(sharedOpp([]), /map\(0\.5, vec2\(0\.4, 1\), vec2\(0, 10\)\)/, `${mode} sharedOpp agree`)
            assert.match(sharedOpp(['let v = 0.9', 'let span = vec2(v, 1)']), /map\(0\.5, span, vec2\(0, 10\)\)/, `${mode} sharedOpp span disagrees`)
            assert.match(sharedOpp(['let w = 8']), /map\(0\.5, vec2\(0\.4, 1\), vec2\(0, w\)\)/, `${mode} sharedOpp w disagrees`)
        }
    })

    it('requires matching bindings on tampered plans and excludes invalid or out-of-scope shapes', () => {
        const directTampered = compile('search synth\nlet v = 0.4\nlet span = vec2(v, 1)\nreturn map(0.5, span, vec2(0, 10))\nrender(o0)')
        assert.deepEqual(directTampered.diagnostics, [])
        findReturnPlan(directTampered).value.args[1]._varRef = 'other'
        assert.match(unparse({ ...directTampered, vars: [] }), /map\(0\.5, span, vec2\(0, 10\)\)/)

        const inlineTampered = compile('search synth\nlet v = 0.4\nlet span = vec2(v, 1)\nreturn { c: map(0.5, span, vec2(0, 10)) }\nrender(o0)')
        assert.deepEqual(inlineTampered.diagnostics, [])
        findReturnPlan(inlineTampered).value.properties.c.args[1]._varRef = 'other'
        assert.match(unparse({ ...inlineTampered, vars: [] }), /c: map\(0\.5, span, vec2\(0, 10\)\)/)

        const excluded = [
            ['nested signal in whole range direct', 'let x = 0.8\nlet v = 0.4\nlet span = vec2(abs(sin(v)), 1)\nreturn map(x, span, vec2(v, 10))', /map\(0\.8, span, vec2\(v, 10\)\)/],
            ['nested signal in whole range inline', 'let x = 0.8\nlet v = 0.4\nlet span = vec2(abs(sin(v)), 1)\nreturn { c: map(x, span, vec2(v, 10)) }', /c: map\(x, span, vec2\(v, 10\)\)/],
            ['math input direct with deeper signal inside span', 'let x = 0.8\nlet v = 0.4\nlet span = vec2(abs(sin(v)), 1)\nreturn map(sin(x), span, vec2(0, 10))', /map\(sin\(0\.8\), span, vec2\(0, 10\)\)/],
            ['snoise input inline with deeper signal inside span', 'let x = 0.8\nlet v = 0.4\nlet span = vec2(abs(sin(v)), 1)\nreturn { c: map(snoise(x), span, vec2(0, 10)) }', /c: map\(snoise\(x\), span, vec2\(0, 10\)\)/],
            ['deeper math inside span direct', 'let v = 0.4\nlet span = vec2(abs(sin(v)), 1)\nreturn map(0.5, span, vec2(0, 10))', /map\(0\.5, span, vec2\(0, 10\)\)/],
            ['deeper snoise inside span inline', 'let v = 0.4\nlet span = vec2(snoise(snoise(v)), 1)\nreturn { c: map(0.5, span, vec2(0, 10)) }', /c: map\(0\.5, span, vec2\(0, 10\)\)/],
            ['automation inside span direct', 'let m = midi(channel: 3)\nlet span = vec2(m, 1)\nreturn map(0.5, span, vec2(0, 10))', /map\(0\.5, span, vec2\(0, 10\)\)/],
            ['non-finite child inside span direct', 'let v = 1 / 0\nlet span = vec2(v, 1)\nreturn map(0.5, span, vec2(0, 10))', /map\(0\.5, span, vec2\(0, 10\)\)/],
            ['non-finite child inside span inline', 'let v = 1 / 0\nlet span = vec2(v, 1)\nreturn { c: map(0.5, span, vec2(0, 10)) }', /c: map\(0\.5, span, vec2\(0, 10\)\)/],
            ['non-vec2 child-let alias direct', 'let v = 0.4\nlet span = vec3(v, 1, 2)\nreturn map(0.5, span, vec2(0, 10))', /map\(0\.5, span, vec2\(0, 10\)\)/],
            ['non-vec2 opposite range inline', 'let v = 0.4\nlet span = vec2(v, 1)\nreturn { c: map(0.5, span, vec3(0, 1, 2)) }', /c: map\(0\.5, span, vec3\(0, 1, 2\)\)/],
            ['non-finite literal input direct', 'let v = 0.4\nlet span = vec2(v, 1)\nreturn map(1 / 0, span, vec2(0, 10))', /span, vec2\(0, 10\)/],
            ['4-arg map direct', 'let v = 0.4\nlet span = vec2(v, 1)\nreturn map(0.5, span, vec2(0, 10), true)', /map\(0\.5, span, vec2\(0, 10\), true\)/],
            ['4-arg map inline', 'let v = 0.4\nlet span = vec2(v, 1)\nreturn { c: map(0.5, span, vec2(0, 10), true) }', /c: map\(0\.5, span, vec2\(0, 10\), true\)/],
            ['named controls direct', 'let v = 0.4\nlet span = vec2(v, 1)\nreturn map(0.5, from: span, to: vec2(0, 10))', /from: span/],
            ['clamp keyword inline', 'let v = 0.4\nlet span = vec2(v, 1)\nreturn { c: map(0.5, span, vec2(0, 10), clamp: true) }', /span,\s*vec2\(0, 10\)/],
            ['nested object compiled', 'let v = 0.4\nlet span = vec2(v, 1)\nreturn { outer: { c: map(0.5, span, vec2(0, 10)) } }', /c: map\(0\.5, span, vec2\(0, 10\)\)/],
            ['nested object skipped', 'let v = 0.4\nlet span = vec2(v, 1)\nmaybe(0) { return { outer: { c: map(0.5, span, vec2(0, 10)) } } }', /c: map\(0\.5, span, vec2\(0, 10\)\)/],
            ['whole aliased map direct', 'let v = 0.4\nlet span = vec2(v, 1)\nlet m = map(0.5, span, vec2(0, 10))\nreturn m', /return m/],
            ['whole aliased map inline', 'let v = 0.4\nlet span = vec2(v, 1)\nlet m = map(0.5, span, vec2(0, 10))\nreturn { c: m }', /c: m/]
        ]

        for (const [label, body, pattern] of excluded) {
            const compiled = compile(`search synth\n${body}\nrender(o0)`)
            assert.deepEqual(compiled.diagnostics, [], label)
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, pattern, `expected exclusion for ${label}, got:\n${saved}`)
        }
    })
})
