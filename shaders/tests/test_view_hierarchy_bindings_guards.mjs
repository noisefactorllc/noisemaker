import assert from 'node:assert/strict'
import test from 'node:test'
import { ViewContext, resolveTile } from '../src/renderer/view-context.js'
import { sceneCameras, worldDirection } from '../src/scene/hierarchy.js'
import { collectBindings, evaluateBindings } from '../src/scene/bindings.js'
import { validateEvaluatedSceneBindings } from '../src/scene/binding-specs.js'
import { mat4 } from '../src/scene/math.js'

test('transform interpolation uses the exact range endpoints validated for this frame', () => {
    const descriptor = { type: 'Oscillator', oscType: 2, min: 0, max: 1, speed: 1, offset: 0, seed: 1 }
    for (const [min, max, expected] of [[2, 10, 4], [-1e308, 1e308, -5e307]]) {
        let minReads = 0
        let maxReads = 0
        const range = {
            get min() { return ++minReads === 1 ? min : NaN },
            get max() { return ++maxReads === 1 ? max : NaN },
        }
        const target = { _position: [0, 0, 0] }
        evaluateBindings([{ target, channel: 'position', index: 0, kind: 'transform', descriptor, range }], 0.25)
        assert.equal(target._position[0], expected)
        assert.equal(minReads, 1)
        assert.equal(maxReads, 1)
    }
})

test('transform binding restores every write when dirty callbacks throw during evaluation and rollback', () => {
    const failure = new Error('dirty during write')
    let calls = 0
    const first = { _position: [2, 0, 0] }
    const second = {
        _position: [4, 0, 0],
        _markDirty() {
            if (++calls === 1) throw failure
            throw new Error('dirty during restore')
        }
    }
    const descriptor = { type: 'Oscillator', oscType: 2, min: 0, max: 1, speed: 1, offset: 0, seed: 1 }
    const bindings = [first, second].map(target => ({
        target, channel: 'position', index: 0, kind: 'transform', descriptor, range: null
    }))
    assert.throws(() => evaluateBindings(bindings, 0.25), error => error === failure)
    assert.deepEqual(first._position, [2, 0, 0])
    assert.deepEqual(second._position, [4, 0, 0])
    assert.equal(calls, 2)
})

test('resolveTile rejects coordinates removed by earlier component getters', () => {
    const sparse = new Array(2)
    Object.defineProperty(sparse, 0, { get() { throw new Error('read incomplete pair') } })
    assert.equal(resolveTile({ offset: sparse, fullResolution: [128, 128] }, 32, 32), null)
    for (const [key, index] of [['offset', 1], ['fullResolution', 0], ['fullResolution', 1]]) {
        const region = { offset: [1, 1], fullResolution: [128, 128] }
        const pair = region[key]
        Object.setPrototypeOf(pair, { [index]: pair[index] })
        Object.defineProperty(region.offset, 0, {
            get() {
                delete pair[index]
                return 1
            },
        })
        assert.equal(resolveTile(region, 32, 32), null)
    }
})

test('ViewContext ignores prototype tile regions/options and does not mutate inherited global arrays', () => {
    const inheritedRegion = Object.create({
        offset: [512, 512],
        fullResolution: [1024, 1024],
        renderScale: 4
    })
    assert.equal(resolveTile(inheritedRegion, 512, 512), null)

    const view = new ViewContext().latch(512, 512, inheritedRegion)
    assert.equal(view.tile, null)
    assert.equal(view.renderScale, 1)

    const protoOptions = Object.create({ backend: 'webgpu', projection: 'orthographic' })
    const glClip = view.viewToClip([0, 0, 0, 0], [0.25, 0.5, -2])
    const protoClip = view.viewToClip([0, 0, 0, 0], [0.25, 0.5, -2], protoOptions)
    assert.deepEqual(protoClip, glClip)

    const glWorld = view.pixelToWorld([0, 0, 0], 128, 256, 0.5)
    const protoWorld = view.pixelToWorld([0, 0, 0], 128, 256, 0.5, protoOptions)
    assert.deepEqual(protoWorld, glWorld)

    const protoViewMatrix = new Array(16).fill(99)
    const protoProjMatrix = new Array(16).fill(88)
    const protoInvMatrix = new Array(16).fill(77)
    const protoViewPos = [9, 9, 9]
    const globals = Object.create({
        viewMatrix: protoViewMatrix,
        projectionMatrix: protoProjMatrix,
        inverseViewProjection: protoInvMatrix,
        viewPosition: protoViewPos
    })
    view.writeGlobals(globals, 'webgl2')
    assert.equal(Object.hasOwn(globals, 'viewMatrix'), true)
    assert.equal(Object.hasOwn(globals, 'projectionMatrix'), true)
    assert.equal(Object.hasOwn(globals, 'inverseViewProjection'), true)
    assert.equal(Object.hasOwn(globals, 'viewPosition'), true)
    assert.deepEqual(protoViewMatrix, new Array(16).fill(99))
    assert.deepEqual(protoProjMatrix, new Array(16).fill(88))
    assert.deepEqual(protoInvMatrix, new Array(16).fill(77))
    assert.deepEqual(protoViewPos, [9, 9, 9])
})

