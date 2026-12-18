import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CanvasRenderer, Effect, compile, unparse, getEffect, registerEffect, mergeIntoEnums, isStarterEffect } from '../src/index.js'
import { expand } from '../src/runtime/expander.js'
import { isStarterOp } from '../src/lang/validator.js'
import { lex, RESERVED_KEYWORDS } from '../src/lang/lexer.js'

function definition(func, overrides = {}) {
    return {
        namespace: 'user', name: func, func,
        globals: {},
        passes: [{ name: 'main', program: 'main', inputs: {}, outputs: { fragColor: 'outputTex' } }],
        shaders: { main: { glsl: '#version 300 es\nvoid main() {}' } },
        ...overrides
    }
}

test('Portable registration preserves the Effect lifecycle and render definition', async () => {
    const renderer = new CanvasRenderer()
    const raw = definition('portableContract', {
        textures: { history: { width: 32, height: 32, format: 'rgba16f' } },
        outputTex3d: { width: 8, height: 8, depth: 8 },
        outputGeo: { count: 16 },
        uniformLayout: { time: 'float' }, uniformLayouts: { main: { time: 'float' } },
        passes: [{ name: 'main', program: 'main', type: 'compute', drawMode: 'points', count: 16,
            inputs: { previous: 'history' }, outputs: { fragColor: 'outputTex' } }],
        defaultProgram: 'search user\nportableContract().write(o0)\nrender(o0)'
    })
    const effect = await renderer.registerPortableEffect(raw)
    assert.ok(effect.instance instanceof Effect)
    assert.equal(effect.instance.asyncInit, Effect.prototype.asyncInit)
    assert.equal(effect.instance.onInit(), undefined)
    assert.deepEqual(effect.instance.onUpdate({ time: 0 }), {})
    assert.equal(await effect.instance.asyncInit({}), undefined)
    assert.equal(effect.instance.onDestroy(), undefined)
    assert.equal(getEffect('user.portableContract'), effect.instance)
    assert.equal(getEffect('user/portableContract'), effect.instance)
    assert.equal(getEffect('portableContract'), undefined)
    assert.equal(await renderer.loadEffect('user/portableContract'), effect)
    for (const key of ['shaders', 'textures', 'outputTex3d', 'outputGeo', 'uniformLayout', 'uniformLayouts', 'passes', 'defaultProgram']) {
        assert.deepEqual(effect.instance[key], raw[key], key)
    }
})

test('Portable choice names and explicit enum paths compile to shader uniforms', async () => {
    await mergeIntoEnums({ portableExplicit: { Keep: { type: 'Number', value: 7 } } })
    const renderer = new CanvasRenderer()
    await renderer.registerPortableEffect(definition('portableParams', {
        globals: {
            mode: { type: 'int', default: 0, uniform: 'modeUniform', choices: { 'Modes:': -1, 'Soft Light': 3 } },
            pinned: { type: 'int', default: 0, uniform: 'pinnedUniform', enumPath: 'portableExplicit', choices: { Keep: 99 } },
            primary: { type: 'int', default: 0, uniform: 'primaryUniform', enum: 'portableExplicit', enumPath: 'missing', choices: { Keep: 99 } }
        }
    }))
    const compiled = compile('search user\nportableParams(mode: SoftLight, pinned: Keep, primary: Keep).write(o0)\nrender(o0)')
    const graph = expand(compiled)
    const pass = graph.passes.find(p => p.effectKey === 'user.portableParams')
    assert.ok(pass, JSON.stringify(compiled.diagnostics))
    assert.equal(pass.uniforms.modeUniform, 3)
    assert.equal(pass.uniforms.pinnedUniform, 7)
    assert.equal(pass.uniforms.primaryUniform, 7)
    assert.equal(renderer.resolveEnumValue('user.portableParams.mode.SoftLight'), 3)
    const saved = unparse(compiled)
    assert.match(saved, /mode: SoftLight/)
    assert.match(saved, /pinned: Keep/)
    assert.match(saved, /primary: Keep/)
    const again = compile(saved)
    assert.deepEqual(again.diagnostics, [])
    assert.deepEqual(again.plans[0].chain[0].args, compiled.plans[0].chain[0].args)
})

