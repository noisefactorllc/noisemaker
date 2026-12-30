import assert from 'node:assert/strict'
import test from 'node:test'
import { vec3, mat4, quat } from '../src/scene/linalg.js'
import { lex, scanArrowSource } from '../src/lang/lexer.js'

function without(key, run) {
    const old = Object.getOwnPropertyDescriptor(Array.prototype, key)
    const fail = () => { throw new Error('unexpected array access ' + String(key)) }
    try {
        Object.defineProperty(Array.prototype, key, {
            configurable: true,
            ...(old ? { value: fail } : { get: fail, set: fail })
        })
        return run()
    } finally {
        if (old) Object.defineProperty(Array.prototype, key, old)
        else delete Array.prototype[key]
    }
}

test('scene constructors preserve component order without an array iterator', () => {
    const make = () => [
        vec3.fromValues(-1, 2, 3), quat.create(), mat4.create(), mat4.fromValues(1, 0, -0, 2.5)
    ]
    const expected = make()
    assert.deepEqual(without(Symbol.iterator, make), expected)
    assert.equal(expected[3].length, 4)
    assert.ok(Object.is(expected[3][2], -0))
})

test('lookAt creates its double precision scratch vectors without iteration', () => {
    const look = () => mat4.lookAt(new Float64Array(16), [1, 2, 3], [0, 0, 0], [0, 1, 0])
    assert.deepEqual(without(Symbol.iterator, look), look())
})

test('matrix copy owns its temporary slots even with aliased input and output', () => {
    const a = mat4.create()
    a[12] = 4
    const expected = a.slice()
    assert.deepEqual(without('1', () => mat4.copy(a, a)), expected)
})

test('lexer distinguishes the first surface from a commented member', () => {
    assert.throws(() => without('-1', () => lex('// first\no8')), /out of range/)
    const tokens = without('-1', () => lex('thing. /* member */ o8'))
    assert.equal(tokens[3].lexeme, 'o8')
})

test('nested arrow scanning and token positions ignore overridden stack access', () => {
    const source = '() => ([1, 2][0]), next'
    const expected = lex(source)
    for (const key of ['pop', 'at', '1']) {
        const actual = without(key, () => lex(source))
        assert.deepEqual(actual, expected)
        assert.deepEqual(actual[0].position, expected[0].position)
    }
    assert.deepEqual(scanArrowSource(')', 0), { end: 1, hasContent: true })
})
