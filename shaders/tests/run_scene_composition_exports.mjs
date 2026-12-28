#!/usr/bin/env node
/**
 * Scene composition export determinism GPU gate (direct, seek, tiled with effects
 * off and effects active, cubemap repeat, and per-face cubemap perspective
 * references per §2.3).
 *
 * Usage:
 *   node shaders/tests/run_scene_composition_exports.mjs --backend webgl2 --workers=1 --retries=0
 *   node shaders/tests/run_scene_composition_exports.mjs --backend webgpu --workers=1 --retries=0
 */
import assert from 'node:assert/strict'
import { compile, lex, parse } from '../src/lang/index.js'
import { compileScene } from '../src/rendering/scene-compiler.js'
import { realpathSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
    REPO_ROOT,
    isRenderableFixture,
    ORTHO_MIRROR,
    parseRunnerArgs,
    withSceneBrowser,
    openCleanPage
} from './scene-composition-harness.mjs'

const FIXTURES_DIR = path.join(REPO_ROOT, 'shaders/tests/fixtures/scene-composition')

// Keep the authored image reads for the full-frame and cube checks. Use
// the same scene with a solid material to measure tile projection.
const SURFACE_CONTROLS = new Map([
    ['non-solid-billboard.dsl', 'non-solid-billboard-solid'],
    ['transparency-add.dsl', 'transparency-add-solid'],
    ['scatter-filter.dsl', 'scatter-filter-solid']
])

// Both boxes project above the horizon. Forward draws may change their
// direct footprints but must leave the reflected half of the image intact.
export const FORWARD_MIRROR = ORTHO_MIRROR.replace('scene(', `scene(
  mesh("box", size: [0.4, 0.4, 0.4], pos: [-1, 1.8, 0])
    .material(solid(color: [0, 1, 0]).blend(opacity: 0.75)),
  iterate(i: 1, mesh("box", size: [0.4, 0.4, 0.4], pos: [1, 1.8, 0])
    .material(solid(color: [0, 1, 0]).blend(mode: "add", opacity: 0.75))),`)

export const PHASE_TWO_EXPORT = `search synth
migration 12
scene(ssao: 0, reflections: 0,
  scatter(layout: "grid", count: 3, cells: [3, 1, 1], extent: [3, 1, 1],
    mesh("box", size: [0.5, 0.6, 0.3]).deform(mode: "twist", strength: 0.4)),
  echo(copies: 3, step: 0.125, opacity: [1, 0.25],
    sprite(width: 0.25, height: 0.25, pos: [time * 3, -1, 0])
      .material(solid(color: [0, 0, 1]).blend(opacity: 0.75))),
  mesh("box", size: [0.4, 0.4, 0.4], pos: [smooth(time, tau: 0.2, _id: "slide"), 1, 0])
    .material(solid(color: [0, 1, 0]).emit(strength: 1))
).write(o0)
render(o0)`

// Keep the material independent of the source so only the geometry can change.
export function surfaceInputFixtures() {
    const red = '.material(solid(color: [1, 0, 0]).emit(strength: 1))'
    const box = 'mesh("box", size: [1, 1, 1])' + red
    const image = value => `solid(color: [${value}, 0, 0]).write(o1)`
    const slots = life => `solid(color: [0, 1, 0], alpha: ${life}).write(xyz0)`
    // A black atlas forces the sampler to use occupancy, not brightness.
    const volume = scale => `heightmap3d(heightTex: solid(color: #ffffff), colorTex: solid(color: #000000),
  volumeSize: x16, heightScale: ${scale}).write3d(vol0, geo0)`
    const pair = (name, write, blocker, child) => [0, 1].map(value => ({
        name: `input-${name}-${value}`,
        blocker,
        dsl: `search synth, synth3d
migration 12
${write(value)}
scene(background: [0, 0, 0], ssao: 0, reflections: 0, ${child}).write(o0)
render(o0)`
    }))
    return [
        ...pair('deform', image, 'deform heightMap(o1)',
            'mesh("box", pos: [0, -1, 0]).deform(mode: "heightMap", heightMap: o1, strength: 2)' + red),
        ...pair('mask', image, 'scatter source(o1)',
            `scatter(layout: "mask", source: o1, seed: 7, count: 1, extent: [0.25, 0.25, 1], ${box})`),
        ...pair('height', image, 'scatter source(o1)',
            `scatter(layout: "height", source: o1, seed: 7, count: 1, extent: [0.25, 0.25, 1], heightScale: 2, ${box})`),
        ...pair('points', slots, 'scatter source(xyz0)',
            `scatter(layout: "points", source: xyz0, space: "object", count: 1, ${box})`),
        ...pair('volume', volume, 'scatter source(vol0)',
            `scatter(layout: "volume", source: vol0, channel: "a", seed: 7, count: 1, ${box})`)
    ]
}

export function checkSurfaceInputs(summary) {
    for (const view of ['direct', 'cube']) {
        const pixels = name => summary['input-' + name].coverage[view]
        const total = name => pixels(name).upper + pixels(name).lower
        assert.ok(pixels('deform-0').lower > 0 && pixels('deform-0').upper === 0, view + ' unraised box')
        assert.ok(pixels('deform-1').upper > 0 && pixels('deform-1').lower === 0, view + ' raised box')
        assert.equal(total('mask-0'), 0, view + ' empty mask')
        assert.equal(total('height-0'), 0, view + ' empty height field')
        assert.ok(total('mask-1') > 0, view + ' mask must place a box')
        assert.ok(total('height-1') > total('mask-1'), view + ' height must move the box closer')
        assert.equal(total('points-0'), 0, view + ' dead slot')
        assert.ok(pixels('points-1').upper > 0 && pixels('points-1').lower === 0, view + ' live slot above origin')
        assert.equal(total('volume-0'), 0, view + ' empty volume')
        assert.ok(total('volume-1') > 0, view + ' occupied volume')
    }
}

export function checkForwardMirror(before, after) {
    const size = 128
    for (const frame of [before, after]) {
        assert.ok(frame instanceof Uint8Array && frame.length === size * size * 4, 'Expected a full mirror frame')
    }
    const gains = [0, 0]
    let mirrorMaxDelta = 0
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        const p = (y * size + x) * 4
        if (y >= size / 2) {
            for (let c = 0; c < 4; c++) mirrorMaxDelta = Math.max(mirrorMaxDelta, Math.abs(after[p + c] - before[p + c]))
        } else if (y >= 10 && y < 26 && Math.abs(x % 64 - 32) < 7 && after[p + 1] > before[p + 1]) {
            gains[Math.floor(x / 64)]++
        }
    }
    assert.equal(mirrorMaxDelta, 0, 'Transparent draws must leave the mirror unchanged')
    assert.ok(gains[0] > 0, 'Missing direct alpha mesh above the mirror')
    assert.ok(gains[1] > 0, 'Missing direct additive instances above the mirror')
    return { mirrorMaxDelta, alphaPixels: gains[0], additivePixels: gains[1] }
}

// Distinguish a downstream image filter from an identically named
// signal inside scene() or an effect on a separate producer chain.
export function hasSceneFilter(dsl) {
    return parse(lex(dsl)).plans.some(plan =>
        plan.chain?.[0]?.name === 'scene' && plan.chain.slice(1).some(step => step.type === 'Call'))
}

