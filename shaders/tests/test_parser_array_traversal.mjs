import assert from 'node:assert/strict'
import test from 'node:test'
import { lex } from '../src/lang/lexer.js'
import { parse } from '../src/lang/parser.js'

function parseWithout(source, key, descriptor) {
    const tokens = lex(source)
    const old = Object.getOwnPropertyDescriptor(Array.prototype, key)
    try {
        Object.defineProperty(Array.prototype, key, {
            configurable: true,
            ...descriptor
        })
        return parse(tokens)
    } finally {
        if (old) Object.defineProperty(Array.prototype, key, old)
        else delete Array.prototype[key]
    }
}

function unexpected() { throw new Error('unexpected array access') }

const source = 'search synth, filter\n// before\nnoise(scale: midi(channel: 1)).write(o0)\n// after'

test('comments, MIDI parameters and namespace metadata survive a throwing array iterator', () => {
    const expected = parse(lex(source))
    const actual = parseWithout(source, Symbol.iterator, { value: unexpected })
    assert.deepEqual(actual, expected)
    assert.deepEqual(actual.namespace.searchOrder, ['synth', 'filter'])
})

test('namespace construction does not invoke inherited map or slice', () => {
    for (const key of ['map', 'slice']) {
        const actual = parseWithout(source, key, { value: unexpected })
        assert.equal(actual.namespace.imports[1].name, 'filter')
        assert.equal(actual.namespace.default.name, 'synth')
    }
})

test('oscillator and MIDI keyword checks do not use every or includes', () => {
    const code = 'search synth\nnoise(scale: osc(min: 1), rotation: midi(channel: 2)).write(o0)'
    const expected = parse(lex(code))
    for (const key of ['every', 'includes']) {
        assert.deepEqual(parseWithout(code, key, { value: unexpected }), expected)
    }
})

test('invalid parameter lists preserve the original message without join', () => {
    const code = 'search synth\nnoise(scale: midi(unknown: 3)).write(o0)'
    assert.throws(() => parseWithout(code, 'join', { value: unexpected }),
        /midi\(\) unknown parameter 'unknown'.*Valid: channel, mode, min, max, sensitivity, name, id, cc, nrpn, zone, members/)
})

test('comments and namespace lists use own slots under inherited numeric accessors', () => {
    const expected = parse(lex(source))
    const actual = parseWithout(source, '1', { get: unexpected, set: unexpected })
    assert.deepEqual(actual, expected)
})
