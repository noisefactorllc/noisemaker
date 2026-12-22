import assert from 'node:assert/strict'
import test from 'node:test'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { camera, drawOrder, raster, sample } from './helpers/gaussian-oracle.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
process.env.SHADE_PROJECT_ROOT = root
const effectsDir = process.env.SHADE_EFFECTS_DIR
if (!effectsDir) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')
const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')

const points = [
    { center: [0, 0, -2], color: [1, 0, 0, 0.5], scale: [0.125, 0.0625, 0.125], rotation: [0, 0, 1, 2], id: [0, 3, 0, 4] },
    { center: [0, 0, -3], color: [0, 0, 1, 0.5], scale: [0.125, 0.125, 0.125], rotation: [0, 0, 0, 1], id: [0, 3, 0, 1] },
]
const moved = [0.125, -0.0625, -2]
const rear = { ...camera, pos: [0, 0, -5], target: [0, 0, 0] }

// Make a real saved package in a separate page. Only its files cross to the host.
async function save({ backend, points }) {
    const { openBackend } = await import('/shaders/tests/helpers/gaussian-render.mjs')
    const { buildLayoutV1RoundtripFixture } = await import('/shaders/tests/helpers/point-attribute-layout-fixtures.mjs')
    const { createGaussianPointResource, exportGaussianSourcePackage } = await import('/shaders/src/runtime/gaussian-ply.js')
    const errors = []
    const gpu = await openBackend(backend, errors)
    await gpu.init()
    if (gpu.getName().toLowerCase() !== backend) throw new Error('Writer backend fallback')
    const resource = await createGaussianPointResource(gpu, points.map(p => ({
        ...p, objectId: p.id[1], birthId: p.id[3],
    })))
    try {
        const { files, definition } = buildLayoutV1RoundtripFixture({ func: 'savedGaussians' })
        definition.defaultProgram = 'search user\nsavedGaussians().write(o0)\nrender(o0)'
        files.set('definition.json', new TextEncoder().encode(JSON.stringify(definition)))
        const saved = await exportGaussianSourcePackage(resource, files, { kind: 'procedural', seed: 42 })
        if (gpu.device) {
            const error = await gpu.device.popErrorScope()
            if (error) throw new Error(error.message)
        }
        if (gpu.gl && gpu.gl.getError() !== gpu.gl.NO_ERROR) throw new Error('writer WebGL error')
        if (errors.length) throw new Error(errors.join('\n'))
        return [...saved.files]
    } finally {
        resource.dispose()
        gpu.destroy()
        gpu.device?.destroy()
    }
}

