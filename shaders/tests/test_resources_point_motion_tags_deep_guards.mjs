import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { allocateResources, analyzeLiveness } from '../src/runtime/resources.js'
import { bindPointMotion, composePointMotion } from '../src/runtime/point-motion.js'
import {
    NAMESPACE_DESCRIPTIONS,
    isIOFunction,
    isValidTag,
    registerNamespace,
    unregisterNamespace,
    validateTags,
} from '../src/runtime/tags.js'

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

test('resources.js: rejects cross-realm ArrayBuffer views, unbounded Proxy pass lists, and survives Array.prototype pollution', () => {
    const foreignView = vm.runInNewContext(`
        const a = new Float32Array(2);
        a.outputs = { color: 'node_0_out' };
        a.inputs = { src: 'node_0_out' };
        a.nodeId = 'node_0';
        a;
    `)
    assert.equal(analyzeLiveness([foreignView]).size, 0)
    for (const badLen of [Infinity, 0x100000000, Number.NaN, -1]) {
        assert.equal(allocateResources(makeHostileArray(badLen)).size, 0)
    }

    const passes = [
        { id: 'p0', nodeId: 'node_0', inputs: {}, outputs: { color: 'node_0_out' } },
        { id: 'p1', nodeId: 'node_1', inputs: { src: 'node_0_out' }, outputs: { color: 'node_1_out' } },
        { id: 'p2', nodeId: 'node_2', inputs: { src: 'node_1_out' }, outputs: { color: 'global_o0' } },
        { id: 'p3', nodeId: 'node_3', inputs: {}, outputs: { color: 'node_3_out' } },
    ]
    let allocs
    withPrototypePollutionSync(Array.prototype, {
        push() { throw new Error('push poisoned') },
        some() { throw new Error('some poisoned') },
        findIndex() { throw new Error('findIndex poisoned') },
        splice() { throw new Error('splice poisoned') },
        [Symbol.iterator]() { throw new Error('Symbol.iterator poisoned') },
        0: { set() { throw new Error('0 setter poisoned') }, get() { return 999 } },
    }, () => {
        allocs = allocateResources(passes)
    })
    assert.equal(allocs.get('node_0_out'), 'phys_0')
    assert.equal(allocs.get('node_1_out'), 'phys_1')
    assert.equal(allocs.get('node_3_out'), 'phys_0')
})

test('point-motion.js: rejects unbounded Proxy lists, ignores non-record motionWeight.uniforms, and survives Array.prototype pollution', () => {
    for (const badLen of [Infinity, 0x100000000, Number.NaN, -1]) {
        assert.throws(() => composePointMotion(makeHostileArray(badLen), {}, {}), TypeError)
    }
    assert.doesNotThrow(() => bindPointMotion({ effectKey: 'points.flock', motionWeight: { uniforms: new Float32Array(2), weight: 'w', boundary: 'b' } }, {}))

    const passes = [
        { id: 'p0', effectKey: 'points.flow', nodeId: 'n0', outputs: { outXYZ: 'global_xyz_a', outVel: 'global_vel_a' }, scopedParams: { particleDepth: 'particleDepth_a' }, uniforms: { particleDepth: 1 } },
        { id: 'p1', effectKey: 'points.flock', nodeId: 'n1', outputs: { outXYZ: 'global_xyz_a', outVel: 'global_vel_a' }, scopedParams: { particleDepth: 'particleDepth_a' }, uniforms: { particleDepth: 1 } },
    ]
    const programs = {}
    const specs = { global_xyz_a: { width: 16, height: 16 }, global_vel_a: { width: 16, height: 16 } }
    withPrototypePollutionSync(Array.prototype, {
        push() { throw new Error('push poisoned') },
        map() { throw new Error('map poisoned') },
        filter() { throw new Error('filter poisoned') },
        reduce() { throw new Error('reduce poisoned') },
        slice() { throw new Error('slice poisoned') },
        sort() { throw new Error('sort poisoned') },
        [Symbol.iterator]() { throw new Error('Symbol.iterator poisoned') },
        0: { set() { throw new Error('0 setter poisoned') }, get() { return 999 } },
    }, () => {
        composePointMotion(passes, programs, specs, [])
    })
    assert.equal(passes.length, 3)
    assert.equal(passes[2].program, 'pointMotion')
})

