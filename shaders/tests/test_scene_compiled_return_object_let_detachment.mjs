import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { compile, unparse } from '../src/lang/index.js'

function returnedProperties(source) {
    const compiled = compile(source)
    assert.deepEqual(compiled.diagnostics, [])
    const first = compiled.plans[0]
    const plan = first.type === 'Branch' ? first.then.at(-1) : first
    assert.equal(plan.type, 'Return')
    assert.equal(plan.value.type, 'Object')
    return Object.entries(plan.value.properties).map(([key, node]) => [key, node.type, node.value])
}

describe('detached scalar object returns in compiled control flow', () => {
    for (const body of ['return /* data */ v', 'if (true) { return /* data */ v }']) {
        for (const keepSource of [true, false]) {
            it(`preserves ${body} with source metadata ${keepSource ? 'present' : 'removed'}`, () => {
                for (const literal of ['{a: 1, b: true}', '{a: -3.5, b: false, c: "ready"}']) {
                    const source = `search synth\nlet v = ${literal}\n${body}\nrender(o0)`
                    const original = compile(source)
                    const compiled = keepSource ? original : structuredClone(original)
                    const live = unparse(compiled)
                    assert.match(live, /return v\b/)
                    assert.deepEqual(returnedProperties(live.replace(literal, '{x: 0}')), [['x', 'Number', 0]])
                    const detached = { ...compiled, vars: [] }
                    const saved = unparse(detached)
                    assert.deepEqual(returnedProperties(saved), returnedProperties(source))
                    if (keepSource) assert.equal(saved.split('/* data */').length, 2)
                    assert.equal(unparse(compile(saved)), saved)
                    assert.match(unparse(detached, {}, { visibleLets: ['v'] }), /return v\b/)
                    assert.equal(unparse(compiled), live)
                }
            })
        }
    }

    it('keeps scalar component names only while their declarations are visible', () => {
        const compiled = compile('search synth\nlet n = 1\nlet v = {a: n, b: true}\nreturn v\nrender(o0)')
        assert.deepEqual(compiled.diagnostics, [])
        const partial = unparse({ ...compiled, vars: compiled.vars.filter(v => v.name === 'n') })
        assert.match(partial, /return \{a: n, b: true\}/)
        assert.deepEqual(returnedProperties(partial.replace('n = 1', 'n = 7'))[0], ['a', 'Number', 7])
        const saved = unparse({ ...compiled, vars: [] })
        assert.deepEqual(returnedProperties(saved)[0], ['a', 'Number', 1])
        assert.equal(unparse(compile(saved)), saved)
    })

    it('retains local bindings and leaves nested expressions alone', () => {
        const local = compile('search synth\nlet unused = 1\nif (true) { let v = {a: 1}\nreturn v }\nrender(o0)')
        assert.deepEqual(local.diagnostics, [])
        const saved = unparse({ ...local, vars: [] })
        assert.match(saved, /return v\b/)
        assert.deepEqual(returnedProperties(saved.replace('{a: 1}', '{b: false}')), [['b', 'Boolean', false]])
        const nested = compile('search synth\nlet v = {a: [1, 3]}\nreturn v\nrender(o0)')
        assert.deepEqual(nested.diagnostics, [])
        assert.match(unparse({ ...nested, vars: [] }), /return v\b/)
    })
})

