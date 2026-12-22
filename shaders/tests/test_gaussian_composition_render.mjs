import assert from 'node:assert/strict'
import test from 'node:test'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { camera, drawOrder, raster, sample } from './helpers/gaussian-oracle.mjs'

const black = [0, 0, 0, 1]
const clear = [0, 0, 0, 0]
const nearFloor = Math.fround(1e-6)
const center = order => sample(order, 100, 100)
const over = (top, bottom) => bottom.map((channel, i) => top[i] + (1 - top[3]) * channel)

function splat(owner, birth, z, rgb) {
    return {
        id: [0, owner, 0, birth], center: [0, 0, z], color: [...rgb, 0.5],
        rotation: [0, 0, 0, 1], scale: [0.04, 0.02, 0.01],
    }
}

const a = [splat(0, 0, -4, [1, 0, 0]), splat(0, 1, -2, [0, 0, 1])]
const b = [splat(1, 0, -3, [0, 1, 0]), splat(1, 1, -1, [1, 1, 1])]
const submissions = [[a, b], [b, a]]
const views = [
    {
        view: camera,
        order: [a[0], b[0], a[1], b[1]],
        sky: [0.5625, 0.625, 0.75, 1],
        wall: [0.5, 0.5, 0.75, 1],
        combined: [153, 170, 204, 239],
        separate: [[153, 204, 170, 239], [102, 51, 170, 239]],
    },
    {
        view: { ...camera, pos: [0, 0, -5], target: [0, 0, -4] },
        order: [b[1], a[1], b[0], a[0]],
        sky: [0.5625, 0.3125, 0.1875, 1],
        wall: [0.5, 0.25, 0, 1],
        combined: [153, 85, 51, 239],
        separate: [[102, 204, 85, 239], [153, 51, 85, 239]],
    },
]

// Perspective center-ray mesh depth, independently of the splat projection.
// The opaque buffer reserves zero for sky, including a clipped wall.
function wallDepth(distance, { near, far }) {
    if (distance == null || distance < near || distance > far) return 0
    const depth = far * (distance - near) / (distance * (far - near))
    return Math.max(nearFloor, Math.fround(depth))
}

function visibleAt(point, depth) {
    return depth === 0 || Math.max(nearFloor, point.depth) < Math.max(nearFloor, depth)
}

// The byte comparison is a negative control for drawing whole objects in
// submission order. The scene checks below stay in premultiplied linear light.
function straightBytes(pixel) {
    const alpha = pixel[3]
    return pixel.map((v, i) => Math.round(255 * (i === 3 ? alpha : v / alpha)))
}

function halfOpacityLayer([r, g, b, a], encoding) {
    if (a === 0) return clear
    const alpha = 0.5 * a / 255
    const rgb = [r, g, b].map(c => {
        const s = encoding === 'straight' ? c / 255 : c / a
        const linear = s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
        return alpha * linear
    })
    return [...rgb, alpha]
}

for (const backend of ['webgl2', 'webgpu']) {
    for (const fixture of views) {
        const { view, order, sky, wall } = fixture
        const options = { backend, view, projection: 'perspective' }
        const label = `oracle ${backend} camera Z=${view.pos[2]}`

        test(`${label} interleaved`, () => {
            for (const [i, owners] of submissions.entries()) {
                const merged = drawOrder(owners.flat(), options)
                assert.deepEqual(merged.map(p => p.id), order.map(p => p.id))
                assert.deepEqual(merged.map(p => p.distance), [4, 3, 2, 1])
                assert.deepEqual(straightBytes(center(merged)), fixture.combined)
                const separate = owners.reduce((dst, points) => over(center(drawOrder(points, options)), dst), clear)
                assert.deepEqual(straightBytes(separate), fixture.separate[i])
                assert.notDeepEqual(straightBytes(separate), fixture.combined)
            }
        })

        test(`${label} opaque-tie`, () => {
            for (const owners of submissions) {
                const merged = drawOrder(owners.flat(), options)
                assert.deepEqual(merged.map(p => p.depth), [0.84375, 0.75, 0.5625, 0])
                for (const [distance, depth, expected, alpha] of [
                    [null, 0, sky, 0.9375],
                    [0.875, 0, sky, 0.9375],
                    [3, 0.75, wall, 0.75],
                    [1, nearFloor, black, 0],
                ]) {
                    const opaque = wallDepth(distance, view)
                    assert.equal(opaque, depth)
                    const visible = merged.filter(point => visibleAt(point, opaque))
                    const scene = visible.reduce((dst, p) => over(center([p]), dst), black)
                    assert.deepEqual(scene, expected)
                    const isolated = center(visible)
                    assert.equal(isolated[3], alpha)
                    assert.deepEqual(over(isolated, black), scene)
                }
            }
        })

        test(`${label} layer-order`, () => {
            const merged = drawOrder([...a, ...b], options)
            const scene = over(center(merged), black)
            const land = halfOpacityLayer([0, 255, 0, 255], 'premultiplied')
            const particles = halfOpacityLayer([0, 0, 255, 255], 'straight')
            const [red, green, blue] = sky.map(c => c / 4)
            assert.deepEqual(over(particles, over(land, scene)), [red, green + 0.25, blue + 0.5, 1])
            assert.deepEqual(over(land, over(particles, scene)), [red, green + 0.5, blue + 0.25, 1])
            const emptyLand = halfOpacityLayer(clear, 'premultiplied')
            const emptyParticles = halfOpacityLayer(clear, 'straight')
            for (const x of [0, raster.width - 1]) {
                for (const y of [0, raster.height - 1]) {
                    const corner = over(sample(merged, x, y), black)
                    assert.deepEqual(corner, black)
                    assert.deepEqual(over(emptyLand, over(emptyParticles, corner)), corner)
                    assert.deepEqual(over(emptyParticles, over(emptyLand, corner)), corner)
                }
            }
            // Even a nontransparent underlay everywhere must be hidden by scene last.
            const under = over(particles, land)
            for (let y = 0; y < raster.height; y++) {
                for (let x = 0; x < raster.width; x++) {
                    const pixel = over(sample(merged, x, y), black)
                    assert.deepEqual(over(pixel, under), pixel)
                }
            }
        })
    }
}

