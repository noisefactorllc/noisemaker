import assert from 'node:assert/strict'
import test from 'node:test'
import { CanvasRenderer, compile, registerStarterOps, predictReplacement, replaceEffect, listSteps } from '../src/index.js'
import { ops } from '../src/lang/ops.js'
import {
    withParamAliasRegistry,
    registerParamAliases,
    getParamAliases,
    resolveParamAliases,
} from '../src/lang/paramAliases.js'
import {
    withEffectAliasRegistry,
    registerEffectAlias,
    checkEffectAlias,
} from '../src/lang/effectAliases.js'
import { faceDirection } from '../src/renderer/cubeCamera.js'
import noise from '../effects/synth/noise/definition.js'
import blendMode from '../effects/mixer/blendMode/definition.js'
import lighting from '../effects/filter/lighting/definition.js'
import mashup from '../effects/mixer/mashup/definition.js'
import flow from '../effects/points/flow/definition.js'
import dla from '../effects/points/dla/definition.js'
import physarum from '../effects/points/physarum/definition.js'

const renderer = new CanvasRenderer()
renderer.registerEffectWithRuntime({ namespace: 'synth', name: 'Noise', instance: noise })
renderer.registerEffectWithRuntime({ namespace: 'mixer', name: 'BlendMode', instance: blendMode })
renderer.registerEffectWithRuntime({ namespace: 'mixer', name: 'Mashup', instance: mashup })
renderer.registerEffectWithRuntime({ namespace: 'filter', name: 'Lighting', instance: lighting })
for (const [name, instance] of [['Flow', flow], ['Dla', dla], ['Physarum', physarum]]) {
    renderer.registerEffectWithRuntime({ namespace: 'points', name, instance })
}
registerStarterOps(['synth.noise', 'mixer.mashup'])

test('retired parameter names fail validation while canonical names compile', () => {
    const retired = compile('search synth\nnoise(xScale: 4).write(o0)')
    assert.ok(retired.diagnostics.some(d => d.code === 'S001' && d.message.includes("Unknown argument 'xScale'")),
        JSON.stringify(retired.diagnostics))
    assert.ok(!retired.diagnostics.some(d => d.code === 'S007'))

    const canonical = compile('search synth\nnoise(scaleX: 4).write(o0)')
    assert.ok(!canonical.diagnostics.some(d => d.severity === 'error'), JSON.stringify(canonical.diagnostics))
    assert.equal(canonical.plans[0].chain[0].args.scaleX, 4)
})

test('retired mixer parameter names fail validation while canonical names compile', () => {
    const retired = compile('search synth, mixer\nnoise().write(o0)\nread(o0).blendMode(mixAmt: 4).write(o1)')
    assert.ok(retired.diagnostics.some(d => d.code === 'S001' && d.message.includes("Unknown argument 'mixAmt'")),
        JSON.stringify(retired.diagnostics))
    assert.ok(!retired.diagnostics.some(d => d.code === 'S007'))

    const canonical = compile('search synth, mixer\nnoise().write(o0)\nread(o0).blendMode(mix: 4).write(o1)')
    assert.ok(!canonical.diagnostics.some(d => d.severity === 'error'), JSON.stringify(canonical.diagnostics))
    assert.equal(canonical.plans[1].chain[1].args.mix, 4)
})

test('replacement preflight reports retired names as unknown', () => {
    const spec = ops['synth.noise']
    const retired = predictReplacement('synth.noise', spec, { xScale: 4 }, null, { preflight: true })
    assert.deepEqual(retired.arguments.unknown, ['xScale'])
    const canonical = predictReplacement('synth.noise', spec, { scaleX: 4 }, null, { preflight: true })
    assert.deepEqual(canonical.arguments.unknown, [])
})

