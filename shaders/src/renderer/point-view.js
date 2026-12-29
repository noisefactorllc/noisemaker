import { Pipeline } from '../runtime/pipeline.js'
import { computeTextureBytes, measurePipelineBytes } from '../runtime/gpu-memory-budget.js'
import { validateProgramCamera } from '../scene/camera-contract.js'

let nextView = 0

function isPlainOptionsObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return isPlainOptionsObject(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

// Only the read-only billboard consumer may run against committed particles.
// The step is required when the emitter has more than one such consumer.
function billboardStep(pipeline, resource, step) {
    if (!isPlainOptionsObject(pipeline) || typeof pipeline.getPointResource !== 'function' ||
        !isPlainOptionsObject(resource) || resource.disposed ||
        !Array.isArray(resource.consumers) ||
        pipeline.getPointResource(resource.id) !== resource) {
        throw new TypeError('Expected an attached point resource from this renderer')
    }
    if (step !== undefined && (typeof step !== 'number' || !Number.isSafeInteger(step) || step < 0)) {
        throw new RangeError('Point view step must be a non-negative integer')
    }
    const matches = []
    for (let i = 0; i < resource.consumers.length; i++) {
        if (!Object.hasOwn(resource.consumers, i)) continue
        const consumer = resource.consumers[i]
        if (ownProp(consumer, 'op') === 'render.pointsBillboardRender' &&
            (step === undefined || ownProp(consumer, 'step') === step)) {
            matches.push(consumer)
        }
    }
    if (matches.length !== 1) throw new RangeError('Select one pointsBillboardRender consumer step')
    const index = step === undefined ? ownProp(matches[0], 'step') : step
    const stepStateKeys = pipeline.graph?.stepStateKeys
    const binding = stepStateKeys && typeof stepStateKeys === 'object' && Object.hasOwn(stepStateKeys, index)
        ? stepStateKeys[index]
        : null
    const shared = ownProp(binding, 'shared')
    if (!isPlainOptionsObject(shared)) {
        throw new Error('Point views require a read-only billboard consumer')
    }
    const particles = Object.values(shared).filter(entry => ownProp(entry, 'group') === 'particles')
    if (!particles.length || particles.some(entry => ownProp(entry, 'ownerStep') !== resource.ownerStep ||
        ownProp(entry, 'role') !== 'reader' || ownProp(entry, 'resourceRole') !== 'read')) {
        throw new Error('Point views require a read-only billboard consumer')
    }
    return index
}

function planTargets(frame, resource, step, width, height, owner) {
    const { graph } = frame
    const state = graph.stepStateKeys[step].state
    const source = []
    if (Array.isArray(graph.passes)) {
        for (let i = 0; i < graph.passes.length; i++) {
            if (!Object.hasOwn(graph.passes, i)) continue
            const pass = graph.passes[i]
            if (isPlainOptionsObject(pass) && pass.stepIndex === step && pass.effectFunc === 'pointsBillboardRender') {
                source.push(pass)
            }
        }
    }
    const trail = state.global_billboard_trail
    const output = source.at(-1)?.outputs?.fragColor
    const prefix = `pointCamera${++nextView}`
    const records = []
    const names = new Map()
    function allocate(id, category, name) {
        const spec = graph.textures.get(id)
        const sized = {
            ...spec,
            width: category === 'order' ? resource.width : frame.resolveDimension(spec.width, width),
            height: category === 'order' ? resource.height : frame.resolveDimension(spec.height, height),
        }
        const key = `${prefix}_${name}`
        records.push({ id: key, category, owner, spec: sized, bytes: computeTextureBytes(sized) })
        return key
    }
    for (const pass of source) {
        for (const id of Object.values(pass.outputs)) {
            if (id === trail || names.has(id)) continue
            if (frame.parseGlobalName(id)) throw new Error('Unexpected point view surface write')
            const order = id === state.depthOrderA || id === state.depthOrderB
            const category = order ? 'order' : id === output ? 'target' : 'view'
            names.set(id, allocate(id, category, `${category}_${id}`))
        }
    }
    const remap = slots => Object.fromEntries(Object.entries(slots).map(([key, id]) => [key, names.get(id) ?? id]))
    const passes = source.map(pass => ({ ...pass, inputs: remap(pass.inputs), outputs: remap(pass.outputs) }))
    const surface = {
        read: allocate(trail, 'target', 'trailRead'),
        write: allocate(trail, 'target', 'trailWrite'),
    }
    return {
        width, height, records, passes, surface, trail: frame.parseGlobalName(trail),
        color: names.get(output), order: names.get(state.depthOrderA),
        pointWidth: resource.width, pointHeight: resource.height,
    }
}

// Count primary textures and other consumers which the resource's budget
// does not own. Texture aliases share a physical handle.
export function unchargedBytes(pipeline, budget) {
    if (!isPlainOptionsObject(budget) || typeof budget.entries !== 'function') {
        throw new TypeError('unchargedBytes requires a budget with entries()')
    }
    const { textures, handleMap } = measurePipelineBytes(pipeline)
    const rawEntries = budget.entries()
    const charged = new Set()
    if (Array.isArray(rawEntries)) {
        for (let i = 0; i < rawEntries.length; i++) {
            if (!Object.hasOwn(rawEntries, i)) continue
            const record = rawEntries[i]
            if (isPlainOptionsObject(record) && record.handle) charged.add(record.handle)
        }
    }
    return textures.reduce((sum, record) => sum + (charged.has(handleMap.get(record.id)) ? 0 : record.bytes), 0)
}

export function createPointView(pipeline, resource, options = {}) {
    if (!isPlainOptionsObject(options)) {
        throw new TypeError('createPointView options must be an object')
    }
    const step = Object.hasOwn(options, 'step') ? options.step : undefined
    const index = billboardStep(pipeline, resource, step)
    if (!isPlainOptionsObject(pipeline.backend)) {
        throw new TypeError('createPointView requires a pipeline backend')
    }
    if (!isPlainOptionsObject(resource.budget) ||
        typeof resource.budget.assertCanAdmit !== 'function' ||
        typeof resource.budget.transaction !== 'function' ||
        typeof resource.budget.updateHandle !== 'function' ||
        typeof resource.budget.releaseOwner !== 'function') {
        throw new TypeError('createPointView requires a point resource with a GPU budget')
    }
    if (!isPlainOptionsObject(resource._views) || typeof resource._views.add !== 'function' || typeof resource._views.delete !== 'function') {
        throw new TypeError('createPointView requires a point resource with a view registry')
    }
    // Borrow only the compiled graph and GPU. Construct without a backend so
    // the view cannot install a canvas sink or replace the primary gamut hook.
    const frame = new Pipeline(pipeline.graph, null)
    const backend = frame.backend = pipeline.backend
    const budget = resource.budget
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
        frame.surfaces.clear()
        for (const [name, binding] of pipeline.surfaces) frame.surfaces.set(name, binding)
        frame.surfaces.set(targets.trail, surface)
        frame.frameReadTextures.clear()
        frame.frameWriteTextures.clear()
        frame.frameReadTextures.set(targets.trail, surface.read)
        frame.frameWriteTextures.set(targets.trail, surface.write)
        backend.clearTexture(surface.read)
        backend.clearTexture(surface.write)
        backend.beginFrame(frame.getFrameState())
        try {
            for (const pass of passes) frame.executeGraphPass(pass, frame.lastTime)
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
        for (let i = 0; i < records.length; i++) {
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
        if (![width, height].every(n => Number.isSafeInteger(n) && n > 0)) {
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
        const bytes = next.records.reduce((sum, entry) => sum + entry.bytes, 0)
        budget.assertCanAdmit(unchargedBytes(pipeline, budget) + bytes, 'point view')
        const created = []
        const result = budget.transaction(next.records, {
            releaseIds: current?.records.map(entry => entry.id),
            allocate() {
                for (const { id, spec } of next.records) {
                    try {
                        backend.createTexture(id, spec)
                    } catch (error) {
                        // A backend can register the target before initialization fails.
                        if (backend.textures?.has?.(id)) created.push({ id })
                        throw error
                    }
                    created.push({ id })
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
        for (const { id } of next.records) budget.updateHandle(id, backend.textures.get(id)?.handle ?? null)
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
        resource._views.delete(view)
        // A host can close the view while resolving a pass uniform. Retire
        // the targets after the draw and its allocation transaction unwind.
        if (!rendering) releaseTargets()
    }

    const view = { render, dispose }
    resource._views.add(view)
    return view
}
