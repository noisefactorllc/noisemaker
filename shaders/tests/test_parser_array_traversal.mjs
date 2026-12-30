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

function withInheritedDescriptorGet(run) {
    const old = Object.getOwnPropertyDescriptor(Object.prototype, 'get')
    try {
        Object.defineProperty(Object.prototype, 'get', { __proto__: null, configurable: true, value: unexpected })
        return run()
    } finally {
        if (old) Object.defineProperty(Object.prototype, 'get', { __proto__: null, ...old })
        else delete Object.prototype.get
    }
}

test('token positions and lexical diagnostics ignore inherited descriptor fields', () => {
    const tokens = withInheritedDescriptorGet(() => lex(source))
    assert.deepEqual(tokens[0].position, lex(source)[0].position)
    assert.equal(Object.getOwnPropertyDescriptor(tokens[0], 'position').enumerable, false)
    assert.throws(() => withInheritedDescriptorGet(() => lex('"unfinished')),
        error => error instanceof SyntaxError && error.diagnostic?.stage === 'lexer')
})

test('scene arguments, statement order and parser diagnostics ignore inherited descriptor fields', () => {
    const text = 'search synth\nlet size = 1\n// camera\nscene(camera(pos: [0, 0, 3]), mesh("box")).write(o0)\nrender(o0)'
    const tokens = lex(text)
    const expected = parse(tokens)
    const actual = withInheritedDescriptorGet(() => parse(tokens))
    assert.deepEqual(actual, expected)
    assert.equal(actual.vars[0].planIndex, 0)
    const invalid = lex('search synth\nscene(camera(')
    assert.throws(() => withInheritedDescriptorGet(() => parse(invalid)),
        error => error instanceof SyntaxError && error.diagnostic?.stage === 'parser')
})
