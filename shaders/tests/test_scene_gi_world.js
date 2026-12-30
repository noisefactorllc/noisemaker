/**
 * World light of gi() without a GPU: the shapes that its rays meet, the table and the tree of
 * the bodies, the grid of the probes, the limits, and what a scene without it compiles.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { MAX_PRIMITIVE_COUNTS, createMeshGeometry } from '../src/geometry/primitives.js'
import { compile } from '../src/lang/index.js'
import { GBufferConfig } from '../src/rendering/gbuffer.js'
import { EmitterSet } from '../src/rendering/gi-emitters.js'
import { guideView } from '../src/rendering/gi-shaders.js'
import { MeshRenderer } from '../src/rendering/mesh-renderer.js'
import { hasRayShape, rayShapeOf } from '../src/rendering/ray-shapes.js'
import { compileScene, compileScenes } from '../src/rendering/scene-compiler.js'
import { BODY_TEXELS, MAX_WORLD_BODIES, WorldBodies } from '../src/rendering/world-bodies.js'
import { LoopBoxes, MAX_PROBES, WorldGrid } from '../src/rendering/world-grid.js'
import { measureLoop, WorldLight } from '../src/rendering/world-light.js'
import { worldGatherShader, worldJoinShader, worldSpreadShader } from '../src/rendering/world-shaders.js'
import { collectBindings, evaluateBindings } from '../src/scene/bindings.js'
import { GI_DEFAULTS, GI_MODES } from '../src/scene/gi.js'
import { SceneTree } from '../src/scene/tree.js'
import { cross, sceneAt, sceneTriangles, sub } from './helpers/scene-rays.mjs'

const program = (children, start = 'search synth') => `${start}
scene(${[children].flat(Infinity).join(', ')}).write(o0)
render(o0)
`
const WHITE = '.material(solid(color: [1, 1, 1]))'
const mesh = (kind, measures, more = '') => `mesh("${kind}"${measures ? `, ${measures}` : ''}${more})${WHITE}`
const FLOOR = size => mesh('box', `size: [${size}, 0.1, ${size}], pos: [0, -0.05, 0]`)
const close = (a, b, off = 1e-6) => Math.abs(a - b) <= off

const renderer = new MeshRenderer({ createTexture() {}, uploadMeshData() {} }, 'glsl')
/** The bodies of a tree as a frame takes them. */
function bodiesOf(tree, bodies = new WorldBodies()) {
    const emitters = new EmitterSet()
    emitters.collect(tree.getMeshNodes(), tree.materials, [0, 0, 0])
    const surfaces = []
    const column = surface => (surfaces.includes(surface) ? surfaces.indexOf(surface) : surfaces.push(surface) - 1)
    return bodies.collect(tree.getMeshNodes(), node => renderer.resolveMaterial(node, tree.materials), emitters, column)
}
const gridOf = tree => {
    const grid = new WorldGrid()
    grid.fit(new WorldBodies().collect(tree.getMeshNodes()))
    return grid
}
const told = ({ first, step, many }) => JSON.stringify([first, step, many])
/** A tree with its bindings, and what moves it through its loop. */
function moving(dsl) {
    const tree = SceneTree.fromIR(compileScene(compile(dsl)))
    const bindings = collectBindings(tree)
    const setPhase = time => {
        tree.signalPhase = time
        evaluateBindings(bindings, time)
        tree.updateWorldMatrices()
    }
    setPhase(0)
    return { tree, setPhase }
}

test('the triangles of every primitive lie in its closed form, no deeper than it says, but for the corners that a ring cuts', () => {
    /** How far a point lies inside a closed form. Below 0 it lies outside. */
    const inside = {
        box: ([x, y, z], [a, b, c]) => Math.min(Math.abs(a) / 2 - Math.abs(x), Math.abs(b) / 2 - Math.abs(y), Math.abs(c) / 2 - Math.abs(z)),
        plane: ([, y]) => -Math.abs(y),
        grid: ([, , z]) => -Math.abs(z),
        sphere: (p, [r]) => r - Math.hypot(...p),
        cylinder: ([x, y, z], [r, h]) => Math.min(r - Math.hypot(x, z), h / 2 - Math.abs(y)),
        cone: ([x, y, z], [r, h]) => Math.min((r * (h / 2 - y) / h - Math.hypot(x, z)) * h / Math.hypot(r, h), y + h / 2),
        capsule: ([x, y, z], [r, h]) => r - Math.hypot(x, z, Math.max(Math.abs(y) - (h / 2 - r), 0)),
        torus: ([x, y, z], [r, tube]) => tube - Math.hypot(Math.hypot(x, z) - r, y)
    }
    inside.icosphere = inside.sphere
    const cases = [
        ['box', 'size: [0.7, 1.3, 2]'], ['plane', 'width: 2, height: 0.5'], ['grid', 'width: 2, height: 0.5'],
        ...[3, 4, 7, 32, 100].flatMap(n => [['sphere', `radius: 0.8, segments: ${n}`], ['cylinder', `radius: 0.8, height: 0.7, segments: ${n}`], ['cone', `radius: 0.8, height: 1.7, segments: ${n}`]]),
        ...[0, 1, 2, 4].map(n => ['icosphere', `radius: 1.2, subdivisions: ${n}`]),
        ['capsule', 'radius: 0.4, height: 2'], ['capsule', 'radius: 0.5, height: 1, segments: 5, rings: 2'], ['torus', ''], ['torus', 'radius: 1, tube: 0.05, segments: 7, tubeSegments: 4']
    ]
    const shape = { kind: 0, measures: [0, 0, 0], half: [0, 0, 0], depth: 0 }
    for (const [kind, measures] of cases) {
        const tree = sceneAt(program(mesh(kind, measures)))
        const [node] = tree.getMeshNodes()
        assert.ok(hasRayShape(kind) && rayShapeOf(node.meshType, node.meshParams, shape))
        const name = `${kind} ${measures}`
        // The sides of a cylinder and a cone with few of them count as they are, and need no depth.
        const flat = ['cylinder', 'cone'].includes(kind) && node.meshParams.segments <= 8
        assert.equal(shape.measures[2], kind === 'box' ? 2 : flat ? node.meshParams.segments : 0, name)
        const allowed = flat ? Infinity : shape.depth
        let [deepest, farthest] = [0, 0]
        for (const { corners: [a, b, c] } of sceneTriangles(tree)) {
            for (let i = 0; i <= 8; i++) {
                for (let j = 0; i + j <= 8; j++) {
                    const point = [0, 1, 2].map(k => (a[k] * i + b[k] * j + c[k] * (8 - i - j)) / 8)
                    const depth = inside[kind](point, shape.measures)
                    // Between two segments of a ring its triangles cut the corner. There they leave the smooth tube toward the axis.
                    const { radius = 1, tube = 0.4, segments = 32 } = node.meshParams
                    const cut = kind === 'torus' ? (radius + tube) * (1 - Math.cos(Math.PI / segments)) : 0
                    farthest = Math.max(farthest, -depth)
                    assert.ok(depth >= -cut - 1e-6, `${name}: ${point} lies ${-depth} outside, not ${cut}`)
                    point.forEach((v, k) => assert.ok(Math.abs(v) <= shape.half[k] + 1e-6, `${name}: ${point} lies outside its box`))
                    deepest = Math.max(deepest, depth)
                }
            }
        }
        if (!['box', 'plane', 'grid'].includes(kind)) assert.ok(deepest <= allowed + 1e-6, `${name}: a point lies ${deepest} deep, not ${allowed}`)
        if (measures.startsWith('radius: 1, tube: 0.05')) assert.ok(farthest > 0.05, `the coarse ring must show it (${farthest})`)
        // The usual segments keep every shape within 2 percent of its triangles.
        if (kind === 'capsule' && measures === 'radius: 0.4, height: 2') assert.ok(shape.depth < 0.02 * 0.4)
    }
    assert.ok(!hasRayShape('loaded') && !rayShapeOf('loaded', {}, shape))
})

