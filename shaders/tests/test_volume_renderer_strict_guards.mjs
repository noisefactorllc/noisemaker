import assert from 'node:assert/strict'
import test from 'node:test'
import { VolumeRenderer } from '../src/rendering/volume-renderer.js'
import { VolumeNode } from '../src/scene/volume-node.js'

function stubCamera(overrides = {}) {
    return {
        _position: [0, 0, 5],
        getViewMatrix: () => new Float32Array([
            1, 0, 0, 0,
            0, 1, 0, 0,
            0, 0, 1, 0,
            0, 0, 0, 1,
        ]),
        getProjectionMatrix: () => new Float32Array([
            1, 0, 0, 0,
            0, 1, 0, 0,
            0, 0, 1, 0,
            0, 0, 0, 1,
        ]),
        ...overrides,
    }
}

function stubMeshRenderer(handle = { meshId: 'box_0', vertexCount: 36, texWidth: 6 }) {
    return {
        getGeometry: () => handle,
    }
}

test('VolumeRenderer.buildVolumePasses validates width, height, clipPlane, and box geometry handle', () => {
    const vr = new VolumeRenderer(stubMeshRenderer())
    const node = new VolumeNode({ surface: 'vol0' })
    const cam = stubCamera()

    for (const [w, h] of [
        [0, 64],
        [64, 0],
        [-1, 64],
        [64, -1],
        [NaN, 64],
        [64, Infinity],
        ['64', 64],
        [Symbol('w'), 64],
        [Object.create(null), 64],
    ]) {
        assert.throws(
            () => vr.buildVolumePasses([node], {}, cam, w, h),
            RangeError
        )
    }

    for (const badClip of ['bad', 123, [1, 2, 3], [NaN, 0, 0, 0], [0, Infinity, 0, 0], new DataView(new ArrayBuffer(16)), new BigInt64Array(4)]) {
        assert.throws(
            () => vr.buildVolumePasses([node], {}, cam, 64, 64, { clipPlane: badClip }),
            /clipPlane/
        )
    }

    for (const badHandle of ['box', {}, { meshId: '', vertexCount: 36, texWidth: 6 }, { meshId: 'box_0', vertexCount: 0, texWidth: 6 }, { meshId: 'box_0', vertexCount: 36, texWidth: -1 }]) {
        const badVr = new VolumeRenderer(stubMeshRenderer(badHandle))
        assert.throws(
            () => badVr.buildVolumePasses([node], {}, cam, 64, 64),
            TypeError
        )
    }
})

test('VolumeRenderer.buildVolumePasses sanitizes invalid camera._position and non-finite materialId', () => {
    const vr = new VolumeRenderer(stubMeshRenderer())
    const materials = { NaN: { baseColor: [0.2, 0.3, 0.4] }, Infinity: { baseColor: [0.5, 0.6, 0.7] } }

    const nodeNaN = new VolumeNode({ surface: 'vol0', material: NaN })
    const camBadPos = stubCamera({ _position: [NaN, 0, 5] })
    const passes = vr.buildVolumePasses([nodeNaN], materials, camBadPos, 64, 64, { clipPlane: new Float32Array([0, 1, 0, -1]) })
    assert.equal(passes.length, 1)
    assert.deepEqual([...passes[0].uniforms.u_cameraPos], [0, 0, 5])
    assert.equal(passes[0].uniforms.u_hasMaterial, 0)
    assert.equal(passes[0].uniforms.u_clipEnabled, 1)

    const nodeInf = new VolumeNode({ surface: 'vol0', material: Infinity })
    const camShortPos = stubCamera({ _position: [1, 2] })
    const passesInf = vr.buildVolumePasses([nodeInf], materials, camShortPos, 64, 64)
    assert.equal(passesInf.length, 1)
    assert.deepEqual([...passesInf[0].uniforms.u_cameraPos], [0, 0, 5])
    assert.equal(passesInf[0].uniforms.u_hasMaterial, 0)
})