describe('detached scalar properties in direct compiled object returns', () => {
    for (const branch of [false, true]) {
        for (const keepSource of [true, false]) {
            it(`recovers only hidden properties in a ${branch ? 'branch' : 'top-level'} return ${keepSource ? 'with' : 'without'} source`, () => {
                const expression = 'return /* data */ {a: /* first */ v, b: n, c: flag, d: 0 /* last */}'
                const original = compile([
                    'search synth', 'let v = 2', 'let n = "abc"', 'let flag = false',
                    branch ? `if (true) { ${expression} }` : expression, 'render(o0)'
                ].join('\n'))
                assert.deepEqual(original.diagnostics, [])
                const program = keepSource ? original : structuredClone(original)
                const live = unparse(program)
                assert.match(live, /a: v,\s*b: n,\s*c: flag/)
                const partial = unparse({ ...program, vars: program.vars.filter(v => v.name === 'n') })
                assert.match(partial, /a: 2,\s*b: n,\s*c: false/)
                assert.deepEqual(returnedProperties(partial.replace('"abc"', '"edit"'))[1], ['b', 'String', 'edit'])
                const detached = { ...program, vars: [] }
                const saved = unparse(detached)
                assert.deepEqual(returnedProperties(saved), [
                    ['a', 'Number', 2], ['b', 'String', 'abc'], ['c', 'Boolean', false], ['d', 'Number', 0]
                ])
                if (keepSource) {
                    for (const comment of ['/* data */', '/* first */', '/* last */']) {
                        assert.equal(saved.split(comment).length, 2)
                    }
                }
                assert.match(unparse(detached, {}, { visibleLets: ['v'] }), /a: v,/)
                assert.equal(unparse(compile(saved)), saved)
                assert.equal(unparse(program), live)
            })
        }
    }

    it('respects local bindings and does not guess unresolved names', () => {
        const program = compile('search synth\nlet unused = 2\nif (true) { let x = 1\nreturn {a: x} }\nrender(o0)')
        const saved = unparse({ ...program, vars: [] })
        assert.match(saved, /return \{a: x\}/)
        assert.deepEqual(returnedProperties(saved.replace('x = 1', 'x = 3')), [['a', 'Number', 3]])
        const unknown = compile('search synth\nreturn {a: unknown}\nrender(o0)')
        assert.match(unparse(unknown), /return \{a: unknown\}/)
    })
})

describe('direct vector properties in compiled returns', () => {
    function readPosition(source) {
        const compiled = compile(source)
        assert.deepEqual(compiled.diagnostics, [])
        const first = compiled.plans[0]
        const plan = first.type === 'Branch' ? first.then.at(-1) : first
        const position = plan.value.properties.pos
        assert.equal(position.type, 'Call')
        return [position.name, position.args.map(arg => arg.value)]
    }

    for (const [scope, wrap] of [
        ['top-level', statement => statement],
        ['branch', statement => `if (true) { ${statement} }`]
    ]) {
        it(`restores a detached ${scope} vector field with its comments`, () => {
            const body = wrap('return /* result */ {/* position */ pos: v, on: true /* end */}')
            for (const values of [[1, 2], [0, -1, 2], [0.125, 0.25, 0.5, 1]]) {
                const name = `vec${values.length}`
                const literal = `${name}(${values.join(', ')})`
                const compiled = compile(`search synth\nlet v = ${literal}\n${body}\nrender(o0)`)
                assert.deepEqual(compiled.diagnostics, [])
                const live = unparse(compiled)
                assert.match(live, /pos: v\b/)
                assert.deepEqual(readPosition(live.replace(literal, 'vec2(7, 8)')), ['vec2', [7, 8]])
                const detached = { ...compiled, vars: [] }
                const saved = unparse(detached)
                assert.deepEqual(readPosition(saved), [name, values])
                assert.match(saved, /on: true/)
                for (const comment of ['/* result */', '/* position */', '/* end */']) assert.equal(saved.split(comment).length, 2)
                assert.equal(unparse(compile(saved)), saved)
                assert.match(unparse(detached, {}, { visibleLets: ['v'] }), /pos: v\b/)
                assert.equal(unparse(compiled), live)
            }
        })
    }

    it('keeps surviving scalar components and local vectors editable', () => {
        const compiled = compile('search synth\nlet x = 0.25\nlet v = vec2(x, 0.5)\nreturn {pos: v}\nrender(o0)')
        assert.deepEqual(compiled.diagnostics, [])
        const partial = unparse({ ...compiled, vars: compiled.vars.filter(variable => variable.name === 'x') })
        assert.deepEqual(readPosition(partial.replace('x = 0.25', 'x = 0.75')), ['vec2', [0.75, 0.5]])
        assert.deepEqual(readPosition(unparse({ ...compiled, vars: [] })), ['vec2', [0.25, 0.5]])
        const local = compile('search synth\nlet v = vec2(0, 0)\nif (true) { let v = vec2(1, 2)\nreturn {pos: v} }\nrender(o0)')
        assert.deepEqual(local.diagnostics, [])
        const saved = unparse({ ...local, vars: [] })
        assert.match(saved, /pos: v\b/)
        assert.deepEqual(readPosition(saved.replace('vec2(1, 2)', 'vec2(3, 4)')), ['vec2', [3, 4]])
    })

    it('preserves mixed scalar fields and detached vector fields without parser metadata', () => {
        const original = compile('search synth\nlet v = vec3(1, 2, 3)\nlet flag = false\nreturn {pos: v, enabled: flag}\nrender(o0)')
        assert.deepEqual(original.diagnostics, [])
        const copy = structuredClone(original)
        const saved = unparse({ ...copy, vars: [] })
        assert.deepEqual(readPosition(saved), ['vec3', [1, 2, 3]])
        assert.match(saved, /enabled: false/)
        assert.equal(unparse(compile(saved)), saved)
    })

    it('restores a vector without changing a sibling scalar or color', () => {
        const compiled = compile('search synth\nlet v = vec2(0.5, 0.8)\nlet tint = #ff008080\nlet a = 2\nreturn {pos: v, tint: tint, count: a}\nrender(o0)')
        assert.deepEqual(compiled.diagnostics, [])
        const saved = unparse({ ...compiled, vars: [] })
        assert.deepEqual(readPosition(saved), ['vec2', [0.5, 0.8]])
        const reopened = compile(saved)
        const fields = reopened.plans[0].value.properties
        assert.equal(fields.tint.type, 'Color')
        assert.deepEqual(fields.tint.value, compiled.plans[0].value.properties.tint.value)
        assert.equal(fields.count.value, 2)
        assert.equal(unparse(reopened), saved)
    })
})

