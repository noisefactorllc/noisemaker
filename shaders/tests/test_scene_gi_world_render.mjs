#!/usr/bin/env node
/**
 * gi() with world light on WebGL2 and WebGPU, against rays on the CPU.
 *
 * The rays of the probes meet every primitive where the engine's own triangles stand. The
 * light at many places equals what a tracer on the CPU finds with 1,024 rays from each, in
 * rooms, yards and a hall. None passes a wall. It stays when its source leaves the picture,
 * keeps steady under a pan, a turning sun and a moving lamp, and is the same at any size of
 * the scene. With "full" each part has its own share, and no surface jumps when a source goes
 * from one to the other. Rays that are kept equal new ones, and seeks repeat, bit for bit.
 * Tiles match. Loaded meshes and volumes take the light.
 *
 *   node shaders/tests/test_scene_gi_world_render.mjs [--backend webgl2|webgpu] [--only text]
 */
import assert from 'node:assert/strict'

import { WorldBodies } from '../src/rendering/world-bodies.js'
import { WorldGrid } from '../src/rendering/world-grid.js'
import { withScenePage } from './helpers/scene-gi-page.mjs'
import { add, cross, dot, scale, sceneAt, sceneTriangles, shadingNormal, sub, Tracer, unit } from './helpers/scene-rays.mjs'

const [WIDTH, HEIGHT] = [320, 180]
const argument = name => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : null)
const only = argument('--backend')
const wanted = argument('--only') ?? ''
const BACKENDS = ['webgl2', 'webgpu'].filter(name => only === null || name === only)
assert.ok(BACKENDS.length > 0, `unknown backend ${only}`)

const program = (children, ambient = 0) => `search synth
scene(ambient: ${ambient}, ssao: 0, reflections: 0, background: [0, 0, 0],
  ${children.flat(Infinity).join(',\n  ')}
).write(o0)
render(o0)
`
const paint = color => `.material(solid(color: [${color ?? [0.8, 0.8, 0.8]}]))`
const box = (id, size, pos, color, more = '') => `mesh("box", id: "${id}", size: [${size}], pos: [${pos}]${more})${paint(color)}`
const ball = (id, radius, pos, color) => `mesh("sphere", id: "${id}", radius: ${radius}, pos: [${pos}])${paint(color)}`
const sun = (dir, intensity = 3) => `light(type: "directional", dir: [${dir}], intensity: ${intensity}, shadow: true)`
const eye = (fov, pos, target, more = '') => `camera(fov: ${fov}, pos: [${pos}], target: [${target}]${more})`
const [RED, GREEN, BLUE] = [[0.8, 0.12, 0.08], [0.1, 0.5, 0.15], [0.12, 0.2, 0.7]]

const grids = new Map()
/** The grid of a scene that stands still. */
function gridOf(dsl) {
    if (!grids.has(dsl)) {
        const grid = new WorldGrid()
        grid.fit(new WorldBodies().collect(sceneAt(dsl).getMeshNodes()))
        grids.set(dsl, grid)
    }
    return grids.get(dsl)
}

const TILE = 32
/** Where a probe stands. */
const probePlace = ({ first, step, many }, probe) => [probe % many[0], Math.floor(probe / many[0]) % many[1], Math.floor(probe / (many[0] * many[1]))].map((cell, k) => first[k] + cell * step)
/** The way of a ray, by its texel in the tile of a probe. */
function rayWay(x, y) {
    const [u, w] = [x, y].map(v => (v + 0.5) / TILE * 2 - 1)
    const up = 1 - Math.abs(u) - Math.abs(w)
    const side = v => (v < 0 ? -1 : 1)
    return unit(up < 0 ? [(1 - Math.abs(w)) * side(u), up, (1 - Math.abs(u)) * side(w)] : [u, up, w])
}

let failures = 0
const check = async (name, work) => {
    if (!name.includes(wanted)) return
    const start = Date.now()
    try {
        console.log(`PASS ${name}${await work() ?? ''} (${((Date.now() - start) / 1000).toFixed(1)} s)`)
    } catch (error) {
        failures++
        console.error(`FAIL ${name}: ${error.message}`)
    }
}

// --- What the rays meet ---

/** Every primitive, as it stands on the floor of a hall. */
const KINDS = [
    ['box', 'size: [0.9, 1.4, 0.6]'], ['plane', 'width: 1.6, height: 1.1'], ['grid', 'width: 1.6, height: 1.1'],
    ['sphere', 'radius: 0.7'], ['icosphere', 'radius: 0.7'], ['cylinder', 'radius: 0.5, height: 1.4'], ['cone', 'radius: 0.6, height: 1.4'],
    ['capsule', 'radius: 0.4, height: 1.6'], ['torus', 'radius: 0.6, tube: 0.2']
]
const COARSE = [
    ['sphere', 'radius: 0.7, segments: 6'], ['sphere', 'radius: 0.7, segments: 12'], ['icosphere', 'radius: 0.7, subdivisions: 0'], ['icosphere', 'radius: 0.7, subdivisions: 1'],
    ['cylinder', 'radius: 0.5, height: 1.4, segments: 9'], ['cone', 'radius: 0.6, height: 1.4, segments: 10'],
    ['capsule', 'radius: 0.4, height: 1.6, segments: 6, rings: 2'], ['torus', 'radius: 0.6, tube: 0.2, segments: 8, tubeSegments: 5']
]
const FLAT = [3, 4, 5, 8].flatMap(sides => [['cylinder', `radius: 0.6, height: 1.4, segments: ${sides}`], ['cone', `radius: 0.7, height: 1.4, segments: ${sides}`]])
// Turned, stretched, mirrored, and sheared by a stretched group around a turned mesh.
const TURNS = [
    mesh => mesh('rot: [20, 40, 10]'), mesh => mesh('scale: [1.5, 0.6, 1]'), mesh => mesh('rot: [0, 30, 50], scale: [-1, 1.2, 0.8]'),
    (mesh, place) => `group(pos: [${place}], scale: [1.4, 0.7, 1], ${mesh('rot: [15, 0, 35]', [0, 0, 0])})`
]
// Pressed to a sheet, by a scale of their own or by a group above a turned mesh. A sheet that is
// pressed along itself is a line, and nothing meets it. The engine refuses a copy with a scale of 0.
const PRESSES = [
    mesh => mesh('scale: [1.3, 0, 1]'), (mesh, place) => `group(pos: [${place}], scale: [1, 0, 1], ${mesh('rot: [30, 40, 10]', [0, 0, 0])})`,
    (mesh, place) => `group(pos: [${place}], rot: [20, 10, 50], group(scale: [1, 1.2, 0], ${mesh('rot: [15, 70, 35]', [0, 0, 0])}))`, mesh => mesh('rot: [0, 25, 60], scale: [0, 1, 1.2]')
]
const hall = (kinds, copied, turns = TURNS) => {
    const bodies = kinds.flatMap(([kind, measures], i) => turns.map((turn, j) => {
        const place = [i * 2.4 - 9.6, 1.2 + (i + j) % 2 * 0.7, j * 2.4 - 3.6]
        const text = turn((more, pos = place) => `mesh("${kind}", id: "${copied ? 'copy' : 'one'}-${i}-${j}", ${measures}, pos: [${pos}], ${more})${paint()}`, place)
        return copied ? `replicate(copies: 2, translation: [0, 2.3, 0], ${text})` : text
    }))
    return program([eye(60, [0, 5, 14], [0, 1, 0]), 'gi(mode: "world")', box('floor', [26, 0.2, 14], [0, -0.1, 0]), bodies])
}
/**
 * A ray counts as apart when it meets something on one side only, or when its two ways differ by
 * more than 2 percent of the size of a body and what the table allows between the smooth shape
 * and its triangles. The difference counts across the surface, but for a ray that grazes it at
 * less than 0.1 of its length.
 */
const SIZE = 1.4

// --- The light that arrives ---