export function needsCubemapPriming(dsl) {
    // Inspect resolved scene inputs so unused parts and filter names do not
    // advance the simulation. A density atlas needs priming even when tileable.
    const scene = compileScene(compile(dsl))
    if (!scene) return false
    if (scene.environment?.surface) return true
    return scene.nodes.some(node => node.type === 'volume' || node.deform?.heightMap ||
        (node.type === 'scatter' && node.source)) ||
        Object.values(scene.materials).some(material => material.albedoSurface)
}

export function solidSurfaceControls(fixtures) {
    return Array.from(SURFACE_CONTROLS, ([source, name]) => {
        const fixture = fixtures.find(f => f.name === source)
        assert.ok(fixture, 'Missing surface fixture ' + source)
        assert.match(fixture.dsl, /surface\(o1\)/, source)
        const dsl = fixture.dsl
            .replace(/^.*\.write\(o1\)\s*$/m, '')
            .replace('surface(o1)', 'solid(color: [0.3, 0.7, 0.5])')
            .replace('scene(', 'scene(ssao: 0, reflections: 0, ')
        return { name, dsl }
    })
}

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return isPlainObject(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function isDetachedView(value) {
    return Boolean(ArrayBuffer.isView(value) && value.buffer?.detached)
}

function isRgbaBuffer(value) {
    return Array.isArray(value) || (
        ArrayBuffer.isView(value) &&
        !(value instanceof DataView) &&
        !(value instanceof BigInt64Array) &&
        !(value instanceof BigUint64Array)
    )
}

function assertVec3(vec, label) {
    if (isDetachedView(vec)) {
        throw new TypeError(`${label} must not use a detached ArrayBuffer`)
    }
    if (!isRgbaBuffer(vec)) {
        throw new TypeError(`${label} must be a 3-element numeric vector`)
    }
    if (vec.length !== 3) {
        throw new RangeError(`${label} must have length 3`)
    }
    const isArr = Array.isArray(vec)
    for (let i = 0; i < 3; i++) {
        if ((isArr && !Object.hasOwn(vec, i)) || typeof vec[i] !== 'number' || !Number.isFinite(vec[i])) {
            throw new RangeError(`${label}[${i}] must be a finite number`)
        }
    }
}

export function isDirectEntry(argv1 = process.argv[1]) {
    if (typeof argv1 !== 'string' || !argv1 || argv1.includes('\0')) return false
    try {
        return realpathSync(argv1) === realpathSync(fileURLToPath(import.meta.url))
    } catch {
        return path.resolve(argv1) === fileURLToPath(import.meta.url)
    }
}

export function computeTiledDeltas(direct, stitched, width, height, tileW, tileH) {
    if (isDetachedView(direct) || isDetachedView(stitched)) {
        throw new TypeError('computeTiledDeltas buffers must not use a detached ArrayBuffer')
    }
    if (!isRgbaBuffer(direct) || !isRgbaBuffer(stitched)) {
        throw new TypeError('computeTiledDeltas requires array or typed-array RGBA buffers')
    }
    if (
        !Number.isSafeInteger(width) || width <= 0 ||
        !Number.isSafeInteger(height) || height <= 0 ||
        !Number.isSafeInteger(tileW) || tileW <= 0 ||
        !Number.isSafeInteger(tileH) || tileH <= 0
    ) {
        throw new RangeError('computeTiledDeltas requires positive safe-integer dimensions')
    }
    const expectedLen = width * height * 4
    if (!Number.isSafeInteger(expectedLen)) {
        throw new RangeError('computeTiledDeltas dimensions overflow safe integer buffer length')
    }
    if (direct.length !== expectedLen || stitched.length !== expectedLen) {
        throw new RangeError(`computeTiledDeltas buffer length mismatch: got ${direct.length} and ${stitched.length}, expected ${expectedLen}`)
    }
    const directIsArr = Array.isArray(direct)
    const stitchedIsArr = Array.isArray(stitched)
    let fullMaxDelta = 0
    let seamMaxDelta = 0
    let interiorMaxDelta = 0
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const idx = (y * width + x) * 4
            let d = 0
            for (let k = 0; k < 4; k++) {
                if ((directIsArr && !Object.hasOwn(direct, idx + k)) || (stitchedIsArr && !Object.hasOwn(stitched, idx + k))) {
                    throw new RangeError(`Non-finite RGBA sample at index ${idx + k}`)
                }
                const a = direct[idx + k]
                const b = stitched[idx + k]
                if (typeof a !== 'number' || !Number.isFinite(a) || typeof b !== 'number' || !Number.isFinite(b)) {
                    throw new RangeError(`Non-finite RGBA sample at index ${idx + k}`)
                }
                const delta = Math.abs(a - b)
                if (!Number.isFinite(delta)) {
                    throw new RangeError(`Non-finite RGBA delta at index ${idx + k}`)
                }
                if (delta > d) d = delta
            }
            if (d > fullMaxDelta) fullMaxDelta = d
            const nearSeam = Math.abs(x - tileW) <= 18 || Math.abs(y - tileH) <= 18
            if (nearSeam) {
                if (d > seamMaxDelta) seamMaxDelta = d
            } else if (d > interiorMaxDelta) {
                interiorMaxDelta = d
            }
        }
    }
    return { fullMaxDelta, seamMaxDelta, interiorMaxDelta }
}