test('the table holds what the renderer draws: each copy with its own material, and area lights below 0', () => {
    const lamps = 'iterate(i: 70, mesh("box", size: [0.1, 0.1, 0.1], pos: [i.index, 3, 0]).material(solid(color: [1, 1, 1]).emit(strength: 2)))'
    const copies = 'iterate(i: 3, mesh("sphere", radius: 0.5, pos: [i.index * 2, 1, 0]).material(solid(color: [i.pos, 0.5, 1 - i.pos]).pbr(metallic: i.pos)))'
    const tree = sceneAt(program([FLOOR(4), copies, lamps, `mesh("box", scale: [1, 1, 0])${WHITE}`, `mesh("box", scale: [0, 0, 1])${WHITE}`, 'mesh("box", pos: [0, 5, 0]).material(surface(o3))']))
    const bodies = bodiesOf(tree)
    const row = i => Array.from(bodies.table.subarray(i * BODY_TEXELS * 4, (i + 1) * BODY_TEXELS * 4))
    assert.equal(bodies.count, 1 + 3 + 70 + 3)
    for (const [i, pos] of [0, 0.5, 1].entries()) {
        const body = row(1 + i)
        assert.deepEqual(body.slice(16, 20), [pos, 0.5, 1 - pos, pos], `copy ${i}`)
        // From the world to the copy's own axes.
        assert.ok(close(body[3], -2 * i) && close(body[7], -1), `copy ${i} stands at ${-body[3]} ${-body[7]}`)
    }
    // The first 64 glowing meshes are area lights. The others keep their glow.
    const glows = Array.from({ length: 70 }, (_, i) => row(4 + i)[20])
    assert.deepEqual(glows, [...Array(64).fill(-2), ...Array(6).fill(2)])
    // A sheet stays, however thin. A line has no surface: it keeps its place and no ray meets it.
    assert.ok(row(74).slice(0, 12).some(v => v !== 0) && row(75).every(v => v === 0))
    assert.deepEqual([row(76)[21], row(0)[21]], [0, -1], 'the column of the mean of a surface')
    // A copy can do without the texture of its mesh.
    const papered = sceneAt(program(['iterate(i: 2, mesh("box", pos: [i.index, 0, 0]).material(surface(o3)))']))
    papered.getMeshNodes()[0].instances[0].albedoSurface = null
    const { table } = bodiesOf(papered)
    assert.deepEqual([0, 1].map(i => table[i * BODY_TEXELS * 4 + 21]), [-1, 0])
    // How deep its triangles lie counts across a column. Its height adds nothing.
    const columns = [1, 10].map(height => bodiesOf(sceneAt(program(mesh('cylinder', `segments: 9, scale: [1, ${height}, 1]`)))).table[22])
    assert.ok(columns.every(depth => close(depth, 1 - Math.cos(Math.PI / 9))), `${columns}`)
    const leaves = []
    for (let i = 0; i < bodies.nodeCount; i++) if (bodies.nodes[i * 8 + 7] >= 0) leaves.push(bodies.nodes[i * 8 + 7])
    assert.deepEqual(leaves.sort((a, b) => a - b), Array.from({ length: 77 }, (_, i) => i).filter(i => i !== 75))
})

test('packed world shapes and lights follow the mesh and each copy', () => {
    const lamp = 'mesh("box", size: [2, 4, 8]).material(solid().emit(strength: 4))'
    const pair = 'replicate(copies: 2, translation: [1, 2, 3], mesh("sphere", radius: 1.5).material(surface(o1).pbr(metallic: 0.5).emit(strength: 2)))'
    const tree = sceneAt(program([lamp, pair]))
    const [box, spheres] = tree.getMeshNodes()
    const [first] = spheres.instances
    delete first.indexPath
    Object.assign(first, { metallic: 0.25, emission: 3, albedoSurface: 'o2' })
    const bodies = bodiesOf(tree)
    const row = i => Array.from(bodies.table.subarray(i * BODY_TEXELS * 4, (i + 1) * BODY_TEXELS * 4))
    assert.deepEqual(row(0).slice(12, 16), [0, 2, 4, 8])
    assert.deepEqual(row(0).slice(19, 22), [0, -4, -1])
    assert.deepEqual(row(1).slice(12, 16), [3, 1.5, 0, 0])
    assert.deepEqual(row(1).slice(19, 22), [0.25, -3, 1])
    assert.deepEqual(row(2).slice(19, 22), [0.5, -2, 0])
    assert.deepEqual([3, 7, 11].map(i => row(2)[i]), [-1, -2, -3])
    assert.equal(new WorldBodies().collect([null, box, { meshType: 'loaded' }, spheres]).count, 3)
})

test('world bodies distinguish a change to just the table, the tree or the count', () => {
    const bodies = new WorldBodies()
    const box = (width, metallic) => `mesh("box", size: [${width}, 2, 2], pos: [1, 0, 0]).material(solid().pbr(metallic: ${metallic}))`
    const take = scene => bodiesOf(sceneAt(program(scene)), bodies)
    take(box(2, 0))
    const nodes = bodies.nodes.slice()
    assert.ok(take(box(2, 1)).changed)
    assert.deepEqual(bodies.nodes, nodes)
    // The new width rounds to the old float, but its low corner near zero moves.
    const table = bodies.table.slice()
    const wider = box(2.00000001, 1)
    assert.ok(take(wider).changed)
    assert.deepEqual(bodies.table, table)
    assert.ok(bodies.nodes[0] < nodes[0])
    assert.ok(!take(wider).changed)
    // A line adds an empty slot and no leaf.
    assert.ok(take([wider, mesh('box', 'scale: [0, 0, 1]')]).changed)
    assert.deepEqual([bodies.count, bodies.nodeCount], [2, 1])
    assert.ok(take(wider).changed)
})

test('world bodies forget the previous surface when the same slot shrinks to a line', () => {
    const bodies = new WorldBodies()
    bodiesOf(sceneAt(program(FLOOR(8))), bodies)
    assert.equal(bodies.flats[0], 8)
    bodiesOf(sceneAt(program(mesh('box', 'scale: [0, 0, 1]'))), bodies)
    assert.deepEqual([bodies.count, bodies.nodeCount, bodies.flats[0]], [1, 0, 0])
    assert.deepEqual([...bodies.boxes.slice(0, 6)], [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity])
    assert.ok(bodies.table.slice(0, BODY_TEXELS * 4).every(value => value === 0))
})