test('replacement preflight rejects retired names and accepts canonical names', () => {
    const compiled = compile('search synth\nnoise().write(o0)')
    const stepIndex = listSteps(compiled)[0].stepIndex
    const retired = replaceEffect(compiled, stepIndex, 'noise', { xScale: 4 }, { preflight: true })
    assert.equal(retired.success, false)
    assert.match(retired.error, /Unknown argument\(s\).*xScale/)
    assert.equal(retired.program, undefined)

    const canonical = replaceEffect(compiled, stepIndex, 'noise', { scaleX: 4 }, { preflight: true })
    assert.equal(canonical.success, true)
    assert.equal(canonical.program.plans[0].chain[0].args.scaleX, 4)
})

test('portable effects reject parameter alias metadata', async () => {
    const raw = {
        namespace: 'user', name: 'retiredAliasProbe', func: 'retiredAliasProbe',
        globals: { scaleX: { type: 'float', default: 1 } },
        paramAliases: { xScale: 'scaleX' },
        passes: [{ name: 'main', program: 'main', inputs: {}, outputs: { fragColor: 'outputTex' } }],
        shaders: { main: { glsl: '#version 300 es\nvoid main() {}' } }
    }
    await assert.rejects(() => new CanvasRenderer().registerPortableEffect(raw), /paramAliases/)
})

for (const effect of ['flow', 'dla', 'physarum']) {
    test(`${effect} accepts fieldTex as a deprecated alias for heightTex until 2028-06-01`, () => {
        const program = `search synth, points\nnoise().write(o1)\nnoise().${effect}(%s: read(o1)).write(o0)`
        const aliased = compile(program.replace('%s', 'fieldTex'))
        assert.ok(!aliased.diagnostics.some(d => d.severity === 'error'), JSON.stringify(aliased.diagnostics))
        const warning = aliased.diagnostics.find(d => d.code === 'S007')
        assert.match(warning?.message || '', /param 'fieldTex' is deprecated, use 'heightTex' instead\. Aliases will be removed on 2028-06-01\./)
        const canonical = compile(program.replace('%s', 'heightTex'))
        assert.ok(!canonical.diagnostics.some(d => d.code === 'S007'))
        assert.deepEqual(aliased.plans[1].chain[1].args, canonical.plans[1].chain[1].args)
        assert.equal('fieldTex' in aliased.plans[1].chain[1].args, false)
    })
}

test('renamed input-texture parameters resolve legacy aliases with S007 until 2028-06-01', () => {
    const cases = [
        ['search synth, mixer\nnoise().write(o1)\nnoise().blendMode(tex: read(o1)).write(o0)',
            'search synth, mixer\nnoise().write(o1)\nnoise().blendMode(blendTex: read(o1)).write(o0)',
            'tex', 'blendTex'],
        ['search synth, filter\nnoise().write(o1)\nnoise().lighting(heightMap: read(o1)).write(o0)',
            'search synth, filter\nnoise().write(o1)\nnoise().lighting(heightTex: read(o1)).write(o0)',
            'heightMap', 'heightTex'],
        ['search synth, mixer\nnoise().write(o1)\nmashup(source: read(o1), layer0_tex: read(o1)).write(o0)',
            'search synth, mixer\nnoise().write(o1)\nmashup(baseTex: read(o1), layer0Tex: read(o1)).write(o0)',
            'source', 'baseTex'],
    ]
    for (const [legacySrc, canonicalSrc, oldName, newName] of cases) {
        const aliased = compile(legacySrc)
        assert.ok(!aliased.diagnostics.some(d => d.severity === 'error'), JSON.stringify(aliased.diagnostics))
        const warnings = aliased.diagnostics.filter(d => d.code === 'S007')
        assert.ok(warnings.some(w => w.message.includes(`param '${oldName}' is deprecated, use '${newName}' instead. Aliases will be removed on 2028-06-01.`)),
            JSON.stringify(warnings))
        const canonical = compile(canonicalSrc)
        assert.ok(!canonical.diagnostics.some(d => d.code === 'S007'))
        const stepIdx = aliased.plans[1].chain.length - 2
        assert.deepEqual(aliased.plans[1].chain[stepIdx].args, canonical.plans[1].chain[stepIdx].args)
        assert.equal(oldName in aliased.plans[1].chain[stepIdx].args, false)
    }
})

