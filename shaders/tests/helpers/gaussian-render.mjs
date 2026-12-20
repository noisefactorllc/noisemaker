import { PointResource, readRawRgbaTexture, writeRawRgbaTexture } from '../../src/runtime/point-resource.js'
import { GpuMemoryBudget, GpuMemoryBudgetError, measurePipelineBytes } from '../../src/runtime/gpu-memory-budget.js'
import { WebGL2Backend } from '../../src/runtime/backends/webgl2.js'
import { WebGPUBackend } from '../../src/runtime/backends/webgpu.js'
import { GaussianRenderer } from '../../src/rendering/gaussian-renderer.js'
import { check, trackHandles } from './gaussian-handles.mjs'

export { check, trackHandles }

const isRecord = value => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const ownProp = (obj, key) => (isRecord(obj) && Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined)

function formatLabel(value) {
    try {
        return typeof value === 'symbol' ? Symbol.prototype.toString.call(value) : String(value)
    } catch {
        return '[unprintable]'
    }
}

function assertNumberTuple(value, expectedLength, label, requireSafeInteger = false) {
    if (!Array.isArray(value) || value.length !== expectedLength) {
        throw new RangeError(`${label} must contain ${expectedLength} ${requireSafeInteger ? 'finite safe integers' : 'numbers'}`)
    }
    for (let i = 0; i < expectedLength; i++) {
        if (!Object.prototype.hasOwnProperty.call(value, i) || typeof value[i] !== 'number' ||
            (requireSafeInteger && !Number.isSafeInteger(value[i]))) {
            throw new RangeError(`${label} must contain ${expectedLength} ${requireSafeInteger ? 'finite safe integers' : 'numbers'}`)
        }
    }
}

export async function openBackend(name, errors) {
    if (name !== 'webgl2' && name !== 'webgpu') {
        throw new TypeError(`openBackend backend must be webgl2 or webgpu (got ${formatLabel(name)})`)
    }
    if (!Array.isArray(errors)) {
        throw new TypeError('openBackend requires an errors array')
    }
    if (name === 'webgl2') {
        const gl = document.createElement('canvas').getContext('webgl2')
        check(gl, 'WebGL2 unavailable')
        return new WebGL2Backend(gl)
    }
    const adapter = await navigator.gpu?.requestAdapter()
    check(adapter, 'WebGPU unavailable')
    const device = await adapter.requestDevice()
    device.addEventListener('uncapturederror', event => errors.push(event.error.message))
    device.pushErrorScope('validation')
    return new WebGPUBackend(device, null)
}

export async function read(backend, budget, id) {
    if (!isRecord(backend) || !backend.textures || typeof backend.textures.get !== 'function') {
        throw new TypeError('read requires a backend with a textures Map')
    }
    if (!isRecord(budget)) {
        throw new TypeError('read requires a budget object')
    }
    if (typeof id !== 'string' || !id.trim() || id.includes('\0')) {
        throw new TypeError('read requires a non-empty texture id string without NUL bytes')
    }
    const tex = backend.textures.get(id)
    if (!tex) {
        throw new Error(`read: missing texture ${id}`)
    }
    const width = ownProp(tex, 'width')
    const height = ownProp(tex, 'height')
    const rowBytes = Number.isSafeInteger(width) && width >= 1 ? Math.ceil(width * 16 / 256) * 256 : Number.NaN
    const paddedBytes = Number.isSafeInteger(height) && height >= 1 ? rowBytes * height : Number.NaN
    if (!Number.isSafeInteger(width) || width < 1 || !Number.isSafeInteger(height) || height < 1 ||
        !Number.isSafeInteger(width * 16) || !Number.isSafeInteger(rowBytes) || !Number.isSafeInteger(paddedBytes)) {
        throw new RangeError(`read: invalid texture dimensions for ${id}`)
    }
    // Reserve the padded copy even when the device layout needs fewer pixels.
    const bytes = ownProp(backend, 'device') ? paddedBytes : 0
    if (bytes) budget.reserve({ id: 'readback', category: 'view', bytes })
    try {
        return (await readRawRgbaTexture(backend, id)).data
    } finally {
        if (bytes) budget.release('readback')
    }
}

function createResource(backend, budget, localTransform) {
    return PointResource.createStandalone({
        backend, budget, width: 3, height: 2, capacity: 5, kind: 'gaussians', localTransform,
    })
}

