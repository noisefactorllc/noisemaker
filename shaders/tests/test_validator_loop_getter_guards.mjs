import assert from 'node:assert/strict'
import { test } from 'node:test'

import { analyzeSceneDependencies, resolveActivePlans, validate } from '../src/lang/validator.js'

test('resolveActivePlans caches loop lengths on plans and branch then arrays', () => {
    const plan0 = { chain: [{ op: 'synth.noise', args: {} }], write: { kind: 'output', name: 'o0' } }
    const plan1 = { chain: [{ op: 'synth.noise', args: {} }], write: { kind: 'output', name: 'o1' } }
    const growingPlans = [plan0]
    Object.defineProperty(growingPlans, 0, {
        enumerable: true,
        configurable: true,
        get() {
            if (growingPlans.length < 3) growingPlans.push(plan1)
            return plan0
        },
    })
    assert.equal(resolveActivePlans(growingPlans).length, 1)

    const growingThen = [plan0]
    Object.defineProperty(growingThen, 0, {
        enumerable: true,
        configurable: true,
        get() {
            if (growingThen.length < 3) growingThen.push(plan1)
            return plan0
        },
    })
    const branch = {
        type: 'Branch',
        cond: true,
        source: { type: 'MaybeStmt' },
        then: growingThen,
    }
    assert.equal(resolveActivePlans([branch]).length, 1)
})

test('analyzeSceneDependencies caches plans/chain/scene-AST loop lengths and snapshots plans and chains once', () => {
    const sceneStep = (surfaceName) => ({
        op: '_scene.scene',
        args: {
            _ast: {
                type: 'Call',
                name: 'scene',
                args: surfaceName
                    ? [{
                        type: 'Call',
                        name: 'environment',
                        args: [{ type: 'OutputRef', name: surfaceName }],
                    }]
                    : [],
                kwargs: {},
            },
        },
    })

    // 1. Growing plans array stops at initial length and reads each plan entry once across both passes.
    let plan0Reads = 0
    let chain0Reads = 0
    const scene0Chain = [sceneStep(null)]
    const plan0 = {
        get chain() {
            chain0Reads++
            if (chain0Reads > 1) throw new Error('plan.chain must be snapshotted once')
            return scene0Chain
        },
        write: { kind: 'output', name: 'o0' },
    }
    const plan1 = {
        chain: [sceneStep('o0')],
        write: { kind: 'output', name: 'o1' },
    }
    const growingPlans = [plan0, plan1]
    Object.defineProperty(growingPlans, 0, {
        enumerable: true,
        configurable: true,
        get() {
            plan0Reads++
            if (plan0Reads === 1) growingPlans.push({ chain: [sceneStep('o1')], write: { kind: 'output', name: 'o2' } })
            if (plan0Reads > 1) throw new Error('plans[0] must be snapshotted once')
            return plan0
        },
    })
    const deps = analyzeSceneDependencies(growingPlans)
    assert.deepEqual(deps.order, [0, 1])
    assert.deepEqual(deps.diagnostics, [])
    assert.equal(plan0Reads, 1)
    assert.equal(chain0Reads, 1)

    // 2. Growing chain array inside a plan stops at initial length.
    const step0 = sceneStep(null)
    const growingChain = [step0]
    Object.defineProperty(growingChain, 0, {
        enumerable: true,
        configurable: true,
        get() {
            if (growingChain.length < 2) {
                growingChain.push({
                    op: '_read',
                    args: { tex: { kind: 'output', name: 'o1' } },
                })
            }
            return step0
        },
    })
    const deps2 = analyzeSceneDependencies([
        { chain: growingChain, write: { kind: 'output', name: 'o0' } },
        { chain: [sceneStep('o0')], write: { kind: 'output', name: 'o1' } },
    ])
    assert.deepEqual(deps2.order, [0, 1])
    assert.deepEqual(deps2.diagnostics, [])

    // 3. Growing scene AST args array inside visitSceneReads stops at initial length
    //    and reads Call args[0] / kwargs.heightMap once without double-reading.
    let envArgReads = 0
    const envRef = { type: 'OutputRef', name: 'o0' }
    const envArgs = [envRef]
    Object.defineProperty(envArgs, 0, {
        enumerable: true,
        configurable: true,
        get() {
            envArgReads++
            if (envArgReads > 1) throw new Error('environment args[0] must be read once')
            return envRef
        },
    })
    let deformMapReads = 0
    const deformKwargs = {}
    Object.defineProperty(deformKwargs, 'heightMap', {
        enumerable: true,
        configurable: true,
        get() {
            deformMapReads++
            if (deformMapReads > 1) throw new Error('deform kwargs.heightMap must be read once')
            return envRef
        },
    })
    const env0 = {
        type: 'Call',
        name: 'environment',
        args: envArgs,
    }
    const deform0 = {
        type: 'Call',
        name: 'deform',
        args: [],
        kwargs: deformKwargs,
    }
    const growingAstArgs = [env0, deform0]
    Object.defineProperty(growingAstArgs, 0, {
        enumerable: true,
        configurable: true,
        get() {
            if (growingAstArgs.length < 3) {
                growingAstArgs.push({
                    type: 'Call',
                    name: 'environment',
                    args: [{ type: 'OutputRef', name: 'o1' }],
                })
            }
            return env0
        },
    })
    const deps3 = analyzeSceneDependencies([
        { chain: [sceneStep(null)], write: { kind: 'output', name: 'o0' } },
        {
            chain: [{
                op: '_scene.scene',
                args: { _ast: { type: 'Call', name: 'scene', args: growingAstArgs, kwargs: {} } },
            }],
            write: { kind: 'output', name: 'o1' },
        },
    ])
    assert.deepEqual(deps3.order, [0, 1])
    assert.deepEqual(deps3.diagnostics, [])
    assert.equal(envArgReads, 1)
    assert.equal(deformMapReads, 1)

    // 4. Sparse [, OutputRef] in environment()/surface()/volume() args must NOT shift slot 1 into slot 0.
    const sparseEnvArgs = new Array(2)
    sparseEnvArgs[1] = { type: 'OutputRef', name: 'o1' }
    const deps4 = analyzeSceneDependencies([
        {
            chain: [{
                op: '_scene.scene',
                args: {
                    _ast: {
                        type: 'Call',
                        name: 'scene',
                        args: [{ type: 'Call', name: 'environment', args: sparseEnvArgs, kwargs: {} }],
                        kwargs: {},
                    },
                },
            }],
            write: { kind: 'output', name: 'o0' },
        },
        { chain: [sceneStep('o0')], write: { kind: 'output', name: 'o1' } },
    ])
    assert.deepEqual(deps4.order, [0, 1])
    assert.deepEqual(deps4.diagnostics, [])
})

