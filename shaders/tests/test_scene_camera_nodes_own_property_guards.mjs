// shaders/tests/test_scene_camera_nodes_own_property_guards.mjs
import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

import { SceneNode } from '../src/scene/node.js'
import { CameraNode } from '../src/scene/camera.js'
import { LightNode } from '../src/scene/light.js'
import { MeshNode } from '../src/scene/mesh-node.js'
import { VolumeNode } from '../src/scene/volume-node.js'
import {
    ProgramCamera,
    clearProgramCameraWrites,
    commitProgramCamera,
    defaultProgramCamera,
    programCameraState,
    programCameraWrites,
    projectionMatrix,
    toWebGPUClip,
    validateProgramCamera,
} from '../src/scene/camera-contract.js'

test('CameraNode uses a single parent and method when checking the view', () => {
    const camera = new CameraNode({ position: [0, 0, 5] })
    const parent = new SceneNode()
    let parents = 0
    let methods = 0
    Object.defineProperty(camera, 'parent', { get: () => ++parents === 1 ? parent : null })
    Object.defineProperty(parent, 'getWorldMatrix', { get: () => ++methods === 1 ? SceneNode.prototype.getWorldMatrix : null })
    assert.ok(camera.getViewMatrix().every(Number.isFinite))
    assert.equal(parents, 1)
    assert.equal(methods, 1)
})

test('CameraNode selects one tile per projection', () => {
    const tile = { x: 0, y: 0, width: 20, height: 20, fullWidth: 40, fullHeight: 40 }
    for (const projection of ['perspective', 'orthographic']) {
        const camera = new CameraNode()
        camera.projection = projection
        camera.tile = tile
        const expected = camera.getProjectionMatrix(1).slice()
        let reads = 0
        Object.defineProperty(camera, 'tile', { get: () => ++reads === 1 ? tile : null })
        assert.deepEqual(camera.getProjectionMatrix(1), expected)
        assert.equal(reads, 1)
    }
})

test('LightNode uses the same group and matrix method for each transform', () => {
    for (const field of ['worldPosition', 'worldDirection']) {
        const light = new LightNode({ position: [1, 2, 3] })
        const group = new SceneNode({ position: [4, 5, 6] })
        let groups = 0
        let methods = 0
        Object.defineProperty(light, 'group', { get: () => ++groups === 1 ? group : null })
        Object.defineProperty(group, 'getWorldMatrix', { get: () => ++methods === 1 ? SceneNode.prototype.getWorldMatrix : null })
        assert.deepEqual(light[field], field === 'worldPosition' ? [5, 7, 9] : [0, -1, 0])
        assert.equal(groups, 1)
        assert.equal(methods, 1)
    }
})

test('camera and light vectors fall back if a getter removes the next component', () => {
    function vector() {
        const value = [1, 2, 3]
        const proto = Object.create(Array.prototype)
        Object.defineProperty(proto, 1, { get: () => assert.fail('inherited vector component') })
        Object.setPrototypeOf(value, proto)
        Object.defineProperty(value, 0, { get() { delete value[1]; return 1 } })
        return value
    }
    const camera = new CameraNode({ target: vector(), up: vector() })
    assert.deepEqual(camera.target, [0, 0, 0])
    assert.deepEqual(camera.up, [0, 1, 0])
    const light = new LightNode({ color: vector(), direction: vector() })
    assert.deepEqual(light.color, [1, 1, 1])
    assert.deepEqual(light.direction, [0, -1, 0])
})

test('camera and light vectors ignore spoofed lengths on detached or shrunk views', () => {
    const detached = new Float32Array([1, 2, 3])
    structuredClone(detached.buffer, { transfer: [detached.buffer] })
    const buffer = new ArrayBuffer(12, { maxByteLength: 24 })
    const shrunk = new Float32Array(buffer, 0, 3)
    buffer.resize(4)
    for (const view of [detached, shrunk]) {
        Object.defineProperty(view, 'length', { value: 3 })
        const camera = new CameraNode({ target: view, up: view })
        const light = new LightNode({ color: view, direction: view })
        assert.deepEqual(camera.target, [0, 0, 0])
        assert.deepEqual(camera.up, [0, 1, 0])
        assert.deepEqual(light.color, [1, 1, 1])
        assert.deepEqual(light.direction, [0, -1, 0])
    }
})

test('WebGPU clip conversion keeps finite depth midpoints at both numeric extremes', () => {
    const m = new Float64Array(16)
    m[2] = m[3] = Number.MAX_VALUE
    m[6] = m[7] = -Number.MAX_VALUE
    m[10] = m[11] = Number.MIN_VALUE
    assert.equal(toWebGPUClip(m), m)
    assert.deepEqual([m[2], m[6], m[10]], [Number.MAX_VALUE, -Number.MAX_VALUE, Number.MIN_VALUE])
})

