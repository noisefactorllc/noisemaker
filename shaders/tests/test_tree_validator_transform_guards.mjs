import assert from 'node:assert/strict'
import test from 'node:test'

import { SceneTree } from '../src/scene/tree.js'
import { validateEffectDefinition } from '../src/runtime/effect-validator.js'
import { registerOp, withOpsMap } from '../src/lang/ops.js'
import { getCompatibleReplacements, listSteps, predictReplacement, replaceEffect } from '../src/lang/transform.js'

function withArrayPrototypePollution(entries, fn) {
    const previous = new Map()
    for (const [key, value] of Object.entries(entries)) {
        previous.set(key, Object.getOwnPropertyDescriptor(Array.prototype, key))
        Object.defineProperty(Array.prototype, key, {
            value,
            writable: true,
            configurable: true,
            enumerable: false,
        })
    }
    try {
        return fn()
    } finally {
        for (const [key, desc] of previous) {
            if (desc) {
                Object.defineProperty(Array.prototype, key, desc)
            } else {
                delete Array.prototype[key]
            }
        }
    }
}

test('SceneTree.fromIR preserves Array material entries without flattening them into objects', () => {
    const arrMat = Object.assign([], { baseColor: [1, 0, 0] })
    const tree = SceneTree.fromIR({
        materials: { arrMat },
        nodes: [],
    })
    assert.equal(Array.isArray(tree.materials.arrMat), true)
})

test('validateEffectDefinition rejects inherited dimension spec fields', () => {
    const inheritedDim = Object.create({ param: 'size' })
    const def = {
        name: 'DimTest',
        namespace: 'synth',
        func: 'dimTest',
        textures: {
            t0: { width: inheritedDim, height: 64, format: 'rgba16f' },
        },
        passes: [{ name: 'main', program: 'main', outputs: { fragColor: 'outputTex' } }],
    }
    const errors = validateEffectDefinition(def)
    assert.equal(
        errors.some((e) => /dimension object must reference "param", "screenDivide", or "scale"/.test(e)),
        true
    )
})

test('transform keeps a registered __proto__ prediction when listing and serializing replacements', () => {
    const compiled = { plans: [{ chain: [
        { op: 'synth.noise', temp: 0, args: {} },
        { op: 'filter.blur', temp: 1, args: {} },
    ] }] }
    withOpsMap({}, () => {
        registerOp('__proto__', { args: [] })
        registerOp('filter.blur', { args: [] })
        for (const preflight of [false, true]) {
            const { success, compatible, predictions } = getCompatibleReplacements(compiled, 1, { preflight })
            assert.equal(success, true)
            assert.ok(compatible.includes('__proto__'))
            assert.equal(Object.getPrototypeOf(predictions), Object.prototype)
            assert.equal(Object.hasOwn(predictions, '__proto__'), true)
            const saved = JSON.parse(JSON.stringify(predictions))
            assert.equal(saved.__proto__.effect, '__proto__')
            assert.equal(saved['filter.blur'].effect, 'filter.blur')
        }
    })
})

test('transform cannot rewrite an inherited chain or a nested inherited plan', () => {
    withOpsMap({}, () => {
        registerOp('filter.invert', { args: [] })
        const chain = [
            { op: 'synth.noise', temp: 0, args: {} },
            { op: 'filter.blur', temp: 1, args: {} },
        ]
        const nested = [{ chain }]
        for (const plan of [
            Object.create({ chain }),
            Object.create({ then: nested }),
            Object.create({ else: nested }),
            Object.create({ elif: [{ then: nested }] }),
            { elif: [Object.create({ then: nested })] },
        ]) {
            const compiled = { plans: [plan] }
            const result = replaceEffect(compiled, 1, 'filter.invert')
            assert.equal(chain[1].op, 'filter.blur')
            assert.equal(result.success, false)
            assert.deepEqual(listSteps(compiled), [])
        }
    })
})

test('transform listSteps, replaceEffect, and predictReplacement reject Array compiled/newArgs and sparse plans/chains', () => {
    const arrayCompiled = Object.assign([], {
        plans: [{ chain: [{ op: 'synth.noise', temp: 0, args: {} }] }],
    })
    assert.deepEqual(listSteps(arrayCompiled), [])
    assert.equal(replaceEffect(arrayCompiled, 0, 'synth.solid').success, false)

    const sparsePlans = new Array(1)
    withArrayPrototypePollution({ 0: { chain: [{ op: 'synth.noise', temp: 0, args: {} }] } }, () => {
        assert.deepEqual(listSteps({ plans: sparsePlans }), [])
    })

    const sparseChain = new Array(1)
    withArrayPrototypePollution({ 0: { op: 'synth.noise', temp: 0, args: {} } }, () => {
        assert.deepEqual(listSteps({ plans: [{ chain: sparseChain }] }), [])
    })

    const pred = predictReplacement('synth.noise', { args: [] }, ['not-named-args'], null)
    assert.deepEqual(pred.arguments.unknown, [])
})