export async function populate(backend, resource, points, slots = [2, 3, 0, 4, 1]) {
    if (!Array.isArray(points)) {
        throw new TypeError('populate requires a points array')
    }
    if (!Array.isArray(slots) || slots.length < points.length) {
        throw new RangeError('populate slots must be an array with at least points.length entries')
    }
    // Non-square storage with a sparse row boundary and an unused tail.
    const entries = []
    for (let i = 0; i < points.length; i++) {
        if (!Object.prototype.hasOwnProperty.call(points, i) || !isRecord(points[i])) {
            throw new TypeError(`populate points[${i}] must be a plain point object`)
        }
        if (!Object.prototype.hasOwnProperty.call(slots, i) || !Number.isSafeInteger(slots[i]) || slots[i] < 0) {
            throw new RangeError(`populate slots[${i}] must be a non-negative safe integer`)
        }
        const point = points[i]
        const center = ownProp(point, 'center')
        const scale = ownProp(point, 'scale')
        const rotation = ownProp(point, 'rotation')
        const color = ownProp(point, 'color')
        const id = ownProp(point, 'id')
        if (!Array.isArray(center) || !Array.isArray(scale) || !Array.isArray(rotation) || !Array.isArray(color) || !Array.isArray(id)) {
            throw new TypeError(`populate points[${i}] must provide own center, scale, rotation, color, and id arrays`)
        }
        assertNumberTuple(center, 3, `populate points[${i}].center`)
        assertNumberTuple(scale, 3, `populate points[${i}].scale`)
        assertNumberTuple(rotation, 4, `populate points[${i}].rotation`)
        assertNumberTuple(color, 4, `populate points[${i}].color`)
        assertNumberTuple(id, 4, `populate points[${i}].id`, true)
        if (id.some(v => v < 0)) {
            throw new RangeError(`populate points[${i}].id limbs must be non-negative`)
        }
        const objectId = id[0] * 65536 + id[1]
        const birthId = id[2] * 16777216 + id[3]
        if (!Number.isSafeInteger(objectId) || !Number.isSafeInteger(birthId)) {
            throw new RangeError(`populate points[${i}].id exceeds safe-integer objectId/birthId bounds`)
        }
        entries.push({
            slot: slots[i], xyz: [...center, 1], scale: [...scale, 0], rotation,
            linearColor: color, objectId, birthId,
        })
    }
    if (!isRecord(resource) || typeof resource.writeSlots !== 'function') {
        throw new TypeError('populate requires a resource with writeSlots()')
    }
    // Inject nonfinite renderer probes directly into storage. Normal slot
    // writes reject these values before the shader can exercise its cull.
    const probes = []
    for (const entry of entries) {
        for (const name of ['xyz', 'rotation', 'linearColor']) {
            if (entry[name].every(Number.isFinite)) continue
            probes.push({ slot: entry.slot, name, tuple: entry[name] })
            entry[name] = entry[name].map(v => Number.isFinite(v) ? v : 0)
        }
    }
    await resource.writeSlots(entries, { clearUnlisted: true })
    for (const { slot, name, tuple } of probes) {
        const { data } = await resource.readAttribute(name)
        data.set(tuple, slot * 4)
        await writeRawRgbaTexture(backend, resource.getAttributeTextureId(name), data)
    }
}

// A synthetic emitter owns the legacy surfaces. The converted resource must
// neither claim these handles in its own budget nor destroy them on disposal.
async function borrowedPositions(backend, budget, fixture) {
    const emitter = PointResource.createStandalone({ backend, budget, width: 3, height: 2 })
    const state = { global_xyz: 'xyz', global_vel: 'vel', global_rgba: 'legacyRgba' }
    const surfaces = new Map(Object.values(state).map(key => [key, { read: emitter.getAttributeTextureId(key) }]))
    const pipeline = {
        backend, surfaces, parseGlobalName: name => name,
        graph: { stepStateKeys: { 0: { op: 'pointsEmit', state } } },
    }
    const borrowed = PointResource.attachToLegacyEmitter({ pipeline })
    try {
        await borrowed.convertToGaussians()
        check(!borrowed.attributes.xyz.owned, 'position texture should be borrowed')
        const id = borrowed.getAttributeTextureId('xyz')
        const prior = backend.textures.get(id).handle
        const result = await capture(backend, borrowed.budget, fixture, borrowed)
        check(backend.textures.get(id)?.handle === prior, 'borrowed texture retired')
        check(borrowed.budget.liveCount === 0, 'converted resource leaked')
        return result
    } finally {
        borrowed.dispose()
        emitter.dispose()
    }
}