test('whatever a transform presses to a sheet stays in the copy, and whatever it presses to a line does not', () => {
    const turned = `mesh("box", rot: [30, 40, 10])${WHITE}`
    // [what stands there, whether it has a surface]
    const cases = [
        [`group(scale: [1, 0, 1], ${turned})`, true], [`group(rot: [20, 10, 50], group(scale: [1, 1, 0], ${turned}))`, true], [`mesh("sphere", radius: 2, scale: [1, 0, 1])${WHITE}`, true],
        [`group(scale: [0, 2, 1], mesh("cylinder", rot: [0, 0, 35])${WHITE})`, true], [`mesh("box", size: [1, 0, 1])${WHITE}`, true],
        [`mesh("plane", scale: [1, 0, 1])${WHITE}`, true], [`group(scale: [1, 0, 1], mesh("plane", rot: [30, 0, 0])${WHITE})`, true], [`mesh("grid", scale: [1, 1, 0])${WHITE}`, true],
        [`mesh("plane", scale: [1, 1, 0])${WHITE}`, false], [`mesh("plane", scale: [0, 1, 1])${WHITE}`, false], [`mesh("grid", scale: [1, 0, 1])${WHITE}`, false], [`group(scale: [1, 0, 1], mesh("plane", rot: [90, 0, 0])${WHITE})`, false],
        [`mesh("box", scale: [0, 0, 1])${WHITE}`, false], [`group(scale: [1, 0, 0], ${turned})`, false], [`mesh("box", scale: [0, 0, 0])${WHITE}`, false]
    ]
    for (const [body, surface] of cases) {
        const tree = sceneAt(program([FLOOR(4), body]))
        const bodies = bodiesOf(tree)
        assert.equal(bodies.count, 2, body)
        // The engine's own triangles say whether anything is to be seen.
        const triangles = sceneTriangles(sceneAt(program(body)))
        const area = triangles.reduce((sum, { corners: [a, b, c] }) => sum + Math.hypot(...cross(sub(b, a), sub(c, a))) / 2, 0)
        assert.equal(area > 1e-3, surface, `${body}: its triangles cover ${area}`)
        assert.equal(bodies.nodeCount, surface ? 3 : 1, body)
        if (!surface) continue
        const row = Array.from(bodies.table.subarray(BODY_TEXELS * 4, BODY_TEXELS * 8))
        assert.ok(row.slice(0, 12).every(Number.isFinite) && row.slice(0, 12).some(v => v !== 0), body)
        // Every corner lies in the box of the body, and in the body itself but for the thickness that it was given.
        for (const { corners } of triangles) {
            for (const corner of corners) for (let k = 0; k < 3; k++) assert.ok(corner[k] >= bodies.boxes[6 + k] && corner[k] <= bodies.boxes[9 + k], `${body}: ${corner} lies outside its box`)
        }
    }
    // What counts is the size that is seen: the measures of a mesh times what scales it.
    const floors = ['width: 4, height: 4', 'width: 8000, height: 8000, scale: [0.0005, 1, 0.0005]', 'width: 0.004, height: 0.004, scale: [1000, 1, 1000]', 'width: 4, height: 4, scale: [1, 0, 1]', 'width: 4, height: 4, scale: [1, 100000, 1]']
        .map(floor => gridOf(sceneAt(program([mesh('plane', floor), mesh('sphere', 'radius: 0.5, pos: [0, 0.5, 0]')]))))
    assert.equal(new Set(floors.map(told)).size, 1, floors.map(told).join(' '))
    for (const height of [1, 1000, 0.001]) {
        const { boxes } = bodiesOf(sceneAt(program(mesh('box', `size: [1, ${height}, 1], scale: [1, 0, 1]`))))
        assert.ok(Math.abs((boxes[4] - boxes[1]) / 1e-4 - 1) < 0.01, `a box of height ${height} that is pressed flat is ${boxes[4] - boxes[1]} thick`)
    }
})

test('every body lies in the boxes of the tree above it, and a miss skips just these', () => {
    const tree = sceneAt(program(`iterate(i: 500, mesh("box", size: [0.2, 0.5, 0.3], pos: [sin(i.index * 1.7) * 9, cos(i.index * 2.3) * 4, i.pos * 12], rot: [i.index * 13 % 360, i.index * 29 % 360, 0])${WHITE})`))
    const bodies = bodiesOf(tree)
    const { nodes, nodeCount } = bodies
    assert.equal(nodeCount, 999)
    const seen = new Set()
    const walk = (at, low, high) => {
        const node = nodes.subarray(at * 8, at * 8 + 8)
        for (let k = 0; k < 3; k++) assert.ok(node[k] >= low[k] && node[4 + k] <= high[k], `node ${at}`)
        if (node[7] >= 0) {
            const body = node[7]
            const bounds = bodies.boxes.subarray(body * 6, body * 6 + 6)
            assert.deepEqual([...node.slice(0, 3), ...node.slice(4, 7)], Array.from(bounds, Math.fround), `leaf ${at}, body ${body}`)
            seen.add(body)
            assert.equal(node[3], at + 1)
            return at + 1
        }
        const end = walk(walk(at + 1, node.slice(0, 3), node.slice(4, 7)), node.slice(0, 3), node.slice(4, 7))
        assert.equal(node[3], end, `node ${at}`)
        return end
    }
    assert.equal(walk(0, Array(3).fill(-Infinity), Array(3).fill(Infinity)), nodeCount)
    assert.equal(seen.size, bodies.count)
    assert.deepEqual([bodies.rows, bodies.nodeRows], [4, 2])
})

test('a scene that stands still changes nothing, and one that grows keeps every body', () => {
    const field = count => sceneAt(program(`iterate(i: ${count}, mesh("box", pos: [i.index * 2, 0, 0]).material(solid(color: [i.pos, 0.5, 0.25])))`))
    const bodies = new WorldBodies()
    assert.ok(bodiesOf(field(3), bodies).changed)
    assert.ok(!bodiesOf(field(3), bodies).changed)
    for (const count of [64, 65, 129, 1000, 63]) {
        assert.ok(bodiesOf(field(count), bodies).changed, `${count} bodies`)
        const fresh = bodiesOf(field(count))
        assert.deepEqual(bodies.table.subarray(0, count * 24), fresh.table.subarray(0, count * 24), `${count} bodies`)
        assert.deepEqual(bodies.nodes.subarray(0, bodies.nodeCount * 8), fresh.nodes.subarray(0, fresh.nodeCount * 8), `${count} bodies`)
        assert.ok(!bodiesOf(field(count), bodies).changed, `${count} bodies again`)
    }
    bodies.clear()
    assert.deepEqual([bodies.count, bodies.nodeCount, bodies.rows, bodies.nodeRows], [0, 0, 1, 1])
    assert.ok(bodies.table.every(Number.isNaN))
    assert.ok(bodiesOf(field(63), bodies).changed, 'after clear()')
    assert.equal(bodiesOf(sceneAt(program(FLOOR(1))), bodies).count, 1)
})

test('world body emission cannot turn a negative instance into a light', () => {
    const tree = sceneAt(program(mesh('box')))
    const [node] = tree.getMeshNodes()
    node.instances = [{ emission: -5, metallic: 3 }, { emission: 2, metallic: -1 }]
    tree.materials[node.materialId].emissionVaries = true
    const { table } = bodiesOf(tree)
    assert.ok(table[20] === 0)
    assert.equal(table[19], 1)
    assert.equal(table[BODY_TEXELS * 4 + 19], 0)
    assert.equal(table[BODY_TEXELS * 4 + 20], -2)
})

test('world means inherit history only for copies that keep the marked read', () => {
    const copies = 'replicate(copies: 5, mesh("box").material(surface(previous(o1)).emit(strength: 2)))'
    const source = program(copies, 'search synth\nscene(mesh("box")).write(o1)')
    const tree = SceneTree.fromIR(compileScenes(compile(source))[1].ir)
    tree.expandReplicatedInstances(0)
    const [node] = tree.getMeshNodes()
    const records = node.instances
    delete records[0].albedoSurface
    delete records[0].previousFrame
    delete records[1].albedoSurface
    records[1].previousFrame = false
    Object.assign(records[2], { albedoSurface: 'o1', previousFrame: undefined })
    Object.assign(records[3], { albedoSurface: 'o2', previousFrame: true })
    records[4].albedoSurface = null
    const emitters = new EmitterSet().collect([node], tree.materials, [0, 0, 0])
    const keys = emitters.textures.slice(0, emitters.textureCount).map(entry => entry.surface)
    assert.deepEqual(keys, ['scene_prev_o1', 'o1', 'scene_prev_o2'])
    const bodies = new WorldBodies().collect([node], n => renderer.resolveMaterial(n, tree.materials),
        emitters, surface => keys.indexOf(surface))
    assert.equal(bodies.count, records.length)
    assert.deepEqual(records.map((_, i) => bodies.table[i * BODY_TEXELS * 4 + 21]), [0, 1, 1, 2, -1])
})