async function embed({ backend, files, camera, rear, size, moved }) {
    const nm = await import('/shaders/src/index.js')
    const { openProgram, captureViews } = await import('/shaders/tests/helpers/gaussian-host.mjs')
    const { check, trackHandles } = await import('/shaders/tests/helpers/gaussian-handles.mjs')
    const onError = error => console.error(error.message ?? String(error))
    const { renderer, loadPoints } = await openProgram(files, backend, size, onError)
    const gpu = renderer.pipeline.backend
    gpu.device?.addEventListener('uncapturederror', event => onError(event.error))
    gpu.device?.pushErrorScope('validation')
    const pipelineBytes = nm.measurePipelineBytes(renderer.pipeline).totalBytes
    const tracker = trackHandles(gpu)
    const resource = await loadPoints()
    const { budget } = resource

    // Observe actual slot and handle lifetimes separately from admission.
    const slots = new Set(), queues = [], views = new Map(), callbacks = []
    let failAt = 0, created = 0, peak = 0
    const measured = () => pipelineBytes + tracker.bytes + [...slots].reduce((n, s) => n + s.data.byteLength, 0)
    const makeQueue = renderer.createFrameExportQueue.bind(renderer)
    renderer.createFrameExportQueue = options => {
        const queue = makeQueue(options)
        queues.push(queue)
        const { adapter } = queue
        const create = adapter.createSlot.bind(adapter), destroy = adapter.destroySlot.bind(adapter)
        adapter.createSlot = (...args) => {
            if (++created === failAt) throw new Error('injected slot failure')
            const slot = create(...args)
            slots.add(slot)
            peak = Math.max(peak, measured())
            return slot
        }
        adapter.destroySlot = slot => {
            destroy(slot)
            check(slots.delete(slot) && slot.destroyed && !slot.registered, 'slot cleanup')
        }
        const enqueue = queue.enqueue.bind(queue)
        queue.enqueue = (texture, stamp, callback, key) => {
            callbacks.push(() => callback({ data: new Uint8Array() }, stamp, key))
            return enqueue(texture, stamp, callback, key)
        }
        return queue
    }
    const makeView = renderer.createPointView.bind(renderer)
    renderer.createPointView = resource => {
        const view = makeView(resource)
        const render = view.render.bind(view)
        view.render = (cam, dimensions) => {
            const frame = render(cam, dimensions)
            views.set(cam, frame)
            return frame
        }
        return view
    }

    const received = new Map()
    const onFrame = frame => {
        const key = [frame.view, frame.revision, frame.submissionId].join('/')
        check(!received.has(key), 'duplicate ' + key)
        check(![...slots].some(slot => slot.data.buffer === frame.data.buffer), 'borrowed pixels')
        received.set(key, frame)
    }
    const capture = captureViews({ renderer, resource }, { front: camera, back: rear }, size, onFrame, onError)
    const draw = () => renderer.render(0)
    async function drain(count) {
        for (let i = 0; i < 120 && received.size < count; i++) {
            await new Promise(requestAnimationFrame)
            capture.poll()
        }
        check(received.size === count, 'received ' + received.size + ' of ' + count)
    }
    const raw = async id => (await nm.readRawRgbaTexture(gpu, id, { budget })).data
    async function readOrder(cam) {
        const { order, ids } = views.get(cam)
        const sorted = await raw(order), identities = await raw(ids)
        const result = []
        for (let i = 0; i < sorted.length; i += 4) {
            if (!sorted[i + 2]) continue
            const offset = 4 * (sorted[i] + sorted[i + 1] * resource.width)
            result.push(Array.from(identities.slice(offset, offset + 4)))
        }
        return result
    }
    try {
        const revision = resource.revision
        // Force identical presentation times across cameras and submissions.
        for (let i = 0; i < 3; i++) renderer.pipeline.render(0, 42)
        check(queues.length === 2 && slots.size === 4 && queues.every(q => !q.available && q.stats.accepted === 2),
            'queues did not saturate')
        check(callbacks.length === 4, 'accepted overflow')
        check(views.get(camera).order !== views.get(rear).order, 'shared order')
        const orders = [await readOrder(camera), await readOrder(rear)]
        await drain(4)
        const frames = () => [...received.values()].sort((a, b) => a.submissionId - b.submissionId)
        check(frames().every(frame => frame.timestamp === 42), 'timestamps differ')
        const live = measured(), breakdown = budget.breakdown().byCategory
        check(live === pipelineBytes + budget.liveBytes, 'ledger ' + (pipelineBytes + budget.liveBytes) + ' measured ' + live)
        const plane = resource.width * resource.height * 16
        check(breakdown.order === 4 * plane && breakdown.view === 4 * plane + (gpu.device ? 320 : 0), 'view residency')
        const packed = size.width * 4 * size.height
        const staging = gpu.device ? Math.ceil(size.width * 4 / 256) * 256 * size.height : packed
        const queueBytes = 4 * (packed * 2 + staging)
        check(breakdown.target === queueBytes + 2 * size.width * size.height * 16, 'queue residency')
        const required = live + queueBytes
        const prior = [...tracker.live.keys()], original = [...slots]
        const snapshots = await Promise.all([camera, rear].map(cam => raw(views.get(cam).texture)))
        async function unchanged() {
            check(measured() === live && budget.liveBytes + pipelineBytes === live, 'changed bytes')
            check(resource.revision === revision && tracker.live.size === prior.length &&
                prior.every(h => tracker.live.has(h)) && original.every(slot => slots.has(slot)), 'changed revision or handles')
            for (const [index, cam] of [camera, rear].entries()) {
                const image = await raw(views.get(cam).texture)
                check(image.every((x, i) => x === snapshots[index][i]), 'changed old target')
            }
        }
        const before = tracker.allocations
        budget.setLimitBytes(required - 1)
        let refused
        try { capture.replace(size) } catch (error) { refused = error }
        check(refused instanceof nm.GpuMemoryBudgetError && refused.requiredBytes === required &&
            tracker.allocations === before && created === 4, 'preflight refusal')
        budget.setLimitBytes(Infinity)
        await unchanged()
        failAt = created + 4
        let failed
        try { capture.replace(size) } catch (error) { failed = error }
        check(failed?.message === 'injected slot failure' && slots.size === 4, 'partial configuration leaked')
        await unchanged()
        await draw()
        await drain(6)
        check(queues.slice(0, 2).every(q => q.stats.completed === 3), 'old queues stopped')
        const peaks = []
        for (const extra of [0, 1]) {
            const old = [...slots]
            peak = 0
            budget.setLimitBytes(required + extra)
            capture.replace(size)
            check(peak === required && measured() === live && slots.size === 4 && old.every(s => !slots.has(s)), 'swap')
            peaks.push(peak)
            budget.setLimitBytes(Infinity)
            await draw()
            // Leave the second pair pending across the point edit.
            if (!extra) await drain(8)
        }
        await resource.moveCenterByIdentity({ objectId: 3, birthId: 4 }, moved)
        check(resource.revision !== revision, 'edit did not change revision')
        await draw()
        await drain(12)
        const resized = { width: 143, height: 97 }
        await draw()
        const oldQueues = queues.slice(-2)
        const stale = callbacks.slice(-2)
        capture.replace(resized)
        check(oldQueues.every(q => q.stats.dropped === 1), 'pending replacement')
        stale.forEach(late => late())
        check(received.size === 12, 'retired callback')
        await draw()
        const pending = queues.at(-1)
        const late = callbacks.at(-1)
        capture.remove('back')
        capture.remove('back')
        check(pending.stats.dropped === 1 && slots.size === 2, 'pending removal')
        await gpu.device?.queue.onSubmittedWorkDone()
        pending.poll()
        late()
        await drain(13)
        await draw()
        await drain(14)
        capture.close()
        capture.close()
        capture.poll()
        check(!slots.size && queues.every(q => q.stats.failed === 0 &&
            q.stats.accepted === q.stats.completed + q.stats.dropped), 'unaccounted slots')
        const edited = resource.revision
        resource.dispose()
        let refusedDisposed = false
        try { renderer.createPointView(resource) } catch { refusedDisposed = true }
        check(refusedDisposed, 'accepted a disposed resource')
        check(!budget.liveCount && !budget.liveBytes, 'surviving allocations')
        if (gpu.device) {
            const error = await gpu.device.popErrorScope()
            check(!error, error?.message)
        }
        if (gpu.gl) check(gpu.gl.getError() === gpu.gl.NO_ERROR, 'WebGL error')
        await renderer.dispose()
        check(!tracker.live.size && !gpu.textures.size, 'surviving GPU handles ' + tracker.live.size)
        return { frames: frames(), revision, edited, orders, resized,
            evidence: { backend, pipelineBytes, breakdown, live, queueBytes, peaks, survivors: tracker.live.size } }
    } finally {
        capture.close()
        resource.dispose()
        await renderer.dispose()
    }
}

