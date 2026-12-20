import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
    baselineForGpu,
    compareFrame,
    pinCaseErrors,
    readbackOrder,
    rowsInOrder,
    withGpuBaseline,
} from '../scripts/pin-baselines.mjs'
import {
    featureEntry,
    findRegions,
    grammarProduction,
    markGrammar,
    regionBody,
    unmarked,
} from '../scripts/generate-stability-docs.mjs'

test('pin-baselines guards prototype GPU keys, __proto__, unknown readback orders, invalid dimensions, and null inputs', () => {
    assert.throws(() => baselineForGpu({ baselines: {} }, 'toString'), /No pin baseline for this GPU: toString/)
    assert.throws(() => withGpuBaseline(null, null), /GPU could not be identified/)
    assert.throws(
        () => withGpuBaseline(null, { case: 'c', resolution: [1, 1], gpu: '__proto__', webgl2: {}, webgpu: {} }),
        /Refusing reserved GPU key/,
    )
    assert.throws(() => rowsInOrder(new Uint8Array(4), 1, 1, 'top-down', 'bogus'), /Unknown target readback order/)
    assert.throws(() => rowsInOrder(new Uint8Array(4), 1, 1, 'bogus', 'top-down'), /Unknown source readback order/)
    assert.throws(() => rowsInOrder(new Uint8Array(0), 0, 0, 'top-down', 'top-down'), /Invalid frame dimensions/)
    assert.throws(() => rowsInOrder(null, 1, 1, 'top-down', 'top-down'), TypeError)
    assert.throws(() => compareFrame('webgl2', {}, null), TypeError)
})

test('generate-stability-docs handles CRLF regions and guards missing prose entries and null inputs', () => {
    const crlf = 'intro\r\n.. stability:begin scene.fog\r\nold\r\n.. stability:end scene.fog\r\n'
    const regions = findRegions(crlf)
    assert.equal(regions.length, 1)
    assert.equal(regions[0].key, 'scene.fog')

    assert.throws(() => findRegions(null), TypeError)
    assert.throws(() => featureEntry('page.rst', 'toString', {}), /missing experimental prose entry for 'toString'/)
    assert.throws(() => regionBody('page.rst', 'scene.fog', {}, null), TypeError)
    assert.equal(grammarProduction(null), null)
    assert.equal(unmarked(null), '')
    assert.throws(() => markGrammar('   FogCall ::= "fog"', null), TypeError)
})

test('readbackOrder rejects non-string backend keys and formats BigInt, cyclic, Symbol, and null-prototype inputs safely', () => {
    const cyclic = {}
    cyclic.self = cyclic

    assert.throws(() => readbackOrder(['webgl2']), /Unknown backend/)
    assert.throws(() => readbackOrder(Object.create(null)), /Unknown backend/)
    assert.throws(() => readbackOrder(1n), /Unknown backend/)
    assert.throws(() => readbackOrder(cyclic), /Unknown backend/)
    assert.throws(() => readbackOrder(Symbol('b')), /Unknown backend/)
    assert.throws(() => readbackOrder('webgpu', 1n), /Unknown readback order/)
    assert.throws(() => readbackOrder('webgpu', cyclic), /Unknown readback order/)
    assert.throws(() => readbackOrder('webgpu', Object.create(null)), /Unknown readback order/)
})

