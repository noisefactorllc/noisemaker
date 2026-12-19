// An effect declared as a configuration object, `new Effect({...})`, hands on
// the same textures as the same declaration written as a class with fields.
// The expander reads outputTex, outputXyz, outputVel and outputRgba to bind
// the next effect in the chain.
import assert from 'node:assert/strict'
import test from 'node:test'
import { lex } from '../src/lang/lexer.js'
import { parse } from '../src/lang/parser.js'
import { validate, registerStarterOps } from '../src/lang/validator.js'
import { registerOp } from '../src/lang/ops.js'
import { registerEffect } from '../src/runtime/registry.js'
import { expand } from '../src/runtime/expander.js'
import { Effect, groupGlobalsByCategory, getCategories } from '../src/runtime/effect.js'
import { validateEffectDefinition } from '../src/runtime/effect-validator.js'
import attractor from '../effects/points/attractor/definition.js'
import pointsEmit from '../effects/render/pointsEmit/definition.js'
import flow from '../effects/points/flow/definition.js'
import pointsRender from '../effects/render/pointsRender/definition.js'

// For each field: the consumer's pass input that reads it.
const FIELDS = {
    outputTex: { uniform: 'src', reads: 'inputTex' },
    outputXyz: { uniform: 'xyzTex', reads: 'inputXyz' },
    outputVel: { uniform: 'velTex', reads: 'inputVel' },
    outputRgba: { uniform: 'rgbaTex', reads: 'inputRgba' }
}

function producerConfig(name, field) {
    return {
        name,
        func: name,
        textures: { stateTex: { width: 8, height: 8, format: 'rgba16f' } },
        passes: [{ name: 'main', program: 'state', outputs: { color: 'stateTex' } }],
        [field]: 'stateTex'
    }
}

const consumers = new Set()
function register(name, effect, { starter = false } = {}) {
    registerOp(`user.${name}`, { name, args: [] })
    if (starter) registerStarterOps([`user.${name}`])
    registerEffect(`user.${name}`, effect)
}

function consumerFor(field) {
    const name = `${field}Reader`
    if (!consumers.has(name)) {
        const { uniform, reads } = FIELDS[field]
        register(name, new Effect({
            name, func: name,
            passes: [{ name: 'main', program: 'reader', inputs: { src: 'inputTex', [uniform]: reads }, outputs: { color: 'outputTex' } }]
        }))
        consumers.add(name)
    }
    return name
}

function consumerBinding(producer, field) {
    const consumer = consumerFor(field)
    const result = validate(parse(lex(`search user\n${producer}().${consumer}().write(o0)\nrender(o0)`)))
    const errors = result.diagnostics.filter(d => d.severity === 'error')
    assert.deepEqual(errors, [], `${producer}: ${JSON.stringify(errors)}`)
    const { passes } = expand(result)
    const pass = passes.find(p => p.effectKey === `user.${consumer}`)
    assert.ok(pass, `${consumer} has a pass`)
    return pass.inputs[FIELDS[field].uniform]
}

for (const field of Object.keys(FIELDS)) {
    test(`new Effect({...}) carries ${field}, and hands it on as the class form does`, () => {
        const viaConfig = `${field}ViaConfig`
        const viaClass = `${field}ViaClass`
        const config = new Effect(producerConfig(viaConfig, field))
        assert.equal(config[field], 'stateTex', `new Effect(config).${field}`)
        register(viaConfig, config, { starter: true })
        // The class form sets the field itself, from a configuration without it.
        const withoutField = producerConfig(viaClass, field)
        delete withoutField[field]
        class Producer extends Effect {
            constructor(config) {
                super(config)
                this[field] = 'stateTex'
            }
        }
        register(viaClass, new Producer(withoutField), { starter: true })
        const classBinding = consumerBinding(viaClass, field)
        assert.equal(classBinding, 'node_0_stateTex', `the class form hands on its state texture through ${field}`)
        assert.equal(consumerBinding(viaConfig, field), classBinding)
    })
}

test('the validator accepts the four fields as texture names and refuses anything else', () => {
    for (const field of Object.keys(FIELDS)) {
        const config = producerConfig('validated', field)
        assert.deepEqual(validateEffectDefinition(config), [], `${field} on a plain definition`)
        for (const value of [42, '', '   ']) {
            assert.deepEqual(validateEffectDefinition({ ...config, [field]: value }), [`"${field}" must be a non-empty string`], JSON.stringify(value))
        }
    }
})

