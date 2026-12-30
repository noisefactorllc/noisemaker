import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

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
    statefulNodes,
} from '../src/scene/signals.js'
import { colorMix } from '../src/scene/colors.js'
import { scatterBirth } from '../src/scene/scatter-birth.js'
import { SceneSignalClock, StatefulSignalStore } from '../src/scene/stateful-signals.js'

test('packed streams snapshot format fields once and keep the first position', () => {
    const options = { space: 'world', owner: 'stream', boundary: 'open' }
    let reads = 0, ages = 0, lives = 0
    const source = {
        get xyz0() { return new Float32Array([++reads, 2, 3, 1]) },
        get age() { ages++; return undefined },
        get life() { lives++; return undefined }
    }
    assert.equal(scatterStream({ ...options, source }).instances[0].position[0], 1)
    assert.deepEqual([reads, ages, lives], [1, 1, 1])
})

test('packed streams accept foreign buffers of the declared element types only', () => {
    const options = { space: 'world', owner: 'stream', boundary: 'open' }
    const source = runInNewContext(`({
        xyz0: new Float32Array([2, 3, 4, 1]), vel0: new Float32Array(4),
        mask: new Uint8Array([1]), birthOrdinal: new Uint32Array([5])
    })`)
    assert.equal(scatterStream({ ...options, source }).instances[0].position[0], 2)
    const mask = new Uint16Array([1])
    Object.defineProperty(mask, Symbol.toStringTag, { value: 'Uint8Array' })
    assert.throws(() => scatterStream({ ...options, source: { ...source, mask } }), /stream mask/)
})

test('binder signals reject inherited argument slots', () => {
    const args = Object.setPrototypeOf(new Array(2), Object.assign(Object.create(Array.prototype), {
        0: 'i', 1: 'index'
    }))
    const signal = { type: 'SceneSignal', op: 'binder', args }
    assert.throws(() => evaluateSignal(signal, 0, new Map(), { i: { index: 42 } }), ReferenceError)
})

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

test('scene/signals.js snapshots the animation descriptor type once', () => {
    let reads = 0
    const descriptor = { get type() { return ++reads === 1 ? 'Midi' : 'Audio' }, channel: 1 }
    assert.equal(isAnimationDescriptor(descriptor), true)
    assert.equal(reads, 1)
    const view = Object.assign(new DataView(new ArrayBuffer(4)), { type: 'Midi', channel: 1 })
    assert.equal(isAnimationDescriptor(view), false)
})

test('scene/signals.js ignores map arguments appended while reading the first value', () => {
    const args = []
    Object.defineProperty(args, 0, { get() {
        args.push({ value: [0, 2] })
        return { value: 0.5 }
    } })
    assert.equal(compileSignal({ type: 'Call', name: 'map', args }, arg => arg.value), 0.5)
})

test('scene/signals.js keeps math arity fixed through keyword getters', () => {
    const args = [{ value: 0.25 }]
    const call = {
        type: 'Call', name: 'sin', args,
        get kwargs() {
            args.push({ get value() { throw new Error('read appended argument') } })
            return {}
        },
    }
    assert.equal(compileSignal(call, arg => arg.value), Math.sin(0.25))
})

