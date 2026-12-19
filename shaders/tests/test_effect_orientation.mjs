#!/usr/bin/env node
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { isReadbackPerformanceWarning } from '../../scripts/lib/shader-parity-attestation.mjs'
import {
    CATALOG_REFERENCE_SIZE,
    DEFAULT_REFERENCE_SIZE,
    ORIENTATION_FLOOR,
    REMAP_ORACLES,
    buildCatalogCoordinatePlan,
    classifyOrientation,
    createMirrorMutationEffect,
    cropImage,
    evaluateCoordinateFailures,
    generateAsymmetricCubeReference,
    generateAsymmetricReference,
    generateBlackReference,
    generateQuadrantReference,
    generateUvReference,
    imageFeatures,
    meanAbsDiffRgb,
    orientationScores,
    remapOrientationScores,
} from '../../scripts/lib/w25-coordinates.mjs'
import { W25_WAVES_RELATIVE, readW25Waves } from '../../scripts/lib/w25-waves.mjs'
import { buildW25WaveDocument } from '../scripts/generate-w25-waves.mjs'

// Effects show their input as authored: never mirrored or flipped, on either
// backend. Each case renders through CanvasRenderer on the presented canvas,
// or reads the faces of a cubemap export as a host receives them, with the
// backend asserted in the page, and compares the output against independent
// CPU-authored reference images (breaking all 8 dihedral symmetries) rather
// than cross-backend agreement alone.
//
// Usage:
//   node shaders/tests/test_effect_orientation.mjs [--backend webgl2|webgpu] [--only id1,id2] [--skip-catalog] [--record-expected]
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
process.env.SHADE_PROJECT_ROOT = root
process.env.SHADE_EFFECTS_DIR = path.join(root, 'shaders/effects')

const option = name => {
    const i = process.argv.indexOf(name)
    return i >= 0 ? process.argv[i + 1] : null
}
const backendArg = option('--backend')
if (backendArg) assert.ok(['webgl2', 'webgpu'].includes(backendArg), `unknown backend ${backendArg}`)
const backends = backendArg ? [backendArg] : ['webgl2', 'webgpu']
const onlyIds = option('--only') ? new Set(option('--only').split(',').filter(Boolean)) : null
const skipCatalog = process.argv.includes('--skip-catalog')
const recordExpected = process.argv.includes('--record-expected')
if (recordExpected) {
    assert.equal(backendArg, null, '--record-expected requires both webgl2 and webgpu backends')
    assert.equal(onlyIds, null, '--record-expected requires the full catalog (omit --only)')
    assert.equal(skipCatalog, false, '--record-expected cannot be combined with --skip-catalog')
}

const size = DEFAULT_REFERENCE_SIZE
const catalogSize = CATALOG_REFERENCE_SIZE
const uvMap = 'testPattern(pattern: uvMap)'

// Independent CPU-authored reference images (top row first).
const cpuShapes = generateAsymmetricReference(size)
const cpuShapesFeatures = imageFeatures(cpuShapes)
const cpuCube = generateAsymmetricCubeReference(size)
const cpuUv = generateUvReference(size)
const cpuCatalogShapes = generateAsymmetricReference(catalogSize)
const cpuCatalogShapesFeatures = imageFeatures(cpuCatalogShapes)
const cpuCatalogCube = generateAsymmetricCubeReference(catalogSize)
const cpuCatalogQuad = generateQuadrantReference(catalogSize)
const cpuCatalogBlack = generateBlackReference(catalogSize)

const at = (png, x, y) => Array.from(png.data.subarray((y * png.width + x) * 4, (y * png.width + x) * 4 + 3))
function meanAbsDiff(a, b) {
    return meanAbsDiffRgb(a, b)
}
// Mean of f(red, green, blue) over the lit pixels in a band of the frame.
function litMean(png, x0, y0, x1, y1, f) {
    let sum = 0
    let lit = 0
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const rgb = at(png, x, y)
        if (rgb[0] + rgb[1] + rgb[2] < 24) continue
        sum += f(rgb[0], rgb[1], rgb[2])
        lit++
    }
    assert.ok(lit > 16, `band ${x0},${y0}-${x1},${y1} must contain lit pixels`)
    return sum / lit
}

// Mean of f(red, green, blue) over rows y0 to y1 of an image, rows top first.
function bandMean(png, y0, y1, f) {
    let sum = 0
    for (let y = y0; y < y1; y++) for (let x = 0; x < png.width; x++) sum += f(...at(png, x, y))
    return sum / ((y1 - y0) * png.width)
}

// Mean pixel coordinates of lit pixels (rows top first).
function litCentroid(png) {
    let sx = 0
    let sy = 0
    let lit = 0
    for (let y = 0; y < png.height; y++) for (let x = 0; x < png.width; x++) {
        const rgb = at(png, x, y)
        if (rgb[0] + rgb[1] + rgb[2] < 24) continue
        sx += x + 0.5
        sy += y + 0.5
        lit++
    }
    return lit > 8 ? { cx: sx / lit, cy: sy / lit, lit } : null
}