test('agent state from points/attractor reaches a reader in the particle scope of its pointsEmit', () => {
    for (const [id, effect] of [['render.pointsEmit', pointsEmit], ['points.attractor', attractor], ['points.flow', flow], ['render.pointsRender', pointsRender]]) {
        registerOp(id, { name: effect.func, args: [] })
        registerEffect(id, effect)
    }
    registerOp('user.agentReader', { name: 'agentReader', args: [] })
    registerEffect('user.agentReader', new Effect({
        name: 'agentReader', func: 'agentReader',
        passes: [{ name: 'main', program: 'reader', inputs: { src: 'inputTex', xyzTex: 'inputXyz', velTex: 'inputVel', rgbaTex: 'inputRgba' }, outputs: { color: 'outputTex' } }]
    }))
    registerStarterOps(['user.agentSource'])
    registerOp('user.agentSource', { name: 'agentSource', args: [] })
    registerEffect('user.agentSource', new Effect({ name: 'agentSource', func: 'agentSource', passes: [{ name: 'main', program: 'src', outputs: { color: 'outputTex' } }] }))
    const bindings = dsl => {
        const result = validate(parse(lex(`search user, render, points\n${dsl}\nrender(o0)`)))
        assert.deepEqual(result.diagnostics.filter(d => d.severity === 'error'), [], dsl)
        const reader = expand(result).passes.find(p => p.effectKey === 'user.agentReader')
        return [reader.inputs.xyzTex, reader.inputs.velTex, reader.inputs.rgbaTex]
    }
    assert.deepEqual(bindings('agentSource().pointsEmit().attractor().agentReader().write(o0)'),
        ['global_xyz_node_1', 'global_vel_node_1', 'global_rgba_node_1'])
    // A second pointsEmit starts a particle scope of its own.
    assert.deepEqual(bindings('agentSource().pointsEmit().flow().pointsRender().pointsEmit().attractor().agentReader().write(o0)'),
        ['global_xyz_node_4', 'global_vel_node_4', 'global_rgba_node_4'])
})

test('points/attractor, made with new Effect({...}), carries outputXyz, outputVel and outputRgba', () => {
    assert.equal(attractor.outputXyz, 'global_xyz')
    assert.equal(attractor.outputVel, 'global_vel')
    assert.equal(attractor.outputRgba, 'global_rgba')
})

test('non-string categories fall back to general without losing controls', () => {
    const globals = {
        amount: { ui: { category: Object.create(null) } },
        count: { ui: { category: Symbol('color') } },
        mix: { ui: { category: 42 } },
        gain: { ui: { category: '' } },
        tint: { ui: { category: 'color' } }
    }
    const grouped = groupGlobalsByCategory(globals)
    assert.deepEqual(grouped.general.map(([key]) => key), ['amount', 'count', 'mix', 'gain'])
    assert.deepEqual(grouped.color, [['tint', globals.tint]])
    assert.deepEqual(getCategories(globals), ['general', 'color'])
})

test('new Effect(null) constructs a default Effect instance without throwing', () => {
    const fromNull = new Effect(null)
    assert.ok(fromNull instanceof Effect)
    assert.deepEqual(fromNull.state, {})
    assert.deepEqual(fromNull.uniforms, {})
    const fromUndefined = new Effect(undefined)
    assert.deepEqual(fromUndefined.state, {})
    assert.deepEqual(fromUndefined.uniforms, {})
})