/** Two directions at right angles to a third. */
function sides(normal) {
    const a = unit(cross(normal, Math.abs(normal[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]))
    return [a, cross(a, normal)]
}

/**
 * What a sun and the ambient light send to surfaces and these send on, once, on the engine's own
 * triangles. The light is that of a white surface at the point.
 */
class Reference {
    constructor(dsl) {
        const tree = sceneAt(dsl)
        this.tracer = new Tracer(sceneTriangles(tree))
        this.colors = new Map(tree.getMeshNodes().map(node => [node.id, tree.materials[node.materialId].baseColor]))
        this.sheets = new Set(tree.getMeshNodes().filter(node => node.meshType === 'plane' || node.meshType === 'grid').map(node => node.id))
        this.ambient = tree.settings.ambient
        const light = tree.lights.find(({ lightType }) => lightType === 'directional')
        this.sun = light && { way: unit(light.worldDirection ?? light.direction), color: light.color.map(v => v * light.intensity) }
    }

    /** The light that leaves the place where a ray ends. */
    sent({ point, triangle }, way) {
        const back = dot(triangle.normal, way) > 0
        if (back && !this.sheets.has(triangle.id)) return null
        const color = this.colors.get(triangle.id)
        return this.sunlight(triangle, point, back ? -1 : 1).map((v, k) => color[k] * (v + 0.96 * this.ambient))
    }

    sunlight(triangle, point, side) {
        if (!this.sun) return [0, 0, 0]
        // The engine lights a triangle with the normals of its corners.
        const normal = scale(shadingNormal(triangle, point), side)
        const outer = scale(triangle.normal, side)
        const high = -dot(normal, this.sun.way)
        if (high <= 0 || dot(outer, this.sun.way) >= 0 || this.tracer.hit(add(point, outer, 1e-4), scale(this.sun.way, -1), { any: true })) return [0, 0, 0]
        const fresnel = 0.04 + 0.96 * (1 - dot(unit(sub(normal, this.sun.way)), normal)) ** 5
        return this.sun.color.map(v => v * high * (1 - fresnel) / Math.PI)
    }

    /** What arrives at a point. only: which hits count. */
    at(point, normal, rays = 1024, only = null) {
        const [a, b] = sides(normal)
        const sum = [0, 0, 0]
        const from = add(point, normal, 1e-3)
        for (let i = 0; i < rays; i++) {
            const [u, turn] = [(i + 0.5) / rays, 2 * Math.PI * (i * 0.6180339887498949 % 1)]
            const way = add(add(scale(a, Math.sqrt(u) * Math.cos(turn)), b, Math.sqrt(u) * Math.sin(turn)), normal, Math.sqrt(1 - u))
            const hit = this.tracer.hit(from, way)
            const light = hit && (!only || only(hit)) && this.sent(hit, way)
            if (light) light.forEach((v, k) => { sum[k] += v / rays })
        }
        return sum
    }
}

const GUIDE = ['scene_gi_light_b', 'scene_gi_gbuf_position_emission', 'scene_gi_gbuf_normal_roughness']
/** Places that the guide shows, on a coarse grid of its pixels. */
function guidePlaces([light, positions, normals], step = 11) {
    const places = []
    for (let y = step >> 1; y < light.height; y += step) {
        for (let x = step >> 1; x < light.width; x += step) {
            const at = (y * light.width + x) * 4
            if (!(light.pixels[at + 3] > 0)) continue
            places.push({ at, point: Array.from(positions.pixels.subarray(at, at + 3)), normal: unit([0, 1, 2].map(k => normals.pixels[at + k] * 2 - 1)) })
        }
    }
    return places
}
const brightness = v => v[0] + v[1] + v[2]
/** The total over the expected one, and the middle error of a place that gets more than a trace. */
function compare(image, places, expected) {
    const have = places.map(({ at }) => brightness(image.pixels.subarray(at, at + 3)))
    const want = expected.map(brightness)
    const total = list => list.reduce((a, b) => a + b, 0)
    const off = want.map((v, i) => (v > 0.006 ? Math.abs(have[i] / v - 1) : null)).filter(v => v !== null).sort((a, b) => a - b)
    const colors = [0, 1, 2].map(k => total(places.map(({ at }) => image.pixels[at + k])) / total(expected.map(v => v[k])))
    return { ratio: total(have) / total(want), colors, median: off[off.length >> 1], close: off.filter(v => v <= 0.25).length / off.length, count: off.length }
}
const percent = v => `${(v * 100).toFixed(1)}%`
const told = ({ ratio, median, close, count }) => `${percent(ratio)} of the light, middle error ${percent(median)}, ${percent(close)} of ${count} places within 25%`

// A room that the sun lights through a gap in its roof, as a strip on the floor.
const ROOM = [
    box('floor', [8.4, 0.1, 4.3], [0.05, -0.05, 0]), box('roof-a', [1.6, 0.1, 4.3], [-3.35, 3.05, 0]), box('roof-b', [5.8, 0.1, 4.3], [1.35, 3.05, 0]),
    box('left', [0.1, 3, 4.3], [-4.1, 1.5, 0], RED), box('right', [0.1, 3, 4.3], [4.2, 1.5, 0]), box('back', [8.4, 3, 0.1], [0.05, 1.5, -2.1]), box('front', [8.4, 3, 0.1], [0.05, 1.5, 2.1], GREEN),
    box('table', [1.2, 0.08, 0.7], [0.6, 0.75, -0.9]), box('leg', [0.12, 0.72, 0.12], [0.6, 0.36, -0.9]), ball('globe', 0.3, [0.6, 1.09, -0.9]), box('chest', [0.7, 0.6, 0.6], [-1.3, 0.3, -1.5], BLUE), ball('stone', 0.35, [1.9, 0.35, -0.2])
]
const NOON = sun([0.25, -1, 0.1])
const YARD = [box('ground', [12, 0.1, 12], [0, -0.05, 0]), box('a', [1.4, 2, 1.4], [-1.6, 1, -0.5], RED), box('b', [1.2, 1.2, 1.2], [0.8, 0.6, 0.4], GREEN), box('c', [3, 2.4, 0.3], [0.6, 1.2, -2.2]), ball('d', 0.5, [-0.3, 0.5, 1.2])]
const VIEWS = {
    'a room with the lit strip in the frame': [eye(70, [3.6, 1.8, 1.5], [-1.5, 0.8, -0.6]), NOON, ROOM],
    'the same room with the strip behind the camera': [eye(70, [-0.9, 1.5, 0.9], [3, 0.7, -1.2]), NOON, ROOM],
    'an open yard': [eye(50, [0.5, 4, 7], [-0.3, 0.6, -0.4]), sun([0.5, -1, -0.45]), YARD],
    'a turned yard before a parented orthographic camera': [`group(rot: [17, 0, 23], camera(projection: "orthographic", height: 6, pos: [0.5, 4, 7], target: [-0.3, 0.6, -0.4]), ${sun([0.5, -1, -0.45])}, ${YARD.join(', ')})`],
    'one ball on a wide floor': [eye(45, [0.5, 3, 6.5], [0, 0.6, 0]), sun([0.6, -1, -0.5]), box('ground', [40, 0.1, 40], [0, -0.05, 0]), ball('ball', 1, [1.3, 0.7, 0.4])],
    // The triangles of the rock lie deep inside the round shape that the rays meet.
    'bodies with few sides': [eye(45, [0.5, 3, 6.5], [0, 0.6, 0]), sun([0.6, -1, -0.5]), box('ground', [10, 0.1, 10], [0, -0.05, 0]),
        `mesh("cone", id: "pyramid", radius: 1.4, height: 1.6, segments: 6, pos: [-1.8, 0.8, 0])${paint(RED)}`, `mesh("icosphere", id: "rock", radius: 1, subdivisions: 1, pos: [1.3, 0.7, 0.4])${paint()}`,
        `mesh("cylinder", id: "post", radius: 0.5, height: 2.4, segments: 4, pos: [0, 1.2, -1.8])${paint(GREEN)}`],
    // The plane of the ramp goes through the middle of the strip. So half of the strip stands below the horizon of each of its points.
    'a ramp whose horizon cuts the lit strip': [eye(42, [-0.9, 2.6, 0.4], [1.9, 1.75, 0]), sun([0.25, -1, 0.1], 60), ROOM.slice(0, 7), box('ramp', [3.2, 0.1, 3.4], [1.925, 1.8, 0], undefined, ', rot: [0, 0, 30]')],
    // Two towers far away stretch the grid. The probes stand 6 units apart, and a table and a shelf lie between them.
    // When no patch opens into its rays, the light here is far off.
    'a hall of 60 units with things between its probes': [eye(55, [6, 3, 9], [-1, 0.8, -1]), sun([0.4, -1, -0.3]), box('floor', [60, 0.2, 60], [0, -0.1, 0]), box('tower-a', [6, 20, 6], [-24, 10, -24]), box('tower-b', [6, 12, 6], [24, 6, 22], RED), box('wall', [9, 3, 0.3], [0, 1.5, -5], RED),
        box('top', [3, 0.12, 1.6], [0, 1, 0]), box('leg-a', [0.15, 0.94, 1.4], [-1.4, 0.47, 0]), box('leg-b', [0.15, 0.94, 1.4], [1.4, 0.47, 0]),
        box('shelf-back', [2.4, 2.4, 0.1], [-3, 1.2, -3]), box('shelf-a', [2.4, 0.1, 0.8], [-3, 0.1, -2.55]), box('shelf-b', [2.4, 0.1, 0.8], [-3, 1.2, -2.55]), box('shelf-c', [2.4, 0.1, 0.8], [-3, 2.35, -2.55]), box('shelf-l', [0.1, 2.4, 0.8], [-4.2, 1.2, -2.55]), box('shelf-r', [0.1, 2.4, 0.8], [-1.8, 1.2, -2.55]), ball('globe', 0.4, [2.6, 0.4, -1.4], BLUE)],
    // The ambient light reaches every face. In the corners a patch joins two of them.
    'a closed room with light on every face': [eye(75, [1.7, 1.7, 1.6], [-1, 1, -1]), box('floor', [4, 0.1, 4], [0, -0.05, 0]), box('roof', [4, 0.1, 4], [0, 3.05, 0], [0.2, 0.2, 0.2]), box('left', [0.1, 3, 4], [-2.05, 1.5, 0], RED), box('right', [0.1, 3, 4], [2.05, 1.5, 0], BLUE), box('back', [4, 3, 0.1], [0, 1.5, -2.05], GREEN), box('front', [4, 3, 0.1], [0, 1.5, 2.05])]
}
/** The ambient light of a view. */
const ambientOf = name => (name.includes('every face') ? 0.5 : 0)
const references = new Map()
/** Expected light at the places that the guide shows. One computation serves every mode and backend. */
function expectedAt(key, dsl, places) {
    const kept = references.get(key)
    if (kept && kept.length === places.length && kept.every(({ at }, i) => at === places[i].at)) return kept.map(({ light }) => light)
    const reference = new Reference(dsl)
    const light = places.map(({ point, normal }) => reference.at(point, normal))
    references.set(key, places.map(({ at }, i) => ({ at, light: light[i] })))
    return light
}

// --- Two rooms with a wall between them ---

/**
 * A room that is open to the sun, and a closed one beside it whose surfaces send nothing on. So
 * all light in the closed room has come through the wall.
 * @param {number} width - Of the closed room
 * @param {number} wall - Of the wall between them. With 0 it is a plane.
 * @param {number} shift - Moves both along the grid of the probes
 */
function tworooms({ width, wall, shift = 0, view, near = 0.1 }) {
    const [BLACK, HIGH, DEEP] = [[0, 0, 0], 2.4, 3]
    const left = shift + wall / 2
    const right = left + width
    const middle = left + width / 2
    const between = wall > 0
        ? box('between', [wall, HIGH, DEEP], [shift, HIGH / 2, 0], BLACK)
        : `mesh("plane", id: "between", width: ${HIGH}, height: ${DEEP}, pos: [${shift}, ${HIGH / 2}, 0], rot: [0, 0, -90])${paint(BLACK)}`
    const eyes = view === 'dark'
        ? eye(80, [middle, 1.2, 1.4], [middle, 1.1, -1.5], `, near: ${near}`)
        : eye(70, [shift - 0.6, 1.6, 1.2], [shift - 2.4, 0.6, -0.9])
    const lit = shift - wall / 2
    return [eyes, sun([-0.15, -1, -0.1]), between,
        box('lit-floor', [3, 0.1, DEEP], [lit - 1.5, -0.05, 0]), box('lit-left', [0.1, HIGH, DEEP], [lit - 3.05, HIGH / 2, 0]), box('lit-back', [3, HIGH, 0.1], [lit - 1.5, HIGH / 2, -1.55]), box('lit-front', [3, HIGH, 0.1], [lit - 1.5, HIGH / 2, 1.55]),
        box('dark-floor', [width + 0.1, 0.1, DEEP + 0.2], [middle + 0.05, -0.05, 0], BLACK), box('dark-roof', [width + wall + 0.1, 0.1, DEEP + 0.2], [middle - wall / 2 + 0.05, HIGH + 0.05, 0], BLACK), box('dark-right', [0.1, HIGH, DEEP], [right + 0.05, HIGH / 2, 0], BLACK),
        box('dark-back', [width, HIGH, 0.1], [middle, HIGH / 2, -1.55], BLACK), box('dark-front', [width, HIGH, 0.1], [middle, HIGH / 2, 1.55], BLACK)]
}

// --- Light at the same places in several frames ---

const quantile = (list, share) => list.length ? list.slice().sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(share * list.length))] : NaN
const mean = list => list.reduce((a, b) => a + b, 0) / list.length
/** A parallel view that moves along x by whole pixels of the guide. */
const PIXEL = 5 / HEIGHT
const track = pixels => `camera(projection: "orthographic", height: 5, pos: [${pixels * PIXEL}, 3.4, 7], target: [${pixels * PIXEL}, 1, 0])`
/**
 * How far each place of a frame is from the mean of the frames beside it, in the colour where
 * that is most, over the mean light. The 99th percentile over all places that show a surface in
 * the three frames, without the columns that a pan brings in or takes away.
 */
