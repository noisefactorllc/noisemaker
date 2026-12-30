import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { registerEffect, withEffectsMap } from '../src/runtime/registry.js'
import { elementIdentity, expand, expandScenePlans } from '../src/runtime/expander.js'

function withPrototypePollutionSync(proto, descriptors, fn) {
    const keys = Reflect.ownKeys(descriptors)
    const saved = []
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i]
        saved[i] = [key, Object.getOwnPropertyDescriptor(proto, key)]
    }
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i]
        const desc = descriptors[key]
        const isPropDesc = desc && typeof desc === 'object' && !ArrayBuffer.isView(desc) &&
            (Object.hasOwn(desc, 'get') || Object.hasOwn(desc, 'set') || Object.hasOwn(desc, 'value'))
        Object.defineProperty(proto, key, isPropDesc
            ? { configurable: true, ...desc }
            : { value: desc, writable: true, enumerable: false, configurable: true })
    }
    try {
        return fn()
    } finally {
        for (let i = saved.length - 1; i >= 0; i--) {
            const entry = saved[i]
            const key = entry[0]
            const prev = entry[1]
            if (prev === undefined) {
                delete proto[key]
            } else {
                Object.defineProperty(proto, key, prev)
            }
        }
    }
}

function makeHostileArray(lengthValue) {
    return new Proxy([], {
        get(target, prop, receiver) {
            if (prop === 'length') return lengthValue
            if (prop === '0') throw new Error(`unbounded loop accessed index 0 on length=${String(lengthValue)}`)
            return Reflect.get(target, prop, receiver)
        },
        getOwnPropertyDescriptor(target, prop) {
            if (prop === '0') throw new Error(`unbounded loop probed index 0 on length=${String(lengthValue)}`)
            return Reflect.getOwnPropertyDescriptor(target, prop)
        },
        has(target, prop) {
            if (prop === '0') throw new Error(`unbounded loop checked index 0 on length=${String(lengthValue)}`)
            return Reflect.has(target, prop)
        },
    })
}

test('expander.js: rejects cross-realm ArrayBuffer views as options, plans, steps, and elementIdentity inputs', () => {
    const foreignView = vm.runInNewContext(`
        const a = new Float32Array(2);
        a.shaderOverrides = { 0: { main: { glsl: 'void main(){}' } } };
        a.chain = [];
        a.write = 'o0';
        a.builtin = true;
        a.op = '_read';
        a.temp = 0;
        a.from = null;
        a.args = { _id: 'v', tex: { kind: 'output', name: 'o1' } };
        a._id = 'v';
        a;
    `)
    assert.throws(() => elementIdentity(foreignView), TypeError)
    assert.throws(() => elementIdentity({ args: foreignView }), TypeError)

    const resPlan = expand({ plans: [foreignView], render: 'o0' })
    assert.equal(resPlan.errors.length, 1)
    assert.match(resPlan.errors[0].message, /Invalid plan entry/)

    const resStep = expand({
        plans: [{ chain: [foreignView], write: 'o0' }],
        render: 'o0',
    }, foreignView)
    assert.equal(resStep.passes.length, 0)
    assert.equal(resStep.errors.length, 0)
})

test('expander.js: rejects Infinity / 0x100000000 / NaN / -1 hostile Proxy arrays in plans, chain, and order without probing index 0', () => {
    for (const badLen of [Infinity, 0x100000000, Number.NaN, -1]) {
        const resPlans = expand({
            plans: makeHostileArray(badLen),
            render: 'o0',
        })
        assert.deepEqual(resPlans.passes, [])
        assert.deepEqual(resPlans.errors, [])

        const resChain = expand({
            plans: [{ chain: makeHostileArray(badLen), write: 'o0' }],
            render: 'o0',
        })
        assert.deepEqual(resChain.passes, [])
        assert.deepEqual(resChain.errors, [])

        assert.throws(
            () => expandScenePlans({ plans: [{ chain: [], write: 'o0' }], render: 'o0' }, makeHostileArray(badLen)),
            RangeError
        )
    }
})

