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

describe('detached numeric controls in direct automation returns in compiled scene programs', () => {
    const cases = [
        {
            name: 'midi(channel: v)',
            expr: 'midi(channel: v)',
            type: 'Midi',
            field: 'channel',
            expectSaved: /return midi\(channel: 2\)/
        },
        {
            name: 'osc(speed: v)',
            expr: 'osc(speed: v)',
            type: 'Oscillator',
            field: 'speed',
            expectSaved: /return osc\(type: sine, speed: 2\)/
        },
        {
            name: 'audio(band: mid, channel: v)',
            expr: 'audio(band: mid, channel: v)',
            type: 'Audio',
            field: 'channel',
            expectSaved: /return audio\(band: mid, channel: 2\)/
        }
    ]

    for (const entry of cases) {
        it(`preserves detached numeric control in top-level return ${entry.name} with comments`, () => {
            const compiled = program([
                'search synth',
                'let v = 2',
                '// before return',
                `return /* inline */ ${entry.expr}`,
                'render(o0)'
            ].join('\n'))

            const live = unparse(compiled)
            assert.match(live, /\bv\b/)
            const edited = program(live.replace('let v = 2', 'let v = 5'))
            assert.equal(findReturn(edited)?.value?.type, entry.type)
            assert.equal(findReturn(edited)?.value?.[entry.field]?.value, 5)

            const detached = { ...compiled, vars: [] }
            const saved = unparse(detached)
            assert.match(saved, entry.expectSaved)
            assert.doesNotMatch(saved, /\bv\b/)
            assert.equal(saved.split('// before return').length, 2)
            assert.equal(saved.split('/* inline */').length, 2)

            const reopened = program(saved)
            assert.equal(findReturn(reopened)?.value?.type, entry.type)
            assert.equal(findReturn(reopened)?.value?.[entry.field]?.type, 'Number')
            assert.equal(findReturn(reopened)?.value?.[entry.field]?.value, 2)
            assert.equal(unparse(reopened), saved)

            assert.match(unparse(detached, {}, { visibleLets: ['v'] }), /\bv\b/)
            assert.equal(unparse(compiled), live)
        })

        it(`preserves detached numeric control in compiled if (true) return ${entry.name}`, () => {
            const compiled = program([
                'search synth',
                'let v = 2',
                'if (true) {',
                `  return ${entry.expr}`,
                '}',
                'render(o0)'
            ].join('\n'))

            const live = unparse(compiled)
            assert.match(live, /\bv\b/)
            const edited = program(live.replace('let v = 2', 'let v = 6'))
            assert.equal(findReturn(edited)?.value?.[entry.field]?.value, 6)

            const detached = { ...compiled, vars: [] }
            const saved = unparse(detached)
            assert.match(saved, entry.expectSaved)
            assert.doesNotMatch(saved, /\bv\b/)

            const reopened = program(saved)
            assert.equal(findReturn(reopened)?.value?.type, entry.type)
            assert.equal(findReturn(reopened)?.value?.[entry.field]?.value, 2)
            assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
            assert.equal(unparse(reopened), saved)
            assert.equal(unparse(compiled), live)
        })
    }

    it('preserves partial controls, inner comments, and local scope isolation', () => {
        // Partial detachment: detached channel resolves while visible default min stays editable
        const partial = program([
            'search synth',
            'let ch = 2',
            'let mn = 0',
            'return midi(channel: ch, min: mn)',
            'render(o0)'
        ].join('\n'))
        const partialSaved = unparse({ ...partial, vars: partial.vars.filter(x => x.name === 'mn') })
        assert.match(partialSaved, /return midi\(channel: 2, min: mn\)/)
        assert.doesNotMatch(partialSaved, /\bch\b/)
        const partialEdited = program(partialSaved.replace('let mn = 0', 'let mn = 0.25'))
        assert.equal(findReturn(partialEdited)?.value?.channel?.value, 2)
        assert.equal(findReturn(partialEdited)?.value?.min?.value, 0.25)
        assert.equal(unparse(program(partialSaved)), partialSaved)

        // All oscillator numeric controls detached together
        const oscAll = program([
            'search synth',
            'let lo = 0.2',
            'let hi = 0.8',
            'let sp = 2',
            'let off = 0.5',
            'let sd = 7',
            'return osc(type: noise1d, min: lo, max: hi, speed: sp, offset: off, seed: sd)',
            'render(o0)'
        ].join('\n'))
        const oscSaved = unparse({ ...oscAll, vars: [] })
        assert.match(oscSaved, /return osc\(type: noise1d, min: 0\.2, max: 0\.8, speed: 2, offset: 0\.5, seed: 7\)/)
        const oscReopened = program(oscSaved)
        assert.equal(findReturn(oscReopened)?.value?.min?.value, 0.2)
        assert.equal(findReturn(oscReopened)?.value?.max?.value, 0.8)
        assert.equal(findReturn(oscReopened)?.value?.speed?.value, 2)
        assert.equal(findReturn(oscReopened)?.value?.offset?.value, 0.5)
        assert.equal(findReturn(oscReopened)?.value?.seed?.value, 7)
        assert.equal(unparse(oscReopened), oscSaved)

        // Inner argument comment survives detachment
        const innerComment = program([
            'search synth',
            'let v = 2',
            'return midi(/* ch */ channel: v)',
            'render(o0)'
        ].join('\n'))
        const innerSaved = unparse({ ...innerComment, vars: [] })
        assert.equal(innerSaved.split('/* ch */').length, 2)
        assert.match(innerSaved, /channel: 2/)
        assert.doesNotMatch(innerSaved, /\bv\b/)
        assert.equal(findReturn(program(innerSaved))?.value?.channel?.value, 2)
        assert.equal(unparse(program(innerSaved)), innerSaved)

        // Local shadowing let stays visible in its own arm without leaking to sibling else arm
        const scoped = program([
            'search synth',
            'let v = 2',
            'if (true) {',
            '  if (false) {',
            '    return midi(channel: v)',
            '  }',
            '  let v = 4',
            '  return midi(channel: v)',
            '} else {',
            '  return audio(band: mid, channel: v)',
            '}',
            'render(o0)'
        ].join('\n'))
        const scopedSaved = unparse({ ...scoped, vars: [] })
        const scopedReopened = program(scopedSaved)
        assert.equal(scopedReopened.plans[0].then[0].then[0].value.channel.value, 2)
        assert.equal(scopedReopened.plans[0].then[2].value.channel.value, 4)
        assert.equal(scopedReopened.plans[0].else[0].value.channel.value, 2)
        assert.match(scopedSaved, /let v = 4[\s\S]*return midi\(channel: v\)[\s\S]*else \{[\s\S]*return audio\(band: mid, channel: 2\)/)
        assert.equal(unparse(scopedReopened), scopedSaved)
    })
})

describe('detached positional math in direct oscillator speed and offset', () => {
    const read = (text, field) => {
        const osc = findReturn(program(text.replace('maybe(0)', 'maybe(1)'))).value
        assert.equal(osc.type, 'Oscillator')
        const call = osc[field]
        assert.equal(call.type, 'Call')
        return [call.name, ...call.args.map(arg => {
            assert.equal(arg.type, 'Number')
            return arg.value
        })]
    }
    for (const [scope, body] of [
        ['direct', 'RETURN'], ['branch', 'if (true) { RETURN }'], ['active', 'maybe(1) { RETURN }'],
        ['skipped', 'maybe(0) { RETURN }'], ['part', 'part p { if (true) { RETURN } }\nuse(p)'],
        ['skipped part', 'part p { if (true) { RETURN } }\nmaybe(0) { use(p) }']
    ]) {
        it('keeps numeric arguments in ' + scope + ' returns', () => {
            for (const [field, expr] of [
                ['speed', 'sin(v)'], ['speed', 'pow(v, 2)'], ['offset', 'pow(v, 2)'],
                ['offset', '/* call */ pow(v, /* inner */ w) /* end */']
            ]) {
                const stmt = 'return osc(' + field + ': ' + expr + ')'
                const source = 'search synth\nlet v = 0.4\nlet w = 2\n' + body.replace('RETURN', stmt) + '\nrender(o0)'
                const original = program(source)
                for (const compiled of /part|maybe/.test(body) ? [original] : [original, structuredClone(original)]) {
                    const live = unparse(compiled)
                    assert.deepEqual(read(live.replace('v = 0.4', 'v = 0'), field), read(source.replace('v = 0.4', 'v = 0'), field))
                    const partial = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'w') })
                    assert.deepEqual(read(partial.replace('w = 2', 'w = 3'), field), read(source.replace('w = 2', 'w = 3'), field))
                    const saved = unparse({ ...compiled, vars: [] })
                    assert.deepEqual(read(saved, field), read(source, field))
                    if (compiled === original && expr.includes('/* call */')) {
                        for (const marker of ['/* call */', '/* inner */', '/* end */']) assert.equal(saved.split(marker).length, 2)
                    }
                    const reopened = program(saved)
                    assert.deepEqual(reopened.compileDecisions, original.compileDecisions)
                    if (body.includes('maybe(0)')) assert.equal(findReturn(reopened), null)
                    assert.equal(unparse(reopened), saved)
                    assert.equal(unparse(compiled), live)
                }
            }
        })
    }

    it('preserves the math argument next to a MIDI alias in source-free plans', () => {
        const compiled = program('search synth\nlet v = 0.4\nlet m = midi(channel: 3)\nreturn osc(speed: sin(v), offset: m)\nrender(o0)')
        const noSource = { ...compiled, ast: undefined, plans: compiled.plans.map(plan => ({ ...plan, source: undefined })) }
        const saved = unparse({ ...noSource, vars: [] })
        assert.deepEqual(read(saved, 'speed'), ['sin', 0.4])
        const reopened = program(saved)
        assert.equal(findReturn(reopened).value.offset.type, 'Midi')
        assert.equal(unparse(reopened), saved)
    })

    it('leaves local names editable and requires independent agreement across uses', () => {
        const local = program('search synth\nlet v = 4\nif (true) { let v = 1\nreturn osc(offset: sin(v)) }\nrender(o0)')
        const saved = unparse({ ...local, vars: [] })
        assert.deepEqual(read(saved.replace('v = 1', 'v = 2'), 'offset'), ['sin', 2])
        const save = n => unparse({ ...program('search synth\nlet v = 1\nlet w = 2\n' +
            'part p { if (true) { return osc(speed: pow(v, w), offset: cos(w)) } }\nmaybe(0) { use(p, _id: "first") }\n' +
            'let v = ' + n + '\nuse(p, _id: "last")\nrender(o0)'), vars: [] })
        assert.match(save(1), /speed: pow\(1, 2\), offset: cos\(2\)/)
        assert.match(save(3), /speed: pow\(v, 2\), offset: cos\(2\)/)
    })

    it('excludes deeper expressions, indirect calls, other controls and nonnumeric arguments', () => {
        for (const expression of ['osc(speed: sin(cos(v)))', 'osc(offset: sin(x: v))', 'osc(speed: foo(v))',
            'osc(speed: sin(v, 2))',
            'osc(speed: sin(m))', 'osc(offset: pow(z, 2))',
            'audio(band: mid, max: osc(speed: sin(v)))', 'osc(offset: s)']) {
            const compiled = program('search synth\nlet v = 1\nlet s = sin(v)\nlet m = midi(channel: 2)\nlet z = 1 / 0\nreturn ' +
                expression + '\nrender(o0)')
            assert.equal(unparse({ ...compiled, vars: [] }).split('return ')[1], unparse(compiled).split('return ')[1])
        }
    })
})