function flicker(frames, shift = 0) {
    const { width, height } = frames[0]
    const [off, light] = [[], []]
    for (let k = 1; k + 1 < frames.length; k++) {
        for (let y = 0; y < height; y++) {
            for (let x = shift; x < width - shift; x++) {
                const at = [-1, 0, 1].map(j => ({ pixels: frames[k + j].pixels, i: (y * width + x - j * shift) * 4 }))
                if (at.some(({ pixels, i }) => !(pixels[i + 3] > 0))) continue
                let most = 0
                for (let c = 0; c < 3; c++) {
                    const [before, now, after] = at.map(({ pixels, i }) => pixels[i + c])
                    light.push(now)
                    most = Math.max(most, Math.abs(now - (before + after) / 2))
                }
                off.push(most)
            }
        }
    }
    assert.ok(off.length > 10000, `only ${off.length} places`)
    return quantile(off, 0.99) / mean(light)
}

/** A level of 255 of the picture for linear light. */
const shown = v => (v / (1 + v)) ** (1 / 2.2) * 255

/**
 * Where a camera shows a point, in pixels from the bottom left.
 * @param {{pos: number[], target: number[], fov?: number, height?: number}} camera - height: of a parallel view
 * @returns {(points: ArrayLike<number>, at: number, out: number[]) => void}
 */
function viewOf({ pos, target, fov, height }, [width, high]) {
    const forward = unit(sub(target, pos))
    const right = unit(cross(forward, [0, 1, 0]))
    const up = cross(right, forward)
    return (points, at, out) => {
        const [x, y, z] = [points[at] - pos[0], points[at + 1] - pos[1], points[at + 2] - pos[2]]
        const half = height ? height / 2 : (x * forward[0] + y * forward[1] + z * forward[2]) * Math.tan(fov * Math.PI / 360)
        out[0] = width / 2 + (x * right[0] + y * right[1] + z * right[2]) / half * high / 2
        out[1] = high / 2 + (x * up[0] + y * up[1] + z * up[2]) / half * high / 2
    }
}

/**
 * How much of the frame changes by more than 2 levels of 255 from one frame to the next, in any
 * colour, in the pair of frames where that is most. Each place counts with the mean of the 3 by 3
 * pixels around it. A place does not count when the two pixels that show it lie on two sides of a
 * corner, or of an edge of the sunlight: then its normal differs, or its light without gi().
 * @param {{camera: object, light: Float32Array, direct: Float32Array, places: Float32Array, normals: Float32Array}[]} frames
 * @param {number[]} size - Of a frame
 */
