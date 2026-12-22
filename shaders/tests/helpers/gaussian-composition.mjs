import { CanvasRenderer } from '../../src/index.js'
import { PointResource } from '../../src/runtime/point-resource.js'
import { GpuMemoryBudget, GpuMemoryBudgetError, measurePipelineBytes } from '../../src/runtime/gpu-memory-budget.js'
import { GaussianRenderer } from '../../src/rendering/gaussian-renderer.js'
import { SCENE_COLOR_TEXTURE } from '../../src/rendering/scene-compiler.js'
import { camera, raster } from './gaussian-oracle.mjs'
import { check, checkLive, openBackend, populate, read, trackHandles } from './gaussian-render.mjs'

const { width, height } = raster
const middle = (width * height - 1) / 2
const pixel = (data, i = middle) => Array.from(data.subarray(4 * i, 4 * i + 4))

function same(a, b, label) {
    check(a.length === b.length && a.every((v, i) => Object.is(v, b[i])), label)
}

// Unequal widths exercise empty columns in each submission order.
async function owners(backend, budget, points) {
    const result = []
    for (const [objectId, pair] of points.entries()) {
        const resource = PointResource.createStandalone({
            backend, budget, objectId, width: 3 - objectId, height: 2, kind: 'gaussians',
        })
        result.push(resource)
        await populate(backend, resource, pair, [0, resource.capacity - 1])
    }
    return result
}

async function snapshot(resources) {
    const data = []
    for (const resource of resources) {
        data.push(resource.revision)
        for (const name of Object.keys(resource.attributes)) {
            const result = await resource.readAttribute(name)
            data.push(...new Uint8Array(result.data.buffer, result.data.byteOffset, result.data.byteLength))
        }
    }
    return data
}

async function residency(name, points) {
    const errors = []
    const backend = await openBackend(name, errors)
    try {
        await backend.init()
        check(backend.getName().toLowerCase() === name, 'Budget test fell back to another backend')
        const tracker = trackHandles(backend)
        const budget = new GpuMemoryBudget()
        const resources = await owners(backend, budget, points)
        const primary = new GaussianRenderer(backend, resources)
        const secondary = new GaussianRenderer(backend, resources.toReversed())
        const initial = primary.render(camera, raster)
        secondary.render(camera, raster)
        checkLive(budget, tracker)
        const breakdown = budget.breakdown().byCategory
        const measured = measurePipelineBytes({ backend }).byCategory
        const alignment = backend.device?.limits.minUniformBufferOffsetAlignment ?? 1
        for (const category of ['object', 'order', 'view', 'target']) {
            const uniforms = category === 'view' && backend.device
                ? 2 * (Math.ceil(160 / alignment) * alignment + 160) : 0
            check(measured[category] + uniforms === breakdown[category], 'Merged budget mismatch for ' + category)
        }
        const prior = await read(backend, budget, initial.texture)
        const state = await snapshot(resources)
        const live = tracker.bytes
        const before = new Map(tracker.live)
        const resize = { width: 257, height: 213 }
        const required = live + resize.width * resize.height * 16
        budget.setLimitBytes(required - 1)
        const count = tracker.allocations
        let refusal
        try {
            primary.render(camera, resize)
        } catch (error) { refusal = error }
        check(refusal instanceof GpuMemoryBudgetError && refusal.requiredBytes === required, 'Bad merged resize refusal')
        check(tracker.allocations === count && tracker.bytes === live, 'Refusal mutated allocations')
        check(before.size === tracker.live.size && [...before.keys()].every(h => tracker.live.has(h)), 'Refusal changed handles')
        checkLive(budget, tracker)
        same(prior, await read(backend, budget, initial.texture), 'Refusal changed pixels')
        same(state, await snapshot(resources), 'Refusal changed point state')
        for (const extra of [0, 1]) {
            budget.setLimitBytes(required + extra)
            tracker.resetPeak()
            primary.render(camera, extra ? raster : resize)
            checkLive(budget, tracker)
            check(tracker.peak === required, 'Wrong simultaneous target residency')
        }
        budget.setLimitBytes(Infinity)
        secondary.dispose()
        checkLive(budget, tracker)
        same(prior, await read(backend, budget, primary.render(camera, raster).texture), 'Secondary removal changed pixels')
        same(state, await snapshot(resources), 'Views changed point bytes or revision')
        primary.dispose()
        resources.forEach(r => r.dispose())
        checkLive(budget, tracker)
        check(!tracker.live.size && !budget.liveCount && !backend.textures.size, 'Merged view leaked allocations')
        if (backend.device) {
            await backend.queue.onSubmittedWorkDone()
            const error = await backend.device.popErrorScope()
            if (error) errors.push(error.message)
        } else check(backend.gl.getError() === backend.gl.NO_ERROR, 'Merged resize GL error')
        check(!errors.length, errors.join('\n'))
        return { breakdown, required, survivors: tracker.live.size }
    } finally {
        backend.destroy()
        backend.device?.destroy()
    }
}