test('groupGlobalsByCategory and getCategories handle Object.prototype category names, null specs, and null options', () => {
    const globals = {
        a: { ui: { category: 'toString' } },
        b: { ui: { category: 'constructor' } },
        c: { ui: { category: 'valueOf' } },
        d: { ui: { category: '__proto__' } },
        e: { ui: { category: 'toString' } }
    }
    const grouped = groupGlobalsByCategory(globals)
    for (const cat of ['toString', 'constructor', 'valueOf', '__proto__']) {
        assert.equal(Object.hasOwn(grouped, cat), true, `expected own category '${cat}'`)
    }
    assert.deepEqual(Object.keys(grouped), ['toString', 'constructor', 'valueOf', '__proto__'])
    assert.deepEqual(grouped.toString.map(([k]) => k), ['a', 'e'])
    assert.deepEqual(grouped.constructor.map(([k]) => k), ['b'])
    assert.deepEqual(grouped.valueOf.map(([k]) => k), ['c'])
    assert.deepEqual(Object.getOwnPropertyDescriptor(grouped, '__proto__').value.map(([k]) => k), ['d'])
    assert.deepEqual(getCategories(globals), ['toString', 'constructor', 'valueOf', '__proto__'])

    const withNullSpecs = groupGlobalsByCategory({
        x: null,
        y: undefined,
        hiddenOne: { ui: { hidden: true } },
        noControl: { ui: { control: false } }
    })
    assert.deepEqual(Object.keys(withNullSpecs), ['general'])
    assert.deepEqual(withNullSpecs.general.map(([k]) => k), ['x', 'y'])

    const withHidden = groupGlobalsByCategory({
        x: null,
        hiddenOne: { ui: { hidden: true } }
    }, { includeHidden: true })
    assert.deepEqual(withHidden.general.map(([k]) => k), ['x', 'hiddenOne'])

    const withNullOptions = groupGlobalsByCategory({ x: {} }, null)
    assert.deepEqual(Object.keys(withNullOptions), ['general'])
    assert.deepEqual(withNullOptions.general.map(([k]) => k), ['x'])

    // GAP-342: non-string ui.category values including Object.create(null) and Symbol fall back to 'general'
    const nonStringGrouped = groupGlobalsByCategory({
        a: { ui: { category: Object.create(null) } },
        b: { ui: { category: Symbol('cat') } },
        c: { ui: { category: 42 } },
        d: { ui: { category: '' } },
    })
    assert.deepEqual(Object.keys(nonStringGrouped), ['general'])
    assert.deepEqual(nonStringGrouped.general.map(([k]) => k), ['a', 'b', 'c', 'd'])

    const withBadCategories = groupGlobalsByCategory({
        a: { ui: { category: Object.create(null) } },
        b: { ui: { category: Symbol('cat') } },
        c: { ui: { category: 123 } },
        d: { ui: { category: '' } },
    })
    assert.deepEqual(Object.keys(withBadCategories), ['general'])
    assert.deepEqual(withBadCategories.general.map(([k]) => k), ['a', 'b', 'c', 'd'])
    assert.deepEqual(getCategories({ a: { ui: { category: Object.create(null) } } }), ['general'])
})

test('Effect ignores non-function lifecycle hooks in config and methods without throwing', async () => {
    const effect = new Effect({
        onInit: 123,
        onUpdate: 'not-a-fn',
        onDestroy: {},
        asyncInit: true,
    })
    assert.doesNotThrow(() => effect.onInit())
    assert.deepEqual(effect.onUpdate({}), {})
    assert.doesNotThrow(() => effect.onDestroy())
    await assert.doesNotReject(() => effect.asyncInit({}))

    effect._configOnInit = 42
    effect._configOnUpdate = 42
    effect._configOnDestroy = 42
    effect._configAsyncInit = 42
    assert.doesNotThrow(() => effect.onInit())
    assert.deepEqual(effect.onUpdate({}), {})
    assert.doesNotThrow(() => effect.onDestroy())
    await assert.doesNotReject(() => effect.asyncInit({}))
})

test('Effect rejects array config/globals and ignores non-function lifecycle hooks (GAP-650)', async () => {
    const arrConfig = Object.assign([], { name: 'ShouldIgnore', namespace: 'synth' })
    const fromArr = new Effect(arrConfig)
    assert.equal(fromArr.name, undefined)
    assert.equal(fromArr.namespace, undefined)

    const fx = new Effect({
        onInit: 'not-a-fn',
        onUpdate: 123,
        onDestroy: {},
        asyncInit: true,
    })
    assert.doesNotThrow(() => fx.onInit())
    assert.deepEqual(fx.onUpdate({}), {})
    assert.doesNotThrow(() => fx.onDestroy())
    await assert.doesNotReject(() => fx.asyncInit({}))

    assert.deepEqual(groupGlobalsByCategory([{ type: 'float' }]), {})
    assert.deepEqual(getCategories([{ type: 'float' }]), [])
})

test('GAP-788: groupGlobalsByCategory ignores prototype-inherited includeHidden option', () => {
    const globals = {
        hiddenCtrl: { type: 'float', ui: { hidden: true } },
    }
    assert.deepEqual(Object.keys(groupGlobalsByCategory(globals, Object.create({ includeHidden: true }))), [])
    assert.deepEqual(Object.keys(groupGlobalsByCategory(globals, { includeHidden: true })), ['general'])
})
