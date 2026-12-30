import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { compile, unparse } from '../src/lang/index.js'

function program(source) {
    const compiled = compile(source)
    assert.deepEqual(compiled.diagnostics, [])
    return compiled
}

function findReturn(compiled) {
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

describe('detached automation components in direct vector returns', () => {
    const cases = [
        {
            name: 'vec2(m, 0.5) with midi(channel: 3)',
            varName: 'm',
            decl: 'let m = midi(channel: 3)',
            editedDecl: 'let m = midi(channel: 7)',
            expr: 'vec2(m, 0.5)',
            vecName: 'vec2',
            argIndex: 0,
            expectSaved: /return vec2\(midi\(channel: 3\), 0\.5\)/,
            verifyReopened: arg => {
                assert.equal(arg?.type, 'Midi')
                assert.equal(arg?.channel?.value, 3)
            },
            verifyEdited: arg => {
                assert.equal(arg?.type, 'Midi')
                assert.equal(arg?.channel?.value, 7)
            }
        },
        {
            name: 'vec3(m, 0.2, 0.8) with midi(channel: 3)',
            varName: 'm',
            decl: 'let m = midi(channel: 3)',
            editedDecl: 'let m = midi(channel: 6)',
            expr: 'vec3(m, 0.2, 0.8)',
            vecName: 'vec3',
            argIndex: 0,
            expectSaved: /return vec3\(midi\(channel: 3\), 0\.2, 0\.8\)/,
            verifyReopened: arg => {
                assert.equal(arg?.type, 'Midi')
                assert.equal(arg?.channel?.value, 3)
            },
            verifyEdited: arg => {
                assert.equal(arg?.type, 'Midi')
                assert.equal(arg?.channel?.value, 6)
            }
        },
        {
            name: 'vec3(0.2, o, 0.8) with osc(type: tri, speed: 2)',
            varName: 'o',
            decl: 'let o = osc(type: tri, speed: 2)',
            editedDecl: 'let o = osc(type: saw, speed: 4)',
            expr: 'vec3(0.2, o, 0.8)',
            vecName: 'vec3',
            argIndex: 1,
            expectSaved: /return vec3\(0\.2, osc\(type: tri, speed: 2\), 0\.8\)/,
            verifyReopened: arg => {
                assert.equal(arg?.type, 'Oscillator')
                assert.equal(arg?.oscType?.name, 'tri')
                assert.equal(arg?.speed?.value, 2)
            },
            verifyEdited: arg => {
                assert.equal(arg?.type, 'Oscillator')
                assert.equal(arg?.oscType?.name, 'saw')
                assert.equal(arg?.speed?.value, 4)
            }
        },
        {
            name: 'vec4(0.1, 0.2, a, 1) with audio(band: mid, channel: 2)',
            varName: 'a',
            decl: 'let a = audio(band: mid, channel: 2)',
            editedDecl: 'let a = audio(band: high, channel: 4)',
            expr: 'vec4(0.1, 0.2, a, 1)',
            vecName: 'vec4',
            argIndex: 2,
            expectSaved: /return vec4\(0\.1, 0\.2, audio\(band: mid, channel: 2\), 1\)/,
            verifyReopened: arg => {
                assert.equal(arg?.type, 'Audio')
                assert.equal(arg?.band?.name, 'mid')
                assert.equal(arg?.channel?.value, 2)
            },
            verifyEdited: arg => {
                assert.equal(arg?.type, 'Audio')
                assert.equal(arg?.band?.name, 'high')
                assert.equal(arg?.channel?.value, 4)
            }
        }
    ]

    for (const entry of cases) {
        it(`preserves detached automation component in top-level compiled return ${entry.name} with comments`, () => {
            const compiled = program([
                'search synth',
                entry.decl,
                '// before return',
                `return /* inline */ ${entry.expr}`,
                'render(o0)'
            ].join('\n'))

            const live = unparse(compiled)
            assert.match(live, new RegExp(`\\b${entry.varName}\\b`))
            const edited = program(live.replace(new RegExp(`^let ${entry.varName} = .+$`, 'm'), entry.editedDecl))
            entry.verifyEdited(findReturn(edited).value.args[entry.argIndex])

            const detached = { ...compiled, vars: [] }
            const saved = unparse(detached)
            assert.match(saved, entry.expectSaved)
            assert.doesNotMatch(saved, new RegExp(`\\b${entry.varName}\\b`))
            assert.equal(saved.split('// before return').length, 2)
            assert.equal(saved.split('/* inline */').length, 2)

            const reopened = program(saved)
            assert.equal(findReturn(reopened)?.value?.name, entry.vecName)
            entry.verifyReopened(findReturn(reopened).value.args[entry.argIndex])
            assert.equal(unparse(reopened), saved)

            assert.match(unparse(detached, {}, { visibleLets: [entry.varName] }), new RegExp(`\\b${entry.varName}\\b`))
            assert.equal(unparse(compiled), live)
        })

        it(`preserves detached automation component in active maybe(1) return ${entry.name}`, () => {
            const compiled = program([
                'search synth',
                entry.decl,
                'maybe(1) {',
                `  return ${entry.expr}`,
                '}',
                'render(o0)'
            ].join('\n'))

            const live = unparse(compiled)
            assert.match(live, new RegExp(`\\b${entry.varName}\\b`))
            const edited = program(live.replace(new RegExp(`^let ${entry.varName} = .+$`, 'm'), entry.editedDecl))
            entry.verifyEdited(findReturn(edited).value.args[entry.argIndex])

            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, entry.expectSaved)
            assert.doesNotMatch(saved, new RegExp(`\\b${entry.varName}\\b`))

            const reopened = program(saved)
            assert.equal(findReturn(reopened)?.value?.name, entry.vecName)
            entry.verifyReopened(findReturn(reopened).value.args[entry.argIndex])
            assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
            assert.equal(unparse(reopened), saved)
        })

        it(`preserves detached automation component in skipped maybe(0) return ${entry.name} without taking skipped branches`, () => {
            const compiled = program([
                'search synth',
                entry.decl,
                'maybe(0) {',
                `  return ${entry.expr}`,
                '}',
                'render(o0)'
            ].join('\n'))

            const enable = source => source.replace('maybe(0)', 'maybe(1)')
            const saved = unparse({ ...compiled, vars: [] })
            assert.match(saved, entry.expectSaved)
            assert.doesNotMatch(saved, new RegExp(`\\b${entry.varName}\\b`))

            const reopened = program(saved)
            assert.deepEqual(reopened.plans[0].then, [])
            assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
            assert.equal(unparse(reopened), saved)

            const enabled = program(enable(saved))
            assert.equal(findReturn(enabled)?.value?.name, entry.vecName)
            entry.verifyReopened(findReturn(enabled).value.args[entry.argIndex])
        })
    }

    it('preserves mixed components, partial visibility, inner comments, local scope, no-source compiled plans and shared-part consensus', () => {
        // Mixed detached numeric + automation components + partial inner visibility
        const mixed = program([
            'search synth',
            'let ch = 3',
            'let m = midi(channel: ch)',
            'let y = 0.25',
            'return vec3(m, y, 0.8)',
            'render(o0)'
        ].join('\n'))
        const keepCh = unparse({ ...mixed, vars: mixed.vars.filter(x => x.name === 'ch') })
        assert.match(keepCh, /return vec3\(midi\(channel: ch\), 0\.25, 0\.8\)/)
        assert.equal(findReturn(program(keepCh.replace('let ch = 3', 'let ch = 9')))?.value?.args?.[0]?.channel?.value, 9)
        const dropAll = unparse({ ...mixed, vars: [] })
        assert.match(dropAll, /return vec3\(midi\(channel: 3\), 0\.25, 0\.8\)/)
        assert.equal(unparse(program(dropAll)), dropAll)

        // Inner argument comment in vector return stays idempotent
        const commented = program([
            'search synth',
            'let m = midi(channel: 3)',
            'return vec3(/* first */ m, 0.2, 0.8)',
            'render(o0)'
        ].join('\n'))
        const commentSaved = unparse({ ...commented, vars: [] })
        assert.equal(commentSaved.split('/* first */').length, 2)
        assert.match(commentSaved, /midi\(channel: 3, mode: velocity, min: 0, max: 1, sensitivity: 1\)/)
        assert.doesNotMatch(commentSaved, /\bm\b/)
        assert.equal(findReturn(program(commentSaved))?.value?.args?.[0]?.channel?.value, 3)
        assert.equal(unparse(program(commentSaved)), commentSaved)

        // Local shadowing in compiled if/else and structured maybe
        const scopedCompiled = program([
            'search synth',
            'let m = midi(channel: 3)',
            'if (true) {',
            '  let m = midi(channel: 7)',
            '  return vec3(m, 0.2, 0.8)',
            '} else {',
            '  return vec3(m, 0.2, 0.8)',
            '}',
            'render(o0)'
        ].join('\n'))
        const scopedSaved = unparse({ ...scopedCompiled, vars: [] })
        assert.match(scopedSaved, /let m = midi\(channel: 7\)[\s\S]*return vec3\(m, 0\.2, 0\.8\)[\s\S]*else \{[\s\S]*return vec3\(midi\(channel: 3\), 0\.2, 0\.8\)/)
        assert.equal(unparse(program(scopedSaved)), scopedSaved)

        const scopedStructured = program([
            'search synth',
            'let m = midi(channel: 3)',
            'maybe(1) {',
            '  if (false) { return vec3(m, 0.2, 0.8) }',
            '  let m = midi(channel: 7)',
            '  return vec3(m, 0.2, 0.8)',
            '}',
            'render(o0)'
        ].join('\n'))
        const scopedStructSaved = unparse({ ...scopedStructured, vars: [] })
        assert.match(scopedStructSaved, /if \(false\) \{\s*return vec3\(midi\(channel: 3\), 0\.2, 0\.8\)/)
        assert.match(scopedStructSaved, /let m = midi\(channel: 7\)[\s\S]*return vec3\(m, 0\.2, 0\.8\)/)
        assert.equal(unparse(program(scopedStructSaved)), scopedStructSaved)

        // No-source compiled return also recovers detached automation component
        const noSource = program([
            'search synth',
            'let m = midi(channel: 3)',
            'return vec3(m, 0.2, 0.8)',
            'render(o0)'
        ].join('\n'))
        const strippedSaved = unparse({
            ...noSource,
            vars: [],
            plans: noSource.plans.map(p => ({ ...p, source: undefined }))
        })
        assert.match(strippedSaved, /return vec3\(midi\(channel: 3\), 0\.2, 0\.8\)/)
        assert.equal(findReturn(program(strippedSaved))?.value?.args?.[0]?.channel?.value, 3)

        // Shared part across skipped and live uses: per-component consensus
        const sharedConflict = program([
            'search synth',
            'let m = midi(channel: 3)',
            'let y = 0.2',
            'part p { if (true) { return vec3(m, y, 0.8) } }',
            'maybe(0) { use(p, _id: "skipped") }',
            'let m = midi(channel: 7)',
            'use(p, _id: "live")',
            'render(o0)'
        ].join('\n'))
        const conflictSaved = unparse({ ...sharedConflict, vars: [] })
        assert.match(conflictSaved, /return vec3\(m, 0\.2, 0\.8\)/)
        assert.doesNotMatch(conflictSaved, /\by\b/)

        const sharedMatch = program([
            'search synth',
            'let m = midi(channel: 3)',
            'part p { if (true) { return vec3(m, 0.2, 0.8) } }',
            'maybe(0) { use(p, _id: "skipped") }',
            'use(p, _id: "live")',
            'render(o0)'
        ].join('\n'))
        const matchSaved = unparse({ ...sharedMatch, vars: [] })
        assert.match(matchSaved, /return vec3\(midi\(channel: 3\), 0\.2, 0\.8\)/)
        assert.doesNotMatch(matchSaved, /\bm\b/)
        assert.equal(unparse(program(matchSaved)), matchSaved)

        const colorCall = program([
            'search synth',
            'let m = midi(channel: 3)',
            'return rgb(m, 0.2, 0.8)',
            'render(o0)'
        ].join('\n'))
        const colorSaved = unparse({ ...colorCall, vars: [] })
        assert.match(colorSaved, /return rgb\(midi\(channel: 3\), 0\.2, 0\.8\)/)
        assert.equal(findReturn(program(colorSaved)).value.args[0].channel.value, 3)
    })
})

describe('detached automation in positional color returns', () => {
    for (const [expression, decl, edit, type, index, field] of [
        ['rgb(v, 0.2, 0.8)', 'midi(channel: 3)', 'midi(channel: 7)', 'Midi', 0, 'channel'],
        ['rgba(1, 0, 0, v)', 'osc(type: sine, speed: 2)', 'osc(type: sine, speed: 4)', 'Oscillator', 3, 'speed'],
        ['hsl(1, v, 0.8)', 'audio(band: mid, channel: 2)', 'audio(band: high, channel: 4)', 'Audio', 1, 'channel']
    ]) {
        for (const body of ['RETURN', 'if (true) { RETURN }', 'maybe(1) { RETURN }', 'maybe(0) { RETURN }']) {
            it('preserves ' + expression + ' in ' + body, () => {
                const statement = 'return /* color */ ' + expression.replace('v', '/* control */ v')
                const original = program('search synth\nlet v = ' + decl + '\n' + body.replace('RETURN', statement) + '\nrender(o0)')
                const read = source => {
                    const call = findReturn(program(source.replace('maybe(0)', 'maybe(1)'))).value
                    assert.equal(call.name, expression.split('(')[0])
                    const arg = call.args[index]
                    assert.equal(arg.type, type)
                    return arg[field].value
                }
                const copies = body.includes('maybe') ? [original] : [original, structuredClone(original)]
                for (const compiled of copies) {
                    const live = unparse(compiled)
                    assert.equal(read(live.replace(decl, edit)), type === 'Midi' ? 7 : 4)
                    const saved = unparse({ ...compiled, vars: [] })
                    assert.equal(read(saved), type === 'Midi' ? 3 : 2)
                    if (compiled === original) {
                        for (const comment of ['/* color */', '/* control */']) assert.equal(saved.split(comment).length, 2)
                    }
                    const reopened = program(saved)
                    if (body.includes('maybe(0)')) assert.equal(findReturn(reopened), null)
                    assert.deepEqual(reopened.compileDecisions, original.compileDecisions)
                    assert.equal(unparse(reopened), saved)
                    assert.equal(unparse(compiled), live)
                }
            })
        }
    }

    it('leaves other calls and incorrect arities unchanged', () => {
        for (const call of ['other(v, 0.2, 0.8)', 'rgb(v, 0.2)', 'hsl(v, 0.2, 0.8, 1)']) {
            const compiled = program('search synth\nlet v = midi(channel: 3)\nreturn ' + call + '\nrender(o0)')
            assert.ok(unparse({ ...compiled, vars: [] }).includes('return ' + call))
        }
    })

    it('preserves local names and detaches only components that agree across part uses', () => {
        const local = program('search synth\nlet v = midi(channel: 3)\nif (true) { let v = midi(channel: 5)\nreturn rgb(v, 0, 1) }\nrender(o0)')
        const saved = unparse({ ...local, vars: [] })
        assert.match(saved, /return rgb\(v, 0, 1\)/)
        assert.equal(findReturn(program(saved.replace('channel: 5', 'channel: 7'))).value.args[0].channel.value, 7)
        const save = channel => {
            const compiled = program('search synth\nlet v = midi(channel: 3)\nlet y = 0.2\n' +
                'part p { if (true) { return rgb(v, y, 0.8) } }\nmaybe(0) { use(p, _id: "first") }\n' +
                'let v = midi(channel: ' + channel + ')\nuse(p, _id: "last")\nrender(o0)')
            return unparse({ ...compiled, vars: [] })
        }
        assert.match(save(3), /rgb\(midi\(channel: 3\), 0\.2, 0\.8\)/)
        assert.match(save(7), /rgb\(v, 0\.2, 0\.8\)/)
    })
})

describe('automation in fully named HSL returns', () => {
    for (const body of ['RETURN', 'if (true) { RETURN }', 'maybe(1) { RETURN }', 'maybe(0) { RETURN }']) {
        it('preserves named controls in ' + body, () => {
            const read = source => {
                const active = program(source.replace('maybe(0)', 'maybe(1)'))
                const { h, s, l } = findReturn(active).value.kwargs
                assert.deepEqual([h.type, s.type, l.type], ['Midi', 'Oscillator', 'Audio'])
                return [h.channel.value, s.speed.value, l.band.name]
            }
            for (const call of ['hsl(h: v, s: w, l: a)', 'hsl(l: a, /* hue */ h: v, s: w /* end */)']) {
                const result = program('search synth\nlet v = midi(channel: 3)\nlet w = osc(speed: 2)\nlet a = audio(band: mid)\n' +
                    body.replace('RETURN', 'return ' + call) + '\nrender(o0)')
                const copies = body.includes('maybe') ? [result] : [result, structuredClone(result)]
                for (const compiled of copies) {
                    const live = unparse(compiled)
                    assert.deepEqual(read(live.replace('channel: 3', 'channel: 7')), [7, 2, 'mid'])
                    const partial = unparse({ ...compiled, vars: compiled.vars.filter(variable => variable.name === 'w') })
                    assert.deepEqual(read(partial.replace('speed: 2', 'speed: 5')), [3, 5, 'mid'])
                    const saved = unparse({ ...compiled, vars: [] })
                    assert.deepEqual(read(saved), [3, 2, 'mid'])
                    if (compiled === result && call.includes('/* hue */')) {
                        for (const note of ['/* hue */', '/* end */']) assert.equal(saved.split(note).length, 2)
                    }
                    const reopened = program(saved)
                    if (body.includes('maybe(0)')) assert.equal(findReturn(reopened), null)
                    assert.deepEqual(reopened.compileDecisions, result.compileDecisions)
                    assert.equal(unparse(reopened), saved)
                    assert.equal(unparse(compiled), live)
                }
            }
        })
    }

    it('keeps local and disagreeing part names while restoring matching and numeric arguments', () => {
        const local = program('search synth\nlet v = midi(channel: 3)\nif (true) { let v = midi(channel: 5)\nreturn hsl(h: v) }\nrender(o0)')
        const saved = unparse({ ...local, vars: [] })
        assert.match(saved, /h: v\b/)
        assert.equal(findReturn(program(saved.replace('channel: 5', 'channel: 7'))).value.kwargs.h.channel.value, 7)
        const save = n => {
            const original = program('search synth\nlet v = midi(channel: 3)\nlet s = 0.2\n' +
                'part p { if (true) { return hsl(h: v, s: s, l: 0.8) } }\nmaybe(0) { use(p, _id: "first") }\n' +
                'let v = midi(channel: ' + n + ')\nuse(p, _id: "last")\nrender(o0)')
            return unparse({ ...original, vars: [] })
        }
        const match = findReturn(program(save(3))).value.kwargs
        assert.equal(match.h.channel.value, 3)
        assert.equal(match.s.value, 0.2)
        assert.match(save(7), /h: v,\s+s: 0\.2/)
    })
})
