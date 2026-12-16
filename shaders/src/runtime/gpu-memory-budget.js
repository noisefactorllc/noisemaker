/**
 * Shared GPU memory accounting and bounded-residency transaction guard.
 *
 * Tracks exact padded GPU allocations across object payloads, merged sort
 * orders, per-view buffers, and render targets. Enforces pre-allocation checks
 * that count simultaneous old + new residency during staged replacement so a
 * refused operation never allocates or mutates prior live GPU resources.
 */

export const GPU_MEMORY_CATEGORIES = Object.freeze([
    'object',
    'order',
    'view',
    'target',
])

const VALID_CATEGORIES = new Set(GPU_MEMORY_CATEGORIES)

export const TEXTURE_FORMAT_BYTES_PER_PIXEL = Object.freeze({
    rgba32f: 16,
    rgba32float: 16,
    rgba16f: 8,
    rgba16float: 8,
    rgba8: 4,
    rgba8unorm: 4,
    'rgba8unorm-srgb': 4,
    bgra8unorm: 4,
    'bgra8unorm-srgb': 4,
    rg32f: 8,
    rg32float: 8,
    rg16f: 4,
    rg16float: 4,
    rg8: 2,
    rg8unorm: 2,
    r32f: 4,
    r32float: 4,
    r16f: 2,
    r16float: 2,
    r8: 1,
    r8unorm: 1,
    depth24plus: 4,
    depth32float: 4,
    'depth24plus-stencil8': 4,
})

function assertNonNegativeSafeInteger(value, label) {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
        throw new RangeError(`${label} must be a non-negative safe integer, got ${value}`)
    }
    return value
}

function assertPositiveSafeInteger(value, label) {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
        throw new RangeError(`${label} must be a positive safe integer, got ${value}`)
    }
    return value
}

function assertLimitValue(value, label = 'limitBytes') {
    if (value === Infinity) return Infinity
    return assertNonNegativeSafeInteger(value, label)
}

export function safeAddBytes(a, b, label = 'byte sum') {
    assertNonNegativeSafeInteger(a, `${label} (lhs)`)
    assertNonNegativeSafeInteger(b, `${label} (rhs)`)
    if (a > Number.MAX_SAFE_INTEGER - b) {
        throw new RangeError(`${label} exceeds Number.MAX_SAFE_INTEGER`)
    }
    return a + b
}

export function safeMultiplyBytes(a, b, label = 'byte product') {
    assertNonNegativeSafeInteger(a, `${label} (lhs)`)
    assertNonNegativeSafeInteger(b, `${label} (rhs)`)
    if (b === 0 || a === 0) return 0
    if (a > Math.floor(Number.MAX_SAFE_INTEGER / b)) {
        throw new RangeError(`${label} exceeds Number.MAX_SAFE_INTEGER`)
    }
    return a * b
}

export function alignBytes(bytes, alignment = 1) {
    assertNonNegativeSafeInteger(bytes, 'bytes')
    assertPositiveSafeInteger(alignment, 'alignment')
    if (bytes === 0) return 0
    const remainder = bytes % alignment
    if (remainder === 0) return bytes
    return safeAddBytes(bytes, alignment - remainder, 'aligned bytes')
}

export function bytesPerPixelForFormat(format) {
    if (typeof format !== 'string' || !Object.hasOwn(TEXTURE_FORMAT_BYTES_PER_PIXEL, format)) {
        throw new TypeError(`Unsupported texture format for memory accounting: ${String(format)}`)
    }
    return TEXTURE_FORMAT_BYTES_PER_PIXEL[format]
}

/**
 * Compute exact padded bytes for a 2D or 3D GPU texture allocation.
 * @param {{ width: number, height: number, format: string, depth?: number, mipmaps?: boolean, rowAlignment?: number }} spec
 * @returns {number}
 */