test('expander.js: survives Array.prototype method/iterator/setter pollution during expand and expandScenePlans', () => {
    let invalidRes
    withPrototypePollutionSync(Array.prototype, {
        push() { throw new Error('Array.prototype.push poisoned') },
        map() { throw new Error('Array.prototype.map poisoned') },
        filter() { throw new Error('Array.prototype.filter poisoned') },
        slice() { throw new Error('Array.prototype.slice poisoned') },
        join() { throw new Error('Array.prototype.join poisoned') },
        sort() { throw new Error('Array.prototype.sort poisoned') },
        flatMap() { throw new Error('Array.prototype.flatMap poisoned') },
        [Symbol.iterator]() { throw new Error('Symbol.iterator poisoned') },
        0: { set() { throw new Error('Array.prototype[0] setter poisoned') }, get() { return 999 } },
    }, () => {
        invalidRes = expand(null)
    })
    assert.equal(invalidRes.errors.length, 1)

    const chainSteps = [
        { builtin: true, op: '_read', temp: 0, from: null, args: { tex: { kind: 'output', name: 'o1' } } },
        { builtin: true, op: '_write', temp: 1, from: 0, args: { tex: { kind: 'output', name: 'o0' } } },
    ]
    const prevPush = Object.getOwnPropertyDescriptor(Array.prototype, 'push')
    const prevZero = Object.getOwnPropertyDescriptor(Array.prototype, '0')
    const makeCompiled = (extra = {}) => ({
        ...extra,
        plans: [{
            get chain() {
                Object.defineProperty(Array.prototype, 'push', {
                    value() { throw new Error('Array.prototype.push poisoned') },
                    writable: true,
                    enumerable: false,
                    configurable: true,
                })
                Object.defineProperty(Array.prototype, '0', {
                    set() { throw new Error('Array.prototype[0] setter poisoned') },
                    get() { return 999 },
                    enumerable: false,
                    configurable: true,
                })
                return chainSteps
            },
            write: 'o0',
        }],
        render: 'o0',
    })
    let legacyResult
    try {
        withPrototypePollutionSync(Array.prototype, {
            map() { throw new Error('Array.prototype.map poisoned') },
            filter() { throw new Error('Array.prototype.filter poisoned') },
            slice() { throw new Error('Array.prototype.slice poisoned') },
            join() { throw new Error('Array.prototype.join poisoned') },
            sort() { throw new Error('Array.prototype.sort poisoned') },
            flatMap() { throw new Error('Array.prototype.flatMap poisoned') },
            [Symbol.iterator]() { throw new Error('Symbol.iterator poisoned') },
        }, () => {
            legacyResult = expandScenePlans(makeCompiled({ shaders: '1.0' }), [0])
        })
    } finally {
        if (prevPush) Object.defineProperty(Array.prototype, 'push', prevPush)
        else delete Array.prototype.push
        if (prevZero) Object.defineProperty(Array.prototype, '0', prevZero)
        else delete Array.prototype[0]
    }
    assert.equal(legacyResult.errors.length, 0)
    assert.equal(legacyResult.passes.length, 1)
    assert.equal(legacyResult.renderSurface, 'o0')

    let result2x
    withPrototypePollutionSync(Array.prototype, {
        map() { throw new Error('Array.prototype.map poisoned') },
        filter() { throw new Error('Array.prototype.filter poisoned') },
        slice() { throw new Error('Array.prototype.slice poisoned') },
        join() { throw new Error('Array.prototype.join poisoned') },
        sort() { throw new Error('Array.prototype.sort poisoned') },
        flatMap() { throw new Error('Array.prototype.flatMap poisoned') },
        [Symbol.iterator]() { throw new Error('Symbol.iterator poisoned') },
    }, () => {
        result2x = expandScenePlans({
            plans: [
                { chain: chainSteps, write: 'o0' },
                { type: 'Break' },
            ],
            render: 'o0',
        }, [0, 1])
    })
    assert.equal(result2x.errors.length, 1)
    assert.equal(result2x.passes.length, 1)
    assert.equal(result2x.renderSurface, 'o0')
})

test('vec3 bounds cannot inherit a component deleted by an earlier getter', () => {
    const min = [0, 1, 2]
    const proto = Object.create(Array.prototype, { 1: { get() { throw new Error('inherited range') } } })
    Object.setPrototypeOf(min, proto)
    Object.defineProperty(min, 0, { get() { delete min[1]; return 0 } })
    withEffectsMap(new Map(), () => {
        registerEffect('synth.rangeTest', {
            name: 'rangeTest', namespace: 'synth', tiling: 'exact',
            passes: [{ program: 'main', inputs: {}, outputs: { color: 'outputTex' } }],
            globals: { offset: { type: 'vec3', min, max: 10, uniform: 'uOffset' } },
            textures: {}, programs: { main: {} },
        })
        const step = { op: 'synth.rangeTest', args: {}, temp: 0 }
        const graph = expand({ plans: [{ chain: [step], write: 'o0' }] })
        assert.deepEqual(graph.errors, [])
        assert.equal(Object.hasOwn(graph.passes[0].uniformSpecs, 'uOffset'), false)
    })
})
