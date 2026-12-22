// An independent embedder. No demo, renderer internals or backend adapters.
import {
    CanvasRenderer, GpuMemoryBudget, PointResource, loadPortablePackage,
    computeTextureBytes, computeStagingBufferBytes, measurePipelineBytes, safeAddBytes, safeMultiplyBytes,
} from '../../src/index.js'

const isRecord = value => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const ownProp = (obj, key) => (isRecord(obj) && Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined)

function formatLabel(value) {
    try {
        return typeof value === 'symbol' ? Symbol.prototype.toString.call(value) : String(value)
    } catch {
        return '[unprintable]'
    }
}

function assertBackendName(backend, fnName) {
    if (backend !== 'webgl2' && backend !== 'webgpu') {
        throw new TypeError(`${fnName} backend must be webgl2 or webgpu (got ${formatLabel(backend)})`)
    }
}

function assertPositiveSize(size, fnName) {
    const width = ownProp(size, 'width')
    const height = ownProp(size, 'height')
    if (!isRecord(size) ||
        !Number.isSafeInteger(width) || width < 1 ||
        !Number.isSafeInteger(height) || height < 1 ||
        !Number.isSafeInteger(width * height * 4)) {
        throw new RangeError(`${fnName} size must have positive safe-integer width and height`)
    }
}

export async function openProgram(files, backend, size, onError) {
    if (!files || typeof files === 'string' || typeof files[Symbol.iterator] !== 'function') {
        throw new TypeError('openProgram requires an iterable files collection')
    }
    if (Array.isArray(files)) {
        for (let i = 0; i < files.length; i++) {
            if (!Object.prototype.hasOwnProperty.call(files, i)) {
                throw new RangeError(`openProgram files[${i}] must not be sparse`)
            }
        }
    }
    assertBackendName(backend, 'openProgram')
    assertPositiveSize(size, 'openProgram')
    if (onError !== undefined && typeof onError !== 'function') {
        throw new TypeError('openProgram onError must be a function when provided')
    }
    const saved = loadPortablePackage(new Map(files), { backend, requirePointPayloads: true })
    if (!saved.definition || saved.diagnostics.length) throw new Error(JSON.stringify(saved.diagnostics))
    const renderer = new CanvasRenderer({
        canvas: document.createElement('canvas'), ...size, preferWebGPU: backend === 'webgpu',
        basePath: location.origin, useBundles: true, bundlePath: location.origin + '/effects', onError,
    })
    try {
        await renderer.registerPortableEffect({ ...saved.definition, shaders: saved.shaders }, { files: saved.files })
        await renderer.compile(saved.definition.defaultProgram)
        renderer.stop()
        const gpu = renderer.pipeline.backend
        if (gpu.getName().toLowerCase() !== backend) throw new Error('Host backend fallback')
        await renderer.render(0)
        const budget = new GpuMemoryBudget()
        return { renderer, loadPoints: () => PointResource.fromPortablePackage(saved, { backend: gpu, budget }) }
    } catch (error) {
        await renderer.dispose()
        throw error
    }
}