test('transform lists each original scene step with the same op it classified', () => {
    let reads = 0
    const extra = { chain: [{ op: 'filter.blur', temp: 9 }] }
    const chain = [{
        temp: 0,
        get op() {
            if (++reads === 1) {
                chain.push(extra.chain[0])
                plans.push(extra)
                return '_scene.scene'
            }
            return 'filter.blur'
        },
    }]
    const plans = [{ chain }]
    const steps = listSteps({ plans })
    assert.deepEqual(steps.map(s => [s.effectName, s.kind]), [['_scene.scene', 'builtin']])
    assert.equal(reads, 1)
})

test('transform ignores branches and namespaces appended while walking their original entries', () => {
    const searchOrder = ['synth']
    let reads = 0
    Object.defineProperty(searchOrder, 0, {
        get() {
            reads++
            searchOrder.push('appended')
            return 'synth'
        },
    })
    const elif = [{
        get then() {
            elif.push({ then: [{ chain: [{ op: 'extra', temp: 2 }] }] })
            return [{ chain: [{ op: 'noise', temp: 1 }] }]
        },
    }]
    const steps = listSteps({ plans: [{ elif }] }, { searchOrder })
    assert.deepEqual(steps.map(s => s.stepIndex), [1])
    assert.equal(reads, 1)
})

test('transform ignores inherited step identity and arguments in listings and replacement lookup', () => {
    const inherited = Object.create({ op: '_scene.scene', temp: 9 })
    const own = Object.assign(Object.create({ args: { leaked: true } }), { op: 'filter.blur', temp: 1 })
    const compiled = { plans: [{ chain: [inherited, own] }] }
    const steps = listSteps(compiled)
    assert.deepEqual(steps.map(s => [s.stepIndex, s.args]), [[1, {}]])
    assert.match(getCompatibleReplacements(compiled, 9).error, /Step with index 9 not found/)
    assert.match(replaceEffect(compiled, 9, 'filter.blur').error, /Step with index 9 not found/)
})

test('transform keeps an owned temp when only the prototype supplies an op', () => {
    const step = Object.assign(Object.create({
        op: '_scene.scene', builtin: true, args: { leaked: true },
    }), { temp: 1 })
    const compiled = { plans: [{ chain: [{ op: 'synth.noise', temp: 0 }, step] }] }
    withOpsMap({}, () => {
        registerOp('filter.blur', { args: [] })
        const listed = listSteps(compiled)
        assert.equal(listed.length, 2)
        assert.equal(listed[1].effectName, undefined)
        assert.deepEqual(listed[1].args, {})
        assert.equal(getCompatibleReplacements(compiled, 1).success, true)
        const result = replaceEffect(compiled, 1, 'filter.blur')
        assert.equal(result.success, true)
        assert.equal(result.program.plans[0].chain[1].op, 'filter.blur')
    })
})

test('transform ignores sparse searchOrder holes under Array.prototype pollution', () => {
    const compiled = { plans: [{ chain: [
        { op: '_scene.scene', temp: 0, args: { _ast: { type: 'Call', name: 'scene', args: [] } } },
        { op: 'filter.blur', temp: 1, args: { amount: 0.5 } },
    ] }] }
    withOpsMap({}, () => {
        registerOp('leaked.invert', { args: [] })
        registerOp('filter.blur', { args: [{ name: 'amount', type: 'float', default: 0.5 }] })
        const sparseOrder = new Array(1)
        withArrayPrototypePollution({ 0: 'leaked' }, () => {
            const res = replaceEffect(compiled, 1, 'invert', {}, { searchOrder: sparseOrder })
            assert.equal(res.success, false)
            assert.match(res.error, /not found/i)
            const sceneRes = replaceEffect(compiled, 0, 'filter.blur', {}, { searchOrder: sparseOrder })
            assert.equal(sceneRes.success, false)
            assert.match(sceneRes.error, /builtin '_scene\.scene'/)
        })
    })
})