test('scene vectors distinguish numeric typed arrays from other views across realms', () => {
    const [data, signed, unsigned, numeric] = runInNewContext(`[
        new DataView(new ArrayBuffer(24)),
        new BigInt64Array([1n, 2n, 3n]),
        new BigUint64Array([1n, 2n, 3n]),
        new Float32Array([1, 2, 3])
    ]`)
    for (const view of [data, signed, unsigned]) {
        const camera = new CameraNode({ position: [0, 0, 5], target: view, up: view })
        assert.deepEqual(camera.target, [0, 0, 0])
        assert.deepEqual(camera.up, [0, 1, 0])
        assert.ok(camera.getViewMatrix().every(Number.isFinite))
        const light = new LightNode({ direction: view, color: view })
        assert.deepEqual(light.direction, [0, -1, 0])
        assert.deepEqual(light.color, [1, 1, 1])
        const volume = new VolumeNode({ scale: view })
        assert.deepEqual(volume.scale, [1, 1, 1])
        assert.throws(() => { volume.position = view }, TypeError)
    }
    const camera = new CameraNode({ target: numeric })
    numeric[0] = 9
    assert.deepEqual(camera.target, [1, 2, 3])
})

test('SceneNode constructor and setters require own options and dense vector elements', () => {
    const protoOpts = Object.create({
        id: 'inherited-node',
        position: [1, 2, 3],
        rotation: [10, 20, 30],
        scale: [2, 3, 4],
    })
    const fromInherited = new SceneNode(protoOpts)
    assert.equal(fromInherited.id, null)
    assert.deepEqual(fromInherited.position, [0, 0, 0])
    assert.deepEqual(fromInherited.rotation, [0, 0, 0])
    assert.deepEqual(fromInherited.scale, [1, 1, 1])

    const arrayOpts = Object.assign([], { id: 'array-node', position: [4, 5, 6] })
    const fromArray = new SceneNode(arrayOpts)
    assert.equal(fromArray.id, null)
    assert.deepEqual(fromArray.position, [0, 0, 0])

    const sparse = []
    sparse.length = 3
    sparse[0] = 1
    sparse[2] = 3
    const prevProto1 = Object.getOwnPropertyDescriptor(Array.prototype, 1)
    Object.defineProperty(Array.prototype, 1, { value: 99, configurable: true, writable: true })
    try {
        const fromSparse = new SceneNode({ position: sparse, rotation: sparse, scale: sparse })
        assert.deepEqual(fromSparse.position, [0, 0, 0])
        assert.deepEqual(fromSparse.rotation, [0, 0, 0])
        assert.deepEqual(fromSparse.scale, [1, 1, 1])

        assert.throws(() => { fromSparse.position = sparse }, TypeError)
        assert.throws(() => { fromSparse.rotation = sparse }, TypeError)
        assert.throws(() => { fromSparse.scale = sparse }, TypeError)
        assert.throws(() => fromSparse.lookAt(sparse), TypeError)
    } finally {
        if (prevProto1) {
            Object.defineProperty(Array.prototype, 1, prevProto1)
        } else {
            delete Array.prototype[1]
        }
    }

    const fromOwn = new SceneNode({
        id: 'own-node',
        position: new Float32Array([1, 2, 3]),
        rotation: [10, 20, 30],
        scale: [2, 2, 2],
    })
    assert.equal(fromOwn.id, 'own-node')
    assert.deepEqual(fromOwn.position, [1, 2, 3])
    assert.deepEqual(fromOwn.rotation, [10, 20, 30])
    assert.deepEqual(fromOwn.scale, [2, 2, 2])
})

