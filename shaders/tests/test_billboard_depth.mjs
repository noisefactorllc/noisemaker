import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
// WebGL's default sampler2D precision is lowp even with highp float. These
// passes carry 65,536 particle IDs and camera depths through float textures.
for (const shader of ['depthKeys.glsl', 'depthMerge.glsl', 'deposit.vert']) {
    const source = fs.readFileSync(path.join(root, 'shaders/effects/render/pointsBillboardRender/glsl', shader), 'utf8')
    assert.match(source, /precision highp sampler2D\s*;/, `${shader}: sort inputs require highp sampler2D`)
}
process.env.SHADE_PROJECT_ROOT = root
process.env.SHADE_EFFECTS_DIR = path.join(root, 'shaders/effects')
const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')
const baseUrl = await acquireServer(0, root, process.env.SHADE_EFFECTS_DIR)
const browser = await launchShaderTestBrowser()
const captures = new Map(), failures = []
const size = 64
try {
    for (const backend of ['webgl2', 'webgpu']) {
        const page = await browser.newPage({ viewport: { width: size, height: size } })
        const errors = []
        page.on('pageerror', error => errors.push(error.message))
        page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
        await page.goto(`${baseUrl}/shaders/tests/blank.html`)
        await page.setContent(`<canvas width="${size}" height="${size}"></canvas>`)
        await page.evaluate(async ({ baseUrl, backend, size }) => {
            const { CanvasRenderer } = await import(`${baseUrl}/shaders/src/renderer/canvas.js`)
            window.renderer = new CanvasRenderer({ canvas: document.querySelector('canvas'), width: size, height: size,
                basePath: `${baseUrl}/shaders`, preferWebGPU: backend === 'webgpu' })
            await renderer.loadManifest()
            await renderer.loadEffects(['synth/solid', 'render/pointsEmit', 'render/pointsBillboardRender'])
        }, { baseUrl, backend, size })
        // The 1.x camera at Z=80 is the migrated camera at [0, 0, 2]: agent
        // units over 40 are world units, and a translation is 1.x's offset over 40.
        const MIGRATED_CAMERA = 'camera(pos: [0, 0, 2], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2)'
        async function capture(name, options, expected) {
            const result = await page.evaluate(async ({ options, MIGRATED_CAMERA }) => {
                const { view = 'perspective', reverse = false, opacity = 100, rotation = [0, 0, 0], translation = [0, 0, 0],
                    camera = MIGRATED_CAMERA, shape = 'square', sample = [32, 32], mode = 'alpha', flat = false, live = false } = options
                const r = window.renderer
                if (!live) {
                    try {
                        await r.compile(`search synth, render\n${camera}\nsolid().pointsEmit(stateSize: x64).pointsBillboardRender(viewMode: ${view}, blendMode: ${mode}, rotation: [${rotation.join(', ')}], translation: [${translation.join(', ')}], pointSize: 32, shapeMode: ${shape}, depositOpacity: ${opacity}, density: 100, intensity: 0, inputIntensity: 0).write(o0)\nrender(o0)`)
                    } catch (error) { throw new Error(error.message || JSON.stringify(error)) }
                    r.stop()
                } else {
                    const step = r.pipeline.graph.passes.find(pass => pass.effectFunc === 'pointsBillboardRender').stepIndex
                    r.applyStepParameterValues({ [`step_${step}`]: { rotation } })
                }
                const b = r.pipeline.backend
                const xyz = new Float32Array(64 * 64 * 4), rgba = new Float32Array(xyz.length)
                const near = reverse ? xyz.length - 4 : 0, far = reverse ? 0 : xyz.length - 4
                xyz.set([flat ? 0.5 : 0, flat ? 0.5 : 0, 20, 1], near)
                xyz.set([flat ? 0.5 : 0, flat ? 0.5 : 0, -20, 1], far)
                rgba.set([1, 0, 0, 1], near); rgba.set([0, 0, 1, 1], far)
                b.uploadDataTexture('depth_fixture_xyz', xyz, 64, 64)
                b.uploadDataTexture('depth_fixture_rgba', rgba, 64, 64)
                for (const pass of r.pipeline.graph.passes) {
                    if (pass.effectFunc !== 'pointsBillboardRender') continue
                    if (pass.inputs.xyzTex) pass.inputs.xyzTex = 'depth_fixture_xyz'
                    if (pass.inputs.rgbaTex) pass.inputs.rgbaTex = 'depth_fixture_rgba'
                }
                await r.render(0)
                await b.device?.queue.onSubmittedWorkDone()
                const raw = await b.readPixels(r.pipeline.surfaces.get('o0').read)
                const center = (sample[1] * raw.width + sample[0]) * 4
                return { backend: b.getName().toLowerCase(), pixel: Array.from(raw.data.slice(center, center + 4)) }
            }, { options, MIGRATED_CAMERA })
            assert.equal(result.backend, backend, 'the requested backend must execute')
            if (result.pixel.some((value, i) => Math.abs(value - expected[i]) > 1)) {
                failures.push(`${backend} ${name}: expected ${expected}, got ${result.pixel}`)
            }
            const pixels = PNG.sync.read(await page.locator('canvas').screenshot({ omitBackground: true })).data
            if (name.includes('translucent')) {
                // The transparent PNG is straight RGBA. The destination is
                // premultiplied, so both must give the same over operation.
                const center = (32 * 64 + 32) * 4
                const pixel = pixels.subarray(center, center + 4)
                if (pixel.some((v, i) => Math.abs(v - [170, 0, 85, 191][i]) > 1)) {
                    failures.push(`${backend} ${name}: straight canvas overlap was ${pixel}`)
                }
            }
            if (backend === 'webgl2') captures.set(name, pixels)
            else if (!pixels.equals(captures.get(name))) failures.push(`${name}: backend pixels differ`)
        }
        for (const view of ['perspective', 'ortho']) {
            await capture(`${view}-near-first`, { view }, [255, 0, 0, 255])
            await capture(`${view}-near-last`, { view, reverse: true }, [255, 0, 0, 255])
            // Red at 50% over blue at 50%: premultiplied (0.5, 0, 0.25), alpha 0.75.
            await capture(`${view}-translucent`, { view, opacity: 50 }, [128, 0, 64, 191])
            await capture(`${view}-translucent-reversed`, { view, opacity: 50, reverse: true }, [128, 0, 64, 191])
            await capture(`${view}-turned`, { view, rotation: [0, 180, 0] }, [0, 0, 255, 255])
            await capture(`${view}-live-turn`, { view, live: true }, [255, 0, 0, 255])
            // The program camera decides what is near: seen from behind the
            // content, the blue particle is nearest and drawn last, and a roll
            // with a turn about Z changes no depth.
            const behind = 'camera(pos: [0, 0, -2], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2)'
            await capture(`${view}-camera-behind`, { view, camera: behind }, [0, 0, 255, 255])
            await capture(`${view}-camera-behind-rolled`, { view, rotation: [0, 0, 40],
                camera: 'camera(pos: [0, 0, -2], target: [0, 0, 0], up: [0.5, 1, 0], fov: 60, height: 2)' }, [0, 0, 255, 255])
        }
        await capture('additive', { mode: 'additive' }, [255, 0, 255, 255])
        await capture('additive-reversed', { mode: 'additive', reverse: true }, [255, 0, 255, 255])
        await capture('flat-order', { view: 'flat', flat: true }, [0, 0, 255, 255])
        await capture('transparent-hole', { shape: 'ring', sample: [38, 32] }, [0, 0, 255, 255])
        await capture('near-plane-clipping', { translation: [0, 0, 70 / 40] }, [0, 0, 255, 255])
        // Validate the entire GPU permutation, including dead slots and tied
        // depths. This catches missing/duplicated particles and incomplete runs.
        const sizes = process.argv.includes('--large') ? [64, 128, 256, 512, 1024, 2048] : [64, 128, 256]
        // A moved, rolled camera with a full content transform: the sort key
        // is the view depth of the deposit's own world position.
        const MOVED = {
            camera: 'camera(pos: [1.1, -0.7, 2.6], target: [0.2, 0.1, -0.3], up: [0.3, 1, 0.1], fov: 55, height: 2)',
            rotation: [23, -41, 67], translation: [0.15, -0.2, 0.35]
        }
        for (const fixture of [...sizes.map(stateSize => ({ stateSize })),
            { stateSize: 128, initialSize: 64 }, { stateSize: 64, initialSize: 256 }, { stateSize: 128, invalidPositions: true },
            { stateSize: 64, moved: MOVED }, { stateSize: 128, moved: MOVED }]) {
            const { stateSize } = fixture
            const sorted = await page.evaluate(async ({ stateSize, initialSize = stateSize, invalidPositions = false, moved = null, baseUrl, MIGRATED_CAMERA }) => {
                const { viewMatrix } = await import(`${baseUrl}/shaders/src/scene/camera-contract.js`)
                const r = window.renderer, count = stateSize * stateSize
                const rotation = moved?.rotation ?? [0, 0, 0], translation = moved?.translation ?? [0, 0, 0]
                await r.compile(`search synth, render\n${moved?.camera ?? MIGRATED_CAMERA}\nsolid().pointsEmit(stateSize: x${initialSize}).pointsBillboardRender(viewMode: perspective, blendMode: alpha, rotation: [${rotation.join(', ')}], translation: [${translation.join(', ')}], density: 0, intensity: 0, inputIntensity: 0).write(o0)\nrender(o0)`)
                r.stop()
                if (initialSize !== stateSize) {
                    const step = r.pipeline.graph.passes.find(pass => pass.effectFunc === 'pointsEmit').stepIndex
                    r.applyStepParameterValues({ [`step_${step}`]: { stateSize } })
                }
                const b = r.pipeline.backend, source = new Float32Array(count * 4)
                for (let i = 0; i < count; i++) {
                    if (moved) {
                        // Spread in all three axes, so every rotation and the
                        // camera's roll change the order.
                        source[i * 4] = (((i * 22695477 + 1) >>> 0) % 161 - 80) / 2
                        source[i * 4 + 1] = (((i * 69069 + 7) >>> 0) % 161 - 80) / 2
                    }
                    source[i * 4 + 2] = (((i * 1664525 + 1013904223) >>> 0) % 257 - 128) / 2
                    source[i * 4 + 3] = i % 17 === 0 ? 0 : 1
                }
                // The key the deposit's transform gives: agent units over 40,
                // rotated X then Y then Z in degrees, moved, then the camera's view z.
                const view = viewMatrix(new Float32Array(16), r.camera)
                const keyOf = (id) => {
                    let [x, y, z] = [source[id * 4], source[id * 4 + 1], source[id * 4 + 2]].map(v => v / 40)
                    const [ax, ay, az] = rotation.map(d => d * Math.PI / 180)
                    ;[y, z] = [y * Math.cos(ax) - z * Math.sin(ax), y * Math.sin(ax) + z * Math.cos(ax)]
                    ;[x, z] = [x * Math.cos(ay) + z * Math.sin(ay), -x * Math.sin(ay) + z * Math.cos(ay)]
                    ;[x, y] = [x * Math.cos(az) - y * Math.sin(az), x * Math.sin(az) + y * Math.cos(az)]
                    x += translation[0]; y += translation[1]; z += translation[2]
                    return view[2] * x + view[6] * y + view[10] * z + view[14]
                }
                if (invalidPositions) {
                    source[6] = NaN; source[10] = Infinity; source[14] = -Infinity
                    source[18] = Math.fround(3.402823466e38)
                }
                b.uploadDataTexture('depth_fixture_xyz', source, stateSize, stateSize)
                for (const pass of r.pipeline.graph.passes) {
                    if (pass.effectFunc === 'pointsBillboardRender' && pass.inputs.xyzTex) pass.inputs.xyzTex = 'depth_fixture_xyz'
                }
                await r.render(0)
                const deposit = r.pipeline.graph.passes.find(pass => pass.effectFunc === 'pointsBillboardRender' && pass.drawMode === 'billboards')
                const tex = b.textures.get(deposit.inputs.orderTex)
                if (tex.width !== stateSize || tex.height !== stateSize) return { width: tex.width, height: tex.height, invalid: 1, count }
                let data
                if (b.gl) {
                    const gl = b.gl, previous = gl.getParameter(gl.FRAMEBUFFER_BINDING), fbo = gl.createFramebuffer()
                    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
                    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex.handle, 0)
                    data = new Float32Array(count * 4)
                    gl.readPixels(0, 0, stateSize, stateSize, gl.RGBA, gl.FLOAT, data)
                    gl.bindFramebuffer(gl.FRAMEBUFFER, previous); gl.deleteFramebuffer(fbo)
                } else {
                    const buffer = b.device.createBuffer({ size: count * 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
                    const encoder = b.device.createCommandEncoder()
                    encoder.copyTextureToBuffer({ texture: tex.handle }, { buffer, bytesPerRow: stateSize * 16 }, { width: stateSize, height: stateSize })
                    b.queue.submit([encoder.finish()]); await buffer.mapAsync(GPUMapMode.READ)
                    data = new Float32Array(buffer.getMappedRange().slice(0))
                    buffer.unmap(); buffer.destroy()
                }
                const seen = new Uint8Array(count)
                let invalid = 0, previousKey = -Infinity, previousId = -1
                let maximumKey = -Infinity
                const valid = (id) => source[id * 4 + 3] && [0, 1, 2].every(c => Number.isFinite(source[id * 4 + c]))
                for (let id = 0; id < count; id++) {
                    if (valid(id)) maximumKey = Math.max(maximumKey, keyOf(id))
                }
                // The GPU works the key out in 32-bit floats, so it matches the
                // CPU's within float rounding; the order itself is exact.
                const close = (key, expected) => Math.abs(key - expected) <= 1e-5 * Math.max(1, Math.abs(expected))
                let worst = 0
                for (let i = 0; i < count; i++) {
                    const key = data[i * 4], id = data[i * 4 + 1]
                    if (!Number.isInteger(id) || id < 0 || id >= count || seen[id]) { invalid++; continue }
                    seen[id] = 1
                    const expectedKey = valid(id) ? keyOf(id) : null
                    if (expectedKey !== null) worst = Math.max(worst, Math.abs(key - expectedKey))
                    if ((expectedKey === null ? !Number.isFinite(key) || key < maximumKey - 1e-5 : !close(key, expectedKey)) ||
                        key < previousKey || (key === previousKey && id <= previousId)) invalid++
                    previousKey = key; previousId = id
                }
                return { width: tex.width, height: tex.height, invalid, count, worst }
            }, { ...fixture, baseUrl, MIGRATED_CAMERA })
            if (sorted.width !== stateSize || sorted.height !== stateSize || sorted.invalid !== 0 || sorted.count !== stateSize * stateSize) {
                failures.push(`${backend} ${JSON.stringify(fixture)}: each slot must occur once in stable depth order, got ${JSON.stringify(sorted)}`)
            }
        }
        const independentSizes = await page.evaluate(async () => {
            const r = window.renderer
            await r.compile(`search synth, render
solid().pointsEmit(stateSize: x64, layout: center)
  .pointsBillboardRender(viewMode: perspective, blendMode: alpha, density: 0)
  .pointsEmit(stateSize: x128, layout: center)
  .pointsBillboardRender(viewMode: perspective, blendMode: alpha, density: 0).write(o0)
render(o0)`)
            r.stop(); await r.render(0)
            await r.pipeline.backend.device?.queue.onSubmittedWorkDone()
            return r.pipeline.graph.passes.filter(pass => pass.effectFunc === 'pointsBillboardRender' &&
                pass.drawMode === 'billboards' && Array.isArray(pass.blend) && !r.pipeline.shouldSkipPass(pass)).map(pass => {
                const tex = r.pipeline.backend.textures.get(pass.inputs.orderTex)
                return [tex.width, tex.height]
            })
        })
        assert.deepEqual(independentSizes, [[64, 64], [128, 128]], 'sort storage must follow each source emitter independently')
        assert.deepEqual(errors, [], `${backend}: no browser or GPU errors`)
        console.log(`Checked ${backend}: near occlusion, translucent overlap, camera rotation, and unchanged additive/flat modes`)
        await page.close()
    }
    assert.deepEqual(failures, [], 'alpha billboards must be drawn from far to near in camera space')
    console.log('PASS: billboard camera-depth ordering and exact backend pixels')
} finally { await browser.close(); await releaseServer() }