// The authored image with its pixels taken from (sx(x), sy(y)), rows top first.
function remapped(png, sx, sy) {
    const out = { width: png.width, height: png.height, data: new Uint8Array(png.data.length) }
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        const from = (sy(y) * size + sx(x)) * 4
        out.data.set(png.data.subarray(from, from + 4), (y * size + x) * 4)
    }
    return out
}
const keep = n => n
const reverse = n => size - 1 - n
const keepLow = n => (n < size / 2 ? n : size - 1 - n)
const keepHigh = n => (n >= size / 2 ? n : size - 1 - n)

const particleSims = ['attractor', 'buddhabrot', 'dla', 'flock', 'flow', 'hydraulic', 'lenia', 'life', 'physarum', 'physical']
const cases = [
    // Each particle effect passes its input through for pointsRender to draw
    // under the trails. With the trails off, the frame is the input itself.
    ...particleSims.map(sim => ({
        name: `points/${sim} passes its input through upright`,
        effects: [`points/${sim}`, 'render/pointsEmit', 'render/pointsRender'],
        dsl: `search points, render, synth
${uvMap}.pointsEmit(stateSize: x64).${sim}().pointsRender(density: 0, inputIntensity: 100, intensity: 0).write(o0)
render(o0)`,
        check(view, authored, label) {
            const diff = meanAbsDiff(view, authored)
            assert.ok(diff <= 2, `${label}: the background must be the authored input (mean difference ${diff.toFixed(2)})`)
        },
    })),
    // Each particle effect moves and colours its particles from the input at
    // their own positions, so WebGPU must draw the particles WebGL2 draws.
    ...particleSims.map(sim => ({
        name: `points/${sim} draws the particles WebGL2 draws`,
        effects: [`points/${sim}`, 'render/pointsEmit', 'render/pointsRender'],
        frames: 8,
        matchWebGL2: true,
        dsl: `search points, render, synth
${uvMap}.pointsEmit(stateSize: x64).${sim}().pointsRender(density: 100, intensity: 100, inputIntensity: 0).write(o0)
render(o0)`,
    })),
    // Life colours each particle from the input at its own position, so the
    // particles at the top of the frame carry the top of the input.
    {
        name: 'points/life colours its particles from the input upright',
        effects: ['points/life', 'render/pointsEmit', 'render/pointsRender'],
        dsl: `search points, render, synth
${uvMap}.pointsEmit(stateSize: x128).life().pointsRender(density: 100, intensity: 20, inputIntensity: 0).write(o0)
render(o0)`,
        check(view, authored, label) {
            const greener = (r, g) => g - r
            const redder = (r, g) => r - g
            const down = litMean(view, 0, 0, size, size / 4, greener) - litMean(view, 0, size * 3 / 4, size, size, greener)
            const across = litMean(view, size * 3 / 4, 0, size, size, redder) - litMean(view, 0, 0, size / 4, size, redder)
            assert.ok(litMean(authored, 0, 0, size, size / 4, greener) - litMean(authored, 0, size * 3 / 4, size, size, greener) > 128,
                'the uvMap reference must be greener at the top')
            assert.ok(down > 64, `${label}: particles at the top must carry the top of the input (green minus red, top minus bottom: ${down.toFixed(0)})`)
            assert.ok(across > 64, `${label}: particles at the right must carry the right of the input (red minus green, right minus left: ${across.toFixed(0)})`)
        },
    },
    // glyphMap draws each glyph from its bitmap, whose row 0 is the top row.
    ...[['period', '#181818', [['.....', '.....', '.....', '.....', '.....', '..#..', '.....']]],
        ['@ and M', '#e6e6e6', [['.###.', '#...#', '#.###', '#.#.#', '#.##.', '#....', '.###.'],
            ['#...#', '##.##', '#.#.#', '#.#.#', '#...#', '#...#', '.....']]]].map(([glyph, color, bitmaps]) => ({
        name: `filter/glyphMap draws the ${glyph} glyph upright`,
        effects: ['filter/glyphMap', 'synth/solid'],
        dsl: `search filter, synth
solid(color: ${color}).glyphMap(cellSize: 32, colorMode: mono).write(o0)
render(o0)`,
        check(view, authored, label) {
            for (let cy = 0; cy < 4; cy++) for (let cx = 0; cx < 4; cx++) {
                const rows = Array.from({ length: 7 }, (_, r) => Array.from({ length: 5 }, (_, c) =>
                    at(view, Math.floor(cx * 32 + (c + 0.5) * 32 / 5), Math.floor(cy * 32 + (r + 0.5) * 32 / 7))[0] > 128 ? '#' : '.').join(''))
                assert.ok(bitmaps.some(bitmap => bitmap.every((row, r) => row === rows[r])),
                    `${label}: cell ${cx},${cy} must read the bitmap top row first (read ${rows.join(' ')})`)
            }
        },
    })),
    // Flip and mirror modes do only what their names say.
    ...[
        ['none', 'none', keep, keep], ['all', 'all', reverse, reverse], ['horizontal', 'horizontal', reverse, keep],
        ['vertical', 'vertical', keep, reverse], ['mirrorLtoR', 'leftToRight', keepLow, keep],
        ['mirrorRtoL', 'rightToLeft', keepHigh, keep], ['mirrorUtoD', 'upToDown', keep, keepLow],
        ['mirrorDtoU', 'downToUp', keep, keepHigh], ['mirrorLtoRUtoD', 'lrUd', keepLow, keepLow],
        ['mirrorLtoRDtoU', 'lrDu', keepLow, keepHigh], ['mirrorRtoLUtoD', 'rlUd', keepHigh, keepLow],
        ['mirrorRtoLDtoU', 'rlDu', keepHigh, keepHigh],
    ].flatMap(([mode, classicMode, sx, sy]) => [
        ['synth/media', mode, `search synth\nmedia(imageSize: [${size}, ${size}], flip: ${mode})`],
        ['filter/flipMirror', mode, `search filter, synth\n${uvMap}.flipMirror(mode: ${mode})`],
        ['classicNoisedeck/effects', classicMode, `search classicNoisedeck, synth\n${uvMap}.effects(flip: ${classicMode})`],
    ].map(([effect, name, chain]) => ({
        name: `${effect} ${name} keeps the named half`,
        effects: [effect],
        dsl: `${chain}.write(o0)\nrender(o0)`,
        check(view, authored, label) {
            const diff = meanAbsDiff(view, remapped(authored, sx, sy))
            assert.ok(diff <= 2, `${label}: the frame must be the authored image under the named flip (mean difference ${diff.toFixed(2)})`)
        },
    }))),
    // Volume renderers: front and directly above.
    ...[['render/render3d', 'render3d()', 'from the front'],
        ['render/renderLit3d', 'renderLit3d()', 'from the front'],
        ['render/renderLit3d', 'renderLit3d(rotation: vec3(90, 0, 0), translation: vec3(0, 0, 1.5), orbitSpeed: 0)', 'from directly above']].map(([effect, call, view]) => ({
        name: `${effect} shows the volume as authored ${view}`,
        effects: [effect, 'synth3d/heightmap3d', 'synth/solid', 'synth/media'],
        media: 'cube',
        matchWebGL2: true,
        dsl: `search synth3d, render, synth
heightmap3d(heightTex: solid(color: #ffffff), colorTex: media(imageSize: [${size}, ${size}]), volumeSize: x64, heightScale: 1)
  .${call}.write(o0)
render(o0)`,
        check(rendered, authored, label) {
            const greener = (r, g) => g - r
            const across = litMean(rendered, size * 5 / 8, 0, size, size, greener) - litMean(rendered, 0, 0, size * 3 / 8, size, greener)
            assert.ok(across > 32, `${label}: image right must be screen right (green minus red, right minus left: ${across.toFixed(0)})`)
            if (view === 'from directly above') {
                const bluer = (r, g, b) => b - r
                const down = litMean(rendered, 0, 0, size, size * 3 / 8, bluer) - litMean(rendered, 0, size * 5 / 8, size, size, bluer)
                assert.ok(down > 32, `${label}: image top must be screen top (blue minus red, top minus bottom: ${down.toFixed(0)})`)
            }
        },
    })),
    // Landscape under default and moved program cameras, front and above.
    ...[['from the front', [0, 0, 0]], ['from directly above', [90, 0, 0]]].flatMap(([view, rotation]) =>
        ['perspective', 'ortho'].flatMap(projection => [
            ['the default camera', undefined],
            ['a moved camera', { pos: [0.4, 0.3, 6], target: [0.4, 0.3, 0], up: [0, 1, 0] }],
        ].map(([cameraName, camera]) => ({
            name: `render/renderLandscape3d shows the volume as authored ${view}, ${projection}, under ${cameraName}`,
            effects: ['render/renderLandscape3d', 'synth3d/heightmap3d', 'synth/solid', 'synth/media'],
            media: 'cube',
            matchWebGL2: true,
            camera,
            dsl: `search synth3d, render, synth
heightmap3d(heightTex: solid(color: #ffffff), colorTex: media(imageSize: [${size}, ${size}]), volumeSize: x64, heightScale: 1)
  .renderLandscape3d(viewMode: ${projection}, rotation: vec3(${rotation.join(', ')}), translation: vec3(0, 0, 0), zoom: ${projection === 'ortho' ? 0.8 : 2}, ambient: 1, diffuseIntensity: 0, specularIntensity: 0).write(o0)
render(o0)`,
            check(rendered, authored, label) {
                const greener = (r, g) => g - r
                const across = litMean(rendered, size * 5 / 8, 0, size, size, greener) - litMean(rendered, 0, 0, size * 3 / 8, size, greener)
                assert.ok(across > 32, `${label}: image right must be screen right (green minus red, right minus left: ${across.toFixed(0)})`)
                if (view === 'from directly above') {
                    const bluer = (r, g, b) => b - r
                    const down = litMean(rendered, 0, 0, size, size * 3 / 8, bluer) - litMean(rendered, 0, size * 5 / 8, size, size, bluer)
                    assert.ok(down > 32, `${label}: image top must be screen top (blue minus red, top minus bottom: ${down.toFixed(0)})`)
                }
            },
        })))),
    // Cubemap face exports top row first.
    {
        name: 'render/renderCubemapSurface exports each face top row first',
        effects: ['render/renderCubemapSurface', 'synth3d/heightmap3d', 'synth/solid', 'synth/media'],
        media: 'cube',
        cubemap: true,
        matchWebGL2: true,
        dsl: `search synth3d, render, synth
heightmap3d(heightTex: solid(color: #ffffff), colorTex: media(imageSize: [${size}, ${size}]), volumeSize: x64, heightScale: 0.35)
  .renderCubemapSurface().write(o0)
render(o0)`,
        check(faces, authored, label) {
            const red = (face, y0, y1) => bandMean(face, y0, y1, r => r)
            const blue = (face, y0, y1) => bandMean(face, y0, y1, (r, g, b) => b)
            for (const [name, face] of [['+X', faces[0]], ['-X', faces[1]], ['+Z', faces[4]], ['-Z', faces[5]]]) {
                const [above, below] = [red(face, 0, size / 4), red(face, size * 3 / 4, size)]
                assert.ok(above < 16 && below > 128,
                    `${label}: the ${name} face must show the floor below its horizon (red ${above.toFixed(0)} above, ${below.toFixed(0)} below)`)
            }
            const [near, far] = [blue(faces[3], 0, size / 4), blue(faces[3], size * 3 / 4, size)]
            assert.ok(far - near > 64,
                `${label}: the -Y face must show the image's top row at its bottom (blue ${near.toFixed(0)} above, ${far.toFixed(0)} below)`)
        },
    },
    ...[['render/renderCubemapSurface', 'renderCubemapSurface()'], ['render/renderCubemap3d', 'renderCubemap3d(threshold: 0.55)']].map(([effect, call]) => ({
        name: `${effect} exports the faces WebGL2 exports`,
        effects: [effect, 'synth3d/noise3d'],
        cubemap: true,
        matchWebGL2: true,
        dsl: `search synth3d, render
noise3d(volumeSize: x64, speed: 0).${call}.write(o0)
render(o0)`,
    })),
]