test('CameraNode, LightNode, MeshNode, and VolumeNode constructors require own options and dense vectors', () => {
    const camInherited = new CameraNode(Object.create({
        id: 'leaked-cam',
        fov: 90,
        near: 1,
        far: 50,
        position: [1, 2, 3],
        target: [4, 5, 6],
        up: [0, 0, 1],
    }))
    assert.equal(camInherited.id, 'camera')
    assert.equal(camInherited.fov, 60)
    assert.equal(camInherited.near, 0.1)
    assert.equal(camInherited.far, 1000)
    assert.deepEqual(camInherited.position, [0, 0, 0])
    assert.deepEqual(camInherited.target, [0, 0, 0])
    assert.deepEqual(camInherited.up, [0, 1, 0])

    const lightInherited = new LightNode(Object.create({
        type: 'spot',
        position: [1, 2, 3],
        direction: [0, 1, 0],
        color: [0.2, 0.3, 0.4],
        intensity: 5,
        falloff: 2,
        angle: 15,
        penumbra: 0.5,
    }))
    assert.equal(lightInherited.id, 'light_point')
    assert.equal(lightInherited.lightType, 'point')
    assert.deepEqual(lightInherited.position, [0, 0, 0])
    assert.deepEqual(lightInherited.direction, [0, -1, 0])
    assert.deepEqual(lightInherited.color, [1, 1, 1])
    assert.equal(lightInherited.intensity, 1)
    assert.equal(lightInherited.falloff, 1)
    assert.equal(lightInherited.angle, 45)
    assert.equal(lightInherited.penumbra, 0.1)

    const meshInherited = new MeshNode(Object.create({
        id: 'leaked-mesh',
        meshType: 'sphere',
        meshParams: { radius: 2 },
        material: 'mat0',
        planarReflection: true,
        instances: { count: 4 },
        position: [1, 2, 3],
    }))
    assert.equal(meshInherited.id, 'mesh_undefined')
    assert.equal(meshInherited.meshType, undefined)
    assert.deepEqual(meshInherited.meshParams, {})
    assert.equal(meshInherited.materialId, null)
    assert.equal(meshInherited.planarReflection, false)
    assert.equal('instances' in meshInherited, false)
    assert.deepEqual(meshInherited.position, [0, 0, 0])

    const volInherited = new VolumeNode(Object.create({
        id: 'leaked-vol',
        surface: 'vol1',
        threshold: 0.9,
        mode: 'voxel',
        material: 'mat1',
        position: [1, 2, 3],
    }))
    assert.equal(volInherited.id, 'volume_undefined')
    assert.equal(volInherited.surface, undefined)
    assert.equal(volInherited.threshold, 0.5)
    assert.equal(volInherited.mode, 'smooth')
    assert.equal(volInherited.materialId, null)
    assert.deepEqual(volInherited.position, [0, 0, 0])

    const sparse = []
    sparse.length = 3
    sparse[0] = 0.5
    sparse[2] = 0.5
    const camSparse = new CameraNode({ target: sparse, up: sparse })
    assert.deepEqual(camSparse.target, [0, 0, 0])
    assert.deepEqual(camSparse.up, [0, 1, 0])
    const lightSparse = new LightNode({ color: sparse, direction: sparse })
    assert.deepEqual(lightSparse.color, [1, 1, 1])
    assert.deepEqual(lightSparse.direction, [0, -1, 0])
})

test('camera-contract enforces own options, output dimensions, vector elements, and backing fields', () => {
    const base = defaultProgramCamera()
    const out = new Float32Array(16)

    // Inherited output dimensions must be rejected.
    assert.throws(
        () => projectionMatrix(out, base, Object.create({ width: 100, height: 100 })),
        RangeError
    )
    const arrayOutput = Object.assign([], { width: 100, height: 100 })
    assert.throws(() => projectionMatrix(out, base, arrayOutput), RangeError)

    // Inherited projection/backend options must be ignored (defaults apply instead of throwing).
    const defaultProj = projectionMatrix(new Float32Array(16), base, { width: 100, height: 100 })
    const inheritedProj = projectionMatrix(
        new Float32Array(16),
        base,
        { width: 100, height: 100 },
        Object.create({ projection: 'fisheye', backend: 'metal' })
    )
    assert.deepEqual(inheritedProj, defaultProj)

    // Inherited _state / _written on a spoofed ProgramCamera wrapper must be rejected.
    const realCam = new ProgramCamera()
    const spoofCam = Object.create(realCam)
    assert.throws(() => commitProgramCamera(spoofCam, { fov: 50 }), TypeError)
    assert.throws(() => programCameraState(spoofCam), TypeError)
    assert.throws(() => programCameraWrites(spoofCam), TypeError)
    assert.throws(() => clearProgramCameraWrites(spoofCam), TypeError)

    // Sparse arrays and inherited array-like vectors must be rejected by validateProgramCamera and ProgramCamera.set.
    const inheritedVec = Object.create({ length: 3, 0: 1, 1: 2, 2: 3 })
    assert.throws(() => validateProgramCamera({ ...base, pos: inheritedVec }), TypeError)
    assert.throws(() => realCam.set({ pos: inheritedVec }), TypeError)

    const sparse = []
    sparse.length = 3
    sparse[0] = 1
    sparse[2] = 3
    const prevProto1 = Object.getOwnPropertyDescriptor(Array.prototype, 1)
    Object.defineProperty(Array.prototype, 1, { value: 2, configurable: true, writable: true })
    try {
        assert.throws(() => validateProgramCamera({ ...base, pos: sparse }), TypeError)
        assert.throws(() => realCam.set({ pos: sparse }), TypeError)
    } finally {
        if (prevProto1) {
            Object.defineProperty(Array.prototype, 1, prevProto1)
        } else {
            delete Array.prototype[1]
        }
    }
})
