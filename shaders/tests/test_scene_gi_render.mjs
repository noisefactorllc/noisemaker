#!/usr/bin/env node
/**
 * gi() on WebGL2 and WebGPU, against integration on the CPU.
 *
 * Lamps: each shape lights a floor as the integral over the engine's own mesh
 * does, single and as a copy, turned, stretched and mirrored, in the frame and
 * outside it. Bounced light: a wall in the sun lights a dark floor as the integral
 * over the wall does, less what stands between, in a perspective and a parented
 * orthographic view. The added light is linear in the strength and in intensity,
 * and is gone at intensity 0. Fog does not change it. A textured lamp lights with
 * the mean of its drawn colour in the same frame. A lamp past the limit lights
 * through the gather, with a glow of at most 1. The mirror and the probe show the
 * light of lamps and no bounced light. A tile matches the whole frame. The faces of a
 * cubemap agree along all twelve edges. A repeated frame is identical. An invalid
 * program is refused, and the next one draws.
 *
 *   node shaders/tests/test_scene_gi_render.mjs [--backend webgl2|webgpu]
 */
import assert from 'node:assert/strict'

import { createMeshGeometry } from '../src/geometry/primitives.js'
import { compile } from '../src/lang/index.js'
import { composeWorldMatrix } from '../src/rendering/mesh-instancing.js'
import { MAX_EMITTERS } from '../src/rendering/gi-emitters.js'
import { compileScene } from '../src/rendering/scene-compiler.js'
import { GI_MODES } from '../src/scene/gi.js'
import { mat4 } from '../src/scene/linalg.js'
import { SceneTree } from '../src/scene/tree.js'
import { withScenePage } from './helpers/scene-gi-page.mjs'
import { GI_REFUSALS } from './helpers/scene-gi-refusals.mjs'

const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k]
const sub = (a, b) => add(a, b, -1)
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k]
const unit = a => scale(a, 1 / Math.hypot(...a))

const program = (children, { before = '', settings = '', gamut = '', filter = false } = {}) => `search synth${filter ? ', filter' : ''}
${gamut}${before}scene(
  ambient: 0, ssao: 0, reflections: 0, background: [0, 0, 0], ${settings}
  ${children}
).write(o0)
render(o0)
`
const [WIDTH, HEIGHT] = [320, 180]
const EYE = { pos: [0, 3, 6], target: [0, 0.4, 0], fov: 45 }
const camera = ({ pos, target, fov, height }) => (height
    ? `camera(projection: "orthographic", height: ${height}, pos: [${pos}], target: [${target}])`
    : `camera(pos: [${pos}], target: [${target}], fov: ${fov})`)
const FLOOR = 'mesh("plane", id: "floor", width: 40, height: 40).material(solid(color: [1, 1, 1]))'
const P3 = 'gamut p3\n'

/** The ray through a pixel, counted from the bottom left. */
function viewRay({ pos, target, fov, height }, x, y, [width, rows] = [WIDTH, HEIGHT]) {
    const forward = unit(sub(target, pos))
    const right = unit(cross(forward, [0, 1, 0]))
    const up = cross(right, forward)
    const half = height ? height / 2 : Math.tan(fov * Math.PI / 360)
    const aside = add(scale(right, ((x + 0.5) / width * 2 - 1) * half * width / rows), up, ((y + 0.5) / rows * 2 - 1) * half)
    return height ? { origin: add(pos, aside), way: forward } : { origin: pos, way: unit(add(forward, aside)) }
}

/** Where a view shows the floor, on a coarse grid of pixels. */
function floorPoints(view, step = 20) {
    const points = []
    for (let y = step / 2; y < HEIGHT; y += step) {
        for (let x = step / 2; x < WIDTH; x += step) {
            const { origin, way } = viewRay(view, x, y)
            const t = -origin[1] / way[1]
            if (!(t > 0) || t > 30) continue
            const point = add(origin, way, t)
            // How much of the arriving light a white floor sends on.
            const diffuse = 0.96 * (1 - (1 + way[1]) ** 5)
            points.push({ index: (y * WIDTH + x) * 4, point: [point[0], 0, point[2]], diffuse })
        }
    }
    return points
}

/** World triangles of every glowing mesh, from the engine's own tree and meshes. */
function glowingTriangles(children) {
    const tree = SceneTree.fromIR(compileScene(compile(program(children))))
    if (tree.hasReplicateNodes) tree.expandReplicatedInstances(0)
    const triangles = []
    for (const node of tree.getMeshNodes()) {
        if (!(tree.materials[node.materialId]?.emission > 0)) continue
        const { positions, normals, indices } = createMeshGeometry(node.meshType, node.meshParams).geo
        const worlds = node.instances
            ? node.instances.map((record, k) => composeWorldMatrix(mat4.create(), node.getWorldMatrix(), record, node.id, [k]))
            : [node.getWorldMatrix()]
        for (const world of worlds) {
            const inverse = mat4.create()
            mat4.invert(inverse, world)
            const place = i => [0, 1, 2].map(r => world[r] * positions[i * 3] + world[4 + r] * positions[i * 3 + 1] + world[8 + r] * positions[i * 3 + 2] + world[12 + r])
            const turn = i => [0, 1, 2].map(r => inverse[r * 4] * normals[i * 3] + inverse[r * 4 + 1] * normals[i * 3 + 1] + inverse[r * 4 + 2] * normals[i * 3 + 2])
            for (let i = 0; i < indices.length; i += 3) {
                const [a, b, c] = [place(indices[i]), place(indices[i + 1]), place(indices[i + 2])]
                const out = add(add(turn(indices[i]), turn(indices[i + 1])), turn(indices[i + 2]))
                const face = cross(sub(b, a), sub(c, a))
                if (Math.hypot(...face) > 0) triangles.push([a, b, c, scale(face, Math.sign(dot(face, out)))])
            }
        }
    }
    return triangles
}