test('param and effect alias registries ignore Object.prototype keys and preserve migrated prototype-named targets', () => {
    const plainParamReg = {}
    withParamAliasRegistry(plainParamReg, () => {
        for (const protoKey of ['toString', 'constructor', 'valueOf', '__proto__']) {
            assert.deepEqual(getParamAliases(protoKey), {})
            assert.deepEqual(resolveParamAliases(protoKey, { oldKey: 1 }), [])
        }

        // Registering under an Object.prototype op name on a plain registry must store an own alias map
        // without mutating Object.prototype.toString.
        registerParamAliases('toString', { oldKey: 'newKey' })
        assert.equal(Object.hasOwn(plainParamReg, 'toString'), true)
        assert.equal(Object.hasOwn(Object.prototype.toString, 'oldKey'), false)
        assert.deepEqual(getParamAliases('toString'), { oldKey: 'newKey' })
        const migratedProtoOp = { oldKey: 7 }
        const protoOpWarnings = resolveParamAliases('toString', migratedProtoOp)
        assert.equal(protoOpWarnings.length, 1)
        assert.equal(migratedProtoOp.newKey, 7)
        assert.equal(Object.hasOwn(migratedProtoOp, 'oldKey'), false)

        // Migrating to a target matching an Object.prototype key must preserve the value as an own property.
        registerParamAliases('test.op', { oldKey: 'toString' })
        const kwargs = { oldKey: 42 }
        const warnings = resolveParamAliases('test.op', kwargs)
        assert.equal(warnings.length, 1)
        assert.equal(Object.hasOwn(kwargs, 'toString'), true)
        assert.equal(kwargs.toString, 42)
        assert.equal(Object.hasOwn(kwargs, 'oldKey'), false)

        // Inherited oldKey on kwargs must not trigger migration or deprecation warnings.
        const proto = { oldKey: 99 }
        const inheritedKwargs = Object.create(proto)
        const inheritedWarnings = resolveParamAliases('test.op', inheritedKwargs)
        assert.deepEqual(inheritedWarnings, [])
        assert.deepEqual(Object.keys(inheritedKwargs), [])
    })

    const plainEffectReg = {}
    withEffectAliasRegistry(plainEffectReg, () => {
        for (const protoKey of ['toString', 'constructor', 'valueOf', '__proto__']) {
            assert.equal(checkEffectAlias(protoKey), null)
        }

        registerEffectAlias('toString', 'replacement')
        assert.equal(Object.hasOwn(plainEffectReg, 'toString'), true)
        assert.equal(
            checkEffectAlias('toString'),
            "effect 'toString' is deprecated, use 'replacement' instead."
        )
    })
})