const catalogPlan = skipCatalog ? null : await buildCatalogCoordinatePlan(root, { size: catalogSize })
const catalogCases = catalogPlan
    ? catalogPlan.cases.filter(c => !onlyIds || onlyIds.has(c.id))
    : []

const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')
const baseUrl = await acquireServer(undefined, root, process.env.SHADE_EFFECTS_DIR)
const browser = await launchShaderTestBrowser()

const coreFailures = []
const catalogFailureDetails = new Map()
const webgl2Frames = new Map()
const catalogWebgl2Frames = new Map()

function recordCatalogFailure(id, message) {
    if (!catalogFailureDetails.has(id)) catalogFailureDetails.set(id, [])
    catalogFailureDetails.get(id).push(message)
}

try {
    const mediaPayload = {
        uv: Buffer.from(cpuUv.data).toString('base64'),
        cube: Buffer.from(cpuCube.data).toString('base64'),
        shapes: Buffer.from(cpuShapes.data).toString('base64'),
    }
    const catalogMediaPayload = {
        cube: Buffer.from(cpuCatalogCube.data).toString('base64'),
        shapes: Buffer.from(cpuCatalogShapes.data).toString('base64'),
        quad: Buffer.from(cpuCatalogQuad.data).toString('base64'),
        black: Buffer.from(cpuCatalogBlack.data).toString('base64'),
    }
    const mirrorProbeX = createMirrorMutationEffect('x')
    const mirrorProbeY = createMirrorMutationEffect('y')

    async function setupPage(backend, pageSize, payload, { loadAll = false, registerProbes = false } = {}) {
        const page = await browser.newPage({ viewport: { width: pageSize, height: pageSize } })
        const errorRef = { list: [] }
        page.on('pageerror', error => errorRef.list.push(error.message))
        page.on('console', message => {
            if (isReadbackPerformanceWarning(message.type(), message.text())) return
            if (['error', 'warning'].includes(message.type())) errorRef.list.push(message.text())
        })
        await page.goto(`${baseUrl}/shaders/effects/manifest.json`)
        await page.setContent(`<link rel="icon" href="data:,"><style>body{margin:0;background:#000}canvas{display:block}</style><canvas width="${pageSize}" height="${pageSize}"></canvas>`)
        await page.evaluate(async ({ baseUrl, backend, pageSize, payload, mirrorProbeX, mirrorProbeY, loadAll, registerProbes }) => {
            const { CanvasRenderer } = await import(`${baseUrl}/shaders/src/index.js`)
            window.renderer = new CanvasRenderer({ canvas: document.querySelector('canvas'), width: pageSize, height: pageSize,
                basePath: `${baseUrl}/shaders`, preferWebGPU: backend === 'webgpu' })
            const manifest = await renderer.loadManifest()
            await renderer.loadEffects(loadAll ? Object.keys(manifest) : ['synth/testPattern', 'synth/media'])
            if (registerProbes) {
                await renderer.registerPortableEffect(mirrorProbeX)
                await renderer.registerPortableEffect(mirrorProbeY)
            }
            const decodeCanvas = b64 => {
                const raw = atob(b64)
                const bytes = new Uint8ClampedArray(raw.length)
                for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
                const canvas = document.createElement('canvas')
                canvas.width = pageSize
                canvas.height = pageSize
                canvas.getContext('2d').putImageData(new ImageData(bytes, pageSize, pageSize), 0, 0)
                return canvas
            }
            window.mediaCanvases = Object.fromEntries(
                Object.entries(payload).map(([k, v]) => [k, decodeCanvas(v)]),
            )
        }, { baseUrl, backend, pageSize, payload, mirrorProbeX, mirrorProbeY, loadAll, registerProbes })

        async function frame(dsl, effects = [], frames = 2, media = 'uv', cubemap = false, camera = undefined, { statefulSteps = 0, mesh = null } = {}) {
            const { name, faces } = await page.evaluate(async ({ baseUrl, dsl, effects, frames, media, cubemap, pageSize, camera, statefulSteps, mesh }) => {
                if (effects?.length) await renderer.loadEffects(effects)
                await renderer.dispose()
                await renderer.compile(dsl)
                renderer.camera = camera ?? { pos: [0, 0, 5], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2, near: 0.1, far: 1000 }
                renderer.stop()
                if (mesh) {
                    const loaded = await renderer.loadOBJFromURL(`${baseUrl}/${mesh}`, 'mesh0')
                    if (!loaded) throw new Error(`Failed to load OBJ mesh ${mesh}`)
                }
                if (statefulSteps > 0) {
                    renderer.setLoopDuration(1)
                    await renderer.pipeline.whenAsyncInitsSettled()
                    await renderer.render(0)
                    for (const pass of renderer.pipeline.graph.passes.filter(p => p.effectFunc === 'media')) {
                        renderer.updateTextureFromSource('imageTex_step_' + pass.stepIndex, window.mediaCanvases[media], { flipY: false })
                    }
                    if (renderer.pipeline.hasSimulation) renderer.pipeline.resetSimulation(0)
                    for (let step = 1; step <= statefulSteps; step++) {
                        await renderer.render((step - 1) / 60)
                    }
                } else {
                    await renderer.render(0)
                    const mediaPasses = renderer.pipeline.graph.passes.filter(p => p.effectFunc === 'media')
                    for (const pass of mediaPasses) {
                        renderer.updateTextureFromSource('imageTex_step_' + pass.stepIndex, window.mediaCanvases[media], { flipY: false })
                    }
                    if (mediaPasses.length > 0 && renderer.pipeline.hasSimulation) {
                        renderer.pipeline.resetSimulation(0)
                    }
                    for (let i = 0; i < frames; i++) await renderer.render(0)
                }
                await renderer.pipeline.backend.device?.queue.onSubmittedWorkDone()
                const name = renderer.pipeline.backend.getName().toLowerCase()
                if (!cubemap) return { name }
                const text = data => {
                    let binary = ''
                    for (let i = 0; i < data.length; i += 0x8000) binary += String.fromCharCode.apply(null, data.subarray(i, i + 0x8000))
                    return btoa(binary)
                }
                return { name, faces: (await renderer.renderCubemap({ size: pageSize })).map(face => text(face.data)) }
            }, { baseUrl, dsl, effects, frames, media, cubemap, pageSize, camera, statefulSteps, mesh })
            assert.equal(name, backend, 'requested backend must execute')
            if (cubemap) {
                const images = faces.map(data => ({ width: pageSize, height: pageSize, data: Buffer.from(data, 'base64') }))
                assert.deepEqual(images.map(image => image.data.length), Array(6).fill(pageSize * pageSize * 4),
                    'a cubemap export must return six whole faces')
                return images
            }
            return PNG.sync.read(await page.locator('canvas').screenshot())
        }

        return { page, errorRef, frame }
    }

    for (const backend of backends) {
        // Core orientation suite + asymmetric calibration + mirror-mutation probes (128x128)
        {
            const { page, errorRef, frame } = await setupPage(backend, size, mediaPayload, { loadAll: false, registerProbes: true })
            try {
                // 1. Independent CPU reference calibration (uvMap & asymmetric shapes)
                const authoredUv = await frame(`search synth\n${uvMap}.write(o0)\nrender(o0)`)
                const uvDiff = meanAbsDiff(authoredUv, cpuUv)
                assert.ok(uvDiff <= 2, `${backend}: uvMap must match CPU-authored reference (mean diff ${uvDiff.toFixed(2)})`)

                const renderedShapes = await frame(`search synth\nmedia(imageSize: [${size}, ${size}]).write(o0)\nrender(o0)`, ['synth/media'], 2, 'shapes')
                const shapesDiff = meanAbsDiff(renderedShapes, cpuShapes)
                const shapesScores = orientationScores(renderedShapes, cpuShapesFeatures)
                assert.ok(shapesDiff <= 2, `${backend}: asymmetric reference media must match CPU-authored bytes (mean diff ${shapesDiff.toFixed(2)})`)
                assert.equal(classifyOrientation(shapesScores), 'upright', `${backend}: asymmetric reference calibration failed (${JSON.stringify(shapesScores)})`)
                const maxNonAuthored = Math.max(...Object.entries(shapesScores).filter(([k]) => k !== 'authored').map(([, v]) => v))
                assert.ok(maxNonAuthored < ORIENTATION_FLOOR, `${backend}: asymmetric reference non-identity score ${maxNonAuthored} must be < ${ORIENTATION_FLOOR}`)
                console.log(`PASS ${backend} asymmetric CPU reference calibration (diff ${shapesDiff.toFixed(2)}, authored ${shapesScores.authored}, maxOther ${maxNonAuthored})`)

                // 2. Mirror-mutation fixtures: must fail on BOTH WebGL2 and WebGPU
                for (const [axis, func, expectedVerdict] of [
                    ['x', 'mirrorMutationX', 'FLIPPED:mirrorX'],
                    ['y', 'mirrorMutationY', 'FLIPPED:flipY'],
                ]) {
                    const mutated = await frame(
                        `search user, synth\nmedia(imageSize: [${size}, ${size}]).${func}().write(o0)\nrender(o0)`,
                        ['synth/media'],
                        2,
                        'shapes',
                    )
                    const mutScores = orientationScores(mutated, cpuShapesFeatures)
                    const mutVerdict = classifyOrientation(mutScores)
                    assert.equal(
                        mutVerdict,
                        expectedVerdict,
                        `${backend}: mirror-mutation fixture (${axis}) must fail the independent check as ${expectedVerdict} (got ${mutVerdict}, scores ${JSON.stringify(mutScores)})`,
                    )
                    console.log(`PASS ${backend} mirror-mutation fixture (${axis}) rejected as ${mutVerdict}`)
                }

                // 3. Existing core orientation cases (skipped only when --only filters to specific catalog IDs)
                if (!onlyIds) {
                    for (const c of cases) {
                        const label = `${backend} ${c.name}`
                        try {
                            const view = await frame(c.dsl, c.effects, c.frames, c.media, c.cubemap, c.camera)
                            if (c.check) c.check(view, cpuUv, label)
                            if (c.matchWebGL2 && backend === 'webgl2') webgl2Frames.set(c.name, view)
                            if (c.matchWebGL2 && backend === 'webgpu') {
                                const reference = webgl2Frames.get(c.name)
                                if (reference) {
                                    const diff = c.cubemap
                                        ? Math.max(...view.map((face, i) => meanAbsDiff(face, reference[i])))
                                        : meanAbsDiff(view, reference)
                                    assert.ok(diff <= 1, `${label}: WebGPU must match WebGL2 (mean difference ${diff.toFixed(2)})`)
                                }
                            }
                            console.log(`PASS ${label}`)
                        } catch (error) {
                            coreFailures.push(error.message)
                            console.log(`FAIL ${error.message}`)
                        }
                    }
                }
                assert.deepEqual(errorRef.list, [], `${backend} core console must be clean`)
            } finally {
                await page.close()
            }
        }

        // 4. Full-catalog coordinate sweep (256x256: 210 effects, wrap overrides, exact exemptions, remaps, 3D above-view)
        if (!skipCatalog) {
            const { page, errorRef, frame } = await setupPage(backend, catalogSize, catalogMediaPayload, { loadAll: true })
            try {
                for (const c of catalogCases) {
                    errorRef.list = []
                    const label = `${backend} ${c.id} [${c.name}]`
                    const key = `${c.id}|${c.name}`
                    try {
                        const view = await frame(
                            c.dsl,
                            [],
                            2,
                            c.image || 'shapes',
                            false,
                            undefined,
                            { statefulSteps: c.kind === 'stateful-image' ? 4 : 0, mesh: c.mesh || null },
                        )
                        if (backend === 'webgl2') catalogWebgl2Frames.set(key, view)

                        if (c.kind === 'image' || c.kind === 'stateful-image') {
                            const scores = orientationScores(view, cpuCatalogShapesFeatures)
                            const v = classifyOrientation(scores)
                            if (v !== 'upright') {
                                throw new Error(`${label}: expected upright, got ${v} (${JSON.stringify(scores)})`)
                            }
                        } else if (c.kind === 'reference') {
                            const refView = await frame(c.refDsl, [], 2, c.image || 'shapes')
                            // Crop to the lit interior square of the reference volume so the
                            // symmetric outer background silhouette does not inflate non-identity scores.
                            let x0 = catalogSize
                            let x1 = -1
                            let y0 = catalogSize
                            let y1 = -1
                            for (let y = 0; y < catalogSize; y++) for (let x = 0; x < catalogSize; x++) {
                                const rgb = at(refView, x, y)
                                if (rgb[0] + rgb[1] + rgb[2] < 24) continue
                                if (x < x0) x0 = x
                                if (x > x1) x1 = x
                                if (y < y0) y0 = y
                                if (y > y1) y1 = y
                            }
                            assert.ok(x1 > x0 + 32 && y1 > y0 + 32, `${label}: reference volume must have lit interior`)
                            const padX = Math.ceil((x1 - x0 + 1) * 0.12)
                            const padY = Math.ceil((y1 - y0 + 1) * 0.12)
                            const side = Math.min(x1 - x0 + 1 - 2 * padX, y1 - y0 + 1 - 2 * padY)
                            const cx0 = Math.floor((x0 + x1 + 1 - side) / 2)
                            const cy0 = Math.floor((y0 + y1 + 1 - side) / 2)
                            const croppedView = cropImage(view, cx0, cy0, cx0 + side, cy0 + side)
                            const croppedRef = cropImage(refView, cx0, cy0, cx0 + side, cy0 + side)
                            const scores = orientationScores(croppedView, imageFeatures(croppedRef))
                            const v = classifyOrientation(scores)
                            if (v !== 'upright') {
                                throw new Error(`${label}: expected upright vs reference geometry, got ${v} (${JSON.stringify(scores)})`)
                            }
                        } else if (c.kind === 'remap') {
                            const oracle = REMAP_ORACLES[c.remapId]
                            const scores = remapOrientationScores(view, cpuCatalogShapes, oracle)
                            const v = classifyOrientation(scores)
                            if (v !== 'upright') {
                                throw new Error(`${label}: authored remap failed (${v}, ${JSON.stringify(scores)})`)
                            }
                            if (backend === 'webgpu' && catalogWebgl2Frames.has(key)) {
                                const glRef = catalogWebgl2Frames.get(key)
                                const diff = meanAbsDiff(view, glRef)
                                if (diff > 4) {
                                    const xScores = orientationScores(view, glRef)
                                    if (classifyOrientation(xScores) !== 'upright') {
                                        throw new Error(`${label}: WebGPU disagrees with WebGL2 (diff ${diff.toFixed(2)}, ${JSON.stringify(xScores)})`)
                                    }
                                }
                            }
                        } else if (c.kind === 'cells') {
                            const mean = (x0, y0, x1, y1, ch) => {
                                let s = 0
                                for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) s += view.data[(y * catalogSize + x) * 4 + ch]
                                return s / ((x1 - x0) * (y1 - y0))
                            }
                            for (const [x0, y0, x1, y1] of c.cells) {
                                const mx = (x0 + x1) >> 1
                                const my = (y0 + y1) >> 1
                                const greenRight = mean(mx, y0, x1, y1, 1) - mean(x0, y0, mx, y1, 1)
                                const blueTop = mean(x0, y0, x1, my, 2) - mean(x0, my, x1, y1, 2)
                                if (!(greenRight > 40 && blueTop > 40)) {
                                    throw new Error(`${label}: cell [${x0},${y0},${x1},${y1}] not upright (greenRight ${greenRight.toFixed(1)}, blueTop ${blueTop.toFixed(1)})`)
                                }
                            }
                        } else if (c.kind === 'quadrant') {
                            const base = await frame(c.dsl, [], 2, 'black')
                            const q = { topLeft: 0, topRight: 0, bottomLeft: 0, bottomRight: 0 }
                            const qPixels = (catalogSize * catalogSize) / 4 * 3
                            for (let y = 0; y < catalogSize; y++) for (let x = 0; x < catalogSize; x++) {
                                const i = (y * catalogSize + x) * 4
                                const d = Math.abs(view.data[i] - base.data[i]) +
                                    Math.abs(view.data[i + 1] - base.data[i + 1]) +
                                    Math.abs(view.data[i + 2] - base.data[i + 2])
                                q[(y < catalogSize / 2 ? 'top' : 'bottom') + (x < catalogSize / 2 ? 'Left' : 'Right')] += d / qPixels
                            }
                            const sorted = Object.entries(q).sort((a, b) => b[1] - a[1])
                            if (!(sorted[0][0] === 'topLeft' && sorted[0][1] > 1 && sorted[0][1] >= 2 * sorted[1][1])) {
                                throw new Error(`${label}: control map change not localized to top-left (${JSON.stringify(q)})`)
                            }
                        } else if (c.kind === 'cube-front' || c.kind === 'cube-above' || c.kind === 'cube-above-grid') {
                            const greener = (r, g) => g - r
                            const across = litMean(view, catalogSize * 5 / 8, 0, catalogSize, catalogSize, greener) - litMean(view, 0, 0, catalogSize * 3 / 8, catalogSize, greener)
                            if (!(across > 32)) {
                                throw new Error(`${label}: image right (+X) must be screen right (green-red right-left ${across.toFixed(1)})`)
                            }
                            if (c.kind === 'cube-above' || c.kind === 'cube-above-grid') {
                                const bluer = (r, g, b) => b - r
                                const down = litMean(view, 0, 0, catalogSize, catalogSize * 3 / 8, bluer) - litMean(view, 0, catalogSize * 5 / 8, catalogSize, catalogSize, bluer)
                                if (!(down > 32)) {
                                    throw new Error(`${label}: image top (-Z) must be screen top (blue-red top-bottom ${down.toFixed(1)})`)
                                }
                            }
                        } else if (c.kind === 'mesh3d-front' || c.kind === 'mesh3d-above') {
                            const center = litCentroid(view)
                            if (!center) {
                                throw new Error(`${label}: mesh rendered no lit pixels`)
                            }
                            if (!(center.cx > catalogSize * 0.55)) {
                                throw new Error(`${label}: +X offset must land on screen right (cx=${center.cx.toFixed(1)} of ${catalogSize})`)
                            }
                            if (!(center.cy < catalogSize * 0.45)) {
                                const axisLabel = c.kind === 'mesh3d-above' ? '-Z offset seen from above' : '+Y offset seen from front'
                                throw new Error(`${label}: ${axisLabel} must land on screen top (cy=${center.cy.toFixed(1)} of ${catalogSize}, top-row-first)`)
                            }
                        } else if (c.kind === 'agree' || c.kind === 'exempt-agree') {
                            if (backend === 'webgpu' && catalogWebgl2Frames.has(key)) {
                                const glRef = catalogWebgl2Frames.get(key)
                                const diff = meanAbsDiff(view, glRef)
                                if (diff > 4) {
                                    const xScores = orientationScores(view, glRef)
                                    const v = classifyOrientation(xScores)
                                    if (v.startsWith('FLIPPED:')) {
                                        throw new Error(`${label}: WebGPU orientation flipped vs WebGL2 (${v}, diff ${diff.toFixed(2)}, ${JSON.stringify(xScores)})`)
                                    }
                                }
                            }
                        }

                        if (errorRef.list.length > 0) {
                            throw new Error(`${label}: console errors: ${errorRef.list[0]}`)
                        }
                        console.log(`PASS CATALOG ${label}`)
                    } catch (error) {
                        recordCatalogFailure(c.id, error.message)
                        console.log(`CATALOG_FAIL ${error.message}`)
                    }
                }
            } finally {
                await page.close()
            }
        }
    }
} finally {
    await browser.close()
    await releaseServer()
}