test('pinCaseErrors formats BigInt and cyclic audio safely and pin-baselines keeps JSDoc attached to pinCaseErrors', () => {
    const cyclic = {}
    cyclic.self = cyclic
    const baseCase = {
        effects: ['synth/noise'],
        dsl: 'noise().write(o0)\nrender(o0)',
        surface: 'o0',
        resolution: [4, 4],
    }

    const bigintErrors = pinCaseErrors({ ...baseCase, audio: 1n }, 'synth/noise')
    assert.ok(bigintErrors.some((e) => e.includes('pin case audio must be "ramps"')))
    const cyclicErrors = pinCaseErrors({ ...baseCase, audio: cyclic }, 'synth/noise')
    assert.ok(cyclicErrors.some((e) => e.includes('pin case audio must be "ramps"')))

    const src = fs.readFileSync(
        path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../scripts/pin-baselines.mjs'),
        'utf8',
    )
    assert.match(src, /\*\/\r?\nexport function pinCaseErrors\(/)
})

test('withGpuBaseline compares resolutions without crashing on BigInt/cyclic values or equating sparse holes', () => {
    const cyclic = []
    cyclic.push(cyclic)
    const basePin = {
        case: 'c',
        resolution: [4, 4],
        gpu: 'GPU-A',
        webgl2: { sha256: 'a' },
        webgpu: { sha256: 'b' },
    }
    const existing = withGpuBaseline(null, basePin)

    const withBigInt = withGpuBaseline(existing, { ...basePin, gpu: 'GPU-B', resolution: [4n, 4n] })
    assert.deepEqual(Object.keys(withBigInt.baselines), ['GPU-B'])

    const withCyclic = withGpuBaseline(existing, { ...basePin, gpu: 'GPU-C', resolution: cyclic })
    assert.deepEqual(Object.keys(withCyclic.baselines), ['GPU-C'])

    const sparseRes = []
    sparseRes.length = 2
    sparseRes[1] = 4
    Object.defineProperty(Array.prototype, 0, { value: 4, configurable: true, writable: true })
    try {
        const withSparse = withGpuBaseline(existing, { ...basePin, gpu: 'GPU-D', resolution: sparseRes })
        assert.deepEqual(Object.keys(withSparse.baselines), ['GPU-D'])
    } finally {
        delete Array.prototype[0]
    }
})

test('rowsInOrder guards BigInt/Symbol diagnostics, dimension overflow, sparse arrays, non-byte elements, and BigInt64Array', () => {
    const cyclic = {}
    cyclic.self = cyclic

    assert.throws(() => rowsInOrder(new Uint8Array(4), 1, 1, 1n, 'top-down'), /Unknown source readback order/)
    assert.throws(() => rowsInOrder(new Uint8Array(4), 1, 1, 'top-down', cyclic), /Unknown target readback order/)
    assert.throws(() => rowsInOrder(new Uint8Array(4), Symbol('w'), 1, 'top-down', 'top-down'), /Invalid frame dimensions/)
    assert.throws(() => rowsInOrder(new Uint8Array(4), Object.create(null), 1, 'top-down', 'top-down'), /Invalid frame dimensions/)
    assert.throws(() => rowsInOrder(new Uint8Array(4), 1e10, 1e10, 'top-down', 'top-down'), /Invalid frame dimensions/)

    const sparse = new Array(4)
    sparse[1] = 0
    sparse[2] = 0
    sparse[3] = 255
    Object.defineProperty(Array.prototype, 0, { value: 255, configurable: true, writable: true })
    try {
        assert.throws(() => rowsInOrder(sparse, 1, 1, 'top-down', 'top-down'), TypeError)
    } finally {
        delete Array.prototype[0]
    }

    assert.throws(() => rowsInOrder([NaN, 0, 0, 255], 1, 1, 'top-down', 'top-down'), TypeError)
    assert.throws(() => rowsInOrder([-1, 0, 0, 255], 1, 1, 'top-down', 'top-down'), TypeError)
    assert.throws(() => rowsInOrder([256, 0, 0, 255], 1, 1, 'top-down', 'top-down'), TypeError)
    assert.throws(() => rowsInOrder([1.5, 0, 0, 255], 1, 1, 'top-down', 'top-down'), TypeError)
    assert.throws(() => rowsInOrder(['1', 0, 0, 255], 1, 1, 'top-down', 'top-down'), TypeError)
    assert.throws(() => rowsInOrder(new BigInt64Array(4), 1, 1, 'top-down', 'top-down'), TypeError)
})

test('pin-baselines formats objects with throwing Symbol.toStringTag safely across diagnostics', () => {
    const hostile = {
        toJSON() { throw new Error('json-fail') },
        toString() { throw new Error('str-fail') },
        get [Symbol.toStringTag]() { throw new Error('tag-fail') },
    }
    const nullProtoHostile = Object.create(null)
    nullProtoHostile.toJSON = () => { throw new Error('json-fail') }
    Object.defineProperty(nullProtoHostile, Symbol.toStringTag, {
        get() { throw new Error('tag-fail') },
    })

    assert.throws(() => readbackOrder(hostile, undefined), /Unknown backend \[unformattable\]/)
    assert.throws(() => readbackOrder('webgpu', nullProtoHostile), /Unknown readback order \[unformattable\]/)
    assert.throws(() => rowsInOrder(new Uint8Array(4), hostile, 1, 'top-down', 'top-down'), /Invalid frame dimensions \[unformattable\] x 1/)
    assert.throws(() => rowsInOrder(new Uint8Array(4), 1, 1, hostile, 'top-down'), /Unknown source readback order \[unformattable\]/)
    assert.throws(() => rowsInOrder(new Uint8Array(4), 1, 1, 'top-down', nullProtoHostile), /Unknown target readback order \[unformattable\]/)

    const baseCase = {
        effects: ['synth/noise'],
        dsl: 'noise().write(o0)\nrender(o0)',
        surface: 'o0',
        resolution: [4, 4],
    }
    const errors = pinCaseErrors({ ...baseCase, audio: hostile }, 'synth/noise')
    assert.ok(errors.includes('pin case audio must be "ramps", not [unformattable]'))
})

test('rowsInOrder rejects non-byte typed arrays while accepting Uint8Array and Uint8ClampedArray', () => {
    const nonByteViews = [
        new Float32Array([0.5, Number.NaN, -1, 300]),
        new Float64Array([0, 0, 0, 255]),
        new Int8Array([-1, 0, 0, 127]),
        new Int16Array([0, 0, 0, 255]),
        new Uint16Array([300, 0, 0, 0]),
        new Int32Array([-5, 0, 0, 255]),
        new Uint32Array([0, 0, 0, 255]),
        new BigUint64Array(4),
    ]
    for (const view of nonByteViews) {
        assert.throws(() => rowsInOrder(view, 1, 1, 'top-down', 'top-down'), TypeError)
    }

    const clamped = new Uint8ClampedArray([255, 0, 0, 255, 0, 0, 255, 255])
    const reversed = rowsInOrder(clamped, 1, 2, 'top-down', 'bottom-up')
    assert.ok(reversed instanceof Uint8Array)
    assert.deepEqual([...reversed], [0, 0, 255, 255, 255, 0, 0, 255])

    const bytes = new Uint8Array([1, 2, 3, 4])
    assert.deepEqual([...rowsInOrder(bytes, 1, 1, 'top-down', 'top-down')], [1, 2, 3, 4])
})

test('withGpuBaseline rejects shared invalid resolutions and baselineForGpu rejects whitespace GPU keys', () => {
    const frameA = { webgl2: { sha256: 'a' }, webgpu: { sha256: 'b' } }
    const frameB = { webgl2: { sha256: 'c' }, webgpu: { sha256: 'd' } }

    const noResExisting = { case: 'c', baselines: { 'GPU-A': frameA } }
    const noResUpdated = withGpuBaseline(noResExisting, { case: 'c', gpu: 'GPU-B', ...frameB })
    assert.deepEqual(Object.keys(noResUpdated.baselines), ['GPU-B'])

    const sharedSparse = new Array(2)
    sharedSparse[1] = 4
    Object.defineProperty(Array.prototype, 0, { value: 4, configurable: true, writable: true })
    try {
        const sparseExisting = { case: 'c', resolution: sharedSparse, baselines: { 'GPU-A': frameA } }
        const sparseUpdated = withGpuBaseline(sparseExisting, {
            case: 'c',
            resolution: sharedSparse,
            gpu: 'GPU-B',
            ...frameB,
        })
        assert.deepEqual(Object.keys(sparseUpdated.baselines), ['GPU-B'])
    } finally {
        delete Array.prototype[0]
    }

    for (const sharedInvalid of [[Number.NaN, 4], [4n, 4n], []]) {
        const invalidExisting = { case: 'c', resolution: sharedInvalid, baselines: { 'GPU-A': frameA } }
        const invalidUpdated = withGpuBaseline(invalidExisting, {
            case: 'c',
            resolution: sharedInvalid,
            gpu: 'GPU-B',
            ...frameB,
        })
        assert.deepEqual(Object.keys(invalidUpdated.baselines), ['GPU-B'])
    }

    const sharedValid = [4, 4]
    const validExisting = { case: 'c', resolution: sharedValid, baselines: { 'GPU-A': frameA } }
    const validUpdated = withGpuBaseline(validExisting, {
        case: 'c',
        resolution: sharedValid,
        gpu: 'GPU-B',
        ...frameB,
    })
    assert.deepEqual(Object.keys(validUpdated.baselines).sort(), ['GPU-A', 'GPU-B'])

    assert.throws(() => baselineForGpu(validExisting, '   '), /GPU could not be identified/)
    assert.throws(() => baselineForGpu(validExisting, '\t\n'), /GPU could not be identified/)
})

test('pin-baselines rejects detached RGBA8 buffers and NUL-byte GPU, case, and otherFields entries', () => {
    const detachedU8 = new Uint8Array(4)
    structuredClone(detachedU8, { transfer: [detachedU8.buffer] })
    const detachedClamped = new Uint8ClampedArray(4)
    structuredClone(detachedClamped, { transfer: [detachedClamped.buffer] })

    assert.throws(
        () => rowsInOrder(detachedU8, 1, 1, 'top-down', 'top-down'),
        (err) => err instanceof TypeError && /attached/i.test(err.message),
    )
    assert.throws(
        () => rowsInOrder(detachedClamped, 1, 1, 'top-down', 'bottom-up'),
        (err) => err instanceof TypeError && /attached/i.test(err.message),
    )
    assert.throws(
        () => compareFrame('webgl2', {}, { width: 1, height: 1, data: detachedU8 }),
        (err) => err instanceof TypeError && /attached/i.test(err.message),
    )

    assert.throws(() => baselineForGpu({ baselines: {} }, 'GPU\0bad'), /GPU could not be identified/)
    assert.throws(
        () => withGpuBaseline(null, { case: 'c', resolution: [1, 1], gpu: 'GPU\0bad', webgl2: {}, webgpu: {} }),
        /GPU could not be identified/,
    )
    assert.throws(
        () => withGpuBaseline(null, { case: 'c\0bad', resolution: [1, 1], gpu: 'GPU-A', webgl2: {}, webgpu: {} }),
        TypeError,
    )
    assert.throws(
        () => pinCaseErrors({
            effects: ['synth/noise'],
            dsl: 'noise().write(o0)\nrender(o0)',
            surface: 'o0',
            resolution: [4, 4],
        }, 'synth/noise', ['custom\0field']),
        TypeError,
    )
})