describe('detached math inputs on inline oscillator properties', () => {
    const read = text => findReturn(program(text.replace('maybe(0)', 'maybe(1)'))).value.properties.c

    for (const field of ['speed', 'offset']) {
        for (const [name, body] of [
            ['compiled', 'RETURN'], ['branch', 'if (true) { RETURN }'], ['active', 'maybe(1) { RETURN }'],
            ['skipped', 'maybe(0) { RETURN }'], ['part', 'part p { if (true) { RETURN } }\nuse(p)'],
            ['skipped part', 'part p { if (true) { RETURN } }\nmaybe(0) { use(p) }']
        ]) {
            it('restores ' + field + ' math in ' + name + ' returns', () => {
                const statement = 'return /* root */ { /* prop */ c: osc(' + field + ': /* call */ pow(/* base */ v, u), min: m) }'
                const compiled = program('search synth\nlet v = 0.4\nlet u = 2\nlet m = midi(channel: 3)\n' +
                    body.replace('RETURN', statement) + '\nrender(o0)')
                const live = unparse(compiled)
                assert.equal(read(live.replace('v = 0.4', 'v = 0.7'))[field].args[0].value, 0.7)
                const partial = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'u') })
                assert.deepEqual(read(partial.replace('u = 2', 'u = 3'))[field].args.map(arg => arg.value), [0.4, 3])
                const saved = unparse({ ...compiled, vars: [] })
                assert.deepEqual(read(saved)[field].args.map(arg => arg.value), [0.4, 2])
                assert.equal(read(saved).min.channel.value, 3)
                for (const marker of statement.match(/\/\*.*?\*\//g)) assert.equal(saved.split(marker).length, 2)
                const reopened = program(saved)
                assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                assert.equal(unparse(reopened), saved)
                assert.equal(unparse(compiled), live)
            })
        }
    }

    it('restores agreed arguments across skipped and active uses without replacing conflicting inputs', () => {
        const save = value => {
            const compiled = program('search synth\nlet v = 0.4\nlet u = 2\n' +
                'part p { if (true) { return {c: osc(speed: pow(v, u), offset: cos(v))} } }\n' +
                'maybe(0) { use(p, _id: "first") }\nlet u = ' + value + '\nuse(p, _id: "last")\nrender(o0)')
            return unparse({ ...compiled, vars: [] })
        }
        assert.match(save(2), /speed: pow\(0\.4, 2\), offset: cos\(0\.4\)/)
        assert.match(save(3), /speed: pow\(0\.4, u\), offset: cos\(0\.4\)/)
    })

    it('retains the input in source-free plans and respects visible bindings', () => {
        const compiled = program('search synth\nlet v = 1\nreturn {c: osc(speed: sin(v))}\nrender(o0)')
        const plans = compiled.plans.map(plan => ({ ...plan, source: undefined }))
        const saved = unparse({ ...compiled, plans, vars: [] })
        assert.match(saved, /speed: sin\(1\)/)
        assert.equal(read(saved).speed.args[0].value, 1)
        assert.match(unparse({ ...compiled, vars: [] }, {}, { visibleLets: ['v'] }), /sin\(v\)/)
    })

    it('preserves local bindings, unsupported controls and deeper expressions', () => {
        for (const body of [
            'if (true) { let v = 0.7\nreturn {c: osc(speed: sin(v))} }',
            'return {c: osc(speed: abs(sin(v)))}', 'return {c: osc(offset: sin(x: v))}',
            'return {c: osc(speed: unknown(v))}',
            'return {outer: {c: osc(speed: sin(v))}}', 'return {c: osc(offset: sin(v, 2))}'
        ]) {
            const compiled = program('search synth\nlet v = 0.4\n' + body + '\nrender(o0)')
            assert.match(unparse({ ...compiled, vars: [] }), /(?:sin|unknown)\((?:x: )?v\b/)
        }
    })
})

