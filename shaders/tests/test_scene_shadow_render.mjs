#!/usr/bin/env node
/**
 * light(shadow: true) on WebGL2 and WebGPU, against rays traced on the CPU.
 *
 * The outline of a box's shadow stands where the box's edges put it. Every primitive, copy,
 * loaded mesh and volume casts its shape. Lit facets of coarse smooth meshes stay lit, also
 * very close, far away and far from the origin, and so do the faces where the box of a
 * volume cuts it off. Folded meshes and volumes shade themselves. Large flat meshes that the
 * square leaves out keep every shadow, and a new grid of the map leaves standing shadows in
 * their place. A pan changes nothing. A tile, the mirrored view, the faces of a cubemap and
 * the probe show the shadows of the main view. Two lights cast apart. Light that a shadow
 * cuts off does not bounce. A frame depends on no earlier one, through the steps and jumps
 * of the map too. An invalid program is refused, and the next one draws. The backends agree.
 *
 *   node shaders/tests/test_scene_shadow_render.mjs [--backend webgl2|webgpu]
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'

import { CUBE_FACES } from '../src/renderer/cubeCamera.js'
import { computeClampedTileLayout } from '../src/runtime/tiling.js'
import { add, cameraText, cross, dot, scale, sceneAt, sceneTriangles, shadowFits, sub, Tracer, unit, viewRay } from './helpers/scene-rays.mjs'
import { withScenePage } from './helpers/scene-gi-page.mjs'

const WHITE = '.material(solid(color: [0.8, 0.8, 0.8]).pbr(roughness: 1))'
const DARK_ROOM = 'ambient: 0, ssao: 0, reflections: 0, background: [0, 0, 0]'
const program = (children, settings = DARK_ROOM, search = 'synth') => `search ${search}\nscene(\n  ${settings},\n  ${children}\n).write(o0)\nrender(o0)\n`
const lightText = (dir, shadow, rest = 'intensity: 3') => `light(type: "directional", dir: [${dir.map(v => v.toFixed(9))}], ${rest}${shadow ? ', shadow: true' : ''})`
/** The way of the sun's light, from its height and its side in degrees. */
const sunAt = (height, side) => {
    const [h, s] = [height * Math.PI / 180, side * Math.PI / 180]
    return [-Math.cos(h) * Math.cos(s), -Math.sin(h), -Math.cos(h) * Math.sin(s)]
}
const mesh = (type, rest) => `mesh("${type}", ${rest})${WHITE}`
const FLOOR = mesh('plane', 'id: "floor", width: 40, height: 40')

const only = process.argv.includes('--backend') ? process.argv[process.argv.indexOf('--backend') + 1] : null
const BACKENDS = ['webgl2', 'webgpu'].filter(name => only === null || name === only)
assert.ok(BACKENDS.length > 0, `unknown backend ${only}`)
let failures = 0
/** Closes the renderers of a check, so that their maps do not pile up. */
let release = () => {}
const check = async (name, work) => {
    try {
        console.log(`PASS ${name}${await work() ?? ''}`)
    } catch (error) {
        failures++
        console.error(`FAIL ${name}: ${error.message}`)
    } finally {
        await release()
    }
}

/** The corners of the convex outline of points, against the clock. */
function outline(points) {
    const sorted = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1])
    const chain = list => {
        const kept = []
        for (const p of list) {
            while (kept.length > 1) {
                const [a, b] = [kept.at(-2), kept.at(-1)]
                if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 0) break
                kept.pop()
            }
            kept.push(p)
        }
        kept.pop()
        return kept
    }
    return [...chain(sorted), ...chain(sorted.reverse())]
}

/** How deep a point lies inside a convex outline, below 0 outside it. */
function depthInside(corners, [x, y]) {
    let depth = Infinity
    let away = Infinity
    corners.forEach((a, i) => {
        const b = corners[(i + 1) % corners.length]
        const [ex, ey] = [b[0] - a[0], b[1] - a[1]]
        const length = Math.hypot(ex, ey)
        depth = Math.min(depth, (ex * (y - a[1]) - ey * (x - a[0])) / length)
        const u = Math.max(0, Math.min(1, ((x - a[0]) * ex + (y - a[1]) * ey) / length ** 2))
        away = Math.min(away, Math.hypot(x - a[0] - u * ex, y - a[1] - u * ey))
    })
    return depth >= 0 ? depth : -away
}

/** The place of a point in a map, in texels. */
const inMap = ({ right, up, texel }, p) => [dot(right, p) / texel, dot(up, p) / texel]
const ring = count => Array.from({ length: count }, (_, i) => [Math.cos(i * 2 * Math.PI / count), Math.sin(i * 2 * Math.PI / count)])
const [COARSE_RING, FINE_RING] = [ring(8), ring(24)]
/** Places up to 3.5 texels to each side, one texel apart. */
const PATCH = Array.from({ length: 64 }, (_, i) => [i % 8 - 3.5, (i >> 3) - 3.5])

/** Whether something stands between a point of a surface and the light. */
function isCovered(tracer, fit, dir, point, normal, only) {
    const toLight = scale(dir, -1)
    const slope = 1 / Math.max(0.05, Math.abs(dot(normal, dir)))
    return tracer.hit(add(point, toLight, fit.texel * slope), toLight, { any: true, only }) !== null
}

/**
 * Whether a point of a surface lies in a shadow, or undefined when the outline of a
 * shadow is nearer than a number of texels.
 */
function inShadow(tracer, fit, dir, point, normal, { only, radius = 3.5, directions = COARSE_RING } = {}) {
    const answer = isCovered(tracer, fit, dir, point, normal, only)
    for (const [x, y] of directions) {
        const aside = add(scale(fit.right, x * radius * fit.texel), fit.up, y * radius * fit.texel)
        // Back onto the surface, along the light.
        const p = add(point, add(aside, dir, -dot(aside, normal) / dot(dir, normal)))
        if (isCovered(tracer, fit, dir, p, normal, only) !== answer) return undefined
    }
    return answer
}

