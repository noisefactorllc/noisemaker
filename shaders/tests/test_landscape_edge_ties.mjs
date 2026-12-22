import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'

// A voxel ray that passes through the edge shared by two cell boundaries
// crosses both at one distance and enters the cell beyond the edge. Whether
// the two crossings compare equal depends on how a shader compiler rounds the
// ray, so a pixel on such an edge must show what the pixels beside it show
// wherever the surface is one continuous wall. Each case here puts its rays
// on such edges by its shape, so the crossings are equal on every compiler.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
process.env.SHADE_PROJECT_ROOT = root
const effectsDir = process.env.SHADE_EFFECTS_DIR
if (!effectsDir) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')
const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')
const baseUrl = await acquireServer(undefined, root, effectsDir)
const browser = await launchShaderTestBrowser()

// The default heightmap3d program at volume size x128 on a 257 by 129 frame, as
// a port's parity run renders it. The frame is an odd number of pixels wide and
// the program has no horizontal pan, so the rays of its center column cross x
// and z boundaries at one distance. The measured pixel is on such an edge: the
// voxel beside the cell that its ray enters covers that cell's +x face, so the
// pixel shows the cell's +z face, the wall that the pixels on both sides show.
// `shows` is the value of that face where it was measured.
const measured = {
    width: 257, height: 129, x: 128, y: 82, shows: [181, 205, 168],
    // Vertical pan offsets near -0.18 whose isometric rays graze voxel edges on
    // this 257 by 129 frame; both backends must match across the entire frame.
    panSweep: [
        -0.18000094592571259,
        -0.18000093102455139,
        -0.1800009161233902,
        -0.180000901222229,
        -0.18000002205371857,
        -0.18000000715255737,
        -0.17999999225139618,
        -0.17999997735023499,
        -0.1799999624490738,
        -0.1799999475479126
    ],
    dsl: `search synth, synth3d, render

noise(scaleX: 90, scaleY: 90, colorMode: mono, speed: 0).write(o1)
gradient(type: fourCorners, color1: #006e94, color2: #24e4ff, color3: #bcff46, color4: #efffff).write(o2)
heightmap3d(heightTex: read(o1), colorTex: read(o2), volumeSize: x128).renderLandscape3d(panY: -0.18).write(o0)
render(o0)`
}

// Portrait framing of the same program, on both backends. The orthographic
// view's height does not depend on the aspect (design Section 8.4, case 2).
const portraitMeasured = {
    width: 129, height: 257,
    dsl: measured.dsl
}

// Portrait tiled rendering at a non-default zoom exercises nonzero
// tileOffset, fullResolution and zoom scaling on both backends. The zoom is
// 1.x's 1.25 times the isometric fit (design Section 8.2).
const portraitTiled = {
    width: 64, height: 96, tileWidth: 32, tileHeight: 48,
    dsl: `search synth3d, render
shape3d(volumeSize: x32).renderLandscape3d(zoom: 0.708765, panY: -0.18).write(o0)
render(o0)`
}

// A white cliff, lit only from the side it faces, so its face is white and
// every other face is black. `fill` is the part of the 16 x 16 height image
// that is full height: [x, y, width, height].
const cliffProgram = view => `search synth, synth3d, render
heightmap3d(heightTex: read(o1), colorTex: solid(color: #ffffff), volumeSize: x16, heightScale: 1, baseHeight: 0).renderLandscape3d(${view}, ambient: 0, diffuseIntensity: 1, specularIntensity: 0, bgAlpha: 0).write(o0)
render(o0)`
// Orthographic view of a cliff that faces +z. The frame is an odd number of
// pixels wide, so the rays of its center column cross x and z boundaries at
// one distance all the way. The light is the content's +z, which the default
// isometric rotation turns to (-0.707107, -0.408248, 0.57735) in the world.
const centerCliff = { width: 129, height: 129, fill: [0, 8, 16, 8], dsl: cliffProgram('lightDirection: vec3(-0.707107, -0.408248, 0.57735)') }
// Perspective view, from the volume's axis, of a cliff that faces -x. Every
// ray of the screen diagonal crosses x and y boundaries at one distance. The
// content sits 2 world units in front of the default camera, as 1.x's camera
// at Z = 80 units put it, and the zoom is 1.x's view scale of 0.8.
const diagonalCliff = { width: 128, height: 128, fill: [12, 0, 4, 16], dsl: cliffProgram('viewMode: perspective, rotation: vec3(0, 0, 0), translation: vec3(0, 0, 3), zoom: 0.8, lightDirection: vec3(-1, 0, 0)') }
const WHITE = '255,255,255,255'