test('scene/signals.js uses the stateful id it validated', () => {
    let reads = 0
    const id = { type: 'String', get value() { return ++reads === 1 ? 'motion' : 'bad id' } }
    const signal = compileSignal({
        type: 'Call', name: 'smooth', args: [{ value: 2 }, { value: 0.1 }], kwargs: { _id: id },
    }, arg => arg.value)
    assert.equal(signal.args[0], 'motion')
    assert.equal(reads, 1)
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

function withInheritedArraySetter(fn) {
    const length = Array.prototype.length
    const original = Object.getOwnPropertyDescriptor(Array.prototype, '0')
    try {
        Object.defineProperty(Array.prototype, '0', {
            configurable: true,
            set() { throw new Error('inherited slot') },
        })
        return fn()
    } finally {
        if (original) Object.defineProperty(Array.prototype, '0', original)
        else delete Array.prototype[0]
        Array.prototype.length = length
    }
}

function withoutIterator(target, fn) {
    const original = Object.getOwnPropertyDescriptor(target, Symbol.iterator)
    try {
        Object.defineProperty(target, Symbol.iterator, {
            configurable: true,
            get() { throw new Error('unexpected iterator') },
        })
        return fn()
    } finally {
        if (original) Object.defineProperty(target, Symbol.iterator, original)
        else delete target[Symbol.iterator]
    }
}

test('signal compilation and evaluation write their own arguments', () => {
    const call = { type: 'Call', name: 'sin', args: [{ value: 0.5 }] }
    const signal = { type: 'SceneSignal', op: 'sin', args: [0.5] }
    const expected = Math.sin(0.5)
    assert.equal(withInheritedArraySetter(() => compileSignal(call, arg => arg.value)), expected)
    assert.equal(withInheritedArraySetter(() => evaluateSignal(signal, 0)), expected)
    assert.equal(withoutIterator(Array.prototype, () => evaluateSignal(signal, 0)), expected)
})

test('stateful arguments use indexed values from compilation through sampling', () => {
    const call = {
        type: 'Call', name: 'select', args: [{ value: 1 }, { value: [3, 9] }],
        kwargs: { _id: { type: 'String', value: 'choice' } },
    }
    const signal = withoutIterator(Array.prototype, () => compileSignal(call, arg => arg.value))
    assert.deepEqual(signal.args, ['choice', 'select', 1, [3, 9]])
    const args = signal.args.slice()
    const clock = new SceneSignalClock(1)
    withoutIterator(args, () => sampleStateful([{ ...signal, args }], clock, 0, new Map()))
    assert.equal(clock.get('choice'), 9)
})

test('stateful traversal preserves dependency order and deduplicates without map iterators', () => {
    const a = { type: 'SceneSignal', op: 'stateful', args: ['a', 'select', 0, [1]] }
    const b = { type: 'SceneSignal', op: 'stateful', args: ['b', 'select', 0, [a]] }
    const nodes = withProto(Map.prototype, { values() { throw new Error('unexpected values') } },
        () => withInheritedArraySetter(() => statefulNodes([b, a])))
    assert.deepEqual(nodes, [a, b])
})

test('select snapshots own candidates and commits the tick without map iteration', () => {
    const store = new StatefulSignalStore()
    const node = { _id: 'choice', op: 'select', index: 1, values: [3, 9] }
    withInheritedArraySetter(() => store.step([node]))
    assert.equal(store.get('choice'), 9)
    withoutIterator(Map.prototype, () => store.step([{ ...node, index: 0 }]))
    assert.equal(store.get('choice'), 3)
    assert.throws(() => store.step([{ ...node, values: [NaN, 2] }]), /candidate/)
    assert.equal(store.get('choice'), 3)
})

test('HSL interpolation retains the HDR range without inherited writes or iterators', () => {
    const mix = () => colorMix([-0.4, 2, 1], [3, 0, 0.1], 0.6, 'hsl')
    const expected = mix()
    assert.deepEqual(withInheritedArraySetter(mix), expected)
    assert.deepEqual(withoutIterator(Array.prototype, mix), expected)
})

test('birth samples preserve the emitter matrix and direction under inherited setters', () => {
    const options = {
        space: 'object', boundary: 'open', direction: 'field', speed: 2,
        emitterMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 4, 0, 0, 1],
        source: [{ position: [1, 0, 0], field: [0, 3, 4] }],
    }
    const state = withInheritedArraySetter(() => scatterBirth(options))
    assert.deepEqual(state.position, new Float32Array([5, 0, 0]))
    assert.deepEqual(state.velocity, new Float32Array([0, 1.2, 1.6]))
    const normal = {
        ...options, direction: 'normal', spread: 20,
        source: [{ position: [1, 0, 0], normal: [0, 3, 4] }],
    }
    assert.deepEqual(withInheritedArraySetter(() => scatterBirth(normal)), scatterBirth(normal))
})

test('typed emitter matrices preserve transformed positions under inherited setters', () => {
    const emitterMatrix = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 4, 0, 0, 1])
    const source = { position: new Float32Array([1, 0, 0]), life: new Float32Array([1]) }
    const result = withInheritedArraySetter(() => scatterStream({
        owner: 'emitter', space: 'object', boundary: 'open', emitterMatrix, source,
    }))
    assert.deepEqual(result.instances[0].position, new Float32Array([5, 0, 0]))
})
