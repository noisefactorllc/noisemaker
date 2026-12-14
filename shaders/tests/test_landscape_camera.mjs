import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import landscape from '../effects/render/renderLandscape3d/definition.js'
import pointsRender from '../effects/render/pointsRender/definition.js'
import pointsBillboardRender from '../effects/render/pointsBillboardRender/definition.js'
import { mat4 } from '../src/scene/linalg.js'
import { lookAtMatrix } from '../src/scene/math.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const artifacts = process.env.LANDSCAPE_CAMERA_ARTIFACTS
if (artifacts) fs.mkdirSync(artifacts, { recursive: true })
// The landscape reads the program camera (design Section 7). Its own inputs are
// model and image transforms: rotation in degrees and translation in world units.
for (const key of ['rotateX', 'rotateY', 'rotateZ', 'viewScale', 'posX', 'posY', 'posZ', 'fieldOfView'])
    assert.equal(landscape.globals[key], undefined, `${key} is replaced by the program camera's inputs`)
assert.deepEqual([landscape.globals.rotation.type, landscape.globals.rotation.min, landscape.globals.rotation.max], ['vec3', 0, 360])
assert.deepEqual([landscape.globals.translation.type, landscape.globals.translation.min, landscape.globals.translation.max], ['vec3', -100, 100])
// The renderers on the program camera agree on the inputs they share.
const onContract = { 'render/renderLandscape3d': landscape, 'render/pointsRender': pointsRender, 'render/pointsBillboardRender': pointsBillboardRender }
for (const def of [pointsRender, pointsBillboardRender]) {
    for (const key of ['rotateX', 'rotateY', 'rotateZ', 'viewScale', 'posX', 'posY', 'posZ', 'fieldOfView'])
        assert.equal(def.globals[key], undefined, `${def.func}: ${key} is replaced by the program camera's inputs`)
}
for (const key of ['rotation', 'translation', 'zoom']) {
    const specs = Object.values(onContract).map(def => def.globals[key])
    for (const field of ['type', 'min', 'max', 'uniform']) assert.equal(new Set(specs.map(spec => spec[field])).size, 1, `${key}.${field} agrees`)
}
assert.deepEqual(landscape.globals.viewMode.choices, { ortho: 1, perspective: 2 })
assert.equal(landscape.globals.viewMode.default, 1, 'a new program starts orthographic')
assert.deepEqual(Object.keys(landscape.globals).slice(0, 13), ['volumeSize', 'threshold', 'densitySource', 'zoom', 'panX', 'panY',
    'lightDirection', 'ambient', 'diffuseIntensity', 'specularIntensity', 'bgColor', 'bgAlpha', 'viewMode'])
