import assert from 'node:assert/strict'
import test from 'node:test'
import { invertOrIdentity } from '../src/rendering/mesh-renderer.js'
import { colorMix, hsl, hexRgb } from '../src/scene/colors.js'
import { compileSignal, sampleStateful } from '../src/scene/signals.js'

function without(key, run) {
    const original = Object.getOwnPropertyDescriptor(Array.prototype, key)
    const fail = () => { throw new Error('unexpected array access ' + String(key)) }
    try {
        Object.defineProperty(Array.prototype, key, {
            configurable: true,
            ...(original ? { value: fail } : { get: fail, set: fail })
        })
        return run()
    } finally {
        if (original) Object.defineProperty(Array.prototype, key, original)
        else delete Array.prototype[key]
    }
}

test('singular mesh diagnostics preserve sparse scale components without join', () => {
    const warn = console.warn
    let message
    try {
        console.warn = value => { message = value }
        const node = { id: 'mesh', _scale: [1, , 0] }
        const out = new Float32Array(16)
        const ok = without('join', () => invertOrIdentity(out, new Float32Array(16), node, 'mesh'))
        assert.equal(ok, false)
        assert.equal(out[0], 1)
    } finally {
        console.warn = warn
    }
    assert.match(message, /scale \[1, , 0\]/)
})

test('color conversions preserve linear, sRGB and HSL mixes under array overrides', () => {
    const a = [1.5, 0.1, 0.4]
    const b = new Float32Array([0.6, 0.2, 0.3])
    const sample = () => [
        colorMix(a, b, 0.25, 'linear'), colorMix(a, b, 0.6, 'srgb'),
        colorMix(a, b, 0.5, 'hsl'), colorMix(a, a, 0.5, 'hsl'), hsl(0, 1, 0.5), hexRgb(b)
    ]
    const expected = sample()
    for (const key of ['map', 'every', 'forEach', Symbol.iterator, '1']) {
        assert.deepEqual(without(key, sample), expected)
    }
})

test('short color operands do not acquire a prototype channel', () => {
    const mix = () => colorMix([1, 0, 1], [1, 0], 0.5, 'linear')
    assert.deepEqual(without('2', mix), [1, 0, NaN])
})

test('signal parameter order and optional fields are independent of array methods', () => {
    const call = { type: 'Call', name: 'integrate', args: [], kwargs: {
        input: { value: 4 }, _id: { type: 'String', value: 'total' }
    } }
    const compile = () => compileSignal(call, arg => arg.value)
    const signal = compile()
    assert.deepEqual(signal.args, ['total', 'integrate', 4, null, null, null, null])
    for (const key of ['indexOf', 'map', 'includes', '1']) {
        assert.deepEqual(without(key, compile), signal)
    }
})

test('stateful sampling visits parameters in declaration order without forEach', () => {
    const signal = { args: ['total', 'integrate', 4, 2, null, null, true] }
    let result
    const clock = { advance(phase, nodes, resolve) { result = resolve(nodes(phase)[0], () => 0) } }
    without('forEach', () => sampleStateful([signal], clock, 0, new Map()))
    assert.deepEqual(result, { _id: 'total', op: 'integrate', input: 4, initial: 2, wrap: true })
})