export function computeTextureBytes(spec) {
    if (!spec || typeof spec !== 'object') {
        throw new TypeError('computeTextureBytes requires a texture spec object')
    }
    const width = assertPositiveSafeInteger(spec.width, 'width')
    const height = assertPositiveSafeInteger(spec.height, 'height')
    const depth = spec.depth === undefined ? 1 : assertPositiveSafeInteger(spec.depth, 'depth')
    const rowAlignment = spec.rowAlignment === undefined ? 1 : assertPositiveSafeInteger(spec.rowAlignment, 'rowAlignment')
    const bpp = bytesPerPixelForFormat(spec.format)
    const mipmaps = spec.mipmaps === true

    const levelBytes = (w, h, d) => {
        const rowBytes = alignBytes(safeMultiplyBytes(w, bpp, 'row bytes'), rowAlignment)
        const sliceBytes = safeMultiplyBytes(rowBytes, h, 'slice bytes')
        return safeMultiplyBytes(sliceBytes, d, 'texture level bytes')
    }

    if (!mipmaps) {
        return levelBytes(width, height, depth)
    }

    let total = 0
    let w = width
    let h = height
    let d = depth
    for (;;) {
        total = safeAddBytes(total, levelBytes(w, h, d), 'mipmapped texture bytes')
        if (w === 1 && h === 1 && d === 1) break
        w = Math.max(1, w >> 1)
        h = Math.max(1, h >> 1)
        d = Math.max(1, d >> 1)
    }
    return total
}

/**
 * Compute exact padded bytes for a readback or upload staging buffer.
 * WebGPU requires 256-byte row alignment for copyTextureToBuffer/writeTexture.
 * @param {{ width: number, height: number, format: string, backend?: string, rowAlignment?: number }} spec
 * @returns {number}
 */
export function computeStagingBufferBytes(spec) {
    if (!spec || typeof spec !== 'object') {
        throw new TypeError('computeStagingBufferBytes requires a spec object')
    }
    const backend = typeof spec.backend === 'string' ? spec.backend.toLowerCase() : 'webgpu'
    const defaultAlignment = backend === 'webgpu' ? 256 : 4
    const rowAlignment = spec.rowAlignment === undefined ? defaultAlignment : spec.rowAlignment
    return computeTextureBytes({
        width: spec.width,
        height: spec.height,
        depth: 1,
        format: spec.format,
        mipmaps: false,
        rowAlignment,
    })
}

export function computeBufferBytes(byteLength, alignment = 4) {
    return alignBytes(byteLength, alignment)
}

export class GpuMemoryBudgetError extends RangeError {
    constructor(message, details = {}) {
        super(message)
        this.name = 'GpuMemoryBudgetError'
        this.code = 'GPU_MEMORY_BUDGET_EXCEEDED'
        this.requiredBytes = details.requiredBytes ?? 0
        this.liveBytes = details.liveBytes ?? 0
        this.additionalBytes = details.additionalBytes ?? 0
        this.limitBytes = details.limitBytes ?? 0
        this.context = details.context ?? 'allocation'
    }
}

function normalizeAllocationRecord(record) {
    if (!record || typeof record !== 'object') {
        throw new TypeError('Budget allocation record must be an object')
    }
    if (typeof record.id !== 'string' || record.id.length === 0) {
        throw new TypeError('Budget allocation record requires a non-empty string id')
    }
    if (!VALID_CATEGORIES.has(record.category)) {
        throw new TypeError(`Invalid GPU memory category: ${String(record.category)}`)
    }
    const bytes = assertNonNegativeSafeInteger(record.bytes, `allocation "${record.id}" bytes`)
    return {
        id: record.id,
        category: record.category,
        bytes,
        owner: record.owner ?? null,
        handle: record.handle ?? null,
        label: typeof record.label === 'string' ? record.label : '',
    }
}

export class GpuMemoryBudget {
    constructor(options = {}) {
        const opts = options && typeof options === 'object' ? options : {}
        this._limitBytes = assertLimitValue(opts.limitBytes === undefined ? Infinity : opts.limitBytes)
        this._allocations = new Map()
        this._liveBytes = 0
        this._peakBytes = 0
        this._stageCounter = 0
    }

    get limitBytes() {
        return this._limitBytes
    }

    setLimitBytes(limitBytes) {
        this._limitBytes = assertLimitValue(limitBytes)
    }

    get liveBytes() {
        return this._liveBytes
    }

    get peakBytes() {
        return this._peakBytes
    }

    get remainingBytes() {
        if (this._limitBytes === Infinity) return Infinity
        return Math.max(0, this._limitBytes - this._liveBytes)
    }

    get liveCount() {
        return this._allocations.size
    }

    has(id) {
        return this._allocations.has(id)
    }

    get(id) {
        const entry = this._allocations.get(id)
        return entry ? { ...entry } : null
    }

    ids() {
        return [...this._allocations.keys()]
    }

    entries() {
        return [...this._allocations.values()].map(entry => ({ ...entry }))
    }