// A ray just off the -Z axis enters the volume through its X face. In world
// units its X direction is above the slab test's parallel limit. The ray
// parameter's direction is forty times smaller, so the limit must scale with it.
// Each shader's slab test, in binary32, from that shader's own constants: the
// program camera at (0, 0, 10) looking at (2e-7, 0, 0), no rotation, a
// translation of (1 + 2^-23, 0, 0) and a 32-cell volume.
{
    const f = Math.fround
    const view = mat4.create()
    lookAtMatrix(view, [0, 0, 10], [0.0000002, 0, 0], [0, 1, 0])
    const ray = [-view[2], -view[6], -view[10]]
    const size = 32
    const origin = [f(f(f(f(0 - f(1.0000001192092896)) * 0.5) + 0.5) * size), size / 2, f(f(f(f(10 - 0) * 0.5) + 0.5) * size)]
    for (const file of ['glsl/landscape.glsl', 'wgsl/landscape.wgsl']) {
        const source = fs.readFileSync(path.join(root, 'shaders/effects/render/renderLandscape3d', file), 'utf8')
        const test = source.match(/abs\((\w+)\[axis\]\) < ([\w.+-]+)\)/)
        assert.ok(test, `${file}: the slab test compares each direction component with a limit`)
        const named = /^\d/.test(test[2]) ? null : source.match(new RegExp(`const (?:float )?${test[2]}(?:: f32)? = ([\\d.e+-]+);`))
        const limit = Number(named ? named[1] : test[2])
        const scale = source.match(new RegExp(`(?:vec3|let) ${test[1]} = pin3\\(\\w+(?:\\(worldRay\\))? \\* \\((size / 80\\.0|0\\.5 \\* size)\\)\\);`))
        assert.ok(scale && Number.isFinite(limit), `${file}: the scale of the tested direction and the parallel limit are known`)
        const factor = scale[1] === 'size / 80.0' ? f(size / 80) : f(0.5 * size)
        const tested = ray.map(v => f(v * factor))
        assert.ok(Math.abs(tested[0]) >= limit, `${file}: an X direction of ${tested[0]} must not count as parallel (limit ${limit})`)
        const direction = ray.map(v => f(v * f(size / 80)))
        const slab = axis => [f(-origin[axis] / direction[axis]), f(f(size - origin[axis]) / direction[axis])]
        const [x, z] = [slab(0), slab(2)]
        assert.ok(Math.max(Math.min(...x), Math.min(...z)) < Math.min(Math.max(...x), Math.max(...z)), `${file}: the ray enters the volume`)
    }
}
process.env.SHADE_PROJECT_ROOT = root
process.env.SHADE_EFFECTS_DIR = path.join(root, 'shaders/effects')
const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')
const baseUrl = await acquireServer(undefined, root, process.env.SHADE_EFFECTS_DIR)
const browser = await launchShaderTestBrowser()
const width = 160, height = 128
const captures = new Map()
// 1.x's default placement, migrated (design Section 8.2): rotateX 0.3 radians,
// the content 2 world units in front of the camera as 1.x's camera at Z = 80
// units put it, under the default program camera at (0, 0, 5) with a 60 degree
// field of view, and 1.x's view scale of 0.8 as the zoom.
const placement = { rotation: [17.1887, 0, 0], translation: [0, 0, 3], zoom: 0.8 }

function bounds(pixels) {
    let left = width, right = -1, top = height, bottom = -1, count = 0
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        if (pixels[(y * width + x) * 4 + 3] === 0) continue
        left = Math.min(left, x); right = Math.max(right, x)
        top = Math.min(top, y); bottom = Math.max(bottom, y); count++
    }
    return { left, right, top, bottom, count }
}

// Independent forward projection of the eight corners of voxel (10, 0, 6), in
// the volume's [-40, 40] units, which are the world cube [-1, 1]^3. The content
// turns X, then Y, then Z, in degrees, then moves by translation; the default
// program camera at (0, 0, 5) looks down -Z with a 60 degree field of view.
function projectedBounds(overrides) {
    const c = { panX: 0, panY: 0, ...placement, ...overrides }
    const [ax, ay, az] = c.rotation.map(d => d * Math.PI / 180)
    const points = []
    for (const x of [10, 15]) for (const y of [-40, -35]) for (const z of [-10, -5]) {
        let p = [x / 40, y / 40, z / 40]
        p = [p[0], p[1] * Math.cos(ax) - p[2] * Math.sin(ax), p[1] * Math.sin(ax) + p[2] * Math.cos(ax)]
        p = [p[0] * Math.cos(ay) + p[2] * Math.sin(ay), p[1], -p[0] * Math.sin(ay) + p[2] * Math.cos(ay)]
        p = [p[0] * Math.cos(az) - p[1] * Math.sin(az), p[0] * Math.sin(az) + p[1] * Math.cos(az), p[2]]
        p = p.map((v, i) => v + c.translation[i])
        const scale = c.zoom * height / (2 * Math.tan(30 * Math.PI / 180) * (5 - p[2]))
        points.push([width / 2 + p[0] * scale - c.panX * height,
            height / 2 - p[1] * scale + c.panY * height])
    }
    return { left: Math.min(...points.map(p => p[0])), right: Math.max(...points.map(p => p[0])),
        top: Math.min(...points.map(p => p[1])), bottom: Math.max(...points.map(p => p[1])) }
}

