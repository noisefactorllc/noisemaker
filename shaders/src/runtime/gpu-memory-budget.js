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

const MAP_GET = Map.prototype.get
const MAP_HAS = Map.prototype.has
const MAP_SET = Map.prototype.set
const MAP_DELETE = Map.prototype.delete
const MAP_FOR_EACH = Map.prototype.forEach
const MAP_SIZE = Object.getOwnPropertyDescriptor(Map.prototype, 'size').get
const SET_ADD = Set.prototype.add
const SET_HAS = Set.prototype.has
const SET_DELETE = Set.prototype.delete
const SET_FOR_EACH = Set.prototype.forEach
const SET_SIZE = Object.getOwnPropertyDescriptor(Set.prototype, 'size').get

function isNativeMap(value) {
    if (value === null || typeof value !== 'object') return false
    try {
        MAP_SIZE.call(value)
        return true
    } catch {
        return false
    }
}

function isNativeSet(value) {
    if (value === null || typeof value !== 'object') return false
    try {
        SET_SIZE.call(value)
        return true
    } catch {
        return false
    }
}

const VALID_CATEGORIES = new Set()
for (let i = 0; i < GPU_MEMORY_CATEGORIES.length; i++) SET_ADD.call(VALID_CATEGORIES, GPU_MEMORY_CATEGORIES[i])
const MAX_SAFE_ARRAY_LENGTH = 0xffffffff
const MAX_PROTO_DEPTH = 64

function snapshotSet(set) {
    const out = []
    SET_FOR_EACH.call(set, value => appendOwnArrayItem(out, value))
    return out
}

function isObjectPrototype(proto) {
    if (proto === Object.prototype) return true
    if (proto === null || typeof proto !== 'object') return false
    if (Object.getPrototypeOf(proto) !== null) return false
    const ctorDesc = Object.getOwnPropertyDescriptor(proto, 'constructor')
    if (!ctorDesc || !Object.hasOwn(ctorDesc, 'value') || typeof ctorDesc.value !== 'function') return false
    return Object.hasOwn(proto, 'hasOwnProperty') && Object.hasOwn(proto, 'isPrototypeOf')
}

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value)
}

function safeArrayLength(value) {
    if (!Array.isArray(value)) return -1
    const len = value.length
    return Number.isSafeInteger(len) && len >= 0 && len <= MAX_SAFE_ARRAY_LENGTH ? len : -1
}

function appendOwnArrayItem(arr, value) {
    Object.defineProperty(arr, arr.length, {
        __proto__: null,
        value,
        writable: true,
        enumerable: true,
        configurable: true,
    })
}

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

function formatValue(value) {
    if (typeof value === 'symbol') return value.toString()
    try {
        return String(value)
    } catch {
        try {
            return Object.prototype.toString.call(value)
        } catch {
            return '[unformattable]'
        }
    }
}

function toIdSet(value) {
    const set = new Set()
    if (Array.isArray(value)) {
        const length = safeArrayLength(value)
        for (let i = 0; i < length; i++) {
            if (Object.hasOwn(value, i)) SET_ADD.call(set, value[i])
        }
        return set
    }
    if (isNativeSet(value)) {
        SET_FOR_EACH.call(value, item => SET_ADD.call(set, item))
        return set
    }
    const iterator = typeof value === 'function' ? value[Symbol.iterator] : readInstanceProp(value, Symbol.iterator)
    if (typeof iterator !== 'function') return set
    const iter = Reflect.apply(iterator, value, [])
    for (let step = iter.next(); !step.done; step = iter.next()) {
        SET_ADD.call(set, step.value)
    }
    return set
}

function assertNonNegativeSafeInteger(value, label) {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
        throw new RangeError(`${label} must be a non-negative safe integer, got ${formatValue(value)}`)
    }
    return value
}

function assertPositiveSafeInteger(value, label) {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
        throw new RangeError(`${label} must be a positive safe integer, got ${formatValue(value)}`)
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
        throw new TypeError(`Unsupported texture format for memory accounting: ${formatValue(format)}`)
    }
    return TEXTURE_FORMAT_BYTES_PER_PIXEL[format]
}

function ownProp(obj, key) {
    return Object.hasOwn(obj, key) ? obj[key] : undefined
}