const catalogFailingIds = [...catalogFailureDetails.keys()].sort()

if (recordExpected) {
    const wavePath = path.join(root, W25_WAVES_RELATIVE)
    const existing = readW25Waves(root, W25_WAVES_RELATIVE)
    const updated = await buildW25WaveDocument(root, {
        ...existing,
        expectedFailures: {
            ...(existing?.expectedFailures || {}),
            coordinates: catalogFailingIds,
        },
    })
    fs.writeFileSync(wavePath, `${JSON.stringify(updated, null, 2)}\n`)
    console.log(`RECORDED expectedFailures.coordinates (${catalogFailingIds.length}): ${JSON.stringify(catalogFailingIds)}`)
} else if (!skipCatalog) {
    const evaluation = evaluateCoordinateFailures(catalogFailingIds, root)
    if (evaluation.expected.length > 0) {
        console.log(`EXPECTED_FAILURES coordinates (${evaluation.expected.length}): ${evaluation.expected.join(', ')}`)
    }
    if (!evaluation.ok) {
        for (const id of evaluation.unexpected) {
            for (const msg of catalogFailureDetails.get(id) || []) {
                coreFailures.push(msg)
            }
        }
    }
}

assert.deepEqual(coreFailures, [], `${coreFailures.length} orientation case(s) failed`)