function returnFields(source) {
    const compiled = compile(source.replace('maybe(0)', 'maybe(1)'))
    assert.deepEqual(compiled.diagnostics, [])
    const first = compiled.plans[0]
    const plan = first.type === 'Branch' ? first.then.at(-1) : first
    assert.equal(plan.type, 'Return')
    return plan.value.properties
}

describe('detached map properties in direct returns', () => {
    const values = source => {
        const { c } = returnFields(source)
        assert.equal(c.type, 'Call')
        assert.equal(c.name, 'map')
        assert.equal(c.args.length, 3)
        const [x, from, to] = c.args
        assert.equal(x.type, 'Number')
        for (const range of [from, to]) {
            assert.equal(range.name, 'vec2')
            assert.equal(range.args.length, 2)
        }
        return [x.value, ...from.args.map(n => n.value), ...to.args.map(n => n.value)]
    }
    for (const body of ['RETURN', 'if (true) { RETURN }', 'maybe(1) { RETURN }', 'maybe(0) { RETURN }']) {
        it('retains finite input and ranges in ' + body, () => {
            const statement = 'return /* result */ {/* input */ c: v, on: true /* end */}'
            const original = compile('search synth\nlet v = map(0.4, vec2(0, 1), vec2(0, 10))\n' +
                body.replace('RETURN', statement) + '\nrender(o0)')
            assert.deepEqual(original.diagnostics, [])
            for (const compiled of body.includes('maybe') ? [original] : [original, structuredClone(original)]) {
                const live = unparse(compiled)
                assert.deepEqual(values(live.replace('0.4', '0').replace('0, 10', '10, -2')), [0, 0, 1, 10, -2])
                const saved = unparse({ ...compiled, vars: [] })
                assert.deepEqual(values(saved), [0.4, 0, 1, 0, 10])
                assert.equal(returnFields(saved).on.value, true)
                if (compiled === original) {
                    for (const note of ['/* result */', '/* input */', '/* end */']) assert.equal(saved.split(note).length, 2)
                }
                const reopened = compile(saved)
                assert.deepEqual(reopened.diagnostics, [])
                assert.deepEqual(reopened.compileDecisions, original.compileDecisions)
                if (body.includes('maybe(0)')) assert.ok(!reopened.plans.some(plan => plan.type === 'Return'))
                assert.equal(unparse(reopened), saved)
                assert.equal(unparse(compiled), live)
            }
        })
    }

    it('preserves local references and compares shared ranges independently of locations', () => {
        const local = compile('search synth\nlet v = 1\nif (true) { let v = map(-1, vec2(-2, 0), vec2(2, 1))\nreturn {c: v} }\nrender(o0)')
        assert.deepEqual(local.diagnostics, [])
        const saved = unparse({ ...local, vars: [] })
        assert.match(saved, /c: v\b/)
        assert.deepEqual(values(saved.replace('2, 1', '4, 1')), [-1, -2, 0, 4, 1])
        const save = n => {
            const result = compile('search synth\nlet v = map(1, vec2(0, 1), vec2(0, 2))\nlet b = false\n' +
                'part p { if (true) { return {c: v, on: b} } }\nmaybe(0) { use(p, _id: "first") }\n' +
                'let v = map(1, vec2(0, 1), vec2(0, ' + n + '))\nuse(p, _id: "last")\nrender(o0)')
            assert.deepEqual(result.diagnostics, [])
            return unparse({ ...result, vars: [] })
        }
        assert.match(save(2), /c: map\(1, vec2\(0, 1\), vec2\(0, 2\)\)/)
        assert.match(save(3), /c: v, on: false/)
    })

    it('only restores direct map aliases with a scalar input and two positional numeric vec2 ranges', () => {
        const save = args => {
            const compiled = compile('search synth\nlet x = 0\nlet r = vec2(0, 1)\nlet v = map(' + args + ')\nreturn {c: v}\nrender(o0)')
            assert.deepEqual(compiled.diagnostics, [])
            return unparse({ ...compiled, vars: [] })
        }
        assert.deepEqual(values(save('x, vec2(0, 1), vec2(0, 2)')), [0, 0, 1, 0, 2])
        assert.deepEqual(values(save('1, vec2(x, 1), vec2(0, 2)')), [1, 0, 1, 0, 2])
        for (const args of ['1', '1, vec2(0, 1), vec2(0, 2), true', '1, from: vec2(0, 1), to: vec2(0, 2)',
            'midi(channel: 1), vec2(0, 1), vec2(0, 2)', 'sin(x), vec2(0, 1), vec2(0, 2)', '1, r, vec2(0, 2)',
            '1, vec2(sin(x), 1), vec2(0, 2)', '1, vec3(0, 1, 2), vec2(0, 2)', '1, vec2(0, 1), vec2(0, 1 / 0)']) {
            assert.match(save(args), /c: v\b/)
        }
        for (const expr of ['{outer: {c: v}}', '{c: map(x, vec2(0, 1), vec2(0, 2), true)}']) {
            const compiled = compile('search synth\nlet x = 1\nlet v = map(1, vec2(0, 1), vec2(0, 2))\nreturn ' + expr + '\nrender(o0)')
            assert.deepEqual(compiled.diagnostics, [])
            assert.equal(unparse({ ...compiled, vars: [] }).split('return ')[1], unparse(compiled).split('return ')[1])
        }
    })
})