test('Portable starter inference covers every pipeline input and honors explicit overrides', async () => {
    const renderer = new CanvasRenderer()
    const bindings = ['inputTex', 'inputColor', 'inputTex3d', 'inputGeo', 'inputXyz', 'inputVel', 'inputRgba', 'src', 'o0', 'o1', 'o2', 'o3', 'o4', 'o5', 'o6', 'o7']
    for (const [index, binding] of bindings.entries()) {
        const func = `portableInput${index}`
        const registered = await renderer.registerPortableEffect(definition(func, {
            passes: [{ program: 'main', inputs: { source: binding }, outputs: { fragColor: 'outputTex' } }]
        }))
        assert.equal(isStarterOp(`user.${func}`), false, binding)
        assert.equal(isStarterEffect(registered), false, `isStarterEffect(${binding})`)
    }
    const explicitFilter = await renderer.registerPortableEffect(definition('portableExplicitFilter', { starter: false }))
    assert.equal(isStarterOp('user.portableExplicitFilter'), false)
    assert.equal(isStarterEffect(explicitFilter), false)
    const explicitStarter = await renderer.registerPortableEffect(definition('portableExplicitStarter', {
        starter: true, passes: [{ program: 'main', inputs: { source: 'inputTex' } }]
    }))
    assert.equal(isStarterOp('user.portableExplicitStarter'), true)
    assert.equal(isStarterEffect(explicitStarter), true)
    const inferredStarter = await renderer.registerPortableEffect(definition('portableInferredStarter'))
    assert.equal(isStarterOp('user.portableInferredStarter'), true)
    assert.equal(isStarterOp('portableInferredStarter'), false)
    assert.equal(isStarterEffect(inferredStarter), true)
})

test('Invalid Portable packages fail before registration and leave a valid name available', async () => {
    const renderer = new CanvasRenderer()
    const invalid = [null, [], definition('bad-name'), definition('portableInvalid', { namespace: 'synth' }),
        definition('portableInvalid', { passes: [] }), definition('portableInvalid', { passes: [null] }),
        definition('portableInvalid', { passes: [{ program: 'main', inputs: { src: 42 } }] }),
        definition('portableInvalid', { passes: [{ program: 'main', outputs: null }] }),
        definition('portableInvalid', { passes: [{ program: 'main', outputs: { color: '' } }] }),
        definition('portableInvalid', { shaders: {} }), definition('portableInvalid', { shaders: { main: { glsl: ' ' } } }),
        definition('portableInvalid', { passes: [{ program: 'a' }, { program: 'b' }],
            shaders: { a: { glsl: 'source' }, b: { wgsl: 'source' } } }),
        definition('portableInvalid', { globals: { amount: null } }), definition('portableInvalid', { starter: 'false' }),
    ]
    invalid.push(definition('portableInvalid', { paramAliases: { old: 'mode' }, globals: { mode: { type: 'int' } } }),
        definition('portableInvalid', { paramAliases: 'bad' }),
        definition('portableInvalid', { paramAliases: { old: 42 } }),
        definition('portableInvalid', { paramAliases: { old: 'absent' } }),
        definition('portableInvalid', { globals: { mode: { type: 'int', choices: 'abc' } } }),
        definition('portableInvalid', { globals: { mode: { type: 'int', choices: { Broken: {} } } } }))
    for (const raw of invalid) {
        await assert.rejects(() => renderer.registerPortableEffect(raw), /Portable/)
        assert.equal(getEffect('user.portableInvalid'), undefined)
        assert.equal(renderer.loadedEffects.size, 0)
    }
    // A handed-on texture must be a texture name.
    for (const [field, value] of [['outputXyz', 7], ['outputTex', ''], ['outputRgba', '   ']]) {
        await assert.rejects(() => renderer.registerPortableEffect(definition('portableInvalid', { [field]: value })),
            new RegExp(`${field} must be a nonempty texture name`))
        assert.equal(getEffect('user.portableInvalid'), undefined)
    }
    await renderer.registerPortableEffect(definition('portableInvalid'))
    assert.ok(getEffect('user.portableInvalid') instanceof Effect)
})