export function checkCubemapEdges(markers, faces, cubeFaces, faceRightFn, size = 64) {
    if (!Array.isArray(markers) || !Array.isArray(faces) || !Array.isArray(cubeFaces) || typeof faceRightFn !== 'function') {
        throw new TypeError('checkCubemapEdges requires markers, faces, cubeFaces arrays and faceRight function')
    }
    if (!Number.isSafeInteger(size) || size <= 0) {
        throw new RangeError('checkCubemapEdges requires a positive safe-integer face size')
    }
    if (faces.length !== cubeFaces.length) {
        throw new RangeError(`checkCubemapEdges expected ${cubeFaces.length} faces, got ${faces.length}`)
    }
    const expectedLen = size * size * 4
    if (!Number.isSafeInteger(expectedLen)) {
        throw new RangeError('checkCubemapEdges face size overflows safe integer buffer length')
    }
    for (let fi = 0; fi < faces.length; fi++) {
        if (!Object.hasOwn(faces, fi)) {
            throw new TypeError(`checkCubemapEdges face ${fi} must be an RGBA buffer`)
        }
        if (isDetachedView(faces[fi])) {
            throw new TypeError(`checkCubemapEdges face ${fi} must not use a detached ArrayBuffer`)
        }
        if (!isRgbaBuffer(faces[fi])) {
            throw new TypeError(`checkCubemapEdges face ${fi} must be an RGBA buffer`)
        }
        if (faces[fi].length < expectedLen) {
            throw new RangeError(`checkCubemapEdges face ${fi} buffer length ${faces[fi].length} < ${expectedLen}`)
        }
    }
    const faceSpecs = new Array(cubeFaces.length)
    for (let fi = 0; fi < cubeFaces.length; fi++) {
        if (!Object.hasOwn(cubeFaces, fi) || !isPlainObject(cubeFaces[fi])) {
            throw new TypeError(`checkCubemapEdges cubeFaces[${fi}] must be an object`)
        }
        const forward = ownProp(cubeFaces[fi], 'forward')
        const up = ownProp(cubeFaces[fi], 'up')
        assertVec3(forward, `checkCubemapEdges cubeFaces[${fi}].forward`)
        assertVec3(up, `checkCubemapEdges cubeFaces[${fi}].up`)
        faceSpecs[fi] = { forward, up }
    }
    const dot = (v, w, label) => {
        const sum = v[0] * w[0] + v[1] * w[1] + v[2] * w[2]
        if (!Number.isFinite(sum)) {
            throw new RangeError(`checkCubemapEdges ${label} dot product overflowed finite range`)
        }
        return sum
    }
    const pixel = c => Math.max(0, Math.min(size - 1, Math.floor((1 + c / 2) * (size / 2))))
    let samples = 0
    for (let mi = 0; mi < markers.length; mi++) {
        if (!Object.hasOwn(markers, mi) || !isPlainObject(markers[mi])) {
            throw new TypeError(`checkCubemapEdges markers[${mi}] must be an object`)
        }
        const delta = ownProp(markers[mi], 'delta')
        const color = ownProp(markers[mi], 'color')
        assertVec3(delta, `checkCubemapEdges markers[${mi}].delta`)
        assertVec3(color, `checkCubemapEdges markers[${mi}].color`)
        for (let k = 0; k < 3; k++) {
            if (color[k] < 0) {
                throw new RangeError(`checkCubemapEdges markers[${mi}].color[${k}] must be non-negative`)
            }
        }
        for (let fi = 0; fi < faceSpecs.length; fi++) {
            const { forward, up } = faceSpecs[fi]
            if (dot(delta, forward, `markers[${mi}].delta with cubeFaces[${fi}].forward`) !== 2) continue
            const right = faceRightFn(fi)
            assertVec3(right, `checkCubemapEdges faceRightFn(${fi})`)
            const x = pixel(dot(delta, right, `markers[${mi}].delta with faceRight(${fi})`))
            const y = pixel(dot(delta, up, `markers[${mi}].delta with cubeFaces[${fi}].up`))
            const offset = (y * size + x) * 4
            const face = faces[fi]
            const faceIsArr = Array.isArray(face)
            for (let k = 0; k < 3; k++) {
                const expected = Math.round(255 * Math.pow(color[k] / (1 + color[k]), 1 / 2.2))
                if (faceIsArr && !Object.hasOwn(face, offset + k)) {
                    throw new RangeError(`Non-finite cubemap edge sample at face ${fi} (${x},${y}) channel ${k}`)
                }
                const actual = face[offset + k]
                if (typeof actual !== 'number' || !Number.isFinite(actual) || !Number.isFinite(expected)) {
                    throw new RangeError(`Non-finite cubemap edge sample at face ${fi} (${x},${y}) channel ${k}`)
                }
                const channelDelta = Math.abs(actual - expected)
                if (!Number.isFinite(channelDelta)) {
                    throw new RangeError(`Non-finite cubemap edge delta at face ${fi} (${x},${y}) channel ${k}`)
                }
                if (channelDelta > 2) {
                    throw new Error(`Face ${fi} edge (${x},${y}) channel ${k} got ${actual}, expected ${expected}`)
                }
            }
            samples++
        }
    }
    if (samples !== 24) throw new Error('Missing cubemap edge samples')
    return samples
}

// A small, offset emissive box crosses each pair of adjacent cube faces.
// Distinct colours identify swapped sides even when two faces have similar coverage.
export function edgeFixture() {
    const markers = []
    const meshes = []
    for (let axis = 0; axis < 3; axis++) {
        for (const a of [-2, 2]) {
            for (const b of [-2, 2]) {
                const delta = [a, b]
                delta.splice(axis, 0, a * b > 0 ? 0.375 : -0.625)
                const pos = [delta[0], delta[1], delta[2] + 5]
                const color = [0.2 + 0.3 * axis, a > 0 ? 0.8 : 0.2, b > 0 ? 0.8 : 0.2]
                markers.push({ delta, color })
                meshes.push(`mesh("box", size: [0.4, 0.4, 0.4], pos: [${pos}])
    .material(solid(color: [${color}]).emit(strength: 1))`)
            }
        }
    }
    return {
        name: 'orthographic-edges',
        markers,
        dsl: `search synth
scene(ambient: 0, ssao: 0, reflections: 0,
  group(pos: [-1, 0, 0],
    camera(projection: "orthographic", pos: [1, 0, 5], target: [1, 0, 0], height: 4, near: 0.4, far: 10)),
  ${meshes.join(',\n  ')}).write(o0)
render(o0)`
    }
}

// The rotated edges pass through sample centers. The control translates
// the same plane by one eighth of a pixel without changing the camera.
function planeFixture(name, x, side = 1.9039432764659772, angle = 66.80140948635182) {
    return {
        name,
        dsl: `search synth
migration 10
scene(ambient: 0, ssao: 0, reflections: 0,
  camera(projection: "orthographic", height: 4, near: 0.5, far: 20),
  mesh("plane", width: ${side}, height: ${side}, pos: [${x}, -0.25, 0], rot: [90, 0, ${angle}])
    .material(solid(color: [1, 0.25, 0]).emit(strength: 1))
).write(o0)
render(o0)`
    }
}

