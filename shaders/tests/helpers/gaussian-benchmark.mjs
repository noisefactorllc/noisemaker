import { GaussianRenderer } from '../../src/rendering/gaussian-renderer.js'
import {
    createGaussianPointResource, encodeGaussianPly, loadGaussianPlyIntoPointResource,
} from '../../src/runtime/gaussian-ply.js'
import {
    GpuMemoryBudget, GpuMemoryBudgetError, computeStagingBufferBytes, computeTextureBytes,
} from '../../src/runtime/gpu-memory-budget.js'
import { readRawRgbaTexture, writeRawRgbaTexture } from '../../src/runtime/point-resource.js'
import { check, trackHandles } from './gaussian-handles.mjs'
import { openBackend, checkLive } from './gaussian-render.mjs'
import { active, activeCount, byteLimit, liveLimit, cameras, permutation, pixelError, raster, reference, resized, templates } from './gaussian-capacity.mjs'

function inputs(spec) {
    const points = templates(spec)
    const rows = points.map(({ center: [x, y, z], color: [r, g, b] }) => ({
        x, y, z, f_dc_0: r ? 2 : -2, f_dc_1: g ? 2 : -2, f_dc_2: b ? 2 : -2, opacity: 0,
        scale_0: Math.log(spec.sigma), scale_1: Math.log(spec.sigma), scale_2: Math.log(spec.sigma),
        rot_0: 1, rot_1: 0, rot_2: 0, rot_3: 0,
    }))
    const length = spec.count / spec.objects
    return Array.from({ length: spec.objects }, (_, i) => {
        const index = slot => (i * length + slot) % points.length
        if (spec.source === 'ply') return encodeGaussianPly(Array.from({ length }, (_, j) => rows[index(j)]))
        return Array.from({ length }, (_, j) => ({ ...points[index(j)], objectId: i + 1, birthId: j }))
    })
}

async function load(gpu, budget, spec, data) {
    check(activeCount(spec) <= liveLimit, 'unsafe live count')
    const resources = []
    const width = Math.sqrt(spec.count), height = width / spec.objects
    for (const [i, input] of data.entries()) {
        const options = { width, height, budget, objectId: i + 1 }
        const resource = spec.source === 'ply'
            ? (await loadGaussianPlyIntoPointResource(gpu, input, options)).resource
            : await createGaussianPointResource(gpu, input, options)
        resources.push(resource)
        if (spec.occupancy !== 'full') {
            const xyz = await resource.readAttribute('xyz')
            for (let j = 0; j < resource.capacity; j++) {
                if (!active(spec, j)) xyz.data[4 * j + 3] = 0
            }
            await writeRawRgbaTexture(gpu, resource.getAttributeTextureId('xyz'), xyz.data)
        }
    }
    const views = cameras.slice(0, spec.cameras).map(camera => ({ camera, renderer: new GaussianRenderer(gpu, resources) }))
    return {
        resources, views,
        move(dx) {
            for (const r of resources) r.setTransform([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, dx, 0, 0, 1])
        },
        render(size = raster) {
            for (const v of views) v.frame = v.renderer.render(v.camera, size)
        },
        dispose() {
            for (const v of views) v.renderer.dispose()
            for (const r of resources) r.dispose()
        },
    }
}

// Exercise the failed admission with a separate resident control. Its image
// and handles must stay intact. Never use its output as a workload sample.
async function refusalControl(gpu, budget, tracker, minBytes) {
    const spec = { count: 1, objects: 1, cameras: 1, occupancy: 'full', grid: 1, sigma: 0.08, source: 'animated' }
    const prior = await load(gpu, budget, spec, inputs(spec))
    try {
        prior.render()
        const read = async () => (await readRawRgbaTexture(gpu, prior.views[0].frame.texture, { budget })).data
        const pixels = await read()
        const revision = prior.resources[0].revision
        const handles = new Map(tracker.live), bytes = budget.liveBytes
        let refusal
        try { budget.assertCanAdmit(minBytes) } catch (error) { refusal = error }
        check(refusal instanceof GpuMemoryBudgetError && refusal.requiredBytes === bytes + minBytes, 'admission check')
        check(bytes === budget.liveBytes && revision === prior.resources[0].revision &&
            handles.size === tracker.live.size && [...handles].every(([h, n]) => tracker.live.get(h) === n),
            'admission changed live resources')
        const after = await read()
        check(pixels.some(x => x > 0) && pixels.every((v, i) => v === after[i]), 'admission changed pixels')
        checkLive(budget, tracker)
    } finally {
        prior.dispose()
    }
}

