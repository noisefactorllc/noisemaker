import assert from 'node:assert/strict'
import test from 'node:test'

import {
    PointIdAllocator,
    PointOperatorContractError,
    comparePointIdLimbs,
    validatePointOperator,
} from '../src/runtime/point-resource.js'
import { collectBindings, evaluateBindings } from '../src/scene/bindings.js'
import { Geometry } from '../src/geometry/geometry.js'
import { SceneTree } from '../src/scene/tree.js'
import { isSignalCall } from '../src/scene/signal-specs.js'

function withArrayPrototypePollution(index, value, fn) {
    Object.defineProperty(Array.prototype, index, {
        value,
        configurable: true,
        writable: true,
    })
    try {
        return fn()
    } finally {
        delete Array.prototype[index]
    }
}

test('point-resource guards sparse limb tuples, array allocator/operator options, and sparse operator arrays', () => {
    withArrayPrototypePollution('0', 1, () => {
        const sparseLimb = [undefined, 0, 0, 0]
        delete sparseLimb[0]
        assert.throws(() => comparePointIdLimbs(sparseLimb, [1, 0, 0, 0]), RangeError)
    })

    const arrayAllocOpts = Object.assign([], { initialObjectId: 9, initialBirthId: 5 })
    const alloc = new PointIdAllocator(arrayAllocOpts)
    assert.equal(alloc.nextObjectId, 0)
    assert.equal(alloc.nextBirthIdFor(0), 0)

    const attrs = {
        xyz: { format: 'rgba32f' },
        vel: { format: 'rgba32f' },
        legacyRgba: { format: 'rgba8' },
        ids: { format: 'rgba32f' },
        scale: { format: 'rgba32f' },
        rotation: { format: 'rgba32f' },
    }
    const arrayOp = Object.assign([], { name: 'arrOp', topologyChange: 'none' })
    assert.throws(() => validatePointOperator(arrayOp, attrs), PointOperatorContractError)

    const sparseNames = []
    sparseNames.length = 1
    assert.throws(
        () => validatePointOperator({ name: 'badReads', reads: sparseNames, topologyChange: 'none' }, attrs),
        PointOperatorContractError
    )
    assert.throws(
        () => validatePointOperator({ name: 'badCreates', creates: sparseNames, topologyChange: 'none' }, attrs),
        PointOperatorContractError
    )
    assert.throws(
        () => validatePointOperator({ name: 'badPreserves', preserves: sparseNames, topologyChange: 'none' }, attrs),
        PointOperatorContractError
    )

    const gaussianOp = { name: 'gOp', topologyChange: 'none', requiresGaussian: true }
    assert.throws(
        () => validatePointOperator(gaussianOp, attrs, Object.assign([], { kind: 'gaussians' })),
        /requires a Gaussian point resource/
    )
})

test('scene bindings reject array tree/externalState and skip sparse holes in vectors, lists, and bindings', () => {
    const osc = { type: 'Oscillator', oscType: 0, min: 0, max: 1, speed: 1, offset: 0, seed: 1 }
    const arrayTree = Object.assign([], { environment: { intensity: osc } })
    assert.deepEqual(collectBindings(arrayTree), [])

    withArrayPrototypePollution('0', osc, () => {
        const sparsePos = []
        sparsePos.length = 3
        sparsePos[1] = 0
        sparsePos[2] = 0
        const tree = { root: { id: 'n0', _position: sparsePos, children: [] } }
        assert.deepEqual(collectBindings(tree), [])
    })

    const leakedLight = { intensity: { ...osc } }
    withArrayPrototypePollution('0', leakedLight, () => {
        const sparseLights = []
        sparseLights.length = 1
        assert.deepEqual(collectBindings({ root: null, lights: sparseLights }), [])
    })

    let applied = false
    const leakedBinding = {
        target: { set x(_v) { applied = true } },
        channel: 'x',
        descriptor: { ...osc },
    }
    withArrayPrototypePollution('0', leakedBinding, () => {
        const sparseBindings = []
        sparseBindings.length = 1
        evaluateBindings(sparseBindings, 0.5)
    })
    assert.equal(applied, false)

    let portCalls = 0
    const fakeMidi = {
        getPortState() {
            portCalls++
            return null
        },
    }
    const target = { intensity: 0 }
    evaluateBindings(
        [{ target, channel: 'intensity', descriptor: { type: 'Midi', channel: 1, mode: 'velocity', min: 0, max: 1 } }],
        0,
        Object.assign([], { midi: fakeMidi })
    )
    assert.equal(portCalls, 0)
})

test('Geometry attribute conversion does not read Array.prototype on sparse arrays', () => {
    withArrayPrototypePollution('0', 77, () => {
        const sparsePos = []
        sparsePos.length = 3
        sparsePos[1] = 2
        sparsePos[2] = 3
        const sparseIdx = []
        sparseIdx.length = 3
        sparseIdx[1] = 1
        sparseIdx[2] = 2
        const geom = new Geometry({ positions: sparsePos, indices: sparseIdx })
        assert.equal(Number.isNaN(geom.positions[0]), true)
        assert.equal(geom.positions[1], 2)
        assert.equal(geom.indices[0], 0xffffffff)
    })
})

test('SceneTree.fromIR clones settings and material arrays without reading Array.prototype', () => {
    withArrayPrototypePollution('0', 99, () => {
        const sparseBg = []
        sparseBg.length = 3
        sparseBg[1] = 0.2
        sparseBg[2] = 0.3
        const sparseColor = []
        sparseColor.length = 3
        sparseColor[1] = 0.5
        sparseColor[2] = 0.6
        const tree = SceneTree.fromIR({
            settings: { background: sparseBg },
            materials: { m0: { baseColor: sparseColor } },
            nodes: [],
        })
        assert.equal(tree.settings.background[0], undefined)
        assert.equal(tree.materials.m0.baseColor[0], undefined)
    })
})

test('signal-specs isSignalCall rejects non-string inputs without throwing or coercing objects', () => {
    assert.equal(isSignalCall(Object.create(null)), false)
    assert.equal(isSignalCall({ toString() { return 'sin' } }), false)
    assert.equal(isSignalCall(Symbol('sin')), false)
    assert.equal(isSignalCall('sin'), true)
    assert.equal(isSignalCall('map'), true)
    assert.equal(isSignalCall('toString'), false)
})