test('world bodies validate instance values before writing the material table', () => {
    const tree = sceneAt(program(mesh('box')))
    const [node] = tree.getMeshNodes()
    for (const record of [{ baseColor: [1, NaN, 1] }, { metallic: NaN }, { emission: Infinity }]) {
        node.instances = [record]
        assert.throws(() => new WorldBodies().collect([node], () => tree.materials[node.materialId]),
            { code: 'ERR_SCENE_INSTANCE_RECORD' })
    }
})

test('emitter collection reports missing instance records with a scene error', () => {
    const tree = sceneAt(program(mesh('box')))
    const [node] = tree.getMeshNodes()
    for (const instances of [[null], Array(1)]) {
        node.instances = instances
        assert.throws(() => new EmitterSet().collect([node], tree.materials, [0, 0, 0]),
            { code: 'ERR_SCENE_INSTANCE_RECORD' })
    }
})

test('world light cannot turn a negative gather radius into a positive squared reach', () => {
    const frame = sceneAt(program(mesh('box')))
    const meshNodes = frame.getMeshNodes()
    const emitters = new EmitterSet()
    emitters.collect(meshNodes, frame.materials, [0, 0, 0])
    const { light } = worldPrograms('glsl', false)
    const input = { meshNodes, volumeNodes: [], materials: frame.materials, meshRenderer: renderer, emitters }
    assert.equal(light.prepare(input, -2), 0)
    assert.equal(light._read[2], 0)
})

test('world light keeps the gather radius finite when a host replaces a scene value', () => {
    const frame = sceneAt(program(mesh('box', 'size: [256, 256, 256]')))
    const meshNodes = frame.getMeshNodes()
    const emitters = new EmitterSet()
    emitters.collect(meshNodes, frame.materials, [0, 0, 0])
    const { light } = worldPrograms('glsl', true)
    const input = { meshNodes, volumeNodes: [], materials: frame.materials, meshRenderer: renderer, emitters }
    const fallback = light.prepare(input, GI_DEFAULTS.radius)
    const weight = light._read[2]
    assert.ok(fallback > 0 && fallback < light.grid.step)
    for (const radius of [NaN, Infinity, -Infinity, undefined, { valueOf() { throw new Error('coerced radius') } }]) {
        assert.equal(light.prepare(input, radius), fallback)
        assert.equal(light._read[2], weight)
    }
    assert.equal(light.prepare(input, light.grid.step * 2), light.grid.step)
    assert.equal(light._read[2], 1)
    assert.equal(light.prepare(input, 0), 0)
    assert.equal(light._read[2], 0)
})

test('world light cannot reuse hits across shadow mode changes with identical uniforms', () => {
    const { light } = worldPrograms('glsl', false)
    const lighting = { uniforms: {} }
    light._alive = false
    light.keeps(lighting)
    for (const shadowed of [true, false]) {
        light.hold()
        assert.equal(light.keeps(lighting), true)
        light._shadowed = shadowed
        assert.equal(light.keeps(lighting), false)
    }
})

test('world light compares only own lighting uniforms between frames', () => {
    const { light } = worldPrograms('glsl', false)
    const uniforms = Object.assign(Object.create({ get stale() { throw new Error('inherited uniform') } }), { gain: 1 })
    light._alive = false
    assert.equal(light.keeps({ uniforms }), false)
    light.hold()
    assert.equal(light.keeps({ uniforms }), true)
    uniforms.gain = 2
    assert.equal(light.keeps({ uniforms }), false)
})

test('world light fits the current frame when bodies join or leave a measured loop', () => {
    const single = sceneAt(program(mesh('box')))
    const pair = sceneAt(program([mesh('box'), mesh('sphere', 'pos: [20, 0, 0]')]))
    const light = new WorldLight({}, 'glsl', { origin: [0, 0, 0], filterPasses: [{}, {}] }, false, 0)
    for (const [previous, frame] of [[single, pair], [pair, single]]) {
        const loop = new LoopBoxes().copy(bodiesOf(previous))
        const meshNodes = frame.getMeshNodes()
        const emitters = new EmitterSet()
        emitters.collect(meshNodes, frame.materials, [0, 0, 0])
        const reach = light.prepare({ meshNodes, volumeNodes: [], materials: frame.materials, meshRenderer: renderer, emitters, loop }, 1)
        const grid = gridOf(frame)
        const { uniforms } = light.tracePass
        assert.equal(reach, Math.min(1, grid.step))
        assert.deepEqual(uniforms.u_worldFirst, [...grid.first, grid.step])
        assert.deepEqual(uniforms.u_worldMany, [...grid.many, grid.tilesAcross])
        assert.equal(uniforms.u_worldNodes, bodiesOf(frame).nodeCount)
    }
})

test('loop growth preserves old extents and starts new probe bounds away from the origin', () => {
    const start = bodiesOf(sceneAt(program(FLOOR(60))))
    const later = bodiesOf(sceneAt(program([FLOOR(12), mesh('sphere', 'pos: [20, -5, 3]')])))
    const loop = new LoopBoxes().copy(start)
    assert.equal(loop.holds(later), false)
    loop.widen(later)
    assert.equal(loop.holds(later), true)
    assert.equal(loop.holds(start), true)
    assert.deepEqual(loop.boxes.subarray(0, 6), start.boxes.subarray(0, 6))
    assert.deepEqual(loop.boxes.subarray(6), later.boxes.subarray(6, 12))
    assert.equal(loop.flats[0], start.flats[0])
    const grid = new WorldGrid()
    assert.equal(grid.fit(loop), true)
    assert.equal(grid.fit(loop), false)
    assert.equal(grid.tilesAcross, Math.ceil(Math.sqrt(grid.count)))
    assert.equal(grid.tilesDown, Math.ceil(grid.count / grid.tilesAcross))
    loop.copy(start)
    assert.equal(loop.count, 1)
    assert.deepEqual(loop.boxes, start.boxes.subarray(0, 6))
    assert.equal(grid.fit(loop), true)
})

test('world rays enclose the rendered capsule even when its hemispheres meet', () => {
    const params = { radius: 2, height: 1 }
    const shape = { measures: [0, 0, 0], half: [0, 0, 0] }
    rayShapeOf('capsule', params, shape)
    const { geo } = createMeshGeometry('capsule', params)
    const top = Math.max(...geo.positions.filter((_, i) => i % 3 === 1))
    assert.equal(shape.half[1], top)
})

test('world ray depths follow the same tessellation limits as mesh builders', () => {
    const shape = (kind, params) => {
        const out = { measures: [0, 0, 0], half: [0, 0, 0] }
        assert.ok(rayShapeOf(kind, params, out))
        return out
    }
    for (const [kind, key] of [['sphere', 'segments'], ['icosphere', 'subdivisions'],
        ['capsule', 'rings'], ['torus', 'tubeSegments']]) {
        const limit = MAX_PRIMITIVE_COUNTS[key]
        assert.deepEqual(shape(kind, { [key]: 1e9 }), shape(kind, { [key]: limit }), kind)
    }
    assert.deepEqual(shape('cylinder', Object.create({ segments: 3, radius: 5 })), shape('cylinder', {}))
    assert.deepEqual(shape('box', Object.create({ size: [4, 2, 1] })), shape('box', {}))
})

test('ray shape distances are nonnegative for mirrored primitive dimensions', () => {
    const shape = { measures: [0, 0, 0], half: [0, 0, 0] }
    for (const kind of ['sphere', 'icosphere', 'cylinder', 'cone', 'capsule', 'torus', 'plane', 'grid']) {
        const dimensions = sign => ({ radius: sign, height: sign * 3, width: sign * 2, tube: sign * 0.25 })
        assert.ok(rayShapeOf(kind, dimensions(1), shape))
        const expected = structuredClone(shape)
        assert.ok(rayShapeOf(kind, dimensions(-1), shape))
        assert.deepEqual(shape, expected, kind)
    }
})