// Transfer every nonzero channel, including unexpected RGB when alpha is zero.
// Omitted pixels are exactly transparent. Both raw targets store row zero first
// in bottom-left image space, while the oracle expects a top-first readback.
function pixels(data, { width, height }) {
    const result = []
    for (let row = 0; row < height; row++) {
        for (let x = 0; x < width; x++) {
            const i = 4 * ((height - 1 - row) * width + x)
            if (data[i] !== 0 || data[i + 1] !== 0 || data[i + 2] !== 0 || data[i + 3] !== 0) {
                result.push([x, row, ...data.subarray(i, i + 4)])
            }
        }
    }
    return result
}

async function capture(backend, budget, fixture, resource = createResource(backend, budget, fixture.localTransform)) {
    const { points, view, size, projection, translation } = fixture
    const renderer = new GaussianRenderer(backend, resource)
    try {
        await populate(backend, resource, points)
        const raw = id => read(backend, budget, id)
        if (translation) {
            // Translate only the center of this one-point resource. The
            // derivative must be recomputed from its new view-space position.
            const before = renderer.render(view, { ...size, projection })
            const transform = resource.localTransform
            transform.set(translation, 12)
            resource.setTransform(transform)
            check(resource.revision > before.revision, 'translation did not advance the resource revision')
        }
        const revision = resource.revision
        const output = renderer.render(view, { ...size, projection })
        check(output.revision === revision && resource.revision === revision, 'render advanced point state')
        if (translation) {
            for (const name of ['scale', 'rotation']) {
                const attr = await raw(resource.getAttributeTextureId(name))
                check(points[0][name].every((v, i) => Math.fround(v) === attr[8 + i]), `translation changed ${name}`)
            }
        }
        const order = await raw(output.order)
        const centers = await raw(output.centers)
        const conics = await raw(output.conics)
        const ids = await raw(resource.getAttributeTextureId('ids'))
        const projected = []
        for (let i = 0; i < order.length; i += 4) {
            if (order[i + 2] === 0) continue
            const j = 4 * (order[i + 1] * resource.width + order[i])
            projected.push({
                id: Array.from(ids.subarray(j, j + 4)),
                center: Array.from(centers.subarray(j, j + 4)),
                conic: Array.from(conics.subarray(j, j + 4)),
            })
        }
        return { projected, pixels: pixels(await raw(output.texture), size) }
    } finally {
        renderer.dispose()
        resource.dispose()
    }
}

export function checkLive(budget, tracker) {
    if (!isRecord(budget) || typeof budget.entries !== 'function') {
        throw new TypeError('checkLive requires a budget with entries()')
    }
    if (!isRecord(tracker) || !(tracker.live instanceof Map)) {
        throw new TypeError('checkLive requires a tracker with a live Map')
    }
    check(budget.liveBytes === tracker.bytes, `live bytes: ${budget.liveBytes} vs ${tracker.bytes}`)
    for (const record of budget.entries()) {
        check(tracker.live.get(record.handle) === record.bytes, `handle mismatch: ${record.id}`)
    }
}