async function openRenderer(backend, { width, height }) {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
    await page.goto(`${baseUrl}/shaders/tests/blank.html`)
    await page.setContent(`<style>body{margin:0}canvas{display:block}</style><canvas width="${width}" height="${height}"></canvas>`)
    await page.evaluate(async ({ baseUrl, backend, width, height }) => {
        const { CanvasRenderer } = await import(`${baseUrl}/shaders/src/index.js`)
        window.tieRenderer = new CanvasRenderer({ canvas: document.querySelector('canvas'), width, height,
            basePath: baseUrl, useBundles: true, bundlePath: `${baseUrl}/effects`, preferWebGPU: backend === 'webgpu' })
        await tieRenderer.loadManifest()
        await tieRenderer.loadEffects(['synth/noise', 'synth/gradient', 'synth/solid', 'synth3d/heightmap3d', 'synth3d/shape3d', 'render/renderLandscape3d'])
    }, { baseUrl, backend, width, height })
    const shown = async () => PNG.sync.read(await page.locator('canvas').screenshot({ omitBackground: true }))
    const pixel = (frame, x, y) => Array.from(frame.data.subarray((y * frame.width + x) * 4, (y * frame.width + x) * 4 + 4)).join(',')
    // Compile a cliff program and give it its height image.
    const showCliff = async ({ dsl, fill }) => {
        const name = await page.evaluate(async ({ dsl, fill }) => {
            const r = tieRenderer
            await r.compile(dsl); r.stop(); await r.render(0)
            const source = document.createElement('canvas'); source.width = 16; source.height = 16
            const ctx = source.getContext('2d')
            ctx.fillStyle = 'black'; ctx.fillRect(0, 0, 16, 16)
            ctx.fillStyle = 'white'; ctx.fillRect(...fill)
            const surface = r.pipeline.surfaces.get('o1')
            for (const id of [surface.read, surface.write]) r.updateTextureFromSource(id, source, { flipY: false })
            await r.render(0); await r.render(0)
            await r.pipeline.backend.device?.queue.onSubmittedWorkDone()
            return r.pipeline.backend.getName().toLowerCase()
        }, { dsl, fill })
        assert.equal(name, backend, 'requested backend must execute')
        return shown()
    }
    return { page, errors, shown, pixel, showCliff }
}