test('worldDirection retains inverse components below float32 range through normalization', () => {
    const parent = new Float64Array(mat4.create())
    parent[0] = -1e50
    const out = new Float32Array(3)
    worldDirection(out, parent, [1, 1e-50, 0])
    assert.deepEqual(out, new Float32Array([-Math.SQRT1_2, Math.SQRT1_2, 0]))
    worldDirection(out, parent, [1, 0, 0])
    assert.deepEqual([...out], [-1, 0, 0])
})

test('worldDirection normalizes an invertible parent even when its inverse exceeds float32', () => {
    const parent = mat4.create()
    const out = new Float32Array(3)
    for (const scale of [1e-40, -1e-40]) {
        parent[0] = scale
        worldDirection(out, parent, [1, 0, 0])
        assert.deepEqual([...out], [Math.sign(scale), 0, 0])
        worldDirection(out, parent, [0, 1, 0])
        assert.deepEqual([...out], [0, 1, 0])
    }
    parent[0] = 0
    assert.throws(() => worldDirection(out, parent, [1, 0, 0]), /Singular/)
    assert.deepEqual([...out], [0, 1, 0])
})

test('worldDirection handles extreme finite vectors without overflow/underflow and sceneCameras ignores inherited properties', () => {
    const halfScale = mat4.create()
    halfScale[0] = 0.5
    halfScale[5] = 0.5
    halfScale[10] = 0.5
    const largeOut = [0, 0, 0]
    worldDirection(largeOut, halfScale, [1e308, 0, 0])
    assert.deepEqual(largeOut, [1, 0, 0])

    const hugeScale = mat4.create()
    hugeScale[0] = 1e10
    hugeScale[5] = 1e10
    hugeScale[10] = 1e10
    const tinyOut = [0, 0, 0]
    worldDirection(tinyOut, hugeScale, [1e-320, 0, 0])
    assert.deepEqual(tinyOut, [1, 0, 0])

    const negScale = mat4.create()
    negScale[0] = -0.5
    const negOut = [0, 0, 0]
    worldDirection(negOut, negScale, [1e308, 0, 0])
    assert.deepEqual(negOut, [-1, 0, 0])

    const zeroOut = [4, 5, 6]
    assert.throws(() => worldDirection(zeroOut, mat4.create(), [0, 0, 0]), RangeError)
    assert.deepEqual(zeroOut, [4, 5, 6])

    const fakeCamera = { type: 'Call', name: 'camera' }
    const inheritedScene = Object.create({ args: [fakeCamera] })
    assert.deepEqual([...sceneCameras(inheritedScene)], [])

    const inheritedChild = Object.create(fakeCamera)
    assert.deepEqual([...sceneCameras({ args: [inheritedChild] })], [])

    const inheritedChain = Object.create({ type: 'Chain', chain: [fakeCamera] })
    assert.deepEqual([...sceneCameras({ args: [inheritedChain] })], [])

    assert.deepEqual([...sceneCameras({ args: [fakeCamera] })], [fakeCamera])
})

test('sceneCameras keeps source order through deep groups and shared cycles', () => {
    const first = { type: 'Call', name: 'camera', id: 'first' }
    const last = { type: 'Call', name: 'camera', id: 'last' }
    const inner = { type: 'Call', name: 'group', args: [first] }
    let outer = inner
    for (let i = 0; i < 20000; i++) outer = { type: 'Call', name: 'group', args: [outer] }
    inner.args.push(outer)
    assert.deepEqual([...sceneCameras({ args: [outer, inner, last] })], [first, last])
})

