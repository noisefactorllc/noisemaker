import assert from 'node:assert/strict'
import test from 'node:test'

import { parseOBJ } from '../src/runtime/obj-parser.js'

function withPatchedMapIntrinsics(overrides, fn) {
    const keys = Object.keys(overrides).concat(Object.getOwnPropertySymbols(overrides))
    const saved = keys.map((key) => [key, Object.getOwnPropertyDescriptor(Map.prototype, key)])
    for (const key of keys) {
        Object.defineProperty(Map.prototype, key, {
            value: overrides[key],
            configurable: true,
            writable: true,
        })
    }
    try {
        return fn()
    } finally {
        for (const [key, desc] of saved) {
            if (desc) {
                Object.defineProperty(Map.prototype, key, desc)
            } else {
                delete Map.prototype[key]
            }
        }
    }
}

test('parseOBJ preserves smooth normals across shared non-collinear faces and position rounding under Map prototype tampering', () => {
    // Two perpendicular faces share (0, 0, 0) and (0, 1, 0), with the second face
    // slightly offset within the 1e-4 rounding bucket so smoothing still merges them.
    const obj = [
        'v 0 0 0',
        'v 1 0 0',
        'v 0 1 0',
        'v 0.00001 0 0',
        'v 0 1.00001 0',
        'v 0 0 1',
        'f 1 2 3',
        'f 4 5 6',
    ].join('\n')

    const baseline = parseOBJ(obj)
    const expectedShared = -Math.SQRT1_2
    assert.ok(Math.abs(baseline.normals[0] - expectedShared) < 1e-5)
    assert.ok(Math.abs(baseline.normals[1]) < 1e-5)
    assert.ok(Math.abs(baseline.normals[2] - expectedShared) < 1e-5)

    const noopOverrides = {
        get() { return undefined },
        set() { return this },
        has() { return false },
        values() { return [][Symbol.iterator]() },
        forEach() {},
        [Symbol.iterator]() { return [][Symbol.iterator]() },
    }
    const throwOverrides = {
        get() { throw new Error('tampered Map.get') },
        set() { throw new Error('tampered Map.set') },
        has() { throw new Error('tampered Map.has') },
        values() { throw new Error('tampered Map.values') },
        forEach() { throw new Error('tampered Map.forEach') },
        [Symbol.iterator]() { throw new Error('tampered Map iterator') },
    }

    for (const overrides of [noopOverrides, throwOverrides]) {
        const result = withPatchedMapIntrinsics(overrides, () => parseOBJ(obj))
        assert.deepEqual(Array.from(result.positions), Array.from(baseline.positions))
        assert.deepEqual(Array.from(result.normals), Array.from(baseline.normals))
        assert.deepEqual(Array.from(result.uvs), Array.from(baseline.uvs))
        assert.deepEqual(Array.from(result.indices), Array.from(baseline.indices))
    }
})

test('parseOBJ preserves mixed explicit normals and degenerate fallback normals under Map prototype tampering', () => {
    const obj = [
        'v 0 0 0',
        'v 1 0 0',
        'v 0 1 0',
        'v 0 0 1',
        // Isolated degenerate triangle for fallback normal [0, 0, 1]
        'v 5 5 5',
        'v 5 5 5',
        'v 5 5 5',
        'vn 0 2 0',
        'vn 0 0 0',
        // Face 1: vertex 1 uses explicit vn 1 -> [0, 1, 0]; vertex 2 has invalid zero vn 2 -> computed; vertex 3 omits vn -> computed
        'f 1//1 2//2 3',
        // Face 2: non-collinear face sharing vertices 1 and 3 with computed normals
        'f 1 3 4',
        // Face 3: degenerate triangle falling back to [0, 0, 1]
        'f 5 6 7',
    ].join('\n')

    const baseline = parseOBJ(obj)
    // First emitted vertex of face 1 is v0 (index 0) with explicit normal [0, 1, 0]
    assert.deepEqual(Array.from(baseline.normals.slice(0, 3)), [0, 1, 0])
    // Last triangle is degenerate -> fallback [0, 0, 1]
    assert.deepEqual(Array.from(baseline.normals.slice(-9)), [0, 0, 1, 0, 0, 1, 0, 0, 1])

    const tampered = withPatchedMapIntrinsics(
        {
            get() { throw new Error('tampered Map.get') },
            set() { throw new Error('tampered Map.set') },
            has() { throw new Error('tampered Map.has') },
            values() { throw new Error('tampered Map.values') },
            forEach() { throw new Error('tampered Map.forEach') },
        },
        () => parseOBJ(obj)
    )
    assert.deepEqual(Array.from(tampered.normals), Array.from(baseline.normals))
})
