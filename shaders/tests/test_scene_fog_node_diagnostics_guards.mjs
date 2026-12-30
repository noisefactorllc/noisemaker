import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

import { FogNode, FOG_MODE_CODE, FOG_DISTANCE_CODE, computeFogDistance, computeFogWeight, applyFogLinear } from '../src/scene/fog.js'
import { SceneNode, isVectorLike } from '../src/scene/node.js'
import { CameraNode } from '../src/scene/camera.js'
import { LightNode } from '../src/scene/light.js'
import { sceneCameras } from '../src/scene/hierarchy.js'
import {
    ShaderDiagnostic,
    parseWebGPUCompilationMessages,
    toDiagnostic,
} from '../src/runtime/backends/diagnostics.js'

test('fog ignores foreign DataView fields and honors the true extent of typed vectors', () => {
    const view = runInNewContext('new DataView(new ArrayBuffer(8))')
    Object.assign(view, { length: 3, 0: 3, 1: 4, 2: 0 })
    assert.equal(computeFogDistance(view), 0)
    assert.deepEqual(new FogNode({ color: view }).color, [0, 0, 0])
    assert.deepEqual(applyFogLinear(view, [0, 0, 0], 0), [0, 0, 0])
    const xyz = runInNewContext('new Float32Array([3, 4, 0])')
    Object.defineProperty(xyz, 'length', { get() { throw new Error('shadow length') } })
    assert.equal(computeFogDistance(xyz), 5)
    assert.deepEqual(new FogNode({ color: xyz }).color, [3, 4, 0])
    assert.deepEqual(applyFogLinear(xyz, null, 0), [3, 4, 0])
})

test('fog reads descriptor type once and checks ownership at each component read', () => {
    let reads = 0
    const near = { get type() { reads++; return 'Audio' } }
    assert.equal(new FogNode({ near }).near, near)
    assert.equal(reads, 1)
    const xyz = [3, 4, 0]
    Object.setPrototypeOf(xyz, { 1: 4 })
    Object.defineProperty(xyz, 0, { get() { delete xyz[1]; return 3 } })
    assert.equal(computeFogDistance(xyz), 0)
})

test('exponential fog defaults to the node density and honors explicit zero', () => {
    for (const mode of ['exp', 'exp2']) {
        const expected = computeFogWeight(100, new FogNode({ mode }))
        assert.equal(computeFogWeight(100, { mode }), expected)
        assert.equal(computeFogWeight(100, { mode, density: undefined }), expected)
        assert.equal(computeFogWeight(100, { mode, density: 0 }), 0)
    }
})

test('default fog mode interpolates like linear at nonpositive distances', () => {
    const params = { near: -2, far: 2 }
    assert.equal(computeFogWeight(0, params), 0.5)
    assert.equal(computeFogWeight(-1, params), 0.25)
    assert.equal(computeFogWeight(-1, { ...params, mode: 'exp' }), 0)
})

test('radial fog stays opaque when the finite view coordinates overflow the distance', () => {
    const d = computeFogDistance([Number.MAX_VALUE, 0, -Number.MAX_VALUE])
    assert.equal(d, Number.MAX_VALUE)
    assert.equal(computeFogWeight(d, { mode: 'linear', near: 1, far: 10 }), 1)
    assert.equal(computeFogWeight(d, { mode: 'exp', density: 0.5 }), 1)
})

test('fog helpers reject string inputs, Symbol/null-prototype components, and null/short colors', () => {
    assert.equal(computeFogDistance('123'), 0)
    assert.equal(computeFogDistance([Symbol('x'), 0, 0]), 0)
    assert.equal(computeFogDistance([Object.create(null), 0, 0]), 0)
    assert.equal(computeFogDistance([3, 4, 0]), 5)

    assert.deepEqual(applyFogLinear(null, [1, 1, 1], 0.5), [0.5, 0.5, 0.5])
    assert.deepEqual(applyFogLinear([1, 0], [0, 1, 0], 0.5), [0.5, 0.5, 0])
    assert.deepEqual(applyFogLinear([1, 0, 0], [0, 0, 1], 0.5), [0.5, 0, 0.5])

    const fromTyped = new FogNode({ color: new Float32Array([0.25, 0.5, 0.75]) })
    assert.deepEqual(fromTyped.color, [0.25, 0.5, 0.75])
    const fromArrayOpts = new FogNode([])
    assert.equal(fromArrayOpts.mode, 'linear')
})

test('SceneNode, CameraNode, and LightNode reject BigInt64/BigUint64 views and short constructor vectors', () => {
    assert.equal(isVectorLike(new BigInt64Array([1n, 2n, 3n])), false)
    assert.equal(isVectorLike(new BigUint64Array([1n, 2n, 3n])), false)
    assert.equal(isVectorLike(new Float32Array([1, 2, 3])), true)

    const shortNode = new SceneNode({ position: [1, 2], rotation: [10], scale: [2, 2] })
    assert.deepEqual(shortNode.position, [0, 0, 0])
    assert.deepEqual(shortNode.rotation, [0, 0, 0])
    assert.deepEqual(shortNode.scale, [1, 1, 1])
    assert.ok(Array.from(shortNode.getWorldMatrix()).every(Number.isFinite))

    const bigIntNode = new SceneNode({ position: new BigInt64Array([1n, 2n, 3n]) })
    assert.deepEqual(bigIntNode.position, [0, 0, 0])
    assert.doesNotThrow(() => bigIntNode.translate(1, 2, 3))
    assert.deepEqual(bigIntNode.position, [1, 2, 3])
    assert.throws(() => { bigIntNode.position = new BigInt64Array([1n, 2n, 3n]) }, TypeError)

    const shortCam = new CameraNode({ target: [1, 2], up: [0, 1] })
    assert.deepEqual(shortCam.target, [0, 0, 0])
    assert.deepEqual(shortCam.up, [0, 1, 0])

    const shortLight = new LightNode({ color: [1, 0], direction: [0, -1] })
    assert.deepEqual(shortLight.color, [1, 1, 1])
    assert.deepEqual(shortLight.direction, [0, -1, 0])
})

