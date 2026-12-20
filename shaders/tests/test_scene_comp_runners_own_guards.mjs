import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url))
const EXPORTS_URL = pathToFileURL(path.join(TESTS_DIR, 'run_scene_composition_exports.mjs')).href
const PLAYWRIGHT_URL = pathToFileURL(path.join(TESTS_DIR, 'run_scene_composition_playwright.mjs')).href
const RESOURCES_URL = pathToFileURL(path.join(TESTS_DIR, 'run_scene_composition_resources.mjs')).href

function withProtoPolluted(props, fn) {
    const saved = new Map()
    for (const [key, val] of Object.entries(props)) {
        if (Object.hasOwn(Object.prototype, key)) {
            saved.set(key, Object.getOwnPropertyDescriptor(Object.prototype, key))
        }
        Object.defineProperty(Object.prototype, key, {
            value: val,
            writable: true,
            configurable: true,
            enumerable: false,
        })
    }
    try {
        return fn()
    } finally {
        for (const key of Object.keys(props)) {
            if (saved.has(key)) {
                Object.defineProperty(Object.prototype, key, saved.get(key))
            } else {
                delete Object.prototype[key]
            }
        }
    }
}

const CUBE_FACES = [
    { forward: [1, 0, 0], up: [0, 1, 0] },
    { forward: [-1, 0, 0], up: [0, 1, 0] },
    { forward: [0, 1, 0], up: [0, 0, -1] },
    { forward: [0, -1, 0], up: [0, 0, 1] },
    { forward: [0, 0, 1], up: [0, 1, 0] },
    { forward: [0, 0, -1], up: [0, 1, 0] },
]

function faceRight(fi) {
    const { forward, up } = CUBE_FACES[fi]
    return [
        forward[1] * up[2] - forward[2] * up[1],
        forward[2] * up[0] - forward[0] * up[2],
        forward[0] * up[1] - forward[1] * up[0],
    ]
}

function makeMatchingCubemapFaces(markers, size = 64) {
    const faces = Array.from({ length: 6 }, () => new Uint8Array(size * size * 4))
    const dot = (v, w) => v[0] * w[0] + v[1] * w[1] + v[2] * w[2]
    const pixel = (c) => Math.max(0, Math.min(size - 1, Math.floor((1 + c / 2) * (size / 2))))
    for (const { delta, color } of markers) {
        for (let fi = 0; fi < CUBE_FACES.length; fi++) {
            const { forward, up } = CUBE_FACES[fi]
            if (dot(delta, forward) !== 2) continue
            const x = pixel(dot(delta, faceRight(fi)))
            const y = pixel(dot(delta, up))
            const offset = (y * size + x) * 4
            for (let k = 0; k < 3; k++) {
                faces[fi][offset + k] = Math.round(255 * Math.pow(color[k] / (1 + color[k]), 1 / 2.2))
            }
            faces[fi][offset + 3] = 255
        }
    }
    return faces
}

