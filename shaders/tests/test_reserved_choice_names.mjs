#!/usr/bin/env node

// A parameter's own choice names win over the DSL's state values. The
// unparser writes choices by bare name, so `geometry: seed` and `channel: a`
// have to compile back to the choice, not to the `seed` or `a` state value.

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import sacredGeometry from '../effects/synth/sacredGeometry/definition.js'
import noise from '../effects/synth/noise/definition.js'
import osc2d from '../effects/synth/osc2d/definition.js'
import palette from '../effects/filter/palette/definition.js'
import noise3d from '../effects/synth3d/noise3d/definition.js'
import renderLit3d from '../effects/render/renderLit3d/definition.js'
import { migrate, MIGRATION_REVISION } from '../src/lang/migration.js'
import { parse } from '../src/lang/parser.js'
import channel from '../effects/filter/channel/definition.js'
import { compile, unparse } from '../src/lang/index.js'
import { lex } from '../src/lang/lexer.js'
import { mergeIntoEnums } from '../src/lang/enums.js'
import { registerOp, withOpsMap } from '../src/lang/ops.js'
import { registerStarterOps } from '../src/lang/validator.js'
import { registerEffect } from '../src/runtime/registry.js'
import { stdEnums } from '../src/lang/std_enums.js'

function register(namespace, effect) {
    registerEffect(effect.func, effect)
    registerEffect(`${namespace}.${effect.func}`, effect)
    registerOp(`${namespace}.${effect.func}`, {
        name: effect.func,
        // Mirror CanvasRenderer.registerEffectWithRuntime's arg mapping.
        args: Object.entries(effect.globals).map(([name, spec]) => ({
            name,
            type: spec.type,
            default: spec.default,
            enum: spec.enum || spec.enumPath || (spec.choices ? `${namespace}.${effect.func}.${name}` : undefined),
            enumPath: spec.enum || spec.enumPath,
            min: spec.min,
            max: spec.max,
            uniform: spec.uniform,
            choices: spec.choices
        }))
    })
}

register('synth', sacredGeometry)
register('synth', noise)
await mergeIntoEnums({ synth: { noise: { type: noise.globals.type.choices } } })
register('filter', channel)
register('filter', palette)
register('synth', osc2d)
register('synth3d', noise3d)
register('render', renderLit3d)
registerStarterOps(['noise3d', 'synth3d.noise3d'])
registerOp('synth.enumProbe', { args: [{ name: 'mode', type: 'member', enumPath: 'color', default: 'color.mono' }] })
registerStarterOps(['synth.enumProbe', 'synth.osc2d', 'sacredGeometry', 'synth.sacredGeometry', 'noise', 'synth.noise'])

const stepArgs = (compiled, op) => compiled.plans
    .flatMap(plan => plan.chain)
    .find(step => step.op === op).args

const channelA = stdEnums.channel.a.value ?? stdEnums.channel.a

describe('choice names that shadow state values', () => {
    test('an inline choice named `seed` selects the choice', () => {
        const compiled = compile('search synth\nsacredGeometry(geometry: seed).write(o0)\nrender(o0)')
        assert.equal(stepArgs(compiled, 'synth.sacredGeometry').geometry, sacredGeometry.globals.geometry.choices.seed)
    })

    test('an enum member named `a` selects the member', () => {
        const compiled = compile('search synth, filter\nsacredGeometry().channel(channel: a).write(o0)\nrender(o0)')
        assert.equal(stepArgs(compiled, 'filter.channel').channel, channelA)
    })

    test('the unparsed program compiles back to the same choices', () => {
        const source = 'search synth, filter\nsacredGeometry(geometry: seed).channel(channel: a).write(o0)\nrender(o0)'
        const again = compile(unparse(compile(source), {}, {}))
        assert.equal(stepArgs(again, 'synth.sacredGeometry').geometry, sacredGeometry.globals.geometry.choices.seed)
        assert.equal(stepArgs(again, 'filter.channel').channel, channelA)
    })

    test('a state value still binds a parameter that has no such choice', () => {
        const compiled = compile('search synth\nsacredGeometry(scale: seed).write(o0)\nrender(o0)')
        assert.equal(typeof stepArgs(compiled, 'synth.sacredGeometry').scale?.fn, 'function')
    })
})

describe('identifier names inherited by the keyword table', () => {
    for (const name of ['toString', 'valueOf', 'constructor', 'hasOwnProperty', '__proto__']) {
        test(`${name} lexes as an identifier`, () => {
            assert.equal(lex(name)[0].type, 'IDENT')
        })

        test(`${name} can bind an effect argument`, () => {
            const compiled = compile(`search synth\nlet ${name} = 2\nnoise(scaleX: ${name}).write(o0)\nrender(o0)`)
            assert.deepEqual(compiled.diagnostics, [])
            assert.deepEqual(stepArgs(compiled, 'synth.noise').scaleX, { _varRef: name, value: 2 })
        })
    }

    test('a prototype-property name lexes as a member segment', () => {
        assert.deepEqual(lex('oscKind.toString').map(token => token.type), ['IDENT', 'DOT', 'IDENT', 'EOF'])
    })

    test('an unknown prototype-property member reaches condition validation', () => {
        const compiled = compile('search synth\nnoise().write(o0)\nif (oscKind.toString) { noise().write(o1) }\nrender(o0)')
        assert.deepEqual(compiled.diagnostics.map(({ code, message }) => ({ code, message })), [
            { code: 'S001', message: "Unknown enum path: 'oscKind.toString'" }
        ])
    })

    test('reserved words still lex as keywords', () => {
        const source = 'let render write write3d true false if elif else break continue return search subchain'
        assert.deepEqual(lex(source).map(token => token.type), [
            'LET', 'RENDER', 'WRITE', 'WRITE3D', 'TRUE', 'FALSE', 'IF', 'ELIF',
            'ELSE', 'BREAK', 'CONTINUE', 'RETURN', 'SEARCH', 'SUBCHAIN', 'EOF'
        ])
    })
})

