function formatMessage(value) {
    if (value === undefined) return ''
    if (typeof value === 'symbol') return value.toString()
    try {
        return String(value)
    } catch {
        return '[unprintable]'
    }
}

export function check(condition, message) {
    if (!condition) throw new Error(formatMessage(message))
}

// Count the actual create/destroy calls independently of the budget ledger.
// Exclude device initialization and count each texture once across views.
const isRecord = value => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const ownProp = (obj, key) => (isRecord(obj) && Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined)
const GL_HANDLE_TYPES = ['Framebuffer', 'Texture', 'Program', 'Shader', 'VertexArray', 'Buffer']
const GL_REQUIRED_METHODS = [
    ...GL_HANDLE_TYPES.flatMap(type => ['create' + type, 'delete' + type]),
    'fenceSync', 'deleteSync', 'bufferData', 'texImage2D', 'getParameter', 'getBufferParameter',
]

export function trackHandles(backend) {
    if (!isRecord(backend)) {
        throw new TypeError('trackHandles requires a plain backend object')
    }
    const gl = ownProp(backend, 'gl')
    const device = ownProp(backend, 'device')
    if (gl !== undefined && gl !== null && !isRecord(gl)) {
        throw new TypeError('trackHandles backend.gl must be an object')
    }
    if (device !== undefined && device !== null && !isRecord(device)) {
        throw new TypeError('trackHandles backend.device must be an object')
    }
    if (gl && device) throw new TypeError('trackHandles requires exactly one of backend.gl and backend.device')
    if (!gl && !device) {
        throw new TypeError('trackHandles requires backend.gl or backend.device')
    }
    if (gl) {
        for (const method of GL_REQUIRED_METHODS) {
            if (typeof gl[method] !== 'function') {
                throw new TypeError(`trackHandles backend.gl missing required WebGL2 method: ${method}`)
            }
        }
    } else {
        for (const method of ['createBuffer', 'createTexture']) {
            if (typeof device[method] !== 'function') {
                throw new TypeError(`trackHandles backend.device missing required WebGPU method: ${method}`)
            }
        }
    }
    const live = new Map()
    let bytes = 0, peak = 0, allocations = 0
    function add(handle, size) {
        const prev = live.has(handle) ? live.get(handle) : 0
        const nextBytes = bytes - prev + size
        if (!Number.isSafeInteger(nextBytes)) {
            throw new RangeError('trackHandles cumulative bytes exceeded safe integer range')
        }
        live.set(handle, size)
        bytes = nextBytes
        peak = Math.max(peak, bytes)
        allocations++
    }
    function remove(handle) {
        if (live.has(handle)) bytes -= live.get(handle)
        live.delete(handle)
    }
    if (gl) {
        for (const type of GL_HANDLE_TYPES) {
            const create = gl['create' + type].bind(gl)
            const destroy = gl['delete' + type].bind(gl)
            gl['create' + type] = (...args) => {
                const handle = create(...args)
                if (handle) add(handle, 0)
                return handle
            }
            gl['delete' + type] = handle => { destroy(handle); remove(handle) }
        }
        const fence = gl.fenceSync.bind(gl), deleteSync = gl.deleteSync.bind(gl)
        gl.fenceSync = (...args) => {
            const sync = fence(...args)
            if (sync) add(sync, 0)
            return sync
        }
        gl.deleteSync = sync => { deleteSync(sync); remove(sync) }
        const bufferData = gl.bufferData.bind(gl)
        gl.bufferData = (target, size, ...args) => {
            bufferData(target, size, ...args)
            if (target === gl.PIXEL_PACK_BUFFER) {
                const handle = gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING)
                const bufSize = gl.getBufferParameter(target, gl.BUFFER_SIZE)
                if (!Number.isSafeInteger(bufSize) || bufSize < 0) {
                    throw new RangeError('trackHandles observed invalid WebGL2 buffer size')
                }
                if (handle) add(handle, bufSize)
            }
        }
        const allocate = gl.texImage2D.bind(gl)
        gl.texImage2D = (...args) => {
            const handle = gl.getParameter(gl.TEXTURE_BINDING_2D)
            const bpp = args[2] === gl.RGBA32F ? 16 : args[2] === gl.RGBA8 ? 4 : 0
            check(bpp && live.has(handle), 'unexpected WebGL2 texture')
            const width = args[3]
            const height = args[4]
            if (!Number.isSafeInteger(width) || width <= 0 || !Number.isSafeInteger(height) || height <= 0 || !Number.isSafeInteger(width * height * bpp)) {
                throw new RangeError('trackHandles observed invalid WebGL2 texture dimensions')
            }
            const texSize = width * height * bpp
            allocate(...args)
            add(handle, texSize)
        }
    } else {
        for (const method of ['createBuffer', 'createTexture']) {
            const create = device[method].bind(device)
            device[method] = spec => {
                const handle = create(spec)
                if (!isRecord(handle) || typeof handle.destroy !== 'function') {
                    throw new TypeError(`trackHandles WebGPU ${method} must return a handle with destroy()`)
                }
                const bpp = handle.format === 'rgba32float' ? 16 : handle.format === 'rgba8unorm' ? 4 : 0
                if (
                    method === 'createTexture'
                    && (!Number.isSafeInteger(handle.width) || handle.width <= 0 || !Number.isSafeInteger(handle.height) || handle.height <= 0)
                ) {
                    throw new RangeError('trackHandles observed invalid WebGPU texture dimensions')
                }
                const size = method === 'createBuffer' ? handle.size : handle.width * handle.height * bpp
                if (!Number.isSafeInteger(size) || size < 0) {
                    throw new RangeError('trackHandles observed invalid WebGPU allocation size')
                }
                check(size > 0, 'unexpected WebGPU allocation')
                add(handle, size)
                const destroy = handle.destroy.bind(handle)
                handle.destroy = () => { destroy(); remove(handle) }
                return handle
            }
        }
    }
    return {
        live, resetPeak() { peak = bytes },
        get bytes() { return bytes }, get peak() { return peak }, get allocations() { return allocations },
    }
}