function largestJump(frames, size) {
    const [width, height] = size
    // Nothing compares with what is not a number, so a frame must not hold it.
    const finite = values => { assert.ok(values.every(Number.isFinite), 'a frame holds something that is not a number'); return values }
    for (const { direct, places, normals } of frames) [direct, places, normals].forEach(finite)
    const levels = ({ light }) => finite(Float32Array.from(light, shown))
    const [here, there] = [[0, 0], [0, 0]]
    const change = new Float32Array(width * height * 4)
    let [most, compared] = [0, 0]
    let now = levels(frames[0])
    for (let k = 1; k < frames.length; k++) {
        const [from, to] = [frames[k - 1], frames[k]]
        const [before, seenBefore, seenAfter] = [now, viewOf(from.camera, size), viewOf(to.camera, size)]
        now = levels(to)
        // Whether the pixels at i and j show one place. Where nothing stands, and where something
        // else comes before the place, there is nothing to compare.
        const same = (i, j) => {
            for (let c = 0; c < 3; c++) {
                if (Math.abs(to.places[j + c] - from.places[i + c]) > 0.03 || Math.abs(to.normals[j + c] - from.normals[i + c]) > 0.02) return false
                const [a, b] = [from.direct[i + c], to.direct[j + c]]
                if (Math.abs(b - a) > 0.01 * (a + b) + 1e-4) return false
            }
            return true
        }
        change.fill(0)
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const i = (y * width + x) * 4
                seenBefore(from.places, i, here)
                seenAfter(from.places, i, there)
                const [u, v] = [Math.floor(there[0]), Math.floor(there[1])]
                const j = (v * width + u) * 4
                if (!(Math.hypot(here[0] - x - 0.5, here[1] - y - 0.5) <= 1 && u >= 0 && v >= 0 && u < width && v < height) || !same(i, j)) continue
                for (let c = 0; c < 3; c++) change[i + c] = now[j + c] - before[i + c]
                change[i + 3] = 1
                compared++
            }
        }
        let count = 0
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                if (change[(y * width + x) * 4 + 3] === 0) continue
                const sum = [0, 0, 0, 0]
                for (let v = Math.max(y - 1, 0); v <= Math.min(y + 1, height - 1); v++) {
                    for (let u = Math.max(x - 1, 0); u <= Math.min(x + 1, width - 1); u++) {
                        for (let c = 0; c < 4; c++) sum[c] += change[(v * width + u) * 4 + c]
                    }
                }
                if (Math.max(Math.abs(sum[0]), Math.abs(sum[1]), Math.abs(sum[2])) > 2 * sum[3]) count++
            }
        }
        most = Math.max(most, count / (width * height))
    }
    return { most, compared: compared / (frames.length - 1) }
}

/** The light that the rays of each probe bring it, in each colour. */
function probeLight({ width, pixels }, { count, tilesAcross }) {
    const list = []
    for (let probe = 0; probe < count; probe++) {
        const sum = [0, 0, 0]
        for (let y = 0; y < TILE; y++) {
            for (let x = 0; x < TILE; x++) {
                const [u, w] = [x, y].map(v => (v + 0.5) / TILE * 2 - 1)
                const up = 1 - Math.abs(u) - Math.abs(w)
                const part = 4 / (TILE * TILE * Math.PI) / Math.hypot(up, up < 0 ? 1 - Math.abs(w) : u, up < 0 ? 1 - Math.abs(u) : w) ** 3
                const at = ((Math.floor(probe / tilesAcross) * TILE + y) * width + probe % tilesAcross * TILE + x) * 4
                for (let c = 0; c < 3; c++) sum[c] += pixels[at + c] * part
            }
        }
        list.push(sum)
    }
    return list
}
/** The same measure for the probes: the worst probe of all, over the mean light of a probe. */
function probeFlicker(frames, grid) {
    const lists = frames.map(frame => probeLight(frame, grid))
    const all = lists.flat(2)
    let worst = 0
    for (let k = 1; k + 1 < lists.length; k++) {
        lists[k].forEach((sum, probe) => sum.forEach((v, c) => { worst = Math.max(worst, Math.abs(v - (lists[k - 1][probe][c] + lists[k + 1][probe][c]) / 2)) }))
    }
    assert.ok(all.filter(v => v > 0).length > 300, 'the probes must have light')
    return worst / mean(all)
}