try {
    for (const backend of ['webgl2', 'webgpu']) {
        const page = await browser.newPage({ viewport: { width, height } })
        const errors = []
        page.on('pageerror', e => errors.push(e.message))
        page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
        await page.goto(`${baseUrl}/shaders/tests/blank.html`)
        await page.setContent(`<style>body{margin:0}canvas{display:block}</style><canvas width="${width}" height="${height}"></canvas>`)
        await page.evaluate(async ({ baseUrl, backend, width, height }) => {
            const { CanvasRenderer } = await import(`${baseUrl}/shaders/src/index.js`)
            window.cameraRenderer = new CanvasRenderer({ canvas: document.querySelector('canvas'), width, height,
                basePath: `${baseUrl}/shaders`, preferWebGPU: backend === 'webgpu' })
            await cameraRenderer.loadManifest()
            await cameraRenderer.loadEffects(['synth/solid', 'synth/testPattern', 'synth3d/heightmap3d', 'render/renderLandscape3d'])
        }, { baseUrl, backend, width, height })
        async function frame(name, dsl, singleVoxel = false) {
            const actualBackend = await page.evaluate(async ({ dsl, singleVoxel }) => {
                const r = cameraRenderer
                await r.compile(dsl); r.stop(); await r.render(0)
                if (singleVoxel) {
                    // On this 160 by 128 frame the terrain is 16 columns wide and 12 deep, centered
                    // in the volume. Texture row 10, counted from the image's bottom row, is the row
                    // that heightmap3d samples for the columns at z = 6.
                    const source = document.createElement('canvas'); source.width = 16; source.height = 16
                    const ctx = source.getContext('2d'); ctx.fillStyle = 'white'; ctx.fillRect(10, 10, 1, 1)
                    const surface = r.pipeline.surfaces.get('o1')
                    for (const id of [surface.read, surface.write]) r.updateTextureFromSource(id, source, { flipY: false })
                }
                await r.render(0); await r.render(0)
                await r.pipeline.backend.device?.queue.onSubmittedWorkDone()
                const pass = r.pipeline.graph.passes.find(p => p.effectFunc === 'renderLandscape3d')
                const program = r.pipeline.backend.programs.get(pass.program)
                return {
                    name: r.pipeline.backend.getName().toLowerCase(),
                    defines: r.pipeline.graph.programs[pass.program].defines,
                    uniforms: program.uniforms ? Object.keys(program.uniforms) : program.packedUniformLayout.layout.map(field => field.name)
                }
            }, { dsl, singleVoxel })
            assert.equal(actualBackend.name, backend)
            const perspective = dsl.includes('viewMode: perspective')
            assert.equal(actualBackend.defines.VIEW_MODE, perspective ? 2 : 1,
                'projection must be baked into a distinct shader variant')
            assert.ok(!actualBackend.uniforms.includes('viewMode'), 'projection must not remain a runtime uniform')
            assert.ok(!actualBackend.uniforms.includes('densitySource'), 'diffuse channels must never select occupancy')
            if (backend === 'webgl2') {
                // Each projection reads only its own view global.
                assert.ok(!actualBackend.uniforms.includes(perspective ? 'viewOrthoHeight' : 'viewTanHalfFov'),
                    'the inactive projection\'s view global must be pruned')
                for (const key of ['rotation', 'translation', 'viewMatrix', 'viewPosition'])
                    assert.ok(actualBackend.uniforms.includes(key), `${key} acts in both projections`)
            }
            const png = await page.locator('canvas').screenshot({ omitBackground: true })
            const pixels = PNG.sync.read(png).data
            if (artifacts) {
                fs.writeFileSync(path.join(artifacts, `${backend}-${name}.png`), png)
                fs.writeFileSync(path.join(artifacts, `${name}.dsl`), dsl)
            }
            if (backend === 'webgl2') captures.set(name, pixels)
            else assert.deepEqual(pixels, captures.get(name), `${name}: displayed pixels must match exactly across GPU backends`)
            return pixels
        }
        {
            const oldCall = `search synth, synth3d, render\nheightmap3d(heightTex: testPattern(pattern: gradient), colorTex: testPattern(pattern: colorBars), volumeSize: x16).renderLandscape3d(64, 0.5, geometry, 1.4, 0.1, -0.18).write(o0)\nrender(o0)`
            const positional = await frame('legacy-positional', oldCall)
            const named = await frame('legacy-keyword', oldCall.replace('64, 0.5, geometry, 1.4, 0.1, -0.18', 'volumeSize: 64, threshold: 0.5, densitySource: geometry, zoom: 1.4, panX: 0.1, panY: -0.18'))
            assert.deepEqual(positional, named, 'existing positional arguments must preserve their meaning')
            const value = v => Array.isArray(v) ? `vec3(${v.join(', ')})` : v
            const makeDsl = (args, color = '#00ffff', full = false) => `search synth, synth3d, render\nheightmap3d(heightTex: ${full ? 'solid(color: #ffffff)' : 'read(o1)'}, colorTex: solid(color: ${color}), volumeSize: x16, heightScale: ${full ? 1 : 0.0625}).renderLandscape3d(viewMode: perspective, ambient: 1, diffuseIntensity: 0, specularIntensity: 0, bgAlpha: 0${Object.entries({ ...placement, ...args }).map(([k, v]) => `, ${k}: ${value(v)}`).join('')}).write(o0)\nrender(o0)`
            // 1.x's cases, migrated: posY 24 is a translation y of 0.6.
            const up = { translation: [0, 0.6, 3] }
            const cases = { default: {}, axisAligned: { rotation: [0, 0, 0] }, rotateY: { rotation: [17.1887, 34.3775, 0] },
                rotateZ: { rotation: [17.1887, 0, 22.9183] }, combined: { rotation: [22.9183, 40.107, 11.4592] },
                translateX: { translation: [0.3, 0.6, 3] }, translateY: { translation: [0, 0.45, 3] },
                translateZ: { translation: [0, 0.6, 2.25] }, zoom: { zoom: 1.04 }, panX: { panX: 0.12 }, panY: { panY: 0.12 } }
            for (const [name, args] of Object.entries(cases)) {
                const camera = { ...up, ...args }
                const pixels = await frame(name, makeDsl(camera), true)
                const actual = bounds(pixels), expected = projectedBounds(camera)
                assert.ok(actual.count > 0, `${name}: no voxel was rendered`)
                for (const key of ['left','right','top','bottom']) assert.ok(Math.abs(actual[key] - expected[key]) < 2,
                    `${backend} ${name}.${key}: actual ${actual[key]}, expected ${expected[key]}`)
            }
            const black = await frame('black', makeDsl(up, '#000000'), true)
            assert.deepEqual(bounds(black), bounds(captures.get('default')), 'diffuse RGB must not affect occupancy')
            const ignoredSelector = await frame('ignored-density-selector', makeDsl({ ...up, densitySource: 1 }, '#000000'), true)
            assert.deepEqual(ignoredSelector, black, 'legacy selector values must never derive occupancy from diffuse RGB')
            const orthoBlack = await frame('black-ortho', makeDsl({}, '#000000').replace('viewMode: perspective', 'viewMode: ortho'), true)
            const orthoColor = await frame('color-ortho', makeDsl({}).replace('viewMode: perspective', 'viewMode: ortho'), true)
            assert.ok(bounds(orthoBlack).count > 0, 'black diffuse voxels must remain visible in orthographic mode')
            assert.deepEqual(bounds(orthoBlack), bounds(orthoColor), 'orthographic occupancy must not depend on diffuse RGB')
            const inside = await frame('camera-inside', makeDsl({ rotation: [0, 0, 0], translation: [0, 0, 5] }, '#00ffff', true))
            assert.equal(bounds(inside).count, width * height, 'near-plane clipping inside an occupied volume must remain defined')
            const behind = await frame('behind-camera', makeDsl({ rotation: [0, 0, 0], translation: [0, 0, 7] }, '#00ffff', true))
            assert.equal(bounds(behind).count, 0, 'geometry behind the camera must not be rendered')
            const rotatedLightDsl = makeDsl({ rotation: [0, 180, 0], translation: [0, 0, 2], lightDirection: [0, 0, 1] }, '#ffffff', true)
                .replace('ambient: 1, diffuseIntensity: 0', 'ambient: 0, diffuseIntensity: 1')
            const rotatedLight = await frame('rotated-world-light', rotatedLightDsl)
            const center = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4
            assert.deepEqual(Array.from(rotatedLight.subarray(center, center + 4)), [255,255,255,255],
                'a rotated cube face pointing at the world light must remain fully lit')
            const terrainDsl = `search synth, synth3d, render\nheightmap3d(heightTex: testPattern(pattern: gradient), colorTex: testPattern(pattern: colorBars), volumeSize: x32, heightScale: 0.6, baseHeight: 0.1).renderLandscape3d(viewMode: perspective, rotation: vec3(35.5234, 28.6479, 0), translation: vec3(0, 0.3, 3), zoom: 0.8, lightDirection: vec3(-0.4, 0.85, 0.6)).write(o0)\nrender(o0)`
            const terrain = await frame('lit-terrain', terrainDsl)
            assert.ok(new Set(Array.from({ length: width * height }, (_, i) => terrain.subarray(i * 4, i * 4 + 3).join(','))).size > 20,
                'the lit terrain must contain varying face colors')
            await page.evaluate(async () => {
                const r = cameraRenderer
                const step = r.pipeline.graph.passes.find(p => p.effectFunc === 'renderLandscape3d').stepIndex
                r.applyStepParameterValues({ [`step_${step}`]: { translation: [0.3, 0.3, 3], zoom: 1.2 } })
                await r.render(0)
            })
            const liveCamera = PNG.sync.read(await page.locator('canvas').screenshot({ omitBackground: true })).data
            const freshCamera = await frame('updated-camera', terrainDsl.replace('translation: vec3(0, 0.3, 3), zoom: 0.8', 'translation: vec3(0.3, 0.3, 3), zoom: 1.2'))
            assert.deepEqual(liveCamera, freshCamera, 'live camera controls must match a fresh compile')
            // Projection is structural: switch through a recompile, as the editor
            // does for define parameters. rotation and translation act in both
            // projections, so the orthographic view keeps them.
            await page.evaluate(async dsl => {
                const r = cameraRenderer
                await r.compile(dsl); r.stop(); await r.render(0); await r.render(0)
                await r.pipeline.backend.device?.queue.onSubmittedWorkDone()
            }, terrainDsl.replace('viewMode: perspective', 'viewMode: ortho').replace('translation: vec3(0, 0.3, 3)', 'translation: vec3(0.3, 0.3, 3)'))
            const liveOrtho = PNG.sync.read(await page.locator('canvas').screenshot({ omitBackground: true })).data
            const freshOrtho = await frame('return-to-ortho', terrainDsl.replace('viewMode: perspective', 'viewMode: ortho').replace('translation: vec3(0, 0.3, 3)', 'translation: vec3(0.3, 0.3, 3)'))
            assert.deepEqual(liveOrtho, freshOrtho, 'the orthographic view must keep rotation and translation')
            const unmoved = await frame('ortho-unmoved', terrainDsl.replace('viewMode: perspective', 'viewMode: ortho'))
            assert.equal(Buffer.from(unmoved).equals(Buffer.from(freshOrtho)), false, 'translation must move the orthographic image')
            // The center pixel gives an exact (0,0,-1) ray, including both parallel slab branches.
            await page.evaluate(() => {
                const canvas = document.querySelector('canvas')
                canvas.width = 1; canvas.height = 1
                cameraRenderer.resize(1, 1)
            })
            const parallelHit = await frame('parallel-hit', makeDsl({ rotation: [0, 0, 0] }, '#00ffff', true))
            assert.deepEqual(Array.from(parallelHit), [0,255,255,255], 'parallel rays inside the X/Y slabs must hit')
            const parallelMiss = await frame('parallel-miss', makeDsl({ rotation: [0, 0, 0], translation: [1.25, 0, 3] }, '#00ffff', true))
            assert.equal(parallelMiss[3], 0, 'parallel rays outside a slab must miss')
            // The near-axis ray above enters the 32-cell volume through its X face.
            const nearAxis = makeDsl({ rotation: [0, 0, 0], translation: [1.0000001192092896, 0, 0], volumeSize: 32 }, '#00ffff', true)
                .replace('volumeSize: x16', 'volumeSize: x32')
                .replace('render\n', 'render\ncamera(pos: [0, 0, 10], target: [0.0000002, 0, 0], up: [0, 1, 0], fov: 60, height: 2)\n')
            const nearAxisHit = await frame('near-axis-hit', nearAxis)
            assert.deepEqual(Array.from(nearAxisHit), [0,255,255,255], 'a ray just off an axis that enters the volume must hit')
            // The geometry output holds the view depth over 8 world units and the
            // normal in the world frame, in both projections. A full cube turned
            // 30 degrees about Y shows its +Z face, whose world normal is
            // (sin 30, 0, cos 30), to the centre ray. That ray meets the face at
            // z = 1 / cos 30, so the view depth from the camera at Z = 5 is
            // 5 - 1.1547005.
            for (const projection of ['perspective', 'ortho']) {
                const dsl = makeDsl({ rotation: [0, 30, 0], translation: [0, 0, 0] }, '#00ffff', true)
                    .replace('viewMode: perspective', `viewMode: ${projection}`)
                await frame(`geometry-${projection}`, dsl)
                const geo = await page.evaluate(async () => {
                    const r = cameraRenderer
                    const pass = r.pipeline.graph.passes.find(p => p.effectFunc === 'renderLandscape3d')
                    const read = await r.pipeline.backend.readPixels(pass.outputs.geoOut)
                    return Array.from(read.data.slice(0, 4))
                })
                const expected = [0.5 * 0.5 + 0.5, 0.5, Math.cos(Math.PI / 6) * 0.5 + 0.5, (5 - 1 / Math.cos(Math.PI / 6)) / 8]
                // The target is half float; a byte readback is scaled to [0, 1].
                const bytes = geo.some(v => v > 1.5)
                const values = bytes ? geo.map(v => v / 255) : geo
                const tolerance = bytes ? 3 / 255 : 2e-3
                for (let i = 0; i < 4; i++) assert.ok(Math.abs(values[i] - expected[i]) < tolerance,
                    `${backend} ${projection} geometry channel ${i}: ${values[i]}, expected ${expected[i]}`)
            }
        }
        assert.deepEqual(errors, [], `${backend} console errors`)
        await page.close()
        {
            const editor = await browser.newPage({ viewport: { width: 1280, height: 720 } })
            const editorErrors = []
            editor.on('pageerror', e => editorErrors.push(e.message))
            editor.on('console', m => { if (m.type() === 'error') editorErrors.push(m.text()) })
            await editor.goto(`${baseUrl}/demo/shaders/?backend=${backend === 'webgl2' ? 'glsl' : 'wgsl'}&effect=render.renderLandscape3d`)
            const waitForMode = async mode => {
                await editor.waitForFunction(expected => {
                    const p = window.__noisemakerCanvasRenderer?.pipeline
                    return p && !p.isCompiling && p.graph.passes.some(pass =>
                        pass.effectFunc === 'renderLandscape3d' && pass.program.endsWith(`__VIEW_MODE_${expected}`))
                }, mode, { timeout: 15000 }).catch(async error => {
                    console.error(editorErrors)
                    console.error(JSON.stringify(await editor.evaluate(() => ({
                        programs: Object.keys(window.__noisemakerCanvasRenderer.pipeline.graph.programs),
                        dsl: window.__noisemakerCanvasRenderer.currentDsl,
                        regenerated: window.__noisemakerRegenerateDsl(),
                        steps: [...window.__noisemakerProgramState._stepStates].map(([key, state]) => ({
                            key, effect: state.effectKey, mode: state.values.viewMode, spec: state.effectDef?.globals?.viewMode
                        }))
                    })), null, 2))
                    throw error
                })
                await editor.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
            }
            // The effect's example program opens in the perspective view.
            await waitForMode(2)
            const editorFrame = async name => {
                // Read the rendered surface directly: UI notification overlays
                // can cover the canvas in an element screenshot.
                const frame = await editor.evaluate(async () => {
                    const r = window.__noisemakerCanvasRenderer
                    r.stop(); await r.render(0); await r.render(0)
                    const pixels = await r.pipeline.backend.readPixels(r.pipeline.surfaces.get('o0').read)
                    // Encode bytes without millions of individual protocol values.
                    let bytes = ''
                    for (let offset = 0; offset < pixels.data.length; offset += 16384) {
                        bytes += String.fromCharCode(...pixels.data.subarray(offset, offset + 16384))
                    }
                    return { width: pixels.width, height: pixels.height, data: btoa(bytes),
                        backend: r.pipeline.backend.getName().toLowerCase() }
                })
                assert.equal(frame.backend, backend)
                const png = new PNG({ width: frame.width, height: frame.height })
                png.data = Buffer.from(frame.data, 'base64')
                assert.ok(png.data.some((value, index) => value !== png.data[index % 4]),
                    `${backend} ${name}: mode switching must render terrain, not only a flat background`)
                if (artifacts) fs.writeFileSync(path.join(artifacts, `${backend}-editor-${name}.png`), PNG.sync.write(png))
                return png.data
            }
            const rendererPanel = editor.locator('[data-effect-name="renderLandscape3d"]')
            for (const key of ['threshold', 'densitySource']) {
                assert.equal(await rendererPanel.locator(`[data-param-key="${key}"]`).count(), 0,
                    `${key}: ineffective or duplicate controls must not appear in the renderer UI`)
            }
            const checkFramingControls = async (mode, original) => {
                for (const [key, value, initial] of [['zoom', 1.2, 1.12], ['panX', 0.08, 0], ['panY', -0.1, -0.31]]) {
                    const group = rendererPanel.locator(`[data-param-key="${key}"]`)
                    assert.equal(await group.evaluate(el => el.classList.contains('disabled')), false,
                        `${mode} ${key}: the visible control must be usable`)
                    const display = group.locator('.value-display')
                    await display.fill(String(value)); await display.press('Enter')
                    const changed = await editorFrame(`${mode}-${key}`)
                    assert.equal(changed.equals(original), false, `${mode} ${key}: editing the control must change pixels`)
                    await display.fill(String(initial)); await display.press('Enter')
                    assert.equal((await editorFrame(`${mode}-${key}-restored`)).equals(original), true,
                        `${mode} ${key}: restoring the control must restore the exact rendered frame`)
                }
            }
            const original = await editorFrame('perspective')
            await checkFramingControls('perspective', original)
            await editor.getByText('view…', { exact: true }).click()
            await editor.getByRole('button', { name: 'perspective ▼', exact: true }).click()
            await editor.getByRole('option', { name: 'ortho', exact: true }).click()
            await waitForMode(1)
            const ortho = await editorFrame('ortho')
            assert.equal(ortho.equals(original), false, `${backend}: the mode dropdown must change the rendered projection`)
            await checkFramingControls('ortho', ortho)
            await editor.getByRole('button', { name: 'ortho ▼', exact: true }).click()
            await editor.getByRole('option', { name: 'perspective', exact: true }).click()
            await waitForMode(2)
            const restored = await editorFrame('restored')
            assert.equal(restored.equals(original), true, `${backend}: mode recompilation must preserve height and color inputs`)
            await editor.getByRole('button', { name: 'perspective ▼', exact: true }).click()
            await editor.getByRole('option', { name: 'ortho', exact: true }).click()
            await waitForMode(1)
            const repeated = await editorFrame('ortho-repeated')
            assert.equal(repeated.equals(ortho), true, `${backend}: repeated mode changes must preserve the orthographic render`)
            await editor.getByRole('button', { name: 'ortho ▼', exact: true }).click()
            await editor.getByRole('option', { name: 'perspective', exact: true }).click()
            await waitForMode(2)
            assert.equal((await editorFrame('perspective-repeated')).equals(original), true,
                `${backend}: repeated mode changes must preserve the perspective render`)
            assert.deepEqual(editorErrors, [], `${backend} editor errors`)
            await editor.close()
        }
    }
    console.log('PASS landscape program-camera projection, its 2.x inputs, and exact backend parity')
} finally {
    await browser.close(); await releaseServer()
}