async function complete({ device, gl }) {
    if (device) return device.queue.onSubmittedWorkDone()
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
    check(sync, 'fence creation failed')
    try {
        gl.flush()
        const end = performance.now() + 10000
        while (performance.now() < end) {
            const status = gl.clientWaitSync(sync, 0, 0)
            if (status === gl.ALREADY_SIGNALED || status === gl.CONDITION_SATISFIED) return
            check(!gl.isContextLost(), 'lost WebGL2 context during draw')
            check(status === gl.TIMEOUT_EXPIRED, 'fence wait failed')
            // Leave the current WebGL task so a fence can become observable.
            await new Promise(resolve => setTimeout(resolve, 0))
        }
        throw new Error('GPU completion timeout')
    } finally {
        gl.deleteSync(sync)
    }
}

const median = samples => samples.slice().sort((a, b) => a - b)[Math.floor(samples.length / 2)]
const stages = { project: 'projection', pack: 'projection', keys: 'sort', merge: 'sort', resolve: 'draw' }

// Run the renderer's real passes on the already verified, retained inputs.
// Whole-frame measurements restore the original submission path.
function isolate(scene, stage) {
    const restore = scene.views.map(({ renderer }) => {
        const passes = renderer.passes
        const run = passes.run
        passes.run = render => run(draw => render((name, ...args) => {
            check(stages[name], 'unclassified pass ' + name)
            if (stages[name] === stage) draw(name, ...args)
        }))
        return () => { passes.run = run }
    })
    return () => restore.forEach(fn => fn())
}

async function steady(gpu, scene, spec, stage) {
    const restore = stage === 'frame' ? null : isolate(scene, stage)
    const samples = []
    try {
        for (let batch = 0; batch < 5; batch++) {
            const start = performance.now()
            for (let i = 0; i < 3; i++) {
                if (stage === 'frame' && spec.source === 'animated') scene.move(i % 2 ? 0 : 0.125)
                scene.render()
            }
            await complete(gpu)
            samples.push((performance.now() - start) / 3)
        }
        return median(samples)
    } finally {
        restore?.()
    }
}