// Read linear values without the display transform or byte quantization.
// G-buffer rows start at the bottom. The WebGPU fullscreen lit target starts at the top.
async function sceneData(backend, id) {
    const { gl, device } = backend
    const { handle } = backend.textures.get(id)
    const depth = id === 'scene_gbuf_depth'
    const elements = width * (depth ? 1 : 4)
    const data = new Float32Array(height * elements)
    if (gl) {
        const previous = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING)
        const fbo = gl.createFramebuffer()
        try {
            gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fbo)
            gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, handle, 0)
            gl.readPixels(0, 0, width, height, depth ? gl.RED : gl.RGBA, gl.FLOAT, data)
            check(gl.getError() === gl.NO_ERROR, 'Failed to read ' + id)
        } finally {
            gl.bindFramebuffer(gl.READ_FRAMEBUFFER, previous)
            gl.deleteFramebuffer(fbo)
        }
    } else {
        const bytesPerRow = Math.ceil(elements * (depth ? 4 : 2) / 256) * 256
        const buffer = device.createBuffer({
            size: bytesPerRow * height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
        })
        try {
            const encoder = device.createCommandEncoder()
            encoder.copyTextureToBuffer({ texture: handle }, { buffer, bytesPerRow }, { width, height })
            device.queue.submit([encoder.finish()])
            await buffer.mapAsync(GPUMapMode.READ)
            const memory = buffer.getMappedRange()
            for (let y = 0; y < height; y++) {
                const row = id === 'scene_lit_color' ? height - 1 - y : y
                const offset = row * bytesPerRow
                if (depth) data.set(new Float32Array(memory, offset, elements), y * elements)
                else {
                    const half = new DataView(memory, offset, elements * 2)
                    for (let x = 0; x < elements; x++) data[y * elements + x] = half.getFloat16(2 * x, true)
                }
            }
        } finally { buffer.destroy() }
    }
    return data
}

function canvasRenderer(name) {
    return new CanvasRenderer({
        canvas: document.createElement('canvas'), ...raster,
        basePath: location.origin, useBundles: true, bundlePath: location.origin + '/effects', preferWebGPU: name === 'webgpu',
    })
}

const layerCamera = 'camera(pos: [0,0,2], target: [0,0,0], up: [0,1,0], fov: 90, near: 1, far: 9, height: 4)'

async function layer(name, effects, dsl) {
    const r = canvasRenderer(name)
    try {
        await r.loadManifest()
        await r.loadEffects(effects)
        await r.compile(dsl)
        r.stop()
        for (let i = 0; i < 3; i++) await r.render(0)
        const pipeline = r.pipeline
        check(pipeline.backend.getName().toLowerCase() === name, 'Layer backend fallback')
        await pipeline.backend.device?.queue.onSubmittedWorkDone()
        const id = pipeline.frameReadTextures?.get('o0') ?? pipeline.surfaces.get('o0').read
        const image = await pipeline.backend.readPixels(id)
        check(image.width === width && image.height === height, 'Wrong overlay size')
        return image.data
    } finally { await r.dispose() }
}

async function overlays(name) {
    const land = await layer(name, ['synth/solid', 'synth3d/heightmap3d', 'render/renderLandscape3d'], `search synth, synth3d, render
${layerCamera}
heightmap3d(heightTex: solid(color: #ffffff), colorTex: solid(color: #00ff00), volumeSize: x16, heightScale: 1)
.renderLandscape3d(viewMode: perspective, ambient: 1, diffuseIntensity: 0, specularIntensity: 0, rotation: [0,0,0], bgAlpha: 0).write(o0)
render(o0)`)
    const points = await layer(name, ['synth/solid', 'render/pointsEmit', 'render/pointsBillboardRender'], `search synth, render
${layerCamera}
solid(color: #0000ff).pointsEmit(stateSize: x64, layout: center, resetState: true)
.pointsBillboardRender(viewMode: perspective, rotation: [0,0,0], shapeMode: square, pointSize: 16, blendMode: alpha, density: 100, depositOpacity: 100, intensity: 0, inputIntensity: 0).write(o0)
render(o0)`)
    for (const i of [0, width - 1, width * (height - 1), width * height - 1]) {
        same(pixel(land, i), [0, 0, 0, 0], 'Opaque terrain corner')
        same(pixel(points, i), [0, 0, 0, 0], 'Opaque billboard corner')
    }
    return { land: pixel(land), points: pixel(points) }
}

