import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'

import {
    createGaussianPointResource,
    decodeGaussianPly,
    encodeGaussianPly,
    GaussianPlyError,
} from '../src/runtime/gaussian-ply.js'
import { Pipeline, sceneHistoryWriters } from '../src/runtime/pipeline.js'

test('gaussian-ply rejects cross-realm DataView/BigInt64Array tuples and detached/OOB buffers while accepting cross-realm ArrayBuffer/Uint8Array', async () => {
    const crossBigInt = vm.runInNewContext('new BigInt64Array([1n, 2n, 3n])')
    const crossDv = vm.runInNewContext('new DataView(new ArrayBuffer(12))')
    const fakeBackend = { createTexture() {}, writeTexture() {}, destroyTexture() {}, textures: new Map() }
    await assert.rejects(
        () => createGaussianPointResource(fakeBackend, [{
            position: crossBigInt,
            color: [1, 1, 1],
            opacity: 1,
            scale: [1, 1, 1],
            rotation: [0, 0, 0, 1],
        }]),
        GaussianPlyError
    )
    await assert.rejects(
        () => createGaussianPointResource(fakeBackend, [{
            position: crossDv,
            color: [1, 1, 1],
            opacity: 1,
            scale: [1, 1, 1],
            rotation: [0, 0, 0, 1],
        }]),
        GaussianPlyError
    )

    const detachedAb = vm.runInNewContext('const b = new ArrayBuffer(16); b.transfer(); b')
    assert.throws(() => decodeGaussianPly(detachedAb), GaussianPlyError)

    const oobView = vm.runInNewContext('const b = new ArrayBuffer(16, { maxByteLength: 32 }); const u = new Uint8Array(b, 4, 8); b.resize(2); u')
    assert.throws(() => decodeGaussianPly(oobView), GaussianPlyError)

    const encoded = encodeGaussianPly([{
        x: 0, y: 0, z: 0,
        f_dc_0: 0, f_dc_1: 0, f_dc_2: 0,
        opacity: 0,
        scale_0: 0, scale_1: 0, scale_2: 0,
        rot_0: 1, rot_1: 0, rot_2: 0, rot_3: 0,
    }])
    const rawBytes = Array.from(encoded)
    const crossAb = vm.runInNewContext('(arr) => new Uint8Array(arr).buffer')(rawBytes)
    const decoded = decodeGaussianPly(crossAb)
    assert.equal(decoded.count, 1)

    const spoofU8 = vm.runInNewContext('(arr) => { const u = new Uint8Array(arr); Object.defineProperty(u, "byteLength", { get() { return 0 } }); Object.defineProperty(u, "buffer", { get() { throw new Error("spoof") } }); return u }')(rawBytes)
    assert.equal(decodeGaussianPly(spoofU8).count, 1)
})

test('pipeline _withRotationRadians rejects cross-realm DataView/BigInt64Array/detached views and sceneHistoryWriters captures initial lengths', () => {
    const pipeline = new Pipeline({ passes: [], textures: new Map() }, null)
    const crossDv = vm.runInNewContext('new DataView(new ArrayBuffer(12))')
    const passDv = { uniforms: { rotation: crossDv } }
    assert.equal(pipeline._withRotationRadians(passDv), passDv)

    const crossBigInt = vm.runInNewContext('new BigInt64Array([1n, 2n, 3n])')
    const passBig = { uniforms: { rotation: crossBigInt } }
    assert.equal(pipeline._withRotationRadians(passBig), passBig)

    const oobF32 = vm.runInNewContext('const b = new ArrayBuffer(20, { maxByteLength: 32 }); const f = new Float32Array(b, 4, 3); b.resize(2); f')
    const passOob = { uniforms: { rotation: oobF32 } }
    assert.equal(pipeline._withRotationRadians(passOob), passOob)

    const crossF32 = vm.runInNewContext('const f = new Float32Array([90, 180, 0]); Object.defineProperty(f, "length", { get() { return 0 } }); Object.defineProperty(f, "buffer", { get() { throw new Error("spoof") } }); f')
    const converted = pipeline._withRotationRadians({ uniforms: { rotation: crossF32 } })
    assert.ok(Math.abs(converted.uniforms.rotation[0] - Math.PI / 2) < 1e-6)
    assert.ok(Math.abs(converted.uniforms.rotation[1] - Math.PI) < 1e-6)

    const sabF32 = new Float32Array(new SharedArrayBuffer(12))
    sabF32.set([90, 0, 180])
    const sabConverted = pipeline._withRotationRadians({ uniforms: { rotation: sabF32 } })
    assert.ok(Math.abs(sabConverted.uniforms.rotation[0] - Math.PI / 2) < 1e-6)

    const draws = [
        { ir: { environment: { previousFrame: true, surface: 'o0' } } },
    ]
    Object.defineProperty(draws, 0, {
        enumerable: true,
        configurable: true,
        get() {
            draws.push({ ir: { environment: { previousFrame: true, surface: 'o1' } } })
            return { ir: { environment: { previousFrame: true, surface: 'o0' } } }
        },
    })
    const passes = [{ outputs: { fragColor: 'global_o0' } }]
    assert.equal(sceneHistoryWriters(draws, passes).get('o0').remaining, 1)
})
