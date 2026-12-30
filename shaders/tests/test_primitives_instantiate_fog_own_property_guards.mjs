// shaders/tests/test_primitives_instantiate_fog_own_property_guards.mjs
import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

import {
    createBox,
    createCapsule,
    createCone,
    createCylinder,
    createGrid,
    createIcosphere,
    createMeshGeometry,
    createPlane,
    createSphere,
    createTorus,
    isTwoSidedMesh,
} from '../src/geometry/primitives.js'
import {
    CATALOG_CONTEXT,
    instantiatePortableEffect,
} from '../src/portable/instantiate.js'
import {
    FogNode,
    applyFogLinear,
    computeFogDistance,
    computeFogWeight,
} from '../src/scene/fog.js'

test('primitive options and loaded descriptors exclude buffer views across realms', () => {
    for (const view of [new Uint8Array(), runInNewContext('new DataView(new ArrayBuffer(8))')]) {
        Object.assign(view, { size: [8, 6, 4], width: 20, vertexCount: 3, wireframe: 0.01 })
        assert.deepEqual(createBox(view).positions, createBox().positions)
        assert.throws(() => createMeshGeometry('loaded', view), /descriptor object/)
        assert.equal(isTwoSidedMesh({ meshType: 'box', meshParams: view }), false)
        assert.equal(createMeshGeometry('box', view).vertexCount, 36)
        assert.deepEqual(createMeshGeometry('billboard', view).geo.positions, createMeshGeometry('billboard', {}).geo.positions)
    }
})

test('a dimension getter cannot extend the original box size', () => {
    const size = [1]
    Object.defineProperty(size, 0, { get() { size.push(8, 6); return 2 } })
    assert.deepEqual(createBox({ size }).positions, createBox({ size: [2, 1, 1] }).positions)
})

test('two-sided classification ignores inherited scene flags and keeps authored ones', () => {
    assert.equal(isTwoSidedMesh(Object.create({ meshType: 'line' })), false)
    assert.equal(isTwoSidedMesh(Object.create({ meshParams: { wireframe: 0.05 } })), false)
    assert.equal(isTwoSidedMesh({ meshType: 'line' }), true)
    assert.equal(isTwoSidedMesh({ meshType: 'box', meshParams: { wireframe: 0.05 } }), true)
})

test('primitives builders ignore inherited and array options, require own loaded vertexCount, and reject sparse box sizes', () => {
    const defaultSphere = createSphere({})
    const inheritedSphere = createSphere(Object.create({ radius: 5, segments: 6 }))
    assert.deepEqual(inheritedSphere.positions, defaultSphere.positions)
    assert.deepEqual(inheritedSphere.indices, defaultSphere.indices)

    const arraySphere = createSphere(Object.assign([], { radius: 9, segments: 4 }))
    assert.deepEqual(arraySphere.positions, defaultSphere.positions)
    assert.deepEqual(arraySphere.indices, defaultSphere.indices)

    const defaultPlane = createPlane({})
    const inheritedPlane = createPlane(Object.create({ width: 10, height: 10 }))
    assert.deepEqual(inheritedPlane.positions, defaultPlane.positions)

    const defaultCylinder = createCylinder({})
    const inheritedCylinder = createCylinder(Object.create({ radius: 7, height: 9, segments: 4 }))
    assert.deepEqual(inheritedCylinder.positions, defaultCylinder.positions)

    const defaultTorus = createTorus({})
    const inheritedTorus = createTorus(Object.create({ radius: 6, tube: 2, segments: 4, tubeSegments: 4 }))
    assert.deepEqual(inheritedTorus.positions, defaultTorus.positions)

    const defaultGrid = createGrid({})
    const inheritedGrid = createGrid(Object.create({ width: 8, height: 8, segX: 4, segY: 4 }))
    assert.deepEqual(inheritedGrid.positions, defaultGrid.positions)

    const defaultCone = createCone({})
    const inheritedCone = createCone(Object.create({ radius: 5, height: 9, segments: 4 }))
    assert.deepEqual(inheritedCone.positions, defaultCone.positions)

    const defaultCapsule = createCapsule({})
    const inheritedCapsule = createCapsule(Object.create({ radius: 2, height: 8, segments: 4, rings: 2 }))
    assert.deepEqual(inheritedCapsule.positions, defaultCapsule.positions)

    const defaultIco = createIcosphere({})
    const inheritedIco = createIcosphere(Object.create({ radius: 5, subdivisions: 0 }))
    assert.deepEqual(inheritedIco.positions, defaultIco.positions)

    const defaultBox = createBox({})
    const inheritedBox = createBox(Object.create({ size: [4, 5, 6] }))
    assert.deepEqual(inheritedBox.positions, defaultBox.positions)

    // Sparse box size array must not read Array.prototype elements.
    const sparseSize = []
    sparseSize.length = 3
    sparseSize[0] = 2
    sparseSize[2] = 4
    const prevProto1 = Object.getOwnPropertyDescriptor(Array.prototype, 1)
    Object.defineProperty(Array.prototype, 1, { value: 99, configurable: true, writable: true })
    try {
        const boxSparse = createBox({ size: sparseSize })
        const expectedBox = createBox({ size: [2, 1, 4] })
        assert.deepEqual(boxSparse.positions, expectedBox.positions)
    } finally {
        if (prevProto1) {
            Object.defineProperty(Array.prototype, 1, prevProto1)
        } else {
            delete Array.prototype[1]
        }
    }

    // createMeshGeometry('loaded', ...) must require own vertexCount.
    assert.throws(
        () => createMeshGeometry('loaded', Object.create({ vertexCount: 12 })),
        RangeError
    )
    const loadedOk = createMeshGeometry('loaded', { vertexCount: 12 })
    assert.equal(loadedOk.vertexCount, 12)
})

