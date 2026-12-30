import assert from 'node:assert/strict'
import test from 'node:test'
import { VolumeRenderer } from '../src/rendering/volume-renderer.js'
import { CameraNode } from '../src/scene/camera.js'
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

test('volume passes retain the original slots and the selected material, mode and atlas', () => {
    const renderer = new VolumeRenderer(stubMeshRenderer())
    const node = new VolumeNode({ surface: 'vol0' })
    const nodes = [node]
    let materialReads = 0
    let modeReads = 0
    let surfaceReads = 0
    Object.defineProperties(node, {
        materialId: { get() {
            if (materialReads++ === 0) nodes.push(new VolumeNode({ surface: 'vol1' }))
            return materialReads === 1 ? 'stone' : 'other'
        } },
        surface: { get: () => ++surfaceReads === 1 ? 'vol0' : 'vol2' },
        mode: { get: () => ++modeReads === 1 ? 'voxel' : 'smooth' },
    })
    const materials = { stone: { emission: 1 }, other: { emission: 9 } }
    const passes = renderer.buildVolumePasses(nodes, materials, stubCamera(), 64, 64)
    assert.equal(passes.length, 1)
    assert.equal(passes[0].uniforms.u_emissionStrength, 1)
    assert.equal(passes[0].uniforms.u_mode, 1)
    assert.equal(passes[0].inputs.u_volumeAtlas, 'global_vol0')
    assert.deepEqual([materialReads, modeReads, surfaceReads], [1, 1, 1])
    const [reused] = renderer.buildVolumePasses([node], materials, stubCamera(), 64, 64)
    assert.equal(reused.inputs.u_volumeAtlas, 'global_vol2')
    assert.equal(reused.uniforms.u_mode, 0)
    assert.deepEqual([materialReads, modeReads, surfaceReads], [2, 2, 2])
})

test('volume passes use the geometry fields that passed validation', () => {
    const handle = { meshId: 'box_0', vertexCount: 36, texWidth: 6 }
    const reads = new Set()
    const renderer = new VolumeRenderer(stubMeshRenderer(new Proxy(handle, {
        get(target, key) {
            assert.ok(!reads.has(key), `duplicate read of ${String(key)}`)
            reads.add(key)
            return target[key]
        },
    })))
    const [pass] = renderer.buildVolumePasses([new VolumeNode({ surface: 'vol0' })], {}, stubCamera(), 64, 64)
    assert.equal(pass.count, 36)
    assert.equal(pass.uniforms.u_meshTexWidth, 6)
    assert.equal(pass.inputs.u_positions, 'global_box_0_positions')
})

test('volume camera and material uniforms stay finite in float32 across reused passes', () => {
    const vr = new VolumeRenderer(stubMeshRenderer())
    const node = new VolumeNode({ surface: 'vol0', material: 'stone' })
    const build = (position, stone) =>
        vr.buildVolumePasses([node], { stone }, stubCamera({ _position: position }), 64, 64)[0].uniforms

    const valid = build([3, 2, 1], { baseColor: [0, 2, 4], emission: 1e30 })
    assert.deepEqual([...valid.u_cameraPos], [3, 2, 1])
    assert.deepEqual([...valid.u_baseColor], [0, 2, 4, 1])
    assert.equal(valid.u_emissionStrength, 1e30)

    const overflow = build([1e39, 0, 0], {
        baseColor: [0, -1e39, 2], emission: 1e39, pbr: { metallic: 1e39, roughness: -1e39 },
    })
    assert.deepEqual([...overflow.u_cameraPos], [0, 0, 5])
    assert.deepEqual([...overflow.u_baseColor], [1, 1, 1, 1])
    assert.equal(overflow.u_emissionStrength, 0)
    assert.equal(overflow.u_metallic, 1)
    assert.equal(overflow.u_roughness, 0.045)
})

test('volume camera matrices use intrinsic lengths and reject indexed DataViews before projection', () => {
    const vr = new VolumeRenderer(stubMeshRenderer())
    const node = new VolumeNode({ surface: 'vol0' })
    const matrix = stubCamera().getViewMatrix()
    const disguised = Object.assign(new DataView(new ArrayBuffer(64)), matrix, { length: 16 })
    const camera = stubCamera({ getViewMatrix: () => matrix })
    Object.defineProperty(matrix, 'length', { get() { throw new Error('read own length') } })
    assert.equal(vr.buildVolumePasses([node], {}, camera, 64, 64).length, 1)
    camera.getViewMatrix = () => disguised
    camera.getProjectionMatrix = () => assert.fail('projection read after invalid view')
    assert.throws(() => vr.buildVolumePasses([node], {}, camera, 64, 64), /getViewMatrix/)
})

test('volume camera matrices must remain finite in float32 uniforms', () => {
    const vr = new VolumeRenderer(stubMeshRenderer())
    const node = new VolumeNode({ surface: 'vol0' })
    for (const method of ['getViewMatrix', 'getProjectionMatrix']) {
        for (const value of [1e39, Infinity, NaN]) {
            const matrix = Float64Array.from(stubCamera()[method]())
            matrix[12] = value
            const camera = stubCamera({ [method]: () => matrix })
            assert.throws(() => vr.buildVolumePasses([node], {}, camera, 64, 64), TypeError)
        }
    }
})