for (const [hookIndex, hook] of ['onInit', 'onUpdate', 'onDestroy', 'asyncInit'].entries()) {
    test(`Portable registration rejects non-function ${hook} values without reserving the name`, async t => {
        for (const [valueIndex, value] of ['not-a-function', null, false, true, 0, 1, '', [], {}].entries()) {
            await t.test(JSON.stringify(value), async () => {
                const renderer = new CanvasRenderer()
                const func = `portableInvalidHook${hookIndex}Value${valueIndex}`
                const raw = JSON.parse(JSON.stringify(definition(func, { [hook]: value })))
                await assert.rejects(() => renderer.registerPortableEffect(raw),
                    new RegExp(`Portable effect: ${hook} must be a function`))
                for (const name of [func, `user.${func}`, `user/${func}`]) assert.equal(getEffect(name), undefined)
                assert.equal(isStarterOp(`user.${func}`), false)
                assert.equal(renderer.loadedEffects.size, 0)
                const accepted = await renderer.registerPortableEffect(definition(func))
                assert.equal(getEffect(`user.${func}`), accepted.instance)
                assert.equal(await renderer.loadEffect(`user/${func}`), accepted)
            })
        }
    })
}

test('Portable registration preserves function hook receivers, arguments and results', async () => {
    const renderer = new CanvasRenderer(), calls = []
    const updateContext = { time: 0.5 }, asyncContext = { width: 8, height: 8 }
    const uniforms = { level: 0.75 }, asyncResult = { ready: true }
    const effect = await renderer.registerPortableEffect(definition('portableFunctionHooks', {
        onInit() { calls.push(['init', this]) },
        onUpdate(context) { calls.push(['update', this, context]); return uniforms },
        onDestroy() { calls.push(['destroy', this]) },
        async asyncInit(context) { calls.push(['async', this, context]); return asyncResult }
    }))
    const instance = effect.instance
    assert.equal(instance.onInit(), undefined)
    assert.equal(instance.onUpdate(updateContext), uniforms)
    assert.equal(await instance.asyncInit(asyncContext), asyncResult)
    assert.equal(instance.onDestroy(), undefined)
    assert.deepEqual(calls, [['init', instance], ['update', instance, updateContext],
        ['async', instance, asyncContext], ['destroy', instance]])
})