test('faceDirection normalizes large finite coordinates and alias helpers validate registries, kwargs, and op names', () => {
    // 1. faceDirection rescales large finite (u, v) without overflowing Math.hypot to Infinity
    const d0 = faceDirection(0, 1.5e308, 1.5e308)
    const len0 = Math.hypot(d0[0], d0[1], d0[2])
    assert.ok(Number.isFinite(len0) && Math.abs(len0 - 1) < 1e-12, `expected unit vector, got ${JSON.stringify(d0)} (len=${len0})`)
    assert.ok(Math.abs(d0[1] - (-Math.SQRT1_2)) < 1e-12, `expected y=-SQRT1_2, got ${d0[1]}`)
    assert.ok(Math.abs(d0[2] - Math.SQRT1_2) < 1e-12, `expected z=+SQRT1_2, got ${d0[2]}`)

    for (let face = 0; face < 6; face++) {
        const d = faceDirection(face, -1.5e308, 1.5e308)
        const l = Math.hypot(d[0], d[1], d[2])
        assert.ok(Number.isFinite(l) && Math.abs(l - 1) < 1e-12, `face ${face} large coords len=${l}`)
    }

    // 2. withParamAliasRegistry and withEffectAliasRegistry reject invalid registries/callbacks upfront without altering state
    const activeParam = Object.create(null)
    withParamAliasRegistry(activeParam, () => {
        registerParamAliases('keep.op', { oldP: 'newP' })
        for (const badReg of [null, undefined, 'reg', 123, []]) {
            assert.throws(() => withParamAliasRegistry(badReg, () => {}), TypeError)
        }
        assert.throws(() => withParamAliasRegistry(Object.create(null), null), TypeError)
        assert.deepEqual(getParamAliases('keep.op'), { oldP: 'newP' })

        // resolveParamAliases returns [] cleanly for null/non-object kwargs even when aliases exist
        for (const badKw of [null, undefined, 'kw', 42]) {
            assert.deepEqual(resolveParamAliases('keep.op', badKw), [])
        }
    })

    const activeEffect = Object.create(null)
    withEffectAliasRegistry(activeEffect, () => {
        registerEffectAlias('123', 'replacement')
        for (const badReg of [null, undefined, 'reg', 123, []]) {
            assert.throws(() => withEffectAliasRegistry(badReg, () => {}), TypeError)
        }
        assert.throws(() => withEffectAliasRegistry(Object.create(null), null), TypeError)
        assert.equal(checkEffectAlias('123'), "effect '123' is deprecated, use 'replacement' instead.")

        // checkEffectAlias guards non-string opName without throwing opName.includes TypeError
        for (const badOp of [123, null, undefined, {}, []]) {
            assert.equal(checkEffectAlias(badOp), null)
        }
    })
})

test('param and effect alias helpers ignore non-string op names and Symbol/null-prototype targets (GAP-348)', () => {
    const nullProto = Object.create(null)
    const sym = Symbol('alias')

    const paramReg = Object.create(null)
    withParamAliasRegistry(paramReg, () => {
        for (const badOp of [nullProto, sym, null, undefined, 123, '']) {
            registerParamAliases(badOp, { oldKey: 'newKey' })
            assert.deepEqual(getParamAliases(badOp), {})
            assert.deepEqual(resolveParamAliases(badOp, { oldKey: 1 }), [])
        }
        assert.deepEqual(Object.keys(paramReg), [], 'invalid op names must not pollute param alias registry')

        // Non-string alias targets are ignored on registration and skipped safely if pre-populated in registry
        registerParamAliases('ns.op', { a: sym, b: nullProto, c: '', validOld: 'validNew' })
        assert.deepEqual(getParamAliases('ns.op'), { validOld: 'validNew' })

        paramReg['ns.pre'] = { symOld: sym, nullProtoOld: nullProto, okOld: 'okNew' }
        const kwargs = { symOld: 1, nullProtoOld: 2, okOld: 3 }
        const warnings = resolveParamAliases('ns.pre', kwargs)
        assert.equal(warnings.length, 1)
        assert.equal(kwargs.symOld, 1)
        assert.equal(kwargs.nullProtoOld, 2)
        assert.equal(kwargs.okNew, 3)
        assert.equal(Object.hasOwn(kwargs, 'okOld'), false)
    })

    const effectReg = Object.create(null)
    withEffectAliasRegistry(effectReg, () => {
        for (const badOp of [nullProto, sym, null, undefined, 123, '']) {
            registerEffectAlias(badOp, 'replacement')
            assert.equal(checkEffectAlias(badOp), null)
        }
        for (const badTarget of [nullProto, sym, null, undefined, 123, '']) {
            registerEffectAlias('ns.badTarget', badTarget)
        }
        assert.deepEqual(Object.keys(effectReg), [], 'invalid effect alias keys/targets must not pollute registry')

        effectReg['ns.preSym'] = sym
        effectReg['ns.preNullProto'] = nullProto
        assert.equal(checkEffectAlias('ns.preSym'), null)
        assert.equal(checkEffectAlias('ns.preNullProto'), null)
    })
})