test('bindings and binding-specs ignore inherited properties and block prototype array mutations and unsafe vector channels', () => {
    const oscDesc = { type: 'Oscillator', oscType: 2, min: 0, max: 1, speed: 1, offset: 0, seed: 1 }

    // Inherited descriptor properties must not be hoisted by collectBindings
    const protoNode = Object.create({
        _position: [{ ...oscDesc }, 0, 0],
        threshold: { ...oscDesc },
        replication: { translation: [{ ...oscDesc }, 0, 0] }
    })
    const protoLight = Object.create({
        intensity: { ...oscDesc },
        _position: [{ ...oscDesc }, 0, 0],
        direction: [{ ...oscDesc }, 0, 0],
        color: [{ ...oscDesc }, 0, 0]
    })
    const protoMat = Object.create({
        baseColor: [{ ...oscDesc }, 0, 0],
        emission: { ...oscDesc },
        pbr: { metallic: { ...oscDesc } }
    })
    const protoSettings = Object.create({ ambient: { ...oscDesc }, background: [{ ...oscDesc }, 0, 0] })
    const protoFog = Object.create({ near: { ...oscDesc }, color: [{ ...oscDesc }, 0, 0] })
    assert.deepEqual(collectBindings({
        root: protoNode,
        lights: [protoLight],
        materials: { m0: protoMat },
        settings: protoSettings,
        fog: protoFog
    }), [])

    // applyBinding must not mutate inherited arrays on transform, light-vector, or vector paths
    const protoTransformArr = [0, 0, 0]
    const protoLightArr = [1, 1, 1]
    const protoVecArr = [0.2, 0.2, 0.2]
    const inheritedTransformTarget = Object.create({ _position: protoTransformArr })
    const inheritedLightTarget = Object.create({ _position: protoLightArr, color: protoVecArr })
    const inheritedVecTarget = Object.create({ baseColor: protoVecArr })
    const inheritedScalarTarget = Object.create({ intensity: 0 })

    evaluateBindings([
        { target: inheritedTransformTarget, channel: 'position', index: 0, kind: 'transform', descriptor: oscDesc },
        { target: inheritedLightTarget, channel: 'position', index: 0, kind: 'light-vector', descriptor: oscDesc },
        { target: inheritedLightTarget, channel: 'color', index: 0, kind: 'light-vector', descriptor: oscDesc },
        { target: inheritedVecTarget, channel: 'baseColor', index: 0, kind: 'vector', descriptor: oscDesc },
        { target: inheritedScalarTarget, channel: 'intensity', kind: 'scalar', descriptor: oscDesc },
        { target: { constructor: [0] }, channel: 'constructor', index: 0, kind: 'vector', descriptor: oscDesc },
        { target: { __proto__: [0] }, channel: '__proto__', index: 0, kind: 'light-vector', descriptor: oscDesc }
    ], 0.5)

    assert.deepEqual(protoTransformArr, [0, 0, 0])
    assert.deepEqual(protoLightArr, [1, 1, 1])
    assert.deepEqual(protoVecArr, [0.2, 0.2, 0.2])
    assert.equal(Object.hasOwn(inheritedScalarTarget, 'intensity'), false)

    // Descriptor type inherited from prototype must not trigger Midi/Audio evaluation
    const protoMidiDesc = Object.assign(Object.create({ type: 'Midi' }), {
        oscType: 2,
        min: 0,
        max: 1,
        speed: 1,
        offset: 0,
        seed: 1
    })
    const ownTarget = { _position: [0, 0, 0] }
    evaluateBindings([
        { target: ownTarget, channel: 'position', index: 0, kind: 'transform', descriptor: protoMidiDesc }
    ], 0.5, Object.create({ midi: { getPortState() { throw new Error('must not read inherited midi') } } }))
    assert.equal(ownTarget._position[0], 0.5)

    // validateEvaluatedSceneBindings must ignore inherited vector arrays too
    assert.doesNotThrow(() => validateEvaluatedSceneBindings(null, [
        { target: Object.create({ _position: [NaN, 0, 0] }), channel: 'position', index: 0, kind: 'transform', scope: 'n0' },
        { target: Object.create({ direction: [0, 0, 0] }), channel: 'direction', index: 0, kind: 'light-vector', scope: 'l0' },
        { target: Object.create({ baseColor: [-1, 0, 0] }), channel: 'baseColor', index: 0, kind: 'vector', nonNegative: true, scope: 'm0' }
    ]))
})