/** The share of a surface's light that comes from triangles, seen from their outer side. */
function shareOf(triangles, point, normal) {
    let sum = 0
    const visit = (a, b, c, face, depth) => {
        const to = sub(scale(add(add(a, b), c), 1 / 3), point)
        const square = dot(to, to)
        const size = Math.max(Math.hypot(...sub(b, a)), Math.hypot(...sub(c, b)), Math.hypot(...sub(a, c)))
        if (size * size > 0.04 * square && depth < 7) {
            const [ab, bc, ca] = [scale(add(a, b), 0.5), scale(add(b, c), 0.5), scale(add(c, a), 0.5)]
            const part = scale(face, 0.25)
            visit(a, ab, ca, part, depth + 1)
            visit(ab, b, bc, part, depth + 1)
            visit(ca, bc, c, part, depth + 1)
            visit(ab, bc, ca, part, depth + 1)
            return
        }
        const [high, facing] = [dot(to, normal), dot(to, face)]
        if (high > 0 && facing < 0) sum -= high * facing / (2 * square * square)
    }
    for (const [a, b, c, face] of triangles) visit(a, b, c, face, 0)
    return sum / Math.PI
}

const lamp = (mesh, { color = '[0.02, 0.02, 0.02]', strength = 100 } = {}) => `mesh(${mesh}).material(solid(color: ${color}).emit(strength: ${strength}))`
const only = process.argv.includes('--backend') ? process.argv[process.argv.indexOf('--backend') + 1] : null
const BACKENDS = ['webgl2', 'webgpu'].filter(name => only === null || name === only)
assert.ok(BACKENDS.length > 0, `unknown backend ${only}`)
let failures = 0
const check = async (name, work) => {
    try {
        console.log(`PASS ${name}${await work() ?? ''}`)
    } catch (error) {
        failures++
        console.error(`FAIL ${name}: ${error.message}`)
    }
}

/** Compare a lit image with expected light at points. */
function compare(image, points, expected, channel = 0) {
    let [drawn, wanted, missed, square, count] = [0, 0, 0, 0, 0]
    points.forEach(({ index, diffuse }, i) => {
        const want = expected[i] * diffuse
        if (want < 0.002) return
        const have = image.pixels[index + channel]
        drawn += have
        wanted += want
        missed += (have - want) ** 2
        square += want * want
        count++
    })
    return { ratio: drawn / wanted, error: Math.sqrt(missed / square), count }
}
const percent = ({ ratio, error, count }) => `: ${(ratio * 100).toFixed(1)}% of the exact light, error ${error.toFixed(3)} at ${count} points`