test('volume ray uniforms stay finite in float32 for extreme projections and tile offsets', () => {
    const vr = new VolumeRenderer(stubMeshRenderer())
    const node = new VolumeNode({ surface: 'vol0' })
    const projection = stubCamera().getProjectionMatrix()
    const build = (overrides = {}) => vr.buildVolumePasses(
        [node], {}, stubCamera({ getProjectionMatrix: () => projection, ...overrides }), 64, 64
    )[0].uniforms

    projection[0] = 1e-40
    projection[5] = 0.125
    projection[13] = -1e38
    assert.deepEqual(build().u_rayHalf, [1, 8, 0, 0])

    projection[5] = projection[0]
    projection[13] = 0
    assert.deepEqual(build({ orthoHeight: 2e40 }).u_rayHalf, [1, 1, 0, 0])

    projection[0] = projection[5] = 1
    const tile = { x: 1e39, y: 0, width: 64, height: 64, fullWidth: 128, fullHeight: 128 }
    assert.deepEqual(build({ orthoHeight: 4, tile }).u_rayRect, [0, 0, 64, 64])
    let reads = 0
    Object.defineProperty(tile, 'x', { get: () => ++reads === 1 ? 64 : NaN })
    assert.deepEqual(build({ orthoHeight: 4, tile }).u_rayRect, [64, 0, 128, 128])
    assert.equal(reads, 1)
})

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
        [1e39, 64],
        [64, 1e-50],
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

test('VolumeRenderer.buildVolumePasses keeps untiled ray extents identical across tiles and isolates pass variants', () => {
    const vr = new VolumeRenderer(stubMeshRenderer())
    const node = new VolumeNode({ surface: 'vol0' })

    const ortho = new CameraNode({ position: [0, 0, 5], target: [0, 0, 0], near: 0.5, far: 10 })
    ortho.projection = 'orthographic'
    ortho.orthoHeight = 4
    const orthoFull = vr.buildVolumePasses([node], {}, ortho, 128, 96, { passId: 'main' })[0].uniforms
    const orthoFullRect = [...orthoFull.u_rayRect]
    const orthoFullHalf = [...orthoFull.u_rayHalf]
    assert.deepEqual(orthoFullRect, [0, 0, 128, 96])
    assert.deepEqual(orthoFullHalf, [2 * (128 / 96), 2, 0, 0])

    ortho.tile = { x: 64, y: 48, width: 64, height: 48, fullWidth: 128, fullHeight: 96 }
    const orthoTile = vr.buildVolumePasses([node], {}, ortho, 64, 48, { passId: 'tile' })[0].uniforms
    assert.deepEqual([...orthoTile.u_rayRect], [64, 48, 128, 96])
    assert.deepEqual([...orthoTile.u_rayHalf], orthoFullHalf)
    assert.deepEqual([...orthoFull.u_rayRect], orthoFullRect)

    const persp = new CameraNode({ position: [0, 0, 5], target: [0, 0, 0], fov: 48, near: 0.5, far: 10 })
    const perspFull = vr.buildVolumePasses([node], {}, persp, 128, 128, { passId: 'p-main' })[0].uniforms
    const perspFullHalf = [...perspFull.u_rayHalf]
    assert.deepEqual([...perspFull.u_rayRect], [0, 0, 128, 128])

    persp.tile = { x: 64, y: 0, width: 64, height: 64, fullWidth: 128, fullHeight: 128 }
    const perspTile = vr.buildVolumePasses([node], {}, persp, 64, 64, { passId: 'p-tile' })[0].uniforms
    assert.deepEqual([...perspTile.u_rayRect], [64, 0, 128, 128])
    assert.deepEqual([...perspTile.u_rayHalf], perspFullHalf)

    // Custom/stub camera with an asymmetric orthographic matrix falls back to
    // extracting scale and center directly from the projection matrix.
    const customCam = stubCamera({
        getProjectionMatrix: () => new Float32Array([
            0.5, 0, 0, 0,
            0, 0.25, 0, 0,
            0, 0, -1, 0,
            -0.5, 0.25, 0, 1,
        ]),
    })
    const customUniforms = vr.buildVolumePasses([node], {}, customCam, 80, 40, { passId: 'custom' })[0].uniforms
    assert.deepEqual([...customUniforms.u_rayRect], [0, 0, 80, 40])
    assert.deepEqual([...customUniforms.u_rayHalf], [2, 4, 1, -1])

    // Tiled camera with a custom projection matrix falls back to the matrix directly.
    const customTiled = stubCamera({
        orthoHeight: 4,
        tile: { x: 10, y: 20, width: 40, height: 20, fullWidth: 80, fullHeight: 40 },
        getProjectionMatrix: () => new Float32Array([
            0.5, 0, 0, 0,
            0, 0.25, 0, 0,
            0, 0, -1, 0,
            0, 0, 0, 1,
        ]),
    })
    const customTiledUniforms = vr.buildVolumePasses([node], {}, customTiled, 40, 20, { passId: 'custom-tile' })[0].uniforms
    assert.deepEqual([...customTiledUniforms.u_rayRect], [0, 0, 40, 20])
    assert.deepEqual([...customTiledUniforms.u_rayHalf], [2, 4, 0, 0])
})