// Preview cameras share the saved points. Each sink owns its order, target and
// export queue. Reconfiguring the canvas does not resize a capture request.
export function captureViews(handle, cameras, size, onFrame, onError) {
    const renderer = ownProp(handle, 'renderer')
    const resource = ownProp(handle, 'resource')
    if (!isRecord(handle) || !isRecord(renderer) || !isRecord(resource) || !isRecord(resource.budget)) {
        throw new TypeError('captureViews requires a handle with renderer and resource.budget')
    }
    if (!isRecord(cameras)) {
        throw new TypeError('captureViews cameras must be a plain object')
    }
    const cameraEntries = Object.entries(cameras)
    for (const [name, camera] of cameraEntries) {
        if (!isRecord(camera)) {
            throw new TypeError(`captureViews cameras.${name} must be a plain object`)
        }
    }
    if (cameraEntries.length > 0) {
        if (typeof renderer.addSink !== 'function') {
            throw new TypeError('captureViews requires renderer.addSink when cameras are provided')
        }
        if (typeof renderer.createFrameExportQueue !== 'function' || typeof renderer.createPointView !== 'function') {
            throw new TypeError('captureViews requires renderer.createFrameExportQueue and renderer.createPointView when cameras are provided')
        }
        if (!isRecord(renderer.pipeline) || !isRecord(renderer.pipeline.backend) || typeof renderer.pipeline.backend.getName !== 'function') {
            throw new TypeError('captureViews requires renderer.pipeline.backend.getName when cameras are provided')
        }
        for (const method of ['entries', 'assertCanAdmit', 'transaction', 'release']) {
            if (typeof resource.budget[method] !== 'function') {
                throw new TypeError(`captureViews requires resource.budget.${method} when cameras are provided`)
            }
        }
    }
    assertPositiveSize(size, 'captureViews')
    if (typeof onFrame !== 'function') {
        throw new TypeError('captureViews requires an onFrame function')
    }
    if (onError !== undefined && typeof onError !== 'function') {
        throw new TypeError('captureViews onError must be a function when provided')
    }
    const { budget } = resource
    const slots = 2
    const outputs = new Map()
    let submissionId = 0

    function replace(nextSize) {
        assertPositiveSize(nextSize, 'captureViews.replace')
        const { width, height } = nextSize
        if (!outputs.size) return
        const descriptor = { width, height, format: 'rgba8unorm', colorSpace: 'srgb', alphaMode: 'opaque', fps: 60 }
        const backend = renderer.pipeline.backend.getName()
        // Packed callback storage, resolve texture, and padded transfer buffer.
        const packed = computeTextureBytes(descriptor)
        const transfer = computeStagingBufferBytes({ ...descriptor, backend })
        const bytes = safeMultiplyBytes(slots, safeAddBytes(safeMultiplyBytes(2, packed), transfer))
        const records = [...outputs.values()].map(({ id }) => ({ id, category: 'target', bytes }))
        const { textures, handleMap } = measurePipelineBytes(renderer.pipeline)
        const charged = new Set(budget.entries().map(entry => entry.handle))
        const outside = textures.reduce((sum, t) =>
            charged.has(handleMap.get(t.id)) ? sum : safeAddBytes(sum, t.bytes), 0)
        const staged = []
        // Reserve the queues together before creating any slots. A new view
        // charges pipeline storage itself while rendering its first frame.
        budget.assertCanAdmit(safeAddBytes(outside, safeMultiplyBytes(outputs.size, bytes)))
        budget.transaction(records, {
            releaseIds: records.map(record => record.id),
            allocate() {
                for (const output of outputs.values()) {
                    const queue = renderer.createFrameExportQueue({ slots, onError })
                    if (!queue) throw new Error('Frame export unavailable')
                    const next = { queue, descriptor }
                    staged.push({ output, next, old: output.current })
                    queue.configure(descriptor)
                    const old = output.current
                    if (old && old.descriptor.width === width && old.descriptor.height === height) {
                        next.view = old.view
                    } else {
                        next.view = renderer.createPointView(resource)
                        next.view.render(output.camera, descriptor)
                    }
                }
            },
            rollback() {
                for (const { output, next } of staged) {
                    next.queue.close()
                    if (next.view !== output.current?.view) next.view?.dispose()
                }
            },
        })
        for (const { output, next } of staged) output.current = next
        for (const { old, next } of staged) {
            old?.queue.close()
            if (old && old.view !== next.view) old.view.dispose()
        }
    }

    function close() {
        for (const output of [...outputs.values()]) output.remove()
    }

    try {
        for (const [name, camera] of cameraEntries) {
            const output = { id: 'capture_' + name, camera }
            const remove = renderer.addSink({
                configure() {}, // Explicit capture dimensions are independent of the canvas.
                submit(_, timestamp) {
                    const current = output.current
                    if (!current?.queue?.available) return false
                    const frame = current.view.render(camera, current.descriptor)
                    const key = { view: name, revision: frame.revision, submissionId: ++submissionId }
                    return current.queue.enqueue(frame.texture, timestamp, (image, stamp, context) => {
                        if (output.current !== current) return
                        onFrame({ ...context, timestamp: stamp, width: image.width, height: image.height, data: image.data.slice() })
                    }, key)
                },
                close(options) {
                    const old = output.current
                    output.current = null
                    outputs.delete(name)
                    old?.queue?.close?.(options)
                    old?.view?.dispose?.()
                    budget.release(output.id)
                },
            })
            if (typeof remove !== 'function') {
                throw new TypeError('captureViews renderer.addSink must return a remove function')
            }
            output.remove = remove
            outputs.set(name, output)
        }
        replace(size)
    } catch (error) {
        close()
        throw error
    }
    return {
        replace, close,
        remove(name) { outputs.get(name)?.remove() },
        poll() { for (const output of outputs.values()) output.current?.queue?.poll() },
    }
}
