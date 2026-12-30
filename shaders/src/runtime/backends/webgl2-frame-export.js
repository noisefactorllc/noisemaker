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

// HALF_FLOAT is not a portable readPixels type. Pack two binary16 pixels
// into a renderable RGBA32UI texel and read the words directly into the PBO.
// Pair across row boundaries for odd widths so all padding follows the image.
const FLOAT_RESOLVE_FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp int;

uniform highp sampler2D u_texture;
uniform int u_alphaMode;
uniform bool u_displayP3;
uniform bool u_clampToSrgb;
out highp uvec4 packedPixels;
${EXPORT_DISPLAY_P3_GLSL}
uvec2 resolvePixel(int index, ivec2 size) {
    if (index >= size.x * size.y) return uvec2(0u);
    ivec2 coord = ivec2(index % size.x, size.y - 1 - index / size.x);
    vec4 color = texelFetch(u_texture, coord, 0);
    float a = clamp(color.a, 0.0, 1.0);
    vec3 rgb = color.rgb;
    if (u_displayP3) {
        if (u_clampToSrgb) rgb = clamp(rgb, 0.0, 1.0);
        rgb = nmExtendedP3(rgb, a, u_alphaMode == 0);
    } else if (u_alphaMode == 0 && a > 0.0) {
        rgb /= a;
    }
    rgb = clamp(rgb, -65504.0, 65504.0);
    return uvec2(packHalf2x16(rgb.rg), packHalf2x16(vec2(rgb.b, u_alphaMode == 1 ? 1.0 : a)));
}