for (const inline of [false, true]) {
    const shape = inline ? 'inline' : 'direct'
    const wrap = expr => inline ? '{ /* prop */ c: ' + expr + ' }' : expr
    const read = text => {
        const value = findReturn(program(text.replace('maybe(0)', 'maybe(1)'))).value
        return inline ? value.properties.c : value
    }

    describe('detached math inputs on ' + shape + ' MIDI sensitivity', () => {
        for (const [name, body] of [
            ['compiled', 'RETURN'], ['branch', 'if (true) { RETURN }'], ['active', 'maybe(1) { RETURN }'],
            ['skipped', 'maybe(0) { RETURN }'], ['part', 'part p { if (true) { RETURN } }\nuse(p)'],
            ['skipped part', 'part p { if (true) { RETURN } }\nmaybe(0) { use(p) }']
        ]) {
            it('restores sensitivity arguments in ' + name + ' returns', () => {
                const statement = 'return /* root */ ' + wrap('midi(channel: 2, sensitivity: /* call */ pow(/* base */ v, u))')
                const compiled = program('search synth\nlet v = 0.4\nlet u = 2\n' +
                    body.replace('RETURN', statement) + '\nrender(o0)')
                const live = unparse(compiled)
                assert.equal(read(live.replace('v = 0.4', 'v = 0.7')).sensitivity.args[0].value, 0.7)
                const partial = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'u') })
                assert.deepEqual(read(partial.replace('u = 2', 'u = 3')).sensitivity.args.map(arg => arg.value), [0.4, 3])
                const saved = unparse({ ...compiled, vars: [] })
                assert.deepEqual(read(saved).sensitivity.args.map(arg => arg.value), [0.4, 2])
                assert.equal(read(saved).channel.value, 2)
                for (const marker of statement.match(/\/\*.*?\*\//g)) assert.equal(saved.split(marker).length, 2)
                const reopened = program(saved)
                assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                assert.equal(unparse(reopened), saved)
                assert.equal(unparse(compiled), live)
            })
        }

        it('restores agreed arguments across skipped and active uses and retains conflicts', () => {
            const save = value => {
                const compiled = program('search synth\nlet v = 0.4\nlet u = 2\n' +
                    'part p { if (true) { return ' + wrap('midi(channel: 2, sensitivity: pow(v, u))') + ' } }\n' +
                    'maybe(0) { use(p, _id: "first") }\nlet u = ' + value + '\nuse(p, _id: "last")\nrender(o0)')
                return unparse({ ...compiled, vars: [] })
            }
            assert.match(save(2), /sensitivity: pow\(0\.4, 2\)/)
            assert.match(save(3), /sensitivity: pow\(0\.4, u\)/)
        })

        it('retains the input in source-free plans and respects visible bindings', () => {
            const compiled = program('search synth\nlet v = 0.5\nreturn ' +
                wrap('midi(channel: 2, sensitivity: sin(v))') + '\nrender(o0)')
            const plans = compiled.plans.map(plan => ({ ...plan, source: undefined }))
            const saved = unparse({ ...compiled, plans, vars: [] })
            assert.match(saved, /sensitivity: sin\(0\.5\)/)
            assert.equal(read(saved).sensitivity.args[0].value, 0.5)
            assert.match(unparse({ ...compiled, vars: [] }, {}, { visibleLets: ['v'] }), /sin\(v\)/)
        })

        it('preserves local bindings, unsupported math and deeper expressions', () => {
            for (const body of [
                'if (true) { let v = 0.7\nreturn ' + wrap('midi(channel: 2, sensitivity: sin(v))') + ' }',
                'return ' + wrap('midi(channel: 2, sensitivity: abs(sin(v)))'),
                'return ' + wrap('midi(channel: 2, sensitivity: sin(x: v))'),
                'return ' + wrap('midi(channel: 2, sensitivity: unknown(v))'),
                'return ' + wrap('midi(channel: 2, sensitivity: sin(v, 2))')
            ]) {
                const compiled = program('search synth\nlet v = 0.4\n' + body + '\nrender(o0)')
                assert.match(unparse({ ...compiled, vars: [] }), /(?:sin|unknown)\((?:x: )?v\b/)
            }
        })
    })
}