test('Portable func names that a search user program cannot call fail before registration', async () => {
    const renderer = new CanvasRenderer()
    const referenceTypes = ['OUTPUT_REF', 'SOURCE_REF', 'VOL_REF', 'GEO_REF', 'XYZ_REF', 'VEL_REF', 'RGBA_REF', 'MESH_REF']
    const surfaceReferences = ['s1', 'o1', 'o9', 'vol2', 'geo3', 'xyz1', 'vel1', 'rgba1', 'mesh1']
    for (const prefix of ['o', 's', 'vol', 'geo', 'xyz', 'vel', 'rgba', 'mesh']) {
        for (const suffix of ['0', '7', '12']) surfaceReferences.push(`${prefix}${suffix}`)
    }
    for (const func of surfaceReferences) {
        // Output references above o7 fail with L004 before a token is made.
        let first
        try { first = lex(func)[0].type } catch (e) { first = e.diagnostic?.code }
        assert.ok(referenceTypes.includes(first) || first === 'L004', `${func} must lex as a surface reference, got ${first}`)
    }
    const parserCalls = ['osc', 'midi', 'audio', 'read', 'read3d', 'from']
    for (const func of [...Object.keys(RESERVED_KEYWORDS), ...parserCalls, ...surfaceReferences]) {
        await assert.rejects(() => renderer.registerPortableEffect(definition(func)), /^Error: Portable effect: /, func)
        assert.equal(getEffect(`user.${func}`), undefined, func)
        assert.equal(getEffect(`user/${func}`), undefined, func)
        assert.equal(isStarterOp(`user.${func}`), false, func)
        assert.equal(renderer.loadedEffects.size, 0, func)
    }
    const effect = await renderer.registerPortableEffect(definition('portableOk'))
    assert.equal(getEffect('user.portableOk'), effect.instance)
    const compiled = compile('search user\nportableOk().write(o0)\nrender(o0)')
    assert.deepEqual(compiled.diagnostics, [])
    assert.equal(compiled.plans[0].chain[0].op, 'user.portableOk')
})

test('Portable func names may begin with a numbered surface prefix', async () => {
    const renderer = new CanvasRenderer()
    for (const prefix of ['o', 's', 'vol', 'geo', 'xyz', 'vel', 'rgba', 'mesh']) {
        const func = `${prefix}3Fx`
        const effect = await renderer.registerPortableEffect(definition(func))
        assert.equal(getEffect(`user.${func}`), effect.instance)
        const compiled = compile(`search user\n${func}().write(o0)\nrender(o0)`)
        assert.deepEqual(compiled.diagnostics, [])
        assert.equal(compiled.plans[0].chain[0].op, `user.${func}`)
    }
})

test('A name-only Portable effect preserves an existing bare built-in name', async () => {
    const prior = new Effect({ namespace: 'synth', func: 'portableNameOnly' })
    registerEffect('portableNameOnly', prior)
    const renderer = new CanvasRenderer()
    const raw = definition('portableNameOnly')
    delete raw.func
    const effect = await renderer.registerPortableEffect(raw)
    assert.equal(getEffect('portableNameOnly'), prior)
    assert.equal(getEffect('user.portableNameOnly'), effect.instance)
    assert.equal(effect.instance.func, 'portableNameOnly')
    assert.equal(isStarterOp('user.portableNameOnly'), true)
})

test('Duplicate Portable names cannot replace an accepted effect in the same realm', async () => {
    const renderer = new CanvasRenderer()
    const first = await renderer.registerPortableEffect(definition('portableDuplicate'))
    const secondRenderer = new CanvasRenderer()
    await assert.rejects(() => secondRenderer.registerPortableEffect(definition('portableDuplicate', { starter: false })), /already registered/)
    assert.equal(getEffect('user.portableDuplicate'), first.instance)
    assert.equal(isStarterOp('user.portableDuplicate'), true)
    assert.equal(secondRenderer.loadedEffects.size, 0)
})

test('Portable names and metadata cannot write through object prototypes', async () => {
    const renderer = new CanvasRenderer()
    const choices = { mode: { type: 'int', default: 0, choices: { Choice: 1 } } }
    for (const name of ['__proto__', 'constructor', 'prototype', 'toString', 'valueOf', 'hasOwnProperty']) {
        const invalid = [
            definition(name, { globals: choices }),
            definition('portableReserved', { globals: { [name]: choices.mode } }),
            definition('portableReserved', { globals: { mode: { ...choices.mode, choices: { [name]: 1 } } } })
        ]
        for (const raw of invalid) {
            await assert.rejects(() => renderer.registerPortableEffect(raw), /Portable.*reserved/)
            assert.equal(getEffect('user.portableReserved'), undefined)
            assert.equal(renderer.loadedEffects.size, 0)
            assert.equal(Object.hasOwn(Object.prototype, 'mode'), false)
        }
    }
})
