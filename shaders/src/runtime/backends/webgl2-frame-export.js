import {
    DEFAULT_VERTEX_SHADER,
    FULLSCREEN_TRIANGLE_VERTEX_COUNT
} from '../default-shaders.js'
import { EXPORT_DISPLAY_P3_GLSL } from '../display-p3-conversion.js'

const ALPHA_MODE = Object.freeze({
    straight: 0,
    opaque: 1,
    premultiplied: 2
})

const RESOLVE_FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp int;

uniform sampler2D u_texture;
uniform int u_alphaMode;
out vec4 fragColor;

void main() {
    ivec2 sourceSize = textureSize(u_texture, 0);
    ivec2 sourceCoord = ivec2(
        int(gl_FragCoord.x),
        sourceSize.y - 1 - int(gl_FragCoord.y)
    );
    vec4 color = texelFetch(u_texture, sourceCoord, 0);
    if (u_alphaMode == 1) {
        color.a = 1.0;
    } else if (u_alphaMode == 2) {
        color.rgb *= color.a;
    }
    fragColor = color;
}
`

// A display-p3 descriptor reads the stored surface value as premultiplied,
// matching canvas presentation: clamped to sRGB first unless the program
// declares `gamut p3` (u_clampToSrgb false), unpremultiplied for the curves,
// then resolved to straight, premultiplied, or opaque (canvas over black).
const DISPLAY_P3_RESOLVE_FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp int;

uniform sampler2D u_texture;
uniform int u_alphaMode;
uniform bool u_clampToSrgb;
out vec4 fragColor;
${EXPORT_DISPLAY_P3_GLSL}
void main() {
    ivec2 sourceSize = textureSize(u_texture, 0);
    ivec2 sourceCoord = ivec2(
        int(gl_FragCoord.x),
        sourceSize.y - 1 - int(gl_FragCoord.y)
    );
    vec4 color = texelFetch(u_texture, sourceCoord, 0);
    if (u_alphaMode == 0) {
        fragColor = nmExportDisplayP3Straight(color, u_clampToSrgb);
    } else {
        vec4 premultiplied = nmExportDisplayP3Premultiplied(color, u_clampToSrgb);
        fragColor = u_alphaMode == 1 ? vec4(premultiplied.rgb, 1.0) : premultiplied;
    }
}
`

function validateDescriptor(descriptor) {
    if (!descriptor || typeof descriptor !== 'object') {
        throw new TypeError('Frame export descriptor must be an object')
    }
    if (!Number.isSafeInteger(descriptor.width) || descriptor.width <= 0) {
        throw new RangeError('Frame export width must be a positive integer')
    }
    if (!Number.isSafeInteger(descriptor.height) || descriptor.height <= 0) {
        throw new RangeError('Frame export height must be a positive integer')
    }
    if (descriptor.format !== 'rgba8unorm') {
        throw new TypeError("WebGL2 frame export format must be 'rgba8unorm'")
    }
    if (descriptor.colorSpace !== 'srgb' && descriptor.colorSpace !== 'display-p3') {
        throw new TypeError("WebGL2 frame export colorSpace must be 'srgb' or 'display-p3'")
    }
    if (typeof descriptor.alphaMode !== 'string' || !Object.hasOwn(ALPHA_MODE, descriptor.alphaMode)) {
        throw new TypeError("WebGL2 frame export alphaMode must be 'opaque', 'straight', or 'premultiplied'")
    }
    if (!Number.isFinite(descriptor.fps) || descriptor.fps <= 0) {
        throw new RangeError('Frame export fps must be finite and positive')
    }

    const byteLength = descriptor.width * descriptor.height * 4
    if (!Number.isSafeInteger(byteLength)) {
        throw new RangeError('Frame export dimensions are too large')
    }
    return byteLength
}

function deleteIfPresent(gl, method, value) {
    if (value) gl[method](value)
}

const NO_ERROR = Symbol('no-error')

function firstError(current, error) {
    return current !== NO_ERROR ? current : error
}

function formatValue(value) {
    if (typeof value === 'string') return value
    if (typeof value === 'symbol') return value.toString()
    try {
        return String(value)
    } catch {
        try {
            return Object.prototype.toString.call(value)
        } catch {
            return typeof value
        }
    }
}

export class WebGL2FrameExportAdapter {
    constructor(backend) {
        if (!backend?.gl || !(backend.textures instanceof Map)) {
            throw new TypeError('WebGL2 frame export requires a backend with gl and textures')
        }
        this.backend = backend
        this.gl = backend.gl
        this._program = null
        this._displayP3Program = null
        this._slotCount = 0
    }

