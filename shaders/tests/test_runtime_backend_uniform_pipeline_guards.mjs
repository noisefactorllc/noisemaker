import test from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'

import { Backend } from '../src/runtime/backend.js'
import { WebGL2Backend } from '../src/runtime/backends/webgl2.js'
import { WebGPUBackend } from '../src/runtime/backends/webgpu.js'
import { expand } from '../src/runtime/expander.js'
import { registerEffect, unregisterEffect } from '../src/runtime/registry.js'
import { Effect } from '../src/runtime/effect.js'
import { assertCubemapSupported, sceneHistoryWriters } from '../src/runtime/pipeline.js'

function detachBuffer(buffer) {
    if (typeof buffer.transfer === 'function') {
        buffer.transfer()
        return
    }
    structuredClone(buffer, { transfer: [buffer] })
}

function makeWebGL2Backend() {
    return new WebGL2Backend({ canvas: null })
}

function makeWebGPUBackend() {
    return new WebGPUBackend({})
}

test('WebGL2 uploads float uniform arrays from another realm without scalar coercion', () => {
    const webgl = makeWebGL2Backend()
    const calls = []
    const gl = {
        FLOAT: 1,
        uniform1f: (loc, value) => calls.push(['scalar', loc, value]),
        uniform1fv: (loc, value) => calls.push(['array', loc, value]),
    }
    const foreign = runInNewContext('new Float32Array([3, 5])')
    const uniform = { type: gl.FLOAT, location: 7 }
    webgl._setUniform(gl, uniform, foreign)
    webgl._setUniform(gl, uniform, 3)
    assert.deepEqual(calls, [['array', 7, foreign], ['scalar', 7, 3]])
})

test('uniform vectors classify foreign numeric arrays like local ones in both backends', () => {
    const [data, signed, unsigned, numeric] = runInNewContext(`[
        new DataView(new ArrayBuffer(16)),
        new BigInt64Array([1n, 2n, 3n]),
        new BigUint64Array([1n, 2n, 3n]),
        new Float32Array([1, 2, 3])
    ]`)
    const webgl = makeWebGL2Backend()
    const webgpu = makeWebGPUBackend()
    const gl = {
        FLOAT_VEC3: 1,
        uniform3fv: (_, values) => { gl.values = Array.from(values) },
    }
    const uniform = { type: gl.FLOAT_VEC3, location: 1 }
    for (const view of [data, signed, unsigned]) {
        webgl._setUniform(gl, uniform, view, true)
        assert.ok(gl.values.every(Number.isNaN))
        assert.equal(webgl._isUniformArray(view), false)
        assert.equal(webgpu._isUniformArray(view), false)
    }
    assert.equal(webgl._isUniformArray(numeric), true)
    assert.equal(webgpu._isUniformArray(numeric), true)
    webgl._setUniform(gl, uniform, numeric, true)
    assert.deepEqual(gl.values, [1, 2, 3])
    webgl._setUniform(gl, uniform, numeric, false)
    assert.ok(gl.values.every(Number.isNaN))
})

test('Backend._isUniformArray rejects detached buffers and _writeByteUniforms tolerates Symbol entry.type', () => {
    const backend = new Backend(null)
    backend._resolveUniformAlias = (name, uniforms) => uniforms[name]

    const detached = new Float32Array([1, 2, 3, 4])
    detachBuffer(detached.buffer)
    assert.equal(backend._isUniformArray(detached), false)

    const buf = new ArrayBuffer(16)
    const view = new DataView(buf)
    assert.doesNotThrow(() => {
        backend._writeByteUniforms(view, { gain: 3.5 }, [
            { name: 'gain', offset: 0, size: 4, type: Symbol('bad-type') },
        ])
    })
    assert.equal(view.getFloat32(0, true), 3.5)
})

