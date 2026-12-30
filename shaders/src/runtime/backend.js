/**
 * Abstract Backend Interface
 * Defines the contract that both WebGL2 and WebGPU backends must implement.
 */

/* eslint-disable no-unused-vars */

const BYTE_LAYOUT_ALIASES = { includeChannelCount: true }
const SIGNED_UNIFORM = /^(?:int|i32|ivec[234]|vec[234](?:i|<i32>))$/
const UNSIGNED_UNIFORM = /^(?:uint|u32|uvec[234]|vec[234](?:u|<u32>))$/
const PACKED_COMPONENT_OFFSET = Object.freeze({ x: 0, y: 4, z: 8, w: 12 })
const MAX_PACKED_UNIFORM_SLOT = Math.floor(Number.MAX_SAFE_INTEGER / 16) - 1
const MAX_BYTE_LAYOUT_SIZE = Math.floor(Number.MAX_SAFE_INTEGER / 16) * 16
const MAX_ARRAY_LENGTH = 0xFFFFFFFF
const MAX_PROTO_DEPTH = 64
const SET_ADD = Set.prototype.add
const SET_HAS = Set.prototype.has
const SET_FOR_EACH = Set.prototype.forEach
const SET_SIZE = Object.getOwnPropertyDescriptor(Set.prototype, 'size').get

function isNativeSet(value) {
    if (value === null || typeof value !== 'object') return false
    try {
        SET_SIZE.call(value)
        return true
    } catch {
        return false
    }
}
const TYPED_ARRAY_PROTO = Object.getPrototypeOf(Uint8Array.prototype)
const TYPED_ARRAY_TO_STRING_TAG = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, Symbol.toStringTag)?.get
const TYPED_ARRAY_LENGTH = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'length')?.get
const TYPED_ARRAY_AT = TYPED_ARRAY_PROTO.at
const DATA_VIEW_BYTE_LENGTH = Object.getOwnPropertyDescriptor(DataView.prototype, 'byteLength')?.get

function isObjectPrototype(proto) {
    if (proto === Object.prototype) return true
    if (proto === null || typeof proto !== 'object') return false
    try {
        if (Object.getPrototypeOf(proto) !== null) return false
    } catch {
        return false
    }
    return Object.hasOwn(proto, 'constructor') &&
        Object.hasOwn(proto, 'hasOwnProperty') &&
        Object.hasOwn(proto, 'isPrototypeOf')
}

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value)
}

function isDataView(value) {
    if (!ArrayBuffer.isView(value) || typeof DATA_VIEW_BYTE_LENGTH !== 'function') return false
    try {
        DATA_VIEW_BYTE_LENGTH.call(value)
        return true
    } catch {
        return false
    }
}

function safeArrayLength(value) {
    if (!Array.isArray(value)) return -1
    const len = value.length
    return typeof len === 'number' && Number.isSafeInteger(len) && len >= 0 && len <= MAX_ARRAY_LENGTH ? len : -1
}