    canAdmit(additionalBytes) {
        assertNonNegativeSafeInteger(additionalBytes, 'additionalBytes')
        const requiredBytes = safeAddBytes(this._liveBytes, additionalBytes, 'required GPU bytes')
        const ok = this._limitBytes === Infinity || requiredBytes <= this._limitBytes
        return {
            ok,
            requiredBytes,
            liveBytes: this._liveBytes,
            additionalBytes,
            limitBytes: this._limitBytes,
            shortfallBytes: ok ? 0 : requiredBytes - this._limitBytes,
        }
    }

    assertCanAdmit(additionalBytes, context = 'allocation') {
        const check = this.canAdmit(additionalBytes)
        if (!check.ok) {
            throw new GpuMemoryBudgetError(
                `GPU memory budget exceeded during ${context}: required ${check.requiredBytes} B ` +
                `(live ${check.liveBytes} B + new ${check.additionalBytes} B) > limit ${check.limitBytes} B`,
                { ...check, context }
            )
        }
        return check
    }

    reserve(records, context = 'reserve') {
        const list = Array.isArray(records) ? records : [records]
        const normalized = []
        const seenIds = new Set()
        let additionalBytes = 0

        for (const raw of list) {
            const entry = normalizeAllocationRecord(raw)
            if (seenIds.has(entry.id) || this._allocations.has(entry.id)) {
                throw new Error(`Duplicate GPU memory allocation id: ${entry.id}`)
            }
            seenIds.add(entry.id)
            additionalBytes = safeAddBytes(additionalBytes, entry.bytes, 'batch reservation bytes')
            normalized.push(entry)
        }

        const check = this.assertCanAdmit(additionalBytes, context)
        for (const entry of normalized) {
            this._allocations.set(entry.id, entry)
        }
        this._liveBytes = check.requiredBytes
        if (this._liveBytes > this._peakBytes) {
            this._peakBytes = this._liveBytes
        }
        return check
    }

    updateHandle(id, handle) {
        const entry = this._allocations.get(id)
        if (!entry) {
            throw new Error(`Cannot update handle for unknown GPU memory allocation id: ${id}`)
        }
        entry.handle = handle
    }

    release(id) {
        const entry = this._allocations.get(id)
        if (!entry) return false
        this._allocations.delete(id)
        this._liveBytes -= entry.bytes
        return true
    }

    releaseMany(ids) {
        let released = 0
        for (const id of ids) {
            const entry = this._allocations.get(id)
            if (entry) {
                this._allocations.delete(id)
                this._liveBytes -= entry.bytes
                released += entry.bytes
            }
        }
        return released
    }

    releaseOwner(owner) {
        if (owner === null || owner === undefined) return 0
        const toRelease = []
        for (const entry of this._allocations.values()) {
            if (entry.owner === owner) toRelease.push(entry.id)
        }
        return this.releaseMany(toRelease)
    }

