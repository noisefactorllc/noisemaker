import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

import { validateEvaluatedSceneBindings } from '../src/scene/binding-specs.js'
import { colorMix, hexRgb } from '../src/scene/colors.js'
import { countCopies, countGlowing, includeGiLayout } from '../src/scene/gi.js'
import { mat4, resolveViewUp, vec3 } from '../src/scene/linalg.js'
import { MeshNode } from '../src/scene/mesh-node.js'

function withArrayPrototypePollution(entries, fn) {
    const previous = new Map()
    for (const [key, value] of Object.entries(entries)) {
        previous.set(key, Object.getOwnPropertyDescriptor(Array.prototype, key))
        Object.defineProperty(Array.prototype, key, {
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
                Object.defineProperty(Array.prototype, key, desc)
            } else {
                delete Array.prototype[key]
            }
        }
    }
}

function makeDetachedFloat32(length) {
    const buf = new ArrayBuffer(length * 4)
    const view = new Float32Array(buf)
    structuredClone(buf, { transfer: [buf] })
    return view
}

test('binding-specs.js rejects detached typed-array scalars and ignores inherited tree/fog properties', () => {
    const detached = makeDetachedFloat32(3)
    assert.throws(
        () => validateEvaluatedSceneBindings(null, [
            { target: { intensity: detached }, channel: 'intensity', scope: 'light_0', field: 'intensity' },
        ]),
        RangeError
    )

    const badFog = { mode: 'linear', near: 10, far: 1 }
    assert.doesNotThrow(() => validateEvaluatedSceneBindings(Object.create({ fog: badFog }), []))
    assert.doesNotThrow(() => validateEvaluatedSceneBindings(Object.assign([], { fog: badFog }), []))
    assert.doesNotThrow(() => validateEvaluatedSceneBindings({ fog: Object.create(badFog) }, []))

    assert.throws(() => validateEvaluatedSceneBindings({ fog: badFog }, []), RangeError)
})

test('scene bindings and colors apply the same vector checks across realms', () => {
    const [data, signed, unsigned, numeric] = runInNewContext(`[
        new DataView(new ArrayBuffer(12)),
        new BigInt64Array([1n, 2n, 3n]),
        new BigUint64Array([1n, 2n, 3n]),
        new Float32Array([0, 1, 0])
    ]`)
    const validate = value => validateEvaluatedSceneBindings(null, [
        { target: { intensity: value }, channel: 'intensity', scope: 'light_0', field: 'intensity' },
    ])
    for (const view of [data, signed, unsigned]) {
        assert.throws(() => validate(view), RangeError)
        assert.throws(() => colorMix(view, [0, 0, 0], 0, 'linear'), TypeError)
        assert.throws(() => colorMix([0, 0, 0], view, 1, 'linear'), TypeError)
        assert.throws(() => hexRgb(view), TypeError)
    }
    assert.doesNotThrow(() => validate(numeric))
    assert.deepEqual(colorMix(numeric, [0, 0, 0], 0, 'linear'), [0, 1, 0])
    assert.deepEqual(hexRgb(numeric), [0, 1, 0])
})

test('colors.js rejects null, inherited array-likes, DataView, BigInt, and detached typed arrays', () => {
    const detached = makeDetachedFloat32(3)
    const badInputs = [
        null,
        undefined,
        42,
        'rgb',
        Object.create([0.2, 0.4, 0.6]),
        new DataView(new ArrayBuffer(12)),
        new BigInt64Array([1n, 2n, 3n]),
        new BigUint64Array([1n, 2n, 3n]),
        detached,
    ]
    for (const bad of badInputs) {
        assert.throws(() => colorMix(bad, [0, 0, 0], 0.5, 'linear'), TypeError)
        assert.throws(() => colorMix([0, 0, 0], bad, 0.5, 'linear'), TypeError)
        assert.throws(() => hexRgb(bad), TypeError)
    }

    assert.deepEqual(colorMix(new Float32Array([0, 0.5, 1]), [1, 0.5, 0], 0.5, 'linear'), [0.5, 0.5, 0.5])
    assert.equal(hexRgb(new Float32Array([0, 1, 0])).length, 3)
})

