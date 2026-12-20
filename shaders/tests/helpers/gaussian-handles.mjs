export function check(condition, message) {
    if (!condition) throw new Error(message)
}

// Count the actual create/destroy calls independently of the budget ledger.
// Exclude device initialization and count each texture once across views.
const isRecord = value => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const ownProp = (obj, key) => (isRecord(obj) && Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined)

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
    if (!gl && !device) {
        throw new TypeError('trackHandles requires backend.gl or backend.device')
    }
    const live = new Map()
    let bytes = 0, peak = 0, allocations = 0
    function add(handle, size) {
        live.set(handle, size)
        bytes += size
        peak = Math.max(peak, bytes)
        allocations++
    }
    function remove(handle) {
        if (live.has(handle)) bytes -= live.get(handle)
        live.delete(handle)
    }
    if (gl) {
        for (const type of ['Framebuffer', 'Texture', 'Program', 'Shader', 'VertexArray', 'Buffer']) {
            const create = gl['create' + type].bind(gl)
            const destroy = gl['delete' + type].bind(gl)
            gl['create' + type] = (...args) => {
                const handle = create(...args)
                add(handle, 0)
                return handle
            }
            gl['delete' + type] = handle => { remove(handle); destroy(handle) }
        }
        const fence = gl.fenceSync.bind(gl), deleteSync = gl.deleteSync.bind(gl)
        gl.fenceSync = (...args) => {
            const sync = fence(...args)
            if (sync) add(sync, 0)
            return sync
        }
        gl.deleteSync = sync => { remove(sync); deleteSync(sync) }
        const bufferData = gl.bufferData.bind(gl)
        gl.bufferData = (target, size, ...args) => {
            bufferData(target, size, ...args)
            if (target === gl.PIXEL_PACK_BUFFER) {
                const handle = gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING)
                remove(handle)
                add(handle, gl.getBufferParameter(target, gl.BUFFER_SIZE))
            }
        }
        const allocate = gl.texImage2D.bind(gl)
        gl.texImage2D = (...args) => {
            const handle = gl.getParameter(gl.TEXTURE_BINDING_2D)
            const bpp = args[2] === gl.RGBA32F ? 16 : args[2] === gl.RGBA8 ? 4 : 0
            check(bpp && live.has(handle), 'unexpected WebGL2 texture')
            remove(handle)
            add(handle, args[3] * args[4] * bpp)
            allocate(...args)
        }
    } else {
        for (const method of ['createBuffer', 'createTexture']) {
            const create = device[method].bind(device)
            device[method] = spec => {
                const handle = create(spec)
                const bpp = handle.format === 'rgba32float' ? 16 : handle.format === 'rgba8unorm' ? 4 : 0
                const size = method === 'createBuffer' ? handle.size : handle.width * handle.height * bpp
                check(size > 0, 'unexpected WebGPU allocation')
                add(handle, size)
                const destroy = handle.destroy.bind(handle)
                handle.destroy = () => { remove(handle); destroy() }
                return handle
            }
        }
    }
    return {
        live, resetPeak() { peak = bytes },
        get bytes() { return bytes }, get peak() { return peak }, get allocations() { return allocations },
    }
}