test('instantiatePortableEffect requires own options, packageData fields, and definition.namespace', () => {
    const reservedDef = {
        name: 'probeEffect',
        namespace: 'synth',
        func: 'probeEffect',
        passes: [{ name: 'main', program: 'main', inputs: {}, outputs: { fragColor: 'outputTex' } }],
    }
    const userDef = {
        name: 'probeUser',
        namespace: 'user',
        func: 'probeUser',
        passes: [{ name: 'main', program: 'main', inputs: {}, outputs: { fragColor: 'outputTex' } }],
    }
    const shaders = { main: { glsl: 'void main() {}' } }

    // Prototype-inherited registrationContext must NOT bypass reserved-namespace guard.
    assert.throws(
        () => instantiatePortableEffect(
            { definition: reservedDef, shaders },
            Object.create({ registrationContext: CATALOG_CONTEXT })
        ),
        /reserved-namespace|namespace synth is the engine's/
    )

    // Array options with expando registrationContext must NOT bypass reserved-namespace guard.
    const arrayOpts = Object.assign([], { registrationContext: CATALOG_CONTEXT })
    assert.throws(
        () => instantiatePortableEffect({ definition: reservedDef, shaders }, arrayOpts),
        /reserved-namespace|namespace synth is the engine's/
    )

    // Inherited packageData.definition must be rejected as not-an-object.
    assert.throws(
        () => instantiatePortableEffect(Object.create({ definition: userDef, shaders })),
        /not-an-object|package definition is an object/
    )

    // Inherited definition.namespace must default to 'user', not read prototype namespace.
    const inheritedNsDef = Object.assign(Object.create({ namespace: 'synth' }), {
        name: 'probeInheritedNs',
        func: 'probeInheritedNs',
        passes: [{ name: 'main', program: 'main', inputs: {}, outputs: { fragColor: 'outputTex' } }],
    })
    const inst = instantiatePortableEffect({ definition: inheritedNsDef, shaders })
    assert.ok(inst)
})

test('fog helpers enforce own params and own array elements', () => {
    // Inherited fog params must be ignored in computeFogWeight (defaults: linear, near 0, far 100).
    assert.equal(
        computeFogWeight(50, Object.create({ mode: 'exp', density: 10, near: 10, far: 20 })),
        0.5
    )
    const arrayParams = Object.assign([], { mode: 'exp2', density: 10 })
    assert.equal(computeFogWeight(50, arrayParams), 0.5)

    // Sparse arrays must not read Array.prototype elements in FogNode, computeFogDistance, applyFogLinear.
    const sparse = []
    sparse.length = 3
    sparse[0] = 3
    sparse[2] = 0
    const prevProto1 = Object.getOwnPropertyDescriptor(Array.prototype, 1)
    Object.defineProperty(Array.prototype, 1, { value: 4, configurable: true, writable: true })
    try {
        assert.equal(computeFogDistance(sparse), 0)
        assert.deepEqual(applyFogLinear(sparse, [1, 1, 1], 0.5), [2, 0.5, 0.5])
        const fog = new FogNode({ color: sparse })
        assert.deepEqual(fog.color, [3, 0, 0])
    } finally {
        if (prevProto1) {
            Object.defineProperty(Array.prototype, 1, prevProto1)
        } else {
            delete Array.prototype[1]
        }
    }
})

test('strip builders register without consulting an inherited array iterator', async () => {
    const iterator = Array.prototype[Symbol.iterator]
    let primitives
    try {
        Array.prototype[Symbol.iterator] = function () {
            if (this[0]?.[0] === 'billboard') throw new Error('inherited strip iterator')
            return Reflect.apply(iterator, this, [])
        }
        primitives = await import('../src/geometry/primitives.js?guarded-strips')
    } finally {
        Array.prototype[Symbol.iterator] = iterator
    }
    for (const meshType of ['billboard', 'sprite', 'line', 'ribbon']) {
        assert.equal(primitives.isTwoSidedMesh({ meshType }), true)
        const params = { points: [[0, 0, 0], [1, 2, 3]] }
        assert.deepEqual(primitives.createMeshGeometry(meshType, params).geo.positions,
            createMeshGeometry(meshType, params).geo.positions)
    }
    assert.equal(primitives.isTwoSidedMesh({ meshType: 'sphere' }), false)
})