await withScenePage(async ({ render, cubemap, problems, page }) => {
    for (const backend of BACKENDS) {
        const draw = async (dsl, targets = ['scene_lit_color'], options = {}) =>
            render({ backend, width: WIDTH, height: HEIGHT, dsl, targets, ...options })

        await check(`${backend}: full ambient occlusion leaves finite pixels`, async () => {
            const dsl = `search synth3d
noise3d().write3d(vol0, geo0)
scene(volume(vol0, mode: "voxel")).write(o0)
render(o0)`
            const [screen, ao] = await draw(dsl, ['screen', 'scene_ssao'], {
                width: 192, height: 192, effects: ['synth3d/noise3d'], times: [0, 0]
            })
            assert.ok(screen.pixels.every(Number.isFinite), 'nonfinite screen value')
            assert.ok(ao.pixels.every(Number.isFinite), 'nonfinite ambient occlusion')
            assert.ok(ao.pixels.some((v, i) => i % 4 === 0 && v < 0.0001), 'expected full occlusion')
        })

        // [name, mesh, allowed error]
        const shapes = [
            ['a turned box', '"box", size: [0.5, 0.3, 1.4], pos: [0.3, 1, 0], rot: [20, 40, 10]', 0.02],
            ['a mirrored box', '"box", size: [0.5, 0.3, 1.4], pos: [0.3, 1, 0], rot: [20, 40, 10], scale: [-1, 1, 2]', 0.02],
            ['a plane that faces down', '"plane", width: 1.2, height: 0.5, pos: [0, 1.1, 0.2], rot: [160, 0, 0]', 0.02],
            ['a grid', '"grid", width: 1.2, height: 0.5, pos: [0, 0.8, -1]', 0.02],
            ['a sphere', '"sphere", radius: 0.35, segments: 128, pos: [0.4, 0.7, 0.3], scale: [1.2, 1.2, 1.2]', 0.02],
            ['a stretched sphere', '"sphere", radius: 0.3, segments: 64, pos: [0, 0.9, 0], scale: [2, 1, 1], rot: [0, 30, 0]', 0.12],
            ['a flattened sphere', '"sphere", radius: 0.5, segments: 64, pos: [0, 0.9, 0], scale: [1, 0.1, 1], rot: [30, 0, 0]', 0.12],
            ['a cylinder', '"cylinder", radius: 0.2, height: 1.4, segments: 64, pos: [0, 1, 0], rot: [0, 0, 70]', 0.1],
            ['a capsule', '"capsule", radius: 0.2, height: 1.2, segments: 64, rings: 24, pos: [0, 0.9, 0], rot: [0, 0, 60]', 0.1],
            ['a cone', '"cone", radius: 0.4, height: 0.8, segments: 64, pos: [0, 0.9, 0]', 0.2],
            ['a ring', '"torus", radius: 0.6, tube: 0.05, segments: 64, tubeSegments: 24, pos: [0, 0.9, 0], rot: [50, 0, 20]', 0.06]
        ]
        const points = floorPoints(EYE)
        for (const [name, mesh, allowed] of shapes) {
            const triangles = glowingTriangles(lamp(mesh))
            const expected = points.map(({ point }) => 2 * shareOf(triangles, point, [0, 1, 0]))
            for (const copies of [false, true]) {
                await check(`${backend}: ${name} lights the floor${copies ? ' as a copy' : ''}`, async () => {
                    const children = copies ? `replicate(copies: 1, ${lamp(mesh)})` : lamp(mesh)
                    const [image, normals, positions] = await draw(program(`${camera(EYE)}, gi(), ${FLOOR}, ${children}`), ['scene_lit_color', 'scene_gbuf_normal_roughness', 'scene_gbuf_position_emission'])
                    // Leave out pixels that show the lamp.
                    const seen = points.map((entry, i) => i).filter(i => normals.pixels[points[i].index + 1] > 0.99 && Math.abs(positions.pixels[points[i].index + 1]) < 0.01)
                    const result = compare(image, seen.map(i => points[i]), seen.map(i => expected[i]))
                    assert.ok(result.count > 40, `only ${result.count} points`)
                    assert.ok(result.error < allowed && Math.abs(result.ratio - 1) < allowed, percent(result))
                    return percent(result)
                })
            }
        }

        await check(`${backend}: a plane gives no light to its back`, async () => {
            const [image, positions] = await draw(program(`${camera(EYE)}, gi(), ${FLOOR}, ${lamp('"plane", width: 1.2, height: 0.5, pos: [0, 1.1, 0.2]')}`), ['scene_lit_color', 'scene_gbuf_position_emission'])
            const floor = points.filter(({ index }) => positions.pixels[index + 1] < 0.1)
            assert.ok(floor.length > 60 && floor.every(({ index }) => image.pixels[index] === 0))
        })

        await check(`${backend}: a lamp outside the frame lights the floor in it`, async () => {
            const mesh = '"box", size: [0.6, 0.6, 0.6], pos: [-4.6, 0.8, 1.5]'
            const triangles = glowingTriangles(lamp(mesh))
            const [image] = await draw(program(`${camera(EYE)}, gi(), ${FLOOR}, ${lamp(mesh)}`))
            assert.ok(image.pixels.every((v, i) => i % 4 === 3 || v < 1), 'the lamp must be outside the frame')
            const result = compare(image, points, points.map(({ point }) => 2 * shareOf(triangles, point, [0, 1, 0])))
            assert.ok(result.count > 30 && result.error < 0.03, percent(result))
            return percent(result)
        })

        await check(`${backend}: the light is linear in the strength and in intensity, and gone at intensity 0`, async () => {
            const scene = (gi, strength) => program(`${camera(EYE)}, light(type: "directional", dir: [0.5, -1, -0.4], intensity: 1), ${gi} ${FLOOR}, mesh("box", size: [4, 2, 0.2], pos: [0, 1, -1.5]).material(solid(color: [0.8, 0.3, 0.3])), ${lamp('"sphere", radius: 0.2, pos: [0.8, 0.6, 0.6]', { strength })}`)
            const light = async (gi, strength = 100) => (await draw(scene(gi, strength)))[0].pixels
            const [none, off, one, two, dark, double] = [await light(''), await light('gi(intensity: 0),'), await light('gi(),'), await light('gi(intensity: 2),'), await light('gi(),', 0), await light('gi(),', 200)]
            assert.ok(none.every((v, i) => v === off[i]), 'intensity 0 must draw what a scene without gi() draws')
            const sum = (a, b) => points.reduce((total, { index }) => total + a[index] - b[index], 0)
            const [byIntensity, byStrength] = [sum(two, none) / sum(one, none), sum(double, dark) / sum(one, dark)]
            assert.ok(Math.abs(byIntensity - 2) < 0.005 && Math.abs(byStrength - 2) < 0.005, `${byIntensity} and ${byStrength} times the light`)
            return `: ${byIntensity.toFixed(4)} and ${byStrength.toFixed(4)} times the light at twice the setting`
        })

        // The sun shines along the floor onto a red wall.
        const SUN = 'light(type: "directional", dir: [0, 0, -1], intensity: 3)'
        const WALL = 'mesh("box", size: [5, 2.5, 0.2], pos: [0, 1.25, -2.1]).material(solid(color: [0.9, 0.09, 0.045]))'
        const blocked = (p, q, { center, half }) => {
            let [near, far] = [1e-4, 1 - 1e-4]
            for (let k = 0; k < 3; k++) {
                const [a, b] = [-1, 1].map(s => (center[k] + s * half[k] - p[k]) / (q[k] - p[k]))
                near = Math.max(near, Math.min(a, b))
                far = Math.min(far, Math.max(a, b))
            }
            return near < far
        }
        const fromWall = (view, point, blockers = []) => {
            let sum = 0
            const [columns, rows] = [100, 50]
            for (let i = 0; i < columns; i++) {
                for (let j = 0; j < rows; j++) {
                    const q = [((i + 0.5) / columns - 0.5) * 5, (j + 0.5) / rows * 2.5, -2]
                    const to = sub(q, point)
                    const square = dot(to, to)
                    if (blockers.some(box => blocked(point, q, box))) continue
                    const eye = view.height ? unit(sub(view.pos, view.target)) : unit(sub(view.pos, q))
                    const middle = unit(add(eye, [0, 0, 1]))
                    const sent = 0.96 * (1 - (1 - dot(middle, eye)) ** 5) * 0.9 / Math.PI * 3
                    sum += to[1] * -to[2] / (square * square) * sent
                }
            }
            return sum * 5 * 2.5 / (columns * rows) / Math.PI
        }
        const POST = { center: [-1.2, 1, -1.2], half: [0.03, 1, 0.03] }
        const SLAB = { center: [0.8, 0.5, -0.9], half: [0.8, 0.5, 0.05] }
        const solid = ({ center, half }) => `mesh("box", size: [${half.map(v => v * 2)}], pos: [${center}]).material(solid(color: [0, 0, 0]))`
        const flat = { pos: [0, 4, 6], target: [0, 0.6, 0], height: 5.5 }
        const views = [
            ['a perspective view', EYE, camera(EYE), [], 0.12],
            ['a perspective view behind a post and a slab', EYE, camera(EYE), [POST, SLAB], 0.17],
            ['a parented orthographic view', flat, 'group(camera(projection: "orthographic", height: 5.5, pos: [0, 0, 6], target: [0, -3.4, 0]), pos: [0, 4, 0])', [], 0.1]
        ]
        for (const [name, view, placed, blockers, allowed] of views) {
            await check(`${backend}: bounced light in ${name}`, async () => {
                const scene = gi => program([placed, SUN, ...(gi ? [gi] : []), FLOOR, WALL, ...blockers.map(solid)].join(', '))
                const [image, normals, positions] = await draw(scene('gi()'), ['scene_lit_color', 'scene_gbuf_normal_roughness', 'scene_gbuf_position_emission'])
                const [before] = await draw(scene(''))
                const seen = floorPoints(view, 10).filter(({ index, point }) => normals.pixels[index + 1] > 0.99 && Math.abs(positions.pixels[index + 1]) < 0.01 &&
                    point[2] > -1.9 && point[2] < 3 && Math.abs(point[0]) < 3.5)
                assert.ok(seen.every(({ index }) => before.pixels[index] === 0), 'the floor is dark without gi()')
                const result = compare(image, seen, seen.map(({ point }) => fromWall(view, point, blockers)))
                assert.ok(result.count > 80 && result.error < allowed && Math.abs(result.ratio - 1) < 0.08, percent(result))
                const [red, green] = [0, 1].map(k => seen.reduce((sum, { index }) => sum + image.pixels[index + k], 0))
                assert.ok(Math.abs(green / red - 0.1) < 0.003, `the light has the wall's colour (${green / red})`)
                return percent(result)
            })
        }

        await check(`${backend}: fog does not change the bounced light`, async () => {
            const scene = fog => program(`${camera(EYE)}, ${SUN}, gi(), ${fog} ${FLOOR}, ${WALL}`)
            const targets = ['scene_gi_light_b', 'scene_lit_color']
            const [[light], [inRed, red], [inBlue, blue]] = [await draw(scene(''), targets), await draw(scene('fog(color: [1, 0, 0], near: 2, far: 9),'), targets), await draw(scene('fog(color: [0, 0, 1], near: 2, far: 9),'), targets)]
            assert.ok(light.pixels.some((v, i) => i % 4 < 3 && v > 0.01), 'there must be bounced light')
            assert.ok(light.pixels.every((v, i) => v === inRed.pixels[i] && v === inBlue.pixels[i]))
            const shows = (image, other, k) => image.pixels.some((v, i) => i % 4 === k && v > other.pixels[i] + 0.3)
            assert.ok(shows(red, blue, 0) && shows(blue, red, 2), 'the fog must show')
        })

        for (const mode of GI_MODES) {
            await check(`${backend}: the mirror shows lamps and no bounced light with "${mode}"`, async () => {
                const scene = (gi, extra) => `search synth
    scene(ambient: 0, ssao: 0, background: [0, 0, 0], ${camera(EYE)}, ${SUN}, ${gi} ${WALL}, ${extra}
      mesh("box", size: [1, 1, 1], pos: [0, 0.6, 0.5]).material(solid(color: [1, 1, 1])),
      mesh("plane", width: 8, height: 8).material(solid(color: [0.5, 0.5, 0.5]).pbr(roughness: 0.05)).reflector()).write(o0)
    render(o0)`
                const mirror = async (gi, extra = '') => (await draw(scene(gi, extra), ['scene_planar_lit']))[0].pixels
                const plain = await mirror('')
                assert.ok(plain.some((v, i) => i % 4 < 3 && v > 0.1), 'the mirror must show the wall')
                assert.ok((await mirror(`gi(mode: "${mode}"),`)).every((v, i) => v === plain[i]), 'bounced light shows in the mirror')
                const glow = `${lamp('"sphere", radius: 0.2, pos: [0.9, 0.5, 1.7]')},`
                const [without, lit] = [await mirror('', glow), await mirror(`gi(mode: "${mode}"),`, glow)]
                assert.ok(lit.some((v, i) => v > without[i] + 0.05), 'the lamp must light what the mirror shows')
            })
        }

        for (const mode of GI_MODES) {
            await check(`${backend}: the probe shows the light of lamps and no bounced light with "${mode}"`, async () => {
                // Metal has no diffuse light of its own, so the ball shows what the probe holds.
                const scene = (gi, extra = '') => `search synth
    scene(ambient: 0, ssao: 0, background: [0, 0, 0], reflectionProbe: [0, 0.8, 0.8], ${camera(EYE)}, ${SUN}, ${gi} ${WALL}, ${FLOOR}, ${extra}
      mesh("sphere", radius: 0.5, segments: 64, pos: [0, 0.8, 0.8]).material(solid(color: [1, 1, 1]).pbr(metallic: 1, roughness: 0.05))).write(o0)
    render(o0)`
                const views = async (gi, extra) => {
                    const [image, albedo] = await draw(scene(gi, extra), ['scene_lit_color', 'scene_gbuf_albedo_metallic'])
                    const part = metal => image.pixels.filter((v, i) => i % 4 < 3 && (albedo.pixels[i - i % 4 + 3] > 0.5) === metal)
                    return { ball: part(true), rest: part(false) }
                }
                const [plain, bounced] = [await views(''), await views(`gi(mode: "${mode}"),`)]
                assert.ok(plain.ball.length > 3000 && plain.ball.some(v => v > 0.1), 'the ball must show the wall')
                assert.ok(bounced.rest.some((v, i) => v > plain.rest[i] + 0.02), 'there must be bounced light')
                assert.ok(bounced.ball.every((v, i) => v === plain.ball[i]), 'bounced light shows in the probe')
                const glow = `${lamp('"sphere", radius: 0.2, pos: [1.4, 0.5, 1.2]')},`
                const [without, lit] = [await views('', glow), await views(`gi(mode: "${mode}"),`, glow)]
                const more = lit.ball.map((v, i) => v - without.ball[i])
                const [least, count] = [more.reduce((a, b) => Math.min(a, b), 0), more.filter(v => v > 0.01).length]
                assert.ok(least > -1e-3 && count > 300, `the lamp must light what the probe shows (${count} values, least ${least})`)
                return `: a lamp raises ${count} of ${more.length} values`
            })
        }

        await check(`${backend}: a textured lamp lights with the mean of its texture in this frame`, async () => {
            const effects = ['synth/noise', 'filter/adjust']
            const scene = (gamut = '') => program(`${camera(EYE)}, gi(), ${FLOOR}, mesh("sphere", radius: 0.35, segments: 64, pos: [0.4, 0.7, 0.3]).material(surface(o2, tint: [0.5, 1, 1], uvScale: [0.4, 0.7], uvOffset: [0.2, 0.1]).emit(strength: 3))`,
                { before: 'noise(scaleX: 60, scaleY: 60, colorMode: 1).adjust(brightness: osc(type: oscKind.saw, min: 0.2, max: 1)).write(o2)\n', gamut, filter: true })
            const means = []
            for (const times of [[0.1], [0.1, 0.6]]) {
                const [image, table, texture, positions] = await draw(scene(), ['scene_lit_color', 'scene_gi_emitter_means', 'surface:o2', 'scene_gbuf_position_emission'], { times, effects })
                // Every texel that the UV range covers.
                const mean = [0, 0, 0]
                const [left, right, low, high] = [0.2 * texture.width, 0.6 * texture.width, 0.1 * texture.height, 0.8 * texture.height].map(Math.round)
                for (let y = low; y < high; y++) {
                    for (let x = left; x < right; x++) for (let k = 0; k < 3; k++) mean[k] += texture.pixels[(y * texture.width + x) * 4 + k] / ((right - left) * (high - low))
                }
                for (let k = 0; k < 3; k++) assert.ok(Math.abs(table.pixels[k] / mean[k] - 1) < 0.015, `mean ${Array.from(table.pixels.slice(0, 3))} is not ${mean}`)
                const triangles = glowingTriangles(lamp('"sphere", radius: 0.35, segments: 64, pos: [0.4, 0.7, 0.3]'))
                const away = points.filter(({ index }) => positions.pixels[index + 1] < 0.1)
                const shares = away.map(({ point }) => shareOf(triangles, point, [0, 1, 0]))
                for (let k = 0; k < 3; k++) {
                    const result = compare(image, away, shares.map(share => share * 3 * mean[k] * [0.5, 1, 1][k]), k)
                    // The lamp itself reflects a little of the floor's light.
                    assert.ok(result.ratio > 0.97 && result.ratio < 1.12, percent(result))
                }
                means.push(mean)
            }
            assert.ok(Math.hypot(...sub(means[0], means[1])) > 0.1, `the texture must change between the frames (${means.join(' and ')})`)
            return `: ${means.map(mean => mean.map(v => v.toFixed(2)).join(' ')).join(', then ')}`
        })

        await check(`${backend}: lamps with their own and with shared textures light as they do alone`, async () => {
            const paper = (surface, x, z, uv = '') => `mesh("sphere", radius: 0.2, segments: 32, pos: [${x}, 0.5, ${z}]).material(surface(${surface}${uv}).emit(strength: 6))`
            const lamps = [paper('o2', -0.8, 0.4), paper('o3', 0.1, -0.5), paper('o2', 0.9, 0.3), paper('o2', 0.2, 0.8, ', uvScale: [0.2, 1]')]
            const before = 'gradient(type: radial, colorCount: 2, color1: [0, 0, 0], color2: [1, 0.6, 0.2]).write(o2)\ngradient(type: linear, colorCount: 2, color1: [0, 0.1, 1], color2: [0.1, 1, 0]).write(o3)\n'
            const light = async list => (await draw(program(`${camera(EYE)}, gi(mode: "screen", radius: 0.01), ${FLOOR}, ${list.join(', ')}`, { before }), ['scene_lit_color', 'scene_gbuf_position_emission'], { effects: ['synth/gradient'] })).map(({ pixels }) => pixels)
            const [all, positions] = await light(lamps)
            const alone = []
            for (const one of lamps) alone.push((await light([one]))[0])
            const floor = points.filter(({ index }) => positions[index + 1] < 0.01)
            let most = 0
            for (const { index } of floor) for (let k = 0; k < 3; k++) most = Math.max(most, Math.abs(alone.reduce((sum, one) => sum + one[index + k], 0) / all[index + k] - 1))
            assert.ok(floor.length > 100 && most < 0.05, `${floor.length} places, ${(100 * most).toFixed(2)}% apart`)
            return `: ${(100 * most).toFixed(2)}% apart at most`
        })

        await check(`${backend}: a mirror shows the scene up to the edge of the picture`, async () => {
            const [{ width, height, pixels }] = await draw(program('camera(fov: 60, pos: [0, 2, 0], target: [0, 1, -1]), gi(), mesh("plane", width: 400, height: 400).reflector().material(solid(color: [1, 1, 1]).pbr(metallic: 1, roughness: 0.3)), mesh("box", size: [400, 0.1, 400], pos: [0, 30, 0]).material(solid(color: [1, 1, 1]).emit(strength: 0.5))').replace('reflections: 0', 'reflections: 1'), ['scene_reflect_color'])
            const at = (x, y) => pixels[(y * width + x) * 4]
            const middle = at(width >> 1, 2)
            const edge = [at(0, 2), at(width - 1, 2), at(width >> 1, 0), at(0, 0), at(width - 1, 0)]
            assert.ok(middle > 0.4 && edge.every(v => Math.abs(v / middle - 1) < 0.05), `${edge.map(v => v.toFixed(3))} at the edge, ${middle.toFixed(3)} inside`)
            return `: ${Math.min(...edge).toFixed(3)} at the edge, ${middle.toFixed(3)} inside`
        })

        await check(`${backend}: a texture that repeats has the mean of the drawn colour`, async () => {
            const [width, height] = [4 * WIDTH, 4 * HEIGHT]
            const results = []
            const RADIAL = 'gradient(type: radial, colorCount: 2, color1: [0, 0, 0], color2: [1, 0.6, 0.2])'
            const stripes = (freq, rotation) => `osc2d(freq: ${freq}, rotation: ${rotation}, speed: 0)`
            // [texture, how the material reads it]. The first is dark in the middle.
            const cards = [
                [RADIAL, 'uvScale: [32, 32]'], [RADIAL, 'uvScale: [0.3, 0.3], uvOffset: [0.35, 0.35]'], [RADIAL, 'uvScale: [-2.5, 1.4], uvOffset: [0.2, 0.7]'], [RADIAL, 'uvScale: [64, 0.5], uvOffset: [-0.1, 0.3]'],
                [stripes(30, 45), 'uvScale: [1, 1]'], [stripes(32, 0), 'uvScale: [1, 1]'], [stripes(32, 90), 'uvScale: [1, 1]'], [stripes(16, 45), 'uvScale: [2, 2]'], [stripes(21, -45), 'uvScale: [1, 1]']
            ]
            for (const gamut of ['', P3]) {
                for (const [texture, uv] of cards) {
                    // The card fills the frame.
                    const card = `camera(projection: "orthographic", height: 1.8, pos: [0, 0, 5], target: [0, 0, 0]), gi(), mesh("grid", width: 3.2, height: 1.8).material(surface(o2, ${uv}).emit(strength: 1))`
                    const [drawn, table] = await draw(program(card, { before: `${texture}.write(o2)\n`, gamut }),
                        ['scene_gbuf_albedo_metallic', 'scene_gi_emitter_means'], { effects: ['synth/gradient', 'synth/osc2d'], width, height })
                    const mean = [0, 0, 0]
                    drawn.pixels.forEach((v, i) => { if (i % 4 < 3) mean[i % 4] += v / (width * height) })
                    const off = Math.max(...mean.map((v, k) => Math.abs(v - table.pixels[k])))
                    assert.ok(mean[0] > 0.03 && off < 0.03, `${gamut}${texture} ${uv}: ${Array.from(table.pixels.slice(0, 3))} is not ${mean}`)
                    results.push(off)
                }
            }
            return `: off by ${Math.max(...results).toFixed(4)} at most`
        })

        await check(`${backend}: a lamp past the limit lights through the gather, with a glow of at most 1`, async () => {
            // Lamps without a surface take every place.
            const taken = `iterate(i: ${MAX_EMITTERS}, ${lamp('"box", size: [0, 0, 1]')})`
            const mesh = '"sphere", radius: 0.5, segments: 64, pos: [0.4, 0.9, 0.3]'
            const late = async strength => {
                const [image, normals, positions] = await draw(program(`${camera(EYE)}, gi(), ${FLOOR}, ${taken}, ${lamp(mesh, { color: '[0.5, 0.25, 0.125]', strength })}`),
                    ['scene_lit_color', 'scene_gbuf_normal_roughness', 'scene_gbuf_position_emission'])
                // The G-buffer holds the strength of an area light below 0.
                const strengths = new Set(positions.pixels.filter((v, i) => i % 4 === 3 && v !== 0))
                assert.deepEqual([...strengths], [strength], 'the lamp must be past the limit')
                return { image, floor: points.filter(({ index }) => normals.pixels[index + 1] > 0.99 && Math.abs(positions.pixels[index + 1]) < 0.01) }
            }
            // The glow is the colour times the strength, and its largest part counts.
            const [bright, one, weak] = [await late(8), await late(2), await late(1)]
            const sum = ({ image, floor }, k) => floor.reduce((total, { index }) => total + image.pixels[index + k], 0)
            const triangles = glowingTriangles(lamp(mesh))
            const result = compare(one.image, one.floor, one.floor.map(({ point }) => shareOf(triangles, point, [0, 1, 0])))
            // The guide shows the front of the lamp and not its back.
            assert.ok(result.ratio > 0.2 && result.ratio < 1.05, percent(result))
            assert.ok(Math.abs(sum(bright, 0) / sum(one, 0) - 1) < 1e-3, `a glow of 4 gives ${sum(bright, 0) / sum(one, 0)} times the light of 1`)
            assert.ok(Math.abs(sum(one, 0) / sum(weak, 0) - 2) < 0.01, `a glow of 1 gives ${sum(one, 0) / sum(weak, 0)} times the light of 0.5`)
            for (const [k, share] of [[1, 0.5], [2, 0.25]]) assert.ok(Math.abs(sum(bright, k) / sum(bright, 0) - share) < 0.005, `the light keeps the colour (${sum(bright, k) / sum(bright, 0)})`)
            return percent(result)
        })

        await check(`${backend}: more lamps than the limit stay stable`, async () => {
            const lamps = `iterate(i: ${MAX_EMITTERS + 40}, mesh("sphere", radius: 0.06, segments: 32, pos: [(i.index % 13) * 0.4 - 2.4, 0.4, floor(i.index / 13) * 0.4 - 1.6]).material(solid(color: [0.02, 0.02, 0.02]).emit(strength: 200)))`
            const [image, positions] = await draw(program(`${camera(EYE)}, gi(), ${FLOOR}, ${lamps}`), ['scene_lit_color', 'scene_gbuf_position_emission'])
            const triangles = glowingTriangles(lamps)
            const first = triangles.slice(0, triangles.length / (MAX_EMITTERS + 40) * MAX_EMITTERS)
            const floor = points.filter(({ index }) => positions.pixels[index + 1] < 0.1)
            const [least, most] = [first, triangles].map(set => compare(image, floor, floor.map(({ point }) => 4 * shareOf(set, point, [0, 1, 0]))))
            assert.ok(least.ratio > 0.98 && most.ratio < 1.02, `${percent(least)} of the first ${MAX_EMITTERS}`)
            return `: at least the light of the first ${MAX_EMITTERS} lamps (${(least.ratio * 100).toFixed(0)}%), and ${(most.ratio * 100).toFixed(0)}% of all`
        })

        const ROOM = `${camera(EYE)}, light(type: "directional", dir: [0.6, -1, -0.5], intensity: 1.5), gi(), ${FLOOR}, ${WALL}, ${lamp('"sphere", radius: 0.2, pos: [1.3, 0.5, 0.6]')}, ${lamp('"torus", radius: 0.5, tube: 0.05, pos: [-1, 0.8, 0], rot: [60, 0, 0]')}`
        await check(`${backend}: a tile matches the whole frame`, async () => {
            const [whole] = await render({ backend, width: 2 * WIDTH, height: 2 * HEIGHT, dsl: program(ROOM), targets: ['scene_lit_color'] })
            let [worst, count] = [0, 0]
            const shown = v => (v / (1 + v)) ** (1 / 2.2) * 255
            for (const [left, bottom] of [[0, 0], [WIDTH, 0], [0, HEIGHT], [WIDTH, HEIGHT]]) {
                const [tile] = await draw(program(ROOM), undefined, { tile: { offset: [left, bottom], fullResolution: [2 * WIDTH, 2 * HEIGHT] } })
                for (let y = 0; y < HEIGHT; y++) {
                    for (let x = 0; x < WIDTH; x++) {
                        for (let k = 0; k < 3; k++) {
                            const off = Math.abs(shown(tile.pixels[(y * WIDTH + x) * 4 + k]) - shown(whole.pixels[((y + bottom) * 2 * WIDTH + x + left) * 4 + k]))
                            if (off > 1) count++
                            worst = Math.max(worst, off)
                        }
                    }
                }
            }
            // Rasterized edges can move by a pixel between a tile and the whole.
            assert.ok(count < 60, `${count} values are more than one level apart, at most ${worst}`)
            return `: ${count} values are more than one level apart`
        })

        for (const mode of GI_MODES) {
            await check(`${backend}: cubemap faces agree along their edges in bounced light with "${mode}"`, async () => {
                // The sun lights the far wall of a room. All other light has bounced once.
                const eye = [0.4, 1.1, 0.6]
                const side = (size, pos, color) => `mesh("box", size: [${size}], pos: [${pos}]).material(solid(color: [${color}]))`
                const room = gi => program(`camera(pos: [${eye}], target: [0.4, 1.1, -1]), ${SUN}, ${gi} ${[
                    side([6, 0.2, 6], [0, -0.1, 0], [1, 1, 1]), side([6, 0.2, 6], [0, 3.1, 0], [1, 1, 1]),
                    side([0.2, 3, 6], [-3.1, 1.5, 0], [1, 1, 1]), side([0.2, 3, 6], [3.1, 1.5, 0], [1, 1, 1]),
                    side([6, 3, 0.2], [0, 1.5, -3.1], [0.9, 0.5, 0.3]), side([6, 3, 0.2], [0, 1.5, 3.1], [1, 1, 1])
                ].join(', ')}`)
                const S = 256
                const targets = ['scene_lit_color', 'scene_gbuf_position_emission', 'scene_gbuf_normal_roughness']
                const lit = await cubemap({ backend, size: S, dsl: room(`gi(mode: "${mode}"),`), targets })
                const dark = await cubemap({ backend, size: S, dsl: room(''), targets })
                const shown = v => (v / (1 + v)) ** (1 / 2.2) * 255
                const border = []
                lit.forEach(([image, positions, normals], face) => {
                    for (let i = 0; i < S; i++) {
                        for (const [x, y] of [[i, 0], [i, S - 1], [0, i], [S - 1, i]]) {
                            const at = (y * S + x) * 4
                            if (dark[face][0][at] === 0) border.push({ face, way: unit(sub(Array.from(positions.subarray(at, at + 3)), eye)), normal: Array.from(normals.subarray(at, at + 3)), value: shown(image[at]) })
                        }
                    }
                })
                const edges = new Set()
                const apart = []
                for (const p of border) {
                    let best = null
                    let most = Math.cos(3 / S)
                    for (const q of border) {
                        const near = q.face === p.face ? -1 : dot(p.way, q.way)
                        // Two pixels in a corner of the room can show different walls.
                        if (near > most && Math.hypot(...sub(p.normal, q.normal)) < 0.01) [most, best] = [near, q]
                    }
                    if (!best) continue
                    edges.add([p.face, best.face].sort().join('-'))
                    apart.push(Math.abs(p.value - best.value))
                }
                apart.sort((a, b) => a - b)
                const [middle, high, worst] = [0.5, 0.99, 1].map(share => apart[Math.min(apart.length - 1, Math.floor(share * apart.length))])
                const light = border.reduce((sum, { value }) => sum + value, 0) / border.length
                const text = `: ${apart.length} pixels at ${edges.size} edges, ${light.toFixed(0)} levels bright, are ${middle.toFixed(2)} levels apart, ${high.toFixed(2)} at the 99th percentile and ${worst.toFixed(2)} at most`
                assert.ok(edges.size === 12 && light > 20 && high < 3 && worst < 12, text)
                return text
            })
        }

        await check(`${backend}: a cubemap export over the vertex budget is refused before its first face, and one just under it draws`, async () => {
            // Spheres of 2,184 vertices, with a probe and a mirror. A frame draws them in 9 views, and the first face in 14.
            const field = copies => `search synth
scene(ambient: 0, ssao: 0, reflections: 1, reflectionProbe: [0, 1, 0], background: [0, 0, 0],
  camera(pos: [map(time, to: [0, 1]), 1.5, 4], target: [0, 0.5, 0]), ${SUN}, gi(),
  mesh("plane", width: 8, height: 8).material(solid(color: [0.8, 0.8, 0.8])).reflector(),
  replicate(copies: ${copies}, translation: [0.0002, 0, 0], mesh("sphere", radius: 0.5, segments: 28, pos: [-0.8, 0.6, map(time, to: [-1, 1])]).material(solid(color: [0.8, 0.3, 0.2])))).write(o0)
render(o0)
`
            const [size, targets] = [64, ['screen', 'scene_lit_color']]
            const frame = times => render({ backend, width: size, height: size, dsl: field(10000), times, targets })
            // The same frames with an export in between that is refused, and without it. The program stays compiled.
            const frames = async refused => {
                await page.evaluate(() => window.sceneGi.close())
                await frame([0, 0.1])
                if (refused) await assert.rejects(cubemap({ backend, size, dsl: field(10000), targets, time: 0.75 }), /cubemap export .* 305760000 .* normal frame submits 196560000 .*after 0 faces had begun/)
                return frame([0.2])
            }
            const [wanted, found] = [await frames(false), await frames(true)]
            const lit = pixels => pixels.some((v, i) => i % 4 < 3 && v > 0.1)
            wanted.forEach(({ pixels }, k) => assert.ok(lit(pixels) && pixels.every((v, i) => v === found[k].pixels[i]), `${targets[k]} must be as without the refusal`))
            const faces = await cubemap({ backend, size, dsl: field(8779), targets: ['scene_lit_color'] })
            assert.equal(faces.length, 6)
            assert.ok(faces.some(([pixels]) => lit(pixels)), 'a face must show the lit spheres')
        })

        await check(`${backend}: cubemap faces hold the light of surfaces that other faces show`, async () => {
            // Below the camera, the floor's light comes from a wall that this face does not show.
            const faces = await cubemap({ backend, size: 256, dsl: program(`camera(pos: [0, 2, 0.5], target: [0, 2, -1]), ${SUN}, gi(), ${FLOOR}, ${WALL}`), targets: ['scene_lit_color', 'scene_gbuf_normal_roughness', 'scene_gbuf_position_emission'] })
            const results = faces.map(([image, normals, positions]) => {
                const [have, want] = [[], []]
                for (let i = 0; i < image.length; i += 4 * 97) {
                    const point = Array.from(positions.subarray(i, i + 3))
                    if (!(normals[i + 1] > 0.99) || Math.abs(point[1]) > 0.01 || point[2] < -1.9 || point[2] > 3 || Math.abs(point[0]) > 3.5) continue
                    const way = unit(sub(point, [0, 2, 0.5]))
                    have.push(image[i])
                    want.push(fromWall({ pos: [0, 2, 0.5], target: [0, 2, -1] }, [point[0], 0, point[2]]) * 0.96 * (1 - (1 + way[1]) ** 5))
                }
                const sum = list => list.reduce((a, b) => a + b, 0)
                return have.length > 20 ? sum(have) / sum(want) : null
            })
            const text = `: ${results.map(v => (v === null ? 'none' : `${(v * 100).toFixed(0)}%`)).join(', ')} of the exact light`
            // The last but one looks away from the wall.
            assert.ok(results.filter(v => v !== null).length === 5 && results.every((v, face) => v === null || (v > (face === 4 ? 0.6 : 0.9) && v < 1.05)), text)
            return text
        })

        await check(`${backend}: an invalid program is refused, and the next one draws`, async () => {
            // Two programs in turn, so that each draw after a refusal needs a compile.
            const valid = ['"sphere", radius: 0.4, pos: [-1, 0.6, 0]', '"box", size: [0.5, 0.5, 0.5], pos: [1, 0.6, 0]'].map(mesh => program(`${camera(EYE)}, gi(), ${FLOOR}, ${lamp(mesh)}`))
            const expected = [(await draw(valid[0]))[0], (await draw(valid[1]))[0]]
            assert.ok(expected[0].pixels.some((v, i) => Math.abs(v - expected[1].pixels[i]) > 0.1), 'the two must differ')
            for (const [n, [children, message, , , before = '']] of GI_REFUSALS.entries()) {
                await assert.rejects(() => draw(program(`${camera(EYE)}, ${children}`, { before })), message, children)
                const [image] = await draw(valid[n % 2])
                assert.ok(image.pixels.every((v, i) => v === expected[n % 2].pixels[i]), `after ${children}`)
            }
            return `: ${GI_REFUSALS.length} programs`
        })

        await check(`${backend}: a repeated frame is identical`, async () => {
            const scene = program(ROOM.replace('pos: [1.3, 0.5, 0.6]', 'pos: [osc(type: oscKind.sine, min: 0.45, max: 0.55), 0.5, 0.6]'))
            const targets = ['scene_lit_color', 'screen']
            const [first] = [await draw(scene, targets, { times: [0.3] })]
            const again = await draw(scene, targets, { times: [0.7, 0.1, 0.3] })
            first.forEach((image, t) => assert.ok(image.pixels.every((v, i) => v === again[t].pixels[i]), targets[t]))
        })
    }
    const unexpected = problems.filter(text => !/S017/.test(text))
    if (unexpected.length) {
        failures++
        console.error(`FAIL the page reported ${unexpected.length} problems: ${unexpected.slice(0, 3).join(' | ')}`)
    }
    await page.evaluate(() => 0)
})
if (failures) {
    console.error(`${failures} checks failed`)
    process.exit(1)
}
console.log('gi() matches integration on every backend that ran')
