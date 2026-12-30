import assert from 'node:assert/strict'
import test from 'node:test'
import { parseGLB, parseGLTF } from '../src/geometry/gltf-loader.js'
import { unchargedBytes } from '../src/renderer/point-view.js'
import { injectVertexClipGLSL, ProgramCamera } from '../src/scene/camera-contract.js'
import { readTrailPoints, readTrailStroke, stepTrail } from '../src/scene/trail.js'

function withArrayPrototypePollution(keys, fn) {
    const saved = []
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i]
        saved[i] = [key, Object.getOwnPropertyDescriptor(Array.prototype, key)]
    }
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i]
        const isIndex = typeof key === 'string' && /^\d+$/.test(key)
        Object.defineProperty(Array.prototype, key, isIndex
            ? {
                __proto__: null,
                configurable: true,
                get() { throw new Error(`poisoned Array.prototype[${key}] get`) },
                set() { throw new Error(`poisoned Array.prototype[${key}] set`) },
            }
            : {
                __proto__: null,
                configurable: true,
                writable: true,
                value() { throw new Error(`poisoned Array.prototype.${String(key)}`) },
            })
    }
    try {
        return fn()
    } finally {
        for (let i = saved.length - 1; i >= 0; i--) {
            const key = saved[i][0]
            const desc = saved[i][1]
            if (desc) Object.defineProperty(Array.prototype, key, Object.assign(Object.create(null), desc))
            else delete Array.prototype[key]
        }
    }
}

function withObjectPrototypeGetPollution(fn) {
    const prev = Object.getOwnPropertyDescriptor(Object.prototype, 'get')
    Object.defineProperty(Object.prototype, 'get', {
        __proto__: null,
        configurable: true,
        writable: true,
        value() { return undefined },
    })
    try {
        return fn()
    } finally {
        if (prev) Object.defineProperty(Object.prototype, 'get', Object.assign(Object.create(null), prev))
        else delete Object.prototype.get
    }
}

test('camera-contract.js ProgramCamera and injectVertexClipGLSL survive Object.prototype.get descriptor pollution', () => {
    let injected = ''
    let fov = 0
    withObjectPrototypeGetPollution(() => {
        withArrayPrototypePollution([Symbol.iterator, 'push', 'pop', 'join', 'map', 'filter', '0', '1'], () => {
            const cam = new ProgramCamera({ fov: 45 })
            cam.set({ near: 0.25 })
            fov = cam.fov
            injected = injectVertexClipGLSL('#version 300 es\nvoid main(){ gl_Position = nmClipFromGL(vec4(0.0)); }')
        })
    })
    assert.equal(fov, 45)
    assert.ok(injected.includes('vec4 nmClipFromGL'))
})

test('point-view.js unchargedBytes survives Object.prototype.get and Array.prototype pollution', () => {
    const pipeline = {
        backend: {
            textures: new Map([
                ['t0', { width: 4, height: 4, format: 'rgba8', handle: { id: 1 } }],
            ]),
        },
        graph: { textures: new Map() },
    }
    const budget = {
        entries() { return [{ handle: { id: 2 } }] },
    }
    let bytes = -1
    withObjectPrototypeGetPollution(() => {
        withArrayPrototypePollution([Symbol.iterator, 'push', 'pop', 'map', 'filter', '0', '1'], () => {
            bytes = unchargedBytes(pipeline, budget)
        })
    })
    assert.ok(bytes >= 0)
})

test('trail.js stepTrail, readTrailPoints, and readTrailStroke survive Array.from and Array.prototype map/some/iterator pollution', () => {
    const store = new Map()
    const origFrom = Array.from
    let points
    let stroke
    try {
        Array.from = () => { throw new Error('poisoned Array.from') }
        withArrayPrototypePollution([Symbol.iterator, 'map', 'some', 'filter', 'push', 'pop', '0', '1'], () => {
            stepTrail(store, 't1', [0, 0, 0], { maxSamples: 8, lifetime: 2 })
            stepTrail(store, 't1', [1, 0, 0], { maxSamples: 8, lifetime: 2 })
            stepTrail(store, 't1', [2, 1, 0], { maxSamples: 8, lifetime: 2 })
            // Trigger extreme-scale arc-length validation path in stepTrail (was Array.from).
            stepTrail(store, 't1', [2 + 1e-10, 1, 0], { maxSamples: 8, lifetime: 2 })
            points = readTrailPoints(store, 't1')
            stroke = readTrailStroke(store, 't1')
        })
    } finally {
        Array.from = origFrom
    }
    assert.equal(points.length, 4)
    assert.equal(stroke.length, 4)
    assert.equal(stroke[0].tangent.length, 3)
})

test('gltf-loader.js parseGLTF and parseGLB survive Object.prototype.get descriptor and TypedArray.prototype.slice pollution', () => {
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])
    const bin = new Uint8Array(positions.buffer)
    const gltf = {
        asset: { version: '2.0' },
        buffers: [{ byteLength: bin.byteLength }],
        bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: bin.byteLength }],
        accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    }

    // Build minimal GLB container.
    const jsonBytes = new TextEncoder().encode(JSON.stringify(gltf))
    const jsonPad = (4 - (jsonBytes.byteLength % 4)) % 4
    const jsonLen = jsonBytes.byteLength + jsonPad
    const binPad = (4 - (bin.byteLength % 4)) % 4
    const binLen = bin.byteLength + binPad
    const total = 12 + 8 + jsonLen + 8 + binLen
    const glb = new ArrayBuffer(total)
    const view = new DataView(glb)
    const bytes = new Uint8Array(glb)
    view.setUint32(0, 0x46546C67, true)
    view.setUint32(4, 2, true)
    view.setUint32(8, total, true)
    view.setUint32(12, jsonLen, true)
    view.setUint32(16, 0x4E4F534A, true)
    bytes.set(jsonBytes, 20)
    for (let i = 0; i < jsonPad; i++) bytes[20 + jsonBytes.byteLength + i] = 0x20
    const binChunkOff = 20 + jsonLen
    view.setUint32(binChunkOff, binLen, true)
    view.setUint32(binChunkOff + 4, 0x004E4942, true)
    bytes.set(bin, binChunkOff + 8)

    const typedProto = Object.getPrototypeOf(Uint8Array.prototype)
    const prevSlice = Object.getOwnPropertyDescriptor(typedProto, 'slice')
    let meshCount = 0
    let glbMeshCount = 0
    try {
        Object.defineProperty(typedProto, 'slice', {
            __proto__: null,
            configurable: true,
            writable: true,
            value() { throw new Error('poisoned TypedArray.prototype.slice') },
        })
        withObjectPrototypeGetPollution(() => {
            withArrayPrototypePollution([Symbol.iterator, 'push', 'pop', 'map', 'filter', '0', '1'], () => {
                meshCount = parseGLTF(gltf, [bin]).toGeometries().length
                glbMeshCount = parseGLB(bytes).toGeometries().length
            })
        })
    } finally {
        if (prevSlice) Object.defineProperty(typedProto, 'slice', Object.assign(Object.create(null), prevSlice))
    }

    assert.equal(meshCount, 1)
    assert.equal(glbMeshCount, 1)
})
