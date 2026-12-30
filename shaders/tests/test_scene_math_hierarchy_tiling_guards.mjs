import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { sceneCameras, worldDirection, worldPoint } from '../src/scene/hierarchy.js'
import {
    composeTransform, decomposeTransform, degToRad, eulerToQuat, quatToEuler, radToDeg,
    lookAtMatrix, perspectiveMatrix, planeFromWorldMatrix, tileFrustumMatrix,
    reflectDirectionAcrossPlane, reflectPointAcrossPlane,
} from '../src/scene/math.js'
import { mat4 } from '../src/scene/linalg.js'
import { scatterStream } from '../src/scene/scatter-stream.js'
import { evaluateSamplingRadius } from '../src/runtime/tiling.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

test('decomposeTransform uses one own snapshot for rotation, scaling and handedness', () => {
    const matrix = Array.from(mat4.create())
    let reads = 0
    Object.defineProperty(matrix, 0, { get() { return ++reads === 1 ? 1 : -2 } })
    Object.defineProperty(matrix, 3, { get() { throw new Error('unused component') } })
    assert.deepEqual(decomposeTransform(matrix), decomposeTransform(mat4.create()))
    assert.equal(reads, 1)

    const shrinking = Array.from(mat4.create())
    Object.defineProperty(shrinking, 0, { get() { delete shrinking[5]; return 1 } })
    assert.throws(() => decomposeTransform(shrinking), TypeError)
})

test('matrix helpers fill empty output arrays and keep fixed-size buffer checks', () => {
    const tile = { x: 0, y: 0, width: 4, height: 4, fullWidth: 4, fullHeight: 4 }
    for (const fill of [
        out => lookAtMatrix(out, [0, 0, 1], [0, 0, 0], [0, 1, 0]),
        out => perspectiveMatrix(out, 60, 1, 0.1, 100),
        out => tileFrustumMatrix(out, 60, 0.1, 100, tile),
    ]) {
        const expected = fill(new Array(16))
        const output = []
        assert.equal(fill(output), output)
        assert.deepEqual(output, expected)
        assert.throws(() => fill(new Float32Array(15)), TypeError)
    }
})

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

test('finite angle conversions and rotations survive overflowing intermediate products', () => {
    const hi = Number.MAX_VALUE
    for (const angle of [hi, -hi]) {
        assert.equal(degToRad(angle), angle / 180 * Math.PI)
        assert.equal(radToDeg(angle / 100), (angle / 100) / Math.PI * 180)
        const reduced = angle % 720
        assert.deepEqual(eulerToQuat([angle, angle, angle]), eulerToQuat([reduced, reduced, reduced]))
    }
})

test('reflecting large finite points and directions preserves tangent components', () => {
    const hi = Number.MAX_VALUE
    const normal = [1, 0, 0]
    const point = [hi, 4, -7]
    assert.deepEqual(reflectDirectionAcrossPlane([], point, normal), [-hi, 4, -7])
    assert.deepEqual(reflectPointAcrossPlane([], point, [0, 0, 0], normal), [-hi, 4, -7])
    assert.deepEqual(reflectPointAcrossPlane(point, point, [-hi, 1, 0], [0, 1, 0]), [hi, -2, -7])
})