function verify({ frames, revision, edited, orders, resized, evidence }, backend) {
    assert.equal(evidence.backend, backend)
    assert.deepEqual(frames.map(f => f.submissionId), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 15, 17])
    const updated = points.map((p, i) => i ? p : { ...p, center: moved })
    const oracle = (source, view, size) => drawOrder(source, { backend, size, view, projection: 'perspective' })
    assert.deepEqual(orders, [camera, rear].map(view => oracle(points, view, raster).map(p => p.id)))
    let worst = 0
    for (const { view, submissionId, revision: rev, width, height, data } of frames) {
        const front = submissionId % 2 === 1
        const changed = submissionId > 10
        assert.equal(view, front ? 'front' : 'back')
        assert.equal(rev, changed ? edited : revision)
        const size = submissionId > 12 ? resized : raster
        assert.deepEqual({ width, height }, size)
        assert.equal(data.length, width * height * 4)
        const order = oracle(changed ? updated : points, front ? camera : rear, size)
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const rgba = sample(order, x, y, size)
                const index = 4 * (y * width + x)
                for (let k = 0; k < 4; k++) {
                    const expected = k === 3 ? 255 : Math.round(rgba[k] * 255)
                    const difference = Math.abs(expected - data[index + k])
                    if (difference > 1) assert.fail(`${backend} ${submissionId} (${x},${y})[${k}] ${data[index + k]} vs ${expected}`)
                    worst = Math.max(worst, difference)
                }
            }
        }
    }
    console.log(JSON.stringify({ ...evidence, worst }))
}

test('saved-host, simultaneous-capture, staged-replacement and pending-removal', async () => {
    const url = await acquireServer(0, root, effectsDir)
    let browser
    try {
        browser = await launchShaderTestBrowser()
        // Check both devices and their oracles even when a driver reports a warning.
        const errors = []
        const run = async (fn, args) => {
            const page = await browser.newPage()
            page.on('pageerror', error => errors.push(error.message))
            page.on('console', message => {
                if (['warning', 'error'].includes(message.type())) errors.push(message.text())
            })
            try {
                await page.goto(url + '/shaders/tests/blank.html')
                return await page.evaluate(fn, args)
            } finally {
                await page.close()
            }
        }
        let previous
        for (const backend of ['webgl2', 'webgpu']) {
            const files = await run(save, { backend, points })
            const result = await run(embed, { backend, files, camera, rear, size: raster, moved })
            verify(result, backend)
            if (previous) {
                for (const [i, frame] of result.frames.entries()) {
                    assert.ok(frame.data.every((value, j) => Math.abs(value - previous[i].data[j]) <= 1), 'backend mismatch')
                }
            }
            previous = result.frames
        }
        assert.deepEqual(errors, [])
    } finally {
        if (browser) await browser.close()
        await releaseServer()
    }
})