async function sceneCases(name, points, views) {
    const r = canvasRenderer(name)
    const budget = new GpuMemoryBudget()
    const resources = [], renderers = []
    try {
        await r.loadManifest()
        await r.compile(`search synth
scene(ambient: 1, background: [0,0,0], reflections: 0,
 camera(pos: [0,0,0], target: [0,0,-1], fov: 90, near: 1, far: 9),
 mesh("box", size: [1,1,1], pos: [0,0,-3.5]).material(solid(color: [0,0,0]))
).write(o0)
render(o0)`)
        r.stop()
        await r.render(0)
        const { sceneRenderer: scene, sceneTree: tree, pipeline } = r
        const { backend } = scene
        check(backend.getName().toLowerCase() === name, 'Scene backend fallback')
        backend.device?.pushErrorScope('validation')
        const render = async view => {
            scene.gaussianView = view
            // Drive a frozen view using the same latch as CanvasRenderer.render.
            scene.viewContext.latch(width, height, null, tree.camera)
            tree.updateWorldMatrices()
            await scene.render(tree, r.clock, SCENE_COLOR_TEXTURE)
            await backend.device?.queue.onSubmittedWorkDone()
            return sceneData(backend, 'scene_lit_color')
        }
        const mesh = tree.getMeshNodes()[0]
        resources.push(...await owners(backend, budget, points))
        renderers.push(new GaussianRenderer(backend, resources), new GaussianRenderer(backend, resources.toReversed()))
        const original = await snapshot(resources)
        const steps = pipeline.clock.stepsSinceStart
        const cases = []
        for (const view of views) {
            tree.camera.set(view)
            const z = view.pos[2]
            for (const distance of [null, 0.875, 3, 1]) {
                mesh.position = distance == null ? [20, 0, -2] : [0, 0, z + (z === 0 ? -1 : 1) * (distance + 0.5)]
                const background = await render(null)
                same(pixel(background), [0, 0, 0, 1], 'Scene must start black')
                const depth = await sceneData(backend, 'scene_gbuf_depth')
                const normal = await sceneData(backend, 'scene_gbuf_normal_roughness')
                let first
                for (const renderer of renderers) {
                    const lit = await render(renderer)
                    if (first) same(lit, first, 'Submission order affected scene pixels')
                    else first = lit
                    same(await sceneData(backend, 'scene_gbuf_depth'), depth, 'Splat modified opaque depth')
                    same(await sceneData(backend, 'scene_gbuf_normal_roughness'), normal, 'Splat modified scene normals')
                    const isolated = await read(backend, budget, renderer.storage.color)
                    cases.push({ z, distance, depth: depth[middle], lit: pixel(lit), isolated: pixel(isolated) })
                }
            }
        }
        same(original, await snapshot(resources), 'Scene view changed point bytes or revision')
        check(pipeline.clock.stepsSinceStart === steps, 'Scene view advanced simulation')
        // Translate the whole fixture and camera together. The center ray and
        // depth interval match the two independently rendered overlays.
        tree.camera.set({ ...camera, pos: [0, 0, 2], target: [0, 0, 0] })
        mesh.position = [20, 0, -2]
        for (const [i, resource] of resources.entries()) {
            const translated = points[i].map(p => ({ ...p, center: [0, 0, p.center[2] + 2] }))
            await populate(backend, resource, translated, [0, resource.capacity - 1])
        }
        const layerScene = await render(renderers[0])
        for (let index = 3; index < layerScene.length; index += 4) {
            check(layerScene[index] === 1, 'Scene last must occlude all underlays')
        }
        for (const i of [0, width - 1, width * (height - 1), width * height - 1]) {
            same(pixel(layerScene, i), [0, 0, 0, 1], 'Unexpected scene corner')
        }
        // Equal distances must put the higher owner ID on top, independent
        // of submission order. An off-axis peak also exposes a Y inversion.
        for (const [i, resource] of resources.entries()) {
            const tx = i === 0 ? 0.5 : -0.25
            const transform = resource.localTransform
            transform[12] = tx
            resource.setTransform(transform)
            const point = { ...points[i][0], center: [-tx, 160 / width, 0] }
            await populate(backend, resource, [point], [resource.capacity - 1])
        }
        const upper = middle + width * 40
        const lower = middle - width * 40
        for (const view of renderers) {
            const image = await render(view)
            same(pixel(image, upper), [0.25, 0.5, 0, 1], 'Wrong tie order or vertically inverted scene')
            same(pixel(image, lower), [0, 0, 0, 1], 'Reflected splat')
        }
        if (backend.device) {
            const error = await backend.device.popErrorScope()
            check(!error, error?.message)
        } else check(backend.gl.getError() === backend.gl.NO_ERROR, 'Scene GL error')
        return { cases, scene: pixel(layerScene) }
    } finally {
        if (r.sceneRenderer) r.sceneRenderer.gaussianView = null
        renderers.forEach(view => view.dispose())
        resources.forEach(resource => resource.dispose())
        await r.dispose()
        check(!budget.liveCount, 'Scene leaked point allocations')
    }
}