describe('typed enum arguments', () => {
    test('color imports before registration follow the definition’s argument order and values', async () => {
        for (const id of ['synth/noise', 'synth/perlin', 'synth/bitwise', 'filter/glyphMap', 'filter/sine',
            'synth3d/cell3d', 'synth3d/noise3d', 'synth3d/shape3d']) {
            const [namespace, name] = id.split('/')
            const { default: definition } = await import(`../effects/${id}/definition.js`)
            const { globals } = typeof definition === 'function' ? new definition() : definition
            const before = Object.keys(globals).slice(0, Object.keys(globals).indexOf('colorMode'))
            const args = before.map(() => '1, ').join('')
            for (const [key, { value }] of Object.entries(stdEnums.color)) {
                const member = Object.keys(globals.colorMode.choices).find(k => globals.colorMode.choices[k] === value)
                const input = `search ${namespace}\nmigration 9\n${name}(${args}color.${key}).write(o0)\nrender(o0)`
                const result = withOpsMap(Object.create(null), () => migrate(input))
                const expected = input.replace('migration 9', `migration ${MIGRATION_REVISION}`)
                assert.equal(result.source, member ? expected.replace(`color.${key}`, member) : expected, id)
            }
        }
    })

    const program = body => `search synth, filter\n${body}.write(o0)\nrender(o0)`
    const checked = source => {
        const compiled = compile(source)
        assert.deepEqual(compiled.diagnostics, [], source)
        return compiled
    }

    test('only a recognized bare oscillator kind selects the value overload', () => {
        const first = arg => parse(lex(program(`noise(scaleX: osc(${arg}))`))).plans[0].chain[0].kwargs.scaleX
        for (const name of Object.keys(stdEnums.oscKind)) {
            assert.equal(first(name).type, 'Oscillator')
            assert.equal(first(name).oscType.name, name)
        }
        assert.equal(first('oscKind.saw').type, 'Oscillator')
        assert.equal(first('3').type, 'Call')
        assert.equal(first('frequency').type, 'Call')
        assert.equal(first('constructor').type, 'Call')
        assert.deepEqual(first('').oscType, { type: 'Ident', name: 'sine' })
    })

    for (const [path, makeCall, op, field, expected] of [
        ['channel.b', v => `noise().channel(${v})`, 'filter.channel', 'channel', 2],
        ['color.rgb', v => `enumProbe(mode: ${v})`, 'synth.enumProbe', 'mode', 1],
        ['oscType.linear', v => `osc2d(${v})`, 'synth.osc2d', 'oscType', 1],
        ['palette.afterimage', v => `noise().palette(index: ${v})`, 'filter.palette', 'index', stdEnums.palette.afterimage.value],
        ['oscKind.saw', v => `noise(scaleX: osc(${v}))`, 'synth.noise', 'scaleX.oscType', 2],
        ['midiMode.pressure', v => `noise(scaleX: midi(1, ${v}))`, 'synth.noise', 'scaleX.mode', 9],
        ['midiZone.upper', v => `noise(scaleX: midi(zone: ${v}, mode: pitchBend))`, 'synth.noise', 'scaleX.zone', 1],
        ['audioBand.high', v => `noise(scaleX: osc(speed: audio(${v})))`, 'synth.noise', 'scaleX.speed.band', 2],
        ['synth.noise.type.linear', v => `noise(${v})`, 'synth.noise', 'type', 1]
    ]) {
        test(`${path} compiles and is emitted bare in a typed slot`, () => {
            const bare = path.split('.').at(-1)
            const value = source => field.split('.').reduce((v, k) => v[k], stepArgs(checked(source), op))
            for (const arg of [path, bare]) {
                const source = program(makeCall(arg))
                assert.equal(value(source), expected)
                const written = unparse(checked(source))
                assert.ok(!written.includes(path), written)
                assert.match(written, new RegExp(`\\b${bare}\\b`))
                assert.equal(value(written), expected)
                const migrated = migrate(source.replace('\n', `\nmigration ${MIGRATION_REVISION - 1}\n`)).source
                assert.ok(migrated.includes(makeCall(bare)), migrated)
                assert.equal(value(migrated), expected)
                assert.equal(migrate(migrated).changed, false)
            }
        })
    }

    test('a qualified render choice uses the namespace without turning render() into a value', () => {
        const source = `search synth3d, render\nmigration ${MIGRATION_REVISION - 1}\nnoise3d().renderLit3d(shape: render.renderLit3d.shape.sphere).write(o0)\nrender(o0)`
        const compiled = checked(source)
        for (const text of [migrate(source).source, unparse(compiled)]) {
            assert.match(text, /shape: sphere\b/)
            assert.equal(stepArgs(checked(text), 'render.renderLit3d').shape, 1)
        }
        assert.throws(() => parse(lex(program('noise(scaleX: render(o0))'))))
        assert.throws(() => parse(lex(program('noise(scaleX: render.renderLit3d())'))))
    })

    test('members take precedence only inside their typed slots', () => {
        const source = program('let sine = 3\nlet linear = 4\nlet b = 1\nlet other = 3\nlet wave = osc(sine)\nlet start = noise(linear, scaleX: sine, scaleY: wave)\nstart().channel(b).channel(other)')
        for (const text of [source, unparse(checked(source))]) {
            const compiled = checked(text)
            const args = stepArgs(compiled, 'synth.noise')
            assert.equal(args.type, 1)
            assert.equal(args.scaleX.value ?? args.scaleX, 3)
            assert.equal(args.scaleY.oscType, 0)
            assert.deepEqual(compiled.plans[0].chain.filter(s => s.op === 'filter.channel').map(s => s.args.channel), [2, 3])
        }
    })

    test('errors name the parameter and its choices', () => {
        for (const [call, param, names] of [
            ['noise(scaleX: osc(type: missing))', 'type', ['sine', 'noise2d']],
            ['noise(scaleX: audio(missing))', 'band', ['low', 'raw']],
            ['noise().channel(missing)', 'channel', ['r', 'g', 'b', 'a']],
            ['noise(type: missing)', 'type', ['linear', 'hermite']]
        ]) {
            const { diagnostics } = compile(program(call))
            assert.equal(diagnostics.length, 1)
            for (const word of [param, 'missing', ...names]) assert.match(diagnostics[0].message, new RegExp(`\\b${word}\\b`))
        }
    })
})