async function residency(gpu, scene, budget, tracker, verify) {
    const { resources, views } = scene
    const desc = { ...raster, format: 'rgba8unorm', colorSpace: 'srgb', alphaMode: 'opaque', fps: 60 }
    const packed = computeTextureBytes(desc)
    const transfer = computeStagingBufferBytes({ ...desc, backend: gpu.getName() })
    const queueBytes = views.length * 2 * (packed * 2 + transfer)
    const slots = []
    function addQueues(id) {
        budget.reserve({ id, category: 'target', bytes: queueBytes })
        for (const view of views) {
            const queue = gpu.createFrameExportQueue({ slots: 2, onError: error => console.error(error) })
            slots.push(queue)
            queue.configure(desc)
            check(queue.enqueue(view.frame.texture, 0, () => {}), 'export rejected')
        }
    }
    checkLive(budget, tracker)
    const base = budget.liveBytes
    tracker.resetPeak()
    scene.render(resized)
    const resize = tracker.peak
    const larger = computeTextureBytes({ ...resized, format: 'rgba32f' })
    const original = computeTextureBytes({ ...raster, format: 'rgba32f' })
    check(resize === base + (larger - original) * views.length + original, 'resize overlap')
    await complete(gpu)
    await verify(scene, 0.125, false, resized)
    scene.render()
    await verify(scene, 0.125)
    checkLive(budget, tracker)
    const target = resources[0]
    const { width, height } = target
    const replace = () => target.stageReplaceOwnedAttributes({ width, height, capacity: target.capacity })
    addQueues('current')
    addQueues('next')
    const packedBytes = 4 * packed * views.length
    const queues = tracker.bytes + packedBytes
    check(queues === budget.liveBytes && queues === base + queueBytes * 2, 'export overlap')
    const required = queues + budget.breakdown().byCategory.object / resources.length
    check(required <= byteLimit, 'unexpected limit overrun')
    const snapshot = async view => (await readRawRgbaTexture(gpu, view.frame.texture, { budget })).data
    const images = []
    for (const view of views) images.push(await snapshot(view))
    const prior = [...tracker.live.keys()], revision = target.revision, before = tracker.allocations
    budget.setLimitBytes(required - 1)
    let refused
    try { await replace() } catch (error) { refused = error }
    check(refused instanceof GpuMemoryBudgetError && refused.requiredBytes === required &&
        tracker.allocations === before && target.revision === revision && budget.liveBytes === queues &&
        tracker.bytes + packedBytes === queues && tracker.live.size === prior.length &&
        prior.every(h => tracker.live.has(h)), 'refusal changed state')
    budget.setLimitBytes(byteLimit)
    for (const [i, view] of views.entries()) {
        const pixels = await snapshot(view)
        check(pixels.every((v, j) => v === images[i][j]), 'refusal changed pixels')
    }
    await verify(scene, 0.125)
    for (const extra of [0, 1]) {
        tracker.resetPeak()
        budget.setLimitBytes(required + extra)
        await replace()
        check(tracker.peak + packedBytes === required && tracker.bytes + packedBytes === queues, 'staged peak')
        budget.setLimitBytes(byteLimit)
        scene.render()
        await verify(scene, 0.125)
    }
    for (const queue of slots) queue.close()
    budget.release('current')
    budget.release('next')
    checkLive(budget, tracker)
    return { base, resize, queues, replacement: required, peak: budget.peakBytes }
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

export async function measure(spec, backend) {
    if (!isRecord(spec)) {
        throw new TypeError('measure requires a plain workload spec object')
    }
    const count = ownProp(spec, 'count')
    const objects = ownProp(spec, 'objects')
    const cameraCount = ownProp(spec, 'cameras')
    const grid = ownProp(spec, 'grid')
    const sigma = ownProp(spec, 'sigma')
    const source = ownProp(spec, 'source')
    const occupancy = ownProp(spec, 'occupancy')
    if (!Number.isSafeInteger(count) || count < 1) {
        throw new RangeError(`measure spec.count must be a positive safe integer (got ${formatLabel(count)})`)
    }
    const width = Math.sqrt(count)
    if (!Number.isSafeInteger(width)) {
        throw new RangeError(`measure spec.count must be a positive perfect square (got ${formatLabel(count)})`)
    }
    if (!Number.isSafeInteger(objects) || objects < 1 || width % objects !== 0) {
        throw new RangeError(`measure spec.objects must evenly divide sqrt(count) (got ${formatLabel(objects)})`)
    }
    if (!Number.isSafeInteger(cameraCount) || cameraCount < 1 || cameraCount > cameras.length) {
        throw new RangeError(`measure spec.cameras must be in [1, ${cameras.length}] (got ${formatLabel(cameraCount)})`)
    }
    const perPointBytes = 100 + cameraCount * (objects === 1 ? 64 : 96)
    if (!Number.isSafeInteger(count * perPointBytes)) {
        throw new RangeError(`measure spec.count byte estimate overflows safe integer bounds (got ${formatLabel(count)})`)
    }
    if (!Number.isSafeInteger(grid) || grid < 1 || !Number.isSafeInteger(grid * grid)) {
        throw new RangeError(`measure spec.grid must be a positive safe integer (got ${formatLabel(grid)})`)
    }
    if (typeof sigma !== 'number' || !Number.isFinite(sigma) || sigma <= 0) {
        throw new RangeError(`measure spec.sigma must be a positive finite number (got ${formatLabel(sigma)})`)
    }
    if (source !== 'ply' && source !== 'animated') {
        throw new TypeError(`measure spec.source must be ply or animated (got ${formatLabel(source)})`)
    }
    if (occupancy !== 'full' && occupancy !== 'dead17' && occupancy !== 'live16') {
        throw new TypeError(`measure spec.occupancy must be full, dead17, or live16 (got ${formatLabel(occupancy)})`)
    }
    if (backend !== 'webgl2' && backend !== 'webgpu') {
        throw new TypeError(`measure backend must be webgl2 or webgpu (got ${formatLabel(backend)})`)
    }
    const errors = []
    const gpu = await openBackend(backend, errors)
    await gpu.init()
    check(gpu.getName().toLowerCase() === backend, 'backend fallback')
    const { gl, device } = gpu
    gl?.canvas.addEventListener('webglcontextlost', event => console.error('WebGL2 context lost', event.statusMessage))
    const extension = gl?.getExtension('WEBGL_debug_renderer_info')
    const info = device?.adapterInfo
    const hardware = gl ? gl.getParameter(extension.UNMASKED_RENDERER_WEBGL) :
        [info.vendor, info.architecture, info.device, info.description].filter(Boolean).join(' ')
    check(hardware && !/swiftshader|llvmpipe|software/i.test(hardware) && !info?.isFallbackAdapter, 'software adapter')
    const tracker = trackHandles(gpu)
    const budget = new GpuMemoryBudget({ limitBytes: byteLimit })
    const minBytes = count * (100 + cameraCount * (objects === 1 ? 64 : 96)) +
        cameraCount * computeTextureBytes({ ...raster, format: 'rgba32f' })
    const result = { hardware, minBytes, requestedLive: activeCount(spec), images: [] }
    const raw = async id => (await readRawRgbaTexture(gpu, id, { budget })).data
    const oracles = new Map()
    async function verify(scene, dx, save = false, size = raster) {
        for (const [i, { frame, camera }] of scene.views.entries()) {
            const key = [i, dx, size.width, size.height].join('/')
            if (!oracles.has(key)) oracles.set(key, reference(spec, backend, camera, dx, size))
            const expected = oracles.get(key)
            permutation(spec, expected, await raw(frame.order), await raw(frame.ids))
            const pixels = await raw(frame.texture)
            result.worst = Math.max(result.worst ?? 0, pixelError(pixels, expected.pixels))
            check(expected.live === result.requestedLive, 'wrong active count')
            result.live = expected.live
            if (save) result.images.push(pixels)
        }
    }

    let scene
    try {
        // A lower bound alone can disqualify a case before even the input
        // is materialized. Never change the requested count or raster.
        if (minBytes > byteLimit) {
            let refused
            try { budget.assertCanAdmit(minBytes) } catch (error) { refused = error }
            check(refused instanceof GpuMemoryBudgetError && tracker.allocations === 0, 'missing admission refusal')
            await refusalControl(gpu, budget, tracker, minBytes)
            result.refused = 'byte limit'
        } else if (activeCount(spec) > liveLimit) {
            check(tracker.allocations === 0, 'over-limit workload allocated')
            result.refused = 'outside repeat live range'
        } else {
            const data = inputs(spec)
            scene = await load(gpu, budget, spec, data)
            scene.render()
            await complete(gpu)
            await verify(scene, 0, true)
            scene.move(0.125)
            scene.render()
            await complete(gpu)
            await verify(scene, 0.125, true)
            check(result.images[0].some((v, i) => v !== result.images[spec.cameras][i]), 'edit has no visible effect')
            result.bytes = await residency(gpu, scene, budget, tracker, verify)
            scene.dispose()
            check(!tracker.live.size && !budget.liveCount, 'preflight survivor')
            const cold = [], edit = []
            for (let sample = 0; sample < 3; sample++) {
                await complete(gpu)
                const start = performance.now()
                scene = await load(gpu, budget, spec, data)
                scene.render()
                await complete(gpu)
                cold.push(performance.now() - start)
                await verify(scene, 0)
                const changed = performance.now()
                scene.move(0.125)
                scene.render()
                await complete(gpu)
                edit.push(performance.now() - changed)
                await verify(scene, 0.125)
                if (sample < 2) scene.dispose()
            }
            const ms = { cold: median(cold), edit: median(edit) }
            for (const stage of ['projection', 'sort', 'draw', 'frame']) {
                ms[stage] = await steady(gpu, scene, spec, stage)
                await verify(scene, 0.125)
            }
            for (const time of Object.values(ms)) check(Number.isFinite(time) && time > 0, 'invalid clock')
            result.ms = ms
            scene.dispose()
        }
        await complete(gpu)
        check(!tracker.live.size && !budget.liveCount && !gpu.textures.size, 'surviving resources')
        check(budget.peakBytes <= byteLimit, 'budget overflow')
        if (device) {
            const validation = await device.popErrorScope()
            check(!validation, validation?.message)
        }
        if (gl) check(gl.getError() === gl.NO_ERROR && !gl.isContextLost(), 'WebGL error')
        check(!errors.length, errors.join('\n'))
        return result
    } finally {
        scene?.dispose()
        gpu.destroy()
        device?.destroy()
    }
}
