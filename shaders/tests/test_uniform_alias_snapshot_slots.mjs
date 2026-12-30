import assert from 'node:assert/strict'
import test from 'node:test'
import { writeBoundVectorComponents, writeUniformAliases } from '../src/runtime/uniform-aliases.js'

function withGuardedSlots(run) {
    const first = Object.getOwnPropertyDescriptor(Array.prototype, '0')
    const second = Object.getOwnPropertyDescriptor(Array.prototype, '1')
    const trap = { configurable: true, set() { throw new Error('inherited slot') } }
    try {
        Object.defineProperty(Array.prototype, '0', trap)
        Object.defineProperty(Array.prototype, '1', trap)
        return run()
    } finally {
        if (first) Object.defineProperty(Array.prototype, '0', first)
        else delete Array.prototype[0]
        if (second) Object.defineProperty(Array.prototype, '1', second)
        else delete Array.prototype[1]
    }
}

test('each alias receives an independent copy of the first own component reads', () => {
    const pass = { uniformAliases: { a: 'tint', b: 'tint' }, uniforms: {} }
    const input = new Array(2)
    let reads = 0
    Object.defineProperty(input, 0, { get() { return ++reads } })
    const proto = Object.create(Array.prototype)
    Object.defineProperty(proto, 1, { get() { throw new Error('inherited read') } })
    Object.setPrototypeOf(input, proto)
    const changed = withGuardedSlots(() => writeUniformAliases(pass, 'tint', 'color', input))
    assert.equal(changed, true)
    assert.equal(reads, 1)
    assert.deepEqual(pass.uniforms.a, [1, undefined])
    pass.uniforms.a[0] = 3
    assert.deepEqual(pass.uniforms.b, [1, undefined])
})

test('component edits preserve bindings and skip missing entries under inherited setters', () => {
    const binding = { name: 'time' }
    const pass = {
        uniformAliases: { other: 'tint' },
        uniforms: { color: [0, binding], other: [1, ,] }
    }
    const edit = [0.5, 0.75]
    Object.defineProperty(edit, 1, { get() { throw new Error('bound component read') } })
    withGuardedSlots(() => writeBoundVectorComponents(pass, 'tint', 'color', edit))
    assert.deepEqual(pass.uniforms.color, [0.5, binding])
    assert.equal(pass.uniforms.color[1], binding)
    assert.deepEqual(pass.uniforms.other, [0.5, undefined])
})

test('copying a cached vector bypasses a shadowed slice method', () => {
    const pass = { uniformAliases: { a: 'tint', b: 'tint' }, uniforms: {} }
    const original = Array.prototype.slice
    try {
        Array.prototype.slice = () => { throw new Error('shadow slice') }
        writeUniformAliases(pass, 'tint', 'color', [0.5, 1])
    } finally {
        Array.prototype.slice = original
    }
    assert.deepEqual(pass.uniforms.b, [0.5, 1])
    assert.notEqual(pass.uniforms.a, pass.uniforms.b)
})