const isRecord = value => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const ownProp = (obj, key) => (isRecord(obj) && Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined)

function formatLabel(value) {
    try {
        return typeof value === 'symbol' ? Symbol.prototype.toString.call(value) : String(value)
    } catch {
        return '[unprintable]'
    }
}

function isNumericList(value) {
    return Array.isArray(value) || (
        ArrayBuffer.isView(value) &&
        !(value instanceof DataView) &&
        !(value instanceof BigInt64Array) &&
        !(value instanceof BigUint64Array)
    )
}

function assertFiniteVec3(value, label) {
    if (ArrayBuffer.isView(value) && value.buffer?.detached) {
        throw new TypeError(`${label} must not use a detached ArrayBuffer`)
    }
    if (!isNumericList(value) || value.length !== 3) {
        throw new TypeError(`${label} must contain 3 finite numbers`)
    }
    const isArray = Array.isArray(value)
    for (let i = 0; i < 3; i++) {
        if ((isArray && !Object.prototype.hasOwnProperty.call(value, i)) ||
            typeof value[i] !== 'number' || !Number.isFinite(value[i])) {
            throw new RangeError(`${label} must contain 3 finite numbers`)
        }
    }
}

export async function runComposition(name, points, views) {
    if (name !== 'webgl2' && name !== 'webgpu') {
        throw new TypeError(`runComposition backend must be webgl2 or webgpu (got ${formatLabel(name)})`)
    }
    if (!Array.isArray(points) || points.length === 0) {
        throw new RangeError('runComposition requires a non-empty points array')
    }
    if (points.length > 2) {
        throw new RangeError('runComposition supports at most 2 point groups')
    }
    if (!Array.isArray(views) || views.length === 0) {
        throw new RangeError('runComposition requires a non-empty views array')
    }
    for (let i = 0; i < points.length; i++) {
        if (!Object.prototype.hasOwnProperty.call(points, i)) {
            throw new RangeError(`runComposition points[${i}] must not be sparse`)
        }
        const group = points[i]
        if (!Array.isArray(group)) {
            throw new TypeError(`runComposition points[${i}] must be a non-empty array`)
        }
        if (group.length === 0) {
            throw new RangeError(`runComposition points[${i}] must be a non-empty array`)
        }
        if (group.length > 2) {
            throw new RangeError(`runComposition points[${i}] supports at most 2 points`)
        }
        for (let j = 0; j < group.length; j++) {
            if (!Object.prototype.hasOwnProperty.call(group, j)) {
                throw new RangeError(`runComposition points[${i}][${j}] must not be sparse`)
            }
            const point = group[j]
            if (!isRecord(point)) {
                throw new TypeError(`runComposition points[${i}][${j}] must be a plain object`)
            }
            assertFiniteVec3(ownProp(point, 'center'), `runComposition points[${i}][${j}].center`)
        }
    }
    for (let i = 0; i < views.length; i++) {
        if (!Object.prototype.hasOwnProperty.call(views, i)) {
            throw new RangeError(`runComposition views[${i}] must not be sparse`)
        }
        const view = views[i]
        if (!isRecord(view)) {
            throw new TypeError(`runComposition views[${i}] must be a plain object`)
        }
        assertFiniteVec3(ownProp(view, 'pos'), `runComposition views[${i}].pos`)
    }
    const memory = await residency(name, points)
    const layers = await overlays(name)
    const scene = await sceneCases(name, points, views)
    return { memory, layers, ...scene }
}