test('tags.js: rejects cross-realm ArrayBuffer views, unbounded Proxy arrays, and survives Array.prototype pollution', () => {
    const foreignDesc = vm.runInNewContext(`
        const a = new Float32Array(2);
        a.description = 'sneaky';
        a;
    `)
    assert.throws(() => registerNamespace('testnsview', foreignDesc), /Invalid descriptor/)
    for (const badLen of [Infinity, 0x100000000, Number.NaN, -1]) {
        assert.deepEqual(validateTags(makeHostileArray(badLen)), { valid: false, invalidTags: [] })
    }

    let validRes
    let invalidRes
    let nsKeys
    withPrototypePollutionSync(Array.prototype, {
        push() { throw new Error('push poisoned') },
        includes() { throw new Error('includes poisoned') },
        indexOf() { throw new Error('indexOf poisoned') },
        splice() { throw new Error('splice poisoned') },
        [Symbol.iterator]() { throw new Error('Symbol.iterator poisoned') },
        0: { set() { throw new Error('0 setter poisoned') }, get() { return 999 } },
    }, () => {
        assert.equal(isValidTag('color'), true)
        assert.equal(isIOFunction('read'), true)
        validRes = validateTags(['color', 'blur'])
        invalidRes = validateTags(['color', 'bogus'])
        nsKeys = Object.keys(NAMESPACE_DESCRIPTIONS)
    })
    assert.deepEqual(validRes, { valid: true, invalidTags: [] })
    assert.deepEqual(invalidRes, { valid: false, invalidTags: ['bogus'] })
    assert.ok(nsKeys.includes('synth'))

    withPrototypePollutionSync(Array.prototype, {
        includes() { throw new Error('includes poisoned') },
        indexOf() { throw new Error('indexOf poisoned') },
        splice() { throw new Error('splice poisoned') },
        [Symbol.iterator]() { throw new Error('Symbol.iterator poisoned') },
    }, () => {
        registerNamespace('testnspoll', { description: 'polluted test' })
        assert.equal(unregisterNamespace('testnspoll'), true)
    })
})

test('texture snapshot skips a key deleted by an earlier getter', () => {
    const record = () => {
        const ports = Object.create({ late: 'not_ours' })
        Object.defineProperty(ports, 'first', {
            enumerable: true,
            get() { delete ports.late; return 'visible' },
        })
        ports.late = 'removed'
        return ports
    }
    const live = analyzeLiveness([{ inputs: record(), outputs: record(), storageTextures: record() }])
    assert.equal(live.has('visible'), true)
    assert.equal(live.has('not_ours'), false)
    assert.equal(live.has('removed'), false)
})

function unexpectedCollectionAccess() {
    throw new Error('unexpected collection method')
}

test('texture lifetime includes the last read even when map lookups change', () => {
    const passes = [{ outputs: { out: 'A' } }, { inputs: { src: 'A' } }]
    const life = withPrototypePollutionSync(Map.prototype, { has: unexpectedCollectionAccess },
        () => analyzeLiveness(passes))
    assert.deepEqual(life.get('A'), { start: 0, end: 1 })
})

test('aliased reads release only one texture slot after the final use without inherited map hooks', () => {
    const passes = [
        { nodeId: 'node_0', outputs: { out: 'node_0_out' } },
        { nodeId: 'node_1', inputs: { a: 'node_1_inputColor', b: 'node_1_inputColor' }, outputs: { out: 'B' } },
        { inputs: { src: 'B' }, outputs: { out: 'C' }, storageTextures: { other: 'D' } },
        { inputs: { src: 'C', other: 'D' }, outputs: { out: 'global_o0' } }
    ]
    const fail = unexpectedCollectionAccess
    const exercise = () => ({ life: analyzeLiveness(passes), slots: allocateResources(passes) })
    for (const { life, slots } of [
        withPrototypePollutionSync(Map.prototype, { get: fail, set: fail, has: fail }, exercise),
        withPrototypePollutionSync(Set.prototype, { has: fail, add: fail, forEach: fail }, exercise)
    ]) {
        assert.deepEqual(life.get('node_0_out'), { start: 0, end: 1 })
        assert.equal(life.has('node_1_inputColor'), false)
        assert.equal(slots.has('global_o0'), false)
        assert.notEqual(slots.get('node_0_out'), slots.get('B'))
        assert.equal(slots.get('node_0_out'), slots.get('C'))
        assert.ok(slots.has('D'))
        assert.equal(new Set([slots.get('B'), slots.get('C'), slots.get('D')]).size, 3)
    }
})