test('grid fits repeated bounds from a single read of each array slot', () => {
    const boxes = [-50, -1, -50, 50, 0, 50, -1, 0, -1, 1, 2, 1]
    const flats = [100, 0]
    const grid = new WorldGrid()
    assert.equal(grid.fit({ count: 2, boxes, flats }), true)
    for (const values of [boxes, flats]) {
        const wrapped = values.slice()
        let reads = 0
        Object.defineProperty(wrapped, 0, {
            get() {
                assert.equal(++reads, 1)
                return values[0]
            },
        })
        assert.equal(grid.fit({ count: 2, boxes: values === boxes ? wrapped : boxes, flats: values === flats ? wrapped : flats }), false)
        assert.equal(reads, 1)
    }
})

test('grid and loop reject inherited dimensions without reading them or replacing the previous fit', () => {
    const bodies = { count: 1, boxes: [0, 0, 0, 1, 1, 1], flats: [0] }
    const grid = new WorldGrid()
    grid.fit(bodies)
    const loop = new LoopBoxes().copy(bodies)
    for (const field of ['boxes', 'flats']) {
        const sparse = bodies[field].slice()
        delete sparse[0]
        const proto = Object.create(Array.prototype)
        Object.defineProperty(proto, 0, { get: () => assert.fail('inherited dimension') })
        Object.setPrototypeOf(sparse, proto)
        const invalid = { ...bodies, [field]: sparse }
        assert.throws(() => grid.fit(invalid), RangeError)
        assert.throws(() => loop.widen(invalid), RangeError)
        assert.throws(() => loop.copy(invalid), RangeError)
        if (field === 'boxes') assert.throws(() => loop.holds(invalid), RangeError)
        assert.equal(grid.fit(bodies), false)
        assert.deepEqual([...loop.boxes], bodies.boxes)
        assert.deepEqual([...loop.flats], bodies.flats)
    }
})

test('the grid rejects overflow without corrupting a previous fit', () => {
    const grid = gridOf(sceneAt(program(mesh('sphere'))))
    const previous = told(grid)
    for (const limit of [Infinity, Number.MAX_VALUE]) {
        const boxes = new Float64Array([-limit, 0, 0, limit, 1, 1])
        assert.throws(() => grid.fit({ count: 1, boxes, flats: [0] }), RangeError)
        assert.equal(told(grid), previous)
    }
})

test('finite scene bounds cannot place a probe or its offset outside float32', () => {
    const grid = gridOf(sceneAt(program(mesh('sphere'))))
    const previous = told(grid)
    const limit = (2 - 2 ** -23) * 2 ** 127
    // The adjacent probe can overflow near the positive limit. A grid spanning
    // both signs can instead overflow the offset added to the first probe.
    for (const low of [limit, -limit]) {
        const boxes = new Float64Array([0, 0, low, 1, 1, limit])
        assert.throws(() => grid.fit({ count: 1, boxes, flats: [0] }), /finite 32-bit/)
        assert.equal(told(grid), previous)
    }
    grid.fit({ count: 1, boxes: [0, 0, 0, 1, 1, limit], flats: [0] })
    assert.ok(Number.isFinite(Math.fround(grid.first[2] + (grid.many[2] - 1) * grid.step)))
})

test('the grid keeps to its limits and stands on whole multiples of its cell', () => {
    const things = [mesh('box', 'size: [1, 2, 1], pos: [1, 1, 0]'), mesh('sphere', 'radius: 0.5, pos: [-2, 0.5, 1]')]
    const scenes = {
        room: [FLOOR(9), ...things], tower: [mesh('box', 'size: [1, 300, 1]')], sheet: [mesh('plane', 'width: 7, height: 3')], speck: [mesh('sphere', 'radius: 0.00001')],
        far: [mesh('box', 'pos: [70000, 0, 0]')], farther: [mesh('box', 'pos: [90000, 0, 0]')], nothing: []
    }
    for (const [name, scene] of Object.entries(scenes)) {
        const grid = gridOf(sceneAt(program(scene)))
        assert.ok(grid.count <= MAX_PROBES && grid.many.every(v => v >= 2) && grid.step > 0, `${name}: ${told(grid)}`)
        const { boxes } = new WorldBodies().collect(sceneAt(program(scene)).getMeshNodes())
        const reach = Math.max(0, ...Array.from(boxes.subarray(0, scene.length * 6), Math.abs))
        const longest = Math.max(0, ...[0, 1, 2].map(k => Math.max(...scene.map((_, i) => boxes[i * 6 + 3 + k])) - Math.min(...scene.map((_, i) => boxes[i * 6 + k]))).filter(Number.isFinite))
        assert.ok(grid.step >= reach / 65536 && grid.step >= longest / 512, `${name}: a cell of ${grid.step} for ${longest} units, ${reach} away`)
        assert.ok(close(Math.log2(grid.step) * 8 % 1, 0) || close(Math.abs(Math.log2(grid.step) * 8 % 1), 1), `${name}: a cell of ${grid.step}`)
        grid.first.forEach(v => assert.ok(close((v / grid.step - 0.5) % 1, 0, 1e-6) || close(Math.abs((v / grid.step - 0.5) % 1), 1, 1e-6), `${name}: ${v} is not in the middle of a cell`))
        assert.ok(grid.tilesAcross * grid.tilesDown >= grid.count)
    }
    // A mesh that moves inside the box of the others leaves it as it is.
    const standing = told(gridOf(sceneAt(program(scenes.room))))
    for (const x of [-1.5, 0.3, 2.2]) assert.equal(told(gridOf(sceneAt(program([...scenes.room, mesh('box', `size: [0.4, 0.4, 0.4], pos: [${x}, 1, ${x / 2}]`)])))), standing)
})

test('a floor without end leaves the grid to the things on it and to their surroundings', () => {
    const things = [mesh('box', 'size: [1, 2, 1], pos: [1, 1, 0]'), mesh('sphere', 'radius: 0.5, pos: [-2, 0.5, 1]')]
    const wide = [40, 100, 1000].map(size => gridOf(sceneAt(program([FLOOR(size), ...things]))))
    assert.equal(new Set(wide.map(told)).size, 1, wide.map(told).join(' '))
    const [grid] = wide
    const reach = [0, 2].map(k => [grid.first[k] - grid.step / 2, grid.first[k] + (grid.many[k] - 0.5) * grid.step])
    // The things are 4 long. The grid goes as far around them, and not below the floor.
    for (const [low, high] of reach) assert.ok(low <= -4 && high >= 4 && high - low < 15, `${reach}`)
    assert.ok(grid.first[1] - grid.step / 2 >= -0.1 - grid.step, `${grid.first[1]}`)
    // Three walls without end as well, and none of a room that they close.
    const walls = size => [FLOOR(size), mesh('box', `size: [0.1, ${size}, ${size}], pos: [-6, 0, 0]`), mesh('box', `size: [${size}, ${size}, 0.1], pos: [0, 0, -6]`)]
    assert.equal(told(gridOf(sceneAt(program([...walls(100), ...things])))), told(gridOf(sceneAt(program([...walls(1000), ...things])))))
})