function readInstanceProp(obj, key) {
    if (!isRecord(obj)) return undefined
    let cur = obj
    let depth = 0
    const seen = new Set()
    while (cur && !isObjectPrototype(cur) && depth < MAX_PROTO_DEPTH) {
        if (SET_HAS.call(seen, cur)) return undefined
        SET_ADD.call(seen, cur)
        if (Object.hasOwn(cur, key)) {
            return Reflect.get(cur, key, obj)
        }
        cur = Object.getPrototypeOf(cur)
        depth += 1
    }
    return undefined
}

function readThenMethod(value) {
    if (typeof value === 'function') {
        return Object.hasOwn(value, 'then') ? value.then : undefined
    }
    return readInstanceProp(value, 'then')
}

/**
 * Compute exact padded bytes for a 2D or 3D GPU texture allocation.
 * @param {{ width: number, height: number, format: string, depth?: number, mipmaps?: boolean, rowAlignment?: number }} spec
 * @returns {number}
 */
export function computeTextureBytes(spec) {
    if (!isRecord(spec)) {
        throw new TypeError('computeTextureBytes requires a texture spec object')
    }
    const width = assertPositiveSafeInteger(ownProp(spec, 'width'), 'width')
    const height = assertPositiveSafeInteger(ownProp(spec, 'height'), 'height')
    const rawDepth = ownProp(spec, 'depth')
    const depth = rawDepth === undefined ? 1 : assertPositiveSafeInteger(rawDepth, 'depth')
    const rawAlignment = ownProp(spec, 'rowAlignment')
    const rowAlignment = rawAlignment === undefined ? 1 : assertPositiveSafeInteger(rawAlignment, 'rowAlignment')
    const bpp = bytesPerPixelForFormat(ownProp(spec, 'format'))
    const mipmaps = ownProp(spec, 'mipmaps') === true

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
        w = Math.max(1, Math.floor(w / 2))
        h = Math.max(1, Math.floor(h / 2))
        d = Math.max(1, Math.floor(d / 2))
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
    if (!isRecord(spec)) {
        throw new TypeError('computeStagingBufferBytes requires a spec object')
    }
    const rawBackend = ownProp(spec, 'backend')
    const backend = typeof rawBackend === 'string' ? rawBackend.toLowerCase() : 'webgpu'
    const defaultAlignment = backend === 'webgpu' ? 256 : 4
    const rawAlignment = ownProp(spec, 'rowAlignment')
    const rowAlignment = rawAlignment === undefined ? defaultAlignment : rawAlignment
    return computeTextureBytes({
        width: ownProp(spec, 'width'),
        height: ownProp(spec, 'height'),
        depth: 1,
        format: ownProp(spec, 'format'),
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
        const safeDetails = isRecord(details) ? details : {}
        this.name = 'GpuMemoryBudgetError'
        this.code = 'GPU_MEMORY_BUDGET_EXCEEDED'
        this.requiredBytes = ownProp(safeDetails, 'requiredBytes') ?? 0
        this.liveBytes = ownProp(safeDetails, 'liveBytes') ?? 0
        this.additionalBytes = ownProp(safeDetails, 'additionalBytes') ?? 0
        this.limitBytes = ownProp(safeDetails, 'limitBytes') ?? 0
        this.context = ownProp(safeDetails, 'context') ?? 'allocation'
    }
}

function normalizeAllocationRecord(record) {
    if (!isRecord(record)) {
        throw new TypeError('Budget allocation record must be an object')
    }
    const id = ownProp(record, 'id')
    const category = ownProp(record, 'category')
    const rawBytes = ownProp(record, 'bytes')
    const owner = ownProp(record, 'owner')
    const handle = ownProp(record, 'handle')
    const label = ownProp(record, 'label')
    if (typeof id !== 'string' || id.length === 0) {
        throw new TypeError('Budget allocation record requires a non-empty string id')
    }
    if (!SET_HAS.call(VALID_CATEGORIES, category)) {
        throw new TypeError(`Invalid GPU memory category: ${formatValue(category)}`)
    }
    const bytes = assertNonNegativeSafeInteger(rawBytes, `allocation "${id}" bytes`)
    return {
        id,
        category,
        bytes,
        owner: owner ?? null,
        handle: handle ?? null,
        label: typeof label === 'string' ? label : '',
    }
}

export class GpuMemoryBudget {
    constructor(options = {}) {
        const opts = isRecord(options) ? options : {}
        const rawLimitBytes = ownProp(opts, 'limitBytes')
        this._limitBytes = assertLimitValue(rawLimitBytes === undefined ? Infinity : rawLimitBytes)
        this._allocations = new Map()
        this._staged = new Map()
        this._pendingIds = new Set()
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
        return MAP_HAS.call(this._allocations, id)
    }

    get(id) {
        const entry = MAP_GET.call(this._allocations, id)
        return entry ? { ...entry } : null
    }

    ids() {
        const out = []
        MAP_FOR_EACH.call(this._allocations, (_entry, id) => {
            appendOwnArrayItem(out, id)
        })
        return out
    }

    entries() {
        const out = []
        MAP_FOR_EACH.call(this._allocations, entry => {
            appendOwnArrayItem(out, { ...entry })
        })
        return out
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
                `GPU memory budget exceeded during ${formatValue(context)}: required ${check.requiredBytes} B ` +
                `(live ${check.liveBytes} B + new ${check.additionalBytes} B) > limit ${check.limitBytes} B`,
                { ...check, context }
            )
        }
        return check
    }

    reserve(records, context = 'reserve') {
        const isList = Array.isArray(records)
        const length = isList ? safeArrayLength(records) : 1
        if (length < 0) {
            throw new RangeError('Budget allocation records array has an invalid length')
        }
        const normalized = []
        const seenIds = new Set()
        let additionalBytes = 0

        for (let i = 0; i < length; i++) {
            const raw = isList ? (Object.hasOwn(records, i) ? records[i] : undefined) : records
            const entry = normalizeAllocationRecord(raw)
            if (SET_HAS.call(seenIds, entry.id) || MAP_HAS.call(this._allocations, entry.id) || SET_HAS.call(this._pendingIds, entry.id)) {
                throw new Error(`Duplicate GPU memory allocation id: ${entry.id}`)
            }
            SET_ADD.call(seenIds, entry.id)
            additionalBytes = safeAddBytes(additionalBytes, entry.bytes, 'batch reservation bytes')
            appendOwnArrayItem(normalized, entry)
        }

        const check = this.assertCanAdmit(additionalBytes, context)
        for (let i = 0; i < normalized.length; i++) {
            const entry = normalized[i]
            MAP_SET.call(this._allocations, entry.id, entry)
        }
        this._liveBytes = check.requiredBytes
        if (this._liveBytes > this._peakBytes) {
            this._peakBytes = this._liveBytes
        }
        return check
    }

    updateHandle(id, handle) {
        const entry = MAP_GET.call(this._allocations, id)
        if (!entry) {
            throw new Error(`Cannot update handle for unknown GPU memory allocation id: ${formatValue(id)}`)
        }
        entry.handle = handle
    }

    release(id) {
        const entry = MAP_GET.call(this._allocations, id)
        if (!entry) return false
        MAP_DELETE.call(this._allocations, id)
        this._liveBytes -= entry.bytes
        return true
    }

    releaseMany(ids) {
        let released = 0
        const idList = snapshotSet(toIdSet(ids))
        for (let i = 0; i < idList.length; i++) {
            const id = idList[i]
            const entry = MAP_GET.call(this._allocations, id)
            if (entry) {
                MAP_DELETE.call(this._allocations, id)
                this._liveBytes -= entry.bytes
                released += entry.bytes
            }
        }
        return released
    }

    releaseOwner(owner) {
        if (owner === null || owner === undefined) return 0
        const toRelease = []
        MAP_FOR_EACH.call(this._allocations, entry => {
            if (entry.owner === owner) appendOwnArrayItem(toRelease, entry.id)
        })
        return this.releaseMany(toRelease)
    }

    _stageTransaction(plannedRecords, releaseSet, context) {
        const isList = Array.isArray(plannedRecords)
        const length = isList ? safeArrayLength(plannedRecords) : 1
        if (length < 0) {
            throw new RangeError('Planned allocation records array has an invalid length')
        }
        const normalized = []
        const seenFinalIds = new Set()
        let additionalBytes = 0

        for (let i = 0; i < length; i++) {
            const raw = isList ? (Object.hasOwn(plannedRecords, i) ? plannedRecords[i] : undefined) : plannedRecords
            const entry = normalizeAllocationRecord(raw)
            if (SET_HAS.call(seenFinalIds, entry.id)) {
                throw new Error(`Duplicate staged allocation id: ${entry.id}`)
            }
            if (SET_HAS.call(this._pendingIds, entry.id)) {
                throw new Error(`Allocation id "${entry.id}" is already staged by an in-flight transaction`)
            }
            if (MAP_HAS.call(this._allocations, entry.id) && !SET_HAS.call(releaseSet, entry.id)) {
                throw new Error(`Allocation id "${entry.id}" already exists and is not listed in releaseIds`)
            }
            SET_ADD.call(seenFinalIds, entry.id)
            additionalBytes = safeAddBytes(additionalBytes, entry.bytes, `${formatValue(context)} bytes`)
            appendOwnArrayItem(normalized, entry)
        }

        const releaseList = snapshotSet(releaseSet)
        for (let i = 0; i < releaseList.length; i++) {
            const id = releaseList[i]
            if (SET_HAS.call(this._pendingIds, id)) {
                throw new Error(`Allocation id "${id}" is already staged by an in-flight transaction`)
            }
        }

        // Preflight simultaneous old + new residency BEFORE creating any GPU handles.
        const check = this.assertCanAdmit(additionalBytes, context)

        for (let i = 0; i < releaseList.length; i++) {
            SET_ADD.call(this._pendingIds, releaseList[i])
        }
        const stageTag = `@@stage_${++this._stageCounter}_`
        const stagedKeys = []
        for (let i = 0; i < normalized.length; i++) {
            const entry = normalized[i]
            const stageKey = `${stageTag}${entry.id}`
            appendOwnArrayItem(stagedKeys, { stageKey, entry })
            MAP_SET.call(this._staged, stageKey, { ...entry, id: stageKey })
            SET_ADD.call(this._pendingIds, entry.id)
        }
        this._liveBytes = check.requiredBytes
        if (this._liveBytes > this._peakBytes) {
            this._peakBytes = this._liveBytes
        }
        return stagedKeys
    }

    _rollbackStaged(stagedKeys, releaseSet) {
        const releaseList = snapshotSet(releaseSet)
        for (let i = 0; i < releaseList.length; i++) {
            SET_DELETE.call(this._pendingIds, releaseList[i])
        }
        for (let i = 0; i < stagedKeys.length; i++) {
            const { stageKey, entry } = stagedKeys[i]
            const stagedRecord = MAP_GET.call(this._staged, stageKey)
            if (stagedRecord) {
                MAP_DELETE.call(this._staged, stageKey)
                this._liveBytes -= stagedRecord.bytes
            }
            SET_DELETE.call(this._pendingIds, entry.id)
        }
    }

    _commitStaged(stagedKeys, releaseSet) {
        // Swap accounting atomically once old resources have been retired.
        const releaseList = snapshotSet(releaseSet)
        for (let i = 0; i < releaseList.length; i++) {
            const oldId = releaseList[i]
            this.release(oldId)
            SET_DELETE.call(this._pendingIds, oldId)
        }
        for (let i = 0; i < stagedKeys.length; i++) {
            const { stageKey, entry } = stagedKeys[i]
            const stagedRecord = MAP_GET.call(this._staged, stageKey)
            MAP_DELETE.call(this._staged, stageKey)
            SET_DELETE.call(this._pendingIds, entry.id)
            MAP_SET.call(this._allocations, entry.id, { ...entry, handle: stagedRecord?.handle ?? entry.handle })
        }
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
        const cb = isRecord(callbacks) ? callbacks : null
        const allocate = cb ? ownProp(cb, 'allocate') : undefined
        if (typeof allocate !== 'function') {
            throw new TypeError('GpuMemoryBudget.transaction requires callbacks.allocate')
        }
        const commit = ownProp(cb, 'commit')
        const rollback = ownProp(cb, 'rollback')
        const releaseSet = toIdSet(ownProp(cb, 'releaseIds'))
        const context = ownProp(cb, 'context') || 'staged-replacement'
        const stagedKeys = this._stageTransaction(plannedRecords, releaseSet, context)

        let allocated
        try {
            allocated = Reflect.apply(allocate, cb, [])
            if (typeof readThenMethod(allocated) === 'function') {
                throw new TypeError('GpuMemoryBudget.transaction expects synchronous allocate(); use transactionAsync() for async callbacks')
            }
        } catch (error) {
            this._rollbackStaged(stagedKeys, releaseSet)
            if (typeof rollback === 'function') {
                try {
                    Reflect.apply(rollback, cb, [error])
                } catch {
                    // Preserve original allocation failure.
                }
            }
            throw error
        }

        let commitResult
        try {
            commitResult = typeof commit === 'function' ? Reflect.apply(commit, cb, [allocated]) : allocated
            if (typeof readThenMethod(commitResult) === 'function') {
                throw new TypeError('GpuMemoryBudget.transaction expects synchronous commit(); use transactionAsync() for async callbacks')
            }
        } catch (error) {
            this._rollbackStaged(stagedKeys, releaseSet)
            if (typeof rollback === 'function') {
                try {
                    Reflect.apply(rollback, cb, [error])
                } catch {
                    // Preserve original commit failure.
                }
            }
            throw error
        }

        this._commitStaged(stagedKeys, releaseSet)
        return commitResult
    }

    async transactionAsync(plannedRecords, callbacks) {
        const cb = isRecord(callbacks) ? callbacks : null
        const allocate = cb ? ownProp(cb, 'allocate') : undefined
        if (typeof allocate !== 'function') {
            throw new TypeError('GpuMemoryBudget.transactionAsync requires callbacks.allocate')
        }
        const commit = ownProp(cb, 'commit')
        const rollback = ownProp(cb, 'rollback')
        const releaseSet = toIdSet(ownProp(cb, 'releaseIds'))
        const context = ownProp(cb, 'context') || 'staged-replacement'
        const stagedKeys = this._stageTransaction(plannedRecords, releaseSet, context)

        let allocated
        try {
            allocated = await Reflect.apply(allocate, cb, [])
        } catch (error) {
            this._rollbackStaged(stagedKeys, releaseSet)
            if (typeof rollback === 'function') {
                try {
                    await Reflect.apply(rollback, cb, [error])
                } catch {
                    // Preserve original allocation failure.
                }
            }
            throw error
        }

        let commitResult
        try {
            // Keep synchronous ownership changes and budget publication in the same turn.
            commitResult = typeof commit === 'function' ? Reflect.apply(commit, cb, [allocated]) : allocated
            if (typeof readThenMethod(commitResult) === 'function') commitResult = await commitResult
        } catch (error) {
            this._rollbackStaged(stagedKeys, releaseSet)
            if (typeof rollback === 'function') {
                try {
                    await Reflect.apply(rollback, cb, [error])
                } catch {
                    // Preserve original commit failure.
                }
            }
            throw error
        }

        this._commitStaged(stagedKeys, releaseSet)
        return commitResult
    }

    breakdown() {
        const byCategory = { object: 0, order: 0, view: 0, target: 0 }
        const byOwner = Object.create(null)
        const addOwner = (entry) => {
            if (entry.owner !== null && entry.owner !== undefined) {
                const ownerKey = typeof entry.owner === 'string' ? entry.owner : formatValue(entry.owner)
                byOwner[ownerKey] = (byOwner[ownerKey] || 0) + entry.bytes
            }
        }
        MAP_FOR_EACH.call(this._allocations, entry => {
            byCategory[entry.category] += entry.bytes
            addOwner(entry)
        })
        MAP_FOR_EACH.call(this._staged, entry => {
            byCategory[entry.category] += entry.bytes
            addOwner(entry)
        })
        return {
            totalBytes: this._liveBytes,
            peakBytes: this._peakBytes,
            limitBytes: this._limitBytes,
            remainingBytes: this.remainingBytes,
            liveHandles: this._allocations.size + this._staged.size,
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
    const opts = isRecord(options) ? options : {}
    const backend = readInstanceProp(pipeline, 'backend')
    const texturesMap = readInstanceProp(backend, 'textures')
    const byCategory = { object: 0, order: 0, view: 0, target: 0 }
    const textures = []
    const handleMap = new Map()
    const isNativeMapObj = isNativeMap(texturesMap)
    const entriesFn = isNativeMapObj ? null : readInstanceProp(texturesMap, 'entries')
    if (!isNativeMapObj && typeof entriesFn !== 'function') {
        return { totalBytes: 0, liveHandles: 0, byCategory, textures, handleMap }
    }

    const explicitObject = toIdSet(ownProp(opts, 'objectTextureIds'))
    const explicitOrder = toIdSet(ownProp(opts, 'orderTextureIds'))
    const explicitView = toIdSet(ownProp(opts, 'viewTextureIds'))
    const explicitTarget = toIdSet(ownProp(opts, 'targetTextureIds'))
    const rawRowAlignment = ownProp(opts, 'rowAlignment')
    const rowAlignment = rawRowAlignment === undefined ? 1 : rawRowAlignment

    const seenHandles = new Set()
    let totalBytes = 0

    const pairs = []
    if (isNativeMapObj) {
        MAP_FOR_EACH.call(texturesMap, (record, id) => appendOwnArrayItem(pairs, [id, record]))
    } else {
        const entryIter = Reflect.apply(entriesFn, texturesMap, [])
        for (let step = entryIter.next(); !step.done; step = entryIter.next()) {
            const pair = step.value
            if (!pair || (typeof pair !== 'object' && typeof pair !== 'function')) continue
            const pairIsArr = Array.isArray(pair)
            const id = pairIsArr ? (Object.hasOwn(pair, 0) ? pair[0] : undefined) : pair[0]
            const record = pairIsArr ? (Object.hasOwn(pair, 1) ? pair[1] : undefined) : pair[1]
            appendOwnArrayItem(pairs, [id, record])
        }
    }

    for (let i = 0; i < pairs.length; i++) {
        const id = pairs[i][0]
        const record = pairs[i][1]
        if (!isRecord(record)) continue
        const handle = ownProp(record, 'handle')
        if (handle != null) {
            if (SET_HAS.call(seenHandles, handle)) continue
            SET_ADD.call(seenHandles, handle)
        }

        const format = ownProp(record, 'format') ?? ownProp(record, 'gpuFormat') ?? 'rgba8'
        const rawWidth = ownProp(record, 'width')
        const rawHeight = ownProp(record, 'height')
        const rawDepth = ownProp(record, 'depth')
        const width = rawWidth === undefined ? 1 : rawWidth
        const height = rawHeight === undefined ? 1 : rawHeight
        const depth = rawDepth === undefined ? 1 : rawDepth
        const mipmaps = ownProp(record, 'mipmaps') === true
        let bytes = computeTextureBytes({
            width,
            height,
            depth,
            format,
            mipmaps,
            rowAlignment,
        })
        // Cube faces keep their count as the mip levels shrink, unlike volume slices.
        if (ownProp(record, 'cube') === true) bytes = safeMultiplyBytes(bytes, 6, 'cube texture bytes')

        let category = 'target'
        if (SET_HAS.call(explicitView, id)) category = 'view'
        else if (SET_HAS.call(explicitOrder, id)) category = 'order'
        else if (SET_HAS.call(explicitObject, id)) category = 'object'
        else if (SET_HAS.call(explicitTarget, id)) category = 'target'
        else if (typeof id === 'string' && VIEW_TEXTURE_RE.test(id)) category = 'view'
        else if (typeof id === 'string' && ORDER_TEXTURE_RE.test(id)) category = 'order'
        else if (typeof id === 'string' && OBJECT_TEXTURE_RE.test(id)) category = 'object'

        byCategory[category] = safeAddBytes(byCategory[category], bytes, `category ${category} bytes`)
        totalBytes = safeAddBytes(totalBytes, bytes, 'total pipeline bytes')
        appendOwnArrayItem(textures, {
            id,
            category,
            format,
            width,
            height,
            depth,
            mipmaps,
            bytes,
        })
        MAP_SET.call(handleMap, id, handle ?? null)
    }

    return {
        totalBytes,
        liveHandles: textures.length,
        byCategory,
        textures,
        handleMap,
    }
}