describe('detached range components of returned map properties', () => {
    const read = source => {
        const { c } = returnFields(source)
        assert.equal(c.name, 'map')
        const [x, from, to] = c.args
        const vector = arg => {
            assert.equal(arg.name, 'vec2')
            assert.deepEqual(arg.args.map(n => n.type), ['Number', 'Number'])
            return arg.args.map(n => n.value)
        }
        return [x.value, vector(from), vector(to)]
    }
    for (const body of ['RETURN', 'if (true) { RETURN }', 'maybe(0) { RETURN }', 'maybe(1) { RETURN }']) {
        it('preserves inline range components and siblings in ' + body, () => {
            for (const expr of ['map(0.5, vec2(0, v), vec2(0, 10))', 'map(0, vec2(0, 1), vec2(v, 0))',
                'map(0.5, /* from */ vec2(/* first */ v, w /* end */), vec2(w, /* last */ v))']) {
                const source = 'search synth\nlet v = 0.4\nlet w = 2\n' +
                    body.replace('RETURN', 'return {/* field */ c: ' + expr + ', on: true}') + '\nrender(o0)'
                const original = compile(source)
                assert.deepEqual(original.diagnostics, [])
                for (const compiled of body.includes('maybe') ? [original] : [original, structuredClone(original)]) {
                    const live = unparse(compiled)
                    assert.deepEqual(read(live.replace('v = 0.4', 'v = 0')), read(source.replace('v = 0.4', 'v = 0')))
                    const partial = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'w') })
                    assert.deepEqual(read(partial.replace('w = 2', 'w = 4')), read(source.replace('w = 2', 'w = 4')))
                    const saved = unparse({ ...compiled, vars: [] })
                    assert.deepEqual(read(saved), read(source))
                    assert.equal(returnFields(saved).on.value, true)
                    if (compiled === original && expr.includes('/* from */')) {
                        for (const marker of ['/* field */', '/* from */', '/* first */', '/* end */', '/* last */']) {
                            assert.equal(saved.split(marker).length, 2)
                        }
                    }
                    const reopened = compile(saved)
                    assert.deepEqual(reopened.diagnostics, [])
                    assert.deepEqual(reopened.compileDecisions, original.compileDecisions)
                    if (body.includes('maybe(0)')) assert.ok(!reopened.plans.some(plan => plan.type === 'Return'))
                    assert.equal(unparse(reopened), saved)
                    assert.equal(unparse(compiled), live)
                }
            }
        })
    }

    it('keeps local edits and preserves shared disagreement', () => {
        const local = compile('search synth\nlet v = 1\nif (true) { let v = 2\nreturn {c: map(0, vec2(v, 1), vec2(0, 10))} }\nrender(o0)')
        assert.deepEqual(local.diagnostics, [])
        const saved = unparse({ ...local, vars: [] })
        assert.match(saved, /vec2\(v, 1\)/)
        assert.deepEqual(read(saved.replace('v = 2', 'v = 4')), [0, [4, 1], [0, 10]])
        const save = n => {
            const compiled = compile('search synth\nlet v = 1\nlet w = 2\n' +
                'part p { if (true) { return {c: map(0, vec2(v, 1), vec2(0, 10)), other: w} } }\n' +
                'maybe(0) { use(p, _id: "first") }\nlet v = ' + n + '\nuse(p, _id: "last")\nrender(o0)')
            assert.deepEqual(compiled.diagnostics, [])
            return unparse({ ...compiled, vars: [] })
        }
        assert.match(save(1), /c: map\(0, vec2\(1, 1\), vec2\(0, 10\)\), other: 2/)
        assert.match(save(3), /c: map\(0, vec2\(v, 1\), vec2\(0, 10\)\), other: 2/)
    })

    it('requires the component binding to match the returned property', () => {
        const program = compile('search synth\nlet v = 0.4\nreturn {c: map(0.5, vec2(0, v), vec2(0, 10))}\nrender(o0)')
        assert.deepEqual(program.diagnostics, [])
        program.plans[0].value.properties.c.args[1].args[1]._varRef = 'other'
        assert.match(unparse({ ...program, vars: [] }), /c: map\(0\.5, vec2\(0, v\), vec2\(0, 10\)\)/)
    })

    it('keeps the same binding in the map input and a range component', () => {
        const compiled = compile('search synth\nlet v = 2\nreturn {c: map(v, vec2(0, v), vec2(0, 10))}\nrender(o0)')
        assert.deepEqual(compiled.diagnostics, [])
        assert.deepEqual(read(unparse(compiled).replace('v = 2', 'v = 4')), [4, [0, 4], [0, 10]])
        const saved = unparse({ ...compiled, vars: [] })
        assert.doesNotMatch(saved, /\bv\b/)
        assert.deepEqual(read(saved), [2, [0, 2], [0, 10]])
        assert.equal(unparse(compile(saved)), saved)
    })

    it('leaves extra arguments, named controls, automation and nested object properties alone', () => {
        for (const expr of ['map(v, vec2(0, v), vec2(0, 10), true)', 'map(0, vec2(v, 1), to: vec2(0, 10))',
            'map(0, vec2(v, 1), vec2(0, 10), false)', 'map(0, vec2(v, 1), vec2(midi(channel: 2), 2))',
            'map(0, vec2(v, 1 / 0), vec2(0, 1))', '{d: map(0, vec2(v, 1), vec2(0, 1))}']) {
            const compiled = compile('search synth\nlet v = 2\nreturn {c: ' + expr + '}\nrender(o0)')
            assert.deepEqual(compiled.diagnostics, [])
            assert.equal(unparse({ ...compiled, vars: [] }).split('return ')[1], unparse(compiled).split('return ')[1])
        }
    })
})