test('run_scene_composition_exports guards isDirectEntry, safe-int overflow, sparse arrays, and own properties', async () => {
    const mod = await import(EXPORTS_URL)

    assert.equal(mod.isDirectEntry(123), false)
    assert.equal(mod.isDirectEntry({}), false)
    assert.equal(mod.isDirectEntry(Symbol('argv')), false)
    assert.equal(mod.isDirectEntry('bad\0path.mjs'), false)

    assert.throws(
        () => mod.computeTiledDeltas(new Uint8Array(16), new Uint8Array(16), 2 ** 30, 2 ** 30, 1, 1),
        (err) => err instanceof RangeError && /overflow|safe/i.test(err.message)
    )

    withProtoPolluted({ 0: 0, 1: 0 }, () => {
        const sparseDirect = new Array(16).fill(0)
        delete sparseDirect[0]
        const dense = new Array(16).fill(0)
        assert.throws(() => mod.computeTiledDeltas(sparseDirect, dense, 2, 2, 1, 1), RangeError)

        const sparseStitched = new Array(16).fill(0)
        delete sparseStitched[1]
        assert.throws(() => mod.computeTiledDeltas(dense, sparseStitched, 2, 2, 1, 1), RangeError)
    })

    const markers = mod.edgeFixture().markers
    const validFaces = makeMatchingCubemapFaces(markers, 64)
    assert.equal(mod.checkCubemapEdges(markers, validFaces, CUBE_FACES, faceRight, 64), 24)

    assert.throws(
        () => mod.checkCubemapEdges(markers, validFaces, CUBE_FACES, faceRight, 2 ** 30),
        (err) => err instanceof RangeError && /overflow|safe/i.test(err.message)
    )

    withProtoPolluted({ 0: validFaces[0] }, () => {
        const sparseFaces = validFaces.slice()
        delete sparseFaces[0]
        assert.throws(() => mod.checkCubemapEdges(markers, sparseFaces, CUBE_FACES, faceRight, 64), TypeError)
    })

    withProtoPolluted({ 0: CUBE_FACES[0] }, () => {
        const sparseCubeFaces = CUBE_FACES.slice()
        delete sparseCubeFaces[0]
        assert.throws(() => mod.checkCubemapEdges(markers, validFaces, sparseCubeFaces, faceRight, 64), TypeError)
    })

    const inheritedCubeFaces = CUBE_FACES.slice()
    inheritedCubeFaces[0] = Object.create(CUBE_FACES[0])
    assert.throws(() => mod.checkCubemapEdges(markers, validFaces, inheritedCubeFaces, faceRight, 64), TypeError)

    withProtoPolluted({ 0: markers[0] }, () => {
        const sparseMarkers = markers.slice()
        delete sparseMarkers[0]
        assert.throws(() => mod.checkCubemapEdges(sparseMarkers, validFaces, CUBE_FACES, faceRight, 64), TypeError)
    })

    const inheritedMarkers = markers.slice()
    inheritedMarkers[0] = Object.create(markers[0])
    assert.throws(() => mod.checkCubemapEdges(inheritedMarkers, validFaces, CUBE_FACES, faceRight, 64), TypeError)

    const facesWithSparseBuf = validFaces.map((f, idx) => (idx === 0 ? Array.from(f) : f))
    const m0 = markers.find((m) => m.delta[0] === 2)
    const x0 = Math.max(0, Math.min(63, Math.floor((1 + (m0.delta[0] * faceRight(0)[0] + m0.delta[1] * faceRight(0)[1] + m0.delta[2] * faceRight(0)[2]) / 2) * 32)))
    const y0 = Math.max(0, Math.min(63, Math.floor((1 + m0.delta[1] / 2) * 32)))
    const off0 = (y0 * 64 + x0) * 4
    const savedByte = facesWithSparseBuf[0][off0]
    delete facesWithSparseBuf[0][off0]
    withProtoPolluted({ [off0]: savedByte }, () => {
        assert.throws(() => mod.checkCubemapEdges(markers, facesWithSparseBuf, CUBE_FACES, faceRight, 64), RangeError)
    })

    assert.throws(
        () => mod.checkCubemapEdges(markers, validFaces, CUBE_FACES, () => null, 64),
        TypeError
    )
})

test('run_scene_composition_exports rejects detached ArrayBuffer views explicitly', async () => {
    const mod = await import(EXPORTS_URL)
    const detach = (arr) => {
        structuredClone(arr.buffer, { transfer: [arr.buffer] })
        return arr
    }

    assert.throws(
        () => mod.computeTiledDeltas(detach(new Uint8Array(16)), new Uint8Array(16), 2, 2, 1, 1),
        { name: 'TypeError', message: /computeTiledDeltas buffers must not use a detached ArrayBuffer/ },
    )
    assert.throws(
        () => mod.computeTiledDeltas(new Uint8Array(16), detach(new Uint8Array(16)), 2, 2, 1, 1),
        { name: 'TypeError', message: /computeTiledDeltas buffers must not use a detached ArrayBuffer/ },
    )

    const markers = mod.edgeFixture().markers
    const validFaces = makeMatchingCubemapFaces(markers, 64)
    const detachedFaces = [detach(new Uint8Array(64 * 64 * 4)), ...validFaces.slice(1)]
    assert.throws(
        () => mod.checkCubemapEdges(markers, detachedFaces, CUBE_FACES, faceRight, 64),
        { name: 'TypeError', message: /checkCubemapEdges face 0 must not use a detached ArrayBuffer/ },
    )
    const detachedCubeFaces = [{ forward: detach(new Float32Array([1, 0, 0])), up: [0, 1, 0] }, ...CUBE_FACES.slice(1)]
    assert.throws(
        () => mod.checkCubemapEdges(markers, validFaces, detachedCubeFaces, faceRight, 64),
        { name: 'TypeError', message: /checkCubemapEdges cubeFaces\[0\]\.forward must not use a detached ArrayBuffer/ },
    )
    const detachedMarkers = [{ delta: detach(new Float32Array([2, 2, 0.375])), color: [0.2, 0.8, 0.8] }, ...markers.slice(1)]
    assert.throws(
        () => mod.checkCubemapEdges(detachedMarkers, validFaces, CUBE_FACES, faceRight, 64),
        { name: 'TypeError', message: /checkCubemapEdges markers\[0\]\.delta must not use a detached ArrayBuffer/ },
    )
})

