import assert from 'node:assert/strict'
import test from 'node:test'

import { FogNode, computeFogDistance, applyFogLinear } from '../src/scene/fog.js'
import { SceneNode, isVectorLike } from '../src/scene/node.js'
import { CameraNode } from '../src/scene/camera.js'
import { LightNode } from '../src/scene/light.js'
import { sceneCameras } from '../src/scene/hierarchy.js'
import {
    ShaderDiagnostic,
    parseWebGPUCompilationMessages,
    toDiagnostic,
} from '../src/runtime/backends/diagnostics.js'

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