test('sceneCameras handles non-array args and cyclic group trees safely', () => {
    assert.deepEqual([...sceneCameras(null)], [])
    assert.deepEqual([...sceneCameras({ args: 123 })], [])
    assert.deepEqual([...sceneCameras({ args: 'abc' })], [])

    const cam = { type: 'Call', name: 'camera' }
    const group = { type: 'Call', name: 'group', args: [cam] }
    group.args.push(group)
    assert.deepEqual([...sceneCameras({ args: [group] })], [cam])
})

test('backend diagnostics reject array spec, filter non-finite line/col, and tolerate throwing error.message', () => {
    const arrSpec = Object.assign([], { detail: 'from-array', backend: 'webgpu' })
    const diagFromArr = new ShaderDiagnostic(arrSpec)
    assert.equal(diagFromArr.detail, '')
    assert.equal(diagFromArr.backend, undefined)

    const parsed = parseWebGPUCompilationMessages([
        { type: 'error', lineNum: NaN, linePos: Infinity, message: 'bad' },
        { type: 'warning', lineNum: 12, linePos: 4, message: 'ok' },
    ])
    assert.equal(parsed[0].line, undefined)
    assert.equal(parsed[0].column, undefined)
    assert.equal(parsed[1].line, 12)
    assert.equal(parsed[1].column, 4)

    const toxic = {
        get message() { throw new Error('boom') },
        toString() { return 'fallback-text' },
    }
    const diag = toDiagnostic(toxic, { backend: 'webgpu', stage: 'compile' })
    assert.ok(diag instanceof ShaderDiagnostic)
    assert.equal(diag.detail, 'fallback-text')
})

test('FogNode requires own type for descriptors and fog code maps use null prototypes (GAP-751)', () => {
    assert.equal(Object.getPrototypeOf(FOG_MODE_CODE), null)
    assert.equal(Object.getPrototypeOf(FOG_DISTANCE_CODE), null)
    for (const key of ['toString', 'constructor', '__proto__']) {
        assert.equal(FOG_MODE_CODE[key], undefined)
        assert.equal(FOG_DISTANCE_CODE[key], undefined)
    }

    const inheritedOsc = Object.create({ type: 'Oscillator', oscType: 0 })
    const inheritedSig = Object.create({ type: 'SceneSignal' })
    const fromInherited = new FogNode({
        color: [inheritedOsc, 0.2, 0.3],
        near: inheritedSig,
        far: inheritedOsc,
        density: inheritedOsc,
    })
    assert.deepEqual(fromInherited.color, [0, 0.2, 0.3])
    assert.equal(fromInherited.near, 0)
    assert.equal(fromInherited.far, 100)
    assert.equal(fromInherited.density, 0.01)

    const ownOsc = { type: 'Oscillator', oscType: 0 }
    const ownSig = { type: 'SceneSignal' }
    const fromOwn = new FogNode({
        color: [ownOsc, 0.2, 0.3],
        near: ownSig,
        far: ownOsc,
        density: ownOsc,
    })
    assert.equal(fromOwn.color[0], ownOsc)
    assert.equal(fromOwn.near, ownSig)
    assert.equal(fromOwn.far, ownOsc)
    assert.equal(fromOwn.density, ownOsc)
})

test('GAP-800: FogNode constructor requires own option properties', () => {
    const proto = {
        mode: 'exp2',
        distance: 'plane',
        color: [0.2, 0.4, 0.6],
        near: 99,
        far: 199,
        density: 0.75,
    }
    const inherited = new FogNode(Object.create(proto))
    assert.equal(inherited.mode, 'linear')
    assert.equal(inherited.distance, 'radial')
    assert.deepEqual(inherited.color, [0, 0, 0])
    assert.equal(inherited.near, 0)
    assert.equal(inherited.far, 100)
    assert.equal(inherited.density, 0.01)

    const own = new FogNode({
        mode: 'exp',
        distance: 'plane',
        color: [0.1, 0.3, 0.5],
        near: 12,
        far: 80,
        density: 0.25,
    })
    assert.equal(own.mode, 'exp')
    assert.equal(own.distance, 'plane')
    assert.deepEqual(own.color, [0.1, 0.3, 0.5])
    assert.equal(own.near, 12)
    assert.equal(own.far, 80)
    assert.equal(own.density, 0.25)

    const ownUndef = new FogNode(Object.assign(Object.create(proto), {
        mode: undefined,
        distance: undefined,
        color: undefined,
        near: undefined,
        far: undefined,
        density: undefined,
    }))
    assert.equal(ownUndef.mode, 'linear')
    assert.equal(ownUndef.distance, 'radial')
    assert.deepEqual(ownUndef.color, [0, 0, 0])
    assert.equal(ownUndef.near, 0)
    assert.equal(ownUndef.far, 100)
    assert.equal(ownUndef.density, 0.01)
})