    createSlot(index, descriptor) {
        const byteLength = validateDescriptor(descriptor)
        const gl = this.gl
        const slot = {
            index,
            width: descriptor.width,
            height: descriptor.height,
            byteLength,
            colorSpace: descriptor.colorSpace,
            alphaMode: ALPHA_MODE[descriptor.alphaMode],
            texture: null,
            framebuffer: null,
            pbo: null,
            fence: null,
            ready: false,
            destroyed: false,
            registered: false,
            data: new Uint8Array(byteLength),
            frame: null
        }
        slot.frame = {
            width: descriptor.width,
            height: descriptor.height,
            rowStride: descriptor.width * 4,
            data: slot.data,
            colorSpace: descriptor.colorSpace
        }

        let failed = false
        try {
            if (slot.colorSpace === 'display-p3') this._ensureDisplayP3Program()
            else this._ensureProgram()

            slot.texture = gl.createTexture()
            if (!slot.texture) throw new Error('Failed to create WebGL2 frame export resolve texture')
            gl.bindTexture(gl.TEXTURE_2D, slot.texture)
            gl.texImage2D(
                gl.TEXTURE_2D,
                0,
                gl.RGBA8,
                slot.width,
                slot.height,
                0,
                gl.RGBA,
                gl.UNSIGNED_BYTE,
                null
            )
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)

            slot.framebuffer = gl.createFramebuffer()
            if (!slot.framebuffer) throw new Error('Failed to create WebGL2 frame export framebuffer')
            gl.bindFramebuffer(gl.FRAMEBUFFER, slot.framebuffer)
            gl.framebufferTexture2D(
                gl.FRAMEBUFFER,
                gl.COLOR_ATTACHMENT0,
                gl.TEXTURE_2D,
                slot.texture,
                0
            )
            if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
                throw new Error('WebGL2 frame export framebuffer is incomplete')
            }

            slot.pbo = gl.createBuffer()
            if (!slot.pbo) throw new Error('Failed to create WebGL2 frame export pixel pack buffer')
            gl.bindBuffer(gl.PIXEL_PACK_BUFFER, slot.pbo)
            gl.bufferData(gl.PIXEL_PACK_BUFFER, byteLength, gl.STREAM_READ)

            gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
            gl.bindFramebuffer(gl.FRAMEBUFFER, null)
            gl.bindTexture(gl.TEXTURE_2D, null)