await withScenePage(async ({ render, cubemap, problems, page, textures }) => {
    for (const backend of BACKENDS) {
        const draw = async (dsl, targets, options = {}) => render({ backend, width: WIDTH, height: HEIGHT, dsl, targets, ...options })

        for (const [name, kinds, copied, allowed, turns] of [
            ['every primitive', KINDS, false, 0.004], ['every primitive as a copy', KINDS, true, 0.004], ['every primitive that is pressed flat', KINDS, false, 0.004, PRESSES],
            ['cylinders and cones with flat sides', FLAT, false, 0.004], ['round primitives with few segments', COARSE, false, 0.08]
        ]) {
            await check(`${backend}: rays meet ${name} where they meet its triangles`, async () => {
                const dsl = hall(kinds, copied, turns)
                const [ways, normals] = await draw(dsl, ['scene_world_hit_depth', 'scene_world_hit_normal_inside'])
                const grid = gridOf(dsl)
                const tracer = new Tracer(sceneTriangles(sceneAt(dsl)))
                let [met, apart, turned, inside] = [0, 0, 0, 0]
                const count = 40000
                for (let i = 0; i < count; i++) {
                    // Every texel of every probe has a turn before one comes again.
                    const ray = i * 13007 % (grid.count * TILE * TILE)
                    const [probe, x, y] = [Math.floor(ray / (TILE * TILE)), ray % TILE, Math.floor(ray / TILE) % TILE]
                    const at = ((Math.floor(probe / grid.tilesAcross) * TILE + y) * ways.width + probe % grid.tilesAcross * TILE + x) * 4
                    const way = rayWay(x, y)
                    const hit = tracer.hit(probePlace(grid, probe), way)
                    const have = ways.pixels[at]
                    if (!hit && have === 0) continue
                    met++
                    const facing = hit ? Math.abs(dot(hit.triangle.normal, way)) : 0
                    if (!hit || have === 0 || Math.abs(have - hit.t) * Math.max(facing, 0.1) > 0.02 * SIZE + Math.max(normals.pixels[at + 3], 0) * grid.step) {
                        apart++
                        continue
                    }
                    const normal = Array.from(normals.pixels.subarray(at, at + 3))
                    if (Math.abs(dot(normal, way)) > 0.05 && dot(normal, way) > 0) turned++
                    if (normals.pixels[at + 3] < 0) inside++
                }
                const text = `: ${met} of ${count} rays meet something, ${(100 * apart / met).toFixed(2)}% apart from the triangles, ${inside} from an inside`
                assert.ok(met > count / 3 && apart / met < allowed && turned === 0, `${text}, ${turned} normals turned away`)
                return text
            })
        }

        for (const [name, scene] of Object.entries(VIEWS)) {
            for (const mode of ['world', 'full']) {
                await check(`${backend}: light with "${mode}" in ${name}`, async () => {
                    const dsl = program([`gi(mode: "${mode}")`, scene], ambientOf(name))
                    const images = await draw(dsl, GUIDE)
                    const places = guidePlaces(images).filter(({ normal }) => !name.includes('a ramp') || Math.abs(normal[1] - Math.cos(Math.PI / 6)) < 0.05)
                    const result = compare(images[0], places, expectedAt(name, dsl, places))
                    if (name.includes('60 units')) {
                        assert.ok(gridOf(dsl).step > 5, `the probes stand ${gridOf(dsl).step} apart`)
                        // Under the table and in the shelf no pixel sees one of its 8 probes. It asks some farther out.
                        const [{ pixels }] = images
                        let none = 0
                        for (let i = 0; i < pixels.length; i += 4) if (pixels[i + 3] > 0 && brightness(pixels.subarray(i, i + 3)) === 0) none++
                        assert.equal(none, 0, 'pixels without light')
                    }
                    const dark = places.filter(({ at }, i) => brightness(images[0].pixels.subarray(at, at + 3)) === 0 && brightness(references.get(name)[i].light) > 0.006).length
                    let text = `: ${told(result)}, ${dark} dark ones`
                    if (name === 'a closed room with light on every face') {
                        // Beside an edge a few rays hold much of the light. The gather of the picture has its
                        // own losses there.
                        const { step } = gridOf(dsl)
                        const edge = ({ point: [x, y, z] }) => [2 - Math.abs(x), y, 3 - y, 2 - Math.abs(z)].sort((a, b) => a - b)[1] < step / 2
                        const near = places.map((place, i) => ({ ...place, want: brightness(references.get(name)[i].light) })).filter(edge)
                        const close = near.filter(({ at, want }) => Math.abs(brightness(images[0].pixels.subarray(at, at + 3)) / want - 1) < 0.1).length / near.length
                        text += `, near an edge ${percent(close)} of ${near.length} places within 10%`
                        assert.ok(near.length > 60 && (mode === 'full' || close > 0.45), text)
                    }
                    // Such flat light is weak, and the rays of a probe meet its source at few places.
                    const [error, share] = name.includes('a ramp') ? [0.45, 0.3] : [0.2, 0.6]
                    assert.ok(result.count > 250 && Math.abs(result.ratio - 1) < 0.1 && result.median < error && result.close > share && dark < 3, text)
                    return text
                })
            }
        }

        for (const mode of ['world', 'full']) {
            await check(`${backend}: no light passes a wall with "${mode}"`, async () => {
                const cell = 0.45
                const cases = [
                    ...[0, 1, 2, 3, 4, 5].map(i => ({ width: 3, wall: 0.1, shift: i / 6 * cell })),
                    ...[0.9, 0.6, 0.3].flatMap(part => [{ width: part * cell, wall: 0.1, near: 0.01 }, { width: part * cell, wall: 0, near: 0.01 }])
                ]
                // Off the axes, so that the ways also cross the folds of the octahedron.
                cases.push({ width: 3, wall: 0.1, turn: '17, 31, 9' })
                const least = []
                for (const { turn, ...one } of cases) {
                    const rooms = view => (turn ? `group(rot: [${turn}], ${tworooms({ ...one, view }).join(', ')})` : tworooms({ ...one, view }))
                    const [dark] = await draw(program([`gi(mode: "${mode}")`, rooms('dark')]), ['scene_gi_light_b'])
                    const [lit] = await draw(program([`gi(mode: "${mode}")`, rooms('lit')]), ['scene_gi_light_b'])
                    const light = image => image.pixels.filter((v, i) => i % 4 < 3 && image.pixels[i - i % 4 + 3] > 0)
                    const [through, beside] = [light(dark), light(lit)]
                    assert.ok(through.length > 100000 && through.every(v => v === 0), `${JSON.stringify(one)}: ${through.filter(v => v > 0).length} of ${through.length} values are not 0, up to ${through.reduce((a, b) => Math.max(a, b), 0)}`)
                    least.push(mean(Array.from(beside)))
                }
                assert.ok(Math.min(...least) > 0.03, `the open room must be lit (${least.map(v => v.toFixed(3))})`)
                return `: ${cases.length} pairs of rooms, exactly 0 behind the wall and ${Math.min(...least).toFixed(3)} or more before it`
            })

            await check(`${backend}: light with "${mode}" stays when its source leaves the picture`, async () => {
                // A corridor. On its left end the sun comes through a gap in the roof onto a red wall, or a lamp stands before it.
                const lamp = [-2.7, 1.2, -0.5]
                const corridor = [box('floor', [16, 0.1, 6], [4, -0.05, 0]), box('wall', [0.2, 3.2, 6], [-3.6, 1.5, 0], RED), box('back', [16, 3.2, 0.2], [4, 1.5, -3]), box('end', [0.2, 3.2, 6], [12, 1.5, 0]), box('roof', [13.6, 0.1, 6], [5.2, 3.1, 0]),
                    box('block', [0.8, 1.2, 0.8], [2.6, 0.6, -1.2]), ball('ball', 0.5, [4.4, 0.5, -0.8], BLUE)]
                const sources = {
                    'the sun on a wall': [sun([-1, -0.7, 0.1])],
                    'a lamp and the wall that it lights': [`mesh("sphere", id: "lamp", radius: 0.2, pos: [${lamp}])${paint([1, 1, 1]).slice(0, -1)}.emit(strength: 40))`]
                }
                /** A parallel view toward that wall, which moves by whole pixels of the guide to its own right. */
                const right = unit([7, 0, -3])
                const passing = pixels => {
                    const [pos, target] = [[3, 2.6, 7], [0, 1.2, 0]].map(point => add(point, right, pixels * PIXEL))
                    return `camera(projection: "orthographic", height: 5, pos: [${pos}], target: [${target}])`
                }
                const text = []
                for (const [name, source] of Object.entries(sources)) {
                    // The pattern of the gather comes back after 24 pixels, so each place has the same turn in it.
                    const steps = 144
                    const scene = offset => program([`gi(mode: "${mode}")`, passing(offset), source, corridor])
                    const views = [await draw(scene(0), [...GUIDE, 'scene_lit_color']), await draw(scene(steps), [...GUIDE, 'scene_lit_color'])]
                    const reference = new Reference(scene(0))
                    const { width, height } = views[0][0]
                    const margin = (width - WIDTH) / 2
                    /** Whether a place in the corridor is a source of the light: what the sun reaches, or the lamp and its wall. */
                    const lit = (view, x, y) => {
                        const at = (y * width + x) * 4
                        const point = Array.from(view[1].pixels.subarray(at, at + 3))
                        if (!(view[0].pixels[at + 3] > 0) || point[1] > 3) return null
                        if (!reference.sun) return point[0] < -3.45 || Math.hypot(...sub(point, lamp)) < 0.25
                        const normal = unit([0, 1, 2].map(k => view[2].pixels[at + k] * 2 - 1))
                        return dot(normal, reference.sun.way) < 0 && !reference.tracer.hit(add(point, normal, 0.02), scale(reference.sun.way, -1), { any: true })
                    }
                    const count = view => {
                        let sum = 0
                        for (let y = 2; y < height; y += 5) for (let x = 2; x < width; x += 5) if (lit(view, x, y)) sum++
                        return sum
                    }
                    const seen = views.map(count)
                    assert.ok(seen[0] > 60 && seen[1] === 0, `${name}: the lit surfaces must leave the guide (${seen} places)`)
                    const [off, light, whole] = [[], [], []]
                    // The guide is wider than the frame. At its sides the filter has fewer pixels to read.
                    for (let y = 1; y < height; y += 3) {
                        for (let x = margin + 1; x < width - steps - margin; x += 3) {
                            const [i, j] = [(y * width + x + steps) * 4, (y * width + x) * 4]
                            if (lit(views[0], x + steps, y) !== false || lit(views[1], x, y) !== false) continue
                            for (let c = 0; c < 3; c++) {
                                light.push(views[0][0].pixels[i + c])
                                off.push(Math.abs(views[0][0].pixels[i + c] - views[1][0].pixels[j + c]))
                            }
                            // The same place in the frame, with all of its light.
                            const [a, b] = [x + steps, x].map(v => (((y - (height - HEIGHT) / 2) | 0) * WIDTH + v - margin) * 4)
                            if (y < (height - HEIGHT) / 2 || y >= (height + HEIGHT) / 2 || x + steps >= width - margin) continue
                            for (let c = 0; c < 3; c++) whole.push([views[0][3].pixels[a + c], views[1][3].pixels[b + c]])
                        }
                    }
                    const apart = quantile(off, 0.99) / mean(light)
                    const all = quantile(whole.map(([a, b]) => Math.abs(a - b)), 0.99) / mean(whole.map(([a]) => a))
                    text.push(`${name}: ${off.length / 3} places in the shade keep their light within ${percent(apart)} of its mean of ${mean(light).toFixed(3)} at the 99th percentile, and the picture within ${percent(all)}`)
                    assert.ok(off.length > 6000 && mean(light) > 0.002 && apart < 0.02 && all < 0.02, text.at(-1))
                }
                return `: ${text.join('. ')}`
            })
        }

        await check(`${backend}: the light is as steady as that of the picture`, async () => {
            const modes = ['screen', 'world', 'full']
            const frames = async (dsl, target = 'scene_gi_light_b') => {
                const list = []
                for (let k = 0; k < 5; k++) list.push((await draw(dsl(k), [target]))[0])
                return list
            }
            const lampAt = x => `mesh("sphere", id: "lamp", radius: 0.25, pos: [${x}, 1.8, 1]).material(solid(color: [1, 1, 1]).emit(strength: 20))`
            const table = {}
            for (const mode of modes) {
                const gi = `gi(mode: "${mode}")`
                table[mode] = [
                    flicker(await frames(k => program([gi, track(k), sun([0.5, -1, -0.45]), YARD])), 1),
                    flicker(await frames(k => program([gi, VIEWS['a room with the lit strip in the frame'][0], sun([0.25 + 0.0012 * k, -1, 0.1]), ROOM]))),
                    flicker(await frames(k => program([gi, track(0), YARD, lampAt(0.6 + 0.006 * k)])))
                ]
            }
            // The probes themselves, without the picture and its filters. A pan changes nothing in them.
            const probes = []
            for (const dsl of [k => program(['gi(mode: "world")', VIEWS['a room with the lit strip in the frame'][0], sun([0.25 + 0.0012 * k, -1, 0.1]), ROOM]), k => program(['gi(mode: "world")', track(0), YARD, lampAt(0.6 + 0.006 * k)])]) probes.push(probeFlicker(await frames(dsl, 'scene_world_hit_light'), gridOf(dsl(0))))
            const text = `: ${['a pan by a pixel', 'a sun that turns by 0.06 degrees', 'a lamp that moves by 0.006'].map((name, i) => `${name} ${modes.map(mode => percent(table[mode][i])).join(' / ')}`).join(', ')} of the mean light at the 99th percentile, for ${modes.join(' / ')}. The worst of all probes is off by ${probes.map(percent).join(' under the sun and ')} under the lamp`
            for (const mode of ['world', 'full']) assert.ok(table[mode][0] <= table.screen[0] && table[mode][1] <= table.screen[1] && table[mode][2] <= Math.max(table.screen[2], 0.01), text)
            assert.ok(probes.every(v => v < 0.1), text)
            return text
        })

        for (const mode of ['world', 'full']) {
            const gi = `gi(mode: "${mode}")`
            const DIGESTS = ['scene_world_hit_light', 'scene_gi_light_b', 'scene_lit_color', 'screen'].map(id => `digest:${id}`)
            const fresh = async (...args) => {
                await page.evaluate(() => window.sceneGi.close())
                return draw(...args)
            }
            /** Draw frames and count how often the rays of the probes ran. */
            const counted = async (dsl, times) => {
                await fresh(dsl, DIGESTS, { times: [times[0]] })
                await page.evaluate(async ([backend, width, height]) => {
                    const { backend: active } = (await window.sceneGi.open(backend, width, height)).pipeline
                    const run = active.executePass
                    window.traces = 0
                    active.executePass = function (pass, state) {
                        if (pass.id === 'scene_world_trace_pass') window.traces++
                        return run.call(this, pass, state)
                    }
                }, [backend, WIDTH, HEIGHT])
                const digests = await draw(dsl, DIGESTS, { times: times.slice(1) })
                return { digests, traces: await page.evaluate(() => window.traces) }
            }
            const MOVING = [YARD.slice(0, 4), `mesh("sphere", id: "d", radius: 0.5, pos: [-0.3 + 1.5 * sin(6.283185 * time), 0.5, 1.2])${paint()}`]

            await check(`${backend}: rays that are kept with "${mode}" equal new ones when only the camera moves`, async () => {
                // The camera goes around, so that it sees the lit sides, then the dark ones, and then stands low.
                const around = [`camera(fov: map(time, to: [40, 75]), pos: [6 * sin(6.283185 * time), map(time, to: [4, 1]), 6 * cos(6.283185 * time)], target: [0, 0.6, 0])`, sun([0.5, -1, -0.45]), YARD, `mesh("box", id: "lamp", size: [0.3, 0.3, 0.3], pos: [1.9, 1.6, 1.2])${paint([1, 1, 1]).slice(0, -1)}.emit(strength: 4))`]
                const { digests, traces } = await counted(program([gi, around]), [0, 0.2, 0.45, 0.8])
                assert.equal(traces, 0, 'no ray may run again')
                assert.deepEqual(digests, await fresh(program([gi, around]), DIGESTS, { times: [0.8] }))
                // The same times in any order, without a ray in between.
                const alone = {}
                for (const time of [0.2, 0.45, 0.7]) alone[time] = await fresh(program([gi, around]), DIGESTS, { times: [time] })
                assert.equal(new Set(Object.values(alone).map(list => list.at(-1))).size, 3, 'the three pictures must differ')
                for (const order of [[0, 0.7, 0.2, 0.45], [0, 0.45, 0.7, 0.2], [0.2, 0.45, 0.2, 0.7]]) {
                    const seek = await counted(program([gi, around]), order)
                    assert.deepEqual([seek.traces, seek.digests], [0, alone[order.at(-1)]], `${order}`)
                }
                // Everything that changes the light runs them again.
                const cases = {
                    'a mesh that moves': [track(0), sun([0.5, -1, -0.45]), MOVING],
                    'a sun that turns': [track(0), sun(['0.5 + 0.1 * time', -1, -0.45]), YARD],
                    'a lamp that brightens': [track(0), YARD, 'mesh("box", id: "lamp", size: [0.3, 0.3, 0.3], pos: [1.9, 1.6, 1.2]).material(solid(color: [1, 1, 1]).emit(strength: 4 + time))']
                }
                for (const [name, scene] of Object.entries(cases)) {
                    const moved = await counted(program([gi, scene]), [0, 0.1, 0.35])
                    assert.equal(moved.traces, 2, name)
                    assert.deepEqual(moved.digests, await fresh(program([gi, scene]), DIGESTS, { times: [0.35] }), name)
                }
            })

            await check(`${backend}: a seek with "${mode}" gives the same picture whatever came before it`, async () => {
                // The second ball swings as often as the loop is looked at, so it leaves the box that the grid takes.
                const swing = [YARD.slice(0, 4), `mesh("sphere", id: "d", radius: 0.5, pos: [8 * sin(797.964534 * time), 0.5, 1.2])${paint()}`]
                for (const things of [MOVING, swing]) {
                    const dsl = program([gi, track(0), sun([0.5, -1, -0.45]), things])
                    const first = await fresh(dsl, DIGESTS, { times: [0.3] })
                    assert.deepEqual(await draw(dsl, DIGESTS, { times: [0.7, 0.1, 0.55, 0.3] }), first)
                    assert.deepEqual(await draw(dsl, DIGESTS, { times: Array(10).fill(0.3) }), first, 'the first frame and the tenth')
                    assert.notDeepEqual(await draw(dsl, DIGESTS, { times: [0.35] }), first)
                }
            })

            await check(`${backend}: a tile with "${mode}" matches the whole frame`, async () => {
                const dsl = program([gi, VIEWS['an open yard']])
                const [whole] = await render({ backend, width: 2 * WIDTH, height: 2 * HEIGHT, dsl, targets: ['scene_lit_color'] })
                let [worst, count, seam] = [0, 0, 0]
                for (const [left, bottom] of [[0, 0], [WIDTH, 0], [0, HEIGHT], [WIDTH, HEIGHT]]) {
                    const [tile] = await draw(dsl, ['scene_lit_color'], { tile: { offset: [left, bottom], fullResolution: [2 * WIDTH, 2 * HEIGHT] } })
                    for (let y = 0; y < HEIGHT; y++) {
                        for (let x = 0; x < WIDTH; x++) {
                            const off = Math.max(...[0, 1, 2].map(k => Math.abs(shown(tile.pixels[(y * WIDTH + x) * 4 + k]) - shown(whole.pixels[((y + bottom) * 2 * WIDTH + x + left) * 4 + k]))))
                            worst = Math.max(worst, off)
                            if (off > 1) count++
                            // The two rows and columns on each side of the line between the tiles.
                            if (Math.min(Math.abs(x + left + 0.5 - WIDTH), Math.abs(y + bottom + 0.5 - HEIGHT)) < 2) seam = Math.max(seam, off)
                        }
                    }
                }
                // Rasterized edges can move by a pixel between a tile and the whole.
                assert.ok(count < 60 && seam <= 2, `${count} pixels are more than one level apart, at most ${worst.toFixed(1)}, and ${seam.toFixed(1)} beside the lines between tiles`)
                return `: ${count} pixels are more than one level apart, at most ${worst.toFixed(1)}, and ${seam.toFixed(1)} beside the lines between tiles`
            })
        }

        await check(`${backend}: a scene gets the same light at any size`, async () => {
            // Powers of two, so that the probes stand in the same places of the scene.
            const [camera, light, things] = VIEWS['a room with the lit strip in the frame']
            const sized = size => program(['gi(mode: "world")', `group(scale: [${size}, ${size}, ${size}], ${camera.slice(0, -1)}, near: ${0.1 * size}, far: ${100 * size}), ${light}, ${things.join(', ')})`])
            const [usual] = await draw(sized(1), ['scene_gi_light_b'])
            const lit = usual.pixels.filter((v, i) => i % 4 < 3 && usual.pixels[i - i % 4 + 3] > 0)
            const text = []
            for (const size of [2048, 1 / 1024]) {
                const [image] = await draw(sized(size), ['scene_gi_light_b'])
                const off = []
                usual.pixels.forEach((v, i) => { if (i % 4 < 3 && usual.pixels[i - i % 4 + 3] > 0) off.push(Math.abs(image.pixels[i] - v)) })
                assert.ok(off.every(Number.isFinite), `at ${size} times the size ${off.filter(v => !Number.isFinite(v)).length} values are not finite`)
                const apart = quantile(off, 0.99) / mean(Array.from(lit))
                text.push(`${percent(apart)} at ${size > 1 ? size : `1 / ${1 / size}`} of the size`)
                assert.ok(apart < 0.02, text.at(-1))
            }
            return `: the 99th percentile of the difference is ${text.join(' and ')}, in percent of the mean light`
        })

        await check(`${backend}: the two parts of "full" share the light, colour by colour`, async () => {
            const scenes = {
                // The camera sees a red panel. A dark board hides the green one beside it. Both light the floor.
                'two panels': { view: { fov: 45, pos: [-0.7, 1, 3], target: [-0.35, 0.25, -2] }, things: [sun([0, -1, -0.6]), box('floor', [6, 0.1, 6], [0, -0.05, 0]), box('red', [1, 1, 0.1], [-0.5, 0.5, -2.05], [0.8, 0.05, 0.05]), box('green', [1, 1, 0.1], [0.5, 0.5, -2.05], [0.05, 0.8, 0.05]), box('board', [1.6, 1.1, 0.05], [0.81, 0.55, -0.9], [0.02, 0.02, 0.02])] },
                // The guide ends on the ground, and the boxes stand before each other.
                'the yard': { view: { fov: 50, pos: [0.5, 4, 7], target: [-0.3, 0.6, -0.4] }, things: [sun([0.5, -1, -0.45]), YARD] }
            }
            const text = []
            for (const [name, { view: { fov, pos, target }, things }] of Object.entries(scenes)) {
                const dsl = program(['gi(mode: "full")', eye(fov, pos, target), things])
                const images = await draw(dsl, [...GUIDE, 'scene_world_patch_normal', 'scene_world_patch_hidden'])
                // Patches of which the guide shows some rays, and others not.
                const [marks, hidden] = images.slice(3).map(({ pixels }) => pixels)
                let mixed = 0
                for (let i = 0; i < marks.length; i += 4) if (marks[i + 3] + hidden[i + 3] > 0 && brightness(hidden.subarray(i, i + 3)) > 0) mixed++
                // With no reach the gather of the picture finds nothing, and the light of the scene is
                // left. The passes after it only add and average, so the rest of the frame is the picture's.
                const mute = on => page.evaluate(async ([backend, width, height, on]) => {
                    const { backend: active } = (await window.sceneGi.open(backend, width, height)).pipeline
                    delete active.executePass
                    const run = active.executePass
                    if (on) active.executePass = function (pass, state) { return run.call(this, pass.id === 'scene_gi_gather_pass' ? { ...pass, uniforms: { ...pass.uniforms, u_giRadius: 1e-7 } } : pass, state) }
                }, [backend, WIDTH, HEIGHT, on])
                await mute(true)
                const [scene] = await draw(dsl, GUIDE)
                await mute(false)
                const [light, , normals] = images
                const picture = { pixels: light.pixels.map((v, i) => (i % 4 === 3 ? v : v - scene.pixels[i])) }
                const { step } = gridOf(dsl)
                // Whether the guide shows a place, by the rule of the shader.
                const forward = unit(sub(target, pos))
                const across = unit(cross(forward, [0, 1, 0]))
                const half = Math.tan(fov * Math.PI / 360) * 1.25
                const [right, up] = [scale(across, half * light.width / light.height), scale(cross(across, forward), half)]
                const inGuide = ({ point, triangle }) => {
                    const v = sub(point, pos)
                    const depth = dot(v, forward)
                    if (depth <= 0) return false
                    const [x, y] = [right, up].map(side => dot(v, side) / dot(side, side) / depth)
                    if (Math.max(Math.abs(x), Math.abs(y)) >= 1) return false
                    const p = [Math.floor((x * 0.5 + 0.5) * light.width), Math.floor((y * 0.5 + 0.5) * light.height)]
                    const at = (p[1] * light.width + p[0]) * 4
                    const seen = light.pixels[at + 3]
                    if (!(seen > 0)) return false
                    const normal = unit([0, 1, 2].map(k => normals.pixels[at + k] * 2 - 1))
                    const [mx, my] = [(p[0] * 2 + 1) / light.width - 1, (p[1] * 2 + 1) / light.height - 1]
                    const spot = scale(add(add(forward, right, mx), up, my), seen)
                    return dot(normal, triangle.normal) > 0.7 && Math.abs(dot(sub(v, spot), normal)) < 0.01 * depth
                }
                const places = guidePlaces(images)
                const reference = new Reference(dsl)
                const near = places.map(({ point, normal }) => reference.at(point, normal, 1024, hit => Math.hypot(...sub(hit.point, point)) < step && inGuide(hit)))
                const all = places.map(({ point, normal }) => reference.at(point, normal))
                const far = all.map((v, i) => v.map((w, k) => w - near[i][k]))
                const total = list => list.reduce((sum, v) => sum + brightness(v), 0)
                const share = total(far) / total(all)
                const [ofScene, ofPicture, whole] = [compare(scene, places, far), compare(picture, places, near), compare(light, places, all)]
                text.push(`${name}, with ${mixed} patches of both kinds of rays: the scene has ${percent(share)} of the light and brings ${ofScene.colors.map(percent).join(' / ')} of that in red / green / blue, the picture ${ofPicture.colors.map(percent).join(' / ')} of the rest, both ${percent(whole.ratio)} of all`)
                assert.ok(mixed > 100 && share > 0.4 && share < 0.9 && ofScene.colors.every(v => Math.abs(v - 1) < 0.1) && Math.max(...ofScene.colors) - Math.min(...ofScene.colors) < 0.04, text.at(-1))
                // The gather of the picture misses some of its share, as with "screen".
                assert.ok(ofPicture.colors.every(v => v > 0.65 && v < 1.1) && Math.abs(whole.ratio - 1) < 0.1, text.at(-1))
            }
            return `: ${text.join('. ')}`
        })

        await check(`${backend}: no surface jumps when a source leaves the picture with "full"`, async () => {
            // Its light then comes from the scene in place of the picture. At 60 frames a second the
            // first camera moves by a pixel a frame, and the second turns by 20 degrees a second. On
            // their way back they show the same frames. From this size on the guide has as many
            // pixels as that of a frame of 1920 by 1080.
            const size = [640, 360]
            const RADIAN = Math.PI / 180
            const right = scale(unit([7, 0, -3]), 5 / size[1])
            // Each camera as a text that follows the time, and as numbers for one frame. The loop has 128.
            const walk = {
                text: `camera(projection: "orthographic", height: 5, ${[['pos', [3, 2.6, 7]], ['target', [0, 1.2, 0]]].map(([name, from]) => `${name}: [${[0, 1, 2].map(k => `${from[k] + 256 * right[k]} + ${128 * right[k]} * time`)}]`).join(', ')})`,
                at: k => ({ height: 5, pos: add([3, 2.6, 7], right, 256 + k), target: add([0, 1.2, 0], right, 256 + k) })
            }
            const turn = {
                text: `camera(fov: 70, pos: [2, 1.5, 0.9], target: [2 + sin(${-34 * RADIAN} + ${128 / 3 * RADIAN} * time), 1.4, 0.9 - cos(${-34 * RADIAN} + ${128 / 3 * RADIAN} * time)])`,
                at: k => ({ fov: 70, pos: [2, 1.5, 0.9], target: [2 + Math.sin((k / 3 - 34) * RADIAN), 1.4, 0.9 - Math.cos((k / 3 - 34) * RADIAN)] })
            }
            const scenes = {
                'a red panel beside a white wall': {
                    camera: walk, first: 52, last: 116, source: ([x, y]) => x < -1.4 && y > 0.05,
                    things: [sun([-1, -0.7, 0.2]), box('floor', [16, 0.1, 6], [4, -0.05, 0]), box('wall', [16, 3, 0.2], [4, 1.5, -2.1]), box('panel', [0.1, 2, 2], [-1.55, 1, -0.95], RED), box('block', [0.6, 0.8, 0.6], [0.6, 0.4, -1.2])]
                },
                'the strip of sun in the room': { camera: turn, first: 56, last: 120, source: ([x, y, z]) => x > -2.3 && x < -1.1 && y < 0.05 && Math.abs(z) < 2, things: [NOON, ROOM] }
            }
            const text = []
            for (const [name, { camera, first, last, source, things }] of Object.entries(scenes)) {
                const drawn = async (gi, k, targets) => render({ backend, width: size[0], height: size[1], dsl: program([gi, camera.text, things]), targets, times: [k / 128] })
                const frames = []
                const guide = []
                for (let k = first; k <= last; k++) {
                    const ends = k === first || k === last
                    const [light, places, normals, seen, whole] = await drawn('gi(mode: "full")', k, ['scene_lit_color', 'scene_gbuf_position_emission', 'scene_gbuf_normal_roughness', ...(ends ? ['scene_gi_light_b', 'scene_gi_gbuf_position_emission'] : [])])
                    frames.push({ camera: camera.at(k), light: light.pixels, places: places.pixels, normals: normals.pixels })
                    if (ends) guide.push(whole.pixels.filter((_, i) => i % 4 === 0 && seen.pixels[i + 3] > 0 && source(Array.from(whole.pixels.subarray(i, i + 3)))).length)
                }
                for (const [i, frame] of frames.entries()) frame.direct = (await drawn('gi(intensity: 0)', first + i, ['scene_lit_color']))[0].pixels
                assert.ok(guide[0] > 1000 && guide[1] === 0, `${name}: the source must leave the guide (${guide} pixels)`)
                const { most, compared } = largestJump(frames, size)
                text.push(`${name}: from one frame to the next at most ${(100 * most).toFixed(2)}% of the frame changes by more than 2 levels, with ${Math.round(compared)} places in each pair of ${frames.length} frames`)
                assert.ok(compared > size[0] * size[1] / 2 && most < 0.01, text.at(-1))
            }
            return `: ${text.join('. ')}`
        })

        await check(`${backend}: a texture sends the mean of its colours`, async () => {
            // The sun lights a striped floor in front of a white wall.
            const before = 'osc2d(freq: 12, rotation: 45, speed: 0).write(o2)\n'
            const scene = material => [track(0), sun([0, -1, 0.35]), box('wall', [8, 3, 0.2], [0, 1.5, -2.1]), `mesh("box", id: "floor", size: [8, 0.1, 5], pos: [0, -0.05, 0.5]).material(${material})`]
            const drawn = async material => {
                const images = await draw(program(['gi(mode: "world")', scene(material)]).replace('scene(', `${before}scene(`), [...GUIDE, 'surface:o2'], { effects: ['synth/osc2d'] })
                const wall = guidePlaces(images).filter(({ normal, point }) => normal[2] > 0.9 && point[1] < 2)
                return { texture: images[3], light: [0, 1, 2].map(k => mean(wall.map(({ at }) => images[0].pixels[at + k]))) }
            }
            const striped = await drawn('surface(o2, tint: [1, 0.5, 0.25])')
            const plain = await drawn('solid(color: [1, 1, 1])')
            const wanted = [1, 0.5, 0.25].map((tint, k) => tint * mean(Array.from(striped.texture.pixels.filter((v, i) => i % 4 === k))))
            const have = striped.light.map((v, k) => v / plain.light[k])
            const text = `: ${have.map(v => v.toFixed(3)).join(' ')} of the light of a white floor, for a mean of ${wanted.map(v => v.toFixed(3)).join(' ')}`
            assert.ok(plain.light[0] > 0.05 && wanted[0] > 0.2 && wanted[0] < 0.8 && have.every((v, k) => Math.abs(v - wanted[k]) < 0.03), text)
            return text
        })

        await check(`${backend}: a loaded mesh and a volume take world light`, async () => {
            // A wall in the sun behind the camera lights them. Their own light comes from nowhere else.
            const scene = (gi, thing) => program([gi, eye(45, [0, 1, 3], [0, 0.8, 0]), sun([0, -0.5, 1]), box('wall', [6, 4, 0.2], [0, 2, 5]), box('shade', [6, 0.1, 5], [0, 3, 0]), box('screen', [6, 3.2, 0.1], [0, 1.6, -2.6]), thing])
            const options = { effects: ['synth3d/noise3d'] }
            // Each face has corners of its own, so its normals are flat. The reader turns the order of the corners around.
            const cube = [[-0.5, 0, -0.5], [0.5, 0, -0.5], [0.5, 1, -0.5], [-0.5, 1, -0.5], [-0.5, 0, 0.5], [0.5, 0, 0.5], [0.5, 1, 0.5], [-0.5, 1, 0.5]]
            const faces = [[1, 4, 3, 2], [5, 6, 7, 8], [1, 2, 6, 5], [4, 8, 7, 3], [1, 5, 8, 4], [2, 3, 7, 6]]
            await draw(scene('gi(mode: "world")', box('stand', [1, 1, 1], [0, 0.5, 0])), GUIDE, options)
            await page.evaluate(async ([backend, width, height, obj]) => (await window.sceneGi.open(backend, width, height)).loadOBJFromString(obj, 'mesh0'),
                [backend, WIDTH, HEIGHT, `${faces.flat().map(i => `v ${cube[i - 1].join(' ')}`).join('\n')}\n${faces.map((_, i) => `f ${[4, 3, 2, 1].map(k => 4 * i + k).join(' ')}`).join('\n')}`])
            const lit = async (thing, before = '') => {
                const images = await draw(scene('gi(mode: "world")', thing).replace('search synth\n', `search synth, synth3d\n${before}`), GUIDE, options)
                const front = guidePlaces(images, 5).filter(({ normal, point }) => normal[2] > 0.8 && Math.abs(point[0]) < 0.45 && point[1] > 0.1 && point[1] < 0.9 && Math.abs(point[2]) < 0.6)
                return { count: front.length, light: mean(front.map(({ at }) => brightness(images[0].pixels.subarray(at, at + 3)))) }
            }
            const solid = await lit(box('stand', [1, 1, 1], [0, 0.5, 0]))
            const loaded = await lit(`mesh(mesh0, pos: [0, 0, 0])${paint()}`)
            const cloud = await lit(`volume(vol0, threshold: 0, mode: "voxel", pos: [0, 0.5, 0], scale: [0.5, 0.5, 0.5])${paint()}`, 'noise3d(seed: 1).write3d(vol0, geo0)\n')
            const text = `: ${loaded.light.toFixed(3)} on the mesh and ${cloud.light.toFixed(3)} on the volume, where a box gets ${solid.light.toFixed(3)}`
            assert.ok(solid.light > 0.05 && [loaded, cloud].every(({ light, count }) => count > 50 && Math.abs(light / solid.light - 1) < 0.1), `${text} (${loaded.count} and ${cloud.count} places)`)
            return text
        })

        await check(`${backend}: scenes at the limit of bodies and without any draw`, async () => {
            const field = count => program(['gi(mode: "world")', eye(50, [0, 14, 20], [0, 0, 0]), sun([0.5, -1, -0.4]), box('ground', [40, 0.1, 40], [0, -0.05, 0]), `iterate(i: ${count}, mesh("box", size: [0.3, 0.6, 0.3], pos: [(i.index % 64) * 0.5 - 16, 0.3, floor(i.index / 64) * 0.5 - 16])${paint(RED)})`])
            const [full] = await draw(field(4095), ['scene_gi_light_b'])
            const table = await page.evaluate(async ([backend, width, height]) => (({ width, height }) => [width, height])((await window.sceneGi.open(backend, width, height)).pipeline.backend.textures.get('scene_world_bodies')), [backend, WIDTH, HEIGHT])
            assert.ok(full.pixels.some((v, i) => i % 4 === 0 && v > 0.01), 'the field must light itself')
            assert.deepEqual(table, [768, 32], '4,096 bodies, 128 in a row')
            await assert.rejects(draw(field(4096), GUIDE), /takes at most 4096 meshes and copies, but this scene has 4097/)
            for (const [name, scene] of [['nothing', []], ['one plane', ['mesh("plane", width: 4, height: 4).material(solid(color: [1, 1, 1]))']]]) {
                const [light] = await draw(program(['gi(mode: "full")', eye(50, [0, 2, 4], [0, 0, 0]), sun([0, -1, -0.2]), scene]), ['scene_gi_light_b'])
                assert.ok(light.pixels.every((v, i) => i % 4 === 3 || v === 0), `${name} must get no light`)
            }
        })

        await check(`${backend}: a change of mode leaves nothing of the one before`, async () => {
            await page.evaluate(() => window.sceneGi.close())
            const dsl = mode => program([`gi(mode: "${mode}")`, VIEWS['an open yard']])
            const held = async () => {
                const { textures: ids, programs } = await textures(backend, WIDTH, HEIGHT)
                return [ids, programs].map(list => list.map(id => id.replace(/@\d+$/, '').replace(/scene_mesh_\d+/, 'scene_mesh')).sort())
            }
            const seen = {}
            const pictures = {}
            for (const mode of ['screen', 'world', 'full', 'world', 'screen']) {
                const [picture] = await draw(dsl(mode), ['digest:scene_lit_color'])
                const have = await held()
                assert.deepEqual(have, seen[mode] ??= have, mode)
                assert.equal(picture, pictures[mode] ??= picture, mode)
            }
            assert.ok(seen.screen.flat().every(id => !id.includes('world')), 'the light of the picture needs nothing of world light')
            assert.ok(seen.world.flat().every(id => !/scene_gi_gather|hidden|picture|_frame|_cube/.test(id)), `world light alone needs no gather (${seen.world.flat().filter(id => /scene_gi_gather|hidden|picture|_frame|_cube/.test(id))})`)
            assert.equal(new Set(Object.values(pictures)).size, 3)
        })
    }
    // The hall of meshes that are pressed flat raises the second one on purpose.
    const unexpected = problems.filter(text => !/S018|singular world transform/.test(text))
    if (unexpected.length) {
        failures++
        console.error(`FAIL the page reported ${unexpected.length} problems: ${unexpected.slice(0, 3).join(' | ')}`)
    }
})
if (failures) {
    console.error(`${failures} checks failed`)
    process.exit(1)
}
console.log('World light matches rays on every backend that ran')