describe('detached numeric components in inline call properties', () => {
    const values = (source, name) => {
        const { c } = returnFields(source)
        assert.equal(c.type, 'Call')
        assert.equal(c.name, name)
        return c.args.map(arg => {
            assert.equal(arg.type, 'Number')
            return arg.value
        })
    }
    for (const body of ['RETURN', 'if (true) { RETURN }', 'maybe(1) { RETURN }', 'maybe(0) { RETURN }']) {
        it('keeps numeric components editable in ' + body, () => {
            for (const [expr, expected] of [
                ['rgb(v, 0.2, 0.3)', [0.4, 0.2, 0.3]],
                ['rgba(/* x */ v, 0, w, v /* end */)', [0.4, 0, -2, 0.4]],
                ['hsl(0.5, v, 1)', [0.5, 0.4, 1]],
                ['vec2(v, 0.9)', [0.4, 0.9]],
                ['vec3(1, w, v)', [1, -2, 0.4]],
                ['vec4(/* x */ v, w, 0, v /* end */)', [0.4, -2, 0, 0.4]]
            ]) {
                const name = expr.slice(0, expr.indexOf('('))
                const statement = 'return {/* field */ c: ' + expr + ', on: true}'
                const original = compile('search synth\nlet v = 0.4\nlet w = -2\n' +
                    body.replace('RETURN', statement) + '\nrender(o0)')
                assert.deepEqual(original.diagnostics, [])
                for (const compiled of body.includes('maybe') ? [original] : [original, structuredClone(original)]) {
                    const live = unparse(compiled)
                    assert.deepEqual(values(live.replace('v = 0.4', 'v = 0'), name), expected.map(x => x === 0.4 ? 0 : x))
                    const partial = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'w') })
                    assert.deepEqual(values(partial.replace('w = -2', 'w = 5'), name), expected.map(x => x === -2 ? 5 : x))
                    const saved = unparse({ ...compiled, vars: [] })
                    assert.deepEqual(values(saved, name), expected)
                    assert.equal(returnFields(saved).on.value, true)
                    if (compiled === original && expected.length === 4) {
                        for (const note of ['/* field */', '/* x */', '/* end */']) assert.equal(saved.split(note).length, 2)
                    }
                    const reopened = compile(saved)
                    assert.deepEqual(reopened.diagnostics, [])
                    assert.deepEqual(reopened.compileDecisions, original.compileDecisions)
                    if (body.includes('maybe(0)')) assert.ok(!reopened.plans.some(plan => plan.type === 'Return'))
                    assert.equal(unparse(reopened), saved)
                    assert.equal(unparse(compiled), live)
                }
            }
        })
    }

    it('preserves local edits and handles whole-vector aliases alongside inline properties', () => {
        const result = compile('search synth\nlet v = 1\nlet p = vec2(2, 3)\n' +
            'if (true) { let v = 4\nreturn {c: vec2(v, 5), pos: p} }\nrender(o0)')
        assert.deepEqual(result.diagnostics, [])
        const saved = unparse({ ...result, vars: [] })
        assert.match(saved, /vec2\(v, 5\)/)
        assert.deepEqual(values(saved.replace('v = 4', 'v = 9'), 'vec2'), [9, 5])
        const pos = returnFields(saved).pos
        assert.equal(pos.name, 'vec2')
        assert.deepEqual(pos.args.map(n => n.value), [2, 3])
    })

    it('requires agreement across skipped and live uses', () => {
        const save = x => {
            const result = compile('search synth\nlet v = 1\nlet w = 2\n' +
                'part p { if (true) { return {c: vec2(v, w), on: w} } }\nmaybe(0) { use(p, _id: "first") }\n' +
                'let v = ' + x + '\nuse(p, _id: "last")\nrender(o0)')
            assert.deepEqual(result.diagnostics, [])
            return unparse({ ...result, vars: [] })
        }
        assert.match(save(1), /c: vec2\(1, 2\), on: 2/)
        assert.match(save(3), /c: vec2\(v, 2\), on: 2/)
    })

    it('keeps local color arguments and whole color aliases independent', () => {
        const result = compile('search synth\nlet v = 1\nlet p = rgb(0.1, 0.2, 0.3)\n' +
            'if (true) { let v = 0.4\nreturn {c: hsl(v, 0.5, 0.1), tint: p} }\nrender(o0)')
        assert.deepEqual(result.diagnostics, [])
        const saved = unparse({ ...result, vars: [] })
        assert.match(saved, /hsl\(v, 0.5, 0.1\)/)
        assert.deepEqual(values(saved.replace('v = 0.4', 'v = 0.9'), 'hsl'), [0.9, 0.5, 0.1])
        const tint = returnFields(saved).tint
        assert.equal(tint.name, 'rgb')
        assert.deepEqual(tint.args.map(n => n.value), [0.1, 0.2, 0.3])
    })

    it('resolves each shared color channel independently', () => {
        const save = x => {
            const result = compile('search synth\nlet v = 1\nlet w = 0.5\n' +
                'part p { if (true) { return {c: rgb(v, w, 0)} } }\nmaybe(0) { use(p, _id: "first") }\n' +
                'let v = ' + x + '\nuse(p, _id: "last")\nrender(o0)')
            assert.deepEqual(result.diagnostics, [])
            return unparse({ ...result, vars: [] })
        }
        assert.match(save(1), /c: rgb\(1, 0\.5, 0\)/)
        assert.match(save(0), /c: rgb\(v, 0\.5, 0\)/)
    })

    it('leaves unsupported calls, nested objects and automation untouched', () => {
        for (const expr of ['rgb(v, 1)', 'rgba(v, 0, 1)', 'hsl(h: v, s: 0.5, l: 0.2)',
            'rgb(m, 0, 1)', '{d: hsl(v, 0, 1)}', 'vec2(v)', 'vec2(v, 1, 2)', 'vec2(x: v, y: 2)', 'vec2(m, 0)', 'other(v, 0)', '{d: vec2(v, 0)}']) {
            const result = compile('search synth\nlet v = 1\nlet m = midi(channel: 3)\nreturn {c: ' + expr + '}\nrender(o0)')
            assert.deepEqual(result.diagnostics, [])
            assert.equal(unparse({ ...result, vars: [] }).split('return ')[1], unparse(result).split('return ')[1])
        }
    })
})