    /**
     * Execute a staged allocation or replacement while enforcing simultaneous
     * old + new residency against limitBytes.
     *
     * Refusal throws GpuMemoryBudgetError BEFORE `allocate()` runs. Any error
     * thrown inside `allocate()` invokes `rollback()` and removes the staged
     * reservations so liveBytes and prior allocations remain unchanged.
     *
     * @param {Array<object>} plannedRecords - New allocations to stage
     * @param {{
     *   allocate: () => any,
     *   commit?: (allocated: any) => any,
     *   rollback?: (error: unknown) => void,
     *   releaseIds?: string[],
     *   context?: string
     * }} callbacks
     */
    transaction(plannedRecords, callbacks) {
        if (!callbacks || typeof callbacks.allocate !== 'function') {
            throw new TypeError('GpuMemoryBudget.transaction requires callbacks.allocate')
        }
        const list = Array.isArray(plannedRecords) ? plannedRecords : [plannedRecords]
        const releaseSet = new Set(callbacks.releaseIds || [])
        const context = callbacks.context || 'staged-replacement'
        const normalized = []
        const seenFinalIds = new Set()
        let additionalBytes = 0

        for (const raw of list) {
            const entry = normalizeAllocationRecord(raw)
            if (seenFinalIds.has(entry.id)) {
                throw new Error(`Duplicate staged allocation id: ${entry.id}`)
            }
            if (this._allocations.has(entry.id) && !releaseSet.has(entry.id)) {
                throw new Error(`Allocation id "${entry.id}" already exists and is not listed in releaseIds`)
            }
            seenFinalIds.add(entry.id)
            additionalBytes = safeAddBytes(additionalBytes, entry.bytes, `${context} bytes`)
            normalized.push(entry)
        }

        // Preflight simultaneous old + new residency BEFORE creating any GPU handles.
        const check = this.assertCanAdmit(additionalBytes, context)

        const stageTag = `@@stage_${++this._stageCounter}_`
        const stagedKeys = []
        for (const entry of normalized) {
            const stageKey = `${stageTag}${entry.id}`
            stagedKeys.push({ stageKey, entry })
            this._allocations.set(stageKey, { ...entry, id: stageKey })
        }
        this._liveBytes = check.requiredBytes
        if (this._liveBytes > this._peakBytes) {
            this._peakBytes = this._liveBytes
        }

        let allocated
        try {
            allocated = callbacks.allocate()
            if (allocated && typeof allocated.then === 'function') {
                throw new TypeError('GpuMemoryBudget.transaction expects synchronous allocate(); use transactionAsync() for async callbacks')
            }
        } catch (error) {
            for (const { stageKey } of stagedKeys) {
                this.release(stageKey)
            }
            if (typeof callbacks.rollback === 'function') {
                try {
                    callbacks.rollback(error)
                } catch {
                    // Preserve original allocation failure.
                }
            }
            throw error
        }

        let commitResult
        try {
            commitResult = typeof callbacks.commit === 'function' ? callbacks.commit(allocated) : allocated
            if (commitResult && typeof commitResult.then === 'function') {
                throw new TypeError('GpuMemoryBudget.transaction expects synchronous commit(); use transactionAsync() for async callbacks')
            }
        } catch (error) {
            for (const { stageKey } of stagedKeys) {
                this.release(stageKey)
            }
            if (typeof callbacks.rollback === 'function') {
                try {
                    callbacks.rollback(error)
                } catch {
                    // Preserve original commit failure.
                }
            }
            throw error
        }

        // Swap accounting atomically once old resources have been retired.
        for (const oldId of releaseSet) {
            this.release(oldId)
        }
        for (const { stageKey, entry } of stagedKeys) {
            const stagedRecord = this._allocations.get(stageKey)
            this._allocations.delete(stageKey)
            this._allocations.set(entry.id, { ...entry, handle: stagedRecord?.handle ?? entry.handle })
        }
        return commitResult
    }

    async transactionAsync(plannedRecords, callbacks) {
        if (!callbacks || typeof callbacks.allocate !== 'function') {
            throw new TypeError('GpuMemoryBudget.transactionAsync requires callbacks.allocate')
        }
        const list = Array.isArray(plannedRecords) ? plannedRecords : [plannedRecords]
        const releaseSet = new Set(callbacks.releaseIds || [])
        const context = callbacks.context || 'staged-replacement'
        const normalized = []
        const seenFinalIds = new Set()
        let additionalBytes = 0

        for (const raw of list) {
            const entry = normalizeAllocationRecord(raw)
            if (seenFinalIds.has(entry.id)) {
                throw new Error(`Duplicate staged allocation id: ${entry.id}`)
            }
            if (this._allocations.has(entry.id) && !releaseSet.has(entry.id)) {
                throw new Error(`Allocation id "${entry.id}" already exists and is not listed in releaseIds`)
            }
            seenFinalIds.add(entry.id)
            additionalBytes = safeAddBytes(additionalBytes, entry.bytes, `${context} bytes`)
            normalized.push(entry)
        }

        const check = this.assertCanAdmit(additionalBytes, context)

        const stageTag = `@@stage_${++this._stageCounter}_`
        const stagedKeys = []
        for (const entry of normalized) {
            const stageKey = `${stageTag}${entry.id}`
            stagedKeys.push({ stageKey, entry })
            this._allocations.set(stageKey, { ...entry, id: stageKey })
        }
        this._liveBytes = check.requiredBytes
        if (this._liveBytes > this._peakBytes) {
            this._peakBytes = this._liveBytes
        }

        let allocated
        try {
            allocated = await callbacks.allocate()
        } catch (error) {
            for (const { stageKey } of stagedKeys) {
                this.release(stageKey)
            }
            if (typeof callbacks.rollback === 'function') {
                try {
                    await callbacks.rollback(error)
                } catch {
                    // Preserve original allocation failure.
                }
            }
            throw error
        }

        let commitResult
        try {
            commitResult = typeof callbacks.commit === 'function' ? await callbacks.commit(allocated) : allocated
        } catch (error) {
            for (const { stageKey } of stagedKeys) {
                this.release(stageKey)
            }
            if (typeof callbacks.rollback === 'function') {
                try {
                    await callbacks.rollback(error)
                } catch {
                    // Preserve original commit failure.
                }
            }
            throw error
        }

        for (const oldId of releaseSet) {
            this.release(oldId)
        }
        for (const { stageKey, entry } of stagedKeys) {
            const stagedRecord = this._allocations.get(stageKey)
            this._allocations.delete(stageKey)
            this._allocations.set(entry.id, { ...entry, handle: stagedRecord?.handle ?? entry.handle })
        }
        return commitResult
    }

