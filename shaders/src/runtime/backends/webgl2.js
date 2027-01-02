/**
 * WebGL 2 Backend Implementation
 */

import { Backend } from '../backend.js'
import { FrameExportQueue } from '../frame-export.js'
import {
    DEFAULT_VERTEX_SHADER,
    FULLSCREEN_TRIANGLE_POSITIONS,
    FULLSCREEN_TRIANGLE_VERTEX_COUNT
} from '../default-shaders.js'
import { injectVertexClipGLSL } from '../../scene/camera-contract.js'
import { WebGL2FrameExportAdapter } from './webgl2-frame-export.js'
import { DISPLAY_P3, SRGB, configureWebGL2Canvas, gamutQuery, refuseScreenOutput } from '../color-output.js'
import { DISPLAY_P3_GLSL, MEDIA_DISPLAY_P3_GLSL, decodesInDisplayP3, decodePhotoRgba8, isCanvasSource, rgba8UploadBytes } from '../display-p3-conversion.js'
import { isLegacy1xEdition } from '../shaders-pragma.js'

import { DIAGNOSTIC_CODES, DiagnosticCollector, ShaderDiagnostic, parseGLSLInfoLog, validateDefineEntry } from './diagnostics.js'

// How many frames after a program compile or render-target (re)allocation
// keep per-pass gl.getError() checks enabled. gl.getError() forces a
// synchronous CPU/GPU round trip, so calling it per pass on every frame turns
// GPU load into main-thread stalls (hundreds of ms of event-loop lag under
// heavy shaders). Real GL errors surface on the first frames after new GLSL
// or new allocations hit the driver, so checking is armed only for a short
// window after each compile/allocation and skipped in steady state.
const GL_ERROR_CHECK_FRAMES = 3

// Cumulative RGBA8 upload bytes permitted outside a beginFrame/endFrame pair
// before forcing a synchronous GPU drain. Without a presenting frame, ANGLE
// Metal retains staging buffers for queued texImage2D uploads until the command
// buffer is submitted and retired; flushing every off-frame upload and draining
// past this budget bounds GPU-process memory for any direct caller.
const OFF_FRAME_UPLOAD_DRAIN_BYTES = 64 * 1024 * 1024

// Bounded idle cache of linked WebGL2 programs keyed by compiled shader source
// and uniform layout. Reusing programs across graph swaps avoids repeated GLSL
// compile/link/delete churn (which also retains per-compile private RSS under
// ANGLE/SwiftShader) while keeping this.programs strictly scoped to the active
// graph.
const MAX_CACHED_PROGRAMS = 32
const MAX_ARRAY_LENGTH = 0xffffffff
const MAP_CLEAR = Map.prototype.clear
const MAP_DELETE = Map.prototype.delete
const MAP_ENTRIES = Map.prototype.entries
const MAP_GET = Map.prototype.get
const MAP_HAS = Map.prototype.has
const MAP_KEYS = Map.prototype.keys
const MAP_SET = Map.prototype.set
const MAP_SIZE = Object.getOwnPropertyDescriptor(Map.prototype, 'size').get
const MAP_VALUES = Map.prototype.values
const SET_ADD = Set.prototype.add
const SET_CLEAR = Set.prototype.clear
const SET_DELETE = Set.prototype.delete
const SET_HAS = Set.prototype.has
const SET_SIZE = Object.getOwnPropertyDescriptor(Set.prototype, 'size').get
const SET_VALUES = Set.prototype.values
const TYPED_ARRAY_PROTO = Object.getPrototypeOf(Int8Array.prototype)
const typedArrayTag = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, Symbol.toStringTag).get
const typedArrayLength = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'length').get
const typedArrayByteLength = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'byteLength').get
const typedArrayBuffer = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'buffer').get
const typedArrayAt = TYPED_ARRAY_PROTO.at
const arrayBufferDetached = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'detached')?.get ?? null

