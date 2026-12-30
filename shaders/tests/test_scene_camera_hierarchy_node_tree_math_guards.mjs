import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

import {
    ProgramCamera,
    cameraPointsCoincide,
    defaultProgramCamera,
    programCameraWrites,
    projectionMatrix,
    toWebGPUClip,
    viewMatrix,
} from '../src/scene/camera-contract.js'
import { sceneAncestry, worldPoint } from '../src/scene/hierarchy.js'
import { mat4, perspectiveMatrix, tileFrustumMatrix, tileOrthographicMatrix } from '../src/scene/math.js'
import { SceneNode } from '../src/scene/node.js'
import { SceneTree } from '../src/scene/tree.js'

test('camera checks foreign views before converting any clip column', () => {
    for (const name of ['BigInt64Array', 'BigUint64Array']) {
        const matrix = runInNewContext(`new ${name}(16).fill(1n)`)
        assert.throws(() => toWebGPUClip(matrix), /16-element matrix/)
        assert.deepEqual([...matrix], Array(16).fill(1n))
        assert.throws(() => cameraPointsCoincide(matrix.subarray(0, 3), [1, 1, 1]), /3-element vectors/)
    }
    const matrix = runInNewContext('new Float32Array(16).fill(1)')
    assert.equal(toWebGPUClip(matrix)[1], -1)
    assert.ok(cameraPointsCoincide(matrix.subarray(0, 3), [1, -1, 1]))
})

test('projection checks foreign output types and finite storage before writing', () => {
    const out = runInNewContext('new Float32Array(16).fill(7)')
    assert.throws(() => perspectiveMatrix(out, 60, 1e-39, 0.1, 100), RangeError)
    assert.deepEqual([...out], Array(16).fill(7))
    const wide = runInNewContext('new Float64Array(16)')
    perspectiveMatrix(wide, 60, 1e-39, 0.1, 100)
    assert.ok(Number.isFinite(wide[0]) && wide[0] > 1e39)
    const view = runInNewContext('Object.assign(new DataView(new ArrayBuffer(64)), { length: 16 })')
    assert.throws(() => perspectiveMatrix(view, 60, 1, 0.1, 100), /output buffer/)
    assert.equal(Object.hasOwn(view, 0), false)
})

test('worldPoint checks foreign float32 storage before writing any component', () => {
    const out = runInNewContext('new Float32Array([4, 5, 6])')
    const point = [1, 2, 1e39]
    assert.throws(() => worldPoint(out, mat4.create(), point), /Invalid transformed point/)
    assert.deepEqual([...out], [4, 5, 6])
    const wide = runInNewContext('new Float64Array(3)')
    worldPoint(wide, mat4.create(), point)
    assert.deepEqual([...wide], point)
})

function withProto(target, entries, fn) {
    const previous = new Map()
    for (const [key, value] of Object.entries(entries)) {
        previous.set(key, Object.getOwnPropertyDescriptor(target, key))
        Object.defineProperty(target, key, {
            value,
            writable: true,
            configurable: true,
            enumerable: false,
        })
    }
    try {
        return fn()
    } finally {
        for (const [key, desc] of previous) {
            if (desc) {
                Object.defineProperty(target, key, desc)
            } else {
                delete target[key]
            }
        }
    }
}

test('scene/math.js tileFrustumMatrix and tileOrthographicMatrix reject array/inherited tiles and read fields once', () => {
    const baseTile = { x: 0, y: 0, width: 50, height: 50, fullWidth: 100, fullHeight: 100 }
    const sentinel = () => new Float32Array(16).fill(7)
    const expected = Array.from(sentinel())

    for (const badTile of [
        Object.assign([], baseTile),
        Object.create(baseTile),
    ]) {
        const outP = sentinel()
        assert.throws(() => tileFrustumMatrix(outP, 60, 0.1, 100, badTile), RangeError)
        assert.deepEqual(Array.from(outP), expected)

        const outO = sentinel()
        assert.throws(() => tileOrthographicMatrix(outO, 2, 0.1, 100, badTile), RangeError)
        assert.deepEqual(Array.from(outO), expected)
    }

    let xReads = 0
    const flappyTile = {
        get x() {
            xReads++
            return xReads === 1 ? 0 : Number.NaN
        },
        y: 0,
        width: 50,
        height: 50,
        fullWidth: 100,
        fullHeight: 100,
    }
    const outP = new Float32Array(16)
    tileFrustumMatrix(outP, 60, 0.1, 100, flappyTile)
    assert.equal(xReads, 1)
    assert.equal(outP.every(Number.isFinite), true)

    xReads = 0
    const outO = new Float32Array(16)
    tileOrthographicMatrix(outO, 2, 0.1, 100, flappyTile)
    assert.equal(xReads, 1)
    assert.equal(outO.every(Number.isFinite), true)
})