describe('detached color operands in inline colorMix properties', () => {
    const mix = source => {
        const { c } = returnFields(source)
        assert.equal(c.type, 'Call')
        assert.equal(c.name, 'colorMix')
        const [a, b, amount] = c.args
        assert.deepEqual([a.type, b.type, amount.type], ['Color', 'Color', 'Number'])
        return [a.value, b.value, amount.value]
    }
    for (const body of ['RETURN', 'if (true) { RETURN }', 'maybe(1) { RETURN }', 'maybe(0) { RETURN }']) {
        it('restores color aliases with a literal amount in ' + body, () => {
            for (const expr of ['colorMix(v, #778899, 0.25)', 'colorMix(#001122, v, 0)',
                'colorMix(/* first */ v, /* second */ w, 0.5 /* end */)']) {
                const statement = 'return {/* mix */ c: ' + expr + ', on: true}'
                const source = 'search synth\nlet v = #123456\nlet w = #ff008080\n' +
                    body.replace('RETURN', statement) + '\nrender(o0)'
                const original = compile(source)
                assert.deepEqual(original.diagnostics, [])
                for (const compiled of body.includes('maybe') ? [original] : [original, structuredClone(original)]) {
                    const live = unparse(compiled)
                    assert.deepEqual(mix(live.replace('#123456', '#abcdef')), mix(source.replace('#123456', '#abcdef')))
                    const partial = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'w') })
                    assert.deepEqual(mix(partial.replace('#ff008080', '#012345')), mix(source.replace('#ff008080', '#012345')))
                    const saved = unparse({ ...compiled, vars: [] })
                    assert.deepEqual(mix(saved), mix(source))
                    if (compiled === original && expr.includes('/* first */')) {
                        for (const note of ['/* mix */', '/* first */', '/* second */', '/* end */']) assert.equal(saved.split(note).length, 2)
                    }
                    const reopened = compile(saved)
                    assert.deepEqual(reopened.diagnostics, [])
                    assert.deepEqual(reopened.compileDecisions, original.compileDecisions)
                    if (body.includes('maybe(0)')) assert.ok(!reopened.plans.some(plan => plan.type === 'Return'))
                    assert.equal(unparse(reopened), saved)
                    assert.equal(unparse(compiled), live)
                }
            }
        })
    }

    it('keeps a local color editable and requires agreement on the shared colorMix call', () => {
        const source = 'search synth\nlet v = #123456\nif (true) { let v = #abcdef\n' +
            'return {c: colorMix(v, #778899, 0.25)} }\nrender(o0)'
        const local = compile(source)
        assert.deepEqual(local.diagnostics, [])
        const saved = unparse({ ...local, vars: [] })
        assert.match(saved, /colorMix\(v,/)
        assert.deepEqual(mix(saved.replace('#abcdef', '#fedcba')), mix(source.replace('#abcdef', '#fedcba')))
        const save = color => {
            const program = compile('search synth\nlet v = #123456\nlet w = #778899\n' +
                'part p { if (true) { return {c: colorMix(v, w, 0.25)} } }\nmaybe(0) { use(p, _id: "first") }\n' +
                'let v = ' + color + '\nuse(p, _id: "last")\nrender(o0)')
            assert.deepEqual(program.diagnostics, [])
            return unparse({ ...program, vars: [] })
        }
        assert.match(save('#123456'), /colorMix\(#123456, #778899, 0\.25\)/)
        assert.match(save('#abcdef'), /colorMix\(v, w, 0\.25\)/)
    })

    it('retains literal and amount siblings when the color is detached', () => {
        const source = 'search synth\nlet v = #123456\nlet amount = 0.75\n' +
            'return {c: colorMix(v, #fff, 0.25), d: colorMix(#abc, #def, amount), fixed: colorMix(#fff, #000, 0)}\nrender(o0)'
        const compiled = compile(source)
        assert.deepEqual(compiled.diagnostics, [])
        const saved = unparse({ ...compiled, vars: [] })
        assert.deepEqual(mix(saved), mix(source))
        const { d, fixed } = returnFields(saved)
        assert.equal(d.args[2].value, 0.75)
        assert.equal(fixed.args[2].value, 0)
        assert.equal(unparse(compile(saved)), saved)
    })

    it('keeps unsupported shapes and nonliteral amounts unchanged', () => {
        const scalarAmount = compile('search synth\nlet v = #123456\nlet t = 0.25\nreturn {c: colorMix(v, #778899, t)}\nrender(o0)')
        assert.deepEqual(scalarAmount.diagnostics, [])
        assert.match(unparse({ ...scalarAmount, vars: [] }), /colorMix\(#123456, #778899, 0\.25\)/)
        for (const expr of ['colorMix(v, #778899, amount: 0.25)', 'colorMix(v, #778899, 0.25, rgb)',
            'colorMix(v, #778899, m)', 'colorMix(v, #778899, midi(channel: 3))', 'colorMix(v, #778899, 1 / 0)', '{d: colorMix(v, #778899, 0.25)}']) {
            const compiled = compile('search synth\nlet v = #123456\nlet t = 0.25\nlet m = midi(channel: 3)\nreturn {c: ' + expr + '}\nrender(o0)')
            assert.deepEqual(compiled.diagnostics, [])
            assert.equal(unparse({ ...compiled, vars: [] }).split('return ')[1], unparse(compiled).split('return ')[1])
        }
    })
})
