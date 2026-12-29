import assert from 'node:assert/strict'
import test from 'node:test'

import {
    SCATTER_LAYOUTS,
    scatterBox,
    scatterCloud,
    scatterClusters,
    scatterGrid,
    scatterMeshSurface,
    scatterPath,
    scatterRing,
    scatterShell,
    scatterSphere,
    scatterSpiral,
} from '../src/scene/scatter.js'
import { scatterStream } from '../src/scene/scatter-stream.js'
import {
    binderSignal,
    compileSignal,
    evaluateSignal,
    isAnimationDescriptor,
    sampleStateful,
} from '../src/scene/signals.js'
import { SceneSignalClock } from '../src/scene/stateful-signals.js'

function withProto(target, entries, fn) {
    const previous = new Map()
    for (const [key, value] of Object.entries(entries)) {
        previous.set(key, Object.getOwnPropertyDescriptor(target, key))
        Object.defineProperty(target, key, {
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
                Object.defineProperty(target, key, desc)
            } else {
                delete target[key]
            }
        }
    }
}

test('scene/scatter.js uses own options (ignoring null, arrays, and inherited fields) and deeply freezes SCATTER_LAYOUTS', () => {
    const inherited = Object.create({
        count: 5,
        extent: [10, 10, 10],
        radius: 5,
        points: [[9, 9, 9]],
        positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
    })
    const arrayOpts = Object.assign([], { count: 5, extent: [10, 10, 10], radius: 5 })

    for (const fn of [
        scatterBox,
        scatterGrid,
        scatterCloud,
        scatterClusters,
        scatterRing,
        scatterSpiral,
        scatterPath,
        scatterSphere,
        scatterShell,
    ]) {
        assert.equal(fn(null).length, 1)
        assert.equal(fn(inherited).length, 1)
        assert.equal(fn(arrayOpts).length, 1)
    }

    assert.throws(() => scatterMeshSurface(null), RangeError)
    assert.throws(() => scatterMeshSurface(inherited), RangeError)
    assert.throws(() => scatterMeshSurface(Object.assign([], { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0] })), RangeError)

    assert.equal(Object.isFrozen(SCATTER_LAYOUTS), true)
    for (const layout of Object.values(SCATTER_LAYOUTS)) {
        assert.equal(Object.isFrozen(layout), true)
        assert.equal(Object.isFrozen(layout.keys), true)
    }
})

test('scene/scatter-stream.js rejects sparse emitterMatrix arrays under Array.prototype pollution', () => {
    const protoMat = {}
    for (let i = 0; i < 16; i++) protoMat[i] = i % 5 === 0 ? 1 : 0
    const sparseMatrix = new Array(16)
    withProto(Array.prototype, protoMat, () => {
        assert.throws(
            () => scatterStream({
                source: { position: new Float32Array([0, 0, 0]), life: new Float32Array([1]) },
                space: 'object',
                owner: 'emitter',
                boundary: 'open',
                emitterMatrix: sparseMatrix,
            }),
            TypeError
        )
    })
})

test('scene/signals.js rejects array animation descriptors, inherited loc/kwargs, and sparse args/vector/stateful arrays', () => {
    assert.equal(isAnimationDescriptor(Object.assign([], { type: 'Oscillator', oscType: 0 })), false)
    assert.equal(isAnimationDescriptor(Object.assign([], { type: 'Midi', zone: 1 })), false)
    assert.equal(isAnimationDescriptor({ type: 'Oscillator', oscType: 0 }), true)

    withProto(Object.prototype, { line: 99, col: 77 }, () => {
        const sig = binderSignal('i', 'index', {})
        assert.deepEqual(sig.loc, { line: 0, col: 0 })
        assert.throws(
            () => evaluateSignal(sig, 0, new Map(), {}),
            (err) => err instanceof ReferenceError && err.loc.line === 0 && err.loc.col === 0
        )
    })

    const numNode = (value) => ({ type: 'Number', value })
    const read = (arg) => arg.value
    const anchor = { loc: { line: 1, col: 1 } }

    withProto(Object.prototype, { seed: numNode(123) }, () => {
        const fromDefault = compileSignal(
            { type: 'Call', name: 'snoise', args: [numNode(0.25)], kwargs: {}, loc: { line: 1, col: 1 } },
            read,
            anchor
        )
        const withZeroSeed = compileSignal(
            { type: 'Call', name: 'snoise', args: [numNode(0.25)], kwargs: { seed: numNode(0) }, loc: { line: 1, col: 1 } },
            read,
            anchor
        )
        assert.equal(fromDefault, withZeroSeed)
    })

    withProto(Array.prototype, { 0: numNode(2) }, () => {
        const sparseArgs = new Array(1)
        assert.throws(
            () => compileSignal(
                { type: 'Call', name: 'sin', args: sparseArgs, kwargs: {}, loc: { line: 1, col: 1 } },
                (arg) => (arg ? arg.value : undefined),
                anchor
            ),
            TypeError
        )
    })

    withProto(Array.prototype, { 1: 42 }, () => {
        const sparseValues = [1]
        sparseValues.length = 2
        assert.throws(
            () => compileSignal(
                {
                    type: 'Call',
                    name: 'select',
                    args: [numNode(0), { type: 'Array' }],
                    kwargs: { _id: { type: 'String', value: 'sel' } },
                    loc: { line: 1, col: 1 },
                },
                (arg) => (arg.type === 'Array' ? sparseValues : arg.value),
                anchor
            ),
            TypeError
        )

        const sparseStatefulValues = [5]
        sparseStatefulValues.length = 2
        const statefulSig = Object.freeze({
            type: 'SceneSignal',
            op: 'stateful',
            args: Object.freeze(['sel', 'select', 0, sparseStatefulValues]),
        })
        const clock = new SceneSignalClock(1)
        assert.throws(() => sampleStateful([statefulSig], clock, 0, new Map()), RangeError)
    })
})

test('scene/stateful-signals.js SceneSignalClock tolerates null options and ignores inherited/array resetOnJump', () => {
    const sample = () => [{ _id: 'sum', op: 'integrate', input: 60 }]

    for (const opts of [
        null,
        Object.create({ resetOnJump: true }),
        Object.assign([], { resetOnJump: true }),
    ]) {
        const clock = new SceneSignalClock(1, opts)
        clock.advance(0, sample)
        const afterFirst = clock.get('sum')
        // A large jump triggers discontinuity; resetOnJump must stay false so state is retained.
        clock.advance(0.9, sample)
        assert.equal(clock.get('sum'), afterFirst + 1)
    }

    const resetting = new SceneSignalClock(1, { resetOnJump: true })
    resetting.advance(0, sample)
    resetting.advance(0.9, sample)
    assert.equal(resetting.get('sum'), 1)
})