test('GAP-633: param alias helpers reject array aliases/kwargs and non-object registry entries', () => {
    const reg = Object.create(null)
    reg['synth.badStr'] = 'bad'
    reg['synth.badArr'] = ['a', 'b']
    withParamAliasRegistry(reg, () => {
        assert.deepEqual(getParamAliases('synth.badStr'), {})
        assert.deepEqual(getParamAliases('synth.badArr'), {})
        assert.deepEqual(resolveParamAliases('synth.badStr', { 0: 1 }), [])
        assert.deepEqual(resolveParamAliases('synth.badArr', { 0: 1 }), [])

        registerParamAliases('synth.arrAlias', ['a', 'b'])
        assert.deepEqual(getParamAliases('synth.arrAlias'), {})

        registerParamAliases('synth.valid', { 0: 'renamed' })
        const arrKwargs = ['old']
        assert.deepEqual(resolveParamAliases('synth.valid', arrKwargs), [])
        assert.deepEqual(arrKwargs, ['old'])
    })
})

test('param alias helpers reject array aliases/kwargs and non-object/array registry entries (GAP-649)', () => {
    const paramReg = Object.create(null)
    withParamAliasRegistry(paramReg, () => {
        registerParamAliases('ns.arrAlias', ['foo', 'bar'])
        assert.deepEqual(getParamAliases('ns.arrAlias'), {})
        assert.equal(Object.hasOwn(paramReg, 'ns.arrAlias'), false)

        paramReg['ns.strSlot'] = 'abc'
        paramReg['ns.arrSlot'] = ['x']
        assert.deepEqual(getParamAliases('ns.strSlot'), {})
        assert.deepEqual(getParamAliases('ns.arrSlot'), {})
        assert.deepEqual(resolveParamAliases('ns.strSlot', { 0: 1 }), [])
        assert.deepEqual(resolveParamAliases('ns.arrSlot', { 0: 1 }), [])

        registerParamAliases('ns.strSlot', { oldA: 'newA' })
        assert.deepEqual(getParamAliases('ns.strSlot'), { oldA: 'newA' })

        const arrKwargs = Object.assign([], { oldA: 42 })
        assert.deepEqual(resolveParamAliases('ns.strSlot', arrKwargs), [])
        assert.equal(arrKwargs.oldA, 42)
        assert.equal(arrKwargs.newA, undefined)
    })
})

test('param alias helpers ignore self-aliases so oldName === newName preserves kwargs (GAP-724)', () => {
    const paramReg = Object.create(null)
    withParamAliasRegistry(paramReg, () => {
        registerParamAliases('synth.noise', { foo: 'foo', oldKey: 'newKey' })
        assert.deepEqual(getParamAliases('synth.noise'), { oldKey: 'newKey' })

        const kw1 = { foo: 42, oldKey: 7 }
        const w1 = resolveParamAliases('synth.noise', kw1)
        assert.deepEqual(kw1, { foo: 42, newKey: 7 })
        assert.equal(w1.length, 1)
        assert.match(w1[0], /'oldKey'.*'newKey'/)
    })

    const prePopulated = { 'synth.noise': { foo: 'foo', oldKey: 'newKey' } }
    withParamAliasRegistry(prePopulated, () => {
        const kw2 = { foo: 99, oldKey: 5 }
        const w2 = resolveParamAliases('synth.noise', kw2)
        assert.deepEqual(kw2, { foo: 99, newKey: 5 })
        assert.equal(w2.length, 1)
        assert.match(w2[0], /'oldKey'.*'newKey'/)
    })
})