// Every backend and view is checked before the verdict, so one run shows each failure.
const failures = []
function diffPixels(a, b) {
    assert.equal(a.width, b.width)
    assert.equal(a.height, b.height)
    const diffs = []
    for (let y = 0; y < a.height; y++) {
        for (let x = 0; x < a.width; x++) {
            const o = (y * a.width + x) * 4
            if (a.data[o] !== b.data[o] || a.data[o + 1] !== b.data[o + 1]
                || a.data[o + 2] !== b.data[o + 2] || a.data[o + 3] !== b.data[o + 3]) {
                diffs.push({
                    x, y,
                    webgl2: Array.from(a.data.subarray(o, o + 4)).join(','),
                    webgpu: Array.from(b.data.subarray(o, o + 4)).join(',')
                })
            }
        }
    }
    return diffs
}
try {
    const centerColumns = {}
    const wholeFrames = {}
    const portraitFrames = {}
    const tiledUntiledFrames = {}
    const sweepFrames = { webgl2: [], webgpu: [] }
    for (const backend of ['webgl2', 'webgpu']) {
        // The measured program. On the rows where the pixels on both sides of
        // the center column show one lit wall, the column shows that wall too.
        const whole = await openRenderer(backend, measured)
        const name = await whole.page.evaluate(async dsl => {
            const r = tieRenderer
            await r.compile(dsl); r.stop(); await r.render(0); await r.render(0); await r.render(0)
            await r.pipeline.backend.device?.queue.onSubmittedWorkDone()
            return r.pipeline.backend.getName().toLowerCase()
        }, measured.dsl)
        assert.equal(name, backend, 'requested backend must execute')
        const wholeFrame = await whole.shown()
        wholeFrames[backend] = wholeFrame
        const column = (measured.width - 1) / 2
        const rgb = (x, y) => whole.pixel(wholeFrame, x, y).split(',').slice(0, 3).map(Number)
        const rows = Array.from({ length: measured.height }, (_, y) => y)
        const sameSideWall = y => {
            if (y < 0 || y >= measured.height) return false
            const left = rgb(column - 1, y), right = rgb(column + 1, y)
            return left[1] >= 128 && right[1] >= 128 && left.every((value, c) => Math.abs(value - right[c]) <= 8)
        }
        const matchesVertically = (y, other) =>
            rgb(column - 1, y).every((v, c) => Math.abs(v - rgb(column - 1, other)[c]) <= 2) &&
            rgb(column + 1, y).every((v, c) => Math.abs(v - rgb(column + 1, other)[c]) <= 2)
        // Interior rows of a continuous vertical wall (matching left/right wall faces above and below),
        // excluding isolated 1-row interior stair coincidences between distinct exposed faces.
        const wallRows = rows.filter(y =>
            sameSideWall(y) && sameSideWall(y - 1) && sameSideWall(y + 1) &&
            matchesVertically(y, y - 1) && matchesVertically(y, y + 1))
        assert.ok(wallRows.length >= 3, `${backend}: the center column of the measured program must cross a lit wall`)
        const showsWall = y => {
            const left = rgb(column - 1, y), right = rgb(column + 1, y)
            return rgb(column, y).every((value, c) => value >= Math.min(left[c], right[c]) - 2 && value <= Math.max(left[c], right[c]) + 2)
        }
        const offWall = wallRows.filter(y => !showsWall(y))
        if (offWall.length) {
            failures.push(`${backend}: in the measured program the center column looks at a lit wall through voxel edges, and ${offWall.length} of its ${wallRows.length} pixels there show another face, such as ${whole.pixel(wholeFrame, column, offWall[0])}`)
        }
        // The measured pixel is on that wall and shows the face it was measured
        // on. A change to the terrain that moves its edge changes that value and
        // fails here, instead of leaving the pixel unmeasured.
        assert.ok(measured.x === column && wallRows.includes(measured.y),
            `${backend}: the measured pixel ${measured.x},${measured.y} must look at the lit wall`)
        if (!rgb(measured.x, measured.y).every((value, c) => Math.abs(value - measured.shows[c]) <= 2)) {
            failures.push(`${backend}: the measured pixel ${measured.x},${measured.y} looks at the lit wall through a voxel edge, and shows ${whole.pixel(wholeFrame, measured.x, measured.y)}, not its +z face ${measured.shows.join(',')}`)
        }
        centerColumns[backend] = rows.map(y => whole.pixel(wholeFrame, column, y)).join(' ')
        for (const panY of measured.panSweep) {
            await whole.page.evaluate(async panY => {
                const r = tieRenderer
                const step = r.pipeline.graph.passes.find(p => p.effectFunc === 'renderLandscape3d').stepIndex
                r.applyStepParameterValues({ [`step_${step}`]: { panY: Math.fround(panY) } })
                await r.render(0); await r.render(0)
                await r.pipeline.backend.device?.queue.onSubmittedWorkDone()
            }, panY)
            sweepFrames[backend].push({ panY, frame: await whole.shown() })
        }
        assert.deepEqual(whole.errors, [], `${backend} console errors`)
        await whole.page.close()

        const portrait = await openRenderer(backend, portraitMeasured)
        const portraitBackend = await portrait.page.evaluate(async dsl => {
            const r = tieRenderer
            await r.compile(dsl); r.stop(); await r.render(0); await r.render(0); await r.render(0)
            await r.pipeline.backend.device?.queue.onSubmittedWorkDone()
            return r.pipeline.backend.getName().toLowerCase()
        }, portraitMeasured.dsl)
        assert.equal(portraitBackend, backend, 'requested backend must execute')
        portraitFrames[backend] = await portrait.shown()
        assert.deepEqual(portrait.errors, [], `${backend} portrait console errors`)
        await portrait.page.close()

        const untiled = await openRenderer(backend, portraitTiled)
        const untiledBackend = await untiled.page.evaluate(async dsl => {
            const r = tieRenderer
            await r.compile(dsl); r.stop(); await r.render(0); await r.render(0)
            await r.pipeline.backend.device?.queue.onSubmittedWorkDone()
            return r.pipeline.backend.getName().toLowerCase()
        }, portraitTiled.dsl)
        assert.equal(untiledBackend, backend, 'requested backend must execute')
        const untiledFrame = await untiled.shown()
        tiledUntiledFrames[backend] = untiledFrame
        assert.deepEqual(untiled.errors, [], `${backend} untiled portrait console errors`)
        await untiled.page.close()

        const tiled = await openRenderer(backend, { width: portraitTiled.tileWidth, height: portraitTiled.tileHeight })
        const tiledBackend = await tiled.page.evaluate(async dsl => {
            const r = tieRenderer
            await r.compile(dsl); r.stop()
            return r.pipeline.backend.getName().toLowerCase()
        }, portraitTiled.dsl)
        assert.equal(tiledBackend, backend, 'requested backend must execute')
        const stitched = { width: portraitTiled.width, height: portraitTiled.height, data: Buffer.alloc(portraitTiled.width * portraitTiled.height * 4) }
        for (const offset of [[0, 0], [portraitTiled.tileWidth, 0], [0, portraitTiled.tileHeight], [portraitTiled.tileWidth, portraitTiled.tileHeight]]) {
            await tiled.page.evaluate(async ({ offset, fullResolution }) => {
                const r = tieRenderer
                r.setTileRegion({ offset, fullResolution, renderScale: 1 })
                await r.render(0); await r.render(0)
                await r.pipeline.backend.device?.queue.onSubmittedWorkDone()
            }, { offset, fullResolution: [portraitTiled.width, portraitTiled.height] })
            const tileFrame = await tiled.shown()
            for (let row = 0; row < portraitTiled.tileHeight; row++) {
                const fullRow = portraitTiled.height - offset[1] - portraitTiled.tileHeight + row
                const dstOffset = (fullRow * portraitTiled.width + offset[0]) * 4
                const srcOffset = row * portraitTiled.tileWidth * 4
                tileFrame.data.copy(stitched.data, dstOffset, srcOffset, srcOffset + portraitTiled.tileWidth * 4)
            }
        }
        const stitchDiffs = diffPixels(untiledFrame, stitched)
        if (stitchDiffs.length) {
            const first = stitchDiffs[0]
            failures.push(`${backend}: portrait tiled render mismatch vs untiled: ${stitchDiffs.length} differing pixel(s), first at (${first.x},${first.y}) untiled=${first.webgl2} tiled=${first.webgpu}`)
        }
        assert.deepEqual(tiled.errors, [], `${backend} tiled portrait console errors`)
        await tiled.page.close()

        // Orthographic view, on every compiler. Where the pixels on both sides
        // of the center column look at the cliff face, so does the column.
        const center = await openRenderer(backend, centerCliff)
        const centerFrame = await center.showCliff(centerCliff)
        const middle = (centerCliff.width - 1) / 2
        const faceRows = Array.from({ length: centerCliff.height }, (_, y) => y).filter(y =>
            center.pixel(centerFrame, middle - 1, y) === WHITE && center.pixel(centerFrame, middle + 1, y) === WHITE)
        assert.ok(faceRows.length > 8, `${backend}: the center column must cross the lit cliff face`)
        const offFace = faceRows.filter(y => center.pixel(centerFrame, middle, y) !== WHITE)
        if (offFace.length) {
            failures.push(`${backend}: the center column looks at the lit cliff face through voxel edges, and ${offFace.length} of its ${faceRows.length} pixels there show ${center.pixel(centerFrame, middle, offFace[0])}`)
        }
        assert.deepEqual(center.errors, [], `${backend} console errors`)
        await center.page.close()

        // Perspective view, on every compiler. The diagonal pixels look at the
        // cliff face through its voxel edges; the pixels beside them do not.
        const diagonal = await openRenderer(backend, diagonalCliff)
        const diagonalFrame = await diagonal.showCliff(diagonalCliff)
        for (const at of [92, 96, 100]) {
            const beside = [diagonal.pixel(diagonalFrame, at - 1, at), diagonal.pixel(diagonalFrame, at + 1, at)]
            assert.deepEqual(beside, [WHITE, WHITE], `${backend}: the pixels beside ${at},${at} must look at the lit cliff face`)
            const onEdge = diagonal.pixel(diagonalFrame, at, at)
            if (onEdge !== WHITE) failures.push(`${backend}: pixel ${at},${at} looks at the lit cliff face through a voxel edge, and shows ${onEdge}`)
        }
        assert.deepEqual(diagonal.errors, [], `${backend} console errors`)
        await diagonal.page.close()
    }
    if (centerColumns.webgpu !== centerColumns.webgl2) {
        failures.push('both backends must show the same center column in the measured program')
    }
    const wholeDiffs = diffPixels(wholeFrames.webgl2, wholeFrames.webgpu)
    if (wholeDiffs.length) {
        const first = wholeDiffs[0]
        failures.push(`measured program full-frame mismatch between webgl2 and webgpu: ${wholeDiffs.length} differing pixel(s), first at (${first.x},${first.y}) webgl2=${first.webgl2} webgpu=${first.webgpu}`)
    }
    for (let i = 0; i < measured.panSweep.length; i++) {
        const diffs = diffPixels(sweepFrames.webgl2[i].frame, sweepFrames.webgpu[i].frame)
        if (diffs.length) {
            const sample = diffs.slice(0, 4).map(d => `(${d.x},${d.y}) webgl2=${d.webgl2} webgpu=${d.webgpu}`).join('; ')
            failures.push(`panY=${measured.panSweep[i]} full-frame mismatch between webgl2 and webgpu: ${diffs.length} differing pixel(s): ${sample}`)
        }
    }
    const portraitDiffs = diffPixels(portraitFrames.webgl2, portraitFrames.webgpu)
    if (portraitDiffs.length) {
        const first = portraitDiffs[0]
        failures.push(`portrait measured program full-frame mismatch between webgl2 and webgpu: ${portraitDiffs.length} differing pixel(s), first at (${first.x},${first.y}) webgl2=${first.webgl2} webgpu=${first.webgpu}`)
    }
    const tiledCrossDiffs = diffPixels(tiledUntiledFrames.webgl2, tiledUntiledFrames.webgpu)
    if (tiledCrossDiffs.length) {
        const first = tiledCrossDiffs[0]
        failures.push(`portrait zoomed program full-frame mismatch between webgl2 and webgpu: ${tiledCrossDiffs.length} differing pixel(s), first at (${first.x},${first.y}) webgl2=${first.webgl2} webgpu=${first.webgpu}`)
    }
    assert.deepEqual(failures, [])
    console.log('PASS a voxel ray through an edge shows the face the neighboring voxels leave exposed, in both views and on both backends')
} finally {
    await browser.close(); await releaseServer()
}
