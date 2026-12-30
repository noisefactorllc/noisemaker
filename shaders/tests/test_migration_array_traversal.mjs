import assert from 'node:assert/strict'
import test from 'node:test'
import { migrate, migrateCamera, migrateMeshAndLitCamera } from '../src/lang/migration.js'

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

const program = renderer => 'search synth, render\nnoise().' + renderer + '.write(o0)\nrender(o0)'

test('landscape migration preserves transform text and diagnostics without array hooks', () => {
    const input = program('renderLandscape3d(rotateY: 0.3)')
    const expected = migrateCamera(input)
    assert.match(expected.source, /camera\(pos:/)
    assert.match(expected.source, /rotation: vec3\(/)
    assert.ok(expected.report.length)
    for (const key of ['forEach', 'filter', 'some', 'map', 'find', 'join', 'sort', 'includes', Symbol.iterator, '1']) {
        assert.deepEqual(without(key, () => migrateCamera(input)), expected)
    }
})

test('mesh migration keeps its camera and argument order without array hooks', () => {
    const input = program('meshRender(rotateX: 0.5)')
    const expected = migrateMeshAndLitCamera(input)
    assert.match(expected.source, /camera\(pos: \[0, 0, 10\]/)
    assert.match(expected.source, /offset: vec3\(0, 0, 0\), rotation:/)
    for (const key of ['forEach', 'map', 'sort', 'filter', 'find', 'join', 'every', Symbol.iterator, '1']) {
        assert.deepEqual(without(key, () => migrateMeshAndLitCamera(input)), expected)
    }
})

test('full migration orders rules and repeated edits without inherited lookups', () => {
    const input = program('renderLandscape3d()')
    const expected = migrate(input)
    assert.equal(expected.changed, true)
    for (const key of ['sort', 'indexOf', 'slice', 'map', 'includes', 'some', 'find', 'filter', 'join', Symbol.iterator, '1']) {
        const result = without(key, () => migrate(input))
        assert.deepEqual(result, expected)
        assert.equal(without(key, () => migrate(result.source)).changed, false)
    }
})

test('transitive effect aliases still rewrite keyword slots on the final call', () => {
    const source = [
        'search synth, vj',
        'migration 11',
        'let first = endlessPrint',
        'let second = first',
        'let last = second',
        'noise().last(glow: 0.3, bass: 0.25).write(o0)',
        'render(o0)'
    ].join('\n')
    const expected = source.replace('migration 11', 'migration 12').replace(', bass: 0.25', '')
    for (const key of ['shift', 'some', 'includes', 'slice', 'filter', Symbol.iterator, '2']) {
        assert.equal(without(key, () => migrate(source)).source, expected)
    }
})

test('removing all arguments ignores inherited neighbors on both sides', () => {
    const source = 'search vj\nmigration 11\nendlessPrint(bass: 1, mid: 2).write(o0)\nrender(o0)'
    const expected = source.replace('migration 11', 'migration 12').replace('bass: 1, mid: 2', '')
    for (const key of ['-1', '2']) assert.equal(without(key, () => migrate(source)).source, expected)
})
