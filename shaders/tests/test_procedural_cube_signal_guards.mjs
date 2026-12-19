import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { marchingCubes } from '../src/geometry/procedural.js'
import { crossLayout } from '../src/renderer/cubeExport.js'
import { lowerSignalBinary } from '../src/scene/signal-shaders.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

function withArrayPrototypePollution(index, value, fn) {
    Object.defineProperty(Array.prototype, index, {
        value,
        configurable: true,
        writable: true,
    })
    try {
        return fn()
    } finally {
        delete Array.prototype[index]
    }
}

test('marchingCubes rejects sparse array holes under prototype pollution and keeps JSDoc attached', () => {
    withArrayPrototypePollution('1', 1, () => {
        const sparse = [-1, , 1, 1, 1, 1, 1, 1]
        assert.throws(
            () => marchingCubes(sparse, 2, 2, 2, 0),
            (err) => err instanceof TypeError && /marchingCubes field\[1\]/.test(err.message)
        )
    })

    const inheritedArrayLike = Object.assign(
        Object.create({ 0: -1, 1: 1, 2: 1, 3: 1, 4: 1, 5: 1, 6: 1, 7: 1 }),
        { length: 8 }
    )
    assert.throws(
        () => marchingCubes(inheritedArrayLike, 2, 2, 2, 0),
        (err) => err instanceof TypeError && /marchingCubes field\[0\]/.test(err.message)
    )

    const source = fs.readFileSync(path.join(REPO_ROOT, 'shaders/src/geometry/procedural.js'), 'utf8')
    assert.match(
        source,
        /\* @returns \{Geometry\} The extracted triangle mesh\n \*\/\nexport function marchingCubes\(/
    )

    const geo = marchingCubes([-1, 1, 1, 1, 1, 1, 1, 1], 2, 2, 2, 0)
    assert.ok(geo.positions.length > 0)
})

test('crossLayout rejects array face records while preserving valid plain face objects', () => {
    const validFace = () => ({ width: 2, height: 2, data: new Uint8Array(16) })
    const arrayFace = Object.assign([], validFace())

    assert.throws(
        () => crossLayout([arrayFace, validFace(), validFace(), validFace(), validFace(), validFace()]),
        (err) => err instanceof TypeError && /crossLayout face 0 must be an object/.test(err.message)
    )
    assert.throws(
        () => crossLayout([validFace(), validFace(), arrayFace, validFace(), validFace(), validFace()]),
        (err) => err instanceof TypeError && /crossLayout face 2 must be an object/.test(err.message)
    )

    const out = crossLayout([validFace(), validFace(), validFace(), validFace(), validFace(), validFace()])
    assert.equal(out.width, 8)
    assert.equal(out.height, 6)
    assert.equal(out.data.byteLength, 8 * 6 * 4)
})

test('lowerSignalBinary validates language and non-empty string operands', () => {
    for (const badLang of [null, undefined, '', 'hlsl', 'GLSL', 123, Symbol('lang'), Object.create(null)]) {
        assert.throws(
            () => lowerSignalBinary(badLang, '+', '1', '2'),
            (err) => err instanceof TypeError && /language/.test(err.message)
        )
    }

    for (const badOperand of [null, undefined, '', 1, Symbol('op'), Object.create(null)]) {
        assert.throws(
            () => lowerSignalBinary('glsl', '+', badOperand, '2'),
            (err) => err instanceof TypeError && /operands/.test(err.message)
        )
        assert.throws(
            () => lowerSignalBinary('wgsl', '/', '1', badOperand),
            (err) => err instanceof TypeError && /operands/.test(err.message)
        )
    }

    assert.throws(
        () => lowerSignalBinary('glsl', '^', '1', '2'),
        (err) => err instanceof TypeError && /operator/.test(err.message)
    )

    assert.equal(lowerSignalBinary('glsl', '/', '1', '4'), '(float(1) / float(4))')
    assert.equal(lowerSignalBinary('wgsl', '%', '-5', '3'), '(f32(-5) - trunc(f32(-5) / f32(3)) * f32(3))')
})
