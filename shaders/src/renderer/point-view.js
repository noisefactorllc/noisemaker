import { Pipeline } from '../runtime/pipeline.js'
import { computeTextureBytes, measurePipelineBytes } from '../runtime/gpu-memory-budget.js'
import { validateProgramCamera } from '../scene/camera-contract.js'

let nextView = 0

const SET_ADD = Set.prototype.add
const SET_HAS = Set.prototype.has
const MAP_CLEAR = Map.prototype.clear
const MAP_FOR_EACH = Map.prototype.forEach
const MAP_GET = Map.prototype.get
const MAP_HAS = Map.prototype.has
const MAP_SET = Map.prototype.set

function isPlainOptionsObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value)
}

function ownProp(obj, key) {
    return isPlainOptionsObject(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function safeArrayLength(arr) {
    const length = arr.length
    return Number.isSafeInteger(length) && length >= 0 && length <= 0xffffffff ? length : 0
}

function appendOwnArrayItem(target, value) {
    Object.defineProperty(target, target.length, {
        __proto__: null,
        value,
        writable: true,
        enumerable: true,
        configurable: true
    })
}

// Only the read-only billboard consumer may run against committed particles.
// The step is required when the emitter has more than one such consumer.
function billboardStep(pipeline, resource, step) {
    const getPointResource = isPlainOptionsObject(pipeline) ? pipeline.getPointResource : undefined
    if (typeof getPointResource !== 'function' ||
        !isPlainOptionsObject(resource) || resource.disposed) {
        throw new TypeError('Expected an attached point resource from this renderer')
    }
    const consumers = resource.consumers
    if (!Array.isArray(consumers) || Reflect.apply(getPointResource, pipeline, [resource.id]) !== resource) {
        throw new TypeError('Expected an attached point resource from this renderer')
    }
    if (step !== undefined && (typeof step !== 'number' || !Number.isSafeInteger(step) || step < 0)) {
        throw new RangeError('Point view step must be a non-negative integer')
    }
    const matches = []
    const consumerCount = safeArrayLength(consumers)
    for (let i = 0; i < consumerCount; i++) {
        if (!Object.hasOwn(consumers, i)) continue
        const consumer = consumers[i]
        if (ownProp(consumer, 'op') === 'render.pointsBillboardRender' &&
            (step === undefined || ownProp(consumer, 'step') === step)) {
            appendOwnArrayItem(matches, consumer)
        }
    }
    if (matches.length !== 1) throw new RangeError('Select one pointsBillboardRender consumer step')
    const index = step === undefined ? ownProp(matches[0], 'step') : step
    if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0) {
        throw new RangeError('Point view step must be a non-negative integer')
    }
    const stepStateKeys = pipeline.graph?.stepStateKeys
    const binding = stepStateKeys && typeof stepStateKeys === 'object' && Object.hasOwn(stepStateKeys, index)
        ? stepStateKeys[index]
        : null
    const shared = ownProp(binding, 'shared')
    if (!isPlainOptionsObject(shared)) {
        throw new Error('Point views require a read-only billboard consumer')
    }
    const sharedValues = Object.values(shared)
    const particles = []
    for (let i = 0; i < sharedValues.length; i++) {
        const entry = sharedValues[i]
        if (ownProp(entry, 'group') === 'particles') {
            appendOwnArrayItem(particles, entry)
        }
    }
    if (!particles.length) {
        throw new Error('Point views require a read-only billboard consumer')
    }
    const ownerStep = resource.ownerStep
    for (let i = 0; i < particles.length; i++) {
        const entry = particles[i]
        if (ownProp(entry, 'ownerStep') !== ownerStep ||
            ownProp(entry, 'role') !== 'reader' || ownProp(entry, 'resourceRole') !== 'read') {
            throw new Error('Point views require a read-only billboard consumer')
        }
    }
    return index
}

function planTargets(frame, resource, step, width, height, owner) {
    const { graph } = frame
    const state = graph.stepStateKeys[step].state
    const source = []
    const graphPasses = graph.passes
    if (Array.isArray(graphPasses)) {
        const passCount = safeArrayLength(graphPasses)
        for (let i = 0; i < passCount; i++) {
            if (!Object.hasOwn(graphPasses, i)) continue
            const pass = graphPasses[i]
            if (isPlainOptionsObject(pass) && pass.stepIndex === step && pass.effectFunc === 'pointsBillboardRender') {
                appendOwnArrayItem(source, pass)
            }
        }
    }
    const trail = state.global_billboard_trail
    const output = source.length > 0 ? source[source.length - 1]?.outputs?.fragColor : undefined
    const prefix = `pointCamera${++nextView}`
    const records = []
    const names = new Map()
    function allocate(id, category, name) {
        const spec = MAP_GET.call(graph.textures, id)
        const sized = {
            ...spec,
            width: category === 'order' ? resource.width : frame.resolveDimension(spec.width, width),
            height: category === 'order' ? resource.height : frame.resolveDimension(spec.height, height),
        }
        const key = `${prefix}_${name}`
        appendOwnArrayItem(records, { id: key, category, owner, spec: sized, bytes: computeTextureBytes(sized) })
        return key
    }
    for (let i = 0; i < source.length; i++) {
        const outputs = Object.values(source[i].outputs)
        for (let j = 0; j < outputs.length; j++) {
            const id = outputs[j]
            if (id === trail || MAP_HAS.call(names, id)) continue
            if (frame.parseGlobalName(id)) throw new Error('Unexpected point view surface write')
            const order = id === state.depthOrderA || id === state.depthOrderB
            const category = order ? 'order' : id === output ? 'target' : 'view'
            MAP_SET.call(names, id, allocate(id, category, `${category}_${id}`))
        }
    }
    const remap = slots => {
        const remapped = {}
        const keys = Object.keys(slots)
        for (let i = 0; i < keys.length; i++) {
            const key = keys[i]
            const id = slots[key]
            Object.defineProperty(remapped, key, {
                __proto__: null,
                value: MAP_GET.call(names, id) ?? id,
                writable: true,
                enumerable: true,
                configurable: true
            })
        }
        return remapped
    }
    const passes = []
    for (let i = 0; i < source.length; i++) {
        const pass = source[i]
        appendOwnArrayItem(passes, { ...pass, inputs: remap(pass.inputs), outputs: remap(pass.outputs) })
    }
    const surface = {
        read: allocate(trail, 'target', 'trailRead'),
        write: allocate(trail, 'target', 'trailWrite'),
    }
    return {
        width, height, records, passes, surface, trail: frame.parseGlobalName(trail),
        color: MAP_GET.call(names, output), order: MAP_GET.call(names, state.depthOrderA),
        pointWidth: resource.width, pointHeight: resource.height,
    }
}

// Count primary textures and other consumers which the resource's budget
// does not own. Texture aliases share a physical handle.
export function unchargedBytes(pipeline, budget) {
    const entries = isPlainOptionsObject(budget) ? budget.entries : undefined
    if (typeof entries !== 'function') {
        throw new TypeError('unchargedBytes requires a budget with entries()')
    }
    const { textures, handleMap } = measurePipelineBytes(pipeline)
    const rawEntries = Reflect.apply(entries, budget, [])
    const charged = new Set()
    if (Array.isArray(rawEntries)) {
        const entryCount = safeArrayLength(rawEntries)
        for (let i = 0; i < entryCount; i++) {
            if (!Object.hasOwn(rawEntries, i)) continue
            const record = rawEntries[i]
            const handle = ownProp(record, 'handle')
            if (handle) SET_ADD.call(charged, handle)
        }
    }
    let total = 0
    const textureCount = Array.isArray(textures) ? safeArrayLength(textures) : 0
    for (let i = 0; i < textureCount; i++) {
        if (!Object.hasOwn(textures, i)) continue
        const record = textures[i]
        total += SET_HAS.call(charged, MAP_GET.call(handleMap, record.id)) ? 0 : record.bytes
    }
    return total
}

export function createPointView(pipeline, resource, options = {}) {
    if (!isPlainOptionsObject(options)) {
        throw new TypeError('createPointView options must be an object')
    }
    const step = Object.hasOwn(options, 'step') ? options.step : undefined
    const index = billboardStep(pipeline, resource, step)
    const pipelineBackend = pipeline.backend
    if (!isPlainOptionsObject(pipelineBackend)) {
        throw new TypeError('createPointView requires a pipeline backend')
    }
    const budget = resource.budget
    if (!isPlainOptionsObject(budget) ||
        typeof budget.assertCanAdmit !== 'function' ||
        typeof budget.transaction !== 'function' ||
        typeof budget.updateHandle !== 'function' ||
        typeof budget.releaseOwner !== 'function') {
        throw new TypeError('createPointView requires a point resource with a GPU budget')
    }
    const views = resource._views
    if (!isPlainOptionsObject(views) || typeof views.add !== 'function' || typeof views.delete !== 'function') {
        throw new TypeError('createPointView requires a point resource with a view registry')
    }
    // Borrow only the compiled graph and GPU. Construct without a backend so
    // the view cannot install a canvas sink or replace the primary gamut hook.
    const frame = new Pipeline(pipeline.graph, null)
    const backend = frame.backend = pipelineBackend
    const owner = `pointCamera:${++nextView}`
    let current = null
    let disposed = false
    let rendering = false
    let backendLost = false

    function draw(targets, camera) {
        const { width, height, surface, passes } = targets
        frame.width = width
        frame.height = height
        frame.frameIndex = pipeline.frameIndex
        frame.lastTime = pipeline.lastTime
        frame.externalState = pipeline.externalState
        frame.viewContext.camera.set(camera)
        frame.updateGlobalUniforms(frame.lastTime, 0, false)
        MAP_CLEAR.call(frame.surfaces)
        MAP_FOR_EACH.call(pipeline.surfaces, (binding, name) => MAP_SET.call(frame.surfaces, name, binding))
        MAP_SET.call(frame.surfaces, targets.trail, surface)
        MAP_CLEAR.call(frame.frameReadTextures)
        MAP_CLEAR.call(frame.frameWriteTextures)
        MAP_SET.call(frame.frameReadTextures, targets.trail, surface.read)
        MAP_SET.call(frame.frameWriteTextures, targets.trail, surface.write)
        backend.clearTexture(surface.read)
        backend.clearTexture(surface.write)
        backend.beginFrame(frame.getFrameState())
        try {
            for (let i = 0; i < passes.length; i++) frame.executeGraphPass(passes[i], frame.lastTime)
            backend.endFrame()
        } catch (error) {
            backend.abortFrame?.()
            throw error
        }
        return { width, height, color: targets.color, order: targets.order, revision: resource.revision }
    }

    function destroy(targets) {
        if (backendLost) return
        const records = Array.isArray(targets?.records) ? targets.records : []
        const recordCount = safeArrayLength(records)
        for (let i = 0; i < recordCount; i++) {
            if (!Object.hasOwn(records, i)) continue
            const record = records[i]
            if (!isPlainOptionsObject(record)) continue
            try {
                backend.destroyTexture(record.id)
            } catch {
                // Best-effort cleanup during rollback or disposal.
            }
        }
    }

    function render(camera, options = {}) {
        if (!isPlainOptionsObject(options)) {
            throw new TypeError('PointView.render options must be an object')
        }
        const rawWidth = Object.hasOwn(options, 'width') ? options.width : undefined
        const width = rawWidth === undefined ? pipeline.width : rawWidth
        const rawHeight = Object.hasOwn(options, 'height') ? options.height : undefined
        const height = rawHeight === undefined ? pipeline.height : rawHeight
        if (disposed || pipeline.graph !== frame.graph || resource.disposed) throw new Error('Point view is no longer active')
        if (rendering || pipeline._frameOpen || pipeline.isCompiling) throw new Error('Cannot render a point view during a frame or compilation')
        validateProgramCamera(camera)
        if (!Number.isSafeInteger(width) || width <= 0 || !Number.isSafeInteger(height) || height <= 0) {
            throw new RangeError('Point view dimensions must be positive integers')
        }
        rendering = true
        try {
            const result = renderTargets(camera, width, height)
            if (disposed) throw new Error('Point view is no longer active')
            return result
        } finally {
            rendering = false
            if (disposed) releaseTargets()
        }
    }

    function renderTargets(camera, width, height) {
        if (current && width === current.width && height === current.height &&
            resource.width === current.pointWidth && resource.height === current.pointHeight) {
            return draw(current, camera)
        }

        const next = planTargets(frame, resource, index, width, height, owner)
        let bytes = 0
        for (let i = 0; i < next.records.length; i++) bytes += next.records[i].bytes
        budget.assertCanAdmit(unchargedBytes(pipeline, budget) + bytes, 'point view')
        const created = []
        let releaseIds
        if (current) {
            releaseIds = []
            for (let i = 0; i < current.records.length; i++) {
                appendOwnArrayItem(releaseIds, current.records[i].id)
            }
        }
        const result = budget.transaction(next.records, {
            releaseIds,
            allocate() {
                for (let i = 0; i < next.records.length; i++) {
                    const { id, spec } = next.records[i]
                    try {
                        backend.createTexture(id, spec)
                    } catch (error) {
                        // A backend can register the target before initialization fails.
                        if (backend.textures?.has?.(id)) appendOwnArrayItem(created, { id })
                        throw error
                    }
                    appendOwnArrayItem(created, { id })
                }
                return draw(next, camera)
            },
            rollback() { destroy({ records: created }) },
            commit(rendered) {
                destroy(current)
                current = next
                return rendered
            },
        })
        for (let i = 0; i < next.records.length; i++) {
            const { id } = next.records[i]
            budget.updateHandle(id, backend.textures.get(id)?.handle ?? null)
        }
        return result
    }

    function releaseTargets() {
        destroy(current)
        current = null
        budget.releaseOwner(owner)
    }

    function dispose(options = {}) {
        if (!isPlainOptionsObject(options)) {
            throw new TypeError('PointView.dispose options must be an object')
        }
        const rawBackendLost = Object.hasOwn(options, 'backendLost') ? options.backendLost : undefined
        if (disposed) return
        disposed = true
        backendLost = Boolean(rawBackendLost)
        views.delete(view)
        // A host can close the view while resolving a pass uniform. Retire
        // the targets after the draw and its allocation transaction unwind.
        if (!rendering) releaseTargets()
    }

    const view = { render, dispose }
    views.add(view)
    return view
}