test('run_scene_composition_playwright guards isDirectEntry, Symbol/null-proto formatting, and sparse arrays', async () => {
    const mod = await import(PLAYWRIGHT_URL)

    assert.equal(mod.isDirectEntry(123), false)
    assert.equal(mod.isDirectEntry(Symbol('argv')), false)
    assert.equal(mod.isDirectEntry('bad\0path.mjs'), false)

    assert.throws(() => mod.expectedTonemappedByte(Symbol('lin')), RangeError)
    assert.throws(() => mod.expectedTonemappedByte(Object.create(null)), RangeError)
    assert.throws(() => mod.expectedTonemappedByte(0.5, Symbol('exp')), RangeError)
    assert.throws(() => mod.expectedTonemappedByte(0.5, Object.create(null)), RangeError)

    assert.throws(() => mod.expectedFoggedRgb8([0.2, 0.3, 0.4], [0.1, 0.2, 0.3], Symbol('w')), RangeError)
    assert.throws(() => mod.expectedFoggedRgb8([0.2, 0.3, 0.4], [0.1, 0.2, 0.3], Object.create(null)), RangeError)

    withProtoPolluted({ 0: 0.5, 1: 0.5 }, () => {
        const sparseLit = [0.2, 0.3, 0.4]
        delete sparseLit[0]
        assert.throws(() => mod.expectedFoggedRgb8(sparseLit, [0.1, 0.2, 0.3], 0.5), RangeError)

        const sparseFog = [0.1, 0.2, 0.3]
        delete sparseFog[1]
        assert.throws(() => mod.expectedFoggedRgb8([0.2, 0.3, 0.4], sparseFog, 0.5), RangeError)
    })

    withProtoPolluted({ 0: 10, 2: 30 }, () => {
        const sparseA = [10, 20, 30, 255]
        delete sparseA[0]
        assert.throws(() => mod.diffRgba(sparseA, [10, 20, 30, 255]), RangeError)

        const sparseB = [10, 20, 30, 255]
        delete sparseB[2]
        assert.throws(() => mod.diffRgba([10, 20, 30, 255], sparseB), RangeError)
    })

    assert.equal(mod.expectedTonemappedByte(1, 1), Math.round(Math.pow(0.5, 1 / 2.2) * 255))
    assert.deepEqual(mod.expectedFoggedRgb8([1, 0, 0], [0, 1, 0], 0.5), [
        mod.expectedTonemappedByte(0.5, 1),
        mod.expectedTonemappedByte(0.5, 1),
        0,
    ])
    assert.deepEqual(mod.diffRgba([10, 20, 30, 255], [10, 25, 30, 255]), { maxDelta: 5, diffPixels: 1 })
})

test('run_scene_composition_playwright rejects detached ArrayBuffer views explicitly', async () => {
    const mod = await import(PLAYWRIGHT_URL)
    const detach = (arr) => {
        structuredClone(arr.buffer, { transfer: [arr.buffer] })
        return arr
    }

    assert.throws(
        () => mod.expectedFoggedRgb8(detach(new Float32Array([1, 0, 0])), [0, 1, 0], 0.5),
        { name: 'TypeError', message: /expectedFoggedRgb8 color buffers must not use a detached ArrayBuffer/ },
    )
    assert.throws(
        () => mod.expectedFoggedRgb8([1, 0, 0], detach(new Float32Array([0, 1, 0])), 0.5),
        { name: 'TypeError', message: /expectedFoggedRgb8 color buffers must not use a detached ArrayBuffer/ },
    )
    assert.throws(
        () => mod.diffRgba(detach(new Uint8Array([10, 20, 30, 255])), new Uint8Array([10, 20, 30, 255])),
        { name: 'TypeError', message: /diffRgba buffers must not use a detached ArrayBuffer/ },
    )
    assert.throws(
        () => mod.diffRgba(new Uint8Array([10, 20, 30, 255]), detach(new Uint8Array([10, 20, 30, 255]))),
        { name: 'TypeError', message: /diffRgba buffers must not use a detached ArrayBuffer/ },
    )
})