function isPlainObject(value) {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function ownProp(obj, key) {
    return isPlainObject(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function safeArrayLength(arr) {
    if (!Array.isArray(arr)) return 0
    const len = arr.length
    return Number.isSafeInteger(len) && len >= 0 && len <= MAX_ARRAY_LENGTH ? len : 0
}

function appendOwnArrayItem(arr, value) {
    Object.defineProperty(arr, arr.length, {
        __proto__: null,
        value,
        writable: true,
        enumerable: true,
        configurable: true
    })
}

function* ownItems(items) {
    if (!Array.isArray(items)) {
        yield* items
        return
    }
    const length = safeArrayLength(items)
    for (let i = 0; i < length; i++) {
        if (Object.hasOwn(items, i)) yield items[i]
    }
}

function mapKeys(map) {
    return Object.hasOwn(map, 'keys') ? map.keys() : MAP_KEYS.call(map)
}

function attachmentSet(ids) {
    const result = new Set()
    const items = ids instanceof Set ? SET_VALUES.call(ids) : ownItems(ids)
    for (const id of items) SET_ADD.call(result, id)
    return result
}

function firstOutput(outputs) {
    const color = outputs?.color
    if (color) return color
    const values = Object.values(outputs || {})
    return values.length ? values[0] : undefined
}

function arrayHasString(arr, target) {
    const len = safeArrayLength(arr)
    for (let i = 0; i < len; i++) {
        if (Object.hasOwn(arr, i) && arr[i] === target) return true
    }
    return false
}

function isDetachedBuffer(buf) {
    if (!arrayBufferDetached) return false
    try {
        return arrayBufferDetached.call(buf) === true
    } catch {
        return false
    }
}

function numericViewLength(value) {
    if (!ArrayBuffer.isView(value)) return -1
    let tag
    try {
        tag = typedArrayTag.call(value)
    } catch {
        return -1
    }
    if (!tag || tag === 'BigInt64Array' || tag === 'BigUint64Array') return -1
    try {
        const buf = typedArrayBuffer.call(value)
        if (isDetachedBuffer(buf)) return -1
        const byteLength = typedArrayByteLength.call(value)
        if (!Number.isSafeInteger(byteLength) || byteLength < 0) return -1
        const len = typedArrayLength.call(value)
        return Number.isSafeInteger(len) && len >= 0 ? len : -1
    } catch {
        return -1
    }
}

function isLiveFloat32View(value) {
    if (!ArrayBuffer.isView(value)) return false
    try {
        if (typedArrayTag.call(value) !== 'Float32Array') return false
        const buf = typedArrayBuffer.call(value)
        if (isDetachedBuffer(buf)) return false
        const byteLength = typedArrayByteLength.call(value)
        return Number.isSafeInteger(byteLength) && byteLength >= 0
    } catch {
        return false
    }
}

function safeScalarNumber(value) {
    if (typeof value === 'number') return value
    if (typeof value === 'boolean') return value ? 1 : 0
    try {
        return Number(value)
    } catch {
        return NaN
    }
}

/**
 * Full mip chain length for a 2D texture dimension pair.
 * @param {number} width
 * @param {number} height
 * @returns {number} level count (>= 1)
 */
function mipLevelCount(width, height) {
    const maxDim = Math.max(1, Math.floor(width), Math.floor(height))
    return Math.max(1, Math.floor(Math.log2(maxDim)) + 1)
}

/**
 * Size (>= 1) of one mip level for a dimension.
 * @param {number} dim - Level-0 dimension
 * @param {number} level
 * @returns {number}
 */
function mipLevelSize(dim, level) {
    return Math.max(1, Math.floor(dim / Math.pow(2, level)))
}

function safeFormatString(value) {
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

/**
 * Remove the active GLSL `#version` preprocessor directive without altering
 * `//` or `/* ... *\/` comments. Handles horizontal whitespace or inline
 * block comments between `#` and `version`, as well as leading comments
 * before `#version` on the same line.
 * @param {string} source
 * @returns {string}
 */
function stripGlslVersionDirective(source) {
    const len = source.length
    let i = 0
    let lineStart = true
    let lineWsStart = 0
    let onlyWsOnLine = true

    while (i < len) {
        const ch = source[i]

        if (ch === '\n' || ch === '\r') {
            i++
            lineStart = true
            onlyWsOnLine = true
            lineWsStart = i
            continue
        }

        if (ch === ' ' || ch === '\t' || ch === '\f' || ch === '\v') {
            i++
            continue
        }

        if (ch === '/' && i + 1 < len) {
            const next = source[i + 1]
            if (next === '/') {
                i += 2
                while (i < len && source[i] !== '\n' && source[i] !== '\r') {
                    i++
                }
                onlyWsOnLine = false
                continue
            }
            if (next === '*') {
                const close = source.indexOf('*/', i + 2)
                if (close === -1) {
                    return source
                }
                i = close + 2
                onlyWsOnLine = false
                continue
            }
        }

        if (lineStart && ch === '#') {
            const dirStart = onlyWsOnLine ? lineWsStart : i
            let j = i + 1
            let unterminated = false
            while (j < len) {
                const c = source[j]
                if (c === ' ' || c === '\t' || c === '\f' || c === '\v') {
                    j++
                    continue
                }
                if (c === '/' && j + 1 < len && source[j + 1] === '*') {
                    const close = source.indexOf('*/', j + 2)
                    if (close === -1) {
                        unterminated = true
                        break
                    }
                    j = close + 2
                    continue
                }
                break
            }

            if (unterminated) {
                return source
            }

            if (
                source.startsWith('version', j)
                && (j + 7 === len || !/[A-Za-z0-9_]/.test(source[j + 7]))
            ) {
                let k = j + 7
                let directiveEnd = k
                while (k < len) {
                    const c = source[k]
                    if (c === '\n' || c === '\r') {
                        break
                    }
                    if (c === ' ' || c === '\t' || c === '\f' || c === '\v') {
                        k++
                        continue
                    }
                    if (c === '/' && k + 1 < len && source[k + 1] === '/') {
                        break
                    }
                    if (c === '/' && k + 1 < len && source[k + 1] === '*') {
                        const close = source.indexOf('*/', k + 2)
                        if (close === -1 || /[\r\n]/.test(source.slice(k + 2, close))) {
                            break
                        }
                        k = close + 2
                        continue
                    }
                    k++
                    directiveEnd = k
                }
                return source.slice(0, dirStart) + source.slice(directiveEnd)
            }
        }

        lineStart = false
        onlyWsOnLine = false
        i++
    }

    return source
}

// A renderer can replace its backend while retaining the same canvas.
// All pending links must finish before any owner can lose that context.
const linkQueues = new WeakMap()

// On ANGLE, deleting a program during a link can block every context on
// the GPU process. Keep only the handles and their original context alive.
function retireLinks(gl, status, queue) {
    const { links } = queue
    if (gl.isContextLost?.()) {
        SET_CLEAR.call(links)
        queue.lose = null
        return
    }
    for (const entry of SET_VALUES.call(links)) {
        const done = gl.getProgramParameter(entry.program, status)
        if (done === false) continue
        SET_DELETE.call(links, entry)
        if (done === null) {
            // Invalid handles after restoration. Never lose the new context.
            queue.lose = null
            continue
        }
        gl.deleteShader(entry.fragShader)
        gl.deleteShader(entry.vertShader)
        gl.deleteProgram(entry.program)
    }
    if (SET_SIZE.call(links)) setTimeout(retireLinks, 100, gl, status, queue)
    else if (queue.lose) {
        queue.lose.loseContext()
        queue.lose = null
    }
}

export class WebGL2Backend extends Backend {
    /**
     * @param {WebGL2RenderingContext} context
     * @param {HTMLCanvasElement} [canvas]
     * @param {object} [options]
     * @param {'srgb'|'display-p3'} [options.colorOutput='srgb'] - The space the drawing buffer is in (configureWebGL2Canvas)
     * @param {{requested: string, env?: object}} [options.colorRequest] - The host's request, which a display change applies again
     */
    constructor(context, canvas, options = {}) {
        if (!context || typeof context !== 'object' || Array.isArray(context)) {
            throw new TypeError('WebGL2Backend requires a WebGL2 rendering context')
        }
        const opts = (options && typeof options === 'object' && !Array.isArray(options)) ? options : {}
        const rawColorOutput = Object.hasOwn(opts, 'colorOutput') ? opts.colorOutput : undefined
        const colorOutput = rawColorOutput === undefined ? SRGB : rawColorOutput
        const rawColorRequest = Object.hasOwn(opts, 'colorRequest') ? opts.colorRequest : undefined
        const colorRequest = rawColorRequest === undefined ? null : rawColorRequest
        super(context)
        this.gl = context
        this.canvas = canvas || context.canvas || null
        this.isContextLost = false
        this.colorOutput = colorOutput === DISPLAY_P3 ? DISPLAY_P3 : SRGB
        // The row order readPixels() returns: row 0 is the image top, on both
        // backends. A harness reads this to know that no row needs turning over.
        this.readbackOrder = 'top-down'

        // A display-p3 request follows the display: when the window moves to a
        // display of another gamut, the drawing buffer is set again at the
        // next frame.
        this._colorRequest = colorRequest
        this._colorOutputStale = false
        this._gamutQuery = colorRequest?.requested === DISPLAY_P3 ? gamutQuery(colorRequest.env) : null
        if (this._gamutQuery?.addEventListener) {
            this._onGamutChange = () => { this._colorOutputStale = true }
            this._gamutQuery.addEventListener('change', this._onGamutChange)
        }
        this.fbos = new Map() // texture_id -> framebuffer
        this.mrtAttachments = new Map() // mrt_fbo_id -> Set<texture_id>
        this.depthBuffers = new Map() // fbo -> depth renderbuffer (for mesh rendering)
        this._keepsTargets = false // Within executePasses()
        this._keptFramebuffer = null // The framebuffer that the pass before left bound
        this.fullscreenVAO = null
        this.fullscreenVBO = null
        this.defaultTexture = null
        this.presentProgram = null
        this._linkBatches = new Set()
        this._retiring = linkQueues.get(context) ?? { links: new Set(), lose: null }
        this._retiring.lose = null
        linkQueues.set(context, this._retiring)
        this._builtPrograms = new Set()
        this._warmVariants = new WeakMap()
        this._programCache = new Map() // compiledProgram -> cacheKey (LRU order)
        this.maxTextureUnits = 16
        // Frames remaining with per-pass GL error checking armed (see
        // GL_ERROR_CHECK_FRAMES). Re-armed by compileProgram() and
        // createTexture(), decremented once per frame in endFrame().
        this.glErrorCheckFrames = 0
        // Per-frame snapshot of the armed state, latched in beginFrame() so
        // executePass() and present() agree within a frame — present() runs
        // after endFrame()'s decrement in Pipeline.render(), and reading the
        // live counter there would silently skip the last armed frame.
        this._glCheckThisFrame = false
        this._inFrame = false
        this._offFrameUploadBytes = 0
        // Queryable structured diagnostics for the historically-silent
        // unknown-format fallback; thrown failures use the
        // ShaderDiagnostic union directly.
        this.diagnostics = new DiagnosticCollector()
        this._warnedFormatFallbacks = new Set()

        // Pre-allocated typed arrays for uniform setting (avoids per-frame allocations)
        this._vec2Buf = new Float32Array(2)
        this._vec3Buf = new Float32Array(3)
        this._vec4Buf = new Float32Array(4)
        this._mergedUniforms = Object.create(null)
        this._mergedUniformKeys = []
        this._packedUniformBuffer = new ArrayBuffer(512)
        this._packedUniformView = new DataView(this._packedUniformBuffer)
        this._packedUniformBytes = new Uint8Array(this._packedUniformBuffer)
    }

    createFrameExportQueue(options = {}) {
        return new FrameExportQueue(new WebGL2FrameExportAdapter(this), options)
    }

    /**
     * Detect if running on a mobile device.
     * Uses user agent and touch capability as heuristics.
     * @returns {boolean}
     */
    static detectMobile() {
        if (typeof navigator === 'undefined') return false
        const ua = navigator.userAgent || ''
        // Check for mobile user agents
        if (/iPhone|iPad|iPod|Android|webOS|BlackBerry|IEMobile|Opera Mini/i.test(ua)) {
            return true
        }
        // Also check for touch-primary devices with small screens
        if (typeof window !== 'undefined' && 'ontouchstart' in window) {
            // Touch device with screen width suggesting mobile/tablet
            return window.screen.width <= 1024
        }
        return false
    }

    /**
     * Parse a texture ID to extract the global surface name.
     * Supports both "global_name" and "globalName" patterns.
     * Returns null if not a global, otherwise returns the surface name.
     */
    parseGlobalName(texId) {
        if (typeof texId !== 'string') return null

        // Pattern 1: "global_name" (underscore separator)
        if (texId.startsWith('global_')) {
            return texId.replace('global_', '')
        }

        // Pattern 2: "globalName" (camelCase)
        if (texId.startsWith('global') && texId.length > 6) {
            const suffix = texId.slice(6)
            // Check it's actually camelCase (next char is uppercase or digit)
            if (/^[A-Z0-9]/.test(suffix)) {
                // Convert to surface name: "FlowState" → "flowState"
                return suffix.charAt(0).toLowerCase() + suffix.slice(1)
            }
        }

        return null
    }

    async init() {
        const gl = this.gl

        // Detect mobile device
        const isMobile = WebGL2Backend.detectMobile()

        // Enable and track extensions for floating point textures
        const colorBufferFloat = !!gl.getExtension('EXT_color_buffer_float')
        const floatLinear = !!gl.getExtension('OES_texture_float_linear')
        const floatBlend = !!gl.getExtension('EXT_float_blend')
        this._parallelCompile = gl.getExtension('KHR_parallel_shader_compile')

        if (!colorBufferFloat) {
            console.warn('[WebGL2] EXT_color_buffer_float not supported - float texture rendering may fail')
        }
        if (!floatLinear) {
            console.warn('[WebGL2] OES_texture_float_linear not supported - use texelFetch for float textures')
        }
        if (!floatBlend) {
            console.warn('[WebGL2] EXT_float_blend not supported - blending on float textures may fail')
        }

        // Query hardware limits
        this.maxTextureUnits = gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS)
        const maxDrawBuffers = gl.getParameter(gl.MAX_DRAW_BUFFERS)
        const maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE)

        // Measure the MRT color-attachment byte budget. Apple GPUs enforce
        // Metal's 32-bytes-per-sample rule on WebGL2 framebuffers (anything
        // past it is FRAMEBUFFER_UNSUPPORTED); desktop GL allows 64+. The
        // pipeline demotes over-budget MRT attachment formats against this.
        const maxColorBytesPerSample = colorBufferFloat
            ? this.probeColorBytesPerSample()
            : undefined

        // Populate capabilities for graceful degradation
        this.capabilities = {
            isMobile,
            floatBlend,
            floatLinear,
            colorBufferFloat,
            maxDrawBuffers,
            maxTextureSize,
            maxColorBytesPerSample,
            // Cap particle state texture size on mobile to prevent OOM
            // 512x512 = 262k particles, uses ~48MB for state textures
            maxStateSize: isMobile ? 512 : 2048
        }

        // Create full-screen quad VAO and base GL resources atomically.
        const prevFullscreenVAO = this.fullscreenVAO
        const prevFullscreenVBO = this.fullscreenVBO
        const prevEmptyVAO = this.emptyVAO
        const prevPresentProgram = this.presentProgram
        const prevDefaultTexture = this.defaultTexture
        let createdFullscreenVAO = null
        let createdFullscreenVBO = null
        let createdEmptyVAO = null
        let createdPresentProgram = null
        let createdDefaultTexture = null
        try {
            const { vao, buffer } = this._buildFullscreenVAO()
            createdFullscreenVAO = vao
            createdFullscreenVBO = buffer

            createdEmptyVAO = gl.createVertexArray()
            if (createdEmptyVAO === null) {
                throw new Error('Failed to create empty vertex array')
            }

            createdPresentProgram = this.createPresentProgram()
            createdDefaultTexture = this.createDefaultTexture()
        } catch (error) {
            if (createdDefaultTexture) {
                try {
                    gl.deleteTexture(createdDefaultTexture)
                } catch {
                    // Preserve original init error.
                }
            }
            if (createdPresentProgram?.handle) {
                try {
                    gl.deleteProgram(createdPresentProgram.handle)
                } catch {
                    // Preserve original init error.
                }
            }
            if (createdEmptyVAO) {
                try {
                    gl.deleteVertexArray(createdEmptyVAO)
                } catch {
                    // Preserve original init error.
                }
            }
            if (createdFullscreenVAO) {
                try {
                    gl.deleteVertexArray(createdFullscreenVAO)
                } catch {
                    // Preserve original init error.
                }
            }
            if (createdFullscreenVBO) {
                try {
                    gl.deleteBuffer(createdFullscreenVBO)
                } catch {
                    // Preserve original init error.
                }
            }
            throw error
        }

        if (prevFullscreenVAO && prevFullscreenVAO !== createdFullscreenVAO) {
            gl.deleteVertexArray(prevFullscreenVAO)
        }
        if (prevFullscreenVBO && prevFullscreenVBO !== createdFullscreenVBO) {
            gl.deleteBuffer(prevFullscreenVBO)
        }
        if (prevEmptyVAO && prevEmptyVAO !== createdEmptyVAO) {
            gl.deleteVertexArray(prevEmptyVAO)
        }
        if (prevPresentProgram?.handle && prevPresentProgram !== createdPresentProgram) {
            gl.deleteProgram(prevPresentProgram.handle)
        }
        if (prevDefaultTexture && prevDefaultTexture !== createdDefaultTexture) {
            gl.deleteTexture(prevDefaultTexture)
        }

        this.fullscreenVAO = createdFullscreenVAO
        this.fullscreenVBO = createdFullscreenVBO
        this.emptyVAO = createdEmptyVAO
        this.presentProgram = createdPresentProgram
        this.defaultTexture = createdDefaultTexture
        if (MAP_SIZE.call(this._programCache) > 0) {
            for (const program of ownItems(Array.from(ownItems(mapKeys(this._programCache))))) {
                this.releaseProgram(program)
            }
            MAP_CLEAR.call(this._programCache)
        }

        return Promise.resolve()
    }

    /**
     * Empirically measure the color-attachment byte budget by binding tiny
     * MRT framebuffers from the largest known budget down and returning the
     * first combination the driver reports complete. Returns 16 when even
     * the 32-byte combination is unsupported.
     * @returns {number} Usable color-attachment bytes per sample
     */
    probeColorBytesPerSample() {
        const gl = this.gl
        const combos = [
            [64, ['rgba32f', 'rgba32f', 'rgba32f', 'rgba32f']],
            [48, ['rgba32f', 'rgba32f', 'rgba32f']],
            [40, ['rgba32f', 'rgba32f', 'rgba16f']],
            [32, ['rgba32f', 'rgba16f', 'rgba16f']]
        ]
        const maxDrawBuffers = gl.getParameter(gl.MAX_DRAW_BUFFERS)
        let budget = 16
        const fbo = gl.createFramebuffer()
        if (fbo === null) {
            throw new Error('Failed to create probe framebuffer')
        }
        try {
            gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
            for (const { 0: bytes, 1: formats } of ownItems(combos)) {
                if (formats.length > maxDrawBuffers) continue
                const textures = []
                const buffers = []
                let complete = false
                try {
                    for (let i = 0; i < formats.length; i++) {
                        const texture = gl.createTexture()
                        if (texture === null) {
                            throw new Error(`Failed to create probe texture for ${formats[i]}`)
                        }
                        appendOwnArrayItem(textures, texture)
                        gl.bindTexture(gl.TEXTURE_2D, texture)
                        const glFormat = this.resolveFormat(formats[i])
                        gl.texImage2D(gl.TEXTURE_2D, 0, glFormat.internalFormat, 2, 2, 0, glFormat.format, glFormat.type, null)
                        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, texture, 0)
                        appendOwnArrayItem(buffers, gl.COLOR_ATTACHMENT0 + i)
                    }
                    gl.drawBuffers(buffers)
                    complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE
                } finally {
                    for (let i = 0; i < textures.length; i++) {
                        try {
                            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, null, 0)
                        } catch {
                            // Preserve any active probe error.
                        }
                    }
                    try {
                        gl.bindTexture(gl.TEXTURE_2D, null)
                    } catch {
                        // Preserve any active probe error.
                    }
                    for (const texture of ownItems(textures)) {
                        try {
                            gl.deleteTexture(texture)
                        } catch {
                            // Preserve any active probe error.
                        }
                    }
                }
                if (complete) {
                    budget = bytes
                    break
                }
            }
        } finally {
            try {
                gl.bindFramebuffer(gl.FRAMEBUFFER, null)
            } catch {
                // Preserve any active probe error.
            }
            if (fbo) {
                try {
                    gl.deleteFramebuffer(fbo)
                } catch {
                    // Preserve any active probe error.
                }
            }
            // Drain any error state the probe raised so the deferred GL error
            // check window doesn't attribute it to real passes.
            try {
                while (gl.getError() !== gl.NO_ERROR) { /* drain */ }
            } catch {
                // Preserve any active probe error.
            }
        }
        return budget
    }

    createDefaultTexture() {
        const gl = this.gl
        const texture = gl.createTexture()
        if (texture === null) {
            throw new Error('Failed to create default texture')
        }
        try {
            gl.bindTexture(gl.TEXTURE_2D, texture)
            // 1x1 transparent black texture
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]))
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
            return texture
        } catch (error) {
            if (texture) {
                try {
                    gl.deleteTexture(texture)
                } catch {
                    // Preserve original default texture error.
                }
            }
            throw error
        } finally {
            try {
                gl.bindTexture(gl.TEXTURE_2D, null)
            } catch {
                // Preserve any active default texture error.
            }
        }
    }

    createPresentProgram() {
        const fs = `#version 300 es
        precision highp float;
        in vec2 v_texCoord;
        uniform sampler2D u_texture;
        out vec4 fragColor;
        void main() {
            fragColor = texture(u_texture, v_texCoord);
        }`
        return this._linkPresentProgram(fs)
    }

    /**
     * The present program of the display-p3 path: the same sampling, through
     * the present conversion (display-p3-conversion.js). Made the first time a
     * Display P3 canvas is presented.
     * @param {object} [options]
     * @param {boolean} [options.unclamped=false] - Skip the sRGB clamp, for a program that declares `gamut p3`
     */
    createDisplayP3PresentProgram(options) {
        const opts = options && typeof options === 'object' && !Array.isArray(options) ? options : {}
        const unclamped = Object.hasOwn(opts, 'unclamped') && opts.unclamped !== undefined ? opts.unclamped : false
        const fs = `#version 300 es
        precision highp float;
        in vec2 v_texCoord;
        uniform sampler2D u_texture;
        out vec4 fragColor;
${DISPLAY_P3_GLSL}
        void main() {
            fragColor = ${unclamped ? 'nmPresentDisplayP3Unclamped' : 'nmPresentDisplayP3'}(texture(u_texture, v_texCoord));
        }`
        return this._linkPresentProgram(fs)
    }

    /** @private */
    _linkPresentProgram(fs) {
        const gl = this.gl
        const vs = DEFAULT_VERTEX_SHADER

        let vertShader = null
        let fragShader = null
        let program = null

        try {
            vertShader = this.compileShader(gl.VERTEX_SHADER, vs)
            fragShader = this.compileShader(gl.FRAGMENT_SHADER, fs)

            program = gl.createProgram()
            if (program === null) {
                throw new Error('Failed to create present program')
            }
            gl.attachShader(program, vertShader)
            gl.attachShader(program, fragShader)

            // Ensure a_position is at location 0 to match VAO
            gl.bindAttribLocation(program, 0, 'a_position')

            gl.linkProgram(program)

            if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
                console.error('Failed to link present program')
                const failedProgram = program
                const failedVert = vertShader
                const failedFrag = fragShader
                program = null
                vertShader = null
                fragShader = null
                if (failedProgram) {
                    try {
                        gl.deleteProgram(failedProgram)
                    } catch {
                        // Best-effort cleanup on link failure.
                    }
                }
                if (failedVert) {
                    try {
                        gl.deleteShader(failedVert)
                    } catch {
                        // Best-effort cleanup on link failure.
                    }
                }
                if (failedFrag) {
                    try {
                        gl.deleteShader(failedFrag)
                    } catch {
                        // Best-effort cleanup on link failure.
                    }
                }
                return null
            }

            const linkedVert = vertShader
            vertShader = null
            if (linkedVert) gl.deleteShader(linkedVert)
            const linkedFrag = fragShader
            fragShader = null
            if (linkedFrag) gl.deleteShader(linkedFrag)

            const textureLocation = gl.getUniformLocation(program, 'u_texture')
            const linked = program
            program = null

            return {
                handle: linked,
                uniforms: {
                    texture: textureLocation
                }
            }
        } catch (error) {
            if (fragShader) {
                try {
                    gl.deleteShader(fragShader)
                } catch {
                    // Preserve original present program error.
                }
            }
            if (vertShader) {
                try {
                    gl.deleteShader(vertShader)
                } catch {
                    // Preserve original present program error.
                }
            }
            if (program) {
                try {
                    gl.deleteProgram(program)
                } catch {
                    // Preserve original present program error.
                }
            }
            throw error
        }
    }

    _buildFullscreenVAO() {
        const gl = this.gl

        // Create vertex buffer with full-screen triangle
        const positions = FULLSCREEN_TRIANGLE_POSITIONS

        const buffer = gl.createBuffer()
        if (buffer === null) {
            throw new Error('Failed to create fullscreen vertex buffer')
        }
        let vao = null
        try {
            gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
            gl.bufferData(gl.ARRAY_BUFFER, positions, gl.STATIC_DRAW)

            // Create VAO
            vao = gl.createVertexArray()
            if (vao === null) {
                throw new Error('Failed to create fullscreen vertex array')
            }
            gl.bindVertexArray(vao)
            gl.enableVertexAttribArray(0)
            gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
            return { vao, buffer }
        } catch (error) {
            if (vao) {
                try {
                    gl.deleteVertexArray(vao)
                } catch {
                    // Preserve original fullscreen VAO error.
                }
            }
            if (buffer) {
                try {
                    gl.deleteBuffer(buffer)
                } catch {
                    // Preserve original fullscreen VAO error.
                }
            }
            throw error
        } finally {
            try {
                gl.bindVertexArray(null)
            } catch {
                // Preserve any active fullscreen VAO error.
            }
            try {
                gl.bindBuffer(gl.ARRAY_BUFFER, null)
            } catch {
                // Preserve any active fullscreen VAO error.
            }
        }
    }

    createFullscreenVAO() {
        const gl = this.gl
        const { vao, buffer } = this._buildFullscreenVAO()

        if (this.fullscreenVBO) {
            gl.deleteBuffer(this.fullscreenVBO)
        }
        this.fullscreenVBO = buffer

        return vao
    }

    createTexture(id, spec) {
        if (!isPlainObject(spec)) {
            throw new TypeError('createTexture requires a texture spec object')
        }
        const gl = this.gl
        const format = ownProp(spec, 'format')
        const width = ownProp(spec, 'width')
        const height = ownProp(spec, 'height')
        const mipmaps = ownProp(spec, 'mipmaps')
        const usage = ownProp(spec, 'usage')
        const persistent = Boolean(ownProp(spec, 'persistent'))
        const glFormat = this.resolveFormat(format)
        const mipLevels = mipmaps ? mipLevelCount(width, height) : 1
        const texture = gl.createTexture()
        if (texture === null) {
            throw new Error(`Failed to create texture ${safeFormatString(id)}`)
        }
        let fbo = null

        try {
            try {
                gl.bindTexture(gl.TEXTURE_2D, texture)

                // Allocate texture storage. With an opt-in mip chain, allocate every
                // level up front: sampling an unallocated chain returns black and the
                // per-level blits in generateMipmaps() would run against incomplete
                // framebuffers, so the chain must exist before the first regeneration.
                if (mipLevels > 1) {
                    for (let level = 0; level < mipLevels; level++) {
                        gl.texImage2D(
                            gl.TEXTURE_2D,
                            level,
                            glFormat.internalFormat,
                            mipLevelSize(width, level),
                            mipLevelSize(height, level),
                            0,
                            glFormat.format,
                            glFormat.type,
                            null
                        )
                    }
                } else {
                    gl.texImage2D(
                        gl.TEXTURE_2D,
                        0,
                        glFormat.internalFormat,
                        width,
                        height,
                        0,
                        glFormat.format,
                        glFormat.type,
                        null
                    )
                }

                // Set texture parameters
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)

                // Opt-in mip chain: regenerate it from level 0 after each frame that
                // renders to the texture (Pipeline calls generateMipmaps() with the
                // mipmapped texture ids).
                if (mipLevels > 1) {
                    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
                }
            } finally {
                try {
                    gl.bindTexture(gl.TEXTURE_2D, null)
                } catch {
                    // Preserve any active allocation error.
                }
            }

            // Stage FBO before replacing any existing texture/FBO for id
            if (arrayHasString(usage, 'render')) {
                fbo = this._buildFBO(id, texture, width, height)
            }
        } catch (error) {
            if (fbo) {
                try {
                    gl.deleteFramebuffer(fbo)
                } catch {
                    // Preserve original creation error.
                }
            }
            if (texture) {
                try {
                    gl.deleteTexture(texture)
                } catch {
                    // Preserve original creation error.
                }
            }
            throw error
        }

        if (MAP_HAS.call(this.textures, id) || MAP_HAS.call(this.fbos, id)) {
            this.destroyTexture(id)
        }

        MAP_SET.call(this.textures, id, {
            handle: texture,
            width,
            height,
            format,
            glFormat,
            mipmaps: mipLevels > 1,
            mipLevels,
            persistent
        })

        if (fbo) {
            MAP_SET.call(this.fbos, id, fbo)
        }

        // Fresh allocations (initial build, resize, graph changes) are the
        // other place real GL errors surface (e.g. out-of-memory FBOs), so
        // they arm the same post-change error-check window as compiles.
        // Cold path only: per-frame texture updates go through
        // updateTextureFromSource()/texSubImage2D, never here.
        this.glErrorCheckFrames = GL_ERROR_CHECK_FRAMES
        this._glCheckThisFrame = true

        return texture
    }

    _buildFBO(id, texture, width, height) {
        const gl = this.gl
        const fbo = gl.createFramebuffer()
        if (fbo === null) {
            throw new Error(`Failed to create framebuffer for texture ${safeFormatString(id)}`)
        }

        try {
            gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
            gl.framebufferTexture2D(
                gl.FRAMEBUFFER,
                gl.COLOR_ATTACHMENT0,
                gl.TEXTURE_2D,
                texture,
                0
            )

            // Check FBO status
            const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER)
            if (status !== gl.FRAMEBUFFER_COMPLETE) {
                throw new Error(`FBO incomplete for texture ${safeFormatString(id)}: ${status}`)
            }

            // Clear FBO to transparent black to initialize it
            // This prevents GL_INVALID_VALUE errors on some implementations
            // that don't like rendering to uninitialized framebuffers
            if (width !== undefined && height !== undefined) {
                gl.viewport(0, 0, width, height)
                gl.clearColor(0, 0, 0, 0)
                gl.clear(gl.COLOR_BUFFER_BIT)
            }
            return fbo
        } catch (error) {
            if (fbo) {
                try {
                    gl.deleteFramebuffer(fbo)
                } catch {
                    // Preserve original FBO setup error.
                }
            }
            throw error
        } finally {
            try {
                gl.bindFramebuffer(gl.FRAMEBUFFER, null)
            } catch {
                // Preserve any active error.
            }
        }
    }

    createFBO(id, texture) {
        const gl = this.gl
        const tex = MAP_GET.call(this.textures, id)
        const fbo = this._buildFBO(id, texture, tex?.width, tex?.height)
        const previousFbo = MAP_GET.call(this.fbos, id)
        if (previousFbo && previousFbo !== fbo) {
            this.releaseDepthBuffer(previousFbo)
            gl.deleteFramebuffer(previousFbo)
        }
        MAP_SET.call(this.fbos, id, fbo)
    }

    /**
     * Ensure a depth buffer is attached to an FBO for 3D rendering.
     * Creates and caches depth renderbuffers as needed.
     * @param {WebGLFramebuffer} fbo - The framebuffer to attach depth to
     * @param {number} width - Viewport width
     * @param {number} height - Viewport height
     */
    ensureDepthBuffer(fbo, width, height) {
        const gl = this.gl

        // Check if this FBO already has a depth buffer
        if (MAP_HAS.call(this.depthBuffers, fbo)) {
            const existing = MAP_GET.call(this.depthBuffers, fbo)
            // Resize if dimensions changed
            if (existing.width !== width || existing.height !== height) {
                try {
                    gl.bindRenderbuffer(gl.RENDERBUFFER, existing.buffer)
                    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, width, height)
                } finally {
                    try {
                        gl.bindRenderbuffer(gl.RENDERBUFFER, null)
                    } catch {
                        // Preserve resize error.
                    }
                }
                existing.width = width
                existing.height = height
            }
            return
        }

        // executePass binds the target FBO before calling this and draws right
        // after, so the caller's binding has to survive. Finishing on null sent
        // that draw to the default framebuffer instead.
        const previousFramebuffer = gl.getParameter(gl.FRAMEBUFFER_BINDING)

        // Create new depth renderbuffer
        const depthBuffer = gl.createRenderbuffer()
        if (depthBuffer === null) {
            throw new Error('Failed to create depth renderbuffer')
        }
        try {
            gl.bindRenderbuffer(gl.RENDERBUFFER, depthBuffer)
            gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, width, height)

            // Attach to FBO
            gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
            gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depthBuffer)

            // Verify FBO is still complete
            const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER)
            if (status !== gl.FRAMEBUFFER_COMPLETE) {
                console.warn(`[ensureDepthBuffer] FBO incomplete after adding depth: ${status}`)
            }
        } catch (error) {
            if (depthBuffer) {
                try {
                    gl.deleteRenderbuffer(depthBuffer)
                } catch {
                    // Preserve original depth renderbuffer error.
                }
            }
            throw error
        } finally {
            try {
                gl.bindFramebuffer(gl.FRAMEBUFFER, previousFramebuffer)
            } catch {
                // Preserve any active error.
            }
            try {
                gl.bindRenderbuffer(gl.RENDERBUFFER, null)
            } catch {
                // Preserve any active error.
            }
        }

        MAP_SET.call(this.depthBuffers, fbo, { buffer: depthBuffer, width, height })
    }

    /**
     * Create or retrieve an MRT FBO for multiple render targets
     * @param {string} id - Unique identifier for this MRT configuration
     * @param {Array<WebGLTexture>} textures - Array of texture handles to attach
     * @param {Iterable<string>|null} [attachmentIds=null] - Exact texture IDs attached to this MRT FBO
     * @returns {WebGLFramebuffer}
     */
    createMRTFBO(id, textures, attachmentIds = null) {
        const gl = this.gl

        // Check if already cached
        if (MAP_HAS.call(this.fbos, id)) {
            if (attachmentIds && (!this.mrtAttachments || !MAP_HAS.call(this.mrtAttachments, id))) {
                if (!this.mrtAttachments) this.mrtAttachments = new Map()
                MAP_SET.call(this.mrtAttachments, id, attachmentSet(attachmentIds))
            }
            return MAP_GET.call(this.fbos, id)
        }

        const fbo = gl.createFramebuffer()
        if (fbo === null) {
            throw new Error(`Failed to create MRT framebuffer for ${safeFormatString(id)}`)
        }
        try {
            gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)

            const drawBuffers = []
            const texCount = safeArrayLength(textures)
            for (let i = 0; i < texCount; i++) {
                if (!Object.hasOwn(textures, i)) continue
                const attachment = gl.COLOR_ATTACHMENT0 + drawBuffers.length
                gl.framebufferTexture2D(
                    gl.FRAMEBUFFER,
                    attachment,
                    gl.TEXTURE_2D,
                    textures[i],
                    0
                )
                appendOwnArrayItem(drawBuffers, attachment)
            }

            // Enable all color attachments for writing
            gl.drawBuffers(drawBuffers)

            // Check FBO status
            const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER)
            if (status !== gl.FRAMEBUFFER_COMPLETE) {
                console.error(`MRT FBO incomplete for ${id}: ${status}`)
            }
        } catch (error) {
            if (fbo) {
                try {
                    gl.deleteFramebuffer(fbo)
                } catch {
                    // Preserve original MRT FBO error.
                }
            }
            throw error
        } finally {
            try {
                gl.bindFramebuffer(gl.FRAMEBUFFER, null)
            } catch {
                // Preserve any active error.
            }
        }

        const previousFbo = MAP_GET.call(this.fbos, id)
        if (previousFbo && previousFbo !== fbo) {
            this.releaseDepthBuffer(previousFbo)
            gl.deleteFramebuffer(previousFbo)
        }
        MAP_SET.call(this.fbos, id, fbo)
        if (attachmentIds) {
            if (!this.mrtAttachments) this.mrtAttachments = new Map()
            MAP_SET.call(this.mrtAttachments, id, attachmentSet(attachmentIds))
        }
        return fbo
    }

    /**
     * Create a 3D texture for volume data.
     * Note: WebGL2 supports sampling from 3D textures but cannot render to them directly.
     * 3D textures are used for volumetric caching and lookup.
     */
    createTexture3D(id, spec) {
        if (!isPlainObject(spec)) {
            throw new TypeError('createTexture3D requires a texture spec object')
        }
        const gl = this.gl
        const format = ownProp(spec, 'format')
        const width = ownProp(spec, 'width')
        const height = ownProp(spec, 'height')
        const depth = ownProp(spec, 'depth')
        const filter = ownProp(spec, 'filter')
        const glFormat = this.resolveFormat(format)
        const texture = gl.createTexture()
        if (texture === null) {
            throw new Error(`Failed to create 3D texture ${safeFormatString(id)}`)
        }

        try {
            gl.bindTexture(gl.TEXTURE_3D, texture)

            // Allocate 3D texture storage
            gl.texImage3D(
                gl.TEXTURE_3D,
                0,
                glFormat.internalFormat,
                width,
                height,
                depth,
                0,
                glFormat.format,
                glFormat.type,
                null
            )

            // Set texture parameters - use LINEAR for trilinear filtering support
            const filterMode = filter === 'nearest' ? gl.NEAREST : gl.LINEAR
            gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, filterMode)
            gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, filterMode)
            gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
            gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
            gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE)
        } catch (error) {
            if (texture) {
                try {
                    gl.deleteTexture(texture)
                } catch {
                    // Preserve original 3D texture error.
                }
            }
            throw error
        } finally {
            try {
                gl.bindTexture(gl.TEXTURE_3D, null)
            } catch {
                // Preserve any active error.
            }
        }

        if (MAP_HAS.call(this.textures, id) || MAP_HAS.call(this.fbos, id)) {
            this.destroyTexture(id)
        }

        MAP_SET.call(this.textures, id, {
            handle: texture,
            width,
            height,
            depth,
            format,
            glFormat,
            is3D: true,
            filter: filter || 'linear'
        })

        return texture
    }

    /**
     * Allocate a cube-map texture (6 faces, all same size).
     * @param {string} id - Texture identifier
     * @param {{ size: number, format?: string, usage?: string[] }} options - Cube face specification
     */
    createCubeTexture(id, options) {
        if (!isPlainObject(options)) {
            throw new TypeError('createCubeTexture requires a texture spec object')
        }
        const size = ownProp(options, 'size')
        const rawFormat = ownProp(options, 'format')
        const format = rawFormat === undefined ? 'rgba8' : rawFormat
        const rawMipmaps = ownProp(options, 'mipmaps')
        const mipmaps = rawMipmaps === undefined ? false : rawMipmaps
        const usage = ownProp(options, 'usage')
        const gl = this.gl
        const glFormat = this.resolveFormat(format)
        const mipLevels = mipmaps ? mipLevelCount(size, size) : 1
        const handle = gl.createTexture()
        if (handle === null) {
            throw new Error(`Failed to create cube texture ${safeFormatString(id)}`)
        }
        let fbo = null

        try {
            try {
                gl.bindTexture(gl.TEXTURE_CUBE_MAP, handle)
                for (let f = 0; f < 6; f++) {
                    for (let level = 0; level < mipLevels; level++) {
                        const levelSize = mipLevelSize(size, level)
                        gl.texImage2D(
                            gl.TEXTURE_CUBE_MAP_POSITIVE_X + f,
                            level,
                            glFormat.internalFormat,
                            levelSize,
                            levelSize,
                            0,
                            glFormat.format,
                            glFormat.type,
                            null
                        )
                    }
                }
                gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MIN_FILTER,
                    mipLevels > 1 ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR)
                gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
                gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
                gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
                gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE)
            } finally {
                try {
                    gl.bindTexture(gl.TEXTURE_CUBE_MAP, null)
                } catch {
                    // Preserve any active error.
                }
            }

            if (arrayHasString(usage, 'render')) {
                fbo = gl.createFramebuffer()
                if (fbo === null) {
                    throw new Error(`Failed to create framebuffer for cube texture ${safeFormatString(id)}`)
                }
                try {
                    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
                    gl.framebufferTexture2D(
                        gl.FRAMEBUFFER,
                        gl.COLOR_ATTACHMENT0,
                        gl.TEXTURE_CUBE_MAP_POSITIVE_X,
                        handle,
                        0
                    )
                } finally {
                    try {
                        gl.bindFramebuffer(gl.FRAMEBUFFER, null)
                    } catch {
                        // Preserve any active error.
                    }
                }
            }
        } catch (error) {
            if (fbo) {
                try {
                    gl.deleteFramebuffer(fbo)
                } catch {
                    // Preserve original cube texture error.
                }
            }
            if (handle) {
                try {
                    gl.deleteTexture(handle)
                } catch {
                    // Preserve original cube texture error.
                }
            }
            throw error
        }

        if (MAP_HAS.call(this.textures, id) || MAP_HAS.call(this.fbos, id)) {
            this.destroyTexture(id)
        }

        MAP_SET.call(this.textures, id, {
            handle,
            width: size,
            height: size,
            format,
            glFormat,
            cube: true,
            mipmaps: mipLevels > 1,
            mipLevels
        })

        if (fbo) {
            MAP_SET.call(this.fbos, id, fbo)
        }

        return MAP_GET.call(this.textures, id)
    }

    /**
     * Move a texture record from one id to another, for a host upload that
     * changes key (CanvasRenderer.moveState()). A texture under the new id
     * is destroyed first.
     * @param {string} fromId
     * @param {string} toId
     * @returns {boolean} False when no texture has `fromId`
     */
    moveTexture(fromId, toId) {
        const tex = MAP_GET.call(this.textures, fromId)
        if (!tex || fromId === toId) return false
        this.destroyTexture(toId)
        MAP_SET.call(this.textures, toId, tex)
        MAP_DELETE.call(this.textures, fromId)
        // A framebuffer attached to the texture moves with it.
        const fbo = MAP_GET.call(this.fbos, fromId)
        if (fbo) {
            MAP_DELETE.call(this.fbos, fromId)
            MAP_SET.call(this.fbos, toId, fbo)
        }
        // MRT FBOs are keyed by pass and output texture IDs; invalidate any
        // MRT FBO referencing fromId so no stale FBO or depth buffer leaks.
        this._invalidateMRTFBOs(fromId)
        return true
    }

    /**
     * Update a texture from an external source (video, image, canvas).
     * This is used for media input effects that need to display camera/video content.
     * @param {string} id - Texture ID
     * @param {HTMLVideoElement|HTMLImageElement|HTMLCanvasElement|OffscreenCanvas|ImageBitmap|VideoFrame} source - Borrowed media source
     * @param {object} [options] - Update options
     * @param {boolean} [options.flipY=true] - Whether to flip the Y axis
     * @returns {{width: number, height: number}} Submitted display dimensions; zero for an unusable source.
     * VideoFrame crop, rotation, color and alpha follow TexImageSource semantics.
     * Frames requiring display-size scaling are rejected: native WebGL uploads
     * visible pixels without that scaling. Submission is synchronous; callers retain ownership and may
     * close their frame after this method returns, before GPU work completes.
     */
    updateTextureFromSource(id, source, options = {}) {
        const gl = this.gl
        if (!gl) return { width: 0, height: 0 }
        let tex = MAP_GET.call(this.textures, id)

        const opts = options && typeof options === 'object' && !Array.isArray(options) ? options : null
        const flipY = !(opts && Object.hasOwn(opts, 'flipY') && opts.flipY === false)
        const context2d = opts && Object.hasOwn(opts, 'context2d') ? opts.context2d : undefined

        // Get source dimensions
        let width, height
        if (typeof VideoFrame === 'function' && source instanceof VideoFrame) {
            width = source.displayWidth
            height = source.displayHeight
            const rect = source.visibleRect
            const rotated = source.rotation === 90 || source.rotation === 270
            if (!rect || width !== (rotated ? rect.height : rect.width) ||
                height !== (rotated ? rect.width : rect.height)) {
                return { width: 0, height: 0 }
            }
        } else if (typeof HTMLVideoElement === 'function' && source instanceof HTMLVideoElement) {
            width = source.videoWidth
            height = source.videoHeight
        } else if (typeof HTMLImageElement === 'function' && source instanceof HTMLImageElement) {
            width = source.naturalWidth || source.width
            height = source.naturalHeight || source.height
        } else if (isCanvasSource(source) || (typeof ImageBitmap === 'function' && source instanceof ImageBitmap)) {
            width = source.width
            height = source.height
        } else {
            console.warn(`[updateTextureFromSource] Unknown source type for ${id}`)
            return { width: 0, height: 0 }
        }

        if (width === 0 || height === 0) {
            return { width: 0, height: 0 }
        }

        const nativeDecode = 'unpackColorSpace' in gl
        const canDecodePhoto = this.capabilities?.colorBufferFloat &&
            typeof HTMLImageElement === 'function' && source instanceof HTMLImageElement
        if (this.gamutOf?.() === 'p3' && decodesInDisplayP3(source, context2d) &&
            (nativeDecode || canDecodePhoto) && this._canConvertDisplayP3()) {
            const pixels = nativeDecode ? null : decodePhotoRgba8(source, width, height, DISPLAY_P3)
            if (nativeDecode || pixels) return this._uploadDisplayP3(id, source, width, height, flipY, pixels)
        }

        // Without unpackColorSpace, the native upload can read tagged photo
        // bytes as sRGB without converting them. Decode them first.
        const pixels = nativeDecode ? null : decodePhotoRgba8(source, width, height, SRGB)

        // Create texture if it doesn't exist, if dimensions changed, or if a
        // Display P3 upload left a float texture in its place
        const existing = tex
        const needsCreate = !existing || existing.width !== width || existing.height !== height || existing.displayP3
        let newHandle = null
        let targetTex = existing
        try {
            if (needsCreate) {
                newHandle = gl.createTexture()
                if (newHandle === null) throw new Error('Failed to create media texture')
                gl.bindTexture(gl.TEXTURE_2D, newHandle)

                // Set texture parameters for video/image sampling
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)

                targetTex = {
                    handle: newHandle,
                    width,
                    height,
                    format: 'rgba8',
                    glFormat: this.resolveFormat('rgba8'),
                    isExternal: true
                }
            } else {
                gl.bindTexture(gl.TEXTURE_2D, targetTex.handle)
            }

            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, !pixels && flipY)
            if (pixels) {
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE,
                    rgba8UploadBytes(pixels, width, height, flipY))
            } else {
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source)
            }
        } catch (err) {
            if (newHandle) gl.deleteTexture(newHandle)
            throw err
        } finally {
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
            gl.bindTexture(gl.TEXTURE_2D, null)
        }

        if (needsCreate) {
            if (existing) this.destroyTexture(id)
            MAP_SET.call(this.textures, id, targetTex)
        }

        if (!this._inFrame) {
            this._offFrameUploadBytes += width * height * 4
            if (this._offFrameUploadBytes >= OFF_FRAME_UPLOAD_DRAIN_BYTES) {
                this._offFrameUploadBytes = 0
                if (typeof gl.finish === 'function') gl.finish()
                else if (typeof gl.flush === 'function') gl.flush()
            } else if (typeof gl.flush === 'function') {
                gl.flush()
            }
        }

        return { width, height }
    }

    /**
     * Upload a source in Display P3, for a program that declares `gamut p3`:
     * stage browser-decoded pixels or upload with unpackColorSpace set to
     * 'display-p3'. A draw converts the staged values to extended sRGB in a
     * 16-bit float media texture so colors outside sRGB stay.
     * @private
     */
    _uploadDisplayP3(id, source, width, height, flipY, pixels) {
        const gl = this.gl
        const existing = MAP_GET.call(this.textures, id)
        const needsCreate = !existing || existing.width !== width || existing.height !== height || !existing.displayP3
        let newHandle = null
        let newStaging = null
        let newFbo = null
        let targetTex = existing

        const initFloatTexture = (assign) => {
            const handle = gl.createTexture()
            if (handle === null) throw new Error('Failed to create Display P3 media texture')
            assign(handle)
            gl.bindTexture(gl.TEXTURE_2D, handle)
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, width, height, 0, gl.RGBA, gl.HALF_FLOAT, null)
            return handle
        }

        try {
            if (needsCreate) {
                const handle = initFloatTexture((h) => { newHandle = h })
                newFbo = gl.createFramebuffer()
                if (newFbo === null) throw new Error('Failed to create Display P3 media framebuffer')
                gl.bindFramebuffer(gl.FRAMEBUFFER, newFbo)
                gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, handle, 0)
                gl.bindFramebuffer(gl.FRAMEBUFFER, null)
                const staging = initFloatTexture((h) => { newStaging = h })
                targetTex = {
                    handle,
                    width,
                    height,
                    format: 'rgba16f',
                    glFormat: this.resolveFormat('rgba16f'),
                    isExternal: true,
                    displayP3: { staging, framebuffer: newFbo }
                }
            }

            gl.bindTexture(gl.TEXTURE_2D, targetTex.displayP3.staging)
            if (pixels) {
                gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE,
                    rgba8UploadBytes(pixels, width, height, flipY))
            } else {
                const previousSpace = gl.unpackColorSpace
                gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, flipY)
                gl.unpackColorSpace = DISPLAY_P3
                try {
                    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, source)
                } finally {
                    gl.unpackColorSpace = previousSpace
                    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
                }
            }

            // The conversion to extended sRGB, texel for texel.
            gl.bindFramebuffer(gl.FRAMEBUFFER, targetTex.displayP3.framebuffer)
            gl.viewport(0, 0, width, height)
            gl.useProgram(this._mediaDisplayP3Program.handle)
            gl.activeTexture(gl.TEXTURE0)
            gl.bindTexture(gl.TEXTURE_2D, targetTex.displayP3.staging)
            gl.uniform1i(this._mediaDisplayP3Program.uniforms.texture, 0)
            gl.bindVertexArray(this.fullscreenVAO)
            gl.drawArrays(gl.TRIANGLES, 0, FULLSCREEN_TRIANGLE_VERTEX_COUNT)
        } catch (err) {
            if (newFbo) gl.deleteFramebuffer(newFbo)
            if (newStaging) gl.deleteTexture(newStaging)
            if (newHandle) gl.deleteTexture(newHandle)
            throw err
        } finally {
            gl.bindVertexArray(null)
            gl.useProgram(null)
            gl.bindTexture(gl.TEXTURE_2D, null)
            gl.bindFramebuffer(gl.FRAMEBUFFER, null)
        }

        if (needsCreate) {
            if (existing) this.destroyTexture(id)
            MAP_SET.call(this.textures, id, targetTex)
        }

        if (!this._inFrame) {
            this._offFrameUploadBytes += width * height * 8
            if (this._offFrameUploadBytes >= OFF_FRAME_UPLOAD_DRAIN_BYTES) {
                this._offFrameUploadBytes = 0
                if (typeof gl.finish === 'function') gl.finish()
                else if (typeof gl.flush === 'function') gl.flush()
            } else if (typeof gl.flush === 'function') {
                gl.flush()
            }
        }

        return { width, height }
    }

    /**
     * Whether the conversion program links. A failed link is cached.
     * @private
     */
    _canConvertDisplayP3() {
        if (this._mediaDisplayP3Program === undefined) {
            try {
                this._mediaDisplayP3Program = this._linkMediaDisplayP3Program()
            } catch (error) {
                this._mediaDisplayP3Program = null
                console.error('The Display P3 media conversion did not compile or link; media keeps the default upload', error)
            }
        }
        return this._mediaDisplayP3Program !== null
    }

    /** @private The draw that converts a Display P3 staging texture to extended sRGB. */
    _linkMediaDisplayP3Program() {
        const fs = `#version 300 es
        precision highp float;
        uniform sampler2D u_texture;
        out vec4 fragColor;
${MEDIA_DISPLAY_P3_GLSL}
        void main() {
            vec4 p3 = texelFetch(u_texture, ivec2(gl_FragCoord.xy), 0);
            fragColor = vec4(nmDisplayP3ToSrgb(p3.rgb), p3.a);
        }`
        const program = this._linkPresentProgram(fs)
        if (!program) throw new Error('The Display P3 media conversion did not link')
        return program
    }

    /**
     * Upload mesh data (positions/normals/uvs) to a mesh surface's textures.
     * Used by meshLoader effect when loading OBJ files.
     * @param {string} meshId - Mesh surface ID (e.g., "mesh0")
     * @param {Float32Array} positionData - RGBA32F position data (xyz, w=valid flag)
     * @param {Float32Array} normalData - RGBA32F normal data (xyz, w=0)
     * @param {Float32Array} uvData - RGBA16F UV data (uv, zw=0)
     * @param {number} width - Texture width
     * @param {number} height - Texture height
     * @param {number} vertexCount - Number of valid vertices
     * @returns {{ success: boolean, vertexCount: number }}
     */
    _createFloatTexture(data, width, height, internalFormat, formatName) {
        const gl = this.gl
        const handle = gl.createTexture()
        if (handle === null) throw new Error(`Failed to create ${formatName} texture`)
        try {
            gl.bindTexture(gl.TEXTURE_2D, handle)
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
            gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, width, height, 0, gl.RGBA, gl.FLOAT, data)
            return {
                handle, width, height, format: formatName,
                glFormat: { internal: internalFormat, format: gl.RGBA, type: gl.FLOAT }
            }
        } catch (err) {
            gl.bindTexture(gl.TEXTURE_2D, null)
            gl.deleteTexture(handle)
            throw err
        }
    }

    _uploadMeshTexture(texId, data, width, height, internalFormat, formatName) {
        const gl = this.gl
        const tex = MAP_GET.call(this.textures, texId)
        if (!tex || tex.width !== width || tex.height !== height) {
            const next = this._createFloatTexture(data, width, height, internalFormat, formatName)
            if (tex) gl.deleteTexture(tex.handle)
            MAP_SET.call(this.textures, texId, next)
        } else {
            gl.bindTexture(gl.TEXTURE_2D, tex.handle)
            gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RGBA, gl.FLOAT, data)
        }
    }

    /**
     * Upload a CPU-side Float32Array as a 2D RGBA32F texture.
     * Creates the texture on first call, updates via texSubImage2D on subsequent calls.
     * @param {string} id - Texture identifier
     * @param {Float32Array} data - RGBA float data (width * height * 4 elements)
     * @param {number} width - Texture width
     * @param {number} height - Texture height
     */
    uploadDataTexture(id, data, width, height) {
        const gl = this.gl
        try {
            this._uploadMeshTexture(id, data, width, height, gl.RGBA32F, 'rgba32f')
        } finally {
            gl.bindTexture(gl.TEXTURE_2D, null)
        }
    }

    uploadMeshData(meshId, positionData, normalData, uvData, width, height, vertexCount, fullPrecisionUV = false) {
        const gl = this.gl

        // Get or create the mesh textures
        const specs = [
            [`global_${meshId}_positions`, positionData, gl.RGBA32F, 'rgba32f'],
            [`global_${meshId}_normals`, normalData, gl.RGBA32F, 'rgba32f'],
            [`global_${meshId}_uvs`, uvData, fullPrecisionUV ? gl.RGBA32F : gl.RGBA16F, fullPrecisionUV ? 'rgba32f' : 'rgba16f']
        ]

        const staged = []
        const inPlace = []
        try {
            for (const { 0: texId, 1: data, 2: internalFormat, 3: formatName } of ownItems(specs)) {
                const existing = MAP_GET.call(this.textures, texId)
                if (!existing || existing.width !== width || existing.height !== height || existing.format !== formatName) {
                    const entry = this._createFloatTexture(data, width, height, internalFormat, formatName)
                    appendOwnArrayItem(staged, { texId, existing, entry })
                } else {
                    appendOwnArrayItem(inPlace, { tex: existing, data })
                }
            }
            for (const { tex, data } of ownItems(inPlace)) {
                gl.bindTexture(gl.TEXTURE_2D, tex.handle)
                gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RGBA, gl.FLOAT, data)
            }
        } catch (err) {
            for (const { entry } of ownItems(staged)) {
                gl.deleteTexture(entry.handle)
            }
            throw err
        } finally {
            gl.bindTexture(gl.TEXTURE_2D, null)
        }

        for (const { texId, existing, entry } of ownItems(staged)) {
            if (existing) gl.deleteTexture(existing.handle)
            MAP_SET.call(this.textures, texId, entry)
        }

        return { success: true, vertexCount }
    }

    /**
     * Read pixels from a texture for testing/parity diffing. Returns RGBA8
     * (0-255) regardless of the texture's internal format, top row first
     * (readbackOrder): gl.readPixels is bottom-up, so the rows are flipped.
     * WebGPUBackend.readPixels() returns the same order.
     *
     * Single-channel attachments (R8/R16F/R32F — scene_gbuf_depth is r32f) are
     * read as RED, which is their implementation colour read format; asking for
     * RGBA there is an invalid operation. The one channel expands to greyscale
     * — value in R, G and B, alpha opaque — matching WebGPUBackend.readPixels()
     * so the two backends stay diffable. RG32F (scene_gbuf_depth in a scene with
     * shadows) is read as RG in the same way, with nothing in B.
     * @param {string} textureId
     * @returns {{width:number, height:number, data:Uint8Array}}
     */
    readPixels(textureId) {
        const gl = this.gl
        const tex = MAP_GET.call(this.textures, textureId)
        if (!tex) throw new Error(`Texture ${safeFormatString(textureId)} not found`)
        const { handle, width, height, glFormat } = tex

        const out = new Uint8Array(width * height * 4)
        const fbo = gl.createFramebuffer()
        if (fbo === null) {
            throw new Error(`Failed to create framebuffer for readPixels(${safeFormatString(textureId)})`)
        }
        try {
            gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, handle, 0)

            if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE) {
                const isFloat = glFormat && (glFormat.type === gl.HALF_FLOAT || glFormat.type === gl.FLOAT)
                if (glFormat?.format === gl.RED) {
                    // One channel per pixel, expanded to greyscale on the way out.
                    // This assumes IMPLEMENTATION_COLOR_READ_FORMAT/TYPE for these
                    // attachments is RED/FLOAT, which holds on ANGLE (Chrome, every
                    // browser this runs in). A driver reporting something else
                    // would need the pair queried and a conversion here.
                    const pixels = width * height
                    const buf = isFloat ? new Float32Array(pixels) : new Uint8Array(pixels)
                    gl.readPixels(0, 0, width, height, gl.RED, isFloat ? gl.FLOAT : gl.UNSIGNED_BYTE, buf)
                    for (let i = 0; i < pixels; i++) {
                        const v = isFloat ? Math.max(0, Math.min(255, Math.round(buf[i] * 255))) : buf[i]
                        out[i * 4] = v
                        out[i * 4 + 1] = v
                        out[i * 4 + 2] = v
                        out[i * 4 + 3] = 255
                    }
                } else if (glFormat?.format === gl.RG) {
                    const buf = isFloat ? new Float32Array(width * height * 2) : new Uint8Array(width * height * 2)
                    gl.readPixels(0, 0, width, height, gl.RG, isFloat ? gl.FLOAT : gl.UNSIGNED_BYTE, buf)
                    for (let i = 0; i < width * height; i++) {
                        out[i * 4] = isFloat ? Math.max(0, Math.min(255, Math.round(buf[i * 2] * 255))) : buf[i * 2]
                        out[i * 4 + 1] = isFloat ? Math.max(0, Math.min(255, Math.round(buf[i * 2 + 1] * 255))) : buf[i * 2 + 1]
                        out[i * 4 + 3] = 255
                    }
                } else if (isFloat) {
                    const buf = new Float32Array(width * height * 4)
                    gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, buf)
                    for (let i = 0; i < out.length; i++) {
                        out[i] = Math.max(0, Math.min(255, Math.round(buf[i] * 255)))
                    }
                } else {
                    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, out)
                }
            }
        } finally {
            gl.bindFramebuffer(gl.FRAMEBUFFER, null)
            gl.deleteFramebuffer(fbo)
        }

        const flipped = new Uint8Array(width * height * 4)
        const rowBytes = width * 4
        for (let y = 0; y < height; y++) {
            flipped.set(out.subarray((height - 1 - y) * rowBytes, (height - y) * rowBytes), y * rowBytes)
        }
        return { width, height, data: flipped }
    }

    /**
     * Check whether a cached MRT framebuffer attaches a given texture ID.
     * Uses exact attachment metadata recorded by createMRTFBO when present,
     * falling back to underscore-delimited segment matching on `mrt_` keys
     * for FBO entries inserted without metadata.
     * @param {string} fboId
     * @param {string} texId
     * @returns {boolean}
     */
    mrtAttachesTexture(fboId, texId) {
        if (!texId || fboId === texId) return false
        const attached = this.mrtAttachments && MAP_GET.call(this.mrtAttachments, fboId)
        if (attached) {
            return SET_HAS.call(attached, texId)
        }
        if (!fboId.startsWith('mrt_')) return false
        const suffix = fboId.slice(4)
        let start = 0
        while (start <= suffix.length - texId.length) {
            const idx = suffix.indexOf(texId, start)
            if (idx === -1) return false
            const beforeOk = idx === 0 || suffix[idx - 1] === '_'
            const afterIdx = idx + texId.length
            const afterOk = afterIdx === suffix.length || suffix[afterIdx] === '_'
            if (beforeOk && afterOk) return true
            start = idx + 1
        }
        return false
    }

    _invalidateMRTFBOs(textureId) {
        const gl = this.gl
        const mrtToDelete = []
        for (const fboId of MAP_KEYS.call(this.fbos)) {
            if (this.mrtAttachesTexture(fboId, textureId)) {
                appendOwnArrayItem(mrtToDelete, fboId)
            }
        }
        for (const mrtId of ownItems(mrtToDelete)) {
            const mrtFbo = MAP_GET.call(this.fbos, mrtId)
            this.releaseDepthBuffer(mrtFbo)
            gl.deleteFramebuffer(mrtFbo)
            MAP_DELETE.call(this.fbos, mrtId)
            if (this.mrtAttachments) MAP_DELETE.call(this.mrtAttachments, mrtId)
        }
    }

    destroyTexture(id) {
        const gl = this.gl
        const tex = MAP_GET.call(this.textures, id)

        if (tex) {
            gl.deleteTexture(tex.handle)
            if (tex.displayP3) {
                gl.deleteTexture(tex.displayP3.staging)
                gl.deleteFramebuffer(tex.displayP3.framebuffer)
            }
            MAP_DELETE.call(this.textures, id)
        }

        // Delete single-texture FBO for this texture
        const fbo = MAP_GET.call(this.fbos, id)
        if (fbo) {
            this.releaseDepthBuffer(fbo)
            gl.deleteFramebuffer(fbo)
            MAP_DELETE.call(this.fbos, id)
            if (this.mrtAttachments) MAP_DELETE.call(this.mrtAttachments, id)
        }

        // Also invalidate any MRT FBOs that reference this texture
        this._invalidateMRTFBOs(id)
    }

    /**
     * Release the depth renderbuffer attached to an FBO, if any.
     *
     * depthBuffers is keyed by the WebGLFramebuffer object itself, so deleting
     * the framebuffer without this both leaks the DEPTH_COMPONENT24 storage and
     * leaves a Map entry keyed by a dead object. SceneRenderer.resize()
     * destroys and recreates every scene texture, so that happened once per FBO
     * per resize event.
     * @param {WebGLFramebuffer} fbo - Framebuffer being deleted
     */
    releaseDepthBuffer(fbo) {
        if (!fbo) return
        const depth = MAP_GET.call(this.depthBuffers, fbo)
        if (!depth) return
        this.gl.deleteRenderbuffer(depth.buffer)
        MAP_DELETE.call(this.depthBuffers, fbo)
    }

    /**
     * Clear a texture to transparent black.
     * Used to clear surfaces when chains are deleted.
     * @param {string} id - Texture ID
     */
    clearTexture(id) {
        const gl = this.gl
        const tex = MAP_GET.call(this.textures, id)

        if (!tex) {
            return
        }

        // Get or create FBO for this texture
        let fbo = MAP_GET.call(this.fbos, id)
        let uncachedFbo = null
        try {
            if (!fbo) {
                fbo = gl.createFramebuffer()
                if (fbo === null) {
                    throw new Error(`Failed to create framebuffer for clearTexture(${safeFormatString(id)})`)
                }
                uncachedFbo = fbo
                gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
                gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex.handle, 0)
                MAP_SET.call(this.fbos, id, fbo)
                uncachedFbo = null
            } else {
                gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
            }

            // Clear to transparent black
            gl.viewport(0, 0, tex.width, tex.height)
            gl.clearColor(0, 0, 0, 0)
            gl.clear(gl.COLOR_BUFFER_BIT)
        } catch (error) {
            if (uncachedFbo) {
                try {
                    gl.deleteFramebuffer(uncachedFbo)
                } catch {
                    // Preserve original clearTexture error.
                }
            }
            throw error
        } finally {
            try {
                gl.bindFramebuffer(gl.FRAMEBUFFER, null)
            } catch {
                // Preserve any active clearTexture error.
            }
        }
    }


    /**
     * Copy one texture to another (blit operation).
     * Used for surface copy operations.
     * @param {string} srcId - Source texture ID
     * @param {string} dstId - Destination texture ID
     */
    copyTexture(srcId, dstId) {
        const gl = this.gl
        const srcTex = MAP_GET.call(this.textures, srcId)
        const dstTex = MAP_GET.call(this.textures, dstId)

        if (!srcTex || !dstTex) {
            console.warn(`[copyTexture] Missing texture: src=${srcId} (${!!srcTex}), dst=${dstId} (${!!dstTex})`)
            return
        }

        // Use blitFramebuffer for efficient texture copy
        // Create temporary FBOs if needed
        let readFbo = MAP_GET.call(this.fbos, srcId)
        let temporaryReadFbo = false
        if (!readFbo) {
            readFbo = gl.createFramebuffer()
            if (readFbo === null) {
                throw new Error(`Failed to create read framebuffer for copyTexture(${safeFormatString(srcId)}, ${safeFormatString(dstId)})`)
            }
            temporaryReadFbo = !!readFbo
        }
        let uncachedDrawFbo = null

        try {
            gl.bindFramebuffer(gl.READ_FRAMEBUFFER, readFbo)
            if (temporaryReadFbo) {
                gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, srcTex.handle, 0)
            }

            let drawFbo = MAP_GET.call(this.fbos, dstId)
            if (!drawFbo) {
                drawFbo = gl.createFramebuffer()
                if (drawFbo === null) {
                    throw new Error(`Failed to create draw framebuffer for copyTexture(${safeFormatString(srcId)}, ${safeFormatString(dstId)})`)
                }
                uncachedDrawFbo = drawFbo
                gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, drawFbo)
                gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, dstTex.handle, 0)
                // Store for future use
                MAP_SET.call(this.fbos, dstId, drawFbo)
                uncachedDrawFbo = null
            } else {
                gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, drawFbo)
            }

            // Blit the texture
            gl.blitFramebuffer(
                0, 0, srcTex.width, srcTex.height,
                0, 0, dstTex.width, dstTex.height,
                gl.COLOR_BUFFER_BIT,
                gl.NEAREST
            )
        } finally {
            // Unbind and clean up temporary/uncached FBOs without masking an active error.
            try {
                gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null)
            } catch {
                // Preserve any active copy error.
            }
            try {
                gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null)
            } catch {
                // Preserve any active copy error.
            }
            if (uncachedDrawFbo) {
                try {
                    gl.deleteFramebuffer(uncachedDrawFbo)
                } catch {
                    // Preserve any active copy error.
                }
            }
            if (temporaryReadFbo) {
                try {
                    gl.deleteFramebuffer(readFbo)
                } catch {
                    // Preserve any active copy error.
                }
            }
        }
    }

    /**
     * Regenerate the mip chain of mipmapped 2D textures from level 0.
     * Called by the Pipeline after each frame's passes for every texture
     * authored with `mipmaps: true`. Uses a NEAREST blit chain between mip
     * levels so the operation works for every renderable format, including
     * non-filterable float formats where gl.generateMipmap() is invalid.
     * Textures without a mip chain are skipped.
     * @param {string[]} ids - Texture ids to regenerate
     */
    generateMipmaps(ids) {
        const gl = this.gl
        if (!this._mipReadFbo || !this._mipDrawFbo) {
            let readFbo = this._mipReadFbo
            let createdRead = false
            try {
                if (!readFbo) {
                    readFbo = gl.createFramebuffer()
                    if (readFbo === null) {
                        throw new Error('Failed to create mipmap read framebuffer')
                    }
                    createdRead = !!readFbo
                }
                let drawFbo = this._mipDrawFbo
                if (!drawFbo) {
                    drawFbo = gl.createFramebuffer()
                    if (drawFbo === null) {
                        throw new Error('Failed to create mipmap draw framebuffer')
                    }
                }
                this._mipReadFbo = readFbo
                this._mipDrawFbo = drawFbo
            } catch (error) {
                if (createdRead && readFbo) {
                    try {
                        gl.deleteFramebuffer(readFbo)
                    } catch {
                        // Preserve original FBO creation error.
                    }
                }
                throw error
            }
        }

        const runForId = (id) => {
            const tex = MAP_GET.call(this.textures, id)
            if (!tex || !tex.mipmaps || tex.is3D) return

            const { handle, width, height, mipLevels } = tex
            try {
                gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this._mipReadFbo)
                gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this._mipDrawFbo)

                for (let level = 1; level < mipLevels; level++) {
                    const srcW = mipLevelSize(width, level - 1)
                    const srcH = mipLevelSize(height, level - 1)
                    const dstW = mipLevelSize(width, level)
                    const dstH = mipLevelSize(height, level)
                    gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, handle, level - 1)
                    gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, handle, level)
                    gl.blitFramebuffer(0, 0, srcW, srcH, 0, 0, dstW, dstH, gl.COLOR_BUFFER_BIT, gl.NEAREST)
                }
            } finally {
                try {
                    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null)
                } catch {
                    // Preserve any active mipmap error.
                }
                try {
                    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null)
                } catch {
                    // Preserve any active mipmap error.
                }
            }
        }

        if (Array.isArray(ids)) {
            const len = safeArrayLength(ids)
            for (let i = 0; i < len; i++) {
                if (Object.hasOwn(ids, i)) runForId(ids[i])
            }
        } else if (ids instanceof Set) {
            for (const id of SET_VALUES.call(ids)) runForId(id)
        } else if (ids && typeof ids[Symbol.iterator] === 'function') {
            for (const id of ids) runForId(id)
        }
    }

    /** Box-filter the scene's dedicated environment or probe mip chain. */
    generateSceneSpecularMipmaps(id, firstFace = 0, faceCount = 1) {
        const gl = this.gl
        const tex = MAP_GET.call(this.textures, id)
        if (!tex?.mipmaps) return
        if (!this._sceneMipReadFbo || !this._sceneMipDrawFbo) {
            const createdRead = !this._sceneMipReadFbo
            const readFbo = this._sceneMipReadFbo || gl.createFramebuffer()
            if (!readFbo) {
                throw new Error('Failed to create scene mipmap read framebuffer')
            }
            let drawFbo = this._sceneMipDrawFbo
            if (!drawFbo) {
                try {
                    drawFbo = gl.createFramebuffer()
                    if (!drawFbo) {
                        throw new Error('Failed to create scene mipmap draw framebuffer')
                    }
                } catch (err) {
                    if (createdRead) gl.deleteFramebuffer(readFbo)
                    throw err
                }
            }
            this._sceneMipReadFbo = readFbo
            this._sceneMipDrawFbo = drawFbo
        }
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this._sceneMipReadFbo)
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this._sceneMipDrawFbo)
        try {
            const baseFace = Number.isFinite(firstFace) ? Math.trunc(firstFace) : 0
            const faces = tex.cube ? faceCount : 1
            for (let offset = 0; offset < faces; offset++) {
                const faceIndex = (((baseFace + offset) % 6) + 6) % 6
                const target = tex.cube
                    ? gl.TEXTURE_CUBE_MAP_POSITIVE_X + faceIndex
                    : gl.TEXTURE_2D
                for (let level = 1; level < tex.mipLevels; level++) {
                    gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0,
                        target, tex.handle, level - 1)
                    gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0,
                        target, tex.handle, level)
                    gl.blitFramebuffer(0, 0,
                        mipLevelSize(tex.width, level - 1), mipLevelSize(tex.height, level - 1),
                        0, 0, mipLevelSize(tex.width, level), mipLevelSize(tex.height, level),
                        gl.COLOR_BUFFER_BIT, gl.LINEAR)
                }
            }
        } finally {
            try {
                gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, null, 0)
                gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, null, 0)
            } catch {
                // Best-effort detach before restoring default framebuffer bindings
            }
            gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null)
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null)
        }
    }

    /**
     * Build the cache key identifying a linked WebGL2 program's exact inputs.
     * @param {string} vsSource
     * @param {string} source
     * @param {boolean} usingDefaultVertex
     * @param {Array|object|undefined} uniformLayout
     * @returns {string}
     */
    _programCacheKey(vsSource, source, usingDefaultVertex, uniformLayout) {
        let layoutKey = ''
        if (uniformLayout && typeof uniformLayout === 'object') {
            const layoutType = ownProp(uniformLayout, 'type')
            const byteEntries = layoutType === 'byte' ? ownProp(uniformLayout, 'layout') : undefined
            if (layoutType === 'byte' && Array.isArray(byteEntries)) {
                const entryStructSize = Object.hasOwn(byteEntries, 'structSize') ? byteEntries.structSize : undefined
                const structSize = entryStructSize || ownProp(uniformLayout, 'structSize') || 0
                const len = safeArrayLength(byteEntries)
                let body = ''
                for (let i = 0; i < len; i++) {
                    if (!Object.hasOwn(byteEntries, i)) continue
                    const entry = byteEntries[i]
                    if (!isPlainObject(entry)) continue
                    if (body.length > 0) body += ','
                    body += `${ownProp(entry, 'name')}:${ownProp(entry, 'offset')}:${ownProp(entry, 'size')}:${ownProp(entry, 'type') ?? ''}:${ownProp(entry, 'baseType') ?? ''}:${ownProp(entry, 'components') ?? ''}`
                }
                layoutKey = `2:${structSize}:${body}`
            } else {
                const normalized = this.normalizePackedUniformLayout(uniformLayout)
                const len = safeArrayLength(normalized)
                let body = ''
                for (let i = 0; i < len; i++) {
                    if (!Object.hasOwn(normalized, i)) continue
                    const entry = normalized[i]
                    if (!isPlainObject(entry)) continue
                    if (body.length > 0) body += ','
                    body += `${ownProp(entry, 'name')}:${ownProp(entry, 'slot')}:${ownProp(entry, 'components')}`
                }
                layoutKey = `1:${body}`
            }
        }
        return `${usingDefaultVertex ? '1' : '0'}\0${layoutKey}\0${vsSource}\0${source}`
    }

    _refreshProgramUniformLayouts(program, uniformLayout) {
        if (!uniformLayout || !Array.isArray(program.uniformBlocks)) return
        for (const block of ownItems(program.uniformBlocks)) {
            block.layout = uniformLayout
        }
    }

    _takeCachedProgram(cacheKey) {
        for (const { 0: program, 1: key } of MAP_ENTRIES.call(this._programCache)) {
            if (key !== cacheKey) continue
            MAP_DELETE.call(this._programCache, program)
            if (program.handle) {
                program._fromCache = true
                return program
            }
        }
        return null
    }

    /**
     * Return a compiled program that no active graph renders with to the
     * bounded idle cache so later recompiles with identical source and uniform
     * layout reuse it without recompiling. Falls back to immediate GL deletion
     * when the context is lost, the program cannot be cached, or the cache
     * evicts its oldest entry past MAX_CACHED_PROGRAMS.
     * @param {object} program - An entry previously in this.programs
     */
    recycleProgram(program) {
        const gl = this.gl
        if (!gl || !program) return
        SET_DELETE.call(this._builtPrograms, program)
        if (MAP_HAS.call(this._programCache, program)) return
        if (this.isContextLost || gl.isContextLost?.() || !program.handle || !program._cacheKey) {
            this.releaseProgram(program)
            return
        }
        for (const active of MAP_VALUES.call(this.programs)) {
            if (active === program) return
        }
        MAP_SET.call(this._programCache, program, program._cacheKey)
        let evictBudget = MAP_SIZE.call(this._programCache)
        while (MAP_SIZE.call(this._programCache) > MAX_CACHED_PROGRAMS && evictBudget-- > 0) {
            const oldest = MAP_KEYS.call(this._programCache).next().value
            MAP_DELETE.call(this._programCache, oldest)
            this.releaseProgram(oldest)
        }
    }

    /**
     * Delete a compiled program that no graph renders with.
     * @param {object} program - An entry of this.programs
     */
    releaseProgram(program) {
        const gl = this.gl
        if (!gl || !program) return
        SET_DELETE.call(this._builtPrograms, program)
        MAP_DELETE.call(this._programCache, program)
        if (Array.isArray(program.uniformBlocks)) {
            for (const block of ownItems(program.uniformBlocks)) {
                if (block?.buffer) {
                    gl.deleteBuffer(block.buffer)
                    block.buffer = null
                }
            }
        }
        if (program.handle) {
            this._warmVariants.delete(program.handle)
            gl.deleteProgram(program.handle)
            program.handle = null
        }
    }

    assertDeviceAlive() {
        if (this._buildLoss) throw this._buildLoss
        if (this.isContextLost || this.gl?.isContextLost?.()) {
            throw new Error('WebGL2 context lost during program build')
        }
    }

    cancelBuilds(error) {
        this._buildLoss = error
        for (const links of SET_VALUES.call(this._linkBatches)) {
            clearTimeout(links.timer)
            links.reject(error)
        }
        SET_CLEAR.call(this._linkBatches)
    }

    beginBuild() {
        return { jobs: [] }
    }

    // Submit all sources before querying any of them. A bad edit must not
    // wait for the driver's (much slower) link of an unrelated program.
    _linkPrograms(batch, job) {
        appendOwnArrayItem(batch.jobs, job)
        if (batch.ready) return batch.ready

        const gl = this.gl
        const status = this._parallelCompile?.COMPLETION_STATUS_KHR
        SET_ADD.call(this._linkBatches, batch)
        batch.ready = new Promise((resolve, reject) => {
            batch.reject = error => {
                // Transfer ownership before destroy() can lose the context.
                // Promise rejection handlers would run one turn too late.
                if (batch.linking && SET_SIZE.call(batch.linking)) {
                    const queue = this._retiring
                    if (!SET_SIZE.call(queue.links)) setTimeout(retireLinks, 100, gl, status, queue)
                    for (const { program, vertShader, fragShader } of ownItems(batch.jobs)) {
                        if (SET_HAS.call(batch.linking, program)) SET_ADD.call(queue.links, { program, vertShader, fragShader })
                    }
                }
                reject(error)
            }
            let shaders = true
            let pending
            const poll = () => {
                if (!SET_HAS.call(this._linkBatches, batch)) return
                try {
                    this.assertDeviceAlive()
                    if (batch.failure) throw batch.failure
                    if (status !== undefined) {
                        if (!pending) {
                            pending = new Set()
                            for (const j of ownItems(batch.jobs)) {
                                SET_ADD.call(pending, j.vertShader)
                                SET_ADD.call(pending, j.fragShader)
                            }
                        }
                        for (const handle of SET_VALUES.call(pending)) {
                            const done = shaders
                                ? gl.getShaderParameter(handle, status)
                                : gl.getProgramParameter(handle, status)
                            // A loss and restore can both happen between polls.
                            if (done === null) throw new Error('WebGL2 context lost during program build')
                            // Completion queries can cross the process boundary.
                            // One unfinished handle is enough to defer the batch.
                            if (!done) break
                            SET_DELETE.call(pending, handle)
                        }
                        if (SET_SIZE.call(pending)) {
                            batch.timer = setTimeout(poll, shaders ? 4 : 10)
                            return
                        }
                    }
                    if (shaders) {
                        for (const j of ownItems(batch.jobs)) {
                            this._checkShader(j.vertShader, j.vsSource, j.id)
                            this._checkShader(j.fragShader, j.source, j.id)
                        }
                        shaders = false
                        if (status !== undefined) batch.linking = pending
                        for (const j of ownItems(batch.jobs)) {
                            gl.linkProgram(j.program)
                            if (batch.linking) SET_ADD.call(batch.linking, j.program)
                        }
                        if (status !== undefined) {
                            poll()
                            return
                        }
                    }
                    SET_DELETE.call(this._linkBatches, batch)
                    resolve()
                } catch (error) {
                    SET_DELETE.call(this._linkBatches, batch)
                    batch.reject(error)
                }
            }
            // The graph submits its batch synchronously. Poll immediately
            // afterwards, even if timers are throttled in a background tab.
            queueMicrotask(poll)
        })
        return batch.ready
    }

    async compileProgram(id, spec) {
        const program = await this.buildProgram(id, spec)
        this.assertDeviceAlive()
        const previous = MAP_GET.call(this.programs, id)
        this.prepareProgram(program, spec)
        MAP_SET.call(this.programs, id, program)
        if (previous && previous !== program) {
            this.releaseProgram(previous)
        }
        return program
    }

    discardBuild(program) {
        if (program._fromCache) this.recycleProgram(program)
        else this.releaseProgram(program)
    }

    prepareProgram(program, spec) {
        SET_DELETE.call(this._builtPrograms, program)
        program._fromCache = false
        this._refreshProgramUniformLayouts(program, ownProp(spec, 'uniformLayout'))
        this.glErrorCheckFrames = GL_ERROR_CHECK_FRAMES
        this._glCheckThisFrame = true
    }

    async buildProgram(id, spec, batch = this.beginBuild()) {
        this.assertDeviceAlive()
        const gl = this.gl
        const programSpec = isPlainObject(spec) ? spec : {}

        // Check for missing shader source
        const rawSource = ownProp(programSpec, 'source') || ownProp(programSpec, 'glsl') || ownProp(programSpec, 'fragment')
        if (!rawSource) {
            const fault = new ShaderDiagnostic({
                code: 'ERR_SHADER_MISSING',
                backend: 'webgl2',
                stage: 'missing-source',
                program: id,
                detail: `Shader source missing for program '${id}'. You may need to regenerate the shader manifest.`
            })
            batch.failure ??= fault
            throw fault
        }

        // Snapshot defines, vertex, and uniformLayout once
        const rawDefines = ownProp(programSpec, 'defines')
        const defines = isPlainObject(rawDefines) ? rawDefines : {}
        const vertexSpec = ownProp(programSpec, 'vertex')
        const uniformLayout = ownProp(programSpec, 'uniformLayout')

        // Inject defines
        const source = this.injectDefines(rawSource, defines)

        // Compile vertex shader
        const rawVertex = vertexSpec && Object.keys(defines).length
            ? this.injectDefines(vertexSpec, defines)
            : vertexSpec
        const vsSource = rawVertex ? injectVertexClipGLSL(rawVertex) : DEFAULT_VERTEX_SHADER
        const usingDefaultVertex = !vertexSpec
        const cacheKey = this._programCacheKey(vsSource, source, usingDefaultVertex, uniformLayout)
        const contextLive = !this.isContextLost && !gl.isContextLost?.()

        if (contextLive) {
            const existing = MAP_GET.call(this.programs, id)
            if (existing && existing.handle && existing._cacheKey === cacheKey) {
                return existing
            }
            const cached = this._takeCachedProgram(cacheKey)
            if (cached) {
                SET_ADD.call(this._builtPrograms, cached)
                return cached
            }
        }

        let vertShader = null
        let fragShader = null
        let program = null
        let uniformBlocks = null

        try {
            vertShader = this.compileShader(gl.VERTEX_SHADER, vsSource, false)

            // Compile fragment shader
            fragShader = this.compileShader(gl.FRAGMENT_SHADER, source, false)

            // Link program
            program = gl.createProgram()
            if (program === null) {
                throw new Error(`Failed to create WebGL2 program '${safeFormatString(id)}'`)
            }
            gl.attachShader(program, vertShader)
            gl.attachShader(program, fragShader)

            if (usingDefaultVertex) {
                gl.bindAttribLocation(program, 0, 'a_position')
            }

            await this._linkPrograms(batch, { program, id, vertShader, vsSource, fragShader, source })
            this.assertDeviceAlive()

            if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
                const log = gl.getProgramInfoLog(program)
                throw new ShaderDiagnostic({
                    code: 'ERR_SHADER_LINK',
                    backend: 'webgl2',
                    stage: 'link',
                    program: id,
                    detail: log,
                    messages: parseGLSLInfoLog(log)
                })
            }

            // Deletion alone leaves shaders attached for the lifetime of a cached program.
            gl.detachShader(program, vertShader)
            gl.detachShader(program, fragShader)
            const linkedVert = vertShader
            vertShader = null
            gl.deleteShader(linkedVert)
            const linkedFrag = fragShader
            fragShader = null
            gl.deleteShader(linkedFrag)

            // Extract uniforms and attribute locations
            const uniforms = this.extractUniforms(program)
            uniformBlocks = this.extractUniformBlocks(program, { uniformLayout })
            const attributes = {
                a_position: gl.getAttribLocation(program, 'a_position'),
                aPosition: gl.getAttribLocation(program, 'aPosition')
            }

            const compiledProgram = {
                handle: program,
                uniforms,
                uniformBlocks,
                attributes,
                _cacheKey: cacheKey
            }
            program = null
            uniformBlocks = null

            SET_ADD.call(this._builtPrograms, compiledProgram)
            return compiledProgram
        } catch (error) {
            batch.failure ??= error
            const release = (remove, handle) => {
                if (!handle) return
                try {
                    remove.call(gl, handle)
                } catch {
                    // Preserve the build diagnostic and continue releasing the other handles.
                }
            }
            if (!batch.linking || !SET_HAS.call(batch.linking, program)) {
                release(gl.deleteShader, fragShader)
                release(gl.deleteShader, vertShader)
                release(gl.deleteProgram, program)
            }
            if (Array.isArray(uniformBlocks)) {
                for (const block of ownItems(uniformBlocks)) {
                    release(gl.deleteBuffer, block?.buffer)
                }
            }
            throw error
        }
    }

    compileShader(type, source, check = true) {
        const gl = this.gl
        const shader = gl.createShader(type)
        if (shader === null) throw new Error('Failed to create shader')
        try {
            gl.shaderSource(shader, source)
            gl.compileShader(shader)
            if (check) this._checkShader(shader, source)
            return shader
        } catch (error) {
            try {
                gl.deleteShader(shader)
            } catch {
                // Preserve the compilation diagnostic.
            }
            throw error
        }
    }

    _checkShader(shader, source, program) {
        const gl = this.gl
        if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return
        const log = gl.getShaderInfoLog(shader)
        console.error('[GLSL compile error]', log)
        console.error('[GLSL source]', source)
        throw new ShaderDiagnostic({
            code: 'ERR_SHADER_COMPILE',
            backend: 'webgl2',
            stage: 'compile',
            program,
            detail: log,
            messages: parseGLSLInfoLog(log),
            source
        })
    }

    injectDefines(source, defines) {
        if (!source) {
            throw new ShaderDiagnostic({
                code: 'ERR_SHADER_MISSING',
                backend: 'webgl2',
                stage: 'missing-source',
                detail: 'Shader source is missing. You may need to regenerate the shader manifest.'
            })
        }

        let injected = '#version 300 es\nprecision highp float;\nprecision highp int;\n'

        const safeDefines = isPlainObject(defines) ? defines : {}
        for (const { 0: key, 1: value } of ownItems(Object.entries(safeDefines))) {
            validateDefineEntry(key, value, 'webgl2')
            injected += `#define ${key} ${value}\n`
        }

        // Remove any existing active version directive from source without altering comments
        const cleaned = stripGlslVersionDirective(source)

        return injected + cleaned
    }

    extractUniforms(program) {
        const gl = this.gl
        const uniforms = Object.create(null)
        const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS)

        for (let i = 0; i < count; i++) {
            const info = gl.getActiveUniform(program, i)
            const location = gl.getUniformLocation(program, info.name)

            uniforms[info.name] = {
                location,
                type: info.type,
                size: info.size
            }

            // For array uniforms (e.g., "audioWaveform[0]"), also register without the [0] suffix
            if (info.name.endsWith('[0]')) {
                const baseName = info.name.slice(0, -3)
                uniforms[baseName] = uniforms[info.name]
            }
        }

        return uniforms
    }

    /**
     * Record a missing render target (FBO or MRT attachment) as a structured
     * diagnostic. The legacy console warning is unchanged and still
     * fires on every occurrence; the record is deduplicated per
     * kind|output|pass so per-frame rendering cannot grow it unboundedly.
     */
    _recordMissingRenderTarget(kind, outputId, passId) {
        if (!this._warnedMissingRenderTargets) this._warnedMissingRenderTargets = new Set()
        const key = `${kind}|${outputId}|${passId}`
        if (SET_HAS.call(this._warnedMissingRenderTargets, key)) return
        SET_ADD.call(this._warnedMissingRenderTargets, key)
        this.diagnostics.add({
            code: DIAGNOSTIC_CODES.MISSING_RENDER_TARGET,
            backend: 'webgl2',
            stage: 'render',
            kind,
            pass: passId,
            output: outputId
        })
    }

    extractUniformBlocks(program, spec) {
        const gl = this.gl
        const blocks = []
        const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORM_BLOCKS)
        if (!count || !spec.uniformLayout) return blocks

        const maxBlockSize = gl.getParameter(gl.MAX_UNIFORM_BLOCK_SIZE)
        try {
            for (let i = 0; i < count; i++) {
                const name = gl.getActiveUniformBlockName(program, i)
                if (!name) continue

                const declaredSize = gl.getActiveUniformBlockParameter(program, i, gl.UNIFORM_BLOCK_DATA_SIZE)
                const layoutSize = this.getPackedUniformLayoutSize(spec.uniformLayout)
                const size = Math.max(declaredSize, layoutSize)
                if (size > maxBlockSize) {
                    throw new ShaderDiagnostic({
                        code: DIAGNOSTIC_CODES.UNIFORM_BLOCK,
                        backend: 'webgl2',
                        stage: 'uniform-block',
                        detail: `Uniform block ${name} requires ${size} bytes; device limit is ${maxBlockSize}`,
                        messages: parseGLSLInfoLog(`Uniform block ${name} requires ${size} bytes; device limit is ${maxBlockSize}`),
                        program
                    })
                }

                const bindingPoint = blocks.length
                const buffer = gl.createBuffer()
                if (buffer === null) {
                    throw new Error(`Failed to create uniform buffer for block ${name}`)
                }
                try {
                    gl.bindBuffer(gl.UNIFORM_BUFFER, buffer)
                    gl.bufferData(gl.UNIFORM_BUFFER, size, gl.DYNAMIC_DRAW)
                    gl.bindBuffer(gl.UNIFORM_BUFFER, null)
                    gl.uniformBlockBinding(program, i, bindingPoint)
                } catch (error) {
                    try {
                        gl.bindBuffer(gl.UNIFORM_BUFFER, null)
                    } catch {
                        // Preserve original UBO error.
                    }
                    if (buffer) {
                        try {
                            gl.deleteBuffer(buffer)
                        } catch {
                            // Preserve original UBO error.
                        }
                    }
                    throw error
                }

                appendOwnArrayItem(blocks, {
                    name,
                    index: i,
                    bindingPoint,
                    buffer,
                    size,
                    layout: spec.uniformLayout
                })
            }
        } catch (error) {
            for (const block of ownItems(blocks)) {
                if (block?.buffer) {
                    try {
                        gl.deleteBuffer(block.buffer)
                    } catch {
                        // Preserve original UBO extraction error.
                    }
                }
            }
            throw error
        }

        return blocks
    }

    getPackedUniformLayoutSize(layout) {
        if (this._isByteLayout(layout)) {
            const entries = Object.hasOwn(layout, 'layout') ? layout.layout : undefined
            const structSize = Object.hasOwn(layout, 'structSize') ? layout.structSize : undefined
            return this._byteLayoutSize(entries, structSize)
        }
        const layoutArray = this.normalizePackedUniformLayout(layout)
        let maxSlot = 0
        const len = safeArrayLength(layoutArray)
        for (let i = 0; i < len; i++) {
            if (!Object.hasOwn(layoutArray, i)) continue
            const entry = layoutArray[i]
            const slot = ownProp(entry, 'slot')
            if (Number.isFinite(slot) && slot >= 0) {
                maxSlot = Math.max(maxSlot, slot)
            }
        }
        return (maxSlot + 1) * 16
    }

    normalizePackedUniformLayout(layout) {
        if (Array.isArray(layout)) {
            const len = safeArrayLength(layout)
            let needsCopy = len !== layout.length
            const filtered = []
            for (let i = 0; i < len; i++) {
                if (!Object.hasOwn(layout, i)) {
                    needsCopy = true
                    continue
                }
                const entry = layout[i]
                if (isPlainObject(entry)) {
                    appendOwnArrayItem(filtered, entry)
                } else {
                    needsCopy = true
                }
            }
            return needsCopy ? filtered : layout
        }
        if (!isPlainObject(layout)) return []

        const layoutArray = []
        for (const { 0: name, 1: spec } of ownItems(Object.entries(layout))) {
            if (!isPlainObject(spec)) continue
            appendOwnArrayItem(layoutArray, {
                name,
                slot: Object.hasOwn(spec, 'slot') ? spec.slot : undefined,
                components: Object.hasOwn(spec, 'components') ? spec.components : undefined
            })
        }
        return layoutArray
    }

    /**
     * The targets stay bound between neighbors that share them. A GPU that works in tiles loads
     * and stores them each time they are bound, which costs more than drawing a small mesh.
     */
    executePasses(passes, state) {
        const gl = this.gl
        this._keepsTargets = true
        try {
            super.executePasses(passes, state)
        } finally {
            this._keepsTargets = false
            this._keptFramebuffer = null
            gl.bindFramebuffer(gl.FRAMEBUFFER, null)
        }
    }

    /**
     * Link the draw variants against tiny targets with the same formats as the
     * graph. Allocate every framebuffer before issuing any draw, so checking a
     * later allocation cannot wait on the first use of an earlier program.
     */
    async warmupPasses(passes, state) {
        if (this._buildLoss || this.isContextLost) this.assertDeviceAlive()
        const gl = this.gl
        const pending = []
        const batch = new Map()
        // A single-target mesh leaves its depth buffer attached. A clear
        // using the same target therefore has both a first-frame and a
        // later depth variant. Each gets a distinct disposable target.
        const meshTargets = new Set()
        const converted = []
        for (const source of ownItems(passes)) {
            const pass = source.storageTextures || source.outputs?.outputBuffer
                ? this.convertComputeToRender(source) : source
            appendOwnArrayItem(converted, pass)
            if (pass.drawMode === 'triangles' && Object.keys(pass.outputs ?? {}).length === 1) {
                meshTargets.add(firstOutput(pass.outputs))
            }
        }
        // A recycled link keeps its variants. A new link under the same
        // program name has a different handle, even with identical source.
        for (const pass of ownItems(converted)) {
            const handle = this.programs.get(pass.program)?.handle
            if (!handle) continue
            const formats = []
            const keys = Object.keys(pass.outputs || {})
            for (const key of ownItems(keys)) {
                const id = pass.outputs[key]
                const surface = this.parseGlobalName(id)
                const actual = (surface && state.writeSurfaces?.[surface]) || id
                const original = this.textures.get(actual)
                if (!original && actual !== 'screen') break
                appendOwnArrayItem(formats, original?.format || 'rgba8')
            }
            if (!formats.length || formats.length !== keys.length) continue
            const mesh = pass.drawMode === 'triangles'
            const scene = state.scenePasses === true
            const test = mesh && !(scene && pass.depthWrite === false)
            const cull = mesh && scene ? pass.cullMode || 'back' : 'back'
            const blend = ownProp(pass, 'blend')
            const factor = i => Array.isArray(blend) && Object.hasOwn(blend, i)
                ? this.resolveBlendFactor(blend[i]) : gl.ONE
            const signature = [formats, formats.length > 1 || pass.drawBuffers > 1,
                pass.drawMode, mesh && pass.instanceCount != null, test, cull,
                blend ? [factor(0), factor(1)] : null]
            const add = depth => {
                const key = JSON.stringify([signature, depth])
                if (this._warmVariants.get(handle)?.has(key)) return
                if (!batch.has(handle)) batch.set(handle, new Set())
                const variants = batch.get(handle)
                if (variants.has(key)) return
                variants.add(key)
                appendOwnArrayItem(pending, { pass, handle, depth, formats, key })
            }
            add(mesh)
            if (!mesh && keys.length === 1 && meshTargets.has(firstOutput(pass.outputs))) add(true)
        }
        if (!pending.length) return
        this.assertDeviceAlive()
        const viewport = gl.getParameter(gl.VIEWPORT)
        const read = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING)
        const write = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING)
        const vao = gl.getParameter(gl.VERTEX_ARRAY_BINDING)
        const program = gl.getParameter(gl.CURRENT_PROGRAM)
        const caps = [gl.DEPTH_TEST, gl.CULL_FACE, gl.BLEND]
        const enabled = caps.map(cap => gl.isEnabled(cap))
        const clear = gl.getParameter(gl.COLOR_CLEAR_VALUE)
        const depth = gl.getParameter(gl.DEPTH_FUNC)
        const mask = gl.getParameter(gl.DEPTH_WRITEMASK)
        const front = gl.getParameter(gl.FRONT_FACE)
        const cull = gl.getParameter(gl.CULL_FACE_MODE)
        const renderbuffer = gl.getParameter(gl.RENDERBUFFER_BINDING)
        const blend = [gl.BLEND_SRC_RGB, gl.BLEND_DST_RGB, gl.BLEND_SRC_ALPHA, gl.BLEND_DST_ALPHA]
            .map(key => gl.getParameter(key))
        const active = gl.getParameter(gl.ACTIVE_TEXTURE)
        const bindings = []
        const samplers = new Map()
        const buffers = new Map()
        const uniformBuffer = gl.getParameter(gl.UNIFORM_BUFFER_BINDING)
        // Use the normal allocation and draw paths with private target maps.
        // Even a live MRT name containing a temporary id cannot be invalidated.
        const stage = Object.create(this)
        stage.textures = new Map(this.textures)
        stage.fbos = new Map()
        stage.mrtAttachments = new Map()
        stage.depthBuffers = new Map()
        stage._keptFramebuffer = null
        stage._keepsTargets = false
        // Bind the program's blocks read-only. Only real frames upload data.
        stage.bindUniformBlocks = (_, linked) => {
            for (const block of ownItems(linked.uniformBlocks || [])) {
                gl.bindBufferBase(gl.UNIFORM_BUFFER, block.bindingPoint, block.buffer)
            }
        }
        const targets = []
        const draws = []
        let serial = 0
        try {
            for (let i = 0; i < this.maxTextureUnits; i++) {
                gl.activeTexture(gl.TEXTURE0 + i)
                appendOwnArrayItem(bindings, [
                    gl.getParameter(gl.TEXTURE_BINDING_2D), gl.getParameter(gl.TEXTURE_BINDING_3D),
                    gl.getParameter(gl.TEXTURE_BINDING_CUBE_MAP)
                ])
            }
            gl.activeTexture(gl.TEXTURE0)
            for (const { pass, depth, formats } of ownItems(pending)) {
                const draw = { ...pass }
                const outputs = Object.create(null)
                const ids = []
                const handles = []
                for (const format of ownItems(formats)) {
                    let temp
                    do { temp = '__warmup_' + serial++ } while (stage.textures.has(temp))
                    const handle = stage.createTexture(temp, {
                        width: 1, height: 1, format, usage: ['render']
                    })
                    appendOwnArrayItem(targets, temp)
                    // Positional keys retain the attachment order without
                    // triggering compute conversion again in executePass.
                    outputs[ids.length] = temp
                    appendOwnArrayItem(ids, temp)
                    appendOwnArrayItem(handles, handle)
                }
                let fbo = stage.fbos.get(ids[0])
                if (ids.length > 1 || draw.drawBuffers > 1) {
                    let name = 'mrt_' + draw.id
                    for (const id of ownItems(ids)) name += '_' + id
                    fbo = stage.createMRTFBO(name, handles, ids)
                }
                if (depth) stage.ensureDepthBuffer(fbo, 1, 1)
                draw.outputs = outputs
                delete draw.storageTextures
                // Do not change the filtering of a live upscaler input.
                delete draw.samplerTypes
                delete draw.countUniform
                if (draw.instanceCount != null) draw.instanceCount = 1
                delete draw.viewport
                delete draw.viewportResolved
                draw.count = draw.drawMode === 'triangles' ? 3 : 1
                draw.uniforms = {}
                appendOwnArrayItem(draws, draw)
            }
            const frame = { ...state, globalUniforms: {} }
            // Snapshot before the first draw. A query between draws can
            // serialize the driver's work on the variants we just requested.
            for (const pass of ownItems(draws)) {
                const linked = this.programs.get(pass.program)
                if (!linked || samplers.has(linked)) continue
                const saved = new Map()
                samplers.set(linked, saved)
                for (const entry of ownItems(Object.values(linked.uniforms || {}))) {
                    if (entry.type === gl.SAMPLER_2D || entry.type === gl.SAMPLER_3D || entry.type === gl.SAMPLER_CUBE) {
                        saved.set(entry.location, gl.getUniform(linked.handle, entry.location))
                    }
                }
                for (const block of ownItems(linked.uniformBlocks || [])) {
                    const index = block.bindingPoint
                    if (buffers.has(index)) continue
                    buffers.set(index, {
                        handle: gl.getIndexedParameter(gl.UNIFORM_BUFFER_BINDING, index),
                        start: gl.getIndexedParameter(gl.UNIFORM_BUFFER_START, index),
                        size: gl.getIndexedParameter(gl.UNIFORM_BUFFER_SIZE, index)
                    })
                }
            }
            stage._glCheckThisFrame = false
            for (const pass of ownItems(draws)) stage.executePass(pass, frame)
        } finally {
            for (const id of ownItems(targets)) stage.destroyTexture(id)
            for (const [linked, saved] of samplers) {
                if (!saved.size) continue
                gl.useProgram(linked.handle)
                for (const [location, value] of saved) gl.uniform1i(location, value)
            }
            for (const [index, saved] of buffers) {
                if (saved.size) gl.bindBufferRange(gl.UNIFORM_BUFFER, index, saved.handle, saved.start, saved.size)
                else gl.bindBufferBase(gl.UNIFORM_BUFFER, index, saved.handle)
            }
            if (buffers.size) gl.bindBuffer(gl.UNIFORM_BUFFER, uniformBuffer)
            for (let i = 0; i < bindings.length; i++) {
                gl.activeTexture(gl.TEXTURE0 + i)
                gl.bindTexture(gl.TEXTURE_2D, bindings[i][0])
                gl.bindTexture(gl.TEXTURE_3D, bindings[i][1])
                gl.bindTexture(gl.TEXTURE_CUBE_MAP, bindings[i][2])
            }
            gl.activeTexture(active)
            gl.bindRenderbuffer(gl.RENDERBUFFER, renderbuffer)
            gl.clearColor(clear[0], clear[1], clear[2], clear[3])
            gl.blendFuncSeparate(blend[0], blend[1], blend[2], blend[3])
            gl.depthFunc(depth)
            gl.depthMask(mask)
            gl.frontFace(front)
            gl.cullFace(cull)
            gl.bindFramebuffer(gl.READ_FRAMEBUFFER, read)
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, write)
            gl.useProgram(program)
            gl.bindVertexArray(vao)
            gl.viewport(viewport[0], viewport[1], viewport[2], viewport[3])
            for (let i = 0; i < caps.length; i++) {
                if (enabled[i]) gl.enable(caps[i])
                else gl.disable(caps[i])
            }
        }
        await this.waitForIdle(true)
        this.assertDeviceAlive()
        // A signalled fence can also follow a rejected draw. Check once
        // after retirement, never between draws or on a cache hit.
        if (gl.getError() !== gl.NO_ERROR) return
        // Only a completed batch can avoid work on a later compile. Do not
        // publish results for programs replaced or released during the wait.
        for (const { pass, handle, key } of ownItems(pending)) {
            if (this.programs.get(pass.program)?.handle !== handle) continue
            if (!this._warmVariants.has(handle)) this._warmVariants.set(handle, new Set())
            this._warmVariants.get(handle).add(key)
        }
    }

    executePass(pass, state) {
        const gl = this.gl

        // Error checking is armed only for the first frames after a compile
        // or allocation — gl.getError() is a synchronous pipeline flush, far
        // too expensive to run per pass in steady state (see
        // GL_ERROR_CHECK_FRAMES). Reads the frame-latched flag so the whole
        // frame (including present(), which runs after endFrame()) agrees.
        const checkGLErrors = this._glCheckThisFrame

        if (checkGLErrors) {
            // Clear any pending WebGL errors from previous operations
            // This ensures we only report errors from THIS pass
            let maxErrorDrain = 100
            while (gl.getError() !== gl.NO_ERROR && maxErrorDrain-- > 0) { /* drain */ }
        }

        // WebGL2 GPGPU: Convert passes with compute-style conventions to render passes
        // Compute shaders don't exist in WebGL2, so we use fragment shaders
        // with fullscreen triangles as a GPGPU fallback
        const needsConversion = pass.storageTextures || (pass.outputs && pass.outputs.outputBuffer)
        const effectivePass = needsConversion ? this.convertComputeToRender(pass) : pass

        // The scene renderer marks the frame state of its own passes.
        const scenePass = state?.scenePasses === true

        const program = MAP_GET.call(this.programs, effectivePass.program)

        if (!program) {
            console.error(`Program ${effectivePass.program} not found for pass ${effectivePass.id}`)
            throw {
                code: 'ERR_PROGRAM_NOT_FOUND',
                pass: effectivePass.id,
                program: effectivePass.program
            }
        }

        // Use program
        gl.useProgram(program.handle)

        // Check for MRT (Multiple Render Targets)
        const outputKeys = Object.keys(effectivePass.outputs || {})
        const isMRT = effectivePass.drawBuffers > 1 || outputKeys.length > 1

        let fbo = null
        let viewportTex = null
        let outputId = null  // Track primary output for reference (used by points draw mode)

        // Track actual number of MRT attachments for drawBuffers call
        let mrtAttachmentCount = 0

        if (isMRT) {
            // MRT pass - bind multiple outputs
            const textures = []
            const resolvedOutputIds = []

            for (const outputKey of ownItems(outputKeys)) {
                let currentOutputId = effectivePass.outputs[outputKey]

                // Resolve global surface to current write buffer
                const globalName = this.parseGlobalName(currentOutputId)
                if (globalName) {
                    if (state.writeSurfaces && state.writeSurfaces[globalName]) {
                        currentOutputId = state.writeSurfaces[globalName]
                    }
                }

                // Track first output as primary reference
                if (!outputId) outputId = currentOutputId

                appendOwnArrayItem(resolvedOutputIds, currentOutputId)
                const tex = MAP_GET.call(this.textures, currentOutputId)

                // Face selection below is guarded by !isMRT, so an MRT pass
                // aimed at a cube map would render every attachment into
                // whichever face createMRTFBO happened to attach (+X) — wrong
                // pixels, no diagnostic. Only single-output passes can name a
                // face via cubeFace, so reject the MRT case outright.
                if (tex?.cube) {
                    throw new Error(
                        `Pass '${effectivePass.id}' targets cube texture '${currentOutputId}' from a multiple-render-target pass. ` +
                        'Cube render targets are supported only on single-output passes, which select a face via cubeFace.'
                    )
                }

                if (tex) {
                    appendOwnArrayItem(textures, tex.handle)
                    if (!viewportTex) viewportTex = tex
                } else {
                    console.warn(`[executePass MRT] Texture not found for ${currentOutputId} in pass ${effectivePass.id}`)
                    this._recordMissingRenderTarget('mrt', currentOutputId, effectivePass.id)
                }
            }

            if (textures.length > 0) {
                // Create unique ID for this MRT configuration
                let mrtId = `mrt_${effectivePass.id}`
                for (const id of ownItems(resolvedOutputIds)) mrtId += '_' + (id ?? '')
                fbo = this.createMRTFBO(mrtId, textures, resolvedOutputIds)
                mrtAttachmentCount = textures.length
            }
        } else {
            // Single output pass
            outputId = firstOutput(effectivePass.outputs)

            // Resolve global surface to current write buffer
            const globalName = this.parseGlobalName(outputId)
            if (globalName) {
                if (state.writeSurfaces && state.writeSurfaces[globalName]) {
                    outputId = state.writeSurfaces[globalName]
                }
            }

            fbo = MAP_GET.call(this.fbos, outputId)
            if (!fbo && outputId === 'screen') refuseScreenOutput(this.colorOutput, effectivePass.id)
            if (!fbo && outputId !== 'screen') {
                console.warn(`[executePass] FBO not found for ${outputId} in pass ${effectivePass.id}`)
                this._recordMissingRenderTarget('fbo', outputId, effectivePass.id)
            }

            viewportTex = MAP_GET.call(this.textures, outputId)
        }

        const kept = Boolean(fbo) && fbo === this._keptFramebuffer
        if (!kept) gl.bindFramebuffer(gl.FRAMEBUFFER, fbo || null)
        if (this._keepsTargets) this._keptFramebuffer = fbo

        // Cube-map render targets share one framebuffer. Select the requested
        // face immediately after binding it; subsequent mesh depth attachment
        // setup and fullscreen lighting both operate on this face.
        if (!isMRT && viewportTex?.cube && fbo) {
            const face = effectivePass.cubeFace
            if (!Number.isInteger(face) || face < 0 || face > 5) {
                throw {
                    code: 'ERR_INVALID_CUBE_FACE',
                    pass: effectivePass.id,
                    texture: outputId,
                    face
                }
            }
            gl.framebufferTexture2D(
                gl.FRAMEBUFFER,
                gl.COLOR_ATTACHMENT0,
                gl.TEXTURE_CUBE_MAP_POSITIVE_X + face,
                viewportTex.handle,
                0
            )
        }

        // For MRT, we need to call drawBuffers again after binding the FBO
        // Use actual attachment count, not outputKeys.length, in case some textures weren't found
        if (isMRT && fbo && mrtAttachmentCount > 0 && !kept) {
            const drawBuffers = []
            for (let i = 0; i < mrtAttachmentCount; i++) {
                appendOwnArrayItem(drawBuffers, gl.COLOR_ATTACHMENT0 + i)
            }
            gl.drawBuffers(drawBuffers)
        }

        // Set viewport: honor authored pass viewport (pipeline-resolved numbers
        // take precedence over a raw spec) for both texture outputs and screen,
        // falling back to target texture dimensions or the drawing buffer.
        const viewport = effectivePass.viewportResolved || effectivePass.viewport
        if (viewport) {
            gl.viewport(viewport.x, viewport.y, viewport.w, viewport.h)
        } else if (viewportTex) {
            gl.viewport(0, 0, viewportTex.width, viewportTex.height)
        } else {
            gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight)
        }

        // Clear bound colour attachments to transparent black when requested,
        // matching WebGPU's render-pass colour loadOp for both effect and scene passes.
        if (effectivePass.clear) {
            gl.clearColor(0, 0, 0, 0)
            gl.clear(gl.COLOR_BUFFER_BIT)
        }

        // Bind input textures
        this.bindTextures(effectivePass, program, state)

        // Bind uniforms
        this.bindUniforms(effectivePass, program, state)
        this.bindUniformBlocks(effectivePass, program, state)

        // Handle Blending
        const blend = ownProp(effectivePass, 'blend')
        if (blend) {
            gl.enable(gl.BLEND)
            if (Array.isArray(blend)) {
                const srcFactor = this.resolveBlendFactor(Object.hasOwn(blend, 0) ? blend[0] : undefined)
                const dstFactor = this.resolveBlendFactor(Object.hasOwn(blend, 1) ? blend[1] : undefined)
                gl.blendFunc(srcFactor, dstFactor)
            } else {
                // Default to additive
                gl.blendFunc(gl.ONE, gl.ONE)
            }
        } else {
            gl.disable(gl.BLEND)
        }

        // Draw
        if (effectivePass.drawMode === 'points') {
            let count = effectivePass.count || 1000
            if (count === 'auto' || count === 'screen' || count === 'input') {
                // Determine count based on mode
                let refTex = null

                if (count === 'input' && effectivePass.inputs) {
                    // For particle systems, prefer xyzTex (state texture) over inputTex
                    const stateInputId = effectivePass.inputs.xyzTex || effectivePass.inputs.inputTex
                    if (stateInputId) {
                        const inputGlobalName = this.parseGlobalName(stateInputId)
                        if (inputGlobalName) {
                            const surfaceTex = state.surfaces?.[inputGlobalName]
                            if (surfaceTex) {
                                refTex = surfaceTex
                            }
                        } else {
                            refTex = MAP_GET.call(this.textures, stateInputId)
                        }
                    }
                } else {
                    // Use output texture dimensions (auto) or screen
                    const tex = MAP_GET.call(this.textures, outputId)
                    refTex = tex
                }

                if (refTex && refTex.width && refTex.height) {
                    count = refTex.width * refTex.height
                } else {
                    count = gl.drawingBufferWidth * gl.drawingBufferHeight
                }
            }

            gl.bindVertexArray(this.emptyVAO)
            gl.drawArrays(gl.POINTS, 0, count)
            gl.bindVertexArray(null)
        } else if (effectivePass.drawMode === 'billboards') {
            // Billboard mode: 6 vertices per particle (2 triangles = 1 quad)
            let count = effectivePass.count || 1000
            if (count === 'auto' || count === 'screen' || count === 'input') {
                // Determine particle count based on mode
                let refTex = null

                if (count === 'input' && effectivePass.inputs && effectivePass.inputs.xyzTex) {
                    // Use xyz state texture dimensions
                    const inputId = effectivePass.inputs.xyzTex
                    const inputGlobalName = this.parseGlobalName(inputId)
                    if (inputGlobalName) {
                        const surfaceTex = state.surfaces?.[inputGlobalName]
                        if (surfaceTex) {
                            refTex = surfaceTex
                        }
                    } else {
                        refTex = MAP_GET.call(this.textures, inputId)
                    }
                } else {
                    // Use output texture dimensions (auto) or screen
                    const tex = MAP_GET.call(this.textures, outputId)
                    refTex = tex
                }

                if (refTex && refTex.width && refTex.height) {
                    count = refTex.width * refTex.height
                } else {
                    count = gl.drawingBufferWidth * gl.drawingBufferHeight
                }
            }

            // 6 vertices per particle for billboard quads
            gl.bindVertexArray(this.emptyVAO)
            gl.drawArrays(gl.TRIANGLES, 0, count * 6)
            gl.bindVertexArray(null)
        } else if (effectivePass.drawMode === 'triangles') {
            // Validate instanced draw count before mutating GL state.
            let instanceCount = null
            const rawInstanceCount = ownProp(effectivePass, 'instanceCount')
            if (rawInstanceCount !== undefined) {
                if (!Number.isSafeInteger(rawInstanceCount) || rawInstanceCount < 1) {
                    throw new RangeError(
                        `WebGL2Backend: pass '${safeFormatString(effectivePass.id)}' instanceCount must be a positive integer, got ${safeFormatString(rawInstanceCount)}`
                    )
                }
                instanceCount = rawInstanceCount
            }

            // Triangle mesh mode: vertices read from mesh textures
            // Enable proper 3D rendering state: depth test + back-face culling

            // Get viewport dimensions for depth buffer
            const vpWidth = viewportTex?.width || gl.drawingBufferWidth
            const vpHeight = viewportTex?.height || gl.drawingBufferHeight

            // Forward scene draws sample opaque depth in the fragment shader.
            const useDepth = !(scenePass && effectivePass.depthWrite === false)
            if (useDepth && fbo) {
                this.ensureDepthBuffer(fbo, vpWidth, vpHeight)
                // Initial depth allocation unbinds the framebuffer.
                gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
            }

            if (useDepth) {
                gl.enable(gl.DEPTH_TEST)
                gl.depthFunc(gl.LESS)
                gl.depthMask(true)
            } else {
                gl.disable(gl.DEPTH_TEST)
            }

            // A scene pass states its cull mode. Mirrored cameras reverse
            // winding, and reflection passes request two-sided rasterization
            // so their geometry remains consistent with WebGPU's MRT path and
            // closed meshes do not disappear. A pass of an effect definition
            // culls back faces: for it this backend does not read `cullMode`,
            // which is the stable behaviour.
            const cullMode = scenePass ? effectivePass.cullMode : 'back'
            if (cullMode === 'none') {
                gl.disable(gl.CULL_FACE)
            } else {
                gl.enable(gl.CULL_FACE)
                gl.frontFace(gl.CCW)
                gl.cullFace(cullMode === 'front' ? gl.FRONT : gl.BACK)
            }

            // Clear depth unless a scene pass opts out. Batched mesh passes
            // set clear:false for all but the first. A pass of an effect
            // definition (e.g. render/meshRender) clears each time, the stable
            // behaviour, otherwise stale depth from prior frames breaks
            // occlusion.
            if (useDepth && (!scenePass || effectivePass.clear !== false)) {
                gl.clear(gl.DEPTH_BUFFER_BIT)
            }

            let count = effectivePass.count || 3  // Default to 1 triangle

            // Check if countUniform is specified - read count from uniforms at runtime
            if (effectivePass.countUniform) {
                const uniformName = effectivePass.countUniform
                // Look up in pass uniforms, then state globalUniforms
                let uniformValue = effectivePass.uniforms?.[uniformName]
                if (uniformValue === undefined) {
                    uniformValue = state.globalUniforms?.[uniformName]
                }
                if (typeof uniformValue === 'number' && uniformValue > 0) {
                    count = uniformValue
                }
            }
            if (count === 'auto' || count === 'screen' || count === 'input') {
                // Derive vertex count from mesh position texture
                let refTex = null
                if (effectivePass.inputs) {
                    const meshInputId = effectivePass.inputs.meshPositions || effectivePass.inputs.inputTex
                    if (meshInputId) {
                        refTex = MAP_GET.call(this.textures, meshInputId)
                        if (!refTex) {
                            // Try unscoped name (strip chain or element-id scope suffix)
                            const unscopedId = meshInputId.replace(/(?:_chain_\d+|_id_.+)$/, '')
                            if (unscopedId !== meshInputId) {
                                refTex = MAP_GET.call(this.textures, unscopedId)
                            }
                        }
                        if (!refTex) {
                            const inputGlobalName = this.parseGlobalName(meshInputId)
                            if (inputGlobalName) {
                                refTex = state.surfaces?.[inputGlobalName]
                            }
                        }
                    }
                }
                if (refTex && refTex.width && refTex.height) {
                    count = refTex.width * refTex.height
                } else {
                    count = 3  // Fallback to 1 triangle
                }
            }
            gl.bindVertexArray(this.emptyVAO)
            if (instanceCount !== null) {
                gl.drawArraysInstanced(gl.TRIANGLES, 0, count, instanceCount)
            } else {
                gl.drawArrays(gl.TRIANGLES, 0, count)
            }
            gl.bindVertexArray(null)

            // Restore GL state for subsequent 2D passes
            gl.disable(gl.DEPTH_TEST)
            gl.disable(gl.CULL_FACE)
        } else {
            // Both preview upscalers bind a single source. Match the linear
            // WebGPU sampler without changing subsequent passes.
            const magnify = effectivePass.program === 'blit'
                ? effectivePass.samplerTypes?.srcSampler === 'default'
                : effectivePass.effectNamespace === 'filter' && effectivePass.effectFunc === 'texture' &&
                    effectivePass.samplerTypes?.u_sampler === 'default'
            gl.bindVertexArray(this.fullscreenVAO)
            if (magnify) gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
            try {
                gl.drawArrays(gl.TRIANGLES, 0, FULLSCREEN_TRIANGLE_VERTEX_COUNT)
            } finally {
                if (magnify) gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
                gl.bindVertexArray(null)
            }
        }

        if (checkGLErrors) {
            // Check for errors - drain all errors from the queue
            let error = gl.getError()
            let maxErrorLog = 100
            while (error !== gl.NO_ERROR && maxErrorLog-- > 0) {
                // Build detailed error context
                const outputId = firstOutput(effectivePass.outputs) || 'unknown'
                let inputIds = effectivePass.inputs ? '' : 'none'
                for (const { 0: key, 1: value } of ownItems(Object.entries(effectivePass.inputs || {}))) {
                    if (inputIds) inputIds += ', '
                    inputIds += `${key}=${value}`
                }
                console.error(`WebGL Error ${error} in pass ${effectivePass.id} (effect: ${effectivePass.effectKey || 'unknown'}, program: ${effectivePass.program}, output: ${outputId}, inputs: ${inputIds})`)
                this.diagnostics.add({
                    code: DIAGNOSTIC_CODES.GL_ERROR,
                    backend: 'webgl2',
                    stage: 'render',
                    pass: effectivePass.id,
                    effect: effectivePass.effectKey || 'unknown',
                    program: effectivePass.program,
                    output: outputId,
                    error
                })
                error = gl.getError()
            }
        }

        // Unbind
        if (!this._keepsTargets) gl.bindFramebuffer(gl.FRAMEBUFFER, null)
        gl.useProgram(null)
        gl.disable(gl.BLEND)
    }

    /**
     * Convert a compute pass to a GPGPU render pass for WebGL2 fallback
     * WebGL2 doesn't support compute shaders, so we use fragment shaders
     * with fullscreen triangles to achieve similar functionality.
     */
    convertComputeToRender(pass) {
        // Create a render-equivalent pass
        const renderPass = {
            ...pass,
            type: 'render',
            _originalType: 'compute'
        }

        // Map compute outputs to render outputs
        // Compute shaders typically write to storage buffers/textures
        // For GPGPU, we write to framebuffer color attachments
        renderPass.outputs = {}
        if (pass.storageTextures) {
            for (const { 0: key, 1: texId } of ownItems(Object.entries(pass.storageTextures))) {
                // Map storage texture to render output
                renderPass.outputs[key] = texId
            }
        }

        // If outputs exist but use compute conventions (outputBuffer -> fragColor)
        if (pass.outputs && Object.keys(pass.outputs).length > 0) {
            for (const { 0: key, 1: texId } of ownItems(Object.entries(pass.outputs))) {
                // Normalize output names
                const normalizedKey = key === 'outputBuffer' ? 'color' : key
                renderPass.outputs[normalizedKey] = texId
            }
        }

        // Ensure we have at least one output
        if (Object.keys(renderPass.outputs).length === 0) {
            renderPass.outputs = { color: 'outputTex' }
        }

        return renderPass
    }

    bindTextures(pass, program, state) {
        const gl = this.gl
        let unit = 0
        const inputs = pass.inputs || {}

        for (const { 0: samplerName, 1: texId } of ownItems(Object.entries(inputs))) {
            if (unit >= this.maxTextureUnits) {
                throw {
                    code: 'ERR_TOO_MANY_TEXTURES',
                    pass: pass.id,
                    limit: this.maxTextureUnits
                }
            }

            // Get texture from state or textures map
            let texture
            let texInfo
            const globalName = this.parseGlobalName(texId)
            if (globalName) {
                // Check scoped name first (e.g., "global_mesh0_positions_chain_0")
                texInfo = MAP_GET.call(this.textures, texId)
                texture = texInfo?.handle

                // Fall back to unscoped name for externally uploaded textures (mesh data).
                // The expander adds chain or element-id scope suffixes (_chain_N, _id_...)
                // but mesh uploads use the base name (global_mesh0_positions).
                if (!texture) {
                    const unscopedId = texId.replace(/(?:_chain_\d+|_id_.+)$/, '')
                    if (unscopedId !== texId) {
                        texInfo = MAP_GET.call(this.textures, unscopedId)
                        texture = texInfo?.handle
                    }
                }

                // If not found, check surfaces (ping-pong render targets)
                if (!texture) {
                    texture = state.surfaces?.[globalName]?.handle
                }
            } else {
                texInfo = MAP_GET.call(this.textures, texId)
                texture = texInfo?.handle
            }

            // If texture is missing, use default texture (transparent black)
            // This handles cases where a pipeline reads from an uninitialized surface
            // (e.g. reading o0 before writing to it) without crashing or warning.
            if (!texture) {
                texture = this.defaultTexture
            }

            // Select the texture target from the registered texture shape.
            const is3D = texInfo?.is3D
            const isCube = texInfo?.cube

            gl.activeTexture(gl.TEXTURE0 + unit)
            gl.bindTexture(
                is3D ? gl.TEXTURE_3D : (isCube ? gl.TEXTURE_CUBE_MAP : gl.TEXTURE_2D),
                texture || null
            )

            // Bind sampler uniform
            const programUniforms = program?.uniforms && typeof program.uniforms === 'object' ? program.uniforms : null
            const uniform = programUniforms && Object.hasOwn(programUniforms, samplerName) ? programUniforms[samplerName] : null
            if (uniform) {
                gl.uniform1i(uniform.location, unit)
            }

            unit++
        }

        // A declared sampler that the pass lists no input for gets the default
        // texture (transparent black), as WebGPU binds its dummy texture. Left
        // alone it would keep unit 0 and sample the first input instead.
        if (program?.uniforms && typeof program.uniforms === 'object') {
            for (const name in program.uniforms) {
                if (!Object.hasOwn(program.uniforms, name)) continue
                if (Object.hasOwn(inputs, name) || name.endsWith(']')) continue
                const uniform = program.uniforms[name]
                if (uniform.type !== gl.SAMPLER_2D || uniform.size !== 1) continue
                if (unit >= this.maxTextureUnits) break
                gl.activeTexture(gl.TEXTURE0 + unit)
                gl.bindTexture(gl.TEXTURE_2D, this.defaultTexture)
                gl.uniform1i(uniform.location, unit)
                unit++
            }
        }
    }

    bindUniforms(pass, program, state) {
        const gl = this.gl
        const programUniforms = program?.uniforms && typeof program.uniforms === 'object' ? program.uniforms : null
        if (!programUniforms) return
        // A scene pass gives a typed array for a vector uniform (see _setUniform).
        const typedVectors = state.scenePasses === true
        // Under the legacy 1.x edition on WebGL2, non-conditional int uniforms
        // keep 1.x WebIDL ToInt32 truncation instead of Math.round; conditional
        // selectors (legacyRound) and 2.x programs keep Math.round.
        const legacy1x = isLegacy1xEdition(state?.graph)

        // Bind pass uniforms first (from DSL/effect defaults, includes resolved oscillators)
        if (pass.uniforms) {
            for (const name in pass.uniforms) {
                if (!Object.hasOwn(pass.uniforms, name)) continue
                const uniform = Object.hasOwn(programUniforms, name) ? programUniforms[name] : null
                if (!uniform) continue
                const value = pass.uniforms[name]
                if (value === undefined || value === null) continue
                const rawSpec = pass.uniformSpecs && Object.hasOwn(pass.uniformSpecs, name) ? pass.uniformSpecs[name] : null
                const truncateInt = legacy1x && !ownProp(rawSpec, 'legacyRound')
                this._setUniform(gl, uniform, value, typedVectors, truncateInt)
            }
        }

        // Then bind globalUniforms (time, resolution, etc.) but SKIP any already in pass.uniforms
        // Pass uniforms take precedence because they contain resolved automation values (oscillators, midi, audio)
        if (state.globalUniforms) {
            for (const name in state.globalUniforms) {
                if (!Object.hasOwn(state.globalUniforms, name)) continue
                // Skip if pass.uniforms already set this - pass.uniforms has the resolved oscillator value
                if (pass.uniforms && Object.hasOwn(pass.uniforms, name)) continue
                const uniform = Object.hasOwn(programUniforms, name) ? programUniforms[name] : null
                if (!uniform) continue
                const value = state.globalUniforms[name]
                if (value === undefined || value === null) continue
                this._setUniform(gl, uniform, value, typedVectors, legacy1x)
            }
        }
    }

    bindUniformBlocks(pass, program, state) {
        if (!program.uniformBlocks || program.uniformBlocks.length === 0) return

        const gl = this.gl
        const merged = this._mergedUniforms
        const mergedKeys = this._mergedUniformKeys

        for (let i = 0; i < mergedKeys.length; i++) {
            merged[mergedKeys[i]] = undefined
        }
        mergedKeys.length = 0

        if (pass.uniforms) {
            for (const key in pass.uniforms) {
                if (!Object.hasOwn(pass.uniforms, key)) continue
                const val = pass.uniforms[key]
                if (val !== undefined) {
                    merged[key] = val
                    appendOwnArrayItem(mergedKeys, key)
                }
            }
        }

        if (state.globalUniforms) {
            for (const key in state.globalUniforms) {
                if (!Object.hasOwn(state.globalUniforms, key)) continue
                if (pass.uniforms && Object.hasOwn(pass.uniforms, key)) continue
                const val = state.globalUniforms[key]
                if (val !== undefined) {
                    if (merged[key] === undefined) {
                        appendOwnArrayItem(mergedKeys, key)
                    }
                    merged[key] = val
                }
            }
        }

        const blockLen = safeArrayLength(program.uniformBlocks)
        for (let i = 0; i < blockLen; i++) {
            if (!Object.hasOwn(program.uniformBlocks, i)) continue
            const block = program.uniformBlocks[i]
            if (!isPlainObject(block)) continue
            const data = this.packUniformsWithLayout(merged, block.layout, block.size)
            gl.bindBuffer(gl.UNIFORM_BUFFER, block.buffer)
            gl.bufferSubData(gl.UNIFORM_BUFFER, 0, data)
            gl.bindBufferBase(gl.UNIFORM_BUFFER, block.bindingPoint, block.buffer)
        }
        gl.bindBuffer(gl.UNIFORM_BUFFER, null)
    }

    _resolveUniformAlias(name, uniforms, { includeChannelCount = false } = {}) {
        if (typeof name !== 'string') return undefined
        const hasRecord = isPlainObject(uniforms)
        if (hasRecord && Object.hasOwn(uniforms, name)) {
            const direct = uniforms[name]
            if (direct !== undefined) return direct
        }
        if ((name === 'width' || name === 'height') && hasRecord && Object.hasOwn(uniforms, 'resolution')) {
            const resolution = uniforms.resolution
            const idx = name === 'width' ? 0 : 1
            if (Array.isArray(resolution)) {
                if (idx < safeArrayLength(resolution) && Object.hasOwn(resolution, idx)) {
                    return resolution[idx]
                }
            } else {
                const viewLen = numericViewLength(resolution)
                if (viewLen > idx) return typedArrayAt.call(resolution, idx)
            }
        }
        if (name === 'channels') return 4.0
        if (includeChannelCount && name === 'channelCount') return 4.0
        return undefined
    }

    packUniformsWithLayout(uniforms, layout, minSize = 0) {
        const byteEntries = this._byteLayoutEntries(layout)
        if (byteEntries !== null) {
            return this.packUniformsWithByteLayout(uniforms, byteEntries, minSize)
        }

        let maxSlot = 0
        const resolvedEntries = []
        if (Array.isArray(layout)) {
            const len = safeArrayLength(layout)
            for (let idx = 0; idx < len; idx++) {
                if (!Object.hasOwn(layout, idx)) continue
                const entry = layout[idx]
                if (!isPlainObject(entry)) continue
                const slot = Object.hasOwn(entry, 'slot') ? entry.slot : undefined
                if (!this._isValidPackedSlot(slot)) continue
                maxSlot = Math.max(maxSlot, slot)
                const components = Object.hasOwn(entry, 'components') ? entry.components : undefined
                const compOff = this._packedComponentOffset(components)
                if (compOff < 0) continue
                const name = Object.hasOwn(entry, 'name') ? entry.name : undefined
                appendOwnArrayItem(resolvedEntries, { slot, compOff, count: components.length, name })
            }
        } else if (isPlainObject(layout)) {
            for (const { 0: name, 1: spec } of ownItems(Object.entries(layout))) {
                if (!isPlainObject(spec)) continue
                const slot = Object.hasOwn(spec, 'slot') ? spec.slot : undefined
                if (!this._isValidPackedSlot(slot)) continue
                maxSlot = Math.max(maxSlot, slot)
                const components = Object.hasOwn(spec, 'components') ? spec.components : undefined
                const compOff = this._packedComponentOffset(components)
                if (compOff < 0) continue
                appendOwnArrayItem(resolvedEntries, { slot, compOff, count: components.length, name })
            }
        }

        const bufferSize = Math.max(minSize, (maxSlot + 1) * 16)
        if (bufferSize > this._packedUniformBuffer.byteLength) {
            this._packedUniformBuffer = new ArrayBuffer(bufferSize)
            this._packedUniformView = new DataView(this._packedUniformBuffer)
            this._packedUniformBytes = new Uint8Array(this._packedUniformBuffer)
        }

        const bytes = this._packedUniformBytes
        const view = this._packedUniformView
        bytes.fill(0, 0, bufferSize)

        for (let e = 0; e < resolvedEntries.length; e++) {
            const { slot, compOff, count, name } = resolvedEntries[e]
            const value = this._resolveUniformAlias(name, uniforms)
            if (value === undefined || value === null) continue

            const offset = slot * 16 + compOff
            if (count === 1) {
                if (typeof value === 'boolean') {
                    view.setFloat32(offset, value ? 1.0 : 0.0, true)
                } else if (typeof value === 'number') {
                    view.setFloat32(offset, value, true)
                }
            } else if (Array.isArray(value)) {
                const writeCount = Math.min(safeArrayLength(value), count)
                for (let i = 0; i < writeCount; i++) {
                    if (!Object.hasOwn(value, i)) continue
                    const raw = value[i]
                    if (typeof raw === 'number' || typeof raw === 'boolean') {
                        view.setFloat32(offset + i * 4, Number(raw), true)
                    }
                }
            } else {
                const viewLen = numericViewLength(value)
                if (viewLen >= 0) {
                    const writeCount = Math.min(viewLen, count)
                    for (let i = 0; i < writeCount; i++) {
                        const raw = typedArrayAt.call(value, i)
                        if (typeof raw === 'number') {
                            view.setFloat32(offset + i * 4, raw, true)
                        }
                    }
                } else if (typeof value === 'number') {
                    view.setFloat32(offset, value, true)
                }
            }
        }

        return bytes.subarray(0, bufferSize)
    }

    packUniformsWithByteLayout(uniforms, layout, minSize = 0) {
        if (!Array.isArray(layout)) {
            const bufferSize = Math.max(minSize, 16)
            if (bufferSize > this._packedUniformBuffer.byteLength) {
                this._packedUniformBuffer = new ArrayBuffer(bufferSize)
                this._packedUniformView = new DataView(this._packedUniformBuffer)
                this._packedUniformBytes = new Uint8Array(this._packedUniformBuffer)
            }
            this._packedUniformBytes.fill(0, 0, bufferSize)
            return this._packedUniformBytes.subarray(0, bufferSize)
        }

        const bufferSize = Math.max(minSize, this._byteLayoutSize(layout))
        if (bufferSize > this._packedUniformBuffer.byteLength) {
            this._packedUniformBuffer = new ArrayBuffer(bufferSize)
            this._packedUniformView = new DataView(this._packedUniformBuffer)
            this._packedUniformBytes = new Uint8Array(this._packedUniformBuffer)
        }

        const bytes = this._packedUniformBytes
        const view = this._packedUniformView
        bytes.fill(0, 0, bufferSize)

        this._writeByteUniforms(view, uniforms, layout)
        return bytes.subarray(0, bufferSize)
    }

    /**
     * @private Helper to set a single uniform value.
     *
     * For a vec2, vec3 or vec4 uniform, an array gives the components and any
     * other value is repeated for every component. A typed array is an array
     * only when `typedVectors` is set, which it is for a scene pass. For a pass
     * of an effect definition it is one value, the stable behaviour.
     */
    _setUniform(gl, uniform, value, typedVectors = false, truncateInt = false) {
        const loc = uniform.location
        const isArr = Array.isArray(value)
        const viewLen = typedVectors && !isArr ? numericViewLength(value) : -1
        const isVector = isArr || viewLen >= 0
        const readComponent = (idx, fallback) => {
            if (isArr) {
                const raw = Object.hasOwn(value, idx) ? value[idx] : undefined
                return raw === undefined || raw === null ? fallback : safeScalarNumber(raw)
            }
            if (viewLen >= 0) {
                return idx < viewLen ? typedArrayAt.call(value, idx) : fallback
            }
            return value === undefined || value === null ? fallback : safeScalarNumber(value)
        }
        switch (uniform.type) {
            case gl.FLOAT:
                if (isLiveFloat32View(value) || isArr) {
                    gl.uniform1fv(loc, value)
                } else {
                    gl.uniform1f(loc, value)
                }
                break
            case gl.INT:
                gl.uniform1i(
                    loc,
                    typeof value === 'boolean'
                        ? (value ? 1 : 0)
                        : (truncateInt ? (value | 0) : Math.round(value))
                )
                break
            case gl.UNSIGNED_INT:
                gl.uniform1ui(loc, (truncateInt ? value : Math.round(value)) >>> 0)
                break
            case gl.INT_VEC2:
            case gl.INT_VEC3:
            case gl.INT_VEC4:
            case gl.UNSIGNED_INT_VEC2:
            case gl.UNSIGNED_INT_VEC3:
            case gl.UNSIGNED_INT_VEC4:
            case gl.BOOL_VEC2:
            case gl.BOOL_VEC3:
            case gl.BOOL_VEC4: {
                const type = uniform.type
                const unsigned = type === gl.UNSIGNED_INT_VEC2 || type === gl.UNSIGNED_INT_VEC3 || type === gl.UNSIGNED_INT_VEC4
                const size = type === gl.INT_VEC2 || type === gl.UNSIGNED_INT_VEC2 || type === gl.BOOL_VEC2 ? 2
                    : type === gl.INT_VEC3 || type === gl.UNSIGNED_INT_VEC3 || type === gl.BOOL_VEC3 ? 3 : 4
                const data = unsigned ? new Uint32Array(size) : new Int32Array(size)
                for (let i = 0; i < size; i++) {
                    const component = isVector ? readComponent(i, 0) : safeScalarNumber(value)
                    data[i] = truncateInt ? component : Math.round(component)
                }
                gl[`uniform${size}${unsigned ? 'uiv' : 'iv'}`](loc, data)
                break
            }
            case gl.BOOL:
                gl.uniform1i(loc, typeof value === 'boolean' ? (value ? 1 : 0) : Math.round(value))
                break
            case gl.FLOAT_VEC2: {
                const arr2 = this._vec2Buf
                arr2[0] = readComponent(0, 0)
                arr2[1] = readComponent(1, 0)
                gl.uniform2fv(loc, arr2)
                break
            }
            case gl.FLOAT_VEC3: {
                const arr3 = this._vec3Buf
                arr3[0] = readComponent(0, 0)
                arr3[1] = readComponent(1, 0)
                arr3[2] = readComponent(2, 0)
                gl.uniform3fv(loc, arr3)
                break
            }
            case gl.FLOAT_VEC4: {
                const arr4 = this._vec4Buf
                arr4[0] = readComponent(0, 0)
                arr4[1] = readComponent(1, 0)
                arr4[2] = readComponent(2, 0)
                arr4[3] = readComponent(3, 1)
                gl.uniform4fv(loc, arr4)
                break
            }
            case gl.FLOAT_MAT3:
                gl.uniformMatrix3fv(loc, false, value)
                break
            case gl.FLOAT_MAT4:
                gl.uniformMatrix4fv(loc, false, value)
                break
        }
    }

    beginFrame() {
        const gl = this.gl
        if (this._colorOutputStale) this._reconfigureColorOutput()
        this._inFrame = true
        this._offFrameUploadBytes = 0
        gl.clearColor(0, 0, 0, 0)

        // Latch the error-check state for this whole frame (see constructor)
        this._glCheckThisFrame = this.glErrorCheckFrames > 0
    }

    endFrame() {
        const gl = this.gl
        this._inFrame = false
        this._offFrameUploadBytes = 0
        gl.flush()

        // Burn down the post-compile/allocation error-check window one frame
        // at a time. The latched _glCheckThisFrame stays valid until the next
        // beginFrame(), so present() still checks on the last armed frame.
        if (this.glErrorCheckFrames > 0) {
            this.glErrorCheckFrames--
        }
    }

    abortFrame() {
        this._inFrame = false
        this._offFrameUploadBytes = 0
    }

    /**
     * Resolve once the GL pipeline has retired all submitted work.
     *
     * Polls a fence rather than calling gl.finish(), which would block the
     * calling thread until the GPU drains.
     * @param {boolean} requireFence Reject unconfirmed warm-up submissions.
     * @returns {Promise<void>}
     */
    async waitForIdle(requireFence = false) {
        const gl = this.gl
        if (!gl) return
        const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
        if (!sync) {
            if (requireFence) throw new Error('Failed to create WebGL warm-up fence')
            gl.finish()
            return
        }
        gl.flush()
        try {
            for (;;) {
                const status = gl.clientWaitSync(sync, 0, 0)
                if (status === gl.ALREADY_SIGNALED || status === gl.CONDITION_SATISFIED) return
                if (status === gl.WAIT_FAILED) {
                    if (requireFence) {
                        this.assertDeviceAlive()
                        throw new Error('WebGL warm-up fence failed')
                    }
                    return
                }
                await new Promise((resolve) => setTimeout(resolve, 1))
            }
        } finally {
            gl.deleteSync(sync)
        }
    }

    /**
     * Set the drawing buffer again for the host's request, after a display
     * change. Leaving the display-p3 path puts the canvas back to srgb in an
     * 8-bit buffer (configureWebGL2Canvas).
     * @private
     */
    _reconfigureColorOutput() {
        this._colorOutputStale = false
        if (!this.gl || !this._colorRequest) return
        this.colorOutput = configureWebGL2Canvas(this.gl, this._colorRequest)
    }

    /**
     * A copy of the presented canvas, read from the drawing buffer as it is.
     * preserveDrawingBuffer keeps the last presented frame there. Only the
     * display-p3 path has the copy: its 16-bit float buffer is read with the
     * FLOAT read type, and the rows are given top row first, as the WebGPU
     * copy gives them. The values are premultiplied, as the drawing buffer
     * holds them. Read an srgb canvas with readPixels or toBlob.
     * @returns {Promise<{width: number, height: number, format: string, bytesPerPixel: number, data: Uint8Array}>}
     */
    readCanvasCopy() {
        if (this._colorOutputReleased) {
            return Promise.reject(new Error('The backend was released; read the canvas copy from the current pipeline'))
        }
        const gl = this.gl
        if (this.colorOutput !== DISPLAY_P3 || !gl) {
            return Promise.reject(new Error('The canvas copy exists only on the display-p3 path; read an srgb canvas with readPixels or toBlob'))
        }
        if (gl.isContextLost?.()) {
            return Promise.reject(new Error('The WebGL2 context is lost; read the canvas copy after the rebuild'))
        }
        try {
            const width = gl.drawingBufferWidth
            const height = gl.drawingBufferHeight
            const rowFloats = width * 4
            const pixels = new Float32Array(rowFloats * height)
            // An error flag left by earlier work would be read as this read's.
            for (let flags = 0; flags < 16 && gl.getError() !== gl.NO_ERROR; flags++) {
                // Each call clears one flag.
            }
            gl.bindFramebuffer(gl.FRAMEBUFFER, null)
            gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, pixels)
            if (gl.isContextLost?.()) {
                return Promise.reject(new Error('The WebGL2 context is lost; read the canvas copy after the rebuild'))
            }
            const error = gl.getError()
            if (error !== gl.NO_ERROR) {
                return Promise.reject(new Error(`readPixels of the drawing buffer failed with GL error ${error}`))
            }
            // readPixels gives the bottom row first: flip the rows in place.
            const row = new Float32Array(rowFloats)
            for (let top = 0, bottom = height - 1; top < bottom; top++, bottom--) {
                row.set(pixels.subarray(top * rowFloats, (top + 1) * rowFloats))
                pixels.copyWithin(top * rowFloats, bottom * rowFloats, (bottom + 1) * rowFloats)
                pixels.set(row, bottom * rowFloats)
            }
            return Promise.resolve({ width, height, format: 'rgba32float', bytesPerPixel: 16, data: new Uint8Array(pixels.buffer) })
        } catch (error) {
            return Promise.reject(error)
        }
    }

    /**
     * Stop following the display, and refuse every later canvas copy.
     * destroy() does this. A pipeline disposed after its context was lost
     * does not destroy the backend, so it calls this alone: the display
     * listener would otherwise keep the backend reachable.
     */
    releaseColorOutput() {
        if (this._gamutQuery?.removeEventListener && this._onGamutChange) {
            this._gamutQuery.removeEventListener('change', this._onGamutChange)
        }
        this._gamutQuery = null
        this._colorOutputStale = false
        this._colorOutputReleased = true
    }

    /**
     * @param {string} textureId - The surface to present
     * @param {object} [options]
     * @param {string|null} [options.gamut] - The program's gamut directive: 'p3' skips the sRGB clamp on a Display P3 canvas
     */
    present(textureId, options = {}) {
        const opts = options && typeof options === 'object' && !Array.isArray(options) ? options : {}
        const rawGamut = Object.hasOwn(opts, 'gamut') ? opts.gamut : undefined
        const gamut = rawGamut === undefined ? null : rawGamut
        const gl = this.gl
        const tex = MAP_GET.call(this.textures, textureId)
        if (!tex || !this.presentProgram || !this.fullscreenVAO) {
            console.warn('Present skipped: missing texture or program', { textureId, tex, prog: !!this.presentProgram })
            return
        }

        // The display-p3 path presents through the conversion, unclamped for a
        // program that declares `gamut p3`; srgb as before. Each conversion
        // program is made once; if it does not link, its frames are skipped,
        // as a missing srgb program's are.
        let presentProgram = this.presentProgram
        if (this.colorOutput === DISPLAY_P3) {
            const unclamped = gamut === 'p3'
            const key = unclamped ? 'unclamped' : 'clamped'
            this._displayP3PresentPrograms ??= {}
            if (!Object.hasOwn(this._displayP3PresentPrograms, key)) {
                let failure = null
                try {
                    this._displayP3PresentPrograms[key] = this.createDisplayP3PresentProgram({ unclamped })
                } catch (error) {
                    failure = error
                    this._displayP3PresentPrograms[key] = null
                }
                if (!this._displayP3PresentPrograms[key]) {
                    console.error(`Present skipped: the display-p3 present program did not ${failure ? 'compile' : 'link'}`, failure ?? '')
                }
            }
            presentProgram = this._displayP3PresentPrograms[key]
        }
        if (!presentProgram) return

        gl.bindFramebuffer(gl.FRAMEBUFFER, null)
        gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight)

        // Clear the screen first
        gl.clearColor(0, 0, 0, 1)
        gl.clear(gl.COLOR_BUFFER_BIT)

        gl.useProgram(presentProgram.handle)

        gl.activeTexture(gl.TEXTURE0)
        gl.bindTexture(gl.TEXTURE_2D, tex.handle)
        gl.uniform1i(presentProgram.uniforms.texture, 0)

        gl.bindVertexArray(this.fullscreenVAO)
        gl.drawArrays(gl.TRIANGLES, 0, FULLSCREEN_TRIANGLE_VERTEX_COUNT)

        // Same frame-latched policy as executePass: gl.getError() is a
        // synchronous pipeline flush, unaffordable per frame in steady state.
        if (this._glCheckThisFrame) {
            const error = gl.getError()
            if (error !== gl.NO_ERROR) {
                console.error(`WebGL Error in present: ${error}`)
            }
        }

        gl.bindVertexArray(null)

        gl.useProgram(null)
    }

    destroy(options = {}) {
        this.cancelBuilds(new Error('WebGL2 backend disposed during program build'))
        // First, so that a teardown step that throws cannot leave the display
        // listener attached.
        this.releaseColorOutput()

        const gl = this.gl
        if (!gl) {
            return
        }

        const opts = options && typeof options === 'object' && !Array.isArray(options) ? options : null
        const skipTextures = opts && Object.hasOwn(opts, 'skipTextures') ? opts.skipTextures : false
        if (!skipTextures) {
            // Delete textures and associated framebuffers
            for (const id of ownItems(Array.from(ownItems(mapKeys(this.textures))))) {
                this.destroyTexture(id)
            }

            MAP_CLEAR.call(this.textures)
        }

        // Delete compiled programs and their uniform block buffers
        for (const program of MAP_VALUES.call(this.programs)) {
            this.releaseProgram(program)
        }
        MAP_CLEAR.call(this.programs)
        for (const program of SET_VALUES.call(this._builtPrograms)) this.releaseProgram(program)
        for (const program of ownItems(Array.from(ownItems(mapKeys(this._programCache))))) {
            this.releaseProgram(program)
        }
        MAP_CLEAR.call(this._programCache)

        if (this.presentProgram?.handle) {
            gl.deleteProgram(this.presentProgram.handle)
        }
        this.presentProgram = null
        for (const program of ownItems(Object.values(this._displayP3PresentPrograms ?? {}))) {
            if (program?.handle) gl.deleteProgram(program.handle)
        }
        this._displayP3PresentPrograms = {}
        if (this._mediaDisplayP3Program?.handle) gl.deleteProgram(this._mediaDisplayP3Program.handle)
        this._mediaDisplayP3Program = undefined

        if (this.fullscreenVAO) {
            gl.deleteVertexArray(this.fullscreenVAO)
            this.fullscreenVAO = null
        }

        if (this.fullscreenVBO) {
            gl.deleteBuffer(this.fullscreenVBO)
            this.fullscreenVBO = null
        }

        if (this.emptyVAO) {
            gl.deleteVertexArray(this.emptyVAO)
            this.emptyVAO = null
        }

        // Default fallback texture lives outside this.textures, so free it
        // explicitly regardless of skipTextures.
        if (this.defaultTexture) {
            gl.deleteTexture(this.defaultTexture)
            this.defaultTexture = null
        }

        if (this._mipReadFbo) {
            gl.deleteFramebuffer(this._mipReadFbo)
            this._mipReadFbo = null
        }

        if (this._mipDrawFbo) {
            gl.deleteFramebuffer(this._mipDrawFbo)
            this._mipDrawFbo = null
        }

        for (const fbo of MAP_VALUES.call(this.fbos)) {
            if (fbo) {
                this.releaseDepthBuffer(fbo)
                gl.deleteFramebuffer(fbo)
            }
        }
        MAP_CLEAR.call(this.fbos)
        if (this.mrtAttachments) MAP_CLEAR.call(this.mrtAttachments)

        if (this._sceneMipReadFbo) {
            gl.deleteFramebuffer(this._sceneMipReadFbo)
            this._sceneMipReadFbo = null
        }

        if (this._sceneMipDrawFbo) {
            gl.deleteFramebuffer(this._sceneMipDrawFbo)
            this._sceneMipDrawFbo = null
        }

        // Depth renderbuffers live outside this.textures, so free any remaining
        // entries explicitly — destroyTexture only releases per-texture FBOs.
        for (const entry of MAP_VALUES.call(this.depthBuffers)) {
            if (entry?.buffer) {
                gl.deleteRenderbuffer(entry.buffer)
            }
        }
        MAP_CLEAR.call(this.depthBuffers)

        this._inFrame = false
        this._offFrameUploadBytes = 0

        const loseContext = opts && Object.hasOwn(opts, 'loseContext') ? opts.loseContext : false
        if (loseContext) {
            const loseCtx = gl.getExtension('WEBGL_lose_context')
            if (loseCtx) {
                if (SET_SIZE.call(this._retiring.links)) this._retiring.lose = loseCtx
                else loseCtx.loseContext()
            }
        }

        this.gl = null
        this.context = null
    }

    resolveFormat(format) {
        const gl = this.gl

        const formats = {
            'rgba8': {
                internalFormat: gl.RGBA8,
                format: gl.RGBA,
                type: gl.UNSIGNED_BYTE
            },
            'rgba16f': {
                internalFormat: gl.RGBA16F,
                format: gl.RGBA,
                type: gl.HALF_FLOAT
            },
            'rgba32f': {
                internalFormat: gl.RGBA32F,
                format: gl.RGBA,
                type: gl.FLOAT
            },
            'r8': {
                internalFormat: gl.R8,
                format: gl.RED,
                type: gl.UNSIGNED_BYTE
            },
            'r16f': {
                internalFormat: gl.R16F,
                format: gl.RED,
                type: gl.HALF_FLOAT
            },
            'r32f': {
                internalFormat: gl.R32F,
                format: gl.RED,
                type: gl.FLOAT
            },
            'rg8': {
                internalFormat: gl.RG8,
                format: gl.RG,
                type: gl.UNSIGNED_BYTE
            },
            'rg16f': {
                internalFormat: gl.RG16F,
                format: gl.RG,
                type: gl.HALF_FLOAT
            },
            'rg32f': {
                internalFormat: gl.RG32F,
                format: gl.RG,
                type: gl.FLOAT
            }
        }

        // WebGPU spellings of the same formats, which definitions may use and
        // the definition validator accepts.
        const aliases = {
            'rgba8unorm': 'rgba8',
            'rgba16float': 'rgba16f',
            'rgba32float': 'rgba32f',
            'r8unorm': 'r8',
            'r16float': 'r16f',
            'r32float': 'r32f',
            'rg8unorm': 'rg8',
            'rg16float': 'rg16f',
            'rg32float': 'rg32f'
        }

        const canonical = typeof format === 'string' && Object.hasOwn(aliases, format)
            ? aliases[format]
            : format
        const resolved = typeof canonical === 'string' && Object.hasOwn(formats, canonical)
            ? formats[canonical]
            : undefined
        if (resolved) return resolved

        // Unknown formats keep the historical silent rgba8 fallback (no new
        // rejection of previously accepted input), but surface it as a
        // structured diagnostic instead of pure silence. An absent
        // format is the default, not a fallback.
        if (format !== undefined && format !== null) {
            const key = safeFormatString(format)
            if (!SET_HAS.call(this._warnedFormatFallbacks, key)) {
                SET_ADD.call(this._warnedFormatFallbacks, key)
                console.warn(`[WebGL2] Unknown texture format '${key}'; falling back to rgba8`)
                this.diagnostics.add({
                    code: DIAGNOSTIC_CODES.UNKNOWN_FORMAT_FALLBACK,
                    backend: 'webgl2',
                    stage: 'texture-create',
                    format: key,
                    fallback: 'rgba8'
                })
            }
        }

        return formats['rgba8']
    }

    /**
     * Convert blend factor string to GL constant
     * @param {string|number} factor - Blend factor string (e.g., "ONE", "SRC_ALPHA") or GL constant
     * @returns {number} GL blend factor constant
     */
    resolveBlendFactor(factor) {
        const gl = this.gl
        if (typeof factor === 'number') return factor

        const factors = {
            'ZERO': gl.ZERO,
            'ONE': gl.ONE,
            'SRC_COLOR': gl.SRC_COLOR,
            'ONE_MINUS_SRC_COLOR': gl.ONE_MINUS_SRC_COLOR,
            'DST_COLOR': gl.DST_COLOR,
            'ONE_MINUS_DST_COLOR': gl.ONE_MINUS_DST_COLOR,
            'SRC_ALPHA': gl.SRC_ALPHA,
            'ONE_MINUS_SRC_ALPHA': gl.ONE_MINUS_SRC_ALPHA,
            'DST_ALPHA': gl.DST_ALPHA,
            'ONE_MINUS_DST_ALPHA': gl.ONE_MINUS_DST_ALPHA,
            'CONSTANT_COLOR': gl.CONSTANT_COLOR,
            'ONE_MINUS_CONSTANT_COLOR': gl.ONE_MINUS_CONSTANT_COLOR,
            'CONSTANT_ALPHA': gl.CONSTANT_ALPHA,
            'ONE_MINUS_CONSTANT_ALPHA': gl.ONE_MINUS_CONSTANT_ALPHA,
            'SRC_ALPHA_SATURATE': gl.SRC_ALPHA_SATURATE,
            // WebGPU-style lowercase
            'zero': gl.ZERO,
            'one': gl.ONE,
            'src': gl.SRC_COLOR,
            'one-minus-src': gl.ONE_MINUS_SRC_COLOR,
            'dst': gl.DST_COLOR,
            'one-minus-dst': gl.ONE_MINUS_DST_COLOR,
            'src-alpha': gl.SRC_ALPHA,
            'one-minus-src-alpha': gl.ONE_MINUS_SRC_ALPHA,
            'dst-alpha': gl.DST_ALPHA,
            'one-minus-dst-alpha': gl.ONE_MINUS_DST_ALPHA
        }

        return typeof factor === 'string' && Object.hasOwn(factors, factor) ? factors[factor] : gl.ONE
    }

    getName() {
        return 'WebGL2'
    }

    static isAvailable() {
        try {
            const canvas = document.createElement('canvas')
            const gl = canvas.getContext('webgl2')
            return !!gl
        } catch {
            return false
        }
    }
}
