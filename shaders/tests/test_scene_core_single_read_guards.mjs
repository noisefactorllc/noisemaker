import assert from 'node:assert/strict'
import test from 'node:test'

import { mat4 } from '../src/scene/linalg.js'
import { StatefulSignalStore } from '../src/scene/stateful-signals.js'
import { scatterGrid, scatterMeshSurface, scatterRing } from '../src/scene/scatter.js'
import { SceneTree } from '../src/scene/tree.js'

test('linalg mat4.multiply, mat4.invert, and mat4.getRotation read each matrix element once', () => {
    let mulReads = 0
    const aMul = [
        2, 0, 0, 0,
        0, 2, 0, 0,
        0, 0, 2, 0,
        0, 0, 0, 1,
    ]
    Object.defineProperty(aMul, 0, {
        enumerable: true,
        configurable: true,
        get() {
            mulReads += 1
            return mulReads === 1 ? 2 : Number.NaN
        },
    })
    const bMul = [
        1, 0, 0, 0,
        0, 1, 0, 0,
        0, 0, 1, 0,
        3, 4, 5, 1,
    ]
    const mulOut = mat4.create()
    mat4.multiply(mulOut, aMul, bMul)
    assert.equal(mulReads, 1)
    assert.equal(mulOut[0], 2)
    assert.equal(mulOut[12], 6)

    let invReads = 0
    const aInv = [
        2, 0, 0, 0,
        0, 2, 0, 0,
        0, 0, 2, 0,
        0, 0, 0, 1,
    ]
    Object.defineProperty(aInv, 0, {
        enumerable: true,
        configurable: true,
        get() {
            invReads += 1
            return invReads === 1 ? 2 : Number.NaN
        },
    })
    const invOut = mat4.create()
    const invResult = mat4.invert(invOut, aInv)
    assert.ok(invResult !== null)
    assert.equal(invReads, 1)
    assert.equal(invOut[0], 0.5)

    let rotReads = 0
    const mRot = [
        1, 0, 0, 0,
        0, 1, 0, 0,
        0, 0, 1, 0,
        0, 0, 0, 1,
    ]
    Object.defineProperty(mRot, 0, {
        enumerable: true,
        configurable: true,
        get() {
            rotReads += 1
            return rotReads === 1 ? 1 : Number.NaN
        },
    })
    const qOut = new Float32Array(4)
    mat4.getRotation(qOut, mRot)
    assert.equal(rotReads, 1)
    assert.equal(qOut[3], 1)
})

test('stateful-signals integrate and select read bounds and candidate entries once', () => {
    const store = new StatefulSignalStore(1)
    let minReads = 0
    let maxReads = 0
    const integrateNode = {
        _id: 'sigInt',
        op: 'integrate',
        input: 5,
        initial: 0,
        get min() {
            minReads += 1
            return minReads === 1 ? -10 : Number.NaN
        },
        get max() {
            maxReads += 1
            return maxReads === 1 ? 10 : Number.NaN
        },
    }
    store.step([integrateNode])
    assert.equal(store.get('sigInt'), 5)
    assert.equal(minReads, 1)
    assert.equal(maxReads, 1)

    let cand0Reads = 0
    const values = [3, 7]
    Object.defineProperty(values, 0, {
        enumerable: true,
        configurable: true,
        get() {
            cand0Reads += 1
            return cand0Reads === 1 ? 3 : 99
        },
    })
    store.step([{ _id: 'sigSel', op: 'select', values, index: 0 }])
    assert.equal(store.get('sigSel'), 3)
    assert.equal(cand0Reads, 1)
})

test('scatterGrid, scatterRing, and scatterMeshSurface read options.count once and still reject null count', () => {
    let gridReads = 0
    const grid = scatterGrid({
        get count() {
            gridReads += 1
            return gridReads === 1 ? 2 : -1
        },
    })
    assert.equal(grid.length, 2)
    assert.equal(gridReads, 1)
    assert.throws(() => scatterGrid({ count: null }), RangeError)

    let ringReads = 0
    const ring = scatterRing({
        get count() {
            ringReads += 1
            return ringReads === 1 ? 3 : -1
        },
    })
    assert.equal(ring.length, 3)
    assert.equal(ringReads, 1)

    let meshReads = 0
    const mesh = scatterMeshSurface({
        positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
        get count() {
            meshReads += 1
            return meshReads === 1 ? 2 : -1
        },
    })
    assert.equal(mesh.length, 2)
    assert.equal(meshReads, 1)
})

test('SceneTree.fromIR snapshots camera vectors, material fields, and node descriptors once', () => {
    let camPos0Reads = 0
    const camPos = [1, 2, 5]
    Object.defineProperty(camPos, 0, {
        enumerable: true,
        configurable: true,
        get() {
            camPos0Reads += 1
            return camPos0Reads === 1 ? 1 : Number.NaN
        },
    })

    let baseColorReads = 0
    let pbrReads = 0
    const mat = {
        get baseColor() {
            baseColorReads += 1
            return baseColorReads === 1 ? [0.2, 0.4, 0.6] : [0, 0, 0]
        },
        get pbr() {
            pbrReads += 1
            return pbrReads === 1 ? { metallic: 0.5, roughness: 0.25 } : null
        },
    }
    const nonEnumMat = {}
    let nonEnumColorReads = 0
    Object.defineProperty(nonEnumMat, 'baseColor', {
        enumerable: false,
        configurable: true,
        get() {
            nonEnumColorReads += 1
            return nonEnumColorReads === 1 ? [0.1, 0.2, 0.3] : [0, 0, 0]
        },
    })

    let node0Reads = 0
    let type0Reads = 0
    const groupDesc = {
        id: 'grp',
        get type() {
            type0Reads += 1
            return type0Reads === 1 ? 'group' : 'bogus'
        },
        children: [],
    }
    const irNodes = [groupDesc]
    Object.defineProperty(irNodes, 0, {
        enumerable: true,
        configurable: true,
        get() {
            node0Reads += 1
            return node0Reads === 1 ? groupDesc : null
        },
    })

    const tree = SceneTree.fromIR({
        camera: {
            position: camPos,
            target: [0, 0, 0],
            up: [0, 1, 0],
            parent: 0,
        },
        materials: {
            m1: mat,
            m2: nonEnumMat,
        },
        nodes: irNodes,
    })

    assert.equal(camPos0Reads, 1)
    assert.deepEqual(Array.from(tree.camera.pos), [1, 2, 5])
    assert.equal(baseColorReads, 1)
    assert.equal(pbrReads, 1)
    assert.deepEqual(tree.materials.m1.baseColor, [0.2, 0.4, 0.6])
    assert.deepEqual(tree.materials.m1.pbr, { metallic: 0.5, roughness: 0.25 })
    assert.equal(nonEnumColorReads, 1)
    assert.deepEqual(tree.materials.m2.baseColor, [0.1, 0.2, 0.3])
    assert.equal(node0Reads, 1)
    assert.equal(type0Reads, 1)
    assert.equal(tree.cameraParent?.id, 'grp')
})