    breakdown() {
        const byCategory = { object: 0, order: 0, view: 0, target: 0 }
        const byOwner = Object.create(null)
        for (const entry of this._allocations.values()) {
            byCategory[entry.category] += entry.bytes
            if (entry.owner !== null) {
                byOwner[entry.owner] = (byOwner[entry.owner] || 0) + entry.bytes
            }
        }
        return {
            totalBytes: this._liveBytes,
            peakBytes: this._peakBytes,
            limitBytes: this._limitBytes,
            remainingBytes: this.remainingBytes,
            liveHandles: this._allocations.size,
            byCategory,
            byOwner: { ...byOwner },
        }
    }
}

const ORDER_TEXTURE_RE = /(?:depthOrder|orderTex|sortOrder|mergedOrder)/i
const VIEW_TEXTURE_RE = /(?:^view_|_view_|secondary_view)/i
const OBJECT_TEXTURE_RE = /(?:^global_(?:xyz|vel|rgba|ids)(?:_|$)|^point_resource_|^global_.*_(?:positions|normals|uvs)$)/i

/**
 * Inspect live physical textures registered on a Pipeline backend and classify
 * their exact padded bytes into object, order, view, and target totals.
 *
 * @param {object} pipeline - Live Pipeline instance
 * @param {{
 *   objectTextureIds?: Iterable<string>,
 *   orderTextureIds?: Iterable<string>,
 *   viewTextureIds?: Iterable<string>,
 *   targetTextureIds?: Iterable<string>,
 *   rowAlignment?: number
 * }} [options]
 */
export function measurePipelineBytes(pipeline, options = {}) {
    const backend = pipeline?.backend
    const texturesMap = backend?.textures
    const byCategory = { object: 0, order: 0, view: 0, target: 0 }
    const textures = []
    const handleMap = new Map()
    if (!texturesMap || typeof texturesMap.entries !== 'function') {
        return { totalBytes: 0, liveHandles: 0, byCategory, textures, handleMap }
    }

    const explicitObject = new Set(options.objectTextureIds || [])
    const explicitOrder = new Set(options.orderTextureIds || [])
    const explicitView = new Set(options.viewTextureIds || [])
    const explicitTarget = new Set(options.targetTextureIds || [])
    const rowAlignment = options.rowAlignment === undefined ? 1 : options.rowAlignment

    const seenHandles = new Set()
    let totalBytes = 0

    for (const [id, record] of texturesMap.entries()) {
        if (!record) continue
        if (record.handle && seenHandles.has(record.handle)) continue
        if (record.handle) seenHandles.add(record.handle)

        const format = record.format || record.gpuFormat || 'rgba8'
        const bytes = computeTextureBytes({
            width: record.width || 1,
            height: record.height || 1,
            depth: record.depth || 1,
            format,
            mipmaps: record.mipmaps === true,
            rowAlignment,
        })

        let category = 'target'
        if (explicitView.has(id)) category = 'view'
        else if (explicitOrder.has(id)) category = 'order'
        else if (explicitObject.has(id)) category = 'object'
        else if (explicitTarget.has(id)) category = 'target'
        else if (VIEW_TEXTURE_RE.test(id)) category = 'view'
        else if (ORDER_TEXTURE_RE.test(id)) category = 'order'
        else if (OBJECT_TEXTURE_RE.test(id)) category = 'object'

        byCategory[category] = safeAddBytes(byCategory[category], bytes, `category ${category} bytes`)
        totalBytes = safeAddBytes(totalBytes, bytes, 'total pipeline bytes')
        textures.push({
            id,
            category,
            format,
            width: record.width,
            height: record.height,
            depth: record.depth || 1,
            mipmaps: record.mipmaps === true,
            bytes,
        })
        handleMap.set(id, record.handle ?? null)
    }

    return {
        totalBytes,
        liveHandles: textures.length,
        byCategory,
        textures,
        handleMap,
    }
}