function ownProp(obj, key) {
    return isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function readNonObjectProtoProp(obj, key) {
    if (!isRecord(obj) && !isDataView(obj)) return undefined
    let current = obj
    const seen = new Set()
    for (let depth = 0; current !== null && depth < MAX_PROTO_DEPTH; depth++) {
        if (SET_HAS.call(seen, current)) return undefined
        SET_ADD.call(seen, current)
        let next
        try {
            next = Object.getPrototypeOf(current)
        } catch {
            return undefined
        }
        if (current !== obj && (next === null || isObjectPrototype(current))) break
        if (Object.hasOwn(current, key)) return obj[key]
        current = next
    }
    return undefined
}

function isNonNegativeSafeInt(value) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function readTypedArrayLength(value) {
    if (!ArrayBuffer.isView(value) || typeof TYPED_ARRAY_TO_STRING_TAG !== 'function' || typeof TYPED_ARRAY_LENGTH !== 'function') {
        return -1
    }
    let tag
    try {
        tag = TYPED_ARRAY_TO_STRING_TAG.call(value)
    } catch {
        return -1
    }
    if (!tag || tag === 'BigInt64Array' || tag === 'BigUint64Array') return -1
    try {
        TYPED_ARRAY_AT.call(value, 0)
        return TYPED_ARRAY_LENGTH.call(value)
    } catch {
        return -1
    }
}

function readDataViewByteLength(view) {
    if (ArrayBuffer.isView(view)) {
        try {
            return DATA_VIEW_BYTE_LENGTH.call(view)
        } catch {
            return -1
        }
    }
    const len = readNonObjectProtoProp(view, 'byteLength')
    return isNonNegativeSafeInt(len) ? len : -1
}

export class Backend {
    constructor(context) {
        this.context = context
        this.textures = new Map() // physicalId -> GPU texture handle
        this.programs = new Map() // programId -> compiled program/pipeline
        this.uniformBuffers = new Map() // bufferId -> buffer handle

        /**
         * Device capabilities detected at initialization.
         * Used for graceful degradation on mobile devices.
         * @type {{isMobile: boolean, floatBlend: boolean, floatLinear: boolean, colorBufferFloat: boolean, maxDrawBuffers: number, maxTextureSize: number, maxColorBytesPerSample: number, maxStateSize: number}}
         */
        this.capabilities = {
            isMobile: false,
            floatBlend: true,
            floatLinear: true,
            colorBufferFloat: true,
            maxDrawBuffers: 8,
            maxTextureSize: 4096,
            maxColorBytesPerSample: 64,
            maxStateSize: 2048  // Default max particle state texture size
        }
    }

    _byteLayoutEntries(layout) {
        if (!isRecord(layout) || ownProp(layout, 'type') !== 'byte') return null
        const entries = ownProp(layout, 'layout')
        return Array.isArray(entries) ? entries : null
    }

    _isByteLayout(layout) {
        return this._byteLayoutEntries(layout) !== null
    }

    _isUniformArray(value) {
        return Array.isArray(value) || readTypedArrayLength(value) >= 0
    }

    _isValidPackedSlot(slot) {
        return typeof slot === 'number' && Number.isSafeInteger(slot) && slot >= 0 && slot <= MAX_PACKED_UNIFORM_SLOT
    }

    _packedComponentOffset(components) {
        if (typeof components !== 'string') return -1
        const len = components.length
        if (len < 1 || len > 4) return -1
        for (let i = 0; i < len; i++) {
            if (!Object.hasOwn(PACKED_COMPONENT_OFFSET, components[i])) return -1
        }
        const compOff = PACKED_COMPONENT_OFFSET[components[0]]
        return compOff + len * 4 <= 16 ? compOff : -1
    }

    _byteLayoutSize(entries, structSize = 0) {
        if (!Array.isArray(entries)) return 16
        const explicitSize = (Object.hasOwn(entries, 'structSize') ? entries.structSize : undefined) || structSize
        let size = isNonNegativeSafeInt(explicitSize) && explicitSize > 0 && explicitSize <= MAX_BYTE_LAYOUT_SIZE
            ? explicitSize
            : 0
        if (!size) {
            const entryCount = safeArrayLength(entries)
            if (entryCount > 0) {
                for (let idx = 0; idx < entryCount; idx++) {
                    if (!Object.hasOwn(entries, idx)) continue
                    const entry = entries[idx]
                    const offset = ownProp(entry, 'offset')
                    const entrySize = ownProp(entry, 'size')
                    if (!isNonNegativeSafeInt(offset) || !isNonNegativeSafeInt(entrySize)) continue
                    const end = offset + entrySize
                    if (!Number.isSafeInteger(end) || end > MAX_BYTE_LAYOUT_SIZE) continue
                    size = Math.max(size, end)
                }
            }
        }
        return Math.max(16, Math.ceil(size / 16) * 16)
    }

    _writeByteUniforms(view, uniforms, entries) {
        const entryCount = safeArrayLength(entries)
        if (entryCount <= 0) return
        const isRealDataView = ArrayBuffer.isView(view)
        const initialByteLength = readDataViewByteLength(view)
        if (initialByteLength < 0) return
        const setters = Object.create(null)
        const getSetter = (methodName) => {
            if (!(methodName in setters)) {
                const fn = readNonObjectProtoProp(view, methodName)
                setters[methodName] = typeof fn === 'function' ? fn : null
            }
            return setters[methodName]
        }
        for (let idx = 0; idx < entryCount; idx++) {
            if (!Object.hasOwn(entries, idx)) continue
            const entry = entries[idx]
            const offset = ownProp(entry, 'offset')
            const size = ownProp(entry, 'size')
            if (!isNonNegativeSafeInt(offset) || !isNonNegativeSafeInt(size)) continue
            const name = ownProp(entry, 'name')
            const type = ownProp(entry, 'type')
            const value = this._resolveUniformAlias(name, uniforms, BYTE_LAYOUT_ALIASES)
            const jsLen = Array.isArray(value) ? safeArrayLength(value) : -1
            const typedLen = jsLen >= 0 ? -1 : readTypedArrayLength(value)
            const vector = jsLen >= 0 || typedLen >= 0
            if (!vector && typeof value !== 'number' && typeof value !== 'boolean') continue

            const capacity = Math.floor(size / 4)
            const typeStr = typeof type === 'string' ? type : ''
            const width = /^(?:[iu]?vec)([234])(?:[fiu]|<[fiu]32>)?$/.exec(typeStr)
            const entryComponents = ownProp(entry, 'components')
            const components = Number.isInteger(entryComponents) && entryComponents > 0
                ? entryComponents
                : width ? Number(width[1]) : capacity
            const vecLen = jsLen >= 0 ? jsLen : (typedLen >= 0 ? typedLen : 0)
            const count = Math.min(components, capacity, vector ? vecLen : 1)
            const padColumns = vector && vecLen <= 9 && capacity >= 12 &&
                (typeStr === 'mat3' || typeStr === 'mat3x3' || typeStr === 'mat3x3f' || typeStr === 'mat3x3<f32>')
            const signed = SIGNED_UNIFORM.test(typeStr)
            const unsigned = UNSIGNED_UNIFORM.test(typeStr)
            const setterName = signed ? 'setInt32' : unsigned ? 'setUint32' : 'setFloat32'
            const writeValue = count > 0 ? getSetter(setterName) : null
            if (!writeValue) continue

            for (let i = 0; i < count; i++) {
                const at = offset + (padColumns ? i + Math.floor(i / 3) : i) * 4
                const currentByteLength = isRealDataView ? readDataViewByteLength(view) : initialByteLength
                if (!Number.isSafeInteger(at) || at < 0 || at + 4 > currentByteLength) continue
                let raw
                if (jsLen >= 0) {
                    if (!Object.hasOwn(value, i)) continue
                    raw = value[i]
                } else if (typedLen >= 0) {
                    try {
                        raw = TYPED_ARRAY_AT.call(value, i)
                    } catch {
                        continue
                    }
                } else {
                    raw = value
                }
                if (typeof raw !== 'number' && typeof raw !== 'boolean') continue
                const component = Number(raw)
                if (isRealDataView && at + 4 > readDataViewByteLength(view)) continue
                writeValue.call(view, at, (signed || unsigned) ? Math.round(component) : component, true)
            }
        }
    }

    /**
     * Initialize the backend
     * @returns {Promise<void>}
     */
    async init() {
        throw new Error('Backend.init() must be implemented')
    }

    /**
     * Create a texture with the specified parameters
     * @param {string} id - Physical texture ID
     * @param {object} spec - { width, height, format, usage }
     * @returns {object} Texture handle
     */
    createTexture(id, spec) {
        throw new Error('Backend.createTexture() must be implemented')
    }

    /**
     * Create a 3D texture for volumetric data
     * @param {string} id - Physical texture ID
     * @param {object} spec - { width, height, depth, format, usage }
     * @returns {object} Texture handle
     */
    createTexture3D(id, spec) {
        throw new Error('Backend.createTexture3D() must be implemented')
    }

    /**
     * Destroy a texture
     * @param {string} id - Physical texture ID
     */
    destroyTexture(id) {
        throw new Error('Backend.destroyTexture() must be implemented')
    }

    /** Build without replacing the program currently drawing under this id. */
    async buildProgram(id, spec) {
        throw new Error('Backend.buildProgram() must be implemented')
    }

    /**
     * Compile a shader program
     * @param {string} id - Program ID
     * @param {object} spec - { source, type, defines }
     * @returns {Promise<object>} Compiled program/pipeline
     */
    async compileProgram(id, spec) {
        throw new Error('Backend.compileProgram() must be implemented')
    }

    /**
     * Execute a render pass
     * @param {object} pass - Pass specification
     * @param {object} state - Current frame state
     */
    executePass(pass, state) {
        throw new Error('Backend.executePass() must be implemented')
    }

    /**
     * Execute passes in this order, such as the meshes of a G-buffer. Those that fill the same
     * targets one after the other can share what a backend does once for its targets.
     * @param {object[]} passes - Pass specifications
     * @param {object} state - Current frame state
     */
    executePasses(passes, state) {
        if (!Array.isArray(passes)) {
            if (isNativeSet(passes)) {
                SET_FOR_EACH.call(passes, pass => this.executePass(pass, state))
                return
            }
            const iterMethod = readNonObjectProtoProp(passes, Symbol.iterator)
            if (typeof iterMethod !== 'function') return
            const iterable = { [Symbol.iterator]() { return Reflect.apply(iterMethod, passes, []) } }
            for (const pass of iterable) this.executePass(pass, state)
            return
        }
        const count = safeArrayLength(passes)
        if (count <= 0) return
        for (let i = 0; i < count; i++) {
            if (Object.hasOwn(passes, i)) this.executePass(passes[i], state)
        }
    }

    /**
     * Begin a frame
     * @param {object} state - Frame state
     */
    beginFrame(state) {
        throw new Error('Backend.beginFrame() must be implemented')
    }

    /**
     * End a frame
     */
    endFrame() {
        throw new Error('Backend.endFrame() must be implemented')
    }

    /**
     * Copy one texture to another (blit operation)
     * Used for surface copy operations.
     * @param {string} srcId - Source texture ID
     * @param {string} dstId - Destination texture ID
     */
    copyTexture(srcId, dstId) {
        throw new Error('Backend.copyTexture() must be implemented')
    }

    /**
     * Clear a texture to transparent black.
     * Used to clear surfaces when chains are deleted.
     * @param {string} id - Texture ID
     */
    clearTexture(id) {
        // Optional - concrete backends may implement this
    }

    /**
     * Create a frame export queue when supported by a concrete backend.
     * @param {object} options
     * @returns {object|null}
     */
    createFrameExportQueue(options) {
        return null
    }

    /**
     * Resolve once all submitted GPU work has completed.
     *
     * Applies backpressure for callers that drive many frames in a row without
     * a compositor to pace them (offline renders, long-running tests); without
     * it they queue work faster than the GPU retires it.
     * @returns {Promise<void>}
     */
    async waitForIdle() {
        // Optional - concrete backends may implement this
    }

    /**
     * Get backend name
     * @returns {string}
     */
    getName() {
        throw new Error('Backend.getName() must be implemented')
    }

    /**
     * Check if backend is available
     * @returns {boolean}
     */
    static isAvailable() {
        throw new Error('Backend.isAvailable() must be implemented')
    }

    /**
     * Destroy backend resources
     * @param {object} options
     */
    destroy(options = {}) {
        // Optional for concrete backends
    }
}

/* eslint-enable no-unused-vars */
