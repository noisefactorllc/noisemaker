import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'

import { argValueKey } from '../src/lang/argValues.js'
import { GaussianRenderer } from '../src/rendering/gaussian-renderer.js'

test('Gaussian viewport rejects buffer views before reading dimensions', () => {
    const options = new DataView(new ArrayBuffer(8))
    Object.defineProperty(options, 'width', { get() { throw new Error('view width') } })
    const renderer = Object.create(GaussianRenderer.prototype)
    assert.throws(() => renderer.render({}, options), /viewport options object/)
})

test('argValueKey handles cross-realm Map/Set/ArrayBuffer, detached/OOB views, and spoofed buffer/detached getters', () => {
    const crossMap = vm.runInNewContext('new Map([["a", 1]])')
    assert.equal(argValueKey(crossMap), argValueKey(new Map([['a', 1]])))

    const crossSet = vm.runInNewContext('new Set([1, 2])')
    assert.equal(argValueKey(crossSet), argValueKey(new Set([1, 2])))

    const detachedAb = vm.runInNewContext('const b = new ArrayBuffer(8); b.transfer(); b')
    assert.equal(argValueKey(detachedAb), JSON.stringify('\u0000detached'))

    const oobU8 = vm.runInNewContext('const b = new ArrayBuffer(8, { maxByteLength: 16 }); const u = new Uint8Array(b, 2, 4); b.resize(1); u')
    assert.equal(argValueKey(oobU8), JSON.stringify('\u0000detached'))

    const oobDv = vm.runInNewContext('const b = new ArrayBuffer(8, { maxByteLength: 16 }); const d = new DataView(b, 2, 4); b.resize(1); d')
    assert.equal(argValueKey(oobDv), JSON.stringify('\u0000detached'))

    const spoofU8 = new Uint8Array([1, 2])
    Object.defineProperty(spoofU8, 'buffer', {
        configurable: true,
        get() { throw new Error('spoofed buffer') },
    })
    assert.equal(argValueKey(spoofU8), '{"0":1,"1":2}')

    const spoofAb = new ArrayBuffer(4)
    Object.defineProperty(spoofAb, 'detached', {
        configurable: true,
        get() { throw new Error('spoofed detached') },
    })
    assert.equal(argValueKey(spoofAb), '{}')
})

test('GaussianRenderer.renderScene rejects cross-realm DataView/BigInt64Array/OOB matrices and Object.prototype.value accessor bypass', () => {
    const fakeTex = { width: 4, height: 4, format: 'rgba32f', handle: 'h' }
    const textures = new Map([
        ['scene_gbuf_depth', fakeTex],
        ['scene_lit_color', fakeTex],
    ])
    const backend = {
        textures,
        capabilities: { maxTextureSize: 64 },
        getName: () => 'webgl2',
        destroyTexture() {},
    }
    const budget = {
        get: () => ({ handle: 'h' }),
        transaction() { throw new Error('should not allocate') },
        releaseOwner() {},
    }
    const resource = {
        kind: 'gaussians',
        disposed: false,
        width: 1,
        height: 1,
        capacity: 1,
        budget,
        attributes: {
            xyz: { textureId: 'scene_gbuf_depth', owned: false },
            vel: { textureId: 'scene_gbuf_depth', owned: false },
            legacyRgba: { textureId: 'scene_gbuf_depth', owned: false },
            ids: { textureId: 'scene_gbuf_depth', owned: false },
            linearColor: { textureId: 'scene_gbuf_depth', owned: false },
            scale: { textureId: 'scene_gbuf_depth', owned: false },
            rotation: { textureId: 'scene_gbuf_depth', owned: false },
        },
        localTransform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
    }
    const renderer = new GaussianRenderer(backend, resource)
    const idMat = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])

    const crossDv = vm.runInNewContext('new DataView(new ArrayBuffer(64))')
    assert.throws(() => renderer.renderScene({
        near: 0.1, far: 100,
        getViewMatrix: () => crossDv,
        getProjectionMatrix: () => idMat,
    }, 4, 4), TypeError)

    const crossBig = vm.runInNewContext('new BigInt64Array(16)')
    assert.throws(() => renderer.renderScene({
        near: 0.1, far: 100,
        getViewMatrix: () => crossBig,
        getProjectionMatrix: () => idMat,
    }, 4, 4), TypeError)

    const oobMat = vm.runInNewContext('const b = new ArrayBuffer(68, { maxByteLength: 128 }); const f = new Float32Array(b, 4, 16); b.resize(8); f')
    assert.throws(() => renderer.renderScene({
        near: 0.1, far: 100,
        getViewMatrix: () => oobMat,
        getProjectionMatrix: () => idMat,
    }, 4, 4), TypeError)

    const accessorArr = Array.from(idMat)
    Object.defineProperty(accessorArr, 0, {
        enumerable: true,
        configurable: true,
        get() { return 1 },
    })
    Object.defineProperty(Object.prototype, 'value', { value: 1, configurable: true, writable: true })
    try {
        assert.throws(() => renderer.renderScene({
            near: 0.1, far: 100,
            getViewMatrix: () => accessorArr,
            getProjectionMatrix: () => idMat,
        }, 4, 4), TypeError)
    } finally {
        delete Object.prototype.value
    }
})
