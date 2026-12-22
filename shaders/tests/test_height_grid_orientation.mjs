#!/usr/bin/env node
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { isReadbackPerformanceWarning } from '../../scripts/lib/shader-parity-attestation.mjs'
import {
    classifyOrientation,
    cropImage,
    generateAsymmetricCubeReference,
    generateAsymmetricReference,
    generateUvReference,
    meanAbsDiffRgb,
    orientationScores,
    resizeImage,
    transformImage,
} from '../../scripts/lib/w25-coordinates.mjs'

// Seen from directly above, heightGrid shows its diffuse image as authored:
// image right is screen right (+X) and image top is screen top (-Z), with no
// mirror, and in the proportions of the frame. Checks both uvMap (with
// absolute gradient signs anchored to CPU-authored reference bytes) and
// independent CPU-authored asymmetric diffuse images (breaking all symmetries,
// plus mirror-mutation rejection on both backends).
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
process.env.SHADE_PROJECT_ROOT = root
const effectsDir = process.env.SHADE_EFFECTS_DIR
if (!effectsDir) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')
const option = name => {
    const i = process.argv.indexOf(name)
    return i >= 0 ? process.argv[i + 1] : null
}
const backendArg = option('--backend')
if (backendArg) assert.ok(['webgl2', 'webgpu'].includes(backendArg), `unknown backend ${backendArg}`)
const backends = backendArg ? [backendArg] : ['webgl2', 'webgpu']

const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')
const baseUrl = await acquireServer(undefined, root, effectsDir)
const browser = await launchShaderTestBrowser()

// A square frame, a wide one and a tall one.
const frames = [
    { width: 128, height: 128, gridScale: 80, stateSize: 'x128' },
    { width: 256, height: 128, gridScale: 80, stateSize: 'x64' },
    { width: 128, height: 256, gridScale: 50, stateSize: 'x128' },
]

// The box of the lit pixels of a frame.
const litBox = png => {
    const box = { x0: png.width, x1: -1, y0: png.height, y1: -1 }
    for (let y = 0; y < png.height; y++) {
        for (let x = 0; x < png.width; x++) {
            const i = (y * png.width + x) * 4
            if (png.data[i] + png.data[i + 1] + png.data[i + 2] < 24) continue
            box.x0 = Math.min(box.x0, x); box.x1 = Math.max(box.x1, x)
            box.y0 = Math.min(box.y0, y); box.y1 = Math.max(box.y1, y)
        }
    }
    assert.ok(box.x1 >= box.x0, 'the frame must contain lit pixels')
    return { ...box, width: box.x1 - box.x0 + 1, height: box.y1 - box.y0 + 1 }
}

// Points inside the box, toward all four corners. Each sample averages the lit
// pixels of a 7 by 7 window, so the gaps between particles do not count.
const sample = (png, box) => {
    const dx = Math.round(box.width * 0.27)
    const dy = Math.round(box.height * 0.27)
    const corners = {
        topLeft: [box.x0 + dx, box.y0 + dy],
        topRight: [box.x1 - dx, box.y0 + dy],
        bottomLeft: [box.x0 + dx, box.y1 - dy],
        bottomRight: [box.x1 - dx, box.y1 - dy],
    }
    return Object.fromEntries(Object.entries(corners).map(([name, [cx, cy]]) => {
        const sum = [0, 0, 0]
        let lit = 0
        for (let y = cy - 3; y <= cy + 3; y++) {
            for (let x = cx - 3; x <= cx + 3; x++) {
                const i = (y * png.width + x) * 4
                if (png.data[i] + png.data[i + 1] + png.data[i + 2] === 0) continue
                for (let c = 0; c < 3; c++) sum[c] += png.data[i + c]
                lit++
            }
        }
        assert.ok(lit > 0, `${name}: the sample window must contain lit pixels`)
        return [name, sum.map(value => value / lit)]
    }))
}

const across = rgb => rgb.topRight[0] - rgb.topLeft[0]
const down = rgb => rgb.bottomLeft[1] - rgb.topLeft[1]