test('WebGL2 and WebGPU _resolveUniformAlias read getters once, reject sparse/detached resolution, and honor includeChannelCount', () => {
    for (const backend of [makeWebGL2Backend(), makeWebGPUBackend()]) {
        let directReads = 0
        const directUniforms = {
            get gain() {
                directReads += 1
                return directReads === 1 ? 2.5 : undefined
            },
        }
        assert.equal(backend._resolveUniformAlias('gain', directUniforms), 2.5)
        assert.equal(directReads, 1)

        let resReads = 0
        const resUniforms = {
            get resolution() {
                resReads += 1
                return resReads === 1 ? [640, 480] : null
            },
        }
        assert.equal(backend._resolveUniformAlias('width', resUniforms), 640)
        assert.equal(resReads, 1)

        const detachedRes = new Float32Array([800, 600])
        detachBuffer(detachedRes.buffer)
        assert.equal(backend._resolveUniformAlias('width', { resolution: detachedRes }), undefined)

        const sparseRes = new Array(2)
        sparseRes[1] = 480
        const prev0 = Object.getOwnPropertyDescriptor(Array.prototype, '0')
        Object.defineProperty(Array.prototype, '0', { value: 999, configurable: true, writable: true })
        try {
            assert.equal(backend._resolveUniformAlias('width', { resolution: sparseRes }), undefined)
            assert.equal(backend._resolveUniformAlias('height', { resolution: sparseRes }), 480)
        } finally {
            if (prev0) Object.defineProperty(Array.prototype, '0', prev0)
            else delete Array.prototype[0]
        }

        assert.equal(backend._resolveUniformAlias('channelCount', {}, { includeChannelCount: true }), 4.0)
        assert.equal(backend._resolveUniformAlias('channelCount', {}), undefined)
    }
})

test('WebGL2 and WebGPU packUniformsWithLayout guard sparse layout/vector holes and read slot/components/name once', () => {
    const prev0 = Object.getOwnPropertyDescriptor(Array.prototype, '0')
    const prev1 = Object.getOwnPropertyDescriptor(Array.prototype, '1')

    for (const backend of [makeWebGL2Backend(), makeWebGPUBackend()]) {
        let slotReads = 0
        let compReads = 0
        let nameReads = 0
        const entry = {
            get slot() {
                slotReads += 1
                return slotReads === 1 ? 0 : 99
            },
            get components() {
                compReads += 1
                return compReads === 1 ? 'xyz' : 'x'
            },
            get name() {
                nameReads += 1
                return nameReads === 1 ? 'vec' : 'missing'
            },
        }
        const sparseLayout = new Array(2)
        sparseLayout[1] = entry
        const sparseVec = new Array(3)
        sparseVec[0] = 5.0
        sparseVec[2] = 9.0

        Object.defineProperty(Array.prototype, '0', {
            value: { name: 'polluted', slot: 4, components: 'x' },
            configurable: true,
            writable: true,
        })
        Object.defineProperty(Array.prototype, '1', {
            value: 777.0,
            configurable: true,
            writable: true,
        })
        let bytes
        try {
            bytes = backend.packUniformsWithLayout({ vec: sparseVec, polluted: 123.0 }, sparseLayout)
        } finally {
            if (prev0) Object.defineProperty(Array.prototype, '0', prev0)
            else delete Array.prototype[0]
            if (prev1) Object.defineProperty(Array.prototype, '1', prev1)
            else delete Array.prototype[1]
        }

        assert.equal(bytes.byteLength, 16)
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
        assert.equal(view.getFloat32(0, true), 5.0)
        assert.equal(view.getFloat32(4, true), 0.0)
        assert.equal(view.getFloat32(8, true), 9.0)
        assert.equal(slotReads, 1)
        assert.equal(compReads, 1)
        assert.equal(nameReads, 1)

        let entryReads = 0
        const getterLayout = Object.defineProperty([], 0, {
            enumerable: true,
            configurable: true,
            get() {
                entryReads += 1
                return entryReads === 1 ? { slot: 0, components: 'x', name: 'gain' } : undefined
            },
        })
        const getterBytes = backend.packUniformsWithLayout({ gain: 2.0 }, getterLayout)
        assert.equal(entryReads, 1)
        assert.equal(new DataView(getterBytes.buffer, getterBytes.byteOffset, getterBytes.byteLength).getFloat32(0, true), 2.0)
    }
})