for (const inline of [false, true]) {
    const shape = inline ? 'inline' : 'direct'
    const wrap = expr => inline ? '{ /* prop */ c: ' + expr + ' }' : expr
    const read = text => {
        const value = findReturn(program(text.replace('maybe(0)', 'maybe(1)'))).value
        return inline ? value.properties.c : value
    }

    for (const [prefix, field] of [
        ['midi(channel: 2, ', 'sensitivity'], ['midi(', 'channel'], ['audio(band: mid, ', 'channel']
    ]) {
        const control = signal => wrap(prefix + field + ': ' + signal + ')')
        describe('detached snoise inputs on ' + shape + ' ' + prefix.split('(')[0] + ' ' + field, () => {
            for (const [name, body] of [
                ['compiled', 'RETURN'], ['branch', 'if (true) { RETURN }'], ['active', 'maybe(1) { RETURN }'],
                ['skipped', 'maybe(0) { RETURN }'], ['part', 'part p { if (true) { RETURN } }\nuse(p)'],
                ['skipped part', 'part p { if (true) { RETURN } }\nmaybe(0) { use(p) }']
            ]) {
                it('restores snoise arguments in ' + name + ' returns', () => {
                    const statement = 'return /* root */ ' + control('/* call */ snoise(/* base */ v, u)')
                    const compiled = program('search synth\nlet v = 0.4\nlet u = 2\n' +
                        body.replace('RETURN', statement) + '\nrender(o0)')
                    const live = unparse(compiled)
                    assert.equal(read(live.replace('v = 0.4', 'v = 0.7'))[field].args[0].value, 0.7)
                    const partial = unparse({ ...compiled, vars: compiled.vars.filter(item => item.name === 'u') })
                    assert.deepEqual(read(partial.replace('u = 2', 'u = 3'))[field].args.map(arg => arg.value), [0.4, 3])
                    const saved = unparse({ ...compiled, vars: [] })
                    assert.deepEqual(read(saved)[field].args.map(arg => arg.value), [0.4, 2])
                    assert.equal(read(saved)[field].name, 'snoise')
                    for (const marker of statement.match(/\/\*.*?\*\//g)) assert.equal(saved.split(marker).length, 2)
                    const reopened = program(saved)
                    assert.deepEqual(reopened.compileDecisions, compiled.compileDecisions)
                    assert.equal(unparse(reopened), saved)
                    assert.equal(unparse(compiled), live)
                })
            }

            it('restores agreed arguments across skipped and active uses and retains conflicts', () => {
                const save = value => {
                    const compiled = program('search synth\nlet v = 0.4\nlet u = 2\n' +
                        'part p { if (true) { return ' + control('snoise(v, u)') + ' } }\n' +
                        'maybe(0) { use(p, _id: "first") }\nlet u = ' + value + '\nuse(p, _id: "last")\nrender(o0)')
                    return unparse({ ...compiled, vars: [] })
                }
                assert.match(save(2), /snoise\(0\.4, 2\)/)
                assert.match(save(3), /snoise\(0\.4, u\)/)
            })

            it('retains the input in source-free plans and respects visible bindings', () => {
                const compiled = program('search synth\nlet v = 0.5\nreturn ' +
                    control('snoise(v)') + '\nrender(o0)')
                const plans = compiled.plans.map(plan => ({ ...plan, source: undefined }))
                const saved = unparse({ ...compiled, plans, vars: [], ast: undefined })
                assert.match(saved, /snoise\(0\.5\)/)
                assert.equal(read(saved)[field].args[0].value, 0.5)
                assert.match(unparse({ ...compiled, vars: [] }, {}, { visibleLets: ['v'] }), /snoise\(v\)/)
            })

            it('preserves local bindings, unsupported calls and deeper expressions', () => {
                for (const body of [
                    'if (true) { let v = 0.7\nreturn ' + control('snoise(v)') + ' }',
                    'return ' + control('abs(snoise(v))'),
                    'return ' + control('snoise(x: v)'),
                    'return ' + control('unknown(v)'),
                    'return ' + control('snoise(v, 2, 3, 4, 5)')
                ]) {
                    const compiled = program('search synth\nlet v = 0.4\n' + body + '\nrender(o0)')
                    assert.match(unparse({ ...compiled, vars: [] }), /(?:snoise|unknown)\((?:x: )?v\b/)
                }
            })
        })
    }
}
