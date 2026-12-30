import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { computeProgramOverlap } from '../src/runtime/tiling.js'
import { formatDslError } from '../src/lang/error-formatter.js'
import { VALID_NAMESPACES, registerNamespace, unregisterNamespace } from '../src/runtime/tags.js'

function without(key, run) {
    const length = Array.prototype.length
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
        Array.prototype.length = length
    }
}

test('object surface references and combined tiling diagnostics do not call array hooks', () => {
    const render = { kind: 'output', name: 'o0' }
    const compiled = { plans: [{ chain: [{ temp: 0, op: 'mock' }], write: render }], render }
    const getEffect = () => ({ tiling: 'exact', textures: { z: { persistent: true }, a: { persistent: true } }, passes: [] })
    const run = () => computeProgramOverlap(compiled, { getEffect })
    const expected = run()
    assert.match(expected.blockers[0].reason, /texture 'z'; declares persistent texture 'a'/)
    for (const key of ['includes', 'join']) assert.deepEqual(without(key, run), expected)
})

test('DSL diagnostics retain line breaks and caret placement without array joins', () => {
    for (const line of [0, 1, 4]) {
        const error = new SyntaxError('unexpected at line ' + line + ' col 2')
        const render = () => formatDslError('x\n\ty', error)
        const expected = render()
        assert.match(expected, /SyntaxError: unexpected/)
        assert.equal(without('join', render), expected)
    }
})

test('unregistering a namespace does not read an inherited successor in a sparse list', () => {
    const size = VALID_NAMESPACES.length
    const id = 'sparseNeighbor'
    try {
        registerNamespace(id, { description: 'test' })
        VALID_NAMESPACES.length++
        assert.equal(without(String(size + 1), () => unregisterNamespace(id)), true)
        assert.equal(VALID_NAMESPACES.length, size + 1)
        assert.ok(!Object.hasOwn(VALID_NAMESPACES, size))
    } finally {
        unregisterNamespace(id)
        VALID_NAMESPACES.length = size
    }
})

// Only inspect constants created at module load, before any imported functions run.
function initialize(file, expression) {
    const source = readFileSync(new URL('../src/' + file + '.js', import.meta.url), 'utf8')
    return runInNewContext(`
        const forbidden = () => { throw new Error('unexpected array hook') }
        Array.prototype.map = forbidden
        Array.prototype[Symbol.iterator] = forbidden
        Object.defineProperty(Array.prototype, '0', { get: forbidden, set: forbidden })
        ${source.replace(/^import .*$/gm, '').replace(/^export /gm, '')}
        JSON.stringify(${expression})
    `)
}

test('built-in tags, namespaces and reserved names initialize without array hooks', () => {
    assert.equal(initialize('runtime/tags', "[VALID_NAMESPACES, _RESERVED_OBJECT_KEYS.has('prototype'), isIOFunction('render')]"),
        JSON.stringify([VALID_NAMESPACES, true, true]))
})

test('still surface picture and pass fields initialize without array iterators', () => {
    assert.equal(initialize('rendering/still-surfaces',
        "[FROM_PICTURE.has('resolution'), FROM_PICTURE.has('aspect'), PLAIN_FIELDS.has('program')]"), '[true,true,true]')
})
