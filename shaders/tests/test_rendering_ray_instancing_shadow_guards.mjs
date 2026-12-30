import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'

import {
    readFiniteVec,
    SceneInstancingError,
    validateSceneInstancingBudget,
} from '../src/rendering/mesh-instancing.js'
import { CasterBoxes } from '../src/rendering/shadow-fit.js'

test('mesh-instancing accepts cross-realm Float32Array/Float64Array vectors, rejects detached/OOB views, and captures initial leaves length', () => {
    const crossF32 = vm.runInNewContext('new Float32Array([1, 2, 3])')
    assert.equal(readFiniteVec(crossF32, 3, [0, 0, 0], 'position', 'n1', [0]), crossF32)

    const detachedF32 = vm.runInNewContext('const f = new Float32Array([1, 2, 3]); f.buffer.transfer(); f')
    assert.throws(() => readFiniteVec(detachedF32, 3, [0, 0, 0], 'position', 'n1', [0]), SceneInstancingError)

    const oobF32 = vm.runInNewContext('const b = new ArrayBuffer(20, { maxByteLength: 32 }); const f = new Float32Array(b, 4, 3); b.resize(2); f')
    assert.throws(() => readFiniteVec(oobF32, 3, [0, 0, 0], 'position', 'n1', [0]), SceneInstancingError)

    const spoofF32 = vm.runInNewContext('const f = new Float32Array([1, 2, 3]); Object.defineProperty(f, "length", { get() { return 0 } }); Object.defineProperty(f, "buffer", { get() { throw new Error("spoof") } }); f')
    assert.equal(readFiniteVec(spoofF32, 3, [0, 0, 0], 'position', 'n1', [0]), spoofF32)

    const leaves = [{ copies: 1, vertexCount: 3 }, { copies: 1, vertexCount: 3 }]
    Object.defineProperty(leaves, 0, {
        enumerable: true,
        configurable: true,
        get() {
            leaves.length = 1
            return { copies: 1, vertexCount: 3 }
        },
    })
    assert.throws(() => validateSceneInstancingBudget({ leaves }), SceneInstancingError)
})

test('shadow-fit CasterBoxes.collect reads node.instances once and captures initial array lengths', () => {
    let instanceReads = 0
    const node = {
        id: 'mesh-1',
        scale: [1, 1, 1],
        rotation: [0, 0, 0],
        getWorldMatrix() {
            return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
        },
        get instances() {
            instanceReads += 1
            return instanceReads === 1 ? [{ position: [0, 0, 0] }] : []
        },
    }
    const boxes = new CasterBoxes()
    boxes.collect([node], [], () => ({ middle: [0, 0, 0], half: [1, 1, 1] }))
    assert.equal(boxes.count, 1)
    assert.equal(instanceReads, 1)
})