test('gi.js rejects non-finite/non-numeric intensity and guards null/inherited ir.nodes and primitive materials', () => {
    for (const badIntensity of [true, '1', [1], Number.POSITIVE_INFINITY, Number.NaN]) {
        assert.equal(includeGiLayout(null, { intensity: badIntensity, mode: 'screen' }, false), null)
    }
    const active = includeGiLayout(null, { intensity: 0.5, mode: 'screen' }, false)
    assert.deepEqual(active, { mode: 'screen', shadowed: false, active: true })

    const realMesh = { type: 'mesh', meshType: 'box', material: 0 }
    for (const badIr of [null, Object.create({ nodes: [realMesh] }), Object.assign([], { nodes: [realMesh] })]) {
        assert.throws(() => countCopies(badIr, () => true), /ir\.nodes must be an array/)
        assert.throws(() => countGlowing(badIr, () => true), /ir\.nodes must be an array/)
    }

    assert.equal(countGlowing({ nodes: [realMesh], materials: 'abc' }, () => true), 0)
    assert.equal(countGlowing({ nodes: [realMesh], materials: [{ emission: 1 }] }, () => true), 1)
})

test('linalg.js validates resolveViewUp buffers, guards sparse inputs against Array.prototype pollution, and handles lookAt aliasing', () => {
    const dv = new DataView(new ArrayBuffer(64))
    const detached3 = makeDetachedFloat32(3)
    const detached16 = makeDetachedFloat32(16)
    for (const bad of [null, undefined, dv, new BigInt64Array(3), new BigUint64Array(3), detached3, new Float32Array(2)]) {
        assert.throws(() => resolveViewUp(bad, [0, 0, 5], [0, 0, 0], [0, 1, 0]), TypeError)
        assert.throws(() => resolveViewUp(vec3.create(), bad, [0, 0, 0], [0, 1, 0]), TypeError)
        assert.throws(() => resolveViewUp(vec3.create(), [0, 0, 5], bad, [0, 1, 0]), TypeError)
        assert.throws(() => resolveViewUp(vec3.create(), [0, 0, 5], [0, 0, 0], bad), TypeError)
    }
    assert.equal(mat4.invert(mat4.create(), detached16), null)

    const sparseMat = new Array(16)
    const sparseVec = new Array(3)
    withArrayPrototypePollution({ 0: 7, 1: 8, 2: 9, 12: 4, 13: 5, 14: 6 }, () => {
        const copied = mat4.copy(mat4.create(), sparseMat)
        assert.equal(Number.isNaN(copied[0]), true)

        const trans = mat4.getTranslation(vec3.create(), sparseMat)
        assert.equal(Number.isNaN(trans[0]), true)

        const scale = mat4.getScaling(vec3.create(), sparseMat)
        assert.equal(Number.isNaN(scale[0]), true)

        const resolved = resolveViewUp(vec3.create(), [0, 0, 5], [0, 0, 0], sparseVec)
        assert.deepEqual(Array.from(resolved), [0, 1, 0])

        const partialLeft = new Array(3)
        partialLeft[1] = 1
        partialLeft[2] = 0
        const partialMid = new Array(3)
        partialMid[0] = 0
        partialMid[2] = 1
        const partialRight = new Array(3)
        partialRight[0] = 0
        partialRight[1] = 1
        assert.deepEqual(Array.from(resolveViewUp(vec3.create(), [0, 0, 5], [0, 0, 0], partialLeft)), [0, 1, 0])
        assert.deepEqual(Array.from(resolveViewUp(vec3.create(), [0, 0, 5], [0, 0, 0], partialMid)), [0, 1, 0])
        assert.deepEqual(Array.from(resolveViewUp(vec3.create(), [0, 0, 5], [0, 0, 0], partialRight)), [0, 1, 0])
    })

    // Aliasing eye as a subarray of out must not corrupt translation in mat4.lookAt.
    const aliasedOut = mat4.create()
    aliasedOut[0] = 0
    aliasedOut[1] = 0
    aliasedOut[2] = 5
    const aliasedEye = aliasedOut.subarray(0, 3)
    mat4.lookAt(aliasedOut, aliasedEye, [0, 0, 0], [0, 1, 0])
    assert.equal(aliasedOut[14], -5)
})

test('mesh-node.js ignores non-object deform/meshParams values and preserves valid records', () => {
    for (const bad of ['twist', true, 42, [1, 2]]) {
        const node = new MeshNode({ meshType: 'box', deform: bad, meshParams: bad })
        assert.equal(Object.hasOwn(node, 'deform'), false)
        assert.deepEqual(node.meshParams, {})
    }
    const nullParamsNode = new MeshNode({ meshType: 'box', meshParams: null })
    assert.deepEqual(nullParamsNode.meshParams, {})

    const valid = new MeshNode({ meshType: 'sphere', deform: { kind: 'twist', amount: 1 }, meshParams: { radius: 2 } })
    assert.equal(Object.isFrozen(valid.deform), true)
    assert.deepEqual(valid.deform, { kind: 'twist', amount: 1 })
    assert.deepEqual(valid.meshParams, { radius: 2 })
})