test('the grid stands still during the loop, and only a value from outside moves it', () => {
    const ball = x => mesh('sphere', `radius: 0.5, pos: [${x}, 1, 0]`)
    for (const [name, x] of Object.entries({
        'a slow way': '20 * sin(6.283185307 * time)', 'once more often than the loop is looked at': '20 * sin(804.247719318987 * time)', 'eight times to and fro': '20 * sin(50.265482457 * time + 0.785398)',
        // These begin again at the end of the loop, and in the middle of it. What they do just before that is not looked at.
        'a steady pace': 'map(time, to: [-20, 20])', 'a steady pace that begins again': '40 * fract(time + 0.503) - 20', 'a way of noise': '20 * snoise(cos(6.283185307 * time), y: sin(6.283185307 * time), seed: 5)'
    })) {
        const { tree, setPhase } = moving(program([FLOOR(6), ball(x)]))
        const loop = measureLoop(tree, setPhase)
        const grid = new WorldGrid()
        grid.fit(loop)
        const reach = [grid.first[0] - grid.step / 2, grid.first[0] + (grid.many[0] - 0.5) * grid.step]
        if (!name.includes('noise')) assert.ok(reach[0] <= -19 && reach[1] >= 19, `${name}: ${reach}`)
        const bodies = new WorldBodies()
        for (let i = 0; i < 601; i++) {
            setPhase(i / 601)
            assert.ok(loop.holds(bodies.collect(tree.getMeshNodes())), `${name} at ${i / 601}`)
        }
    }
    // A scene of many bodies is looked at 31 times. A steady pace still keeps to the box.
    const many = moving(program([FLOOR(6), ball('map(time, to: [-20, 20])'), `iterate(i: 600, ${mesh('box', 'size: [0.1, 0.1, 0.1], pos: [i.pos, 0.5, 0]')})`]))
    let looked = 0
    const wide = measureLoop(many.tree, time => { looked++; many.setPhase(time) })
    many.setPhase(0.9999)
    assert.ok(looked === 31 && wide.holds(new WorldBodies().collect(many.tree.getMeshNodes())), `${looked} times`)
    // A motion that comes back just as often as the loop is looked at is seen in one place only. Its
    // frames widen the box, each for itself: the same time has the same grid, whatever came before.
    const swing = moving(program([FLOOR(6), ball('20 * sin(797.9645340118075 * time)')]))
    const narrow = measureLoop(swing.tree, swing.setPhase)
    const at = time => {
        swing.setPhase(time)
        const bodies = new WorldBodies().collect(swing.tree.getMeshNodes())
        const grid = new WorldGrid()
        const holds = narrow.holds(bodies)
        const wider = new LoopBoxes().copy(narrow)
        wider.widen(bodies)
        grid.fit(holds ? narrow : wider)
        return `${holds} ${told(grid)}`
    }
    const times = [0, 1 / 508, 0.013, 0.3, 1 / 508, 0, 0.3, 0.013]
    const found = times.map(at)
    times.forEach((time, i) => assert.equal(found[i], found[times.indexOf(time)], `at ${time}`))
    assert.ok(found[0].startsWith('true') && found[1].startsWith('false') && found[0].slice(5) !== found[1].slice(6), `${found[0]} and ${found[1]}`)
    // A scene that cannot take a value at some time has no box of its loop. Its frames find their own places.
    assert.equal(measureLoop(swing.tree, time => { if (time > 0.5) throw new RangeError('no such size') }).count, 0)
    // A host can write to the tree. The box of the frame joins that of the loop, and the grid changes in steps.
    const { tree, setPhase } = moving(program([FLOOR(6), ball('0')]))
    const loop = measureLoop(tree, setPhase)
    const seen = new Set()
    const ballNode = tree.getMeshNodes()[1]
    for (let x = 0; x < 20; x += 0.1) {
        ballNode.position = [x, 1, 0]
        tree.updateWorldMatrices()
        const bodies = new WorldBodies().collect(tree.getMeshNodes())
        const grid = new WorldGrid()
        grid.fit(loop.holds(bodies) ? loop : (() => { const wider = new LoopBoxes().copy(loop); wider.widen(bodies); return wider })())
        seen.add(told(grid))
    }
    assert.ok(seen.size > 3 && seen.size < 30, `${seen.size} grids in 200 frames`)
})

test('world WGSL ignores inherited guide options', () => {
    const view = guideView('wgsl')
    const generate = () => [
        worldJoinShader('wgsl', view, 'none'),
        worldGatherShader('wgsl', view, false),
        worldSpreadShader('wgsl', view, false),
    ]
    const expected = generate()
    const properties = { guide: false, more: 'unexpected extra', uniforms: 'unexpected fields' }
    const saved = Object.getOwnPropertyDescriptors(Object.prototype)
    let actual
    try {
        for (const [key, value] of Object.entries(properties)) {
            Object.defineProperty(Object.prototype, key, { value, writable: true, configurable: true })
        }
        actual = generate()
    } finally {
        for (const key of Object.keys(properties)) {
            if (Object.hasOwn(saved, key)) Object.defineProperty(Object.prototype, key, saved[key])
            else delete Object.prototype[key]
        }
    }
    assert.deepEqual(actual.map((source, index) => source === expected[index]), [true, true, true])
})

test('world guide shaders accept only own source strings without reading getters', () => {
    for (const [lang, key, build] of [
        ['glsl', 'functions', view => worldGatherShader('glsl', view, false)],
        ['wgsl', 'functions', view => worldSpreadShader('wgsl', view, true)],
        ['wgsl', 'fields', view => worldGatherShader('wgsl', view, false)],
        ['wgsl', 'vectors', view => worldJoinShader('wgsl', view, 'none')],
    ]) {
        const view = guideView(lang)
        Object.setPrototypeOf(view, { [key]: view[key] })
        delete view[key]
        assert.throws(() => build(view), TypeError)
        let reads = 0
        Object.defineProperty(view, key, { get() { reads++; return '' } })
        assert.throws(() => build(view), TypeError)
        assert.equal(reads, 0)
    }
})

test('world guide shaders reject buffer views even with own source strings', () => {
    for (const lang of ['glsl', 'wgsl']) {
        for (const view of [new Float32Array(1), new DataView(new ArrayBuffer(4))]) {
            Object.assign(view, guideView(lang))
            assert.throws(() => worldGatherShader(lang, view, false), TypeError)
            structuredClone(view.buffer, { transfer: [view.buffer] })
            assert.throws(() => worldGatherShader(lang, view, false), TypeError)
        }
    }
})

test('world joins reject unknown picture modes before emitting a missing helper', () => {
    for (const lang of ['glsl', 'wgsl']) {
        assert.throws(() => worldJoinShader(lang, guideView(lang), 'invalid'), RangeError)
    }
})

test('world light handles cancelling normals and a point exactly on a probe', () => {
    for (const lang of ['glsl', 'wgsl']) {
        const view = guideView(lang)
        for (const picture of ['none', 'frame', 'cube']) {
            const join = worldJoinShader(lang, view, picture)
            assert.match(join, /if \(far <= 0\.0 \|\| dot\(normal, normal\) <= 0\.0\) \{ return( out)?; \}\s+.*spread.*\s+normal = normalize\(normal\);/)
        }
        for (const shader of [worldGatherShader, worldSpreadShader]) {
            for (const split of [false, true]) {
                const source = shader(lang, view, split)
                assert.match(source, /toward = worldPlace\(low \+ \w+\(corner\)\) - at;\s+\w+ above = 0\.5;\s+if \(dot\(toward, toward\) > 0\.0\) \{ above \+= dot\(normalize\(toward\), normal\) \* 0\.5; \}/)
            }
        }
    }
})