async function main() {
    const args = parseRunnerArgs(process.argv.slice(2))
    await withSceneBrowser(async ({ browser, port }) => {
    const { context, page, errors } = await openCleanPage(browser, port)
    try {
        const fixtureNames = (await fs.readdir(FIXTURES_DIR))
            .filter(isRenderableFixture)
            .sort()
        const fixtures = []
        for (const name of fixtureNames) {
            fixtures.push({
                name,
                dsl: await fs.readFile(path.join(FIXTURES_DIR, name), 'utf8')
            })
        }

        // Keep the authored surface on the full-frame path. Isolate tile
        // projection with the same geometry, density field, light rig and fog.
        fixtures.push(...solidSurfaceControls(fixtures))
        // The raised box lies just across the tile boundary from its shadow.
        fixtures.push({ name: 'tile-occluder', dsl: `search synth
migration 12
scene(
  mesh("box", size: [3, 3, 0.1], pos: [0, 0, -0.05]),
  mesh("box", pos: [0.51, 0, 0.4])
).write(o0)
render(o0)` })
        // The red box is hidden. Only the front of the blue box is visible.
        // A wrong winding can lose it even when the tiles stitch perfectly.
        const forwardDepth = `search synth
migration 12
scene(ssao: 0, reflections: 0,
  camera(projection: "orthographic", height: 4, pos: [0, 0, 5], target: [0, 0, 0]),
  mesh("box", pos: [-0.75, 0.75, 1]).material(solid(color: [0, 1, 0])),
  mesh("box", pos: [0.75, 0.75, -0.5]).material(solid(color: [0, 1, 0])),
  mesh("box", pos: [-0.75, 0.75, -1]).material(solid(color: [1, 0, 0]).blend(opacity: 0.7)),
  mesh("box", pos: [0.75, 0.75, 0]).material(solid(color: [0, 0, 1]).blend(mode: "add", opacity: 0.75))
).write(o0)
render(o0)`
        fixtures.push({ name: 'forward-depth', dsl: forwardDepth })
        fixtures.push({ name: 'forward-depth-mirrored', dsl: forwardDepth.replace(
            'pos: [0.75, 0.75, 0])', 'pos: [0.75, 0.75, 0], scale: [-1, 1, 1]).deform(mode: "twist", strength: 0.15)'
        ) })
        const relief = fixtures.find(f => f.name === 'camera-relief.dsl')
        const print = fixtures.find(f => f.name === 'iterate-print.dsl')
        fixtures.push({ name: 'print-solid', dsl: print.dsl
            .replace(/^cell\(.*$/m, '')
            .replaceAll('surface(o2, tint:', 'solid(color:') })
        const reliefSolidDsl = relief.dsl
            .replace('gradient().write(o1)', '')
            .replace('surface(o1, uvScale: [5, 5])', 'solid(color: [0.3, 0.7, 0.5])')
        fixtures.push({ name: 'relief-solid', dsl: reliefSolidDsl })
        fixtures.push({ name: 'relief-offgrid-solid', dsl: reliefSolidDsl
            .replace('pos: [0.75, 0.125, -0.25], scale: [1, 1, 0.75]',
                'pos: [0.73, 0.11, -0.25], scale: [1.12, 0.94, 0.75]') })
        fixtures.push({ name: 'relief-offgrid-perspective', dsl: reliefSolidDsl
            .replace('projection: "orthographic", height: 4', 'projection: "perspective", fov: 48')
            .replace('pos: [0.75, 0.125, -0.25], scale: [1, 1, 0.75]',
                'pos: [0.73, 0.11, -0.25], rot: [13, 27, 7], scale: [1.12, 0.94, 0.75]') })
        fixtures.push({ name: 'orthographic-mirror', dsl: ORTHO_MIRROR }, edgeFixture())
        fixtures.push(
            planeFixture('plane-control-0', 0),
            planeFixture('plane-control-1', 0.00390625),
            planeFixture('plane-horizontal-edges', 0, 1.90625, 0)
        )
        fixtures.push({ name: 'phase-two-combined', dsl: PHASE_TWO_EXPORT })
        fixtures.push(...surfaceInputFixtures())
        for (const fix of fixtures) {
            fix.filtered = hasSceneFilter(fix.dsl)
            fix.prime = needsCubemapPriming(fix.dsl)
        }
        const report = await page.evaluate(async ({ backend, fixtures, forwardMirror }) => {
            const { CanvasRenderer, computeProgramOverlap } = await import('/shaders/src/index.js')
            const { CUBE_FACES, CUBE_FACE_BASES, FACE_NZ, faceRight } = await import('/shaders/src/renderer/cubeCamera.js')
            const { extractEffectNamesFromDsl } = await import('/demo/shaders/lib/demo-ui.js')
            const { mat4, quat } = await import('/shaders/src/scene/math.js')

            const trs = (pos, rotDeg, scale) => {
                const q = quat.fromEuler(quat.create(), rotDeg[0], rotDeg[1], rotDeg[2])
                return mat4.fromRotationTranslationScale(mat4.create(), q, pos, scale)
            }
            const buildExportInstances = () => {
                const list = []
                for (let i = 0; i < 36; i++) {
                    const col = i % 6
                    const row = Math.floor(i / 6)
                    list.push({
                        worldMatrix: trs([(col - 2.5) * 0.72, (row - 2.5) * 0.58, ((i % 3) - 1) * 0.6], [10 + i * 3, 20 + i * 7, 0], [0.55, 0.55, 0.55]),
                        baseColor: [0.18 + (col / 5) * 0.75, 0.2 + (row / 5) * 0.72, 0.85 - ((col + row) / 10) * 0.6],
                        metallic: 0.1 + (col / 5) * 0.6,
                        roughness: 0.2 + (row / 5) * 0.65,
                        indexPath: [i]
                    })
                }
                return list
            }
            const checkEdges = (markers, faces) => {
                const dot = (v, w) => v.reduce((s, x, i) => s + x * w[i], 0)
                const pixel = c => Math.max(0, Math.min(63, Math.floor((1 + c / 2) * 32)))
                if (!Array.isArray(faces) || faces.length !== CUBE_FACES.length) {
                    throw new RangeError('Expected 6 cubemap faces')
                }
                for (let fi = 0; fi < CUBE_FACES.length; fi++) {
                    if (!faces[fi] || faces[fi].length < 64 * 64 * 4) {
                        throw new RangeError(`Cubemap face ${fi} buffer length mismatch`)
                    }
                }
                let samples = 0
                for (const { delta, color } of markers) {
                    for (let fi = 0; fi < CUBE_FACES.length; fi++) {
                        const { forward, up } = CUBE_FACES[fi]
                        if (dot(delta, forward) !== 2) continue
                        // Cubemap exports are top-row-first. The top points along -up.
                        const x = pixel(dot(delta, faceRight(fi)))
                        const y = pixel(dot(delta, up))
                        const offset = (y * 64 + x) * 4
                        for (let k = 0; k < 3; k++) {
                            const expected = Math.round(255 * Math.pow(color[k] / (1 + color[k]), 1 / 2.2))
                            const actual = faces[fi][offset + k]
                            if (typeof actual !== 'number' || !Number.isFinite(actual)) {
                                throw new RangeError(`Face ${fi} edge (${x},${y}) channel ${k} non-finite`)
                            }
                            if (Math.abs(actual - expected) > 2) {
                                throw new Error(`Face ${fi} edge (${x},${y}) channel ${k} got ${actual}, expected ${expected}`)
                            }
                        }
                        samples++
                    }
                }
                if (samples !== 24) throw new Error('Missing cubemap edge samples')
                return samples
            }

            const W = 128
            const H = 128
            const tileW = W / 2
            const tileH = H / 2
            const canvas = document.createElement('canvas')
            canvas.width = W
            canvas.height = H
            document.body.appendChild(canvas)

            const gpuErrors = []
            const renderer = new CanvasRenderer({
                canvas,
                width: W,
                height: H,
                basePath: '/dist', useBundles: true, bundlePath: '/dist/effects',
                preferWebGPU: backend === 'webgpu',
                onError: (err) => gpuErrors.push(err?.message || String(err))
            })
            await renderer.loadManifest()

            const prepare = async (dsl) => {
                const needed = extractEffectNamesFromDsl(dsl, renderer.manifest)
                    .map(e => e.effectId)
                    .filter(id => !renderer.loadedEffects.has(id))
                if (needed.length > 0) await renderer.loadEffects(needed)
                await renderer.compile(dsl)
                renderer.stop()
                const tmpl = renderer.sceneTree?.getById?.('instanced_template')
                if (tmpl) tmpl.instances = buildExportInstances()
                instanceGeometry(renderer)
                if (renderer.pipeline?.backend?.device && !renderer.pipeline.backend._exportErrHooked) {
                    renderer.pipeline.backend._exportErrHooked = true
                    renderer.pipeline.backend.device.addEventListener('uncapturederror', (ev) => {
                        gpuErrors.push(`webgpu uncapturederror: ${ev.error?.message || String(ev.error)}`)
                    })
                }
            }

            const checkHierarchyCubemapRefs = async (fix, time, faces) => {
                const size = 64
                const { near, far } = renderer.camera
                const billboard = fix.name === 'non-solid-billboard.dsl' || fix.name === 'non-solid-billboard-solid'
                const position = billboard ? [4, 0, 0] : fix.name === 'orthographic-mirror' ? [0, 3, 4] : [0, 0, 5]
                const maxDelta = (a, b) => {
                    if (a.length !== b.length || a.length !== size * size * 4) throw new Error('Face size mismatch')
                    let delta = 0
                    for (let i = 0; i < a.length; i++) {
                        if (!Number.isFinite(a[i]) || !Number.isFinite(b[i])) throw new RangeError(`Non-finite cubemap sample at index ${i}`)
                        delta = Math.max(delta, Math.abs(a[i] - b[i]))
                    }
                    return delta
                }
                renderer.resize(size, size)
                const sr = renderer.sceneRenderer
                let rotatedOrderMaxDelta = 0
                // Match Pipeline.renderCubemap's priming render after resize.
                if (fix.prime) await renderer.pipeline.renderPaced(time)
                sr.beginCubemapExport()
                try {
                    for (const fi of [3, 4, 5, 0, 1, 2]) {
                        const pipeline = renderer.pipeline
                        if (fix.filtered) pipeline.setUniform('cubeBasis', CUBE_FACE_BASES[fi])
                        await sr.renderCubemapFace(renderer.sceneTree, renderer.clock, fi, 'scene_color')
                        // The export reads o0 after its image chain. Replay that
                        // chain for this face before comparing the same pixels.
                        let texture = 'scene_color'
                        if (fix.filtered) {
                            await pipeline.renderPaced(time)
                            texture = pipeline.surfaces.get('o0').read
                        }
                        const rotated = await sr.backend.readPixels(texture)
                        rotatedOrderMaxDelta = Math.max(rotatedOrderMaxDelta, maxDelta(faces[fi], rotated.data))
                    }
                } finally {
                    sr.endCubemapExport()
                }
                let filterDelta = 0
                const faceDeltas = []
                // The test fixtures use literal cameras. Place an independent
                // world-space camera at scene level, outside any authored rig.
                const rest = fix.dsl.replace(/\bcamera\([^()]*\),?/, '')
                for (let fi = 0; fi < CUBE_FACES.length; fi++) {
                    const { forward, up } = CUBE_FACES[fi]
                    const target = position.map((p, k) => p + forward[k])
                    const eye = `camera(pos: [${position}], target: [${target}], up: [${up.map(v => -v)}],
                        fov: 90, near: ${near}, far: ${far})`
                    await renderer.compile(rest.replace('scene(', 'scene(' + eye + ','))
                    renderer.stop()
                    if (renderer.pipeline.backend.getName().toLowerCase() !== backend) throw new Error('Reference fallback')
                    if (fix.prime) await renderer.render(time)
                    await renderer.render(time)
                    const surface = renderer.pipeline.surfaces.get('o0')
                    const ref = await renderer.pipeline.backend.readPixels(surface.read)
                    faceDeltas.push(maxDelta(faces[fi], ref.data))
                    if (fix.name === 'signals-smooth-filter.dsl') {
                        const raw = await renderer.pipeline.backend.readPixels('scene_color')
                        filterDelta = Math.max(filterDelta, maxDelta(raw.data, ref.data))
                    }
                }
                renderer.resize(W, H)
                return { faceDeltas, rotatedOrderMaxDelta, filterDelta }
            }

            const runTiledComparison = async (time) => {
                renderer.clearTileRegion()
                renderer.resize(W, H)
                await renderer.render(time)
                const direct = new Uint8Array((await renderer.sceneRenderer.backend.readPixels('scene_color')).data)

                const stitched = new Uint8Array(W * H * 4)
                const offsets = [[0, 0], [tileW, 0], [0, tileH], [tileW, tileH]]
                renderer.resize(tileW, tileH)
                for (const [ox, oy] of offsets) {
                    renderer.setTileRegion({ offset: [ox, oy], fullResolution: [W, H] })
                    await renderer.render(time)
                    const tile = await renderer.sceneRenderer.backend.readPixels('scene_color')
                    for (let y = 0; y < tileH; y++) {
                        const destRow = (H - oy - tileH) + y
                        const srcStart = y * tileW * 4
                        const dstStart = (destRow * W + ox) * 4
                        stitched.set(tile.data.subarray(srcStart, srcStart + tileW * 4), dstStart)
                    }
                }
                renderer.clearTileRegion()
                renderer.resize(W, H)

                if (direct.length !== W * H * 4 || stitched.length !== W * H * 4) {
                    throw new RangeError(`Tiled RGBA buffer length mismatch: ${direct.length} vs ${stitched.length}`)
                }
                let fullMaxDelta = 0
                let seamMaxDelta = 0
                let interiorMaxDelta = 0
                let overOne = 0
                for (let y = 0; y < H; y++) {
                    for (let x = 0; x < W; x++) {
                        const idx = (y * W + x) * 4
                        let d = 0
                        for (let k = 0; k < 4; k++) {
                            const a = direct[idx + k]
                            const b = stitched[idx + k]
                            if (!Number.isFinite(a) || !Number.isFinite(b)) {
                                throw new RangeError(`Non-finite tiled RGBA sample at index ${idx + k}`)
                            }
                            const delta = Math.abs(a - b)
                            if (delta > d) d = delta
                        }
                        if (d > fullMaxDelta) fullMaxDelta = d
                        if (d > 1) overOne++
                        const nearSeam = Math.abs(x - tileW) <= 18 || Math.abs(y - tileH) <= 18
                        if (nearSeam) {
                            if (d > seamMaxDelta) seamMaxDelta = d
                        } else if (d > interiorMaxDelta) {
                            interiorMaxDelta = d
                        }
                    }
                }
                return { direct, fullMaxDelta, seamMaxDelta, interiorMaxDelta, overOne }
            }

            // Data-driven lists so follow-on Phase 1 cards (#422, #418, #421, ...)
            // can add fixtures without duplicating tiled or cubemap harness code.
            const SCREEN_SPACE_ACTIVE_FIXTURES = new Set([
                'bindings-volume-scene.dsl',
                'gi-views.dsl',
                'shadow-views.dsl'
            ])
            // Faces of these hold light that no perspective reference shows.
            const CUBEMAP_ORDER_CASES = ['gi-lamps.dsl', 'gi-bounce.dsl', 'gi-bound.dsl', 'gi-views.dsl', 'gi-volume.dsl', 'gi-full.dsl', 'shadow-views.dsl'].map(fixture => ({ fixture, time: 0.25 }))
            const CUBEMAP_REF_CASES = [
                { fixture: 'fog-linear.dsl', time: 0 },
                // A face gathers bounced light from all six directions, and its
                // reference from one. Here no surface lies within the radius of
                // another, so that the light of lamps is left, and a trace that
                // curved surfaces bounce onto themselves.
                { fixture: 'gi-lamps.dsl', time: 0.25, edit: [['gi()', 'gi(radius: 0.01)'], ['id: "floor"', 'id: "floor", pos: [0, -0.05, 0]']] },
                // World light is the same for every view, so a face needs no edit.
                { fixture: 'gi-world.dsl', time: 0.25 },
                { fixture: 'shadow-sun.dsl', time: 0 },
                { fixture: 'shadow-lights.dsl', time: 0.25 },
                { fixture: 'shadow-bound.dsl', time: 0.4 },
                { fixture: 'bindings-light.dsl', time: 0.25 },
                { fixture: 'instancing-basic.dsl', time: 0.25 },
                { fixture: 'iterate-nested.dsl', time: 0.25 }
            ]

            let realizedBackend = null
            const summary = {}
            const redCoverage = data => {
                let upper = 0, lower = 0
                for (let i = 0; i < data.length; i += 4) {
                    if (data[i] <= 0 || data[i + 1] || data[i + 2]) continue
                    if (i < data.length / 2) upper++
                    else lower++
                }
                return { upper, lower }
            }

            const { loadSceneTriangles, instanceGeometry, replaceDuringExport } = await import('/shaders/tests/helpers/scene-geometry.mjs')
            for (const fix of fixtures) {
                await prepare(fix.dsl)
                realizedBackend = renderer.pipeline.backend.getName().toLowerCase()
                if (realizedBackend !== backend) {
                    throw new Error(`Backend fallback forbidden: requested ${backend}, realized ${realizedBackend}`)
                }

                if (fix === fixtures[0]) await loadSceneTriangles(renderer)
                // 1. Direct, seek determinism, and 2x2 tiled export at t=0.25
                //    Only tile programs that computeProgramOverlap() classifies
                //    as tileable (scenes reading 2D surface(oN) or environment(oN)
                //    fail closed with canTile: false per GAP-146).
                const tiling = computeProgramOverlap(fix.dsl)
                if (['camera-relief.dsl', 'iterate-print.dsl'].includes(fix.name) || fix.name.startsWith('relief-')) await renderer.render(0.25)
                let tiled
                if (tiling.canTile) {
                    tiled = await runTiledComparison(0.25)
                } else {
                    renderer.clearTileRegion()
                    renderer.resize(W, H)
                    await renderer.render(0.25)
                    const direct = new Uint8Array((await renderer.sceneRenderer.backend.readPixels('scene_color')).data)
                    tiled = { direct, fullMaxDelta: null, seamMaxDelta: null, interiorMaxDelta: null }
                }
                if (fix.name.startsWith('forward-depth')) {
                    const rgb = (x, y) => {
                        const i = (y * W + x) * 4
                        return tiled.direct.subarray(i, i + 3)
                    }
                    const left = rgb(40, 40)
                    const right = rgb(88, 40)
                    if (left[0] || left[1] === 0 || left[2] || right[0] || right[1] !== left[1] || right[2] === 0 ||
                        rgb(40, 88).some(Boolean) || rgb(88, 88).some(Boolean)) {
                        throw new Error(`${fix.name} depth or orientation mismatch: upper left ${left}, upper right ${right}`)
                    }
                }
                if (fix.name === 'tile-occluder') {
                    const gray = x => tiled.direct[(60 * W + x) * 4]
                    if (gray(63) >= gray(40)) throw new Error('Expected ambient occlusion at the tile edge')
                }
                await renderer.render(0.75)
                await renderer.render(0.25)
                const seekBack = new Uint8Array((await renderer.sceneRenderer.backend.readPixels('scene_color')).data)
                if (seekBack.length !== tiled.direct.length || tiled.direct.length !== W * H * 4) {
                    throw new RangeError('Seek readback buffer length mismatch')
                }
                let seekMaxDelta = 0
                for (let i = 0; i < tiled.direct.length; i++) {
                    if (!Number.isFinite(tiled.direct[i]) || !Number.isFinite(seekBack[i])) {
                        throw new RangeError(`Non-finite seek sample at index ${i}`)
                    }
                    seekMaxDelta = Math.max(seekMaxDelta, Math.abs(tiled.direct[i] - seekBack[i]))
                }

                // 2. Cubemap export determinism (6 faces, repeat exact)
                const faces1 = (await renderer.renderCubemap({ size: 64, time: 0.25 }))
                    .map(f => new Uint8Array(f.data))
                const faces2 = (await renderer.renderCubemap({ size: 64, time: 0.25 }))
                    .map(f => new Uint8Array(f.data))
                let cubemapRepeatDelta = 0
                for (let fi = 0; fi < 6; fi++) {
                    if (faces1[fi].length !== faces2[fi].length || faces1[fi].length !== 64 * 64 * 4) {
                        throw new RangeError(`Cubemap repeat face ${fi} buffer length mismatch`)
                    }
                    for (let i = 0; i < faces1[fi].length; i++) {
                        if (!Number.isFinite(faces1[fi][i]) || !Number.isFinite(faces2[fi][i])) {
                            throw new RangeError(`Non-finite cubemap repeat sample at face ${fi} index ${i}`)
                        }
                        cubemapRepeatDelta = Math.max(cubemapRepeatDelta, Math.abs(faces1[fi][i] - faces2[fi][i]))
                    }
                }

                await renderer.render(0.25)
                const restored = await renderer.sceneRenderer.backend.readPixels('scene_color')
                if (tiled.direct.length !== restored.data.length || tiled.direct.some((v, i) => v !== restored.data[i])) {
                    throw new Error(fix.name + ' main view changed across export')
                }
                if (fix.name === 'geometry-loaded-obj.dsl') {
                    await replaceDuringExport(renderer, fix.dsl, prepare, faces1)
                }
                const isHierarchyFixture = fix.name === 'iterate-print.dsl' ||
                    !/^(fog|gi|shadow|bindings|instancing|iterate)-/.test(fix.name)
                const refs = isHierarchyFixture ? await checkHierarchyCubemapRefs(fix, 0.25, faces1) : {}
                if (renderer.pipeline.backend.gl?.getError()) throw new Error('GL error after ' + fix.name)
                const hasActiveScreenSpace = SCREEN_SPACE_ACTIVE_FIXTURES.has(fix.name)
                summary[fix.name] = {
                    ...refs,
                    coverage: fix.blocker ? { direct: redCoverage(tiled.direct), cube: redCoverage(faces1[FACE_NZ]) } : undefined,
                    seekMaxDelta,
                    canTile: tiling.canTile,
                    tileBlockers: tiling.canTile ? undefined : tiling.blockers.map(b => b.reason),
                    screenSpaceEffectsActive: hasActiveScreenSpace,
                    tileFullMaxDelta: tiled.fullMaxDelta,
                    tileOverOne: tiled.overOne,
                    tileSeamMaxDelta: tiled.seamMaxDelta,
                    tileInteriorMaxDelta: tiled.interiorMaxDelta,
                    edgeSamples: fix.markers ? checkEdges(fix.markers, faces1) : undefined,
                    cubemapFaceCount: faces1.length,
                    cubemapRepeatDelta
                }
            }

            const mirrorFrame = async dsl => {
                renderer.clearTileRegion()
                renderer.resize(W, H)
                await prepare(dsl)
                await renderer.render(0.25)
                const { data } = await renderer.sceneRenderer.backend.readPixels('scene_color')
                return Array.from(data)
            }
            const before = await mirrorFrame(fixtures.find(f => f.name === 'orthographic-mirror').dsl)
            const after = await mirrorFrame(forwardMirror)

            // 3. §2.3 effects-active tile report on fog-linear (ssao: 0.6, reflections: 0.5)
            //    plus tileable ssao: 0, reflections: 0 control on bindings-volume-scene (without environment(o2))
            const fogEffectsActiveDsl = fixtures
                .find(f => f.name === 'fog-linear.dsl').dsl
                .replace('ssao: 0,', 'ssao: 0.6,')
                .replace('reflections: 0,', 'reflections: 0.5,')
            await prepare(fogEffectsActiveDsl)
            const fogActiveTiled = await runTiledComparison(0.25)

            const instancingEffectsActiveDsl = fixtures
                .find(f => f.name === 'instancing-basic.dsl').dsl
                .replace('ssao: 0,', 'ssao: 0.6,')
                .replace('reflections: 0,', 'reflections: 0.5,')
            await prepare(instancingEffectsActiveDsl)
            const instancingActiveTiled = await runTiledComparison(0.25)

            const geometryActive = {}
            for (const fix of fixtures.filter(f => f.name.startsWith('geometry-'))) {
                await prepare(fix.dsl.replace('ssao: 0,', 'ssao: 0.6,').replace('reflections: 0,', 'reflections: 0.5,'))
                const { fullMaxDelta, seamMaxDelta, interiorMaxDelta } = await runTiledComparison(0.25)
                geometryActive[fix.name] = { fullMaxDelta, seamMaxDelta, interiorMaxDelta }
            }

            const volEffectsOffDsl = fixtures
                .find(f => f.name === 'bindings-volume-scene.dsl').dsl
                .replace('gradient().write(o2)\n', '')
                .replace(/reflections:\s*osc\([^)]*\),/, 'reflections: 0,')
                .replace(/ssao:\s*osc\([^)]*\),/, 'ssao: 0,')
                .replace(/\s*environment\(o2,[^)]*\)\),\n/, '\n')
            await prepare(volEffectsOffDsl)
            const volOffCanTile = computeProgramOverlap(volEffectsOffDsl).canTile
            const volOffTiled = await runTiledComparison(0.25)

            // 4. §2.3 per-face cubemap perspective references + rotated face-order
            //    invariance (6 faces compared against standalone square 90-deg
            //    perspective renders at identical position, orientation, and
            //    clipping planes, plus rotated [3,4,5,0,1,2] capture order).
            const checkCubemapPerspectiveRefs = async (baseDsl, time, references = true) => {
                await prepare(baseDsl)
                renderer.resize(64, 64)
                const cubeFaces = (await renderer.renderCubemap({ size: 64, time }))
                    .map(f => new Uint8Array(f.data))
                const cam = renderer.sceneTree.camera
                const pos = [...(cam.pos ?? cam.position)]
                const near = cam.near
                const far = cam.far

                // Rotated face order check via SceneRenderer directly
                const sr = renderer.sceneRenderer
                sr.resize(64, 64)
                sr.beginCubemapExport()
                let rotatedOrderMaxDelta = 0
                try {
                    for (const fi of [3, 4, 5, 0, 1, 2]) {
                        await sr.renderCubemapFace(renderer.sceneTree, renderer.clock, fi, 'scene_color')
                        const rotImg = await sr.backend.readPixels('scene_color')
                        if (rotImg.data.length !== cubeFaces[fi].length || rotImg.data.length !== 64 * 64 * 4) {
                            throw new RangeError(`Rotated cubemap face ${fi} buffer length mismatch`)
                        }
                        for (let i = 0; i < rotImg.data.length; i++) {
                            if (!Number.isFinite(cubeFaces[fi][i]) || !Number.isFinite(rotImg.data[i])) {
                                throw new RangeError(`Non-finite rotated cubemap sample at face ${fi} index ${i}`)
                            }
                            rotatedOrderMaxDelta = Math.max(rotatedOrderMaxDelta, Math.abs(cubeFaces[fi][i] - rotImg.data[i]))
                        }
                    }
                } finally {
                    sr.endCubemapExport()
                }

                const perFaceMaxDelta = []
                for (let fi = 0; references && fi < CUBE_FACES.length; fi++) {
                    const f = CUBE_FACES[fi]
                    const target = [pos[0] + f.forward[0], pos[1] + f.forward[1], pos[2] + f.forward[2]]
                    const up = [-f.up[0], -f.up[1], -f.up[2]]
                    const refDsl = baseDsl.replace(
                        /camera\([^)]*\)/,
                        `camera(fov: 90, near: ${near}, far: ${far}, pos: [${pos.join(', ')}], target: [${target.join(', ')}], up: [${up.join(', ')}])`
                    )
                    await prepare(refDsl)
                    renderer.resize(64, 64)
                    await renderer.render(time)
                    const refImg = await renderer.sceneRenderer.backend.readPixels('scene_color')
                    if (refImg.data.length !== cubeFaces[fi].length || refImg.data.length !== 64 * 64 * 4) {
                        throw new RangeError(`Perspective reference face ${fi} buffer length mismatch`)
                    }
                    let d = 0
                    for (let i = 0; i < refImg.data.length; i++) {
                        if (!Number.isFinite(cubeFaces[fi][i]) || !Number.isFinite(refImg.data[i])) {
                            throw new RangeError(`Non-finite perspective reference sample at face ${fi} index ${i}`)
                        }
                        d = Math.max(d, Math.abs(cubeFaces[fi][i] - refImg.data[i]))
                    }
                    perFaceMaxDelta.push({ face: f.name, maxDelta: d })
                }
                return { perFaceMaxDelta, rotatedOrderMaxDelta }
            }

            const cubemapPerspectiveRefs = {}
            const cubemapFaceOrder = {}
            for (const { fixture, time } of CUBEMAP_ORDER_CASES) {
                const found = fixtures.find(f => f.name === fixture)
                if (!found) throw new Error(`missing fixture ${fixture}`)
                cubemapFaceOrder[fixture] = (await checkCubemapPerspectiveRefs(found.dsl, time, false)).rotatedOrderMaxDelta
            }
            for (const entry of CUBEMAP_REF_CASES) {
                const found = fixtures.find(f => f.name === entry.fixture)
                if (found) {
                    const dsl = (entry.edit ?? []).reduce((text, [from, to]) => {
                        if (!text.includes(from)) throw new Error(`${entry.fixture} has no ${from}`)
                        return text.replace(from, to)
                    }, found.dsl)
                    cubemapPerspectiveRefs[entry.fixture] = await checkCubemapPerspectiveRefs(dsl, entry.time)
                }
            }

            await renderer.dispose()
            return {
                realizedBackend,
                before, after,
                gpuErrors,
                summary,
                geometryActive,
                effectsActiveTileChecks: {
                    'fog-linear.dsl (ssao: 0.6, reflections: 0.5)': {
                        tileFullMaxDelta: fogActiveTiled.fullMaxDelta,
                        tileSeamMaxDelta: fogActiveTiled.seamMaxDelta,
                        tileInteriorMaxDelta: fogActiveTiled.interiorMaxDelta
                    },
                    'instancing-basic.dsl (ssao: 0.6, reflections: 0.5)': {
                        tileFullMaxDelta: instancingActiveTiled.fullMaxDelta,
                        tileSeamMaxDelta: instancingActiveTiled.seamMaxDelta,
                        tileInteriorMaxDelta: instancingActiveTiled.interiorMaxDelta
                    },
                    'bindings-volume-scene.dsl (ssao: 0, reflections: 0, tileable)': {
                        canTile: volOffCanTile,
                        tileFullMaxDelta: volOffTiled.fullMaxDelta,
                        tileSeamMaxDelta: volOffTiled.seamMaxDelta,
                        tileInteriorMaxDelta: volOffTiled.interiorMaxDelta
                    }
                },
                cubemapFaceOrder,
                cubemapPerspectiveRefs
            }
        }, { backend: args.backend, fixtures, forwardMirror: FORWARD_MIRROR })

        assert.equal(report.realizedBackend, args.backend)
        const forwardMirror = checkForwardMirror(Uint8Array.from(report.before), Uint8Array.from(report.after))
        const combined = report.summary['phase-two-combined']
        assert.equal(combined.canTile, true, 'The combined scene must exercise all four tiles')
        assert.equal(combined.faceDeltas.length, 6)
        assert.deepEqual(report.gpuErrors, [], `GPU errors: ${JSON.stringify(report.gpuErrors)}`)
        assert.deepEqual(errors, [], `Page/console errors: ${JSON.stringify(errors)}`)

        assert.ok(report.summary['signals-smooth-filter.dsl'].filterDelta > 0, 'The cubemap control must visibly filter a face')
        checkSurfaceInputs(report.summary)
        for (const [name, deltas] of Object.entries(report.geometryActive)) {
            assert.deepEqual(deltas, { fullMaxDelta: 0, seamMaxDelta: 0, interiorMaxDelta: 0 }, name + ' with SSAO and reflections')
        }
        for (const [source, control] of SURFACE_CONTROLS) {
            const original = report.summary[source]
            const solid = report.summary[control]
            assert.equal(original.canTile, false, source + ' requires the full-frame surface')
            assert.equal(solid.canTile, true, control + ' must exercise tiled export')
            assert.ok(original.faceDeltas && solid.faceDeltas, source + ' and its control require cube references')
        }
        const inputBlockers = new Map(fixtures.filter(f => f.blocker).map(f => [f.name, f.blocker]))
        for (const [name, s] of Object.entries(report.summary)) {
            if (s.faceDeltas !== undefined) {
                if (inputBlockers.has(name)) {
                    assert.equal(s.canTile, false, name + ' requires the full-frame surface')
                    assert.ok(s.tileBlockers.some(reason => reason.includes(inputBlockers.get(name))), name)
                } else if (!s.canTile && (SURFACE_CONTROLS.has(name) || ['camera-relief.dsl', 'iterate-print.dsl'].includes(name))) {
                    assert.ok(s.tileBlockers.some(reason => reason.includes('surface(')), name + ' reads a surface texture')
                } else {
                    assert.equal(s.tileFullMaxDelta, 0, name + ' full frame')
                    assert.equal(s.tileSeamMaxDelta, 0, name + ' seam')
                    assert.equal(s.tileInteriorMaxDelta, 0, name + ' interior')
                }
                assert.deepEqual(s.faceDeltas, Array(6).fill(0), name + ' independent perspective cameras')
                assert.equal(s.rotatedOrderMaxDelta, 0, name + ' rotated capture order')
            }
            assert.equal(s.seekMaxDelta, 0, `${name}: seekMaxDelta must be 0`)
            if (s.canTile && !s.screenSpaceEffectsActive && name.startsWith('shadow-')) {
                // Here one pixel covers some twenty texels of a map. The rasterizer moves a corner by 1/256 of a
                // pixel in a tile, and the edge of a shadow with it. So few pixels may leave the level.
                assert.ok(s.tileFullMaxDelta <= 6 && s.tileOverOne <= 2, `${name}: ${s.tileOverOne} pixels of a tile are more than a level apart, at most ${s.tileFullMaxDelta}`)
            } else if (s.canTile && !s.screenSpaceEffectsActive) {
                assert.ok(s.tileFullMaxDelta <= 1, `${name}: tileFullMaxDelta=${s.tileFullMaxDelta} (expected <= 1 with ssao=0, reflections=0)`)
            } else if (!s.canTile) {
                assert.ok(Array.isArray(s.tileBlockers) && s.tileBlockers.length > 0, `${name}: non-tileable fixture must report tiling blockers`)
            }
            assert.equal(s.cubemapFaceCount, 6, `${name}: cubemap must produce 6 faces`)
            assert.equal(s.cubemapRepeatDelta, 0, `${name}: cubemap repeat must be exact`)
        }
        const volOffCheck = report.effectsActiveTileChecks['bindings-volume-scene.dsl (ssao: 0, reflections: 0, tileable)']
        assert.equal(volOffCheck.canTile, true, 'tileable volume control must have canTile: true')
        assert.ok(
            volOffCheck.tileFullMaxDelta <= 8,
            `bindings-volume-scene smooth-volume tileable control must stitch within §2.3 smooth-volume ceiling 8 (got ${volOffCheck.tileFullMaxDelta})`
        )
        for (const [name, delta] of Object.entries(report.cubemapFaceOrder)) {
            assert.equal(delta, 0, `${name}: rotated cubemap face order must match default order (got ${delta})`)
        }
        for (const [name, entry] of Object.entries(report.cubemapPerspectiveRefs)) {
            assert.equal(entry.rotatedOrderMaxDelta, 0, `${name}: rotated cubemap face order must match default order (got ${entry.rotatedOrderMaxDelta})`)
            assert.equal(entry.perFaceMaxDelta.length, 6)
            const ceiling = name === 'gi-lamps.dsl' ? 1 : 0
            for (const f of entry.perFaceMaxDelta) {
                assert.ok(f.maxDelta <= ceiling, `${name} cubemap face ${f.face} must match its standalone 90-deg square perspective reference (got ${f.maxDelta})`)
            }
        }

        console.log(JSON.stringify({
            runner: 'run_scene_composition_exports',
            backend: report.realizedBackend,
            summary: report.summary,
            forwardMirror,
            geometryActive: report.geometryActive,
            effectsActiveTileChecks: report.effectsActiveTileChecks,
            cubemapFaceOrder: report.cubemapFaceOrder,
            cubemapPerspectiveRefs: report.cubemapPerspectiveRefs
        }, null, 2))
    } finally {
        await context.close()
    }
    })
}

if (isDirectEntry()) {
    main().catch((err) => {
        console.error(err?.stack || err?.message || String(err))
        process.exit(1)
    })
}
