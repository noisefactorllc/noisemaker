import test from 'node:test'
import assert from 'node:assert/strict'
import {
    ProgramCamera,
    commitProgramCamera,
    injectVertexClipGLSL,
    injectVertexClipWGSL,
} from '../src/scene/camera-contract.js'
import {
    scatterBox,
    scatterGrid,
    scatterMeshSurface,
    scatterPath,
    scatterRing,
    scatterSphere,
    scatterSpiral,
} from '../src/scene/scatter.js'
import {
    buildGeometryPathFrames,
    buildPathFrames,
    clipPathSegmentNear,
    samplePathAt,
} from '../src/scene/path-frame.js'

function withPrototypePollutionSync(proto, descriptors, fn) {
    const keys = Reflect.ownKeys(descriptors)
    const saved = []
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i]
        saved[i] = [key, Object.getOwnPropertyDescriptor(proto, key)]
    }
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i]
        const desc = descriptors[key]
        const isPropDesc = desc && typeof desc === 'object' && !ArrayBuffer.isView(desc) &&
            (Object.hasOwn(desc, 'get') || Object.hasOwn(desc, 'set') || Object.hasOwn(desc, 'value'))
        Object.defineProperty(proto, key, isPropDesc
            ? { configurable: true, ...desc }
            : { value: desc, writable: true, enumerable: false, configurable: true })
    }
    try {
        return fn()
    } finally {
        for (let i = saved.length - 1; i >= 0; i--) {
            const entry = saved[i]
            const key = entry[0]
            const prev = entry[1]
            if (prev === undefined) {
                delete proto[key]
            } else {
                Object.defineProperty(proto, key, prev)
            }
        }
    }
}

function makeHostileArray(lengthValue) {
    return new Proxy([], {
        get(target, prop, receiver) {
            if (prop === 'length') return lengthValue
            if (prop === '0') throw new Error(`unbounded loop accessed index 0 on length=${String(lengthValue)}`)
            return Reflect.get(target, prop, receiver)
        },
        getOwnPropertyDescriptor(target, prop) {
            if (prop === '0') throw new Error(`unbounded loop probed index 0 on length=${String(lengthValue)}`)
            return Reflect.getOwnPropertyDescriptor(target, prop)
        },
        has(target, prop) {
            if (prop === '0') throw new Error(`unbounded loop checked index 0 on length=${String(lengthValue)}`)
            return Reflect.has(target, prop)
        },
    })
}

test('camera-contract.js: injectVertexClipGLSL, injectVertexClipWGSL, and ProgramCamera survive Array.prototype pollution', () => {
    const glslSrc = '#version 300 es\nprecision highp float;\nvoid main() { gl_Position = nmClipFromGL(nmImageToClip(vec2(0.5))); }'
    const wgslSrc = '@vertex fn vs() -> @builtin(position) vec4<f32> { return nmClipFromGL(nmImageToClip(vec2<f32>(0.5))); }'
    let glslOut
    let wgslOut
    let cam
    withPrototypePollutionSync(Array.prototype, {
        push() { throw new Error('push poisoned') },
        join() { throw new Error('join poisoned') },
        splice() { throw new Error('splice poisoned') },
        [Symbol.iterator]() { throw new Error('Symbol.iterator poisoned') },
        0: { set() { throw new Error('0 setter poisoned') }, get() { return 999 } },
    }, () => {
        glslOut = injectVertexClipGLSL(glslSrc)
        wgslOut = injectVertexClipWGSL(wgslSrc)
        cam = new ProgramCamera({ pos: [1, 2, 3], fov: 50 })
        commitProgramCamera(cam, { target: [0, 1, 0] })
    })
    assert.ok(glslOut.includes('vec4 nmClipFromGL'))
    assert.ok(glslOut.includes('vec4 nmImageToClip'))
    assert.ok(wgslOut.includes('fn nmClipFromGL'))
    assert.ok(wgslOut.includes('fn nmImageToClip'))
    assert.deepEqual(cam.pos, [1, 2, 3])
    assert.deepEqual(cam.target, [0, 1, 0])
    assert.equal(cam.fov, 50)
})

test('scatter.js: bounds hostile points Proxy lengths and survives Array.prototype pollution across grid, box, ring, spiral, sphere, path, and mesh scatter', () => {
    for (const badLen of [Infinity, 0x100000000, Number.NaN, -1]) {
        assert.throws(() => scatterPath({ count: 2, points: makeHostileArray(badLen) }), RangeError)
    }
    const diagnostics = []
    let grid
    let box
    let ring
    let spiral
    let sphere
    let pathRes
    let meshRes
    let degenMesh
    withPrototypePollutionSync(Array.prototype, {
        push() { throw new Error('push poisoned') },
        reverse() { throw new Error('reverse poisoned') },
        map() { throw new Error('map poisoned') },
        indexOf() { throw new Error('indexOf poisoned') },
        [Symbol.iterator]() { throw new Error('Symbol.iterator poisoned') },
        0: { set() { throw new Error('0 setter poisoned') }, get() { return 999 } },
    }, () => {
        grid = scatterGrid({ count: 6, extent: [2, 3, 1] })
        box = scatterBox({ count: 2, extent: [2, 2, 2] })
        ring = scatterRing({ count: 4, radius: 2 })
        spiral = scatterSpiral({ count: 4, turns: 2, pitch: 0.5 })
        sphere = scatterSphere({ count: 2, radius: 1.5 })
        pathRes = scatterPath({ count: 3, points: [[0, 0, 0], [1, 0, 0], [1, 1, 0]] })
        meshRes = scatterMeshSurface({
            count: 2,
            positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
        })
        degenMesh = scatterMeshSurface({
            count: 2,
            positions: [0, 0, 0, 0, 0, 0, 0, 0, 0],
            diagnostics,
        })
    })
    assert.equal(grid.length, 6)
    assert.equal(box.length, 2)
    assert.equal(ring.length, 4)
    assert.equal(spiral.length, 4)
    assert.equal(sphere.length, 2)
    assert.equal(pathRes.length, 3)
    assert.equal(meshRes.length, 2)
    assert.equal(degenMesh.length, 0)
    assert.equal(diagnostics.length, 1)
})

test('path-frame.js: buildPathFrames, buildGeometryPathFrames, samplePathAt, and clipPathSegmentNear survive Array.prototype pollution', () => {
    let closedPath
    let geomFrames
    let sample
    let clipped
    withPrototypePollutionSync(Array.prototype, {
        push() { throw new Error('push poisoned') },
        pop() { throw new Error('pop poisoned') },
        map() { throw new Error('map poisoned') },
        every() { throw new Error('every poisoned') },
        at() { throw new Error('at poisoned') },
        [Symbol.iterator]() { throw new Error('Symbol.iterator poisoned') },
        0: { set() { throw new Error('0 setter poisoned') }, get() { return 999 } },
    }, () => {
        const pts = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]]
        closedPath = buildPathFrames(pts, { closed: true, twist: 0.25 })
        geomFrames = buildGeometryPathFrames(pts, { closed: false })
        sample = samplePathAt(closedPath, 0.35)
        clipped = clipPathSegmentNear([0, 0, 0], [0, 0, -4], 1)
    })
    assert.equal(closedPath.knots.length, 5)
    assert.equal(geomFrames.length, 4)
    assert.ok(sample.position instanceof Float32Array)
    assert.ok(Array.isArray(clipped) && clipped.length === 2)
})