// Every backend and frame is measured before the verdict on the proportions.
const outOfProportion = []
try {
    for (const backend of backends) {
        for (const { width, height, gridScale, stateSize } of frames) {
            const cpuUv = generateUvReference(width, height)
            const cpuCube = generateAsymmetricCubeReference(width, height)
            const cpuShapes = generateAsymmetricReference(width, height)
            const cpuShapesMirrorX = transformImage(cpuShapes, 'mirrorX')
            const cpuShapesFlipY = transformImage(cpuShapes, 'flipY')
            const mediaPayload = {
                cube: Buffer.from(cpuCube.data).toString('base64'),
                shapes: Buffer.from(cpuShapes.data).toString('base64'),
                shapesMirrorX: Buffer.from(cpuShapesMirrorX.data).toString('base64'),
                shapesFlipY: Buffer.from(cpuShapesFlipY.data).toString('base64'),
            }

            const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 })
            const errors = []
            page.on('pageerror', error => errors.push(error.message))
            page.on('console', message => {
                if (isReadbackPerformanceWarning(message.type(), message.text())) return
                if (['error', 'warning'].includes(message.type())) errors.push(message.text())
            })
            try {
                await page.goto(`${baseUrl}/effects/manifest.json`)
                await page.setContent(`<link rel="icon" href="data:,"><style>body{margin:0;background:#000}canvas{display:block}</style><canvas width="${width}" height="${height}"></canvas>`)
                await page.evaluate(async ({ baseUrl, backend, width, height, mediaPayload }) => {
                    const { CanvasRenderer } = await import(`${baseUrl}/shaders/src/index.js`)
                    window.renderer = new CanvasRenderer({ canvas: document.querySelector('canvas'), width, height,
                        basePath: baseUrl, useBundles: true, bundlePath: `${baseUrl}/effects`, preferWebGPU: backend === 'webgpu' })
                    await renderer.loadManifest()
                    await renderer.loadEffects(['synth/testPattern', 'synth/solid', 'synth/media', 'render/pointsEmit', 'points/heightGrid',
                        'render/pointsRender'])
                    const decodeCanvas = b64 => {
                        const raw = atob(b64)
                        const bytes = new Uint8ClampedArray(raw.length)
                        for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
                        const canvas = document.createElement('canvas')
                        canvas.width = width
                        canvas.height = height
                        canvas.getContext('2d').putImageData(new ImageData(bytes, width, height), 0, 0)
                        return canvas
                    }
                    window.mediaCanvases = Object.fromEntries(
                        Object.entries(mediaPayload).map(([k, v]) => [k, decodeCanvas(v)]),
                    )
                }, { baseUrl, backend, width, height, mediaPayload })

                async function frame(dsl, media = null) {
                    const name = await page.evaluate(async ({ dsl, media }) => {
                        await renderer.dispose()
                        await renderer.compile(dsl)
                        renderer.stop()
                        await renderer.render(0)
                        if (media) {
                            for (const pass of renderer.pipeline.graph.passes.filter(p => p.effectFunc === 'media')) {
                                renderer.updateTextureFromSource('imageTex_step_' + pass.stepIndex, window.mediaCanvases[media], { flipY: false })
                            }
                            if (renderer.pipeline.hasSimulation) renderer.pipeline.resetSimulation(0)
                        }
                        for (let i = 0; i < 4; i++) await renderer.render(0)
                        await renderer.pipeline.backend.device?.queue.onSubmittedWorkDone()
                        return renderer.pipeline.backend.getName().toLowerCase()
                    }, { dsl, media })
                    assert.equal(name, backend, 'requested backend must execute')
                    const png = PNG.sync.read(await page.locator('canvas').screenshot())
                    const box = litBox(png)
                    return { png, box, rgb: sample(png, box) }
                }

                const label = `${backend} ${width} x ${height}`

                // 1. uvMap anchored directly to CPU-authored bytes with absolute signs
                const imageFrame = await frame('search synth\ntestPattern(pattern: uvMap).write(o0)\nrender(o0)')
                const uvDiff = meanAbsDiffRgb(imageFrame.png, cpuUv)
                assert.ok(uvDiff <= 2, `${label}: uvMap must match CPU-authored reference (diff ${uvDiff.toFixed(2)})`)
                const image = imageFrame.rgb
                assert.ok(across(image) > 48, `${label}: uvMap reference must increase red left-to-right (got ${across(image).toFixed(1)})`)
                assert.ok(down(image) < -48, `${label}: uvMap reference must decrease green top-to-bottom (got ${down(image).toFixed(1)})`)

                // Seen from above: content turned +90 degrees about X under the
                // program camera at Z=2.
                const rendererCall = 'pointsRender(viewMode: perspective, rotation: [90.000210, 0, 0], density: 100, intensity: 0, inputIntensity: 0)'
                const { box, rgb: view } = await frame(`search synth, points, render
camera(pos: [0, 0, 2], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2)
testPattern(pattern: uvMap).write(o1)
solid(color: #ffffff).pointsEmit(stateSize: ${stateSize}).heightGrid(gridScale: ${gridScale}, heightScale: 0, diffuseTex: read(o1)).${rendererCall}.write(o0)
render(o0)`)

                assert.ok(box.x0 > 0 && box.y0 > 0 && box.x1 < width - 1 && box.y1 < height - 1,
                    `${label}: the grid must fit inside the frame (x ${box.x0} to ${box.x1}, y ${box.y0} to ${box.y1})`)
                assert.ok(across(view) > 32,
                    `${label}: seen from above, image right (+X) must be screen right (red ${view.topLeft[0].toFixed(1)} -> ${view.topRight[0].toFixed(1)})`)
                assert.ok(down(view) < -32,
                    `${label}: seen from above, image top (-Z) must be screen top (green ${view.topLeft[1].toFixed(1)} -> ${view.bottomLeft[1].toFixed(1)})`)

                // 2. Asymmetric 4-corner CPU-authored cube diffuse image: all 4 quadrants match
                const mediaDsl = `search synth, points, render
camera(pos: [0, 0, 2], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2)
media(imageSize: [${width}, ${height}]).write(o1)
solid(color: #ffffff).pointsEmit(stateSize: ${stateSize}).heightGrid(gridScale: ${gridScale}, heightScale: 0, diffuseTex: read(o1)).${rendererCall}.write(o0)
render(o0)`
                const cubeView = (await frame(mediaDsl, 'cube')).rgb
                // TL = magenta (high R, low G, high B), TR = white (high R, high G, high B),
                // BL = red (high R, low G, low B), BR = yellow (high R, high G, low B)
                assert.ok(cubeView.topRight[1] - cubeView.topLeft[1] > 64 && cubeView.bottomRight[1] - cubeView.bottomLeft[1] > 64,
                    `${label}: asymmetric cube diffuse must keep green on right half (${JSON.stringify(cubeView)})`)
                assert.ok(cubeView.topLeft[2] - cubeView.bottomLeft[2] > 64 && cubeView.topRight[2] - cubeView.bottomRight[2] > 64,
                    `${label}: asymmetric cube diffuse must keep blue on top half (${JSON.stringify(cubeView)})`)

                // 3. Asymmetric shapes CPU diffuse image scored across all dihedral orientations
                const shapesFrame = await frame(mediaDsl, 'shapes')
                const cropped = cropImage(shapesFrame.png, shapesFrame.box.x0, shapesFrame.box.y0, shapesFrame.box.x1 + 1, shapesFrame.box.y1 + 1)
                const refScaled = resizeImage(cpuShapes, cropped.width, cropped.height)
                const shapesScores = orientationScores(cropped, refScaled)
                assert.equal(classifyOrientation(shapesScores), 'upright',
                    `${label}: asymmetric shapes diffuse must render upright (${JSON.stringify(shapesScores)})`)

                // 4. Mirror-mutation rejection on square frame: flipped diffuse must be caught
                if (width === height) {
                    for (const [mediaKey, expectedVerdict] of [
                        ['shapesMirrorX', 'FLIPPED:mirrorX'],
                        ['shapesFlipY', 'FLIPPED:flipY'],
                    ]) {
                        const mutFrame = await frame(mediaDsl, mediaKey)
                        const mutCrop = cropImage(mutFrame.png, mutFrame.box.x0, mutFrame.box.y0, mutFrame.box.x1 + 1, mutFrame.box.y1 + 1)
                        const mutRef = resizeImage(cpuShapes, mutCrop.width, mutCrop.height)
                        const mutScores = orientationScores(mutCrop, mutRef)
                        assert.equal(classifyOrientation(mutScores), expectedVerdict,
                            `${label}: mirror-mutation diffuse (${mediaKey}) must fail as ${expectedVerdict} (got ${JSON.stringify(mutScores)})`)
                    }
                }

                const shape = width / height
                if (Math.abs(box.width / box.height - shape) > shape * 0.1) {
                    outOfProportion.push(`${label}: seen from above, the grid is ${box.width} by ${box.height} pixels, and its frame is ${width} by ${height}`)
                }
                assert.deepEqual(errors, [], `${backend} console must be clean`)
            } finally {
                await page.close()
            }
        }
        if (!outOfProportion.some(line => line.startsWith(backend))) {
            console.log(`PASS heightGrid seen from above shows its asymmetric diffuse images upright, in the frame's proportions (${backend})`)
        }
    }
    assert.deepEqual(outOfProportion, [])
} finally {
    await browser.close()
    await releaseServer()
}