test('scene composition on WebGL2 and WebGPU', async t => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
    process.env.SHADE_PROJECT_ROOT = root
    const effectsDir = process.env.SHADE_EFFECTS_DIR
    if (!effectsDir) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')
    const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')
    const url = await acquireServer(0, root, effectsDir)
    let browser
    const captures = []
    try {
        browser = await launchShaderTestBrowser()
        for (const backend of ['webgl2', 'webgpu']) {
            await t.test(backend, async () => {
                const page = await browser.newPage()
                const errors = []
                page.on('pageerror', error => errors.push(error.message))
                page.on('console', message => {
                    if (message.type() === 'error' || /GPUValidationError|INVALID_OPERATION/.test(message.text())) {
                        errors.push(message.text())
                    }
                })
                try {
                    await page.goto(`${url}/shaders/tests/blank.html`)
                    const result = await page.evaluate(async ({ backend, points, cameras }) => {
                        const { runComposition } = await import('./helpers/gaussian-composition.mjs')
                        return runComposition(backend, points, cameras)
                    }, { backend, points: [a, b], cameras: views.map(v => v.view) })
                    assert.deepEqual(errors, [])
                    assert.equal(result.memory.survivors, 0)
                    for (const { view, sky, wall } of views) {
                        const ordered = drawOrder([...a, ...b], { backend, view, projection: 'perspective' })
                        for (const [distance, expected, alpha] of [
                            [null, sky, 0.9375], [0.875, sky, 0.9375], [3, wall, 0.75], [1, black, 0],
                        ]) {
                            const cases = result.cases.filter(r => r.z === view.pos[2] && r.distance === distance)
                            assert.equal(cases.length, 2)
                            for (const output of cases) {
                                assert.equal(output.depth, wallDepth(distance, view))
                                assert.deepEqual(output.lit, expected)
                                const visible = ordered.filter(p => visibleAt(p, output.depth))
                                assert.deepEqual(output.isolated, center(visible))
                                assert.equal(output.isolated[3], alpha)
                                assert.deepEqual(over(output.isolated, black), output.lit)
                            }
                        }
                    }
                    const { scene, layers } = result
                    assert.deepEqual(scene, views[0].sky)
                    assert.deepEqual(layers.land, [0, 255, 0, 255])
                    assert.deepEqual(layers.points, [0, 0, 255, 255])
                    const land = halfOpacityLayer(layers.land, 'premultiplied')
                    const points = halfOpacityLayer(layers.points, 'straight')
                    const [red, green, blue] = scene.map(c => c / 4)
                    assert.deepEqual(over(points, over(land, scene)), [red, green + 0.25, blue + 0.5, 1])
                    assert.deepEqual(over(land, over(points, scene)), [red, green + 0.5, blue + 0.25, 1])
                    assert.deepEqual(over(scene, over(land, points)), scene)
                    captures.push({ scene, layers, cases: result.cases })
                    console.log(backend, result.memory, result.layers)
                } finally { await page.close() }
            })
        }
        assert.equal(captures.length, 2)
        assert.deepEqual(captures[0], captures[1])
    } finally {
        await browser?.close()
        await releaseServer()
    }
})
