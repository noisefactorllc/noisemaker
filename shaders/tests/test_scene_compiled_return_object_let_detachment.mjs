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
