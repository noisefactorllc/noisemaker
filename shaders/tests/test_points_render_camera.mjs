// The particle renderers on the program camera: rotation, translation and
// zoom place the content, and the program's camera views it.
//
// The perspective cases are the views that 1.x's camera controls gave, with
// the values converted to the 2.x inputs (rotation in degrees, translation in
// world units, 1.x's units over 40, and the fixed 1.x camera written as
// camera(pos: [0, 0, 2], fov: …)). The projected pixels are 1.x's, which were
// derived by hand for the camera at Z=80. The orthographic cases are derived
// from the orthographic view: aspect-correct, the camera's height.
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const captures = new Map()
const width = 160, height = 144
const aspect = width / height
process.env.SHADE_PROJECT_ROOT = root
const effectsDir = process.env.SHADE_EFFECTS_DIR
if (!effectsDir) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')
const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')
const baseUrl = await acquireServer(0, root, effectsDir)
const browser = await launchShaderTestBrowser()

function occupied(pixels) {
    const positions = []
    for (let i = 3; i < pixels.length; i += 4) {
        if (pixels[i]) positions.push([(i >> 2) % width, Math.floor((i >> 2) / width)])
    }
    return positions
}

// The pixel, from the top left, at a point of the full image's normalized
// device coordinates. Each expected position here keeps at least 1/16 pixel
// from a pixel edge, where rasterizers break ties differently.
function pixelAt(ndc) {
    const x = (ndc[0] + 1) / 2 * width
    const y = (1 - (ndc[1] + 1) / 2) * height
    for (const value of [x, y]) {
        const fraction = value - Math.floor(value)
        assert.ok(fraction > 1 / 16 && fraction < 15 / 16, `expected position ${value} is too close to a pixel edge`)
    }
    return [Math.floor(x), Math.floor(y)]
}

const vec = (v) => `[${v.join(', ')}]`
const degrees = (radians) => radians * 180 / Math.PI