            slot.registered = true
            this._slotCount++
            return slot
        } catch (error) {
            failed = true
            this._destroyResources(slot)
            if (this._slotCount === 0) this._destroyProgram()
            throw error
        } finally {
            if (failed) {
                for (const step of [
                    () => gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null),
                    () => gl.bindFramebuffer(gl.FRAMEBUFFER, null),
                    () => gl.bindTexture(gl.TEXTURE_2D, null)
                ]) {
                    try {
                        step()
                    } catch {
                        // Preserve the original slot creation failure.
                    }
                }
            }
        }
    }

    begin(slot, textureId) {
        this._assertUsableSlot(slot)
        if (slot.fence) throw new Error('WebGL2 frame export slot is already pending')

        const source = this.backend.textures.get(textureId)
        if (!source?.handle) {
            throw new Error(`WebGL2 frame export texture ${formatValue(textureId)} not found`)
        }
        if (source.width !== slot.width || source.height !== slot.height) {
            throw new Error(
                `WebGL2 frame export source extent ${formatValue(source.width)}x${formatValue(source.height)} ` +
                `does not match configured extent ${slot.width}x${slot.height}`
            )
        }
        if (!this.backend.fullscreenVAO) {
            throw new Error('WebGL2 frame export fullscreen geometry is unavailable')
        }

        const gl = this.gl
        const displayP3 = slot.colorSpace === 'display-p3'
        const program = displayP3 ? this._displayP3Program : this._program
        slot.ready = false
        try {
            gl.bindFramebuffer(gl.FRAMEBUFFER, slot.framebuffer)
            gl.viewport(0, 0, slot.width, slot.height)
            gl.disable(gl.BLEND)
            gl.disable(gl.DEPTH_TEST)
            gl.disable(gl.SCISSOR_TEST)
            gl.disable(gl.CULL_FACE)
            gl.useProgram(program.handle)
            gl.activeTexture(gl.TEXTURE0)
            gl.bindTexture(gl.TEXTURE_2D, source.handle)
            gl.uniform1i(program.textureLocation, 0)
            gl.uniform1i(program.alphaModeLocation, slot.alphaMode)
            // The current program's gamut directive, read frame by frame.
            if (displayP3) gl.uniform1i(program.clampToSrgbLocation, this.backend.gamutOf?.() === 'p3' ? 0 : 1)
            gl.bindVertexArray(this.backend.fullscreenVAO)
            gl.drawArrays(gl.TRIANGLES, 0, FULLSCREEN_TRIANGLE_VERTEX_COUNT)

            gl.bindBuffer(gl.PIXEL_PACK_BUFFER, slot.pbo)
            // Orphan the PBO before packing so Chromium resets any fenced
            // READ-usage shadow state across completed or concurrent queues.
            gl.bufferData(gl.PIXEL_PACK_BUFFER, slot.byteLength, gl.STREAM_READ)
            gl.readPixels(0, 0, slot.width, slot.height, gl.RGBA, gl.UNSIGNED_BYTE, 0)
            slot.fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
            if (!slot.fence) throw new Error('Failed to create WebGL2 frame export fence')
            gl.flush()
            this._resetState()
        } catch (error) {
            try {
                this._deleteFence(slot)
            } catch {
                // Preserve the original GPU operation failure.
            }
            try {
                this._resetState()
            } catch {
                // Preserve the original GPU operation failure.
            }
            throw error
        }
    }

    poll(slot) {
        this._assertUsableSlot(slot)
        if (!slot.fence) throw new Error('WebGL2 frame export slot has no pending fence')
        if (slot.ready) return true

        const gl = this.gl
        let status
        try {
            status = gl.clientWaitSync(slot.fence, 0, 0)
        } catch (error) {
            try {
                this._deleteFence(slot)
            } catch {
                // Preserve the original fence wait failure.
            }
            throw error
        }
        if (status === gl.TIMEOUT_EXPIRED) return false
        if (status === gl.ALREADY_SIGNALED || status === gl.CONDITION_SATISFIED) {
            slot.ready = true
            return true
        }

        try {
            this._deleteFence(slot)
        } catch {
            // Preserve the wait status failure below; fence state is already cleared.
        }
        if (status === gl.WAIT_FAILED) {
            throw new Error('WebGL2 frame export fence wait failed')
        }
        throw new Error(`Unexpected WebGL2 frame export fence status: ${formatValue(status)}`)
    }

    read(slot) {
        this._assertUsableSlot(slot)
        if (!slot.fence || !slot.ready) {
            throw new Error('WebGL2 frame export slot is not ready after a signaled poll')
        }

        const gl = this.gl
        let frame = null
        let readFailed = false
        let cleanupError = NO_ERROR
        try {
            gl.bindBuffer(gl.PIXEL_PACK_BUFFER, slot.pbo)
            gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, slot.data)
            frame = slot.frame
        } catch (error) {
            readFailed = true
            throw error
        } finally {
            try {
                gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
            } catch (error) {
                cleanupError = firstError(cleanupError, error)
            }
            try {
                this._deleteFence(slot)
            } catch (error) {
                cleanupError = firstError(cleanupError, error)
            }
        }
        if (!readFailed && cleanupError !== NO_ERROR) throw cleanupError
        return frame
    }

    destroySlot(slot) {
        if (!slot || slot.destroyed) return
        slot.destroyed = true
        let error = this._destroyResources(slot)
        if (slot.registered) {
            slot.registered = false
            this._slotCount--
        }
        if (this._slotCount === 0) {
            error = firstError(error, this._destroyProgram())
        }
        if (error !== NO_ERROR) throw error
    }

    _assertUsableSlot(slot) {
        if (!slot || slot.destroyed || !slot.registered) {
            throw new Error('WebGL2 frame export slot is not usable')
        }
    }

    _compileShader(type, source) {
        const gl = this.gl
        const shader = gl.createShader(type)
        if (!shader) throw new Error('Failed to create WebGL2 frame export shader')
        try {
            gl.shaderSource(shader, source)
            gl.compileShader(shader)
            if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
                const message = gl.getShaderInfoLog(shader) || 'unknown compile error'
                throw new Error(`Failed to compile WebGL2 frame export shader: ${message}`)
            }
            return shader
        } catch (error) {
            try {
                gl.deleteShader(shader)
            } catch {
                // Preserve the original shader compilation failure.
            }
            throw error
        }
    }

    _ensureProgram() {
        if (this._program) return
        this._program = this._linkProgram(RESOLVE_FRAGMENT_SHADER)
    }

    _ensureDisplayP3Program() {
        if (this._displayP3Program) return
        const program = this._linkProgram(DISPLAY_P3_RESOLVE_FRAGMENT_SHADER)
        try {
            program.clampToSrgbLocation = this.gl.getUniformLocation(program.handle, 'u_clampToSrgb')
        } catch (error) {
            try {
                this.gl.deleteProgram(program.handle)
            } catch {
                // Preserve the original uniform lookup failure.
            }
            throw error
        }
        this._displayP3Program = program
    }

    _linkProgram(fragmentSource) {
        const gl = this.gl
        let vertexShader = null
        let fragmentShader = null
        let handle = null
        let program = null
        let failed = false
        let cleanupError = NO_ERROR
        try {
            vertexShader = this._compileShader(gl.VERTEX_SHADER, DEFAULT_VERTEX_SHADER)
            fragmentShader = this._compileShader(gl.FRAGMENT_SHADER, fragmentSource)
            handle = gl.createProgram()
            if (!handle) throw new Error('Failed to create WebGL2 frame export program')
            gl.attachShader(handle, vertexShader)
            gl.attachShader(handle, fragmentShader)
            gl.bindAttribLocation(handle, 0, 'a_position')
            gl.linkProgram(handle)
            if (!gl.getProgramParameter(handle, gl.LINK_STATUS)) {
                const message = gl.getProgramInfoLog(handle) || 'unknown link error'
                throw new Error(`Failed to link WebGL2 frame export program: ${message}`)
            }
            program = {
                handle,
                textureLocation: gl.getUniformLocation(handle, 'u_texture'),
                alphaModeLocation: gl.getUniformLocation(handle, 'u_alphaMode')
            }
        } catch (error) {
            failed = true
            try {
                deleteIfPresent(gl, 'deleteProgram', handle)
            } catch {
                // Preserve the original link failure.
            }
            throw error
        } finally {
            try {
                deleteIfPresent(gl, 'deleteShader', vertexShader)
            } catch (error) {
                cleanupError = firstError(cleanupError, error)
            }
            try {
                deleteIfPresent(gl, 'deleteShader', fragmentShader)
            } catch (error) {
                cleanupError = firstError(cleanupError, error)
            }
        }
        if (!failed && cleanupError !== NO_ERROR) {
            try {
                deleteIfPresent(gl, 'deleteProgram', handle)
            } catch {
                // Preserve the shader cleanup failure.
            }
            throw cleanupError
        }
        return program
    }

    _resetState() {
        const gl = this.gl
        let error = NO_ERROR
        for (const step of [
            () => gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null),
            () => gl.bindVertexArray(null),
            () => gl.bindTexture(gl.TEXTURE_2D, null),
            () => gl.useProgram(null),
            () => gl.bindFramebuffer(gl.FRAMEBUFFER, null)
        ]) {
            try {
                step()
            } catch (stepError) {
                error = firstError(error, stepError)
            }
        }
        if (error !== NO_ERROR) throw error
    }

    _deleteFence(slot) {
        const fence = slot.fence
        slot.fence = null
        slot.ready = false
        if (fence) {
            this.gl.deleteSync(fence)
        }
    }

    _destroyResources(slot) {
        const pbo = slot.pbo
        const framebuffer = slot.framebuffer
        const texture = slot.texture
        slot.pbo = null
        slot.framebuffer = null
        slot.texture = null
        let error = NO_ERROR
        try {
            this._deleteFence(slot)
        } catch (fenceError) {
            error = firstError(error, fenceError)
        }
        try {
            deleteIfPresent(this.gl, 'deleteBuffer', pbo)
        } catch (bufferError) {
            error = firstError(error, bufferError)
        }
        try {
            deleteIfPresent(this.gl, 'deleteFramebuffer', framebuffer)
        } catch (framebufferError) {
            error = firstError(error, framebufferError)
        }
        try {
            deleteIfPresent(this.gl, 'deleteTexture', texture)
        } catch (textureError) {
            error = firstError(error, textureError)
        }
        return error
    }

    _destroyProgram() {
        const program = this._program
        const displayP3Program = this._displayP3Program
        this._program = null
        this._displayP3Program = null
        let error = NO_ERROR
        for (const entry of [program, displayP3Program]) {
            if (!entry) continue
            try {
                this.gl.deleteProgram(entry.handle)
            } catch (programError) {
                error = firstError(error, programError)
            }
        }
        return error
    }
}
