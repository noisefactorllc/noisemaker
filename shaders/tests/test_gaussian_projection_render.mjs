import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { camera, drawOrder, project, raster, rotationRows, sample } from './helpers/gaussian-oracle.mjs'

const backends = ['webgl2', 'webgpu']
const projections = ['perspective', 'orthographic']
const analytic = { width: 200, height: 200 }
const coverageTolerance = 1e-5
const axis = {
    center: [0, 0, -2], scale: [0.04, 0.02, 0.01],
    rotation: [0, 0, Math.SQRT1_2, Math.SQRT1_2],
    color: [1, 0.5, 0.25, 0.5], id: [0, 0, 0, 0],
}
const at = (distance, point = axis) => ({ ...point, center: [0, 0, -distance] })
const offAxis = { ...axis, center: [1, 0.5, -2] }
const tilted = { ...axis, rotation: [0, 0, Math.sin(Math.PI / 8), Math.cos(Math.PI / 8)] }
const [w, x, y, z] = [4, 1, 2, 3]
const asymmetric = { ...axis, rotation: [x, y, z, w].map(v => v / Math.sqrt(30)) }
const stretched = [2, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
const rolled = { ...camera, up: [1, 0, 0] }
const fringe = { ...axis, center: [2.02, 0, -2] }
const outlier = { ...axis, center: [50, 0, -1.01], scale: [0.04, 0.02, 0.5] }
const belowFloor = [
    { ...axis, scale: [0.00001, 0.00001, 0.01] },  // maximum variance
    { ...axis, scale: [0.04, 0.00004, 0.01] },    // normalized determinant
    { ...axis, scale: [0.000025, 0.000025, 0.01] }, // smaller eigenvalue bound
]
const clip = [0.99, 1, 1.01, 8.99, 9, 9.01].map(d => at(d))
const red = { ...axis, color: [1, 0, 0, 0.5], id: [1, 0, 1, 0] }
const blue = { ...axis, color: [0, 0, 1, 0.5], id: [1, 0, 1, 1] }
const overlap = [
    [at(4, blue), red],
    [{ ...red, id: [0, 65535, 16777215, 16777215] }, blue],
    [{ ...red, id: [65535, 65534, 1, 2] }, { ...blue, id: [65535, 65535, 0, 0] }],
    [{ ...red, id: [1, 0, 0, 16777215] }, blue],
    [red, blue],
]

function close(actual, expected, epsilon = 1e-12) {
    assert.ok(Math.abs(actual - expected) <= epsilon, `${actual} != ${expected} (limit ${epsilon})`)
}

function values(actual, expected) {
    for (const [key, value] of Object.entries(expected)) close(actual[key], value)
}

for (const backend of backends) {
    for (const projection of projections) {
        const options = { backend, projection }
        const perspective = projection === 'perspective'
        const label = `oracle ${backend} ${projection}`
        const alpha = (point, dx, dy) => sample([point], 100 + dx, 100 - dy)[3]

        test(`${label} axis`, () => {
            const depths = perspective ? [0, 0.5625, 0.75, 0.84375, 1] : [0, 0.125, 0.25, 0.375, 1]
            for (const [i, d] of [1, 2, 3, 4, 9].entries()) {
                close(project(at(d), { ...options, size: analytic }).depth, depths[i])
            }
            const shifted = project(offAxis, { ...options, size: analytic })
            values(shifted, { x: 150, y: 125 })
            values(shifted, perspective ? { xx: 1.0625, xy: 0.03125, yy: 4.015625 } : { xx: 1, xy: 0, yy: 4 })
            const p = project(axis, options)
            values(p, { x: 100.5, y: 100.5, xx: 1.005 ** 2, xy: 0, yy: 2.01 ** 2 })
            assert.deepEqual(sample([p], 100, 100), [0.5, 0.25, 0.125, 0.5])
            for (const [u, v, expected] of [[1, 0, 0.30477409], [0, 2, 0.30477409], [3, 0, 0.00580821]]) {
                const actual = alpha(p, u, v)
                close(actual, 0.5 * Math.exp(-0.5 * ((u / 1.005) ** 2 + (v / 2.01) ** 2)))
                close(actual, expected, coverageTolerance)
            }
            assert.equal(alpha(p, 4, 0), 0)
            const edge = project({ ...axis, rotation: [0, 0, 0, 1], scale: [4 / 201, 8 / 201, 0.01] }, options)
            close(edge.radiusSquared(3, 0), 9)
            close(alpha(edge, 3, 0), 0.5 * Math.exp(-4.5))
            const far = project(at(4), options)
            close(Math.sqrt(far.xx), perspective ? 0.5025 : 1.005)
            close(Math.sqrt(far.yy), perspective ? 1.005 : 2.01)
        })

        test(`${label} tilted`, () => {
            const rows = rotationRows(asymmetric.rotation)
            const exact = [[4, -20, 22], [28, 10, 4], [-10, 20, 20]]
            rows.forEach((row, i) => row.forEach((n, j) => close(n, exact[i][j] / 30)))
            const rotated = project(asymmetric, { ...options, size: analytic })
            values(rotated, { xx: 585 / 900, xy: 270 / 900, yy: 3240 / 900 })
            const p = project(tilted, options)
            assert.ok(alpha(p, 1, 1) > alpha(p, 1, -1))
            const parent = project(tilted, { ...options, localTransform: stretched })
            values(parent, { xx: p.xx * 4, xy: p.xy, yy: p.yy / 4 })
            const roll = project(tilted, { ...options, view: rolled, localTransform: stretched })
            values(roll, { xx: parent.yy, xy: -parent.xy, yy: parent.xx })
            const moved = { ...tilted, center: offAxis.center }
            const translated = project(moved, options)
            values(translated, { x: 150.75, y: 125.625 })
            assert.ok(sample([translated], 150, 75)[3] > 0.45)
            assert.equal(sample([translated], 150, 125)[3], 0)
            assert.deepEqual(moved.scale, axis.scale)
            assert.deepEqual(moved.rotation, [0, 0, Math.sin(Math.PI / 8), Math.cos(Math.PI / 8)])
            const extra = perspective ? (0.5025 / 4) ** 2 : 0
            values(translated, { xx: p.xx + 4 * extra, xy: p.xy + 2 * extra, yy: p.yy + extra })
        })

        test(`${label} fringe`, () => {
            const p = project(fringe, options)
            const variance = 1.005 ** 2 + (perspective ? (1.01 * 0.5025) ** 2 : 0)
            close(alpha(p, 100, 0), 0.5 * Math.exp(-0.5 * 1.505 ** 2 / variance))
            close(alpha(p, 100, 0), perspective ? 0.20462565 : 0.16293255, coverageTolerance)
            for (const [u, v] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
                assert.ok(project({ ...axis, center: [u * 2.02, v * 2.02, -2] }, options))
                assert.equal(project({ ...outlier, center: [u * 50, v * 50, -1.01] }, options), null)
            }
            for (const point of belowFloor) assert.equal(project(point, options), null)
            assert.ok(project({ ...axis, scale: [0.00003, 0.00003, 0.01] }, options))
            for (const key of ['center', 'scale', 'rotation', 'color']) {
                const invalid = { ...axis, [key]: [NaN, ...axis[key].slice(1)] }
                assert.equal(project(invalid, options), null)
            }
        })

        test(`${label} clip`, () => {
            const coverage = clip.map(point => sample(drawOrder([point], options), 100, 100)[3])
            assert.deepEqual(coverage, [0, 0.5, 0.5, 0.5, 0.5, 0])
            for (const pair of overlap) {
                for (const points of [pair, pair.toReversed()]) {
                    const order = drawOrder(points, options)
                    assert.deepEqual(order.map(p => p.id), pair.map(p => p.id))
                    assert.deepEqual(sample(order, 100, 100), pair[0].center[2] === -4
                        ? [0.5, 0, 0.25, 0.75] : [0.25, 0, 0.5, 0.75])
                }
            }
        })
    }
}

function fixtures() {
    const cases = []
    for (const projection of projections) {
        function add(name, points, options = {}) {
            cases.push({ name: `${projection} ${name}`, projection, view: camera, points, size: raster, ...options })
        }
        add('axis', [axis])
        add('axis borrowed', [axis], { borrowed: true })
        add('axis far', [at(4)])
        add('axis off-center', [offAxis], { size: analytic })
        add('tilted', [tilted])
        add('tilted asymmetric', [asymmetric])
        add('tilted parent', [tilted], { localTransform: stretched })
        add('tilted roll', [tilted], { localTransform: stretched, view: rolled })
        add('tilted translation', [tilted], { translation: [1, 0.5, 0] })
        add('fringe', [fringe])
        for (const [u, v] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            add(`fringe outlier ${u},${v}`, [{ ...outlier, center: [50 * u, 50 * v, -1.01] }])
        }
        add('fringe nonfinite center', [{ ...axis, center: [Infinity, 0, -2] }])
        add('fringe nonfinite rotation', [{ ...axis, rotation: [NaN, 0, 0, 1] }])
        add('fringe nonfinite color', [{ ...axis, color: [0, NaN, 0, 0.5] }])
        belowFloor.forEach((point, i) => add(`fringe floor ${i}`, [point]))
        add('fringe above floor', [{ ...axis, scale: [0.00003, 0.00003, 0.01] }])
        for (const point of clip) add(`clip ${-point.center[2]}`, [point])
        overlap.forEach((pair, i) => {
            add(`clip order ${i}`, pair)
            add(`clip reverse ${i}`, pair.toReversed())
        })
        const mixed = [
            blue, { ...red, center: [0.01, 0, -2] }, at(3),
            { ...clip[0], id: [1, 0, 1, 2] }, { ...at(1), id: [1, 0, 1, 3] },
        ]
        add('clip sparse merge', mixed)
        add('clip sparse reverse', mixed.toReversed())
    }
    return cases
}

function comparePixels(actual, expected) {
    assert.equal(actual.length, expected.length, 'nonzero pixel count')
    let error = 0
    for (let i = 0; i < expected.length; i++) {
        const pixel = actual[i]
        for (let j = 0; j < 6; j++) {
            const value = expected[i][j]
            if (j < 2 || value === 0) assert.equal(pixel[j], value, `pixel ${i}, channel ${j}`)
            else error = Math.max(error, Math.abs(pixel[j] - value))
        }
    }
    assert.ok(error <= coverageTolerance, `maximum absolute error ${error}`)
    return error
}

function compareOracle(fixture, backend, image) {
    const { size, points } = fixture
    const moved = fixture.translation
        ? points.map(p => ({ ...p, center: p.center.map((v, i) => v + fixture.translation[i]) }))
        : points
    const order = drawOrder(moved, { ...fixture, backend })
    assert.deepEqual(image.projected.map(p => p.id), order.map(p => p.id))
    for (const [i, p] of order.entries()) {
        const { center, conic } = image.projected[i]
        const m = Math.max(p.xx, p.yy)
        const d = (p.xx * p.yy - p.xy * p.xy) / (m * m)
        const inverse = [p.yy / m / d, -p.xy / m / d, p.xx / m / d, m]
        for (const [j, value] of [p.x, p.y, p.depth, p.distance].entries()) {
            close(center[j], value, coverageTolerance)
            close(conic[j], inverse[j], coverageTolerance)
        }
    }
    const expected = []
    for (let row = 0; row < size.height; row++) {
        for (let x = 0; x < size.width; x++) {
            const rgba = sample(order, x, row, size)
            if (rgba[3] !== 0) expected.push([x, row, ...rgba])
        }
    }
    return comparePixels(image.pixels, expected)
}

test('Gaussian projection, ordering and bounded residency on WebGL2 and WebGPU', async () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
    process.env.SHADE_PROJECT_ROOT = root
    const effectsDir = process.env.SHADE_EFFECTS_DIR
    if (!effectsDir) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')
    const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')
    const url = await acquireServer(0, root, effectsDir)
    const cases = fixtures()
    let browser
    try {
        browser = await launchShaderTestBrowser()
        const results = []
        const failures = []
        for (const backend of backends) {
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
                const result = await page.evaluate(async ({ backend, cases }) => {
                    const { runGaussianFixtures } = await import('./helpers/gaussian-render.mjs')
                    return runGaussianFixtures(backend, cases)
                }, { backend, cases })
                assert.equal(result.realized, backend)
                assert.equal(result.images.length, cases.length)
                assert.equal(result.survivors, 0)
                let maxError = 0
                for (const [i, fixture] of cases.entries()) {
                    try {
                        maxError = Math.max(maxError, compareOracle(fixture, backend, result.images[i]))
                    } catch (error) {
                        error.message = `${backend} ${fixture.name}: ${error.message}`
                        throw error
                    }
                }
                console.log(backend, { maxError, ...result.residency, survivors: result.survivors })
                results.push(result.images)
            } catch (error) {
                errors.push(error.stack)
            } finally {
                await page.close()
            }
            if (errors.length) failures.push(`${backend}: ${errors.join('\n')}`)
        }
        assert.equal(failures.length, 0, failures.join('\n'))
        for (const [i, left] of results[0].entries()) {
            const right = results[1][i]
            assert.deepEqual(left.projected.map(p => p.id), right.projected.map(p => p.id))
            comparePixels(left.pixels, right.pixels)
        }
    } finally {
        if (browser) await browser.close()
        await releaseServer()
    }
})