test('camera-contract.js enforces own fields in viewMatrix, projectionMatrix, ProgramCamera.set, toWebGPUClip, and cameraPointsCoincide', () => {
    const out = new Float32Array(16)
    const size = { width: 100, height: 100 }
    const realCam = new ProgramCamera()
    const spoofCam = Object.create(realCam)
    const inheritedPlain = Object.create(defaultProgramCamera())

    assert.throws(() => viewMatrix(out, inheritedPlain), TypeError)
    assert.throws(() => viewMatrix(out, spoofCam), TypeError)
    assert.throws(() => projectionMatrix(out, inheritedPlain, size), RangeError)
    assert.throws(() => projectionMatrix(out, spoofCam, size), RangeError)

    assert.throws(() => spoofCam.set({ fov: 50 }), TypeError)
    assert.equal(programCameraWrites(realCam).size, 0)
    assert.equal(realCam.fov, 60)

    const protoEntries = {}
    for (let i = 0; i < 16; i++) protoEntries[i] = i % 5 === 0 ? 1 : 0
    withProto(Array.prototype, protoEntries, () => {
        assert.throws(() => toWebGPUClip(new Array(16)), TypeError)
        const sparseVec = [0, , 0]
        assert.throws(() => cameraPointsCoincide(sparseVec, [0, 0, 0]), TypeError)
        assert.throws(() => cameraPointsCoincide([0, 0, 0], sparseVec), TypeError)
    })

    // Valid real ProgramCamera and plain camera objects continue to work.
    assert.equal(viewMatrix(out, realCam), out)
    assert.equal(projectionMatrix(out, realCam, size), out)
    assert.equal(cameraPointsCoincide([1, 2, 3], [1, 2, 3]), true)
    assert.equal(cameraPointsCoincide([1, 2, 3], [1, 2, 4]), false)
})

test('scene/hierarchy.js sceneAncestry rejects non-array nodes and falls back to children parent when parent is undefined', () => {
    assert.throws(() => sceneAncestry(null, 'test'), TypeError)
    assert.throws(() => sceneAncestry({ length: 1, 0: {} }, 'test'), TypeError)

    const nodes = [
        { type: 'group', children: [1] },
        { type: 'mesh', parent: undefined },
    ]
    const ancestry = sceneAncestry(nodes, 'test')
    assert.deepEqual([...ancestry(1)], [1, 0])

    const explicitRoot = [
        { type: 'group', children: [1] },
        { type: 'mesh', parent: null },
    ]
    assert.deepEqual([...sceneAncestry(explicitRoot, 'test')(1)], [1])
})

test('scene/node.js detects deleted vector elements under Array.prototype pollution and skips sparse child holes', () => {
    const node = new SceneNode({ position: [0, 0, 0] })
    node.getWorldMatrix()
    delete node.position[0]
    withProto(Array.prototype, { 0: 0 }, () => {
        assert.throws(() => node.getWorldMatrix(), TypeError)
    })

    const parent = new SceneNode({ id: 'p' })
    const child = new SceneNode({ id: 'c' })
    parent.addChild(child)
    child.getWorldMatrix()
    parent.children.length = 2
    let protoMarked = 0
    withProto(Array.prototype, { 1: { _markDirty() { protoMarked++ } } }, () => {
        parent._markDirty()
    })
    assert.equal(protoMarked, 0)
    assert.equal(child._dirty, true)
})

test('scene/tree.js guards non-plain fog/gi, inherited snapshots, sparse ir.nodes/children, and frame diagnostics', () => {
    const nonPlain = SceneTree.fromIR({
        fog: [],
        gi: true,
        environment: [],
        nodes: [],
    })
    assert.equal(nonPlain.fog, null)
    assert.equal(nonPlain.gi, null)
    assert.equal(nonPlain.environment, null)

    const loadedMeshes = new Map([
        ['hero', Object.create({ snapshot: { vertices: [0, 0, 0] } })],
    ])
    assert.throws(
        () => SceneTree.fromIR({
            nodes: [{ type: 'mesh', meshType: 'loaded', meshRef: 'hero' }],
        }, loadedMeshes),
        /is not loaded/
    )

    withProto(Array.prototype, { 0: { type: 'replicate', copies: 2, children: [0] } }, () => {
        const sparseNodes = new Array(1)
        const tree = SceneTree.fromIR({ nodes: sparseNodes })
        assert.equal(tree.hasReplicateNodes, false)
    })

    const diagTree = new SceneTree()
    withProto(Object.prototype, { diagnostics: ['leaked'] }, () => {
        diagTree.expandReplicatedInstances(0, {})
        assert.equal(diagTree.scatterDiagnostics, undefined)
        diagTree.expandReplicatedInstances(0, Object.assign([], { diagnostics: ['arr'] }))
        assert.equal(diagTree.scatterDiagnostics, undefined)
    })

    const tree = SceneTree.fromIR({
        nodes: [{ id: 'real', type: 'group' }],
    })
    tree.root.children.length = 2
    const phantom = new SceneNode({ id: 'phantom' })
    withProto(Array.prototype, { 1: phantom }, () => {
        assert.equal(tree.getById('phantom'), null)
        assert.doesNotThrow(() => tree.updateWorldMatrices())
    })
})