test('validate caches loop lengths on searchOrder, ast.plans, and ast.parts', () => {
    const growingSearch = ['synth']
    Object.defineProperty(growingSearch, 0, {
        enumerable: true,
        configurable: true,
        get() {
            if (growingSearch.length < 3) growingSearch.push('filter')
            return 'synth'
        },
    })

    const readPlan = {
        chain: [{ type: 'Read', surface: { type: 'OutputRef', name: 'o0' } }],
        write: { type: 'OutputRef', name: 'o1' },
    }
    const growingAstPlans = [readPlan]
    let astPlanReads = 0
    Object.defineProperty(growingAstPlans, 0, {
        enumerable: true,
        configurable: true,
        get() {
            astPlanReads++
            if (astPlanReads === 1) {
                growingAstPlans.push({
                    chain: [{ type: 'Read', surface: { type: 'OutputRef', name: 'o0' } }],
                    write: { type: 'OutputRef', name: 'o2' },
                })
            }
            return readPlan
        },
    })

    const part0 = { type: 'PartDecl', name: 'p0', body: [], planIndex: 0 }
    const growingParts = [part0]
    let part0Reads = 0
    Object.defineProperty(growingParts, 0, {
        enumerable: true,
        configurable: true,
        get() {
            part0Reads++
            if (part0Reads === 1) {
                growingParts.push({ type: 'PartDecl', name: 'p0', body: [], planIndex: 0 })
            }
            return part0
        },
    })

    const compiled = validate({
        namespace: { searchOrder: growingSearch },
        vars: [],
        parts: growingParts,
        plans: growingAstPlans,
        render: { type: 'OutputRef', name: 'o1' },
    })
    assert.deepEqual(compiled.searchNamespaces, ['synth'])
    assert.equal(compiled.plans.length, 1)
    assert.equal(astPlanReads, 1)
    assert.equal(part0Reads, 1)
    assert.deepEqual(compiled.diagnostics, [])
})

test('scene scheduling ignores impossible list lengths before reading slots', () => {
    for (const length of [Infinity, 2 ** 32, -1, NaN, 2.5]) {
        const invalid = new Proxy([], {
            get(target, key, receiver) {
                return key === 'length' ? length : Reflect.get(target, key, receiver)
            },
            getOwnPropertyDescriptor() { assert.fail('invalid length reached an entry') }
        })
        assert.deepEqual(analyzeSceneDependencies(invalid), { order: [], diagnostics: [] })
        assert.deepEqual(resolveActivePlans(invalid), [])
        const plans = [
            { chain: invalid },
            { chain: [{ op: '_scene.scene', args: { _ast: { type: 'Call', name: 'surface', args: invalid } } }] },
            { chain: [{ op: '_scene.scene', args: { _ast: { elements: invalid } } }] },
        ]
        assert.deepEqual(analyzeSceneDependencies(plans), { order: [0, 1, 2], diagnostics: [] })
        assert.throws(() => validate({ namespace: { searchOrder: invalid } }), /Missing required 'search'/)
    }
})

test('scene dependencies ignore attached fields on buffer views', () => {
    const view = new DataView(new ArrayBuffer(1))
    Object.defineProperty(view, 'elements', { get() { assert.fail('inspected view elements') } })
    const plans = [
        { chain: [{ op: '_scene.scene', args: { _ast: view } }] },
        { chain: [{ op: '_scene.scene', args: { _ast: { type: 'Call', name: 'scene', args: [] } } }] },
    ]
    assert.deepEqual(analyzeSceneDependencies(plans), { order: [0, 1], diagnostics: [] })
})

test('scene scheduling owns its array slots and preserves forward reads', () => {
    const ref = { type: 'OutputRef', name: 'o0' }
    const read = { type: 'Call', name: 'surface', args: [ref] }
    const plans = [
        { chain: [{ op: '_scene.scene', args: { _ast: { kwargs: { nested: read } } } }] },
        { chain: [{ op: '_scene.scene', args: {} }], write: { name: 'o0' } },
    ]
    const previous = Object.getOwnPropertyDescriptor(Array.prototype, '0')
    let result
    try {
        Object.defineProperty(Array.prototype, '0', {
            configurable: true,
            set() { throw new Error('inherited slot') },
        })
        result = analyzeSceneDependencies(resolveActivePlans(plans))
    } finally {
        if (previous) Object.defineProperty(Array.prototype, '0', previous)
        else delete Array.prototype[0]
    }
    assert.deepEqual(result, { order: [1, 0], diagnostics: [] })
})