test('the filters take each choice of a probe and of its rays equally often, wherever a pixel lies', () => {
    // What the shaders reckon there are whole numbers and two weights, so a script reckons the same.
    const script = text => text.replace(/\b(\d)u\b/g, '$1').replace(/vec2u\((\d)\)/g, '$1').replace(/= p >> (\d);/, '= xy(p.x >> $1, p.y >> $1);')
        .replace(/\b(ivec2|vec2i)\(/g, 'xy(').replace(/\b(ivec2|int|let) (\w+) =/g, 'const $2 =').replace(/\b(float|f32)\(/g, 'Number(')
    const run = (name, body) => new Function(name, `const xy = (x, y) => ({ x, y })\n${body}`)
    const all = Object.fromEntries(['glsl', 'wgsl'].map(lang => {
        const [picture, alone] = [true, false].map(split => script(worldGatherShader(lang, guideView(lang), split)))
        // Which of the 16 rays of a patch a turn takes, and how often each of them counts.
        const raysOf = text => {
            const [, many, low, high] = /k < (\d); k\+\+\) \{\s*const (?:one|part) = (xy\(.*?\)) \+ (xy\(.*?\)) \* 2;/.exec(text)
            const [, weight] = /light \+= (.*?) \* ray\.rgb/.exec(text)
            return run('turn', `return Array.from({ length: ${many} }, (_, k) => { const [a, b] = [${low}, ${high}]; return [a.x + 2 * b.x + 4 * (a.y + 2 * b.y), ${weight}] })`)
        }
        return [lang, { turnOf: run('p', /worldTurn\([^)]*\)[^{]*\{([^}]*)\}/.exec(picture)[1]), rays: [raysOf(picture), raysOf(alone)] }]
    }))
    const { turnOf, rays } = all.glsl
    const turns = Array(36)
    for (let y = 0; y < 12; y++) {
        for (let x = 0; x < 12; x++) {
            assert.deepEqual(all.wgsl.turnOf({ x, y }), turnOf({ x, y }), `both languages at ${x} ${y}`)
            // The spread pass takes 4 pixels in a row, and the wide filter 3 such windows, 2 pixels apart.
            const weight = new Map()
            const across = [1, 1, 2, 2, 2, 2, 1, 1]
            across.forEach((a, i) => across.forEach((b, j) => {
                const { x: place, y: turn } = turnOf({ x: x + i, y: y + j })
                turns[place] = turn
                weight.set(`${place} ${turn}`, (weight.get(`${place} ${turn}`) ?? 0) + a * b)
            }))
            assert.deepEqual([weight.size, ...new Set(weight.values())], [36, 4], `from ${x} ${y}`)
        }
    }
    // Any 8 places in a row have all 8 turns.
    for (let from = 0; from + 8 <= 36; from++) assert.deepEqual(turns.slice(from, from + 8).sort(), [0, 1, 2, 3, 4, 5, 6, 7], `places from ${from}`)
    // Each ray of a patch counts once on the mean, in both kinds and in both languages.
    for (const [kind, name] of ['with a picture', 'alone'].entries()) {
        const counts = Array(16).fill(0)
        for (const turn of turns) {
            assert.deepEqual(all.wgsl.rays[kind](turn), rays[kind](turn), name)
            for (const [ray, weight] of rays[kind](turn)) counts[ray] += weight / 36
        }
        assert.ok(counts.every(count => close(count, 1)), `${name}: ${counts}`)
    }
})

test('a program counts its bodies, and warns of what world light does not see', () => {
    const compiled = children => {
        const result = compile(program(children, 'search synth, synth3d'))
        const ir = compileScene(result)
        return { ir, codes: result.diagnostics.filter(({ code }) => code === 'S018') }
    }
    const volume = `volume(vol0)${WHITE}`
    const loaded = `mesh(mesh0)${WHITE}`
    for (const mode of GI_MODES) {
        const gi = `gi(mode: "${mode}")`
        assert.equal(compiled([gi, FLOOR(1)]).codes.length, 0, mode)
        assert.equal(compiled([gi, FLOOR(1)]).ir.gi.mode, mode)
        const { codes } = compiled([FLOOR(1), volume, loaded, gi, loaded])
        assert.equal(codes.length, mode === 'screen' ? 0 : 1, mode)
        if (mode === 'screen') continue
        assert.match(codes[0].message, new RegExp(`with mode "${mode}" lights volumes and loaded meshes, but they send and stop no world light. This scene has 3`))
        assert.equal(codes[0].severity, 'warning')
        assert.equal(program([FLOOR(1), volume, loaded, gi, loaded], 'search synth, synth3d').split('\n')[codes[0].location.line - 1].slice(codes[0].location.column - 1, codes[0].location.column + 1), 'gi')
        // At the limit it compiles, single and as copies. One more is refused there. A loaded mesh does not count.
        assert.ok(compiled([gi, `iterate(i: 64, iterate(j: 64, ${mesh('box')}))`, loaded]).ir)
        assert.throws(() => compiled([gi, `iterate(i: 64, iterate(j: 64, ${mesh('box')}))`, FLOOR(1)]), /takes at most 4096 meshes and copies, but this scene has 4097/)
        assert.throws(() => compiled([gi, `replicate(copies: 1366, ${mesh('box')}, ${mesh('cone')}, ${mesh('torus')})`]), /but this scene has 4098/)
    }
    assert.ok(compiled(['gi()', `iterate(i: 5000, ${mesh('box')})`]).ir, 'the light of the picture has no such limit')
    // In a live tree the frame refuses it.
    const tree = sceneAt(program(`iterate(i: ${MAX_WORLD_BODIES}, ${mesh('box')})`))
    assert.equal(bodiesOf(tree).count, MAX_WORLD_BODIES)
    const nodes = [...tree.getMeshNodes(), ...sceneAt(program(FLOOR(1))).getMeshNodes()]
    assert.throws(() => new WorldBodies().collect(nodes), error => error.code === 'ERR_SCENE_WORLD_LIMIT' && /at most 4096/.test(error.message))
})

function worldPrograms(lang, withPicture) {
    const backend = { programs: new Map() }
    const config = new GBufferConfig(64, 64)
    const light = new WorldLight(backend, lang, { origin: [0, 0, 0], filterPasses: [{}, {}] }, withPicture, 0)
    const plan = (count = 1, cube = false, shadowed = false) => {
        const batch = { specs: new Map(), accept: [] }
        light.plan(config, count, cube, shadowed, 'mean', batch)
        return batch
    }
    return { light, plan, programs: backend.programs }
}

test('joint world planning rejects conflicting layouts without changing the live trace', () => {
    const config = new GBufferConfig(64, 64)
    for (const lang of ['glsl', 'wgsl']) {
        const { light, plan, programs } = worldPrograms(lang, true)
        const install = batch => {
            for (const [id, spec] of batch.specs) programs.set(id, spec)
            for (const accept of batch.accept) accept()
        }
        install(plan())
        const trace = light.tracePass
        const live = light.lightingProgram
        const batch = plan(2, true, true)
        const specs = new Map(batch.specs)
        const callbacks = batch.accept.length
        const add = (cube, shadowed, mean) => light.plan(config, 2, cube, shadowed, mean, batch)
        add(true, true, 'mean')
        for (const args of [[false, true, 'mean'], [true, false, 'mean'], [true, true, 'other']]) {
            assert.throws(() => add(...args), /world lighting.*layout/)
        }
        assert.equal(batch.accept.length, callbacks)
        assert.equal(batch.specs.size, specs.size)
        for (const [id, spec] of specs) assert.equal(batch.specs.get(id), spec)
        assert.equal(light.tracePass, trace)
        assert.equal(light.lightingProgram, live)
        const retained = plan()
        assert.deepEqual([retained.specs.size, retained.accept.length], [0, 0])
        assert.throws(() => light.plan(config, 1, false, false, 'other', retained), /world lighting.*layout/)
        install(plan(2, true, true))
        assert.notEqual(light.tracePass, trace)
        assert.notEqual(light.lightingProgram, live)
    }
})

test('world programs are reused only after acceptance and while the backend holds the same version', () => {
    const { light, plan, programs } = worldPrograms('glsl', true)
    const batch = plan()
    const trace = light.tracePass.program
    const lighting = light.lightingProgram
    const needed = (...args) => new Set(plan(...args).specs.keys())
    const all = new Set(batch.specs.keys())
    assert.equal(all.size, 5)
    for (const [id, spec] of batch.specs) programs.set(id, spec)
    assert.deepEqual(needed(), all)
    for (const accept of batch.accept) accept()
    assert.equal(needed().size, 0)
    const replacement = (ids, others = []) => {
        const fresh = [...ids].filter(id => !others.includes(id))
        assert.equal(fresh.length, 1)
        assert.match(fresh[0], /^scene_world_lighting@\d+$/)
        assert.notEqual(fresh[0], lighting)
        assert.deepEqual(ids, new Set([...others, fresh[0]]))
        assert.equal(light.lightingProgram, lighting)
    }
    replacement(needed(2))
    replacement(needed(1, false, true), [trace])
    assert.deepEqual(needed(1, true), new Set(['scene_world_join_cube@0']))
    const replacementTrace = {}
    programs.set(trace, replacementTrace)
    assert.deepEqual(needed(), new Set([trace]))
    programs.delete(lighting)
    replacement(needed(), [trace])
    const released = []
    light.release(id => {
        released.push(id)
        programs.delete(id)
    })
    assert.deepEqual(released.sort(), [...all].filter(id => id !== trace).sort())
    assert.equal(programs.get(trace), replacementTrace)
    assert.deepEqual(needed(), all)
})

test('world hits relight on a program switch and hold only while the accepted layout stays live', () => {
    for (const lang of ['glsl', 'wgsl']) for (const [a, b] of [[1, 2], [2, 1]]) {
        const { light, plan, programs } = worldPrograms(lang, false)
        Object.assign(light.backend, { createTexture() {}, destroyTexture() {}, uploadDataTexture() {} })
        const released = new Set()
        light.backend.releaseProgram = program => {
            assert.ok(!released.has(program))
            released.add(program)
        }
        const install = batch => {
            for (const [id, spec] of batch.specs) programs.set(id, spec)
            for (const accept of batch.accept) accept()
        }
        const tree = sceneAt(program(mesh('box')))
        const emitters = new EmitterSet()
        const meshNodes = tree.getMeshNodes()
        emitters.collect(meshNodes, tree.materials, [0, 0, 0])
        const pass = { program: light.lightingProgram, uniforms: {}, inputs: {} }
        const frame = (lightCount, shadowed = false) => {
            light.prepare({ lightCount, shadowed, meshNodes, meshRenderer: renderer,
                materials: tree.materials, emitters, volumeNodes: [], loop: null }, 1)
            light.allocate(64, 64)
            light.bind(pass)
            assert.equal(pass.program, light.lightingProgram)
            const spec = programs.get(pass.program)
            assert.ok(spec && !released.has(spec))
            assert.equal(Number(/NUM_LIGHTS(?:: u32 =)? (\d+)/.exec(spec.fragment)[1]), lightCount)
            assert.equal(spec.fragment.includes('u_shadowLights'), shadowed)
            return spec
        }
        install(plan(a))
        const first = frame(a)
        light.keeps(pass)
        light.hold()
        // An abandoned build cannot evict the live light or invalidate its hits.
        const proposed = plan(b)
        assert.equal(proposed.specs.size, 1)
        assert.equal(frame(a), first)
        assert.equal(light.keeps(pass), true)
        install(plan(b))
        const second = frame(b)
        assert.notEqual(first, second)
        assert.equal(light.keeps(pass), false)
        light.hold()
        for (const [count, spec] of [[a, first], [b, second]]) {
            const cached = plan(count)
            assert.deepEqual([cached.specs.size, cached.accept.length], [0, 0])
            assert.equal(frame(count), spec)
            assert.equal(light.keeps(pass), false)
            light.hold()
            assert.equal(frame(count), spec)
            assert.equal(light.keeps(pass), true)
        }
        install(plan(b, false, true))
        frame(b, true)
        assert.ok(released.has(first) && released.has(second))
        assert.equal(light.keeps(pass), false)
        light.release(id => programs.delete(id))
        assert.equal(programs.size, 0)
    }
})

test('world shader bindings follow the picture, hidden light and shadow passes', () => {
    for (const picture of ['none', 'frame', 'cube']) {
        const split = picture !== 'none'
        const cube = picture === 'cube'
        for (const shadow of [false, true]) {
            const specs = lang => worldPrograms(lang, split).plan(1, cube, shadow).specs
            const glsl = specs('glsl')
            const wgsl = specs('wgsl')
            const check = (pass, slots, outputs) => {
                const id = `scene_world_${pass}@0`
                const spec = wgsl.get(id)
                const bindings = [...spec.fragment.matchAll(/@binding\((\d+)\)\s+var(?:<uniform>)?\s+(\w+)/g)]
                const actual = bindings.map(([, slot, name]) => [slot, name])
                assert.deepEqual(actual.sort((a, b) => a[0] - b[0]), Object.entries(slots), id)
                const samplers = [...glsl.get(id).fragment.matchAll(/uniform\s+(?:highp\s+)?sampler\w+\s+(\w+)/g)]
                const textures = Object.values(slots).filter(name => name.startsWith('u_'))
                // The GLSL guide can declare frame textures even when the join does not read them.
                const unused = pass.startsWith('join_') && picture !== 'frame' ? ['u_giLight', 'u_giNormal'] : []
                assert.deepEqual(samplers.map(m => m[1]).filter(name => !unused.includes(name)).sort(), textures.sort(), id)
                for (const source of [glsl, wgsl]) assert.equal(source.get(id).targets[0].formats.length, outputs, id)
            }
            const scene = ['world', 'u_worldBodies', 'u_worldTree', 'u_worldMeans']
            if (shadow) scene.push('shadow', 'u_shadowTexture0', 'u_shadowTexture1')
            check('trace', scene, 4)
            const hits = { 0: 'gi', 3: 'u_hitLight', 4: 'u_hitNormal' }
            const frame = { 1: 'u_giLight', 2: 'u_giNormal' }
            const guide = cube ? { 5: 'u_giCubeLight', 6: 'u_giCubeNormal' } : frame
            check(`join_${picture}`, { ...hits, ...(split && guide) }, split ? 4 : 3)
            const patches = { ...hits, ...frame, 5: 'u_hitDepth', 7: 'u_patchLight', 8: 'u_patchPlace', 9: 'u_patchNormal' }
            if (split) patches[10] = 'u_patchHidden'
            check('gather', patches, 1)
            check('spread', { ...patches, 11: 'u_worldLight', ...(split && { 12: 'u_pictureLight' }) }, 1)
        }
    }
})

test('the lighting program of a scene without world light holds nothing of it', () => {
    const config = new GBufferConfig(64, 64)
    for (const lang of ['glsl', 'wgsl']) {
        for (const shadows of [false, true]) {
            for (const gi of [false, true]) assert.ok(!/worldWay|worldHitPlace|u_world/.test(config.getDeferredLightingShader(lang, 2, gi, shadows)), `${lang} ${gi} ${shadows}`)
            const hits = config.getDeferredLightingShader(lang, 2, 'hits', shadows)
            assert.match(hits, /worldHitPlace\(.*depth\)/)
            // The light of a hit leaves along its normal, toward no camera.
            assert.match(hits, /V = normal;/)
        }
    }
})

test('world hit lighting keeps identical shader text without inherited array join', async () => {
    const original = await import('../src/rendering/gi-shaders.js')
    const join = Array.prototype.join
    let guarded
    try {
        Array.prototype.join = function (separator) {
            if (this.length === 2 && typeof separator === 'string' && separator.includes('worldPos')) {
                throw new Error('inherited lighting join')
            }
            return Reflect.apply(join, this, arguments)
        }
        guarded = await import('../src/rendering/gi-shaders.js?guarded-join')
    } finally {
        Array.prototype.join = join
    }
    assert.deepEqual(guarded.GI_HITS_LIGHTING_GLSL, original.GI_HITS_LIGHTING_GLSL)
    assert.deepEqual(guarded.GI_HITS_LIGHTING_WGSL, original.GI_HITS_LIGHTING_WGSL)
})