async function memory(backend, budget, tracker, { view, points, size }) {
    const resource = createResource(backend, budget)
    const primary = new GaussianRenderer(backend, resource)
    const secondary = new GaussianRenderer(backend, resource)
    const resize = { width: 257, height: 213 }
    try {
        await populate(backend, resource, points)
        const priorAllocations = tracker.allocations
        budget.setLimitBytes(budget.liveBytes)
        let refusal
        try {
            primary.render(view, size)
        } catch (error) {
            refusal = error
        }
        check(refusal instanceof GpuMemoryBudgetError && tracker.allocations === priorAllocations,
            'initial admission allocated before checking the budget')
        budget.setLimitBytes(Infinity)
        const initial = primary.render(view, size)
        secondary.render(view, { ...size, projection: 'orthographic' })
        checkLive(budget, tracker)
        const breakdown = budget.breakdown().byCategory
        const measured = measurePipelineBytes({ backend }).byCategory
        for (const category of ['object', 'order', 'view', 'target']) {
            const uniforms = category === 'view' && backend.device ? 2 * 160 : 0
            check(measured[category] + uniforms === breakdown[category], `wrong ${category} accounting`)
        }
        const prior = await read(backend, budget, initial.texture)
        const revision = resource.revision
        const before = new Map(tracker.live)
        const allocationCount = tracker.allocations
        const live = tracker.bytes
        const required = live + resize.width * resize.height * 16
        budget.setLimitBytes(required - 1)
        let refused = false
        try {
            primary.render(view, resize)
        } catch (e) {
            if (!(e instanceof GpuMemoryBudgetError) || e.requiredBytes !== required) throw e
            refused = true
        }
        check(refused && tracker.allocations === allocationCount, 'refusal allocated GPU handles')
        check(resource.revision === revision && tracker.bytes === live, 'refusal changed state')
        check(before.size === tracker.live.size && [...before.keys()].every(h => tracker.live.has(h)), 'refusal changed handles')
        checkLive(budget, tracker)
        const after = await read(backend, budget, initial.texture)
        check(after.every((value, i) => value === prior[i]), 'refusal changed pixels')

        const accepted = []
        for (const extra of [0, 1]) {
            tracker.resetPeak()
            budget.setLimitBytes(required + extra)
            const output = primary.render(view, extra ? size : resize)
            checkLive(budget, tracker)
            check(tracker.peak === required, 'simultaneous residency mismatch')
            check(resource.revision === revision, 'resize changed point state')
            accepted.push(tracker.peak)
            budget.setLimitBytes(Infinity)
            const image = await read(backend, budget, output.texture)
            const { width, height } = extra ? size : resize
            check(image[4 * (Math.floor(height / 2) * width + Math.floor(width / 2)) + 3] === 0.5, 'resize lost center')
        }
        secondary.dispose()
        checkLive(budget, tracker)
        const remaining = await read(backend, budget, primary.render(view, size).texture)
        check(remaining.every((value, i) => value === prior[i]), 'view removal changed primary')
        for (const [width, height] of [[4, 2], [1, 1]]) {
            const capacity = width * height
            await resource.stageReplaceOwnedAttributes({ width, height, capacity, preserveContents: false })
            await populate(backend, resource, [{ ...points[0], id: [0, 0, 0, capacity] }], [capacity - 1])
            const snapshot = resource.revision
            const peak = tracker.bytes + capacity * 4 * 16
            budget.setLimitBytes(peak - 1)
            const count = tracker.allocations
            let error
            try {
                primary.render(view, size)
            } catch (e) { error = e }
            check(error instanceof GpuMemoryBudgetError && error.requiredBytes === peak &&
                count === tracker.allocations, 'point resize missed simultaneous storage')
            budget.setLimitBytes(peak)
            tracker.resetPeak()
            const current = primary.render(view, size)
            check(tracker.peak === peak && resource.revision === snapshot, 'point resize changed state or budget')
            checkLive(budget, tracker)
            for (const id of [current.order, current.centers, current.conics]) {
                const texture = backend.textures.get(id)
                check(texture.width === width && texture.height === height, 'stale projection dimensions')
            }
            budget.setLimitBytes(Infinity)
            const image = await read(backend, budget, current.texture)
            check(image.every((v, i) => v === prior[i]), 'point resize lost the last live slot')
        }
        return { breakdown, required, refused, accepted }
    } finally {
        secondary.dispose()
        primary.dispose()
        resource.dispose()
    }
}

export async function runGaussianFixtures(name, fixtures) {
    if (name !== 'webgl2' && name !== 'webgpu') {
        throw new TypeError(`runGaussianFixtures backend must be webgl2 or webgpu (got ${formatLabel(name)})`)
    }
    if (!Array.isArray(fixtures) || fixtures.length === 0) {
        throw new RangeError('runGaussianFixtures requires a non-empty fixtures array')
    }
    for (let i = 0; i < fixtures.length; i++) {
        if (!Object.prototype.hasOwnProperty.call(fixtures, i) || !isRecord(fixtures[i])) {
            throw new TypeError(`runGaussianFixtures fixtures[${i}] must be a plain object`)
        }
    }
    const errors = []
    const backend = await openBackend(name, errors)
    try {
        await backend.init()
        const realized = backend.getName().toLowerCase()
        check(realized === name, `Unexpected backend: ${realized}`)
        const budget = new GpuMemoryBudget()
        const tracker = trackHandles(backend)
        const images = []
        for (const fixture of fixtures) {
            images.push(fixture.borrowed
                ? await borrowedPositions(backend, budget, fixture)
                : await capture(backend, budget, fixture))
            check(!tracker.live.size && !budget.liveCount, `leaked resources in ${fixture.name}`)
        }
        const residency = await memory(backend, budget, tracker, fixtures[0])
        if (backend.device) {
            await backend.queue.onSubmittedWorkDone()
            const error = await backend.device.popErrorScope()
            if (error) errors.push(error.message)
        } else {
            check(backend.gl.getError() === backend.gl.NO_ERROR, 'WebGL2 error')
        }
        check(!errors.length, errors.join('\n'))
        checkLive(budget, tracker)
        check(!backend.textures.size && !tracker.live.size && !budget.liveCount, 'GPU handles survived disposal')
        return { realized, images, residency, survivors: tracker.live.size }
    } finally {
        backend.destroy()
        backend.device?.destroy()
    }
}