describe('enum names across source-preserving constructs', () => {
    const source = body => `search synth, filter\nseed 7\n${body}\nrender(o0)`
    const check = (text, verify) => {
        const original = compile(text)
        const saved = unparse(original)
        const migrated = migrate(text).source
        for (const output of [saved, migrated]) {
            assert.doesNotMatch(output, /(?:channel|oscKind|synth\.noise\.type|midiMode|audioBand)\./)
            const result = compile(output)
            assert.deepEqual(result.diagnostics, [], output)
            verify(result)
        }
        assert.deepEqual(original.diagnostics, [], text)
        verify(original)
        assert.equal(unparse(compile(saved)), saved)
    }

    test('part parameters and picks retain typed names and numeric bindings', () => {
        check(source('part p {\n let linear = 4\n noise(type: pick(synth.noise.type.linear, linear), scaleX: linear)\n .channel(channel.b)\n}\nuse(p, linear: 3).write(o0)'), result => {
            const args = stepArgs(result, 'synth.noise')
            assert.equal(args.type, 1)
            assert.equal(args.scaleX.value ?? args.scaleX, 3)
            assert.equal(stepArgs(result, 'filter.channel').channel, 2)
        })
    })

    test('nested descriptor picks preserve their members under shadowing', () => {
        check(source('let tri = 4\nnoise(scaleX: osc(type: pick(oscKind.tri, tri), speed: audio(band: audioBand.mid))).write(o0)'), result => {
            const value = stepArgs(result, 'synth.noise').scaleX
            assert.equal(value.oscType, 1)
            assert.equal(value.speed.band, 1)
        })
    })

    test('a let named for an enum cannot capture a qualified member', () => {
        check(source('let oscKind = 6\nlet channel = 3\nnoise(scaleX: osc(oscKind.saw)).channel(channel.g).write(o0)'), result => {
            assert.equal(stepArgs(result, 'synth.noise').scaleX.oscType, 2)
            assert.equal(stepArgs(result, 'filter.channel').channel, 1)
        })
    })

    test('a later let does not turn a typed member into an early variable read', () => {
        check(source('noise(type: linear, scaleX: osc(sine)).write(o0)\nlet linear = 3\nlet sine = 5'), result => {
            assert.equal(stepArgs(result, 'synth.noise').type, 1)
            assert.equal(stepArgs(result, 'synth.noise').scaleX.oscType, 0)
        })
    })

    test('migration only edits typed spans, preserving comments, literals and untyped names', () => {
        const input = source('let wave = oscKind.tri\n// oscKind.sine\nnoise(scaleX: osc(type: oscKind . saw), scaleY: audio(band: audioBand.low, channel: 1, name: "audioBand.low")).write(o0)')
        const { source: output } = migrate(input)
        assert.ok(output.includes('let wave = oscKind.tri\n// oscKind.sine\nnoise(scaleX: osc(type: saw), scaleY: audio(band: low, channel: 1, name: "audioBand.low"))'), output)
        assert.equal(migrate(output).source, output)
    })
})
