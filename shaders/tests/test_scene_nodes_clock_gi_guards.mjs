import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'

import { expandEcho } from '../src/scene/echo.js'
import { countCopies, countGlowing } from '../src/scene/gi.js'
import { mapFieldToInstances, sampleField2D } from '../src/scene/instance-sample.js'

test('instance-sample accepts cross-realm field buffers, rejects detached buffers, and reads instance fields once', () => {
    const crossBytes = vm.runInNewContext('new Uint8Array([255])')
    const byteSample = sampleField2D({ width: 1, height: 1, channels: 1, data: crossBytes }, 0.5, 0.5)
    assert.equal(byteSample[0], 1)

    const crossFloats = vm.runInNewContext('new Float32Array([0.5])')
    const floatSample = sampleField2D({ width: 1, height: 1, channels: 1, data: crossFloats }, 0.5, 0.5)
    assert.equal(floatSample[0], 0.5)

    const detachedAb = new ArrayBuffer(4)
    const detachedFloats = new Float32Array(detachedAb)
    structuredClone(detachedAb, { transfer: [detachedAb] })
    assert.throws(
        () => sampleField2D({ width: 1, height: 1, channels: 1, data: detachedFloats }, 0.5, 0.5),
        TypeError,
    )

    const meta = Symbol('meta')
    let posReads = 0
    let uvReads = 0
    let opacityReads = 0
    const proto = { extra: 99 }
    const instance = Object.create(proto)
    Object.defineProperty(instance, 'position', {
        enumerable: true,
        configurable: true,
        get() {
            posReads += 1
            return posReads === 1 ? [1, 2, 3] : [Number.NaN, 0, 0]
        },
    })
    Object.defineProperty(instance, 'uv', {
        enumerable: true,
        configurable: true,
        get() {
            uvReads += 1
            return uvReads === 1 ? [0.5, 0.5] : [Number.NaN, Number.NaN]
        },
    })
    Object.defineProperty(instance, 'opacity', {
        enumerable: true,
        configurable: true,
        get() {
            opacityReads += 1
            delete instance.extra
            return opacityReads === 1 ? 0.5 : 9
        },
    })
    Object.defineProperty(instance, 'extra', {
        value: 1,
        enumerable: true,
        configurable: true,
        writable: true,
    })
    instance[meta] = 42

    const field = { width: 1, height: 1, channels: 1, data: new Float32Array([2]) }
    const mapped = mapFieldToInstances([instance], field, {
        projection: 'uv',
        scale: { channel: 'r', gain: 1, bias: 0 },
    })
    assert.equal(posReads, 1)
    assert.equal(uvReads, 1)
    assert.equal(opacityReads, 1)
    assert.equal(mapped[0][meta], 42)
    assert.equal(Object.hasOwn(mapped[0], 'extra'), false)
    assert.equal(mapped[0].opacity, 0.5)
    assert.deepEqual(Array.from(mapped[0].scale), [2, 2, 2])

    const shrinkingInstances = [
        { position: [0, 0, 0], uv: [0.5, 0.5] },
        { position: [1, 0, 0], uv: [0.5, 0.5] },
    ]
    Object.defineProperty(shrinkingInstances, 0, {
        enumerable: true,
        configurable: true,
        get() {
            shrinkingInstances.length = 1
            return { position: [0, 0, 0], uv: [0.5, 0.5] }
        },
    })
    assert.throws(
        () => mapFieldToInstances(shrinkingInstances, field, {
            projection: 'uv',
            scale: { channel: 'r', gain: 1, bias: 0 },
        }),
        TypeError,
    )
})

test('GI counts the same mesh and replicas used for ancestry', () => {
    for (const count of [countCopies, countGlowing]) {
        let reads = 0
        const nodes = [{ type: 'replicate', copies: 3, children: [1] }]
        Object.defineProperty(nodes, 1, { get() {
            return ++reads === 1 ? { type: 'mesh', meshType: 'box', material: 0 } : { type: 'group' }
        } })
        assert.equal(count({ nodes, materials: [{ emission: 1 }] }, () => true), 3)
        assert.equal(reads, 1)
    }
})

test('gi.countGlowing tolerates null-prototype, symbol, and non-string/non-integer material ids without throwing', () => {
    const nullProtoIdIr = {
        nodes: [{ type: 'mesh', meshType: 'box', material: Object.create(null), parent: null }],
        materials: { glow: { emission: 1 } },
    }
    assert.equal(countGlowing(nullProtoIdIr, () => true), 0)

    const symbolIdIr = {
        nodes: [{ type: 'mesh', meshType: 'box', material: Symbol('glow'), parent: null }],
        materials: { glow: { emission: 1 } },
    }
    assert.equal(countGlowing(symbolIdIr, () => true), 0)

    const throwingKeyIr = {
        nodes: [{ type: 'mesh', meshType: 'box', material: { toString() { throw new Error('boom') } }, parent: null }],
        materials: { glow: { emission: 1 } },
    }
    assert.equal(countGlowing(throwingKeyIr, () => true), 0)
})

test('echo.expandEcho snapshots bindings once and requires own Oscillator descriptor type', () => {
    const inheritedOsc = Object.create({ type: 'Oscillator' })
    assert.throws(
        () => expandEcho({ copies: 2, bindings: [{ descriptor: inheritedOsc, target: {}, property: 'x' }] }, () => [1]),
        TypeError,
    )

    let bindingReads = 0
    const target = { _position: [41, 0, 0] }
    const validBinding = {
        target,
        channel: 'position',
        kind: 'transform',
        index: 0,
        descriptor: { type: 'SceneSignal', op: 'time', args: [] },
    }
    const bindings = [validBinding]
    Object.defineProperty(bindings, 0, {
        enumerable: true,
        configurable: true,
        get() {
            bindingReads += 1
            return bindingReads === 1 ? validBinding : null
        },
    })
    const records = expandEcho({ copies: 2, step: 0.25, bindings }, () => [target._position[0]])
    assert.equal(bindingReads, 1)
    assert.equal(records.length, 2)

    let keepCalls = 0
    let sampleCalls = 0
    let restoreCalls = 0
    const statefulBindings = [validBinding]
    Object.defineProperty(statefulBindings, 'signalClock', {
        value: {
            keep() {
                keepCalls += 1
                return () => {
                    restoreCalls += 1
                }
            },
        },
    })
    Object.defineProperty(statefulBindings, 'sampleSignals', {
        value() {
            sampleCalls += 1
        },
    })
    const statefulRecords = expandEcho(
        { copies: 2, step: 0.25, bindings: statefulBindings },
        () => [target._position[0]],
    )
    assert.equal(statefulRecords.length, 2)
    assert.equal(keepCalls, 1)
    assert.equal(sampleCalls, 2)
    assert.equal(restoreCalls, 1)

    const shrinkingBindings = [validBinding, validBinding]
    Object.defineProperty(shrinkingBindings, 0, {
        enumerable: true,
        configurable: true,
        get() {
            shrinkingBindings.length = 1
            return validBinding
        },
    })
    assert.throws(
        () => expandEcho({ copies: 2, step: 0.25, bindings: shrinkingBindings }, () => [target._position[0]]),
        TypeError,
    )
})