test('run_scene_composition_resources guards isDirectEntry, own backend/texture props, collection types, and Symbol/null-proto formatting', async () => {
    const mod = await import(RESOURCES_URL)

    assert.equal(mod.isDirectEntry(123), false)
    assert.equal(mod.isDirectEntry(Symbol('argv')), false)
    assert.equal(mod.isDirectEntry('bad\0path.mjs'), false)

    withProtoPolluted({
        textures: new Map([['leaked', { width: 8, height: 8, format: 'rgba8' }]]),
        programs: new Map([['leaked', {}]]),
        size: 99,
        width: 100,
        height: 100,
        cube: true,
        isCube: true,
        format: 'rgba32f',
    }, () => {
        const emptySnap = mod.computeResourceSnapshot({})
        assert.equal(emptySnap.textures, 0)
        assert.equal(emptySnap.textureBytes, 0)
        assert.equal(emptySnap.programs, 0)

        const plainMockSnap = mod.computeResourceSnapshot({
            textures: new Map([['t1', { size: 4 }]]),
            programs: {},
        })
        assert.equal(plainMockSnap.textures, 1)
        assert.equal(plainMockSnap.textureBytes, 4 * 4 * 1 * 4)
        assert.equal(plainMockSnap.programs, 0)
    })

    assert.throws(() => mod.computeResourceSnapshot({
        textures: new Map([['nullProto', { width: Object.create(null), height: 4 }]]),
    }), RangeError)

    assert.throws(() => mod.computeResourceSnapshot({
        textures: new Map([['sym', { width: Symbol('w'), height: 4 }]]),
    }), RangeError)

    assert.throws(() => mod.computeResourceSnapshot({
        textures: new Map([['nullTex', null]]),
    }), TypeError)

    assert.throws(() => mod.computeResourceSnapshot({
        textures: new Map([['arrTex', []]]),
    }), TypeError)

    assert.throws(() => mod.computeResourceSnapshot({ textures: {} }), TypeError)
    assert.throws(() => mod.computeResourceSnapshot({ textures: 42 }), TypeError)
    assert.throws(() => mod.computeResourceSnapshot({ programs: 42 }), TypeError)
    assert.throws(() => mod.computeResourceSnapshot({ programs: { size: -1 } }), RangeError)
    assert.throws(() => mod.computeResourceSnapshot({ programs: { size: Number.NaN } }), RangeError)
    assert.throws(() => mod.computeResourceSnapshot({ programs: { size: Object.create(null) } }), RangeError)

    const validSnap = mod.computeResourceSnapshot({
        textures: new Map([
            ['color', { width: 4, height: 4, format: 'rgba16f' }],
            ['env', { size: 8, isCube: true, format: 'rgba32f' }],
        ]),
        programs: new Map([['p1', {}], ['p2', {}]]),
        fbos: { size: 3 },
    })
    assert.equal(validSnap.textures, 2)
    assert.equal(validSnap.textureBytes, 4 * 4 * 1 * 8 + 8 * 8 * 6 * 16)
    assert.equal(validSnap.programs, 2)
    assert.equal(validSnap.fbos, 3)
})

test('run_scene_composition_exports rejects RGBA delta overflow, cubemap dot overflow, and negative marker colors', async () => {
    const mod = await import(EXPORTS_URL)
    assert.throws(
        () => mod.computeTiledDeltas([1e308, 0, 0, 255], [-1e308, 0, 0, 255], 1, 1, 1, 1),
        { name: 'RangeError', message: /Non-finite RGBA delta at index 0/ },
    )

    const markers = mod.edgeFixture().markers
    const validFaces = makeMatchingCubemapFaces(markers, 64)

    const negColorMarkers = [{ delta: [2, 0, 0], color: [-2, 0.5, 0.5] }]
    assert.throws(
        () => mod.checkCubemapEdges(negColorMarkers, validFaces, CUBE_FACES, faceRight, 64),
        { name: 'RangeError', message: /color\[0\] must be non-negative/ },
    )

    const forwardOverflowMarkers = [{ delta: [1e308, 1e308, 0], color: [0.5, 0.5, 0.5] }]
    const overflowFaces = CUBE_FACES.map((f, i) => (i === 0 ? { forward: [1e308, -1e308, 0], up: [0, 1, 0] } : f))
    assert.throws(
        () => mod.checkCubemapEdges(forwardOverflowMarkers, validFaces, overflowFaces, faceRight, 64),
        { name: 'RangeError', message: /dot product overflowed finite range/ },
    )

    const rightOverflowMarkers = [{ delta: [2, 1e308, 0], color: [0.5, 0.5, 0.5] }]
    assert.throws(
        () => mod.checkCubemapEdges(rightOverflowMarkers, validFaces, CUBE_FACES, () => [0, 1e308, 0], 64),
        { name: 'RangeError', message: /dot product overflowed finite range/ },
    )

    const upOverflowMarkers = [{ delta: [2, 1e308, 0], color: [0.5, 0.5, 0.5] }]
    const upOverflowFaces = CUBE_FACES.map((f, i) => (i === 0 ? { forward: [1, 0, 0], up: [0, 1e308, 0] } : f))
    assert.throws(
        () => mod.checkCubemapEdges(upOverflowMarkers, validFaces, upOverflowFaces, () => [0, 0, 1], 64),
        { name: 'RangeError', message: /dot product overflowed finite range/ },
    )

    assert.equal(mod.checkCubemapEdges(markers, validFaces, CUBE_FACES, faceRight, 64), 24)
})