test('expander vec3 and int uniform ranges require own min/max and read vec3 bound getters once', () => {
    const effectId = 'test.vec3_range_single_read'
    let min0Reads = 0
    const minBound = [0, 0, 0]
    Object.defineProperty(minBound, 0, {
        enumerable: true,
        configurable: true,
        get() {
            min0Reads += 1
            return min0Reads === 1 ? -2 : Number.NaN
        },
    })
    const inheritedVec3Spec = Object.assign(
        Object.create({ min: [0, 0, 0], max: [10, 10, 10] }),
        { type: 'vec3', default: [1, 1, 1], uniform: 'uInhVec' }
    )
    const inheritedIntSpec = Object.assign(
        Object.create({ min: 7, max: 9 }),
        { type: 'int', default: 1, uniform: 'uInhInt' }
    )
    const inheritedChoiceIntSpec = Object.assign(
        Object.create({ min: 0, max: 5 }),
        { type: 'int', choices: { a: 0, b: 1 }, default: 0, uniform: 'uInhChoiceInt' }
    )
    const effect = new Effect({
        name: 'Vec3RangeSingleRead',
        namespace: 'test',
        func: 'vec3_range_single_read',
        globals: {
            ownVec: { type: 'vec3', default: [0, 0, 0], min: minBound, max: [2, 3, 4], uniform: 'uOwnVec' },
            inhVec: inheritedVec3Spec,
            inhInt: inheritedIntSpec,
            inhChoiceInt: inheritedChoiceIntSpec,
        },
        passes: [{ program: 'main', inputs: {}, outputs: { fragColor: 'outputTex' } }],
        shaders: { main: { glsl: 'void main() {}' } },
    })

    registerEffect(effectId, effect)
    try {
        const expanded = expand({
            plans: [{
                chain: [{ temp: 0, op: effectId, args: {} }],
                final: 0,
                write: { kind: 'output', name: 'o0' },
            }],
            render: { kind: 'output', name: 'o0' },
        })
        assert.equal(expanded.errors.length, 0)
        const specs = expanded.passes[0].uniformSpecs
        assert.deepEqual(specs.uOwnVec, { type: 'vec3', min: [-2, 0, 0], max: [2, 3, 4] })
        assert.equal(min0Reads, 1)
        assert.equal(specs.uInhVec, undefined)
        assert.deepEqual(specs.uInhInt, { type: 'int', min: 0, max: 100 })
        assert.equal(specs.uInhChoiceInt.min, undefined)
        assert.equal(specs.uInhChoiceInt.max, undefined)
    } finally {
        unregisterEffect(effectId)
    }
})

test('pipeline sceneHistoryWriters and assertCubemapSupported ignore sparse holes and inherited properties', () => {
    const prev0 = Object.getOwnPropertyDescriptor(Array.prototype, '0')
    const sparseDraws = new Array(2)
    sparseDraws[1] = {
        ir: {
            materials: {
                m0: Object.create({ previousFrame: true, albedoSurface: 'o0' }),
                m1: { previousFrame: true, albedoSurface: 'o1' },
            },
        },
    }
    let repeatReads = 0
    const pass = {
        outputs: { fragColor: 'global_o1' },
        get repeat() {
            repeatReads += 1
            return repeatReads === 1 ? 2 : -1
        },
    }
    const sparsePasses = new Array(2)
    sparsePasses[1] = pass

    Object.defineProperty(Array.prototype, '0', {
        value: {
            ir: { environment: { previousFrame: true, surface: 'o2' } },
            outputs: { fragColor: 'global_o1' },
        },
        configurable: true,
        writable: true,
    })
    let history
    try {
        history = sceneHistoryWriters(sparseDraws, sparsePasses)
    } finally {
        if (prev0) Object.defineProperty(Array.prototype, '0', prev0)
        else delete Array.prototype[0]
    }
    assert.equal(history.size, 1)
    assert.equal(history.get('o1').remaining, 2)
    assert.equal(repeatReads, 1)

    const inheritedGraph = Object.create({ sceneDraws: [{}, {}] })
    assert.doesNotThrow(() => assertCubemapSupported(inheritedGraph))
    assert.doesNotThrow(() => assertCubemapSupported({ sceneDraws: { length: 2 } }))
    Object.defineProperty(Array.prototype, '0', {
        value: { ir: {} },
        configurable: true,
        writable: true,
    })
    try {
        assert.doesNotThrow(() => assertCubemapSupported({ sceneDraws: sparseDraws }))
    } finally {
        if (prev0) Object.defineProperty(Array.prototype, '0', prev0)
        else delete Array.prototype[0]
    }
    assert.throws(() => assertCubemapSupported({ sceneDraws: [{}, {}] }), /multiple scenes/i)
})