test('scene/hierarchy.js rejects sparse matrix/vector/AST arrays under prototype pollution', () => {
    const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
    const out = [9, 9, 9]

    withArrayPrototypePollution('1', 0, () => {
        const sparseMat = [1, , 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
        assert.throws(() => worldPoint(out, sparseMat, [1, 2, 3]), RangeError)
        assert.deepEqual(out, [9, 9, 9])
        assert.throws(() => worldDirection(out, sparseMat, [0, 1, 0]), RangeError)
        assert.deepEqual(out, [9, 9, 9])
    })

    withArrayPrototypePollution('1', 2, () => {
        const sparseVec = [1, , 3]
        assert.throws(() => worldPoint(out, identity, sparseVec), RangeError)
        assert.deepEqual(out, [9, 9, 9])
        assert.throws(() => worldDirection(out, identity, sparseVec), RangeError)
        assert.deepEqual(out, [9, 9, 9])
    })

    const fakeCam = { type: 'Call', name: 'camera' }
    withArrayPrototypePollution('0', fakeCam, () => {
        const sparseArgs = new Array(1)
        assert.deepEqual([...sceneCameras({ args: sparseArgs })], [])
        const sparseChain = new Array(1)
        assert.deepEqual([...sceneCameras({ args: [{ type: 'Chain', chain: sparseChain }] })], [])
    })

    assert.deepEqual(worldPoint([], identity, [1, 2, 3]), [1, 2, 3])
})

test('scene/math.js assertVec rejects sparse array holes across vector, quaternion, and matrix helpers', () => {
    withArrayPrototypePollution('1', 0, () => {
        const sparseVec3 = [1, , 3]
        const sparseQuat = [0, , 0, 1]
        const sparseMat = [1, , 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

        assert.throws(() => eulerToQuat(sparseVec3), TypeError)
        assert.throws(() => quatToEuler(sparseQuat), TypeError)
        assert.throws(() => composeTransform(sparseVec3, [0, 0, 0], [1, 1, 1]), TypeError)
        assert.throws(() => decomposeTransform(sparseMat), TypeError)
    })

    const q = eulerToQuat([0, 0, 0])
    assert.equal(q[3], 1)
})

test('scene/linalg.js mat4.invert returns null on sparse array matrices under prototype pollution', () => {
    const out = mat4.create()
    withArrayPrototypePollution('1', 0, () => {
        const sparseMat = [1, , 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
        assert.equal(mat4.invert(out, sparseMat), null)
    })

    const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
    assert.ok(mat4.invert(out, identity) === out)
})

test('scene-renderer.js keeps aimCameraAtCubeFace JSDoc attached and rejects array fog records', () => {
    const source = fs.readFileSync(
        path.join(REPO_ROOT, 'shaders/src/rendering/scene-renderer.js'),
        'utf8'
    )
    assert.match(
        source,
        /\* @param \{number\} upSign - \+1 for a cube-texture capture, -1 for a readback\n \*\/\nfunction aimCameraAtCubeFace\(/
    )
    assert.match(
        source,
        /if \(fog && typeof fog === 'object' && !Array\.isArray\(fog\) && probeCapture <= 0\.5\)/
    )
})

test('runtime/tiling.js evaluateSamplingRadius ignores array paramValues records', () => {
    const arrayParams = Object.assign([], { radius: 99 })
    const globals = { radius: { default: 4, type: 'float', min: 0, max: 100 } }
    assert.equal(evaluateSamplingRadius({ param: 'radius' }, arrayParams, { renderScale: 1, globals }), 4)
    assert.equal(evaluateSamplingRadius({ param: 'radius' }, { radius: 99 }, { renderScale: 1, globals }), 99)
})

test('sampling radius ignores inherited and array-backed global defaults', () => {
    const spec = { param: 'radius' }
    for (const radius of [Object.create({ default: 9 }), Object.assign([], { default: 9 })]) {
        const globals = { radius }
        assert.equal(evaluateSamplingRadius(spec, {}, { globals }), 0)
        assert.equal(evaluateSamplingRadius(spec, { radius: NaN }, { globals }), 0)
    }
})

test('sampling radius uses only the declared choices and bounds of a global', () => {
    const spec = { param: 'radius' }
    const radius = Object.assign(Object.create({ choices: { small: 1 }, max: 5 }), {
        type: 'float', default: 12, min: 0,
    })
    const opts = { globals: { radius } }
    assert.equal(evaluateSamplingRadius(spec, { radius: 'small' }, opts), 12)
    const automated = { radius: { type: 'Oscillator', min: 0, max: 0.75 } }
    assert.equal(evaluateSamplingRadius(spec, automated, opts), 75)
    radius.max = 20
    assert.equal(evaluateSamplingRadius(spec, automated, opts), 15)
    radius.choices = { small: 3 }
    assert.equal(evaluateSamplingRadius(spec, { radius: 'small' }, opts), 3)
})

test('sampling radius uses own variable bounds when a global inherits a larger maximum', () => {
    const radius = Object.assign(Object.create({ max: 48 }), { default: 16 })
    const opts = { globals: { radius } }
    const params = { radius: { kind: 'var' } }
    assert.equal(evaluateSamplingRadius({ param: 'radius' }, params, opts), 16)
    radius.max = 32
    assert.equal(evaluateSamplingRadius({ param: 'radius' }, params, opts), 32)
})

function withInheritedArraySetter(fn) {
    const length = Array.prototype.length
    const original = Object.getOwnPropertyDescriptor(Array.prototype, '0')
    try {
        Object.defineProperty(Array.prototype, '0', {
            configurable: true,
            set() { throw new Error('inherited slot') },
        })
        return fn()
    } finally {
        if (original) Object.defineProperty(Array.prototype, '0', original)
        else delete Array.prototype[0]
        Array.prototype.length = length
    }
}

for (const typed of [false, true]) {
    const kind = typed ? 'typed array' : 'array'
    const pack = values => typed ? Float32Array.from(values) : Array.from(values)

    test('composeTransform snapshots ' + kind + ' components into own slots', () => {
        const position = pack([5, 6, 7])
        const rotation = pack([0, 0, 0])
        const scale = pack([1, 1, 1])
        const result = withInheritedArraySetter(() => composeTransform(position, rotation, scale))
        assert.deepEqual(Array.from(result.slice(12)), [5, 6, 7, 1])
    })

    test('decomposeTransform snapshots ' + kind + ' components into own slots', () => {
        const matrix = pack(mat4.create())
        matrix[12] = 3
        matrix[5] = 2
        const expected = decomposeTransform(matrix)
        const result = withInheritedArraySetter(() => decomposeTransform(matrix))
        assert.deepEqual(result, expected)
    })

    test('planeFromWorldMatrix snapshots ' + kind + ' components into own slots', () => {
        const matrix = pack(mat4.create())
        matrix[12] = 3
        const point = [], normal = []
        withInheritedArraySetter(() => planeFromWorldMatrix(point, normal, matrix))
        assert.deepEqual(point, [3, 0, 0])
        assert.deepEqual(normal, [0, 1, 0])
    })
}

test('scatterStream composes particle transforms without invoking an inherited first slot', () => {
    const source = { xyz0: new Float32Array([1, 2, 0, 3]) }
    const result = withInheritedArraySetter(() =>
        scatterStream({ space: 'world', owner: 'stream', boundary: 'open', source }))
    assert.deepEqual(Array.from(result.instances[0].worldMatrix.slice(12)), [1, 2, 0, 1])
})

test('camera traversal unwinds groups without a list hook and bounds malformed child counts', () => {
    const camera = { type: 'Call', name: 'camera' }
    const scene = { args: [{ type: 'Call', name: 'group', args: [camera] }] }
    const original = Array.prototype.pop
    let cameras
    try {
        Array.prototype.pop = () => { throw new Error('inherited pop') }
        cameras = Array.from(sceneCameras(scene))
    } finally {
        Array.prototype.pop = original
    }
    assert.deepEqual(cameras, [camera])
    const args = new Proxy([camera], { get(target, key) { return key === 'length' ? 1.5 : target[key] } })
    assert.deepEqual([...sceneCameras({ args })], [])
})

test('look-at and perspective matrices ignore inherited array iterators', () => {
    const view = new Float32Array(16)
    const projection = new Float32Array(16)
    const original = Array.prototype[Symbol.iterator]
    try {
        Array.prototype[Symbol.iterator] = () => { throw new Error('inherited vector iterator') }
        lookAtMatrix(view, [0, 0, 3], [0, 0, 0], [0, 1, 0])
        perspectiveMatrix(projection, 90, 1, 1, 10)
    } finally {
        Array.prototype[Symbol.iterator] = original
    }
    assert.equal(view[14], -3)
    assert.equal(projection[0], 1)
    assert.equal(projection[11], -1)
})

test('decomposition returns new vectors without consulting typed or ordinary array iterators', () => {
    const matrix = composeTransform([4, 5, 6], [0, 0, 0], [1, 2, 3])
    const arrayIterator = Array.prototype[Symbol.iterator]
    const proto = Object.getPrototypeOf(Float32Array.prototype)
    const typedIterator = proto[Symbol.iterator]
    let result
    try {
        Array.prototype[Symbol.iterator] = proto[Symbol.iterator] = () => { throw new Error('inherited matrix iterator') }
        result = decomposeTransform(matrix)
    } finally {
        proto[Symbol.iterator] = typedIterator
        Array.prototype[Symbol.iterator] = arrayIterator
    }
    assert.deepEqual(result.position, [4, 5, 6])
    assert.deepEqual(result.scale, [1, 2, 3])
    assert.deepEqual(result.rotation, [0, 0, 0])
})
