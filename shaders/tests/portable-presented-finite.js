const isRecord = value => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const ownProp = (obj, key) => (isRecord(obj) && Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined)
const formatLabel = value => {
    if (typeof value === 'symbol') return value.toString()
    try {
        return String(value)
    } catch {
        return '[unprintable]'
    }
}

/** Inspect the exact texture submitted for presentation before conversion to bytes. */
export async function checkPresentedTextureFinite(backend, textureId) {
    if (!isRecord(backend) || typeof backend.textures?.get !== 'function') {
        throw new TypeError('checkPresentedTextureFinite requires a backend with a textures map')
    }
    if (typeof textureId !== 'string' || !textureId.trim() || textureId.includes('\0')) {
        throw new TypeError('checkPresentedTextureFinite requires a non-empty string textureId without NUL bytes')
    }
    const texture = backend.textures.get(textureId)
    const handle = ownProp(texture, 'handle')
    if (!handle) throw new Error(`Missing presented texture: ${textureId}`)
    const width = ownProp(texture, 'width')
    const height = ownProp(texture, 'height')
    if (!Number.isSafeInteger(width) || width < 1 || !Number.isSafeInteger(height) || height < 1) {
        throw new Error(`Invalid presented texture dimensions: ${textureId}`)
    }
    const fail = () => { throw new Error(`Non-finite sample in presented texture: ${textureId}`) }
    const rawBackendName = typeof backend.getName === 'function' ? backend.getName() : null
    const backendName = typeof rawBackendName === 'string' ? rawBackendName.toLowerCase() : ''
    if (backendName === 'webgl2') {
        const gl = ownProp(backend, 'gl')
        if (!isRecord(gl)) throw new Error('Missing WebGL2 context')
        const glFormat = ownProp(texture, 'glFormat')
        const format = ownProp(glFormat, 'format')
        const type = ownProp(glFormat, 'type')
        const channels = format === gl.RGBA ? 4 : format === gl.RED ? 1 : 0
        if (!channels) throw new Error(`Unsupported presented texture format: ${textureId}`)
        const samples = width * height * channels
        if (!Number.isSafeInteger(samples)) {
            throw new Error(`Invalid presented texture dimensions: ${textureId}`)
        }
        if (type === gl.UNSIGNED_BYTE) return { samples }
        if (type !== gl.HALF_FLOAT && type !== gl.FLOAT) throw new Error(`Unsupported presented texture type: ${textureId}`)
        if (gl.getError() !== gl.NO_ERROR) throw new Error('WebGL error before presented texture readback')
        const previousFramebuffer = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING)
        const previousBuffer = gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING)
        const pack = [gl.PACK_ALIGNMENT, gl.PACK_ROW_LENGTH, gl.PACK_SKIP_PIXELS, gl.PACK_SKIP_ROWS]
        const previousPack = pack.map(key => gl.getParameter(key))
        const framebuffer = gl.createFramebuffer()
        if (!framebuffer) throw new Error(`Failed to create presented texture framebuffer: ${textureId}`)
        try {
            gl.bindFramebuffer(gl.READ_FRAMEBUFFER, framebuffer)
            gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, handle, 0)
            if (gl.checkFramebufferStatus(gl.READ_FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
                throw new Error(`Incomplete presented texture framebuffer: ${textureId}`)
            }
            gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
            pack.forEach((key, i) => gl.pixelStorei(key, i === 0 ? 1 : 0))
            const pixels = new Float32Array(samples)
            gl.readPixels(0, 0, width, height, format, gl.FLOAT, pixels)
            if (gl.getError() !== gl.NO_ERROR) throw new Error(`Presented texture readback failed: ${textureId}`)
            if (!pixels.every(Number.isFinite)) fail()
            return { samples }
        } finally {
            gl.bindFramebuffer(gl.READ_FRAMEBUFFER, previousFramebuffer)
            gl.bindBuffer(gl.PIXEL_PACK_BUFFER, previousBuffer)
            pack.forEach((key, i) => gl.pixelStorei(key, previousPack[i]))
            gl.deleteFramebuffer(framebuffer)
        }
    }
    if (backendName !== 'webgpu') throw new Error('Unsupported presentation backend')
    const gpuFormat = ownProp(texture, 'gpuFormat')
    if (typeof gpuFormat === 'string' && ['rgba8unorm', 'bgra8unorm', 'rgba8unorm-srgb', 'bgra8unorm-srgb'].includes(gpuFormat)) {
        const samples = width * height * 4
        if (!Number.isSafeInteger(samples)) {
            throw new Error(`Invalid presented texture dimensions: ${textureId}`)
        }
        return { samples }
    }
    const formats = { rgba16float: [4, 2], rgba32float: [4, 4], r16float: [1, 2], r32float: [1, 4] }
    const layout = typeof gpuFormat === 'string' && Object.prototype.hasOwnProperty.call(formats, gpuFormat)
        ? formats[gpuFormat]
        : undefined
    if (!layout) throw new Error(`Unsupported presented texture format: ${formatLabel(gpuFormat)}`)
    const [channels, sampleBytes] = layout
    const rowBytes = width * channels * sampleBytes
    const bytesPerRow = Math.ceil(rowBytes / 256) * 256
    const totalBytes = bytesPerRow * height
    if (!Number.isSafeInteger(rowBytes) || !Number.isSafeInteger(bytesPerRow) || !Number.isSafeInteger(totalBytes)) {
        throw new Error(`Invalid presented texture dimensions: ${textureId}`)
    }
    const device = ownProp(backend, 'device')
    if (!isRecord(device)) throw new Error('Missing WebGPU device')
    const buffer = device.createBuffer({ size: totalBytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
    try {
        // Submit the copy before yielding, so subsequent renders cannot overwrite it.
        const encoder = device.createCommandEncoder()
        encoder.copyTextureToBuffer({ texture: handle }, { buffer, bytesPerRow }, [width, height])
        device.queue.submit([encoder.finish()])
        await buffer.mapAsync(GPUMapMode.READ)
        const mapped = buffer.getMappedRange()
        if (!(mapped instanceof ArrayBuffer) || mapped.byteLength < totalBytes) {
            throw new RangeError(`Presented texture readback buffer shorter than expected (${totalBytes} bytes): ${textureId}`)
        }
        const data = new DataView(mapped)
        for (let y = 0; y < height; y++) for (let x = 0; x < width * channels; x++) {
            const offset = y * bytesPerRow + x * sampleBytes
            if (sampleBytes === 2 ? (data.getUint16(offset, true) & 0x7c00) === 0x7c00 : !Number.isFinite(data.getFloat32(offset, true))) fail()
        }
        return { samples: width * height * channels }
    } finally {
        if (buffer.mapState === 'mapped') buffer.unmap()
        buffer.destroy()
    }
}
