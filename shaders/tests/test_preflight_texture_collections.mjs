import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

import { preflightEffect } from '../src/runtime/preflight.js'

function withPatchedProto(proto, key, replacement, fn) {
    const original = Object.getOwnPropertyDescriptor(proto, key)
    Object.defineProperty(proto, key, {
        value: replacement,
        configurable: true,
        writable: true,
    })
    try {
        return fn()
    } finally {
        if (original) {
            Object.defineProperty(proto, key, original)
        } else {
            delete proto[key]
        }
    }
}

function withPatchedMapIntrinsics(overrides, fn) {
    const keys = Object.keys(overrides).concat(Object.getOwnPropertySymbols(overrides))
    const run = (index) => {
        if (index >= keys.length) return fn()
        const key = keys[index]
        return withPatchedProto(Map.prototype, key, overrides[key], () => run(index + 1))
    }
    return run(0)
}

test('preflightEffect retains maxTextureSize clamps and 3D precedence for plain records under Map prototype tampering', () => {
    const nullProto2d = Object.assign(Object.create(null), {
        bigTex: { width: 4096, height: 2048, format: 'rgba16f' },
        shared: { width: 8192, height: 64, format: 'rgba16f' },
    })
    const definition = {
        textures: nullProto2d,
        textures3d: {
            shared: { width: 64, height: 64, depth: 2048, format: 'rgba16f' },
        },
        passes: {
            main: { type: 'render', program: 'main', outputs: { color: 'bigTex' } },
        },
    }
    const caps = { maxTextureSize: 1024, maxColorBytesPerSample: 32 }
    const baseline = preflightEffect(definition, caps)

    assert.deepEqual(baseline.clamps, [
        { texture: 'bigTex', field: 'width', requested: 4096, limit: 1024 },
        { texture: 'bigTex', field: 'height', requested: 2048, limit: 1024 },
        { texture: 'shared', field: 'depth', requested: 2048, limit: 1024 },
    ])

    const tamperedNoop = withPatchedMapIntrinsics(
        {
            set() { return this },
            get() { return undefined },
            has() { return false },
            [Symbol.iterator]() { return [][Symbol.iterator]() },
        },
        () => preflightEffect(definition, caps)
    )
    assert.deepEqual(tamperedNoop, baseline)

    const tamperedThrow = withPatchedMapIntrinsics(
        {
            set() { throw new Error('tampered Map.set') },
            get() { throw new Error('tampered Map.get') },
            has() { throw new Error('tampered Map.has') },
            [Symbol.iterator]() { throw new Error('tampered Map iterator') },
        },
        () => preflightEffect(definition, caps)
    )
    assert.deepEqual(tamperedThrow, baseline)
})

test('preflightEffect retains clamps, demotions, and 3D precedence for Map and cross-realm Map texture tables', () => {
    const passes = [
        { id: 'p1', name: 'p1', program: 'p1', outputs: { a: 't1', b: 't2', c: 't3' } },
        { id: 'p2', name: 'p2', program: 'p2', outputs: { a: 't2', b: 't4', c: 't3' } },
    ]
    const caps = { maxColorBytesPerSample: 32, maxTextureSize: 1024, maxDrawBuffers: 8 }

    const sameRealmDef = {
        passes,
        textures: new Map([
            ['t1', { format: 'rgba32f', width: 2048, height: 512 }],
            ['t2', { format: 'rgba32f', width: 512, height: 512 }],
            ['t3', { format: 'rgba8', width: 512, height: 512 }],
            ['t4', { format: 'rgba32f', width: 512, height: 512 }],
            ['vol', { format: 'rgba16f', width: 4096, height: 64 }],
        ]),
        textures3d: new Map([
            ['vol', { format: 'rgba16f', width: 64, height: 64, depth: 4096 }],
        ]),
    }

    const crossRealmDef = {
        passes,
        textures: runInNewContext(`new Map([
            ['t1', { format: 'rgba32f', width: 2048, height: 512 }],
            ['t2', { format: 'rgba32f', width: 512, height: 512 }],
            ['t3', { format: 'rgba8', width: 512, height: 512 }],
            ['t4', { format: 'rgba32f', width: 512, height: 512 }],
            ['vol', { format: 'rgba16f', width: 4096, height: 64 }],
        ])`),
        textures3d: runInNewContext(`new Map([
            ['vol', { format: 'rgba16f', width: 64, height: 64, depth: 4096 }],
        ])`),
    }

    const baseline = preflightEffect(sameRealmDef, caps)
    assert.deepEqual(baseline.formatChanges, [
        { texture: 't2', pass: 'p1', from: 'rgba32f', to: 'rgba16f', budget: 32 },
    ])
    assert.deepEqual(baseline.clamps, [
        { texture: 't1', field: 'width', requested: 2048, limit: 1024 },
        { texture: 'vol', field: 'depth', requested: 4096, limit: 1024 },
    ])

    for (const def of [sameRealmDef, crossRealmDef]) {
        const result = withPatchedMapIntrinsics(
            {
                set() { throw new Error('tampered Map.set') },
                get() { throw new Error('tampered Map.get') },
                has() { throw new Error('tampered Map.has') },
                [Symbol.iterator]() { throw new Error('tampered Map iterator') },
            },
            () => preflightEffect(def, caps)
        )
        assert.deepEqual(result, baseline)
    }

    assert.equal(sameRealmDef.textures.get('t2').format, 'rgba32f')
    assert.equal(sameRealmDef.textures.get('t4').format, 'rgba32f')
})

test('preflightEffect preserves malformed texture map and invalid limit behavior under Map prototype tampering', () => {
    const badMap = new Map([['t0', { format: 'rgba32f', width: 2048 }]])
    badMap[Symbol.iterator] = () => { throw new Error('broken own iterator') }

    const baselineBad = preflightEffect(
        { passes: [{ program: 'p', outputs: { a: 't0', b: 't1' } }], textures: badMap },
        { maxColorBytesPerSample: 8, maxTextureSize: 1024 }
    )
    assert.equal(baselineBad.backends.webgl2.authorable, false)
    assert.deepEqual(baselineBad.clamps, [])

    const tamperedBad = withPatchedMapIntrinsics(
        {
            set() { throw new Error('tampered Map.set') },
            get() { throw new Error('tampered Map.get') },
            has() { throw new Error('tampered Map.has') },
            [Symbol.iterator]() { throw new Error('tampered Map iterator') },
        },
        () => preflightEffect(
            { passes: [{ program: 'p', outputs: { a: 't0', b: 't1' } }], textures: badMap },
            { maxColorBytesPerSample: 8, maxTextureSize: 1024 }
        )
    )
    assert.deepEqual(tamperedBad, baselineBad)

    const invalidLimitReport = withPatchedMapIntrinsics(
        {
            set() { throw new Error('tampered Map.set') },
            [Symbol.iterator]() { throw new Error('tampered Map iterator') },
        },
        () => preflightEffect(
            {
                passes: [],
                textures: { t0: { width: 4096, height: Infinity } },
            },
            { maxTextureSize: 0 }
        )
    )
    assert.deepEqual(invalidLimitReport.clamps, [])

    const malformedDef = withPatchedMapIntrinsics(
        {
            set() { throw new Error('tampered Map.set') },
            [Symbol.iterator]() { throw new Error('tampered Map iterator') },
        },
        () => preflightEffect(null, { maxTextureSize: 1024 })
    )
    assert.deepEqual(malformedDef.clamps, [])
    assert.deepEqual(malformedDef.formatChanges, [])
})