try {
    for (const backend of ['webgl2', 'webgpu']) {
        const page = await browser.newPage({ viewport: { width, height } })
        const errors = []
        page.on('pageerror', error => errors.push(error.message))
        page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
        await page.goto(`${baseUrl}/shaders/tests/blank.html`)
        await page.setContent(`<canvas width="${width}" height="${height}"></canvas>`)
        await page.evaluate(async ({ baseUrl, backend, width, height }) => {
            const { CanvasRenderer } = await import(`${baseUrl}/shaders/src/renderer/canvas.js`)
            window.pointsCamera = new CanvasRenderer({ canvas: document.querySelector('canvas'), width, height,
                basePath: baseUrl, useBundles: true, bundlePath: `${baseUrl}/effects`, preferWebGPU: backend === 'webgpu' })
            await pointsCamera.loadManifest()
            await pointsCamera.loadEffects(['synth/solid', 'synth/testPattern', 'render/pointsEmit',
                'points/heightGrid', 'render/pointsRender', 'render/pointsBillboardRender'])
        }, { baseUrl, backend, width, height })
        async function capture(name, dsl, values, camera, tile = null) {
            const actualBackend = await page.evaluate(async ({ dsl, values, camera, tile }) => {
                const r = pointsCamera
                if (dsl) {
                    try { await r.compile(dsl) } catch (error) {
                        throw new Error(error.message || JSON.stringify(error))
                    }
                    r.stop()
                }
                if (values) {
                    const step = r.pipeline.graph.passes.find(pass => pass.effectFunc === 'pointsRender' || pass.effectFunc === 'pointsBillboardRender').stepIndex
                    r.applyStepParameterValues({ [`step_${step}`]: values })
                }
                if (camera) r.camera = camera
                if (tile) r.setTileRegion(tile)
                else r.clearTileRegion()
                // A paused render deposits again only after an edit; a new
                // tile region is one for this test.
                if (tile || dsl === null) r.pipeline.markEdit?.()
                await r.render(0)
                await r.pipeline.backend.device?.queue.onSubmittedWorkDone()
                return r.pipeline.backend.getName().toLowerCase()
            }, { dsl, values, camera, tile })
            assert.equal(actualBackend, backend, 'requested backend must execute')
            const pixels = PNG.sync.read(await page.locator('canvas').screenshot({ omitBackground: true })).data
            if (backend === 'webgl2') captures.set(name, pixels)
            else assert.deepEqual(pixels, captures.get(name), `${name}: backend pixels differ`)
            return pixels
        }

        // 1.x's perspective views, with the 2.x inputs of the same view.
        const base = { rotation: [0, 0, 0], translation: [0, 0, 0], zoom: 1 }
        const makeDsl = ({ fov = 90, grid = true, renderer = 'pointsRender', mode = 'perspective', camera = null, ...values } = {}) => {
            const params = { ...base, ...values }
            // Keep the seeded point in view through the ortho close-up and camera cut.
            const layoutScale = !grid && mode === 'ortho' ? ', layoutScale: 0.05' : ''
            const renderArgs = renderer === 'pointsRender' ? 'matteOpacity: 0' : 'shapeMode: square, pointSize: 8, depositOpacity: 100'
            const cameraStatement = camera ?? `camera(pos: [0, 0, 2], target: [0, 0, 0], up: [0, 1, 0], fov: ${fov}, height: 2)`
            return `search synth, points, render\n${cameraStatement}\nsolid(color: #ffffff).pointsEmit(stateSize: x64, layout: center${layoutScale}, resetState: true)${grid ? '.heightGrid(gridScale: 53, heightScale: 0, heightOffset: 10)' : ''}.${renderer}(viewMode: ${mode}, density: 0.001, intensity: 0, inputIntensity: 0, ${renderArgs}, rotation: ${vec(params.rotation)}, translation: ${vec(params.translation)}, zoom: ${params.zoom}).write(o0)\nrender(o0)`
        }
        // This 160 by 144 frame makes the grid 53 wide and 47.7 deep, so the
        // first grid slot is (-26.0859375, 10, 23.47734375) agent units:
        // heightGrid puts the image's top row at -Z and its bottom row, where
        // slot 0 samples, at +Z.
        const quarter = degrees(1.57079632679)
        for (const [name, values, position] of [
            ['perspective', {}, [46, 59]],
            ['fov-70', { fov: 70 }, [32, 53]],
            ['fov-115', { fov: 115 }, [58, 63]],
            ['forward', { translation: [0, 0, 15 / 40] }, [34, 54]],
            ['backward', { translation: [0, 0, -45 / 40] }, [61, 64]],
            ['pan-x', { translation: [20 / 40, 0, 0] }, [72, 59]],
            ['pan-y', { translation: [0, -9 / 40, 0] }, [46, 70]],
            ['zoom', { zoom: 1.5 }, [30, 52]],
            ['rotate-x', { rotation: [quarter, 0, 0] }, [53, 96]],
            ['rotate-y', { rotation: [0, quarter, 0] }, [111, 58]],
            ['rotate-z', { rotation: [0, 0, quarter] }, [67, 105]]
        ]) {
            const pixels = await capture(name, makeDsl(values))
            assert.deepEqual(occupied(pixels), [position], `${backend} ${name}: incorrect projection`)
        }
        const centered = await capture('world-coordinates', makeDsl({ grid: false }))
        assert.deepEqual(occupied(centered), [[80, 71]], 'perspective must not recenter normalized coordinates')

        // A live write moves the content and the camera with no recompile.
        await capture('live-initial', makeDsl())
        const live = await capture('live-camera', null, { translation: [0, 0, -1] }, { fov: 120 })
        assert.deepEqual(occupied(live), [[68, 67]], 'the content and the camera must update without recompiling')

        // Perspective culls at a view depth of 0.0025 world units, 1.x's 0.1 units.
        for (const [name, z] of [['near-plane', 56.47265625], ['behind-camera', 60]]) {
            const pixels = await capture(name, makeDsl({ translation: [26.0859375 / 40, -10 / 40, z / 40] }))
            assert.deepEqual(occupied(pixels), [], `${name}: particles must be clipped before projection`)
        }
        const visible = await capture('before-near-plane', makeDsl({ translation: [26.0859375 / 40, -10 / 40, 56.32265625 / 40] }))
        assert.equal(occupied(visible).length, 1, 'a point in front of the near plane must remain visible')

        // Orthographic: aspect-correct, with the camera's height, and no near
        // or far plane. Slot 0 maps to world by dividing by 40.
        const slot = [-26.0859375 / 40, 10 / 40, 23.47734375 / 40]
        const ortho = (viewXY, h, zoom) => pixelAt([2 * viewXY[0] / (h * aspect) * zoom, 2 * viewXY[1] / h * zoom])
        const orthoWorld = await capture('ortho-world', makeDsl({ mode: 'ortho', zoom: 0.9 }))
        assert.deepEqual(occupied(orthoWorld), [ortho(slot, 2, 0.9)], `${backend}: an agent position maps to world units over 40 in ortho`)
        const tall = await capture('ortho-height', makeDsl({ mode: 'ortho', zoom: 0.9,
            camera: 'camera(pos: [0, 0, 2], target: [0, 0, 0], up: [0, 1, 0], fov: 90, height: 3.3)' }))
        assert.deepEqual(occupied(tall), [ortho(slot, 3.3, 0.9)], `${backend}: ortho takes the camera's height`)
        const behind = await capture('ortho-behind', makeDsl({ mode: 'ortho', zoom: 0.9, translation: [0, 0, 3] }))
        assert.deepEqual(occupied(behind), [ortho(slot, 2, 0.9)], `${backend}: ortho has no near or far plane`)
        // A 2D-range particle projects at 140 times its view position: a
        // translation of (0.002, -0.001) world units moves it by 140 times
        // that in the image, 20.16 pixels right and 10.08 rows down here.
        const twoDStill = occupied(await capture('ortho-2d', makeDsl({ mode: 'ortho', grid: false })))
        const twoDMoved = occupied(await capture('ortho-2d-moved', makeDsl({ mode: 'ortho', grid: false, translation: [0.002, -0.001, 0] })))
        assert.ok(twoDStill.length === 1 && twoDMoved.length === 1, `${backend}: the 2D-range fixture must render one point each`)
        const step = [2 * 0.002 * 140 / (2 * aspect) * width / 2, 2 * 0.001 * 140 / 2 * height / 2]
        assert.ok(Math.abs(twoDMoved[0][0] - twoDStill[0][0] - step[0]) <= 1 && Math.abs(twoDMoved[0][1] - twoDStill[0][1] - step[1]) <= 1,
            `${backend}: a 2D system projects at 140 times its view position: ${JSON.stringify(twoDStill)} to ${JSON.stringify(twoDMoved)}, expected a step of ${JSON.stringify(step)}`)

        // A tiled export: the full image is twice the frame in each axis,
        // drawn as four tiles. A particle lands in one tile, at the place the
        // untiled frame puts it, doubled: flat mode applies the tile region as
        // an image offset, as 2D effects do, and the 3D modes take the tile's
        // sub-frustum. Tile offsets count from the image's bottom left.
        for (const [label, dsl] of [
            ['flat', makeDsl({ mode: 'flat', grid: false })],
            ['perspective', makeDsl({})],
            ['ortho', makeDsl({ mode: 'ortho', zoom: 0.9 })]
        ]) {
            const whole = occupied(await capture(`tile-${label}-whole`, dsl))
            assert.equal(whole.length, 1, `${backend} ${label}: the untiled frame shows one particle`)
            const expected = [2 * whole[0][0] + 1, 2 * (height - 1 - whole[0][1]) + 1]
            const found = []
            for (const [ox, oy] of [[0, 0], [width, 0], [0, height], [width, height]]) {
                const tile = { offset: [ox, oy], fullResolution: [2 * width, 2 * height] }
                for (const [x, y] of occupied(await capture(`tile-${label}-${ox}-${oy}`, null, null, null, tile))) {
                    found.push([ox + x, oy + (height - 1 - y)])
                }
            }
            assert.equal(found.length, 1, `${backend} ${label}: the four tiles show the particle once, got ${JSON.stringify(found)}`)
            assert.ok(Math.abs(found[0][0] - expected[0]) <= 1 && Math.abs(found[0][1] - expected[1]) <= 1,
                `${backend} ${label}: the tiles place the particle at ${JSON.stringify(found[0])}, expected ${JSON.stringify(expected)}`)
            await capture(`tile-${label}-cleared`, null)
        }

        // A flat tiled export stitches to the untiled image exactly, in both
        // renderers: flat mode takes each tile as an image offset, and an
        // untiled render writes its corners with no projection round trip.
        // 480 by 288 whole, against 3 by 2 tiles of this test's frame size.
        const stitchWidth = 3 * width, stitchHeight = 2 * height
        async function stitchCapture(renderer, w, h, offset) {
            const args = renderer === 'pointsRender' ? 'matteOpacity: 0' : 'shapeMode: triangle, pointSize: 25, rotationVar: 35, depositOpacity: 100'
            const dsl = `search synth, points, render\ncamera(pos: [0, 0, 2], target: [0, 0, 0], up: [0, 1, 0], fov: 73, height: 2)\nsolid(color: #ffffff).pointsEmit(stateSize: x64, layout: center, resetState: true).${renderer}(viewMode: flat, rotation: [0, 0, 0], translation: [0, 0, 0], zoom: 1, density: 0.001, intensity: 0, inputIntensity: 0, ${args}).write(o0)\nrender(o0)`
            const stitchPage = await browser.newPage({ viewport: { width: stitchWidth, height: stitchHeight } })
            stitchPage.on('pageerror', error => errors.push(error.message))
            stitchPage.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
            try {
                await stitchPage.goto(`${baseUrl}/shaders/tests/blank.html`)
                await stitchPage.setContent(`<canvas width="${w}" height="${h}"></canvas>`)
                const actualBackend = await stitchPage.evaluate(async ({ baseUrl, backend, w, h, offset, dsl, full }) => {
                    const { CanvasRenderer } = await import(`${baseUrl}/shaders/src/renderer/canvas.js`)
                    window.stitchRenderer = new CanvasRenderer({ canvas: document.querySelector('canvas'), width: w, height: h,
                        basePath: baseUrl, useBundles: true, bundlePath: `${baseUrl}/effects`, preferWebGPU: backend === 'webgpu' })
                    const r = window.stitchRenderer
                    await r.loadManifest()
                    await r.loadEffects(['synth/solid', 'render/pointsEmit', 'render/pointsRender', 'render/pointsBillboardRender'])
                    await r.compile(dsl)
                    r.stop()
                    if (offset) r.setTileRegion({ offset, fullResolution: full })
                    await r.render(0)
                    await r.pipeline.backend.device?.queue.onSubmittedWorkDone()
                    return r.pipeline.backend.getName().toLowerCase()
                }, { baseUrl, backend, w, h, offset, dsl, full: [stitchWidth, stitchHeight] })
                assert.equal(actualBackend, backend, 'requested backend must execute')
                const pixels = PNG.sync.read(await stitchPage.locator('canvas').screenshot({ omitBackground: true }))
                assert.ok(pixels.width === w && pixels.height === h, `${renderer}: the capture is ${w} by ${h}`)
                await stitchPage.evaluate(() => { window.stitchRenderer.dispose(); delete window.stitchRenderer })
                return pixels.data
            } finally {
                await stitchPage.close()
            }
        }
        for (const renderer of ['pointsRender', 'pointsBillboardRender']) {
            const whole = await stitchCapture(renderer, stitchWidth, stitchHeight, null)
            const joined = Buffer.alloc(whole.length)
            // Tile offsets count from the image's bottom left; captures read from the top.
            for (let oy = 0; oy < stitchHeight; oy += height) {
                for (let ox = 0; ox < stitchWidth; ox += width) {
                    const tile = await stitchCapture(renderer, width, height, [ox, oy])
                    for (let y = 0; y < height; y++) tile.copy(joined, ((stitchHeight - oy - height + y) * stitchWidth + ox) * 4, y * width * 4, (y + 1) * width * 4)
                }
            }
            let lit = 0, differing = 0
            for (let i = 0; i < whole.length; i++) {
                if (i % 4 === 3 && whole[i]) lit++
                if (whole[i] !== joined[i]) differing++
            }
            assert.ok(lit > 0, `${backend} ${renderer}: the stitch fixture must render`)
            assert.equal(differing, 0, `${backend} ${renderer}: a flat tiled export must stitch to the untiled image exactly, ${differing} bytes differ`)
        }

        // The combined transform, under a moved camera, in both renderers.
        const combined = { rotation: [degrees(0.4), degrees(0.6), degrees(0.2)], translation: [8 / 40, -3 / 40, 12 / 40], fov: 75 }
        for (const [label, extra] of [['default camera', {}],
            ['moved camera', { camera: 'camera(pos: [0.4, 0.3, 2.2], target: [0.05, -0.02, 0], up: [0.1, 1, 0], fov: 70, height: 2)' }]]) {
            for (const mode of ['perspective', 'ortho']) {
                const values = { ...combined, ...extra, mode, zoom: mode === 'ortho' ? 0.9 : 1 }
                const point = occupied(await capture(`combined-${label}-${mode}`, makeDsl(values)))[0]
                const billboard = occupied(await capture(`billboard-${label}-${mode}`, makeDsl({ ...values, renderer: 'pointsBillboardRender' })))
                assert.ok(point && billboard.length > 0, `${label}, ${mode}: the alignment fixture must render: point=${JSON.stringify(point)}, billboard pixels=${billboard.length}`)
                for (const axis of [0, 1]) {
                    const center = billboard.reduce((sum, pixel) => sum + pixel[axis], 0) / billboard.length
                    assert.ok(Math.abs(point[axis] - center) <= 1, `${label}, ${mode}: the two renderers must put the particle on the same pixel`)
                }
            }
        }
        // With full persistence, an object move must leave a trail. A camera
        // cut must remove those old screen positions exactly once, including
        // on a frozen consumer draw which restores the borrowed history.
        for (const renderer of ['pointsRender', 'pointsBillboardRender']) {
            for (const mode of ['perspective', 'ortho']) {
                const label = renderer + '-' + mode
                const point = x => makeDsl({ renderer, mode, grid: false, translation: [x, 0, 0] })
                    .replace('layout: center', 'layout: center, depth: 1')
                const dsl = point(-0.4).replace('intensity: 0', 'intensity: 100')
                const before = occupied(await capture(label + '-start', dsl))
                const trail = occupied(await capture(label + '-trail', null, { translation: [0.45, 0, 0] }))
                assert.ok(before.length && trail.length > before.length, label + ' retains motion')
                const lens = mode === 'perspective' ? { fov: 60 } : { height: 1.4 }
                await page.evaluate(async lens => {
                    pointsCamera.camera = lens
                    await pointsCamera.renderFrozenPointConsumers()
                    await pointsCamera.pipeline.backend.device?.queue.onSubmittedWorkDone()
                }, lens)
                const frozen = PNG.sync.read(await page.locator('canvas').screenshot({ omitBackground: true })).data
                const cut = await capture(label + '-cut', null)
                assert.deepEqual(occupied(frozen), occupied(cut), label + ' frozen and advancing views agree')
                const moved = occupied(await capture(label + '-resume', null, { translation: [0, 0, 0] }))
                assert.ok(moved.length > occupied(cut).length, label + ' resumes persistence')
                const fresh = await capture(label + '-fresh', point(0.45), null, lens)
                assert.deepEqual(occupied(cut), occupied(fresh), label + ' leaves no stale deposits')
                assert.ok(occupied(fresh).length, label + ' new projection is visible')
            }
        }
        assert.deepEqual(errors, [], `${backend}: no browser or GPU errors`)
        console.log(`PASS ${backend}: the particle renderers on the program camera`)
        await page.close()
    }
} finally {
    await browser.close()
    await releaseServer()
}