void main() {
    ivec2 size = textureSize(u_texture, 0);
    int stride = (size.x + 1) / 2;
    int first = 2 * (int(gl_FragCoord.y) * stride + int(gl_FragCoord.x));
    packedPixels = uvec4(resolvePixel(first, size), resolvePixel(first + 1, size));
}
`

function ownProp(obj, key) {
    return Object.hasOwn(obj, key) ? obj[key] : undefined
}

function validateDescriptor(descriptor) {
    if (!descriptor || typeof descriptor !== 'object' || Array.isArray(descriptor)) {
        throw new TypeError('Frame export descriptor must be an object')
    }
    const width = ownProp(descriptor, 'width')
    const height = ownProp(descriptor, 'height')
    const format = ownProp(descriptor, 'format')
    const colorSpace = ownProp(descriptor, 'colorSpace')
    const alphaMode = ownProp(descriptor, 'alphaMode')
    const fps = ownProp(descriptor, 'fps')
    if (!Number.isSafeInteger(width) || width <= 0) {
        throw new RangeError('Frame export width must be a positive integer')
    }
    if (!Number.isSafeInteger(height) || height <= 0) {
        throw new RangeError('Frame export height must be a positive integer')
    }
    if (format !== 'rgba8unorm' && format !== 'rgba16float') {
        throw new TypeError("WebGL2 frame export format must be 'rgba8unorm' or 'rgba16float'")
    }
    if (colorSpace !== 'srgb' && colorSpace !== 'display-p3') {
        throw new TypeError("WebGL2 frame export colorSpace must be 'srgb' or 'display-p3'")
    }
    if (typeof alphaMode !== 'string' || !Object.hasOwn(ALPHA_MODE, alphaMode)) {
        throw new TypeError("WebGL2 frame export alphaMode must be 'opaque', 'straight', or 'premultiplied'")
    }
    if (!Number.isFinite(fps) || fps <= 0) {
        throw new RangeError('Frame export fps must be finite and positive')
    }

    const half = format === 'rgba16float'
    const readWidth = half ? Math.ceil(width / 2) : width
    const byteLength = readWidth * height * (half ? 16 : 4)
    if (!Number.isSafeInteger(byteLength)) {
        throw new RangeError('Frame export dimensions are too large')
    }
    return { width, height, format, colorSpace, alphaMode, half, readWidth, byteLength, rowStride: width * (half ? 8 : 4) }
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
        const gl = backend?.gl
        if (!gl || !(backend.textures instanceof Map)) {
            throw new TypeError('WebGL2 frame export requires a backend with gl and textures')
        }
        this.backend = backend
        this.gl = gl
        this._program = null
        this._displayP3Program = null
        this._floatProgram = null
        this._registeredSlots = new WeakSet()
        this._slotCount = 0
    }

    createSlot(index, descriptor) {
        const { width, height, format, colorSpace, alphaMode, half, readWidth, byteLength, rowStride } = validateDescriptor(descriptor)
        if (Math.max(width, height) > this.backend.capabilities?.maxTextureSize) {
            throw new RangeError('Frame export source exceeds maxTextureSize')
        }
        const gl = this.gl
        const slot = {
            index,
            width,
            height,
            byteLength,
            half,
            readWidth,
            colorSpace,
            alphaMode: ALPHA_MODE[alphaMode],
            texture: null,
            framebuffer: null,
            pbo: null,
            fence: null,
            ready: false,
            destroyed: false,
            registered: false,
            data: new Uint8Array(rowStride * height),
            frame: null
        }
        slot.frame = {
            width,
            height,
            rowStride,
            data: slot.data,
            colorSpace
        }

        if (half) slot.frame.format = format

        let failed = false
        try {
            if (half) this._floatProgram ??= this._linkProgram(FLOAT_RESOLVE_FRAGMENT_SHADER)
            else if (slot.colorSpace === 'display-p3') this._ensureDisplayP3Program()
            else this._ensureProgram()

            slot.texture = gl.createTexture()
            if (!slot.texture) throw new Error('Failed to create WebGL2 frame export resolve texture')
            gl.bindTexture(gl.TEXTURE_2D, slot.texture)
            gl.texImage2D(
                gl.TEXTURE_2D,
                0,
                half ? gl.RGBA32UI : gl.RGBA8,
                readWidth,
                slot.height,
                0,
                half ? gl.RGBA_INTEGER : gl.RGBA,
                half ? gl.UNSIGNED_INT : gl.UNSIGNED_BYTE,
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

            this._registeredSlots.add(slot)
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
        const handle = source && ownProp(source, 'handle')
        if (!handle) {
            throw new Error(`WebGL2 frame export texture ${formatValue(textureId)} not found`)
        }
        if (ownProp(source, 'cube') || ownProp(source, 'is3D')) {
            throw new TypeError('Frame export requires a 2D texture')
        }
        const sourceWidth = ownProp(source, 'width')
        const sourceHeight = ownProp(source, 'height')
        const { width, height } = slot
        if (sourceWidth !== width || sourceHeight !== height) {
            throw new Error(
                `WebGL2 frame export source extent ${formatValue(sourceWidth)}x${formatValue(sourceHeight)} ` +
                `does not match configured extent ${width}x${height}`
            )
        }
        const fullscreenVAO = this.backend.fullscreenVAO
        if (!fullscreenVAO) {
            throw new Error('WebGL2 frame export fullscreen geometry is unavailable')
        }

        const gl = this.gl
        const { half, readWidth } = slot
        const displayP3 = slot.colorSpace === 'display-p3'
        const program = half ? this._floatProgram : displayP3 ? this._displayP3Program : this._program
        slot.ready = false
        try {
            gl.bindFramebuffer(gl.FRAMEBUFFER, slot.framebuffer)
            gl.viewport(0, 0, readWidth, height)
            gl.disable(gl.BLEND)
            gl.disable(gl.DEPTH_TEST)
            gl.disable(gl.SCISSOR_TEST)
            gl.disable(gl.CULL_FACE)
            gl.useProgram(program.handle)
            gl.activeTexture(gl.TEXTURE0)
            gl.bindTexture(gl.TEXTURE_2D, handle)
            gl.uniform1i(program.textureLocation, 0)
            gl.uniform1i(program.alphaModeLocation, slot.alphaMode)
            if (half) gl.uniform1i(program.displayP3Location, displayP3 ? 1 : 0)
            // The current program's gamut directive, read frame by frame.
            if (displayP3) gl.uniform1i(program.clampToSrgbLocation, this.backend.gamutOf?.() === 'p3' ? 0 : 1)
            gl.bindVertexArray(fullscreenVAO)
            gl.drawArrays(gl.TRIANGLES, 0, FULLSCREEN_TRIANGLE_VERTEX_COUNT)

            gl.bindBuffer(gl.PIXEL_PACK_BUFFER, slot.pbo)
            // Orphan the PBO before packing so Chromium resets any fenced
            // READ-usage shadow state across completed or concurrent queues.
            gl.bufferData(gl.PIXEL_PACK_BUFFER, slot.byteLength, gl.STREAM_READ)
            if (half) gl.readPixels(0, 0, readWidth, height, gl.RGBA_INTEGER, gl.UNSIGNED_INT, 0)
            else gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, 0)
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
        this._assertUsableSlot(slot)
        slot.destroyed = true
        let error = this._destroyResources(slot)
        this._registeredSlots.delete(slot)
        slot.registered = false
        this._slotCount--
        if (this._slotCount === 0) {
            error = firstError(error, this._destroyProgram())
        }
        if (error !== NO_ERROR) throw error
    }

    _assertUsableSlot(slot) {
        if (!this._registeredSlots.has(slot) || slot.destroyed) {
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
        this._displayP3Program = this._linkProgram(DISPLAY_P3_RESOLVE_FRAGMENT_SHADER)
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
            if (fragmentSource === FLOAT_RESOLVE_FRAGMENT_SHADER) {
                program.displayP3Location = gl.getUniformLocation(handle, 'u_displayP3')
            }
            if (fragmentSource !== RESOLVE_FRAGMENT_SHADER) {
                program.clampToSrgbLocation = gl.getUniformLocation(handle, 'u_clampToSrgb')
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
        const floatProgram = this._floatProgram
        this._program = null
        this._displayP3Program = null
        this._floatProgram = null
        let error = NO_ERROR
        for (const entry of [program, displayP3Program, floatProgram]) {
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