await withScenePage(async ({ render, cubemap, page, problems }) => {
    const shown = new Map()
    release = () => page.evaluate(() => window.sceneGi.close())
    for (const backend of BACKENDS) {
        const draw = async (dsl, { width = 320, height = 180, targets = ['scene_lit_color'], ...options } = {}) => {
            const images = (await render({ backend, width, height, dsl, targets, ...options })).map(target => target.pixels)
            assert.ok(images.every(image => image.length > 0 && image.every(Number.isFinite)), 'every value must be a finite number')
            return images
        }
        /**
         * The light that arrives with the shadow, as a share of the light without it. There, a second
         * light that is off keeps the programs of a scene with shadows, so that the map alone differs.
         */
        const shares = async (scene, options = {}) => {
            const [plain] = await draw(scene(false).replace('light(', 'light(intensity: 0, shadow: true), light('), options)
            const [cast] = await draw(scene(true), options)
            assert.ok(cast.every((v, i) => v <= plain[i] * 1.001 + 1e-4), 'a shadow adds no light')
            return { light: i => plain[i * 4], share: i => cast[i * 4] / plain[i * 4] }
        }

        await check(`${backend}: the programs that read a map draw the picture of those that do not`, async () => {
            // A light that is off asks for them, and changes nothing else.
            const asks = ', light(intensity: 0, shadow: true)'
            const scene = rest => `search synth, synth3d\nnoise3d(seed: 1).write3d(vol0, geo0)\nscene(${DARK_ROOM}, ${cameraText({ pos: [1.6, 3.4, 4], target: [0, 0.3, 0], fov: 45 })}, light(type: "directional", dir: [-1, -2, -1.5], intensity: 3)${rest}, ${FLOOR}, ${mesh('sphere', 'radius: 0.6, pos: [-1.2, 0.6, 0]')}, replicate(copies: 3, translation: [0.7, 0, 0.2], mode: "step", ${mesh('box', 'size: [0.4, 0.8, 0.4], pos: [0, 0.4, 0]')}), volume(vol0, threshold: 0.45, mode: "voxel", pos: [0, 1.4, -1.4], scale: [0.7, 0.7, 0.7])${WHITE}).write(o0)\nrender(o0)\n`
            const targets = ['scene_lit_color', 'scene_gbuf_albedo_metallic', 'scene_gbuf_normal_roughness', 'scene_gbuf_position_emission', 'scene_gbuf_depth']
            const [plain, shadowed] = [await draw(scene(''), { effects: ['synth3d/noise3d'], targets }), await draw(scene(asks), { effects: ['synth3d/noise3d'], targets })]
            const count = targets.map((_, k) => {
                let off = 0
                for (let i = 0; i < 320 * 180; i++) if ([0, 1, 2, 3].some(c => !(k === 4 && c === 1) && Math.abs(plain[k][i * 4 + c] - shadowed[k][i * 4 + c]) > 1e-6)) off++
                return off
            })
            // A compiler can round one digit of the lighting another way.
            assert.ok(count.every(off => off <= 320 * 180 * 1e-3), `${count} pixels differ`)
            // Two lights that are not blocked: both shares are full.
            assert.ok(plain[4].every((v, i) => i % 4 !== 1 || v === 0) && shadowed[4].every((v, i) => i % 4 !== 1 || v === (shadowed[4][i - 1] > 0 ? 2 ** 24 - 1 : 0)))
            return `: ${count.join(', ')} pixels differ in the light and in the four targets`
        })

        await check(`${backend}: the outline of a shadow stands where the edges of a box put it`, async () => {
            const [size, at] = [[0.9, 0.7, 0.6], [0.1, 0.55, -0.1]]
            const box = mesh('box', `size: [${size}], pos: [${at}]`)
            const corners = Array.from({ length: 8 }, (_, k) => at.map((c, i) => c + ((k >> i & 1) - 0.5) * size[i]))
            let [half, partial, seen] = [0, 0, 0]
            for (const height of [6, 12, 35, 70]) for (const side of [35, 160]) {
                const dir = sunAt(height, side)
                const [fit] = shadowFits(sceneAt(program(`${lightText(dir, true)}, ${FLOOR}, ${box}`)))
                const hull = outline(corners.map(corner => inMap(fit, corner)))
                const onFloor = corner => add(corner, dir, -corner[1] / dir[1])
                // Look at the floor from below the box, around corners and edges of the shadow.
                const ends = hull.map(place => onFloor(add(scale(fit.right, place[0] * fit.texel), fit.up, place[1] * fit.texel)))
                const spots = ends.slice(0, 3).concat(ends.slice(1, 4).map((end, i) => scale(add(end, ends[i]), 0.5)))
                for (const [x, , z] of spots) {
                    const view = { pos: [x, 0.1, z], target: [x, 0, z], up: [0, 0, -1], height: 32 * fit.texel, near: 0.01, far: 1 }
                    const [W, H] = [128, 128]
                    const { light, share } = await shares(shadow => program(`${cameraText(view)}, ${lightText(dir, shadow)}, ${FLOOR}, ${box}`), { width: W, height: H })
                    for (let i = 0; i < W * H; i++) {
                        const { origin } = viewRay(view, i % W, Math.floor(i / W), W, H)
                        const deep = depthInside(hull, inMap(fit, [origin[0], 0, origin[2]]))
                        assert.ok(light(i) > 0.05)
                        seen++
                        if (share(i) > 0.5 === deep > 0) half = Math.max(half, Math.abs(deep))
                        if (share(i) > 0.01 && share(i) < 0.99) partial = Math.max(partial, Math.abs(deep))
                        else if (share(i) > 0.5 === deep > 0) partial = Infinity
                    }
                }
            }
            assert.ok(half <= 2 && partial <= 3.5, `half of the light is off by ${half} texels, partial light reaches ${partial}`)
            return `: half of the light within ${half.toFixed(2)} texels, partial light within ${partial.toFixed(2)}, at ${seen} pixels`
        })

        await check(`${backend}: the outline of a shadow close before a coarse round mesh stands where the light puts it`, async () => {
            // A plate before a facet of a cylinder of three segments. The shading normal leans up to 60 degrees off the
            // facet. A plane through it would let the light past the plate.
            const [W, H] = [101, 101]
            let [half, partial, seen] = [0, 0, 0]
            for (const [dir, gaps] of [[[0.8, 0, 0.6], [0.002, 0.004, 0.016]], [[0.95, 0, 0.312], [0.002, 0.016]]]) for (const gap of gaps) {
                const children = `${mesh('cylinder', 'radius: 1, height: 2, segments: 3')}, ${mesh('plane', `width: 1, height: 1, rot: [0, 0, -90], pos: [${-0.5 - gap}, 0, 0.028]`)}`
                const [fit] = shadowFits(sceneAt(program(`${lightText(dir, true)}, ${children}`)))
                // The plate ends at 0.528. Its shadow has moved along with the light on its way over the gap.
                const edge = 0.528 + gap * dir[2] / dir[0]
                const view = { pos: [-3, 0, 0.525], target: [0, 0, 0.525], height: 0.06 }
                const { light, share } = await shares(shadow => program(`${cameraText(view)}, ${lightText(dir, shadow)}, ${children}`), { width: W, height: H })
                for (let i = 0; i < W * H; i++) {
                    const { origin } = viewRay(view, i % W, Math.floor(i / W), W, H)
                    const deep = (edge - origin[2]) * dir[0] / fit.texel
                    assert.ok(light(i) > 0.05)
                    seen++
                    if (share(i) > 0.5 === deep > 0) half = Math.max(half, Math.abs(deep))
                    if (share(i) > 0.01 && share(i) < 0.99) partial = Math.max(partial, Math.abs(deep))
                    else if (share(i) > 0.5 === deep > 0) partial = Infinity
                }
            }
            assert.ok(half <= 2 && partial <= 3.5, `half of the light is off by ${half} texels, partial light reaches ${partial}`)
            // The seam between the round end and the side of a capsule of three segments. A plate covers all that this view shows.
            const capsule = `${mesh('capsule', 'radius: 0.5, height: 2, segments: 3')}, ${mesh('plane', 'width: 0.03, height: 0.3, pos: [0.19, 0.855, 0], rot: [0, 0, 90]')}`
            const seam = await shares(shadow => program(`${cameraText({ pos: [0.185, 0.854, 0], target: [0, 0.854, 0], height: 0.008, near: 0.0001 })}, ${lightText([-1, -0.12, 0], shadow)}, ${capsule}`), { width: W, height: H })
            for (let i = 0; i < W * H; i++) assert.ok(seam.light(i) > 0.05 && seam.share(i) < 0.01, `the seam of the capsule gets ${seam.share(i)}`)
            return `: half of the light within ${half.toFixed(2)} texels, partial light within ${partial.toFixed(2)}, at ${seen} pixels`
        })

        const EYE = { pos: [1.6, 3.4, 4], target: [0, 0.3, 0], fov: 45 }
        /** Compare the light on visible points with traced rays. */
        const against = async (children, dir, { view = EYE, tracer, fit, receives = () => true, casts, inside = false, width = 320, height = 180, ...options } = {}) => {
            const tree = tracer && fit ? null : sceneAt(program(`${lightText(dir, true)}, ${children}`))
            const rays = tracer ?? new Tracer(sceneTriangles(tree))
            const map = fit ?? shadowFits(tree)[0]
            const { light, share } = await shares(shadow => program(`${cameraText(view)}, ${lightText(dir, shadow)}, ${children}`), { width, height, ...options })
            const result = { dark: 0, lit: 0, wrong: 0, lost: 0, band: 0 }
            const look = (x, y) => {
                const { origin, way } = viewRay(view, x, y, width, height)
                return rays.hit(origin, way, { front: true, near: view.near ?? 0.1 })
            }
            for (let i = 0; i < width * height; i++) {
                if (!(light(i) > 0.02)) continue
                const [x, y] = [i % width, Math.floor(i / width)]
                const hit = look(x, y)
                if (!hit || !receives(hit.triangle)) continue
                // inside: leave out the pixels beside another mesh, where the picture can show that one.
                if (inside && [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([u, v]) => look(x + u, y + v)?.triangle.id !== hit.triangle.id)) continue
                // A facet that the light meets at less than a degree can be dark.
                if (Math.abs(dot(hit.triangle.normal, dir)) < Math.sin(Math.PI / 180)) continue
                const expected = inShadow(rays, map, dir, hit.point, hit.triangle.normal, { only: casts })
                if (expected === undefined) { result.band++; continue }
                result[expected ? 'dark' : 'lit']++
                if (expected ? share(i) < 0.01 : share(i) > 0.99) continue
                result.wrong++
                if (!expected) result.lost++
            }
            return result
        }
        const total = ({ dark, lit }) => dark + lit
        const report = r => `: ${r.dark} dark and ${r.lit} lit pixels, ${r.wrong} wrong, ${r.lost} of them without their light, ${r.band} near an outline`

        const place = 'pos: [0, 0.9, 0], rot: [20, 30, 10]'
        const shapes = {
            box: mesh('box', `size: [0.8, 0.5, 1.1], ${place}`),
            sphere: mesh('sphere', `radius: 0.6, segments: 48, ${place}`),
            icosphere: mesh('icosphere', `radius: 0.6, subdivisions: 2, ${place}`),
            cylinder: mesh('cylinder', `radius: 0.3, height: 1.2, ${place}`),
            cone: mesh('cone', `radius: 0.5, height: 1.1, ${place}`),
            capsule: mesh('capsule', `radius: 0.3, height: 1.2, ${place}`),
            torus: mesh('torus', `radius: 0.5, tube: 0.12, ${place}`),
            grid: mesh('grid', `width: 0.9, height: 0.7, segX: 4, segY: 3, ${place}`),
            'a plane': mesh('plane', `width: 0.9, height: 0.7, ${place}`),
            'a plane from behind': mesh('plane', 'width: 0.9, height: 0.7, pos: [0, 0.9, 0], rot: [200, 30, 10]'),
            'tilted copies': `replicate(copies: 3, origin: [0.7, 0.7, 0], rotation: [0, 240, 0], ${mesh('cone', 'radius: 0.25, height: 0.8, rot: [30, 0, 20]')})`,
            'mirrored copies': `group(scale: [-1, 1, 1], replicate(copies: 2, translation: [0.9, 0.1, 0], ${mesh('box', 'size: [0.3, 0.7, 0.5], pos: [-0.2, 0.7, 0], rot: [10, 20, 30]')}))`,
            'a box that stands on the floor': mesh('box', 'size: [0.5, 0.8, 0.4], pos: [0, 0.4, 0], rot: [0, 30, 0]'),
            'a sheared mesh': `group(scale: [1.6, 0.6, 1], pos: [0, 0.9, 0], ${mesh('cylinder', 'radius: 0.4, height: 0.9, rot: [0, 0, 45]')})`
        }
        await check(`${backend}: a pan leaves the light on a floor and on boxes as it was`, async () => {
            // The sun stands low. One place lies in the shadow of a tall box, the other in the sun. There the
            // shadow of a small box falls onto the floor and over the flat box beside it.
            const dir = sunAt(6, 0)
            const flat = { size: [0.006, 0.004, 0.018], pos: [0.08, 0.002, 0] }
            const boxes = `${mesh('box', 'size: [0.05, 1, 2], pos: [0.025, 0.5, 0]')}, ${mesh('box', 'size: [0.004, 0.02, 0.008], pos: [0.12, 0.01, 0.0027]')}, ${mesh('box', `size: [${flat.size}], pos: [${flat.pos}]`)}`
            const [size, wide, moves] = [512, 0.025, [0, -96, 160]]
            const count = { floor: { dark: 0, lit: 0, partly: 0 }, box: { dark: 0, lit: 0, partly: 0 } }
            let most = 0
            for (const x of [-0.034, 0.085]) {
                const views = []
                for (const rows of moves) {
                    const z = rows * wide / size
                    const camera = cameraText({ pos: [x, 3, z], target: [x, 0, z], up: [0, 0, -1], height: wide, near: 0.1 })
                    views.push(await shares(shadow => program(`${camera}, ${lightText(dir, shadow)}, ${FLOOR}, ${boxes}`), { width: size, height: size }))
                }
                for (let i = 130 * size; i < 330 * size; i++) {
                    // The same place of the world lies in another row of each view.
                    const [here, ...others] = views.map((view, k) => ({ light: view.light(i + moves[k] * size), share: view.share(i + moves[k] * size) }))
                    if (!(here.light > 0.02)) continue
                    const at = [x + ((i % size + 0.5) / size - 0.5) * wide, (0.5 - (Math.floor(i / size) + 0.5) / size) * wide]
                    const [aside, along] = [0, 1].map(k => flat.size[2 * k] / 2 - Math.abs(at[k] - flat.pos[2 * k]))
                    // Leave out the edges of the flat box.
                    if (Math.abs(Math.min(aside, along)) < 2 * wide / size) continue
                    const seen = count[Math.min(aside, along) > 0 ? 'box' : 'floor']
                    seen[here.share < 0.01 ? 'dark' : here.share > 0.99 ? 'lit' : 'partly']++
                    for (const other of others) most = Math.max(most, Math.abs(other.share - here.share))
                }
            }
            // A plate that nearly touches a floor, before and after the eye moves by 40 units.
            const plate = []
            for (const [x, column] of [[0.125, 1024], [40.125, 384]]) {
                const { light, share } = await shares(shadow => program(`${cameraText({ pos: [x, 3, 0.0625], target: [x, 0, 0.0625], up: [0, 0, -1], height: 2.0625, near: 1, far: 1025 })}, ${lightText([0, -1, 0], shadow)}, ${
                    mesh('plane', 'width: 240, height: 240')}, ${mesh('plane', 'width: 0.75, height: 0.75, rot: [180, 0, 0], pos: [0, 0.0003, 0]')}`), { width: 2049, height: 33 })
                assert.ok(light(16 * 2049 + column) > 0.1)
                plate.push(share(16 * 2049 + column))
            }
            assert.ok(plate.every(share => share > 0.1 && share < 0.9) && Math.abs(plate[0] - plate[1]) <= 5e-3, `under a plate: ${plate}`)
            assert.ok(Object.values(count).every(seen => Math.min(...Object.values(seen)) > 500) && most <= 5e-3, `${JSON.stringify(count)} pixels, the share changes by ${most}`)
            return `: the share changes by at most ${most.toFixed(4)}, over ${JSON.stringify(count)} pixels, and under a plate from ${plate[0].toFixed(4)} to ${plate[1].toFixed(4)}`
        })

        await check(`${backend}: every shape casts its own shadow on the floor`, async () => {
            const all = []
            for (const [name, children] of Object.entries(shapes)) for (const dir of [sunAt(60, 40), sunAt(25, 200)]) {
                const result = await against(`${FLOOR}, ${children}`, dir, { receives: ({ id }) => id === 'floor' })
                assert.ok(result.dark > 50 && result.lit > 5000, `${name}${report(result)}`)
                assert.ok(result.wrong <= total(result) * 1e-3, `${name}${report(result)}`)
                all.push(result.wrong)
            }
            return `: ${all.reduce((a, b) => a + b)} wrong pixels for ${all.length} shadows`
        })

        await check(`${backend}: the outline of every shadow stands where traced rays put it`, async () => {
            // Two places of each outline from close by, with more than two pixels for a texel.
            const dir = sunAt(50, 40)
            const [size, normal] = [64, [0, 1, 0]]
            let [wrong, seen] = [0, 0]
            for (const [name, children] of Object.entries(shapes)) {
                const tree = sceneAt(program(`${lightText(dir, true)}, ${FLOOR}, ${children}`))
                const [rays, [fit]] = [new Tracer(sceneTriangles(tree)), shadowFits(tree)]
                // The middle of a triangle, moved onto the floor along the light. It lies in the shadow.
                const { corners } = rays.triangles.find(({ id }) => id !== 'floor')
                const mean = scale(add(add(corners[0], corners[1]), corners[2]), 1 / 3)
                const middle = add(mean, dir, -mean[1] / dir[1])
                for (const angle of [0.6, 3.5]) {
                    const at = t => add(middle, [Math.cos(angle), 0, Math.sin(angle)], t)
                    const covered = t => isCovered(rays, fit, dir, at(t), normal)
                    let [inner, outer] = [2.5, 2.5]
                    while (inner > -2.5 && !covered(inner)) inner -= 0.02
                    outer = inner + 0.02
                    for (let k = 0; k < 24; k++) { if (covered((inner + outer) / 2)) inner = (inner + outer) / 2; else outer = (inner + outer) / 2 }
                    const [x, , z] = at(inner)
                    const view = { pos: [x, 0.05, z], target: [x, 0, z], up: [0, 0, -1], height: 24 * fit.texel, near: 0.01, far: 1 }
                    const { light, share } = await shares(shadow => program(`${cameraText(view)}, ${lightText(dir, shadow)}, ${FLOOR}, ${children}`), { width: size, height: size })
                    let [dark, lit] = [0, 0]
                    for (let i = 0; i < size * size; i++) {
                        if (!(light(i) > 0.05)) continue
                        const { origin } = viewRay(view, i % size, Math.floor(i / size), size, size)
                        const point = [origin[0], 0, origin[2]]
                        const far = radius => inShadow(rays, fit, dir, point, normal, { radius, directions: FINE_RING }) !== undefined
                        const cover = isCovered(rays, fit, dir, point, normal)
                        const halves = share(i) > 0.5 === cover
                        if (cover) dark++; else lit++
                        if ((halves && far(2)) || ((halves || (share(i) > 0.01 && share(i) < 0.99)) && far(3.5))) wrong++
                    }
                    assert.ok(dark > 200 && lit > 200, `${name} at ${angle}: ${dark} dark and ${lit} lit pixels`)
                    seen += dark + lit
                }
            }
            assert.equal(wrong, 0, `${wrong} of ${seen} pixels are off by more than 2 texels at half of the light, or 3.5 at any`)
            return `: ${wrong} of ${seen} pixels are off by more than 2 texels at half of the light, or 3.5 at any`
        })

        await check(`${backend}: a box darkens the floor right up to its side`, async () => {
            // Seen from above, with a step of the view's depth that is small and one that is larger than a pixel.
            const box = mesh('box', 'size: [0.05, 1, 2], pos: [0.025, 0.5, 0]')
            const [W, H, wide] = [1024, 64, 0.05]
            let last = 0
            for (const height of [6, 12, 35, 70]) for (const far of [10, 1000]) {
                const dir = sunAt(height, 0)
                const [fit] = shadowFits(sceneAt(program(`${lightText(dir, true)}, ${FLOOR}, ${box}`)))
                const view = { pos: [-0.02, 3, 0], target: [-0.02, 0, 0], up: [0, 0, -1], height: wide * H / W, near: 0.1, far }
                const { light, share } = await shares(shadow => program(`${cameraText(view)}, ${lightText(dir, shadow)}, ${FLOOR}, ${box}`), { width: W, height: H })
                let [floor, deep] = [0, 0]
                for (let i = 0; i < W * H; i++) {
                    const x = view.pos[0] + ((i % W + 0.5) / W - 0.5) * wide
                    if (x >= 0) continue
                    // Without the shadow the sun lights the whole floor.
                    if (light(i) > 0.02) floor++
                    const inside = -x * -dir[1] / fit.texel
                    if (inside > 3.5) deep++
                    if (!(share(i) < 0.01)) last = Math.max(last, inside)
                }
                assert.ok(floor > W * H * 0.89 && deep > 10000 && last <= 3.5, `sun ${height}, far ${far}: ${floor} pixels of the floor, ${deep} of them deep in the shadow, light ${last} texels inside`)
            }
            return `: the last light is ${last.toFixed(2)} texels inside`
        })

        await check(`${backend}: no lit facet darkens itself, however coarse the mesh`, async () => {
            const round = [3, 12, 0].flatMap(n => [['cylinder', 'radius: 0.6, height: 1'], ['cone', 'radius: 0.6, height: 1'], ['capsule', 'radius: 0.4, height: 1.2'], ['sphere', 'radius: 0.6']]
                .map(([type, size]) => [type, `${size}${n ? `, segments: ${n}` : ''}`]))
            const shapes = [['box', 'size: [0.8, 0.9, 0.7]'], ['plane', 'width: 1, height: 1'], ['grid', 'width: 1, height: 1'], ['grid', 'width: 1, height: 1, segX: 12, segY: 12'],
                ...round, ...[0, 1, 2].map(n => ['icosphere', `radius: 0.6, subdivisions: ${n}`])]
            const view = { pos: [2.2, 2.6, 3.6], target: [0, 0.6, 0], fov: 38 }
            const [W, H] = [240, 135]
            const worst = { lost: 0, edges: 0, away: 0 }
            let away = 0
            for (const [type, size] of shapes) {
                const shape = mesh(type, `id: "shape", ${size}, pos: [0, 0.75, 0]${type === 'plane' || type === 'grid' ? ', rot: [20, 0, 10]' : ''}`)
                const rays = new Tracer(sceneTriangles(sceneAt(program(`${lightText([0, -1, 0], true)}, ${shape}`))))
                const hits = Array.from({ length: W * H }, (_, i) => {
                    const { origin, way } = viewRay(view, i % W, Math.floor(i / W), W, H)
                    return rays.hit(origin, way, { front: true })?.triangle ?? null
                })
                let [arriving, lost, edges, darkEdges] = [0, 0, 0, 0]
                const [places, sunlight] = [[], 3 * 0.8 / Math.PI]
                for (const height of [3, 20, 50, 85]) {
                    const dir = sunAt(height, 20 + height)
                    const { light, share } = await shares(shadow => program(`${cameraText(view)}, ${lightText(dir, shadow)}, ${FLOOR}, ${shape}`), { width: W, height: H })
                    for (let i = W; i < W * (H - 1); i++) {
                        const triangle = hits[i]
                        if (!triangle || !(light(i) > 0.008)) continue
                        const edge = [1, -1, W, -W].some(step => !hits[i + step] || dot(hits[i + step].normal, triangle.normal) < 1 - 1e-9)
                        // A facet turned away from the light gets a tenth of full sunlight at most.
                        if (!edge && dot(triangle.normal, dir) > 0) { away++; worst.away = Math.max(worst.away, light(i) * share(i) / sunlight) }
                        if (-dot(triangle.normal, dir) < Math.sin(Math.PI / 180)) continue
                        if (edge) {
                            edges++
                            if (share(i) < 0.9) { darkEdges++; places.push(`${height}: ${i % W},${Math.floor(i / W)} ${share(i).toFixed(2)} of ${light(i).toFixed(2)}`) }
                            continue
                        }
                        arriving += light(i)
                        lost += light(i) * (1 - share(i))
                    }
                }
                assert.ok(arriving > 50, `${type} ${size}: only ${arriving}`)
                assert.ok(lost <= arriving * 5e-4 && darkEdges <= edges * 0.03, `${type} ${size}: ${100 * lost / arriving}% lost, ${darkEdges} of ${edges} edge pixels ${places.join(' | ')}`)
                worst.lost = Math.max(worst.lost, lost / arriving)
                worst.edges = Math.max(worst.edges, darkEdges / Math.max(1, edges))
            }
            assert.ok(away > 300 && worst.away <= 0.101, `${away} pixels turned away, at most ${worst.away} of full sunlight`)
            return `: at most ${(100 * worst.lost).toFixed(4)}% of the light, and ${(100 * worst.edges).toFixed(2)}% of the edge pixels, for ${shapes.length} shapes. ${away} pixels turned away get at most ${(100 * worst.away).toFixed(1)}% of full sunlight`
        })

        await check(`${backend}: a lit hollow edge keeps its light, in one mesh and between two`, async () => {
            // An inner edge of a ring, magnified, and all of it lit. The facet behind the edge rises before this one. The third
            // view shows the end of such an edge. Then the floor before a wall that the sun shines on, up to the wall. The last two show
            // the bottom of a groove that is narrower than a texel, at two places in the grid of the map. In one of them every texel
            // shows a side of the groove, which rises before the bottom.
            const text = []
            const groove = x => [`${mesh('plane', 'width: 4, height: 4')}, ${[-1, 1].map(side => mesh('plane', `width: 2, height: 2, pos: [${(x + side * 0.5003).toFixed(6)}, 0.866025404, 0], rot: [0, 0, ${side * 60}]`)).join(', ')}`,
                [0, -1, 0], { pos: [x, 2, 0], target: [x, 0, 0], up: [0, 0, -1], height: 0.0004, near: 0.01 }]
            const ring = (segments, tube) => mesh('torus', `radius: 1, segments: ${segments}, ${tube}`)
            for (const [name, children, dir, view] of [
                ['a ring of 7', ring(7, 'tube: 0.12, tubeSegments: 16'), [1, -0.2, 0.46], { pos: [0.385, 0.123, -0.23], target: [0.885, 0.023, 0], height: 0.012, near: 0.01 }],
                ['a ring of 5', ring(5, 'tube: 0.12, tubeSegments: 16'), [1, -0.2, 0.72], { pos: [0.38159, 0.108, -0.36], target: [0.88159, 0.008, 0], height: 0.008, near: 0.01 }],
                ['the end of an edge', ring(7, 'tube: 0.28, tubeSegments: 8'), [1, -0.4, 0.6], { pos: [0.22, 0.2, -0.3], target: [0.72, 0, 0], height: 0.002, near: 0.01 }],
                ['the foot of a wall', `${FLOOR}, ${mesh('box', 'size: [2, 2, 2], pos: [0, 1, 0]')}`, [-0.5, -0.866, -0.1], { pos: [1.00401, 1, 0], target: [1.00401, 0, 0], up: [0, 0, -1], height: 0.008, near: 0.0001 }],
                ['a groove', ...groove(0)],
                ['the same moved', ...groove(0.0005)]
            ]) {
                const { light, share } = await shares(shadow => program(`${cameraText(view)}, ${lightText(dir, shadow)}, ${children}`), { width: 101, height: 101 })
                let least = 1
                for (let i = 0; i < 101 * 101; i++) {
                    assert.ok(light(i) > 0.5)
                    least = Math.min(least, share(i))
                }
                assert.ok(least > 0.99, `${name}: a pixel keeps ${least} of its light`)
                text.push(`${name} ${least.toFixed(4)}`)
            }
            return `: the least share of a pixel, ${text.join(', ')}`
        })

        await check(`${backend}: a corner of a coarse ring, hollow one way and bulging the other, loses little light`, async () => {
            // The facet between stands so steep to the light that the map shows less than a texel of it. So the one behind it looks
            // like a mesh that stands apart. A wide base below the ring makes the texels large. The whole ring is in the frame, and
            // this part of it, 90 pixels wide, holds the corner.
            const [W, H] = [1920, 1080]
            const [dir, view] = [[1, -0.8, 0.8], { pos: [-3, 3, -2.1], target: [0, 0, 0], height: 2.5, near: 0.01 }]
            const children = `${mesh('torus', 'id: "ring", radius: 1, tube: 0.12, segments: 7, tubeSegments: 8')}, ${mesh('cylinder', 'radius: 6, height: 2, segments: 12, pos: [0, -1.3, 0]')}`
            const rays = new Tracer(sceneTriangles(sceneAt(program(`${lightText(dir, true)}, ${children}`))))
            const { share } = await shares(shadow => program(`${cameraText(view)}, ${lightText(dir, shadow)}, ${children}`), { width: W, height: H })
            const look = (x, y) => {
                const { origin, way } = viewRay(view, x, y, W, H)
                return rays.hit(origin, way, { front: true, near: view.near })
            }
            let [lit, low, least] = [0, 0, 1]
            for (let y = 690; y < 780; y++) for (let x = 700; x < 790; x++) {
                if ([[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]].some(([u, v]) => look(x + u, y + v)?.triangle.id !== 'ring')) continue
                const { point, triangle } = look(x, y)
                assert.equal(rays.hit(add(point, triangle.normal, 1e-6), scale(dir, -1), { any: true }), null, 'nothing stands before this part')
                lit++
                if (share(y * W + x) < 0.9) low++
                least = Math.min(least, share(y * W + x))
            }
            assert.ok(lit > 5500 && low <= 20 && least > 0.65, `${low} of ${lit} pixels lose more than a tenth, the darkest keeps ${least}`)
            return `: ${low} of ${lit} lit pixels lose more than a tenth, and the darkest keeps ${least.toFixed(3)}`
        })

        await check(`${backend}: a plate close before a hollow facet casts its outline on it`, async () => {
            const dir = unit([0.98431783, -0.17640408, -1])
            const view = { pos: [0.79616940217, 0.02417640408, 0.3], target: [1.78147155, -0.15240408, 0.3], height: 0.026, near: 0.0001 }
            const children = `${mesh('torus', 'id: "ring", radius: 1, tube: 0.12, segments: 7, tubeSegments: 16, rot: [0, 25.7142857, 0]')}, ${
                mesh('plane', 'id: "plate", width: 0.03, height: 0.05, pos: [0.79498822, 0.02438809, 0.2822], rot: [0, 0, 79.839623]')}`
            const result = await against(children, dir, { view, receives: ({ id }) => id === 'ring', width: 101, height: 101 })
            assert.ok(result.dark > 3000 && result.lit > 500 && result.wrong === 0, JSON.stringify(result))
            return report(result)
        })

        await check(`${backend}: a steep lit face keeps its light down to its lower edge`, async () => {
            // Past that edge the map is empty, and the plane of the face goes on behind all that the map holds.
            const { light, share } = await shares(shadow => program(`${cameraText({ pos: [-2, -0.4, 0], target: [0, -0.4, 0], height: 0.24 })}, ${lightText([0, -1, 0], shadow)}, ${
                mesh('plane', 'width: 1, height: 8, rot: [0, 0, 87]')}, ${mesh('sphere', 'radius: 0.25, pos: [3, 0, 0]')}, ${mesh('sphere', 'radius: 0.25, pos: [-3, 0, 0]')}`), { width: 64, height: 256 })
            let [lit, least] = [0, 1]
            for (let i = 0; i < 64 * 256; i++) {
                if (!(light(i) > 0.02)) continue
                lit++
                least = Math.min(least, share(i))
            }
            assert.ok(lit > 10000 && least > 0.999, `${lit} pixels, the darkest keeps ${least}`)
        })

        await check(`${backend}: a facet stays lit very close, and far from the origin`, async () => {
            // Across one side of a cylinder of three segments, whose normals stand far off it.
            const far = [0, 1000, 0]
            for (const [base, width] of [[[0, 0, 0], 10], [[0, 0, 0], 1], [[0, 0, 0], 0.1], [[0, 0, 0], 0.05], [far, 1]]) for (const shift of [0, 0.0002, 0.0004, 0.0006, 0.0008]) {
                const at = p => add(base, p)
                const view = { pos: at([5, 0, 0.3 + shift]), target: at([0, 0, 0.3 + shift]), height: width }
                const scene = shadow => program(`group(pos: [1, 2, 3], ${cameraText({ ...view, pos: sub(view.pos, [1, 2, 3]), target: sub(view.target, [1, 2, 3]) })}), ${lightText([-1, 0, 0], shadow)}, ${
                    mesh('plane', `width: 40, height: 40, pos: [${at([-3, 0, 0])}], rot: [0, 0, -90]`)}, ${mesh('cylinder', `radius: 1, height: 2, segments: 3, pos: [${base}]`)}`)
                const { light, share } = await shares(scene, { width: 256, height: 256 })
                let [lit, lost] = [0, 0]
                for (let i = 0; i < 256 * 256; i++) {
                    const [z, y] = [0.3 + shift - ((i % 256 + 0.5) / 256 - 0.5) * width, ((Math.floor(i / 256) + 0.5) / 256 - 0.5) * width]
                    if (!(light(i) > 0.05) || Math.abs(y) > 0.96 || z < 0.04 || z > 0.83) continue
                    lit++
                    lost = Math.max(lost, 1 - share(i))
                }
                assert.ok(lit > 500 && lost < 1e-3, `${base} ${width}: ${lit} pixels, ${lost} lost`)
            }
            // A facet that meets the light at 1.02 degrees, a little more than rounding can turn it.
            const roll = Math.PI / 3 + 0.0029 - Math.PI / 2
            const view = { pos: [4.4435853658, 0, 6.7009300725], target: [0.7, 0, 0.17320507765], up: [Math.cos(roll), 1, Math.sin(roll)], height: 0.035466, near: 0.1, far: 10 }
            const grazed = await shares(shadow => program(`${cameraText(view)}, ${lightText([-0.8747888843, 0, 0.4845042908], shadow)}, ${mesh('cylinder', 'radius: 1, height: 2, segments: 3')}`), { width: 256, height: 256 })
            for (let i = 0; i < 256 * 256; i++) assert.ok(grazed.light(i) > 0.05 && grazed.share(i) > 0.999, `pixel ${i % 256}, ${i >> 8} of the grazed facet: ${grazed.share(i)}`)
            // One side of that cylinder from an eye that looks along it, lit and then turned away from the light.
            const [side, tangent] = [[0.5, 0, Math.sqrt(3) / 2], [Math.sqrt(3) / 2, 0, -0.5]]
            const middle = add([1, 0.1, 0], tangent, -0.1)
            const along = { pos: add(middle, unit(add(tangent, side, 1e-4)), 4), target: middle, height: 0.001, near: 0.1, far: 10 }
            for (const [angle, wanted] of [[0, 1], [31.2, 0]]) {
                const toLight = [Math.cos(angle * Math.PI / 180), 0, -Math.sin(angle * Math.PI / 180)]
                const { light, share } = await shares(shadow => program(`${cameraText(along)}, ${lightText(scale(toLight, -1), shadow)}, ${mesh('cylinder', 'radius: 1, height: 2, segments: 3')}`), { width: 65, height: 65 })
                assert.ok(light(32 * 65 + 32) > 0.1 && Math.abs(share(32 * 65 + 32) - wanted) < 1e-3, `along a facet, the light at ${angle} degrees: ${share(32 * 65 + 32)}`)
            }
            // A lit plane just behind the near plane of a camera that sees far.
            const front = await shares(shadow => program(`${cameraText({ pos: [0.1, 2.0001, 0.07], target: [0.1, 1, 0.07], up: [0, 0, -1], height: 0.1, near: 1, far: 1025 })}, ${lightText([0, -1, 0], shadow)}, ${
                mesh('plane', 'width: 20, height: 20, pos: [0, 1, 0]')}, ${mesh('sphere', 'radius: 0.25')}`), { width: 65, height: 65 })
            for (let i = 0; i < 65 * 65; i++) assert.ok(front.light(i) > 0.1 && front.share(i) > 0.999, `pixel ${i % 65}, ${Math.floor(i / 65)} behind the near plane: ${front.share(i)}`)
        })

        await check(`${backend}: rounding in a very large scene takes no light`, async () => {
            // Small things over a slope of 2000 and 8000 units, and 10,000 units from the origin. The steps of
            // 32-bit numbers are as wide there as what a texel allows for. A light that stands straight on the
            // slope leaves nothing else. A box under the slope puts it into the map.
            const text = []
            const under = depth => mesh('box', `size: [0.3, 0.3, 0.3], pos: [0, ${-depth}, 0]`)
            for (const [name, base, ground] of [
                ['a slope of 2000 units', [0, 0, 0], `${mesh('plane', 'id: "floor", width: 2000, height: 2000, rot: [0, 0, 20]')}, ${under(0.6)}`],
                ['a slope of 8000 units', [0, 0, 0], `${mesh('plane', 'id: "floor", width: 8000, height: 8000, rot: [25, 0, -15]')}, ${under(0.7)}`],
                ['10,000 units away', [7071, 0, 7071], mesh('box', 'id: "floor", size: [4, 0.2, 4], pos: [7071, -0.1, 7071], rot: [20, 30, 0]')]
            ]) {
                const faces = sceneTriangles(sceneAt(program(`${lightText([0, -1, 0], true)}, ${ground}`))).filter(({ id }) => id === 'floor')
                const straight = scale(faces.reduce((a, b) => b.normal[1] > a.normal[1] ? b : a).normal, -1)
                for (const dir of [straight, sunAt(35, 40)]) {
                    const at = p => add(base, p)
                    const things = `${mesh('box', `size: [0.3, 0.4, 0.3], pos: [${at([-0.2, 0.7, 0])}], rot: [10, 30, 0]`)}, ${mesh('sphere', `radius: 0.15, segments: 48, pos: [${at([0.3, 0.75, 0.1])}]`)}`
                    const seen = await against(`${ground}, ${things}`, dir, { view: { pos: at([0.6, 2.2, 1.8]), target: at([0, 0.2, 0]), fov: 45 }, width: 480, height: 270, inside: true })
                    assert.ok(seen.dark > 500 && seen.lit > 20000 && seen.lost === 0 && seen.wrong <= total(seen) * 1e-3, `${name}${report(seen)}`)
                    text.push(seen.wrong)
                }
            }
            return `: no lit pixel loses light, and ${text.join(', ')} pixels in a shadow are lit`
        })

        await check(`${backend}: shadows hold from far away, through a narrow lens`, async () => {
            const from = (distance, fov) => ({ pos: scale(unit([3.2, 3.4, 5]), distance), target: [0, 0.6, 0], fov })
            // The place of a pixel does not come from the depth of the view, so near and far do not matter.
            const exact = await against(`${FLOOR}, ${mesh('box', 'size: [0.9, 0.7, 0.6], pos: [0.1, 0.55, -0.1]')}`, sunAt(40, 110), { view: { ...from(300, 0.5), near: 10 }, width: 640, height: 360 })
            assert.ok(exact.dark > 5000 && exact.lit > 5000 && exact.wrong === 0, `a box${report(exact)}`)
            // A thin plate 0.006 units before a surface, seen from further and further away. One step of the depth
            // grows to 0.004 units there.
            for (const eye of [40, 60, 80]) {
                const scene = shadow => program(`${cameraText({ pos: [16, 0, eye], target: [16, 0, 0], fov: 2 * Math.atan(1 / eye) * 180 / Math.PI })}, ${lightText(unit([1, 0, -1]), shadow)}, ${
                    mesh('plane', 'width: 2, height: 2, pos: [16, 0, 0], rot: [90, 0, 0]')}, ${mesh('plane', 'width: 0.499, height: 1, pos: [15.7495, 0, 0.006], rot: [90, 0, 0]')}`)
                const { light, share } = await shares(scene, { width: 129, height: 129 })
                const middle = 64 * 129 + 64
                assert.ok(light(middle) > 0.1 && share(middle) < 0.01, `behind a thin plate, from ${eye} units: ${share(middle)}`)
            }
            // Lit facets stay lit, and covered ones dark.
            const [W, H] = [320, 180]
            const sunlight = 3 * 0.8 / Math.PI
            let [worst, leaked] = [0, 0]
            for (const lens of [from(60, 2.6), from(300, 0.5)]) for (const [type, size] of [['cylinder', 'radius: 0.6, height: 1, segments: 3'], ['capsule', 'radius: 0.4, height: 1.2, segments: 3'],
                ['sphere', 'radius: 0.6, segments: 3'], ['sphere', 'radius: 0.6, segments: 48'], ['icosphere', 'radius: 0.6, subdivisions: 1']]) {
                const shape = mesh(type, `${size}, pos: [0, 0.7, 0]`)
                const rays = new Tracer(sceneTriangles(sceneAt(program(`${lightText([0, -1, 0], true)}, ${shape}`))))
                const hits = Array.from({ length: W * H }, (_, i) => {
                    const { origin, way } = viewRay(lens, i % W, Math.floor(i / W), W, H)
                    return rays.hit(origin, way, { front: true })?.triangle ?? null
                })
                for (const dir of [sunAt(70, 20), sunAt(40, 110)]) {
                    const scene = (shadow, rest = '') => program(`${cameraText(lens)}, ${lightText(dir, shadow)}, ${FLOOR}, ${shape}${rest}`)
                    const { light, share } = await shares(scene)
                    const [covered] = await draw(scene(true, `, ${mesh('sphere', `radius: 2, pos: [${add([0, 0.7, 0], dir, -6)}]`)}`))
                    let [arriving, lost, seen, leaks] = [0, 0, 0, 0]
                    for (let i = W; i < W * (H - 1); i++) {
                        // Next to the silhouette a pixel can show the floor.
                        if (!hits[i] || [1, -1, W, -W].some(step => !hits[i + step]) || !(light(i) > 0.02)) continue
                        seen++
                        if (covered[i * 4] > sunlight * 0.05) leaks++
                        if (-dot(hits[i].normal, dir) < Math.sin(Math.PI / 180)) continue
                        arriving += light(i)
                        lost += light(i) * (1 - share(i))
                    }
                    assert.ok(seen > 1500 && lost <= arriving * 2e-3 && leaks === 0, `${type} ${size} from ${lens.pos}: ${100 * lost / arriving}% lost, ${leaks} of ${seen} pixels lit under a sphere`)
                    worst = Math.max(worst, lost / arriving)
                    leaked = Math.max(leaked, leaks / seen)
                }
            }
            return `: ${exact.wrong} wrong pixels with near: 10, and with the default at most ${(100 * worst).toFixed(3)}% of the light lost and ${(100 * leaked).toFixed(3)}% of the covered pixels lit`
        })

        await check(`${backend}: a folded mesh shades itself`, async () => {
            const [far, near] = [[sunAt(6, 40), sunAt(6, 70)], [sunAt(50, 30), sunAt(60, 200)]]
            const cases = {
                torus: [mesh('torus', 'radius: 0.8, tube: 0.2, segments: 48, tubeSegments: 24, pos: [0, 0.4, 0], rot: [0, 0, 5]'), EYE, far],
                'a roof over a floor in one group': [`group(rot: [0, 15, 0], ${mesh('plane', 'width: 2.4, height: 2.4')}, ${mesh('plane', 'width: 1.1, height: 1.4, pos: [0.2, 0.8, 0]')}, ${mesh('plane', 'width: 1.1, height: 1.4, pos: [0.2, 0.8, 0], rot: [180, 0, 0]')})`, EYE, near],
                'two walls and a floor': [`${mesh('plane', 'width: 2, height: 2')}, ${mesh('plane', 'width: 2, height: 2, pos: [-1, 1, 0], rot: [0, 0, -90]')}, ${mesh('plane', 'width: 2, height: 2, pos: [0, 1, -1], rot: [90, 0, 0]')}, ${mesh('box', 'size: [0.3, 1.2, 0.3], pos: [0.4, 0.6, 0.3]')}`, { pos: [2.6, 2.4, 3.4], target: [-0.2, 0.6, -0.2], fov: 45 }, near]
            }
            const text = []
            for (const [name, [children, view, suns]] of Object.entries(cases)) for (const dir of suns) {
                const result = await against(children, dir, { view })
                assert.ok(result.dark > 50 && result.lit > 200 && result.wrong <= total(result) * 1e-3, `${name}${report(result)}`)
                text.push(result.wrong)
            }
            return `: ${text.join(', ')} wrong pixels`
        })

        await check(`${backend}: what the square leaves out keeps every shadow`, async () => {
            const crate = mesh('box', 'id: "crate", size: [0.6, 1, 0.6], pos: [0.2, 0.5, 0.1], rot: [0, 20, 0]')
            const scenes = {
                'a wide canopy over a near floor': [`${mesh('plane', 'width: 6, height: 6')}, ${mesh('plane', 'width: 5, height: 9, pos: [2, 2.2, 0]')}, ${mesh('plane', 'width: 5, height: 9, pos: [2, 2.2, 0], rot: [180, 0, 0]')}, ${crate}`, { pos: [-1, 1.7, 5], target: [-0.6, 0.6, 0], fov: 55 }],
                'two planes close together': [`${mesh('plane', 'width: 5, height: 5')}, ${mesh('plane', 'width: 4, height: 4, pos: [1.6, 0.1, 0]')}`, EYE],
                'a low room': [`${mesh('box', 'size: [6, 0.1, 6], pos: [0, -0.05, 0]')}, ${mesh('box', 'size: [3, 0.1, 6], pos: [1.5, 2, 0]')}, ${mesh('box', 'size: [0.1, 2, 6], pos: [2.9, 1, 0]')}, ${crate}`, { pos: [-2, 1.6, 4.2], target: [0.3, 0.6, 0], fov: 60 }],
                'an object over the edge of a floor': [`${mesh('plane', 'width: 2, height: 2')}, ${mesh('plane', 'width: 9, height: 9, pos: [0, -1, 0]')}, ${mesh('box', 'size: [1, 0.3, 0.4], pos: [-1, 0.6, 0.3]')}`, EYE],
                'a floor of tiles': [`replicate(copies: 17, translation: [2, 0, 0], mode: "step", ${mesh('plane', 'width: 2, height: 20, pos: [-16, 0, 0]')}), ${crate}`, EYE]
            }
            const text = []
            for (const [name, [children, view]] of Object.entries(scenes)) for (const dir of [sunAt(55, 10), sunAt(30, 170)]) {
                const result = await against(children, dir, { view })
                assert.ok(result.dark > 50 && result.lit > 2000 && result.wrong <= total(result) * 1e-3, `${name}${report(result)}`)
                text.push(result.wrong)
            }
            // Far from the origin, a strip above a plane. A gap of three steps of the numbers there carries no shadow.
            const strip = gap => shadow => program(`${cameraText({ pos: [0, 1002, 0], target: [0, 1000, 0], up: [0, 0, -1], height: 0.2, near: 1, far: 3 })}, ${lightText([0, -1, 0], shadow)}, ${
                mesh('plane', 'width: 0.25, height: 0.25, pos: [0, 1000, 0]')}, ${mesh('plane', `width: 1000, height: 0.125, pos: [0, ${1000 + gap}, 0], rot: [180, 0, 0]`)}`)
            for (const [gap, wanted] of [[3 * 2 ** -14, 1], [2 ** -7, 0]]) {
                const { share } = await shares(strip(gap), { width: 128, height: 128 })
                assert.deepEqual([share(64 * 128 + 64), share(64), share(127 * 128 + 64)], [wanted, 1, 1], `a strip ${gap} above a plane`)
            }
            return `: ${text.join(', ')} wrong pixels`
        })

        await check(`${backend}: a loaded mesh and a box with a negative size cast and shade as their triangles do`, async () => {
            // A tent over a floor plate, one mesh. Smooth normals stand off its faces.
            const [L, R, T, F, B] = [-0.6, 0.6, 0.9, 0.7, -0.7]
            const points = [[L, 0.1, F], [R, 0.1, F], [0, T, F], [L, 0.1, B], [R, 0.1, B], [0, T, B], [-1, 0, 1], [1, 0, 1], [1, 0, -1], [-1, 0, -1]]
            const faces = [[1, 2, 5], [1, 5, 4], [0, 2, 5], [0, 5, 3], [6, 7, 8], [6, 8, 9]].flatMap(([a, b, c]) => [[a, b, c], [a, c, b]])
            const obj = `${points.map(p => `v ${p.join(' ')}`).join('\n')}\n${faces.map(f => `f ${f.map(i => i + 1).join(' ')}`).join('\n')}`
            await draw(program(`${lightText([0, -1, 0], false)}, ${FLOOR}`))
            await page.evaluate(async ([backend, obj]) => {
                const renderer = await window.sceneGi.open(backend, 320, 180)
                await renderer.loadOBJFromString(obj, 'mesh0')
            }, [backend, obj])
            const dir = sunAt(40, 30)
            const triangles = faces.map(face => face.map(i => add(points[i], [0, 0.5, 0]))).map(corners => ({ corners, normal: unit(cross(sub(corners[1], corners[0]), sub(corners[2], corners[0]))), id: 'tent' }))
            const floor = sceneTriangles(sceneAt(program(`${lightText(dir, true)}, ${FLOOR}`)))
            const stand = sceneAt(program(`${lightText(dir, true)}, ${mesh('box', 'size: [2, 0.9, 2], pos: [0, 0.95, 0]')}`))
            const loaded = await against(`${FLOOR}, mesh(mesh0, pos: [0, 0.5, 0])${WHITE}`, dir, { tracer: new Tracer([...floor, ...triangles]), fit: shadowFits(stand)[0], receives: ({ id }) => id === 'floor' })
            assert.ok(loaded.dark > 300 && loaded.wrong <= total(loaded) * 1e-3, `the tent${report(loaded)}`)
            const inside = shadow => program(`${cameraText({ pos: [1, -1.8, 3], target: [0, 0, 0], fov: 45 })}, ${lightText([0, -1, 0], shadow)}, ${mesh('box', 'size: [-1, -1, 1]')}`)
            const { light, share } = await shares(inside)
            const seen = Array.from({ length: 320 * 180 }, (_, i) => i).filter(i => light(i) > 0.1)
            assert.ok(seen.length > 500 && seen.filter(i => share(i) > 0.01).length <= seen.length * 0.01, 'the bottom of an inverted box must be dark')
            return report(loaded)
        })

        await check(`${backend}: smooth and voxel volumes cast the surface that they show`, async () => {
            const options = { effects: ['synth3d/noise3d'] }
            const text = []
            for (const mode of ['smooth', 'voxel']) {
                const dir = sunAt(55, 40)
                const cloud = `volume(vol0, threshold: 0.45, mode: "${mode}", pos: [0, 1.6, 0], scale: [1, 1, 1])${WHITE}`
                const scene = children => `search synth, synth3d\nnoise3d(seed: 1).write3d(vol0, geo0)\nscene(${DARK_ROOM}, ${children}).write(o0)\nrender(o0)\n`
                // A camera that looks along the light shows what the light meets, with a pixel for about a texel of the map.
                const S = 2048
                const from = { pos: add([0, 1.6, 0], dir, -9), target: [0, 1.6, 0], height: 3.5, near: 1, far: 20 }
                const [fit] = shadowFits(sceneAt(scene(`${lightText(dir, true)}, ${FLOOR}, ${cloud}`)))
                assert.ok(from.height / S < 1.2 * fit.texel, `${from.height / S} against a texel of ${fit.texel}`)
                const band = 3.5 * fit.texel * S / from.height
                const [depth] = await draw(scene(`${cameraText(from)}, ${cloud}`), { ...options, width: S, height: S, targets: ['scene_gbuf_depth'] })
                const middle = { ...viewRay(from, S / 2 - 0.5, S / 2 - 0.5, S, S) }
                const [right, up] = [viewRay(from, S - 0.5, S / 2 - 0.5, S, S), viewRay(from, S / 2 - 0.5, S - 0.5, S, S)].map(ray => scale(sub(ray.origin, middle.origin), 2 / S))
                const blocked = p => {
                    const aside = sub(p, middle.origin)
                    const [x, y] = [right, up].map(axis => Math.floor(dot(aside, axis) / dot(axis, axis) + S / 2))
                    return x >= 0 && y >= 0 && x < S && y < S ? depth[(y * S + x) * 4] > 0 : false
                }
                const view = { pos: [1.5, 4.5, 5], target: [0, 0, 0], fov: 45 }
                const { light, share } = await shares(shadow => scene(`${cameraText(view)}, ${lightText(dir, shadow)}, ${FLOOR}, ${cloud}`), options)
                let [dark, lit, wrong] = [0, 0, 0]
                for (let i = 0; i < 320 * 180; i++) {
                    const { origin, way } = viewRay(view, i % 320, Math.floor(i / 320), 320, 180)
                    const p = add(origin, way, -origin[1] / way[1])
                    const [positions] = [p]
                    if (!(way[1] < 0) || Math.abs(p[0]) > 4 || Math.abs(p[2]) > 4) continue
                    // Leave out the volume itself, and a band around the outline.
                    let [enter, leave] = [0, 1e9]
                    for (let k = 0; k < 3; k++) {
                        const [a, b] = [-1, 1].map(s => ([0, 1.6, 0][k] + s - origin[k]) / way[k])
                        enter = Math.max(enter, Math.min(a, b))
                        leave = Math.min(leave, Math.max(a, b))
                    }
                    if (enter < leave || !(light(i) > 0.05)) continue
                    const answer = blocked(positions)
                    if (COARSE_RING.some(([x, y]) => blocked(add(add(p, right, band * x), up, band * y)) !== answer)) continue
                    answer ? dark++ : lit++
                    if (answer ? share(i) > 0.01 : share(i) < 0.99) wrong++
                }
                assert.ok(dark > 200 && lit > 2000 && wrong <= (dark + lit) * 1e-3, `${mode}: ${dark} dark, ${lit} lit, ${wrong} wrong`)
                text.push(`${mode} ${wrong} of ${dark + lit}`)
            }
            return `: wrong pixels ${text.join(', ')}`
        })

        await check(`${backend}: a volume shades itself as a camera in the light sees it`, async () => {
            const options = { effects: ['synth3d/noise3d'] }
            const text = []
            for (const mode of ['smooth', 'voxel']) {
                const dir = sunAt(40, 60)
                const cloud = `volume(vol0, threshold: 0.45, mode: "${mode}", pos: [0, 1, 0], scale: [1, 1, 1])${WHITE}`
                const scene = children => `search synth, synth3d\nnoise3d(seed: 1).write3d(vol0, geo0)\nscene(${DARK_ROOM}, ${children}).write(o0)\nrender(o0)\n`
                const S = 2048
                const from = { pos: add([0, 1, 0], dir, -9), target: [0, 1, 0], height: 3.6, near: 1, far: 20 }
                const [first] = await draw(scene(`${cameraText(from)}, ${cloud}`), { ...options, width: S, height: S, targets: ['scene_gbuf_depth'] })
                const [middle, right, up] = [[S / 2 - 0.5, S / 2 - 0.5], [S - 0.5, S / 2 - 0.5], [S / 2 - 0.5, S - 0.5]].map(([x, y]) => viewRay(from, x, y, S, S).origin)
                const [across, upward] = [right, up].map(end => scale(sub(end, middle), 2 / S))
                const [{ texel }] = shadowFits(sceneAt(scene(`${lightText(dir, true)}, ${cloud}`)))
                const view = { pos: [2.6, 2.4, 3.2], target: [0, 1, 0], fov: 45 }
                const lit = shadow => scene(`${cameraText(view)}, ${lightText(dir, shadow)}, ${cloud}`)
                const [depth] = await draw(lit(true), { ...options, targets: ['scene_gbuf_depth'] })
                const { light, share } = await shares(lit, options)
                const forward = unit(sub(view.target, view.pos))
                const sunlight = 3 * 0.8 / Math.PI
                let [open, covered, arriving, lost, leaks] = [0, 0, 0, 0, 0]
                for (let i = 0; i < 320 * 180; i++) {
                    const cosine = light(i) / sunlight
                    if (!(depth[i * 4] > 0) || !(cosine > 0.15)) continue
                    const { origin, way } = viewRay(view, i % 320, Math.floor(i / 320), 320, 180)
                    const p = add(origin, way, 1 / ((1 - depth[i * 4]) / 0.1 + depth[i * 4] / 1000) / dot(way, forward))
                    const aside = sub(p, middle)
                    const [x, y] = [across, upward].map(axis => dot(aside, axis) / dot(axis, axis) + S / 2)
                    // How far something stands before the point, over 3.5 texels to each side. Light can
                    // fall through a slit between two voxels.
                    const reach = texel * S / from.height
                    const before = PATCH.map(([u, v]) => {
                        const d = first[(Math.floor(y + v * reach) * S + Math.floor(x + u * reach)) * 4]
                        return d > 0 ? dot(aside, dir) - from.near - d * (from.far - from.near) : -1
                    })
                    // The surface itself rises by its slope over that way.
                    const own = texel * (2 + 5 * Math.sqrt(1 - Math.min(1, cosine) ** 2) / cosine)
                    if (before.every(gap => gap < own)) { open++; arriving += light(i); lost += light(i) * (1 - share(i)) }
                    if (before.every(gap => gap > 1.5 * own)) { covered++; if (light(i) * share(i) > sunlight * 0.05) leaks++ }
                }
                assert.ok(open > 2000 && covered > 300 && lost <= arriving * 5e-3 && leaks === 0, `${mode}: ${100 * lost / arriving}% of the light lost on ${open} open pixels, ${leaks} of ${covered} covered ones lit`)
                text.push(`${mode} ${(100 * lost / arriving).toFixed(3)}% of the light lost on ${open} open pixels, ${leaks} of ${covered} covered ones lit`)
            }
            return `: ${text.join('; ')}`
        })

        await check(`${backend}: a smooth volume keeps the light on the faces where its box cuts it off`, async () => {
            // Solid everywhere, so the picture shows the box. This seed and scale leave no voxel empty. The gradient of the noise says nothing about its faces.
            const text = []
            for (const turned of ['', 'rot: [20, 35, 10], scale: [1.3, 0.6, 0.9]']) {
                const solid = (shape, dir, shadow) => `search synth, synth3d\nnoise3d(seed: 3, scale: 1).write3d(vol0, geo0)\nscene(${DARK_ROOM}, ${cameraText(EYE)}, ${lightText(dir, shadow)}, ${FLOOR}, group(pos: [0, 1.2, 0]${turned && `, ${turned}`}, ${shape}${WHITE})).write(o0)\nrender(o0)\n`
                let [seen, lost, arriving] = [0, 0, 0]
                for (const dir of [sunAt(50, 30), sunAt(20, 110)]) {
                    const cube = solid('mesh("box", id: "cube", size: [1.2, 1.2, 1.2])', dir, true)
                    const rays = new Tracer(sceneTriangles(sceneAt(cube)))
                    const { light, share } = await shares(shadow => solid('volume(vol0, id: "cube", threshold: 0, mode: "smooth", scale: [0.6, 0.6, 0.6])', dir, shadow), { effects: ['synth3d/noise3d'] })
                    for (let i = 320; i < 320 * 179; i++) {
                        const { origin, way } = viewRay(EYE, i % 320, Math.floor(i / 320), 320, 180)
                        const triangle = rays.hit(origin, way, { front: true })?.triangle
                        if (triangle?.id !== 'cube' || -dot(triangle.normal, dir) < Math.sin(Math.PI / 180) || !(light(i) > 0.008)) continue
                        if ([1, -1, 320, -320].some(step => { const ray = viewRay(EYE, (i + step) % 320, Math.floor((i + step) / 320), 320, 180); const next = rays.hit(ray.origin, ray.way, { front: true })?.triangle; return !next || dot(next.normal, triangle.normal) < 1 - 1e-9 })) continue
                        seen++
                        arriving += light(i)
                        lost += light(i) * (1 - share(i))
                    }
                }
                assert.ok(seen > 1500 && lost <= arriving * 5e-4, `${turned || 'upright'}: ${100 * lost / arriving}% of the light lost on ${seen} pixels`)
                text.push(`${(100 * lost / arriving).toFixed(4)}% of ${seen} pixels`)
            }
            return `: ${text.join(', ')} lost`
        })

        const display = v => (Math.max(0, v) / (1 + Math.max(0, v))) ** (1 / 2.2) * 255
        /** The share of pixels whose display values are more than some levels apart. */
        const apart = (a, b, levels, skip = () => false) => {
            let [count, seen] = [0, 0]
            for (let i = 0; i < a.length; i += 4) {
                if (skip(i / 4)) continue
                seen++
                if ([0, 1, 2].some(k => Math.abs(display(a[i + k]) - display(b[i + k])) > levels)) count++
            }
            return { count, seen, share: count / seen }
        }
        const YARD = `${mesh('box', 'size: [0.8, 1.2, 0.8], pos: [-0.9, 0.6, -0.4], rot: [0, 25, 0]')}, ${mesh('sphere', 'radius: 0.5, segments: 48, pos: [0.9, 0.5, 0.2]')}, ${mesh('cylinder', 'radius: 0.12, height: 2, pos: [0.1, 1, 1]')}`

        await check(`${backend}: a very small scene has the shadows of a large one`, async () => {
            // Two planes of a thousandth of a unit. Nothing stands between the upper one and the light.
            const tiny = await shares(shadow => program(`${cameraText({ pos: [0, 1, 0], target: [0, 0, 0], up: [0, 0, -1], height: 0.0002 })}, ${lightText([0, -1, 0], shadow)}, ${
                mesh('plane', 'width: 0.001, height: 0.001')}, ${mesh('plane', 'width: 0.0003, height: 0.0003, pos: [0, -0.00023, 0]')}`), { width: 64, height: 64 })
            for (let i = 0; i < 64 * 64; i++) assert.ok(tiny.light(i) > 0.1 && tiny.share(i) > 0.999, `pixel ${i % 64}, ${i >> 6} of the upper plane: ${tiny.share(i)}`)
            // The same yard, and one 8192 times smaller. The factor is a power of two, so no number gets another rounding.
            const pictures = []
            for (const size of [1, 2 ** -13]) {
                const view = { pos: scale([1.6, 3.4, 4], size), target: scale([0, 0.3, 0], size), fov: 45, near: 0.125 * size, far: 1024 * size }
                const place = v => v.map(c => c.toPrecision(17)).join(', ')
                pictures.push(await shares(shadow => program(`camera(pos: [${place(view.pos)}], target: [${place(view.target)}], fov: 45, near: ${view.near}, far: ${view.far}), ${
                    lightText(sunAt(40, 30), shadow)}, group(scale: [${place([size, size, size])}], ${FLOOR}, ${YARD})`)))
            }
            const [large, small] = pictures
            let [seen, most] = [0, 0]
            for (let i = 0; i < 320 * 180; i++) {
                if (!(large.light(i) > 0.02) || !(small.light(i) > 0.02)) continue
                seen++
                most = Math.max(most, Math.abs(large.share(i) - small.share(i)))
            }
            assert.ok(seen > 40000 && most <= 5e-3, `${seen} pixels, the share differs by ${most}`)
            return `: ${seen} pixels, the share differs by at most ${most.toFixed(4)}`
        })

        await check(`${backend}: tiles match the whole frame`, async () => {
            // They need no overlap, because the light of a pixel depends on nothing beside it.
            const [W, H] = [640, 360]
            const folder = new URL('./fixtures/scene-composition/', import.meta.url)
            const scenes = {
                meshes: program(`${cameraText(EYE)}, ${lightText(sunAt(40, 30), true)}, gi(), ${FLOOR}, ${YARD}`, 'ambient: 0.1, ssao: 0, reflections: 0, background: [0.1, 0.2, 0.3]'),
                volumes: fs.readFileSync(new URL('shadow-volume.dsl', folder), 'utf8')
            }
            const found = []
            for (const [name, scene] of Object.entries(scenes)) {
                const options = { effects: ['synth3d/noise3d'], targets: ['scene_lit_color', 'scene_gbuf_depth'] }
                const whole = await draw(scene, { width: W, height: H, ...options })
                let [count, far, moved] = [0, 0, 0]
                for (const tile of computeClampedTileLayout(W, H, W / 2, H / 2, 0)) {
                    const drawn = await draw(scene, { width: tile.renderWidth, height: tile.renderHeight, tile: { offset: [tile.offsetX, tile.offsetY], fullResolution: [W, H] }, ...options })
                    const part = (pixels, width, left, bottom) => Float32Array.from({ length: tile.regionWidth * tile.regionHeight * 4 }, (_, i) =>
                        pixels[((bottom + ((i >> 2) / tile.regionWidth | 0)) * width + left + (i >> 2) % tile.regionWidth) * 4 + i % 4])
                    const [[light, depth], [other, otherDepth]] = [drawn.map(pixels => part(pixels, tile.renderWidth, tile.cropX, tile.cropY)), whole.map(pixels => part(pixels, W, tile.regionX, tile.regionY))]
                    // An outline that meets the middle of a pixel can show the surface behind it, with shadows and without.
                    const behind = i => Math.abs(depth[i * 4] - otherDepth[i * 4]) > 1e-5
                    count += apart(light, other, 1, behind).count
                    far += apart(light, other, 6, behind).count
                    for (let i = 0; i < light.length / 4; i++) if (behind(i)) moved++
                }
                // The rasterizer can move a corner a little in a tile, and the marcher of a smooth volume can find
                // its surface a little earlier or later.
                const kept = name === 'volumes' ? count <= 5e-5 * W * H : count <= 1e-4 * W * H && far === 0
                assert.ok(kept && moved <= 1e-4 * W * H, `${name}: ${count} pixels are more than a level apart, ${far} more than 6, and ${moved} show another surface`)
                found.push(`${name} ${count}, and ${moved} that show another surface`)
            }
            return `: pixels more than a level apart: ${found.join('; ')}`
        })

        await check(`${backend}: the mirrored view and the faces of a cubemap show the shadows of a main view`, async () => {
            const dir = sunAt(40, 30)
            const [W, H] = [320, 180]
            const plate = mesh('plane', 'width: 12, height: 12').replace('roughness: 1', 'roughness: 0.2')
            const lit = (camera, children, reflections) => program(`${camera}, ${lightText(dir, true)}, ${children}`, `ambient: 0.05, ssao: 0, reflections: ${reflections}, background: [0, 0, 0]`)
            // A post casts onto the box and the ball, and a shelf onto all. Nothing touches the
            // mirror, which cuts off what lies on it.
            const yard = `group(pos: [0, 0.05, 0], ${YARD}, ${mesh('box', 'size: [2.4, 0.1, 0.5], pos: [0, 1.5, 0.9]')})`
            const flip = ([x, y, z]) => [x, -y, z]
            const [reflected, depths] = await draw(lit(cameraText(EYE), `${plate}.reflector(), ${yard}`, 1), { targets: ['scene_planar_lit', 'scene_planar_gbuf_depth'] })
            const below = { ...EYE, pos: flip(EYE.pos), target: flip(EYE.target), up: [0, -1, 0] }
            // The plate stays, so that both maps are the same. From below, the camera looks through its back.
            const [main, mainDepths] = await draw(lit(cameraText(below), `${plate}, ${yard}`, 0), { targets: ['scene_lit_color', 'scene_gbuf_depth'] })
            const other = i => !(depths[i * 4] > 0) || Math.abs(depths[i * 4] - mainDepths[i * 4]) > 1e-5
            const planar = apart(reflected, main, 4, other)
            const surfaces = Array.from({ length: W * H }, (_, i) => i).filter(i => depths[i * 4] > 0).length
            assert.ok(planar.seen > 3000 && planar.seen >= surfaces * 0.95, `${planar.seen} of ${surfaces} pixels show the same surface`)
            assert.ok(planar.share <= 1e-3, `the mirrored view: ${planar.count} of ${planar.seen} pixels`)

            const [S, eye] = [160, [0, 0.8, 2.4]]
            const room = camera => lit(camera, `${FLOOR}, ${yard}`, 0)
            const faces = await cubemap({ backend, size: S, dsl: room(cameraText({ pos: eye, target: [0, 0.8, 0], fov: 90 })), targets: ['scene_lit_color', 'scene_gbuf_depth'] })
            let most = 0
            for (const [k, { forward, up, name }] of CUBE_FACES.entries()) {
                const [view, viewDepths] = await draw(room(cameraText({ pos: eye, target: add(eye, forward), up, fov: 90 })), { width: S, height: S, targets: ['scene_lit_color', 'scene_gbuf_depth'] })
                // A face stands on its head against a view with the same way up.
                const turned = image => image.map((_, i) => image[(S * S - 1 - (i >> 2)) * 4 + i % 4])
                const depths = turned(viewDepths)
                const result = apart(faces[k][0], turned(view), 4, i => Math.abs(faces[k][1][i * 4] - depths[i * 4]) > 1e-5)
                assert.ok(result.seen > S * S * 0.95 && result.share <= 1e-3, `face ${name}: ${result.count} of ${result.seen} pixels`)
                most = Math.max(most, result.share)
            }
            return `: ${planar.count} of ${planar.seen} mirrored pixels and at most ${(100 * most).toFixed(2)}% of a face are more than 4 levels apart`
        })

        await check(`${backend}: a mirror shows the far side of a ceiling dark, inside the square and outside`, async () => {
            // The square holds the plate alone, and leaves out the ceiling. The mirrored view draws both sides of a face.
            const scene = (shadow, dir = [0, -1, 0]) => program(`${cameraText({ pos: [0, 1, 1.25], target: [0, 0, 0], fov: 60 })}, ${lightText(unit(dir), shadow)}, ${
                mesh('plane', 'width: 4, height: 4').replace('roughness: 1', 'roughness: 0.2')}.reflector(), ${mesh('plane', 'width: 40, height: 40, pos: [0, 2, 0]')}`, 'ambient: 0, ssao: 0, reflections: 1, background: [0, 0, 0]')
            const { half } = shadowFits(sceneAt(scene(true)))[0]
            const [plain] = await draw(scene(false), { targets: ['scene_planar_lit'] })
            const [cast, position] = await draw(scene(true), { targets: ['scene_planar_lit', 'scene_planar_gbuf_position_emission'] })
            const seen = { inside: 0, outside: 0 }
            for (let i = 0; i < 320 * 180; i++) {
                if (!(plain[i * 4] > 0.1) || position[i * 4 + 1] < 1.9) continue
                seen[Math.max(Math.abs(position[i * 4]), Math.abs(position[i * 4 + 2])) < half ? 'inside' : 'outside']++
                assert.equal(cast[i * 4], 0, `pixel ${i % 320}, ${Math.floor(i / 320)} at ${position.slice(i * 4, i * 4 + 3)}`)
            }
            assert.ok(seen.inside > 500 && seen.outside > 500, JSON.stringify(seen))
            // Under a low sun a finely divided round mesh keeps a little light on facets that are turned away. A ceiling does not.
            for (const dir of [[-3, -1, 0], [-12, -1, 0]]) {
                const [[lit], [dark]] = [await draw(scene(false, dir), { targets: ['scene_planar_lit'] }), await draw(scene(true, dir), { targets: ['scene_planar_lit'] })]
                assert.ok(lit.filter((v, i) => i % 4 === 0 && v > 0.02).length > 1000 && dark.every((v, i) => i % 4 === 3 || v === 0), `light ${dir}`)
            }
        })

        await check(`${backend}: the probe shows the shadow on the floor`, async () => {
            const [dir, ball] = [sunAt(50, 90), { at: [0, 1, 0], radius: 0.5 }]
            // The ball is metal, so it shows the probe alone. The wall stands beside it.
            const wall = mesh('box', 'id: "wall", size: [6, 3, 0.2], pos: [0, 1.5, 2.2]')
            const chrome = `mesh("sphere", id: "ball", radius: ${ball.radius}, segments: 96, pos: [${ball.at}]).material(solid(color: [1, 1, 1]).pbr(metallic: 1, roughness: 0.05))`
            const view = { pos: [4, 1.6, 0.6], target: ball.at, fov: 22 }
            const scene = program(`${cameraText(view)}, ${lightText(dir, true)}, ${FLOOR}, ${wall}, ${chrome}`, `ambient: 0, ssao: 0, reflections: 1, reflectionProbe: [${ball.at}], background: [0, 0, 0]`)
            const [image] = await draw(scene)
            const tree = sceneAt(program(`${lightText(dir, true)}, ${FLOOR}, ${wall}`))
            const [rays, [fit]] = [new Tracer(sceneTriangles(tree)), shadowFits(tree)]
            const sums = { true: [0, 0], false: [0, 0] }
            for (let i = 0; i < 320 * 180; i++) {
                const { origin, way } = viewRay(view, i % 320, Math.floor(i / 320), 320, 180)
                const to = sub(origin, ball.at)
                const [b, c] = [dot(to, way), dot(to, to) - ball.radius ** 2]
                if (b * b - c <= 0) continue
                const normal = unit(add(to, way, -b - Math.sqrt(b * b - c)))
                const seen = unit(add(way, normal, -2 * dot(way, normal)))
                // Near the middle of the ball the highlight of the light itself stays out.
                const hit = rays.hit(ball.at, seen, { front: true })
                if (hit?.triangle.id !== 'floor' || Math.hypot(...hit.point) > 6 || dot(normal, way) > -0.4) continue
                const wide = [[0.3, 0], [-0.3, 0], [0, 0.3], [0, -0.3]].map(([x, z]) => inShadow(rays, fit, dir, add(hit.point, [x, 0, z]), [0, 1, 0], ({ id }) => id !== 'floor'))
                if (wide.some(answer => answer !== wide[0]) || wide[0] === undefined) continue
                sums[wide[0]][0] += image[i * 4]
                sums[wide[0]][1]++
            }
            const [dark, light] = [sums.true, sums.false].map(([sum, count]) => ({ mean: sum / count, count }))
            assert.ok(dark.count > 100 && light.count > 100, `${dark.count} dark and ${light.count} lit pixels`)
            assert.ok(light.mean > 0.05 && dark.mean < light.mean / 2, `the shadow has ${dark.mean}, the light ${light.mean}`)
            return `: ${dark.mean.toFixed(3)} in the shadow, ${light.mean.toFixed(3)} in the light`
        })

        await check(`${backend}: two lights cast apart, and a light without a shadow passes through`, async () => {
            const lights = [[sunAt(45, 20), '[1, 0, 0]', true], [sunAt(35, 200), '[0, 1, 0]', true], [sunAt(60, 100), '[0, 0, 1]', false]]
                .map(([dir, color, shadow]) => lightText(dir, shadow, `color: ${color}, intensity: 2`))
            const scene = list => program(`${cameraText(EYE)}, ${list.join(', ')}, ${FLOOR}, ${YARD}`)
            const alone = []
            for (const light of lights) alone.push((await draw(scene([light])))[0])
            for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
                const [all] = await draw(scene(order.map(i => lights[i])))
                let most = 0
                for (let i = 0; i < all.length; i++) if (i % 4 < 3) most = Math.max(most, Math.abs(all[i] - alone[i % 4][i]))
                assert.ok(most < 2e-3, `in the order ${order}: ${most}`)
            }
            // Each shadowed light must light some places and leave others, and the third shines into both shadows.
            const open = []
            for (const light of lights.slice(0, 2)) open.push((await draw(scene([light.replace(', shadow: true', '')])))[0])
            const counts = [0, 1].map(k => {
                const count = { lit: 0, covered: 0, blue: 0 }
                for (let i = k; i < alone[k].length; i += 4) {
                    if (!(open[k][i] > 0.05)) continue
                    if (alone[k][i] > open[k][i] * 0.99) count.lit++
                    if (alone[k][i] < open[k][i] * 0.01) { count.covered++; if (alone[2][i - k + 2] > 0.05) count.blue++ }
                }
                return count
            })
            assert.ok(counts.every(({ lit, covered, blue }) => lit > 5000 && covered > 500 && blue > 300), JSON.stringify(counts))
        })

        await check(`${backend}: light that a shadow cuts off does not bounce`, async () => {
            // The sun shines along the floor onto a wall. A screen can stand in its way.
            const scene = (gi, screen) => program(`${cameraText({ pos: [0, 3, 6], target: [0, 0.4, 0], fov: 45 })}, ${lightText([0, 0, -1], true)}, ${gi} ${FLOOR}, ${mesh('box', 'size: [5, 2.5, 0.2], pos: [0, 1.25, -2.1]')}${
                screen ? `, ${mesh('box', 'size: [9, 6, 0.2], pos: [0, 3, 9]')}` : ''}`)
            const bounced = async screen => {
                const [[lit], [plain]] = [await draw(scene('gi(),', screen)), await draw(scene('', screen))]
                // The floor in front of the wall, pixel by pixel.
                return Array.from({ length: 60 }, (_, i) => lit[(78 * 320 + 130 + i) * 4] - plain[(78 * 320 + 130 + i) * 4])
            }
            const [inSun, inShade] = [await bounced(false), await bounced(true)]
            const [open, shaded] = [inSun.reduce((a, b) => a + b) / 60, Math.max(...inShade.map(Math.abs))]
            assert.ok(Math.min(...inSun) > 0.01 && open > 0.02 && shaded < open * 0.02, `${Math.min(...inSun)} to ${Math.max(...inSun)} in the sun, at most ${shaded} in the shadow`)
            return `: ${open.toFixed(4)} in the sun, at most ${shaded.toFixed(5)} in the shadow`
        })

        await check(`${backend}: shadows that stand still keep their place while the map changes its grid`, async () => {
            const floor = size => mesh('plane', `id: "floor", width: ${size}, height: ${size}`)
            const moving = (size, pos) => mesh('box', `id: "moving", size: [${size}], pos: [${pos.map(v => v.toFixed(4))}]`)
            const [slant, low] = [unit([-0.6, -1, -0.35]), unit([-1, -1, 0])]
            // Each scene in small steps of one object. Which of them changes the grid follows from the fit.
            const cases = {
                'a small box moves': [slant, k => `${floor(60)}, ${YARD}, ${moving([0.3, 0.6, 0.3], [2.4 + 0.001 * k, 0.3, 1.6])}`, 900, false],
                'a far box moves': [slant, k => `${floor(400)}, ${YARD}, ${moving([1, 1, 1], [-60 - 0.05 * k, 0.5, -60])}`, 400, false],
                'a box sinks through the floor': [slant, k => `${floor(60)}, ${YARD}, ${moving([0.8, 0.8, 0.8], [2.4, 0.4 - 0.005 * k, 1.8])}`, 300, false],
                'a slab reaches over the edge of a floor': [low, k => `${floor(20)}, ${YARD}, ${moving([12, 0.4, 12], [-16 + 0.001 * (k - 3), 1.5, 0])}`, 12, true],
                'a slab leaves it again': [low, k => `${floor(20)}, ${YARD}, ${moving([12, 0.4, 12], [-16 - 0.001 * (k - 3), 1.5, 0])}`, 12, true]
            }
            const [W, H] = [480, 270]
            const view = { pos: [3.5, 3, 6], target: [0, 0.7, 0], fov: 45 }
            const text = []
            for (const [name, [dir, children, last, jump]] of Object.entries(cases)) {
                const fitOf = k => shadowFits(sceneAt(program(`${lightText(dir, true)}, ${children(k)}`)))[0]
                const start = fitOf(1).texel
                let k = 1
                for (const hop of [243, 81, 27, 9, 3, 1]) while (k + hop <= last && fitOf(k + hop).texel === start) k += hop
                const [one, two] = [fitOf(k), fitOf(k + 1)]
                assert.notEqual(one.texel, two.texel, `${name}: the grid must change`)
                const coarse = one.texel > two.texel ? one : two
                const ratio = coarse.texel / Math.min(one.texel, two.texel)
                assert.ok(jump ? ratio > 4 : Math.abs(ratio - 2 ** (1 / 8)) < 1e-9, `${name}: the texel grows ${ratio} times`)
                const rays = new Tracer(sceneTriangles(sceneAt(program(`${lightText(dir, true)}, ${children(k)}`))))
                const shot = async step => shares(shadow => program(`${cameraText(view)}, ${lightText(dir, shadow)}, ${children(step)}`), { width: W, height: H })
                const [now, next] = [await shot(k), await shot(k + 1)]
                let [changed, most, astray] = [0, 0, 0]
                for (let i = 0; i < W * H; i++) {
                    if (!(now.light(i) > 0.02) || !(next.light(i) > 0.02)) continue
                    const change = Math.abs(now.share(i) - next.share(i))
                    if (!(change > 0.01)) continue
                    const { origin, way } = viewRay(view, i % W, Math.floor(i / W), W, H)
                    const hit = rays.hit(origin, way, { front: true, near: 0.1 })
                    if (!hit || hit.triangle.id === 'moving') continue
                    // Leave out the shadow of the object that moves.
                    if (inShadow(rays, coarse, dir, hit.point, hit.triangle.normal, { only: ({ id }) => id === 'moving' }) !== false) continue
                    changed++
                    most = Math.max(most, change)
                    if (inShadow(rays, coarse, dir, hit.point, hit.triangle.normal, { only: ({ id }) => id !== 'moving' }) !== undefined) astray++
                }
                assert.ok(changed > 0 && astray <= W * H * 1e-5 && (jump || most <= 1 / 3), `${name}: ${changed} pixels change, by at most ${most}, ${astray} of them away from an outline`)
                text.push(`${name} ${changed} (at most ${most.toFixed(2)})`)
            }
            return `: pixels of standing shadows that change by more than 0.01: ${text.join(', ')}`
        })

        const same = (a, b) => a.every((image, k) => image.every((v, i) => Object.is(v, b[k][i])))
        await check(`${backend}: a step of the grid changes nothing inside a shadow`, async () => {
            // A plate lies so close above a floor that it shadows it in part. A box beside it moves by a thousandth of
            // a unit, and the grid of the map steps.
            const most = []
            for (const [dir, gap] of [[unit([-8, -1, 0]), 0.001085], [unit([-1, -1, 0]), 0.00093]]) {
                const children = z => `${mesh('plane', 'width: 20, height: 20')}, ${mesh('plane', `width: 1, height: 1, pos: [0, ${gap}, 0], rot: [180, 0, 0]`)}, ${mesh('box', `size: [0.2, 0.2, 0.2], pos: [0, 0.1, ${z}]`)}`
                const [one, two] = [1.39, 1.391].map(z => shadowFits(sceneAt(program(`${lightText(dir, true)}, ${children(z)}`)))[0].texel)
                assert.ok(Math.abs(two / one - 2 ** (1 / 8)) < 1e-9, `the texel must step: ${one} to ${two}`)
                const shot = z => shares(shadow => program(`${cameraText({ pos: [0, 3, 0], target: [0, 0, 0], up: [0, 0, -1], height: 0.5 })}, ${lightText(dir, shadow)}, ${children(z)}`), { width: 101, height: 101 })
                const [before, after] = [await shot(1.39), await shot(1.391)]
                let [change, middle] = [0, before.share(50 * 101 + 50)]
                for (let i = 0; i < 101 * 101; i++) change = Math.max(change, Math.abs(before.share(i) - after.share(i)))
                assert.ok(middle > 0.05 && middle < 0.995 && change <= 0.05, `the share ${middle} changes by ${change}`)
                most.push(`${middle.toFixed(3)} by ${change.toFixed(4)}`)
            }
            // The same before a facet of a cylinder of three segments, whose shading normal leans 43 degrees off it, and
            // before an inner facet of a ring of seven, where the mesh is hollow.
            const ring = { at: [0.79715372, 0.024, 0.3], normal: [-0.98431783, 0.17640408, 0] }
            const before = {
                'a facet that bulges': [y => `${mesh('cylinder', 'radius: 1, height: 2, segments: 3')}, ${mesh('plane', 'width: 1.5, height: 1.5, pos: [-0.5005, 0, 0], rot: [0, 0, -90]')}, ${mesh('box', `size: [0.2, 0.2, 0.2], pos: [0, ${y}, 0]`)}`,
                    [2.88, 2.881], [1, 0, 0], { pos: [-3, 0, 0.465], target: [0, 0, 0.465], height: 0.05 }, 0.03],
                'a hollow one': [z => `${mesh('torus', 'radius: 1, tube: 0.12, segments: 7, tubeSegments: 16, rot: [0, 25.7142857, 0]')}, ${
                    mesh('plane', `width: 0.02, height: 0.1, pos: [${add(ring.at, ring.normal, 0.0004).map(v => v.toFixed(8))}], rot: [0, 0, 79.839623]`)}, ${mesh('sphere', `radius: 0.1, pos: [0, 0, ${z}]`)}`,
                    [1.499, 1.5], scale(ring.normal, -1), { pos: add(ring.at, ring.normal, 0.0002), target: add(ring.at, ring.normal, -1), height: 0.01, near: 0.0001 }, 0.03]
            }
            for (const [name, [children, places, dir, view, limit]] of Object.entries(before)) {
                const light = shadow => `light(type: "directional", dir: [${dir.map(v => v.toFixed(8))}], intensity: 3${shadow ? ', shadow: true' : ''})`
                const [one, two] = places.map(place => shadowFits(sceneAt(program(`${light(true)}, ${children(place)}`)))[0].texel)
                assert.ok(Math.abs(two / one - 2 ** (1 / 8)) < 1e-9, `${name}: the texel must step: ${one} to ${two}`)
                const shot = place => shares(shadow => program(`${cameraText(view)}, ${light(shadow)}, ${children(place)}`), { width: 101, height: 101 })
                const [now, next] = [await shot(places[0]), await shot(places[1])]
                let [low, high, change] = [1, 0, 0]
                for (let i = 0; i < 101 * 101; i++) {
                    low = Math.min(low, now.share(i))
                    high = Math.max(high, now.share(i))
                    change = Math.max(change, Math.abs(now.share(i) - next.share(i)))
                }
                assert.ok(low > 0.1 && high < 0.9 && high - low <= limit && change <= limit, `before ${name}: the share ${low} to ${high} changes by ${change}`)
                most.push(`before ${name} ${low.toFixed(3)} to ${high.toFixed(3)} by ${change.toFixed(4)}`)
            }
            return `: a share of ${most.join(', ')}`
        })

        await check(`${backend}: a host turns shadows on and off while a scene runs`, async () => {
            const targets = ['screen', 'scene_lit_color', 'scene_gbuf_depth']
            const dirs = [sunAt(40, 30), sunAt(35, 200), sunAt(60, 120)]
            const scene = on => program(`${cameraText(EYE)}, ${dirs.map((dir, k) => lightText(dir, on.includes(k), 'intensity: 1')).join(', ')}, ${FLOOR}, ${YARD}`)
            const written = new Map()
            for (const on of [[], [0], [1], [0, 1], [0, 2]]) {
                await release()
                written.set(on.join(), await draw(scene(on), { targets }))
            }
            await release()
            // When three lights ask, the first two get a map.
            for (const [on, as] of [[[], []], [[0], [0]], [[], []], [[0, 1], [0, 1]], [[1], [1]], [[0, 1, 2], [0, 1]], [[0, 2], [0, 2]], [[], []]]) {
                assert.ok(same(await draw(scene([]), { targets, shadows: on }), written.get(as.join())), `shadows written to the lights ${on}`)
            }
        })

        await check(`${backend}: a frame depends on no earlier one`, async () => {
            const targets = ['screen', 'scene_lit_color']
            const fresh = async (dsl, options) => {
                await release()
                return draw(dsl, { targets, ...options })
            }
            const view = `${cameraText(EYE)}, `
            const sun = (shadow, rest) => lightText(sunAt(40, 30), shadow, rest)
            const second = lightText(sunAt(35, 200), true)
            const scenes = {
                casters: program(`${view}${sun(true)}, ${FLOOR}, ${YARD}`),
                'no caster': program(`${view}${sun(true)}, ${FLOOR}`),
                'no intensity': program(`${view}${sun(true, 'intensity: 0')}, ${FLOOR}, ${YARD}`),
                'no shadow': program(`${view}${sun(false)}, ${FLOOR}, ${YARD}`),
                'two shadows': program(`${view}${sun(true)}, ${second}, ${FLOOR}, ${YARD}`),
                'the second alone': program(`${view}${sun(false)}, ${second}, ${FLOOR}, ${YARD}`),
                'with gi()': program(`${view}${sun(true)}, gi(), ${FLOOR}, ${YARD}`),
                'gi() without a shadow': program(`${view}${sun(false)}, gi(), ${FLOOR}, ${YARD}`),
                // The second light takes the first map.
                'the first without intensity': program(`${view}${sun(true, 'intensity: 0')}, ${second}, ${FLOOR}, ${YARD}`)
            }
            const expected = {}
            for (const [name, dsl] of Object.entries(scenes)) expected[name] = await fresh(dsl)
            await release()
            const names = Object.keys(scenes)
            for (const k of [0, 1, 0, 2, 0, 3, 0, 4, 5, 4, 8, 4, 0, 6, 7, 6, 3, 7, 1, 6, 8, 0]) {
                assert.ok(same(await draw(scenes[names[k]], { targets }), expected[names[k]]), names[k])
            }
            // A slab moves over the edge of the floor, and a ball flies away: the map jumps, and steps.
            const moving = program(`${cameraText({ pos: [3.5, 3, 6], target: [0, 0.7, 0], fov: 45 })}, ${lightText([-0.6, -0.8, 0], true)}, ${mesh('plane', 'width: 20, height: 20')}, ${YARD}, ${
                mesh('box', 'size: [12, 0.4, 12], pos: [map(time, to: [-18, -14]), 1.5, 0]')}, ${mesh('sphere', 'radius: 0.2, pos: [map(time, to: [0, 9]), 2, 1]')}`)
            // A plate so close above a floor that it shadows it in part, while a box beside it takes the map over a step.
            const close = program(`${cameraText({ pos: [0, 3, 0], target: [0, 0, 0], up: [0, 0, -1], height: 0.5 })}, ${lightText(unit([-8, -1, 0]), true)}, ${mesh('plane', 'width: 20, height: 20')}, ${
                mesh('plane', 'width: 1, height: 1, pos: [0, 0.001085, 0], rot: [180, 0, 0]')}, ${mesh('box', 'size: [0.2, 0.2, 0.2], pos: [0, 0.1, map(time, to: [1.35, 1.43])]')}`)
            const digests = async (dsl, phase) => {
                const found = await render({ backend, width: 320, height: 180, dsl, times: [phase], targets: ['digest:screen', 'digest:scene_lit_color', 'digest:scene_shadow_map_0'] })
                assert.ok(found.every(digest => /^[0-9a-f]{64}$/.test(digest)), String(found))
                return found.join()
            }
            // The same before a facet of a coarse round mesh.
            const facet = program(`${cameraText({ pos: [-3, 0, 0.465], target: [0, 0, 0.465], height: 0.05 })}, ${lightText([1, 0, 0], true)}, ${mesh('cylinder', 'radius: 1, height: 2, segments: 3')}, ${
                mesh('plane', 'width: 1.5, height: 1.5, pos: [-0.5005, 0, 0], rot: [0, 0, -90]')}, ${mesh('box', 'size: [0.2, 0.2, 0.2], pos: [0, map(time, to: [2.86, 2.9]), 0]')}`)
            for (const [dsl, phases, least] of [[moving, [0, 0.2, 0.45, 0.499, 0.501, 0.55, 0.8, 0.95], 4], [close, [0.2, 0.499, 0.501, 0.51, 0.52, 0.8], 1.09], [facet, [0.1, 0.3, 0.45, 0.55, 0.7, 0.9], 1.09]]) {
                const frames = new Map()
                for (const phase of phases) {
                    await release()
                    frames.set(phase, await digests(dsl, phase))
                }
                assert.equal(new Set(frames.values()).size, phases.length, 'every phase must have a picture of its own')
                const texels = phases.map(phase => shadowFits(sceneAt(dsl, phase))[0].texel)
                assert.ok(Math.max(...texels) > least * Math.min(...texels), `the map must change (${texels})`)
                for (const k of [3, 5, 0, 4, 1, 2, 5, 4, 3]) assert.equal(await digests(dsl, phases[k]), frames.get(phases[k]), `phase ${phases[k]}`)
            }
        })

        await check(`${backend}: a picture with a probe repeats after the same frames, with shadows and without`, async () => {
            const fresh = async (dsl, times) => {
                await release()
                return (await draw(dsl, { times }))[0]
            }
            const chrome = 'mesh("sphere", radius: 0.5, segments: 48, pos: [0, 1, 0]).material(solid(color: [1, 1, 1]).pbr(metallic: 1, roughness: 0.05))'
            for (const shadow of [true, false]) {
                const scene = program(`${cameraText({ pos: [3, 2, 3], target: [0, 0.8, 0], fov: 40 })}, ${lightText(sunAt(50, 90), shadow)}, ${FLOOR}, ${chrome}, ${mesh('box', 'size: [0.8, 0.8, 0.8], pos: [map(time, to: [-2, 2]), 0.4, 1.6]')}`,
                    'ambient: 0.05, ssao: 0, reflections: 1, reflectionProbe: [0, 1, 0], background: [0.1, 0.1, 0.1]')
                const [once, again] = [await fresh(scene, [0, 0.1, 0.3, 0.2, 0.9, 0.6, 0.7, 0.5]), await fresh(scene, [0, 0.1, 0.3, 0.2, 0.9, 0.6, 0.7, 0.5])]
                assert.ok(once.every((v, i) => Object.is(v, again[i])), `the same frames, shadow: ${shadow}`)
                const other = await fresh(scene, [0.5])
                assert.ok(once.some((v, i) => v !== other[i]), `another history must show in the probe, shadow: ${shadow}`)
            }
        })

        await check(`${backend}: a refused program leaves a renderer that draws the next one`, async () => {
            // The next program is another one than the last that drew, so its picture cannot be left from before.
            const [good, next] = [YARD, mesh('box', 'pos: [0.4, 0.5, 0.3], rot: [0, 15, 0]')].map(children => program(`${cameraText(EYE)}, ${lightText(sunAt(40, 30), true)}, ${FLOOR}, ${children}`))
            const [wanted] = await draw(next)
            await release()
            const [before] = await draw(good)
            assert.ok(before.some((v, i) => v !== wanted[i]))
            for (const [children, message] of [
                ['light(shadow: true), light(shadow: true), light(shadow: true), mesh("box")', /At most 2 lights of a scene can cast shadows/],
                ['light(type: "point", shadow: true), mesh("box")', /Unknown keyword 'shadow'/],
                ['light(shadow: 1), mesh("box")', /shadow must be true or false/]
            ]) {
                await assert.rejects(draw(program(children)), message)
                const [after] = await draw(next)
                assert.ok(after.every((v, i) => v === wanted[i]), children)
                await draw(good)
            }
        })

        await check(`${backend}: the fixtures draw without a warning`, async () => {
            const folder = new URL('./fixtures/scene-composition/', import.meta.url)
            // Each picture with its shadows and without them.
            const both = async (name, dsl, options) => {
                const images = []
                for (const text of [dsl, dsl.replace(/,\s*shadow: true/g, '')]) images.push((await draw(text, { targets: ['screen'], ...options }))[0])
                assert.ok(new Set(images[0]).size > 50 && images[0].some((v, i) => v !== images[1][i]), name)
                shown.set(name, [...(shown.get(name) ?? []), images])
            }
            for (const file of ['shadow-sun', 'shadow-lights', 'shadow-views', 'shadow-volume', 'shadow-bound']) {
                await both(file, fs.readFileSync(new URL(`${file}.dsl`, folder), 'utf8'), { effects: ['synth3d/noise3d'], times: [0.3], width: 640, height: 360 })
            }
            // The size of the main view is that of the map, which shares its depth buffer on WebGPU. It
            // shows the floor alone, because in so large a frame some edge meets the middle of a pixel.
            await both('a frame of 2048 by 2048', program(`${cameraText({ pos: [-2, 3, -1], target: [-2, 0, -1], up: [0, 0, -1], height: 1, near: 1, far: 4 })}, ${lightText(sunAt(40, 30), true)}, ${lightText(sunAt(35, 200), true)}, ${FLOOR}, ${YARD}`, 'ambient: 0.1, ssao: 0, reflections: 0, background: [0.1, 0.2, 0.3]'), { width: 2048, height: 2048 })
        })
    }

    if (BACKENDS.length === 2) {
        for (const [name, [[a, plainA], [b, plainB]]] of shown) {
            await check(`the backends agree on ${name}`, async () => {
                assert.ok([a, b, plainA, plainB].every(image => image.length === a.length))
                const apart = (one, other) => {
                    let [most, over] = [0, 0]
                    for (let i = 0; i < one.length; i += 4) {
                        const levels = Math.max(...[0, 1, 2, 3].map(k => Math.abs(Math.round(one[i + k] * 255) - Math.round(other[i + k] * 255))))
                        most = Math.max(most, levels)
                        if (levels > 1) over++
                    }
                    return { most, over }
                }
                const [cast, plain] = [apart(a, b), apart(plainA, plainB)]
                const text = `${cast.over} pixels are more than a level apart, at most ${cast.most}, and without shadows ${plain.over}, at most ${plain.most}`
                assert.ok(Math.max(cast.most, plain.most) <= 6 && Math.max(cast.over, plain.over) <= a.length / 4 * 1e-4, text)
                return `: ${text}`
            })
        }
    }
    await check('no warnings', () => { assert.deepEqual([...new Set(problems)].filter(text => !/shadow must be|At most 2 lights|Unknown keyword 'shadow'/.test(text)), []) })
})
console.log(failures === 0 ? 'All shadow render tests passed' : `${failures} failed`)
process.exitCode = failures === 0 ? 0 : 1
