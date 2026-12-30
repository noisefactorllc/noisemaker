/**
 * Wide-gamut canvas output: which color space the browser, the display and the
 * backend can present in.
 *
 * The renderer presents in 'srgb' unless a host asks for 'display-p3' and every
 * check below passes. A check that fails, or that the browser cannot answer,
 * falls back to 'srgb'.
 *
 * - The display: matchMedia('(color-gamut: p3)').
 * - WebGPU: configure the canvas with colorSpace 'display-p3' and read the
 *   configuration back with getConfiguration(). WebIDL drops a dictionary
 *   member the browser does not know, without an error, so only the read-back
 *   shows the space in effect. A browser without getConfiguration() cannot
 *   show it, and counts as unsupported.
 * - WebGL2: test 'drawingBufferColorSpace' in gl, set it, and read it back. On
 *   a browser without the feature the assignment would only create a plain
 *   JavaScript property, so the property is tested before it is set. The
 *   renderer's Display P3 drawing buffer is also 16-bit float, set with
 *   drawingBufferStorage(); a browser without it falls back.
 */

export const SRGB = 'srgb'
export const DISPLAY_P3 = 'display-p3'
export const COLOR_OUTPUTS = Object.freeze([SRGB, DISPLAY_P3])

const MAX_PROTO_DEPTH = 64
const SET_ADD = Set.prototype.add
const SET_HAS = Set.prototype.has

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

function hasInstanceProp(obj, key) {
    if (!isRecord(obj)) return false
    let cur = obj
    let depth = 0
    const seen = new Set()
    while (cur && !isObjectPrototype(cur) && depth < MAX_PROTO_DEPTH) {
        if (SET_HAS.call(seen, cur)) return false
        SET_ADD.call(seen, cur)
        if (Object.hasOwn(cur, key)) return true
        cur = Object.getPrototypeOf(cur)
        depth += 1
    }
    return false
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

/**
 * Whether the display reports a Display P3 gamut.
 * @param {{matchMedia?: Function}} [env=globalThis]
 * @returns {boolean}
 */
export function displaySupportsP3(env = globalThis) {
    try {
        const query = gamutQuery(env)
        return readInstanceProp(query, 'matches') === true
    } catch {
        return false
    }
}

/**
 * The color space of a configured WebGPU canvas context, read back.
 * @param {GPUCanvasContext} context
 * @returns {'srgb'|'display-p3'}
 */
export function webgpuConfiguredColorSpace(context) {
    try {
        const getConfiguration = readInstanceProp(context, 'getConfiguration')
        if (typeof getConfiguration !== 'function') return SRGB
        const actual = Reflect.apply(getConfiguration, context, [])
        return isRecord(actual) && readInstanceProp(actual, 'colorSpace') === DISPLAY_P3 ? DISPLAY_P3 : SRGB
    } catch {
        return SRGB
    }
}

function canvasConfigure(context) {
    try {
        const configure = readInstanceProp(context, 'configure')
        return typeof configure === 'function' ? (config) => Reflect.apply(configure, context, [config]) : null
    } catch {
        return null
    }
}

const COLOR_OUTPUT_OVERRIDDEN_KEYS = new Set()
SET_ADD.call(COLOR_OUTPUT_OVERRIDDEN_KEYS, 'colorSpace')
const COLOR_OUTPUT_P3_OVERRIDDEN_KEYS = new Set()
SET_ADD.call(COLOR_OUTPUT_P3_OVERRIDDEN_KEYS, 'colorSpace')
SET_ADD.call(COLOR_OUTPUT_P3_OVERRIDDEN_KEYS, 'toneMapping')

/**
 * Configure a WebGPU canvas for Display P3 with standard tone mapping, and
 * report the space in effect. When the read-back is not Display P3, the
 * context is configured again with the fallback configuration.
 * @param {GPUCanvasContext} context
 * @param {GPUCanvasConfiguration} configuration - device, format, usage, alphaMode
 * @param {GPUCanvasConfiguration} [fallback] - The sRGB configuration; by default, the same one in 'srgb'
 * @returns {'srgb'|'display-p3'}
 */
export function configureWebGPUColorOutput(context, configuration, fallback = undefined) {
    const configure = canvasConfigure(context)
    if (!configure || !isRecord(configuration)) return SRGB
    const base = cloneRecordWithout(
        configuration,
        fallback === undefined ? COLOR_OUTPUT_OVERRIDDEN_KEYS : COLOR_OUTPUT_P3_OVERRIDDEN_KEYS,
        true
    )
    const resolvedFallback = fallback === undefined ? { ...base, colorSpace: SRGB } : fallback
    try {
        configure({ ...base, colorSpace: DISPLAY_P3, toneMapping: { mode: 'standard' } })
        if (webgpuConfiguredColorSpace(context) === DISPLAY_P3) return DISPLAY_P3
    } catch {
        // A browser that refuses the space falls back like one that drops it.
    }
    configure(resolvedFallback)
    return SRGB
}

/**
 * The canvas format of a Display P3 WebGPU canvas. An 8-bit Display P3 canvas
 * holds every P3 color, but it has fewer levels inside the sRGB gamut: an sRGB
 * color that goes through the present conversion and back can move by more
 * than one 8-bit step. A 16-bit float canvas keeps every 8-bit sRGB color
 * within one step. `wide-gamut-corpus.mjs banding` measures both on the corpus.
 */
export const P3_CANVAS_FORMAT = 'rgba16float'

/**
 * GPUTextureUsage.COPY_SRC, and RENDER_ATTACHMENT, the canvas default usage,
 * for environments without the GPUTextureUsage global.
 */
const COPY_SRC = 0x01
const RENDER_ATTACHMENT = 0x10

const WIDE_OVERRIDDEN_KEYS = new Set()
SET_ADD.call(WIDE_OVERRIDDEN_KEYS, 'format')
SET_ADD.call(WIDE_OVERRIDDEN_KEYS, 'usage')
SET_ADD.call(WIDE_OVERRIDDEN_KEYS, 'colorSpace')
SET_ADD.call(WIDE_OVERRIDDEN_KEYS, 'toneMapping')

function ownProp(obj, key) {
    return isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function cloneRecordWithout(record, excluded, includeSymbols = false) {
    const out = {}
    const keys = includeSymbols ? Reflect.ownKeys(record) : Object.keys(record)
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i]
        if (SET_HAS.call(excluded, key) || !Object.prototype.propertyIsEnumerable.call(record, key)) continue
        Object.defineProperty(out, key, {
            __proto__: null,
            value: record[key],
            writable: true,
            enumerable: true,
            configurable: true,
        })
    }
    return out
}

/**
 * Configure a WebGPU canvas for a requested color output, and report what is
 * in effect.
 *
 * Under 'srgb', or when a check fails, the context gets `configuration`
 * exactly as given. Under 'display-p3', it gets `configuration` with the
 * Display P3 color space, negotiated tone mapping, P3_CANVAS_FORMAT and the
 * COPY_SRC usage, which the backend's canvas copy needs.
 * @param {GPUCanvasContext} context
 * @param {GPUCanvasConfiguration} configuration - The sRGB configuration: device, format, usage, alphaMode
 * @param {object} [options]
 * @param {'srgb'|'display-p3'} [options.requested='srgb']
 * @param {'standard'|'extended'} [options.toneMapping='standard']
 * @param {object} [options.env=globalThis] - Provides matchMedia
 * @returns {{colorOutput: 'srgb'|'display-p3', configuration: GPUCanvasConfiguration}}
 */
export function configureWebGPUCanvas(context, configuration, options = {}) {
    const opts = isRecord(options) ? options : {}
    const rawRequested = ownProp(opts, 'requested')
    const requested = rawRequested === undefined ? SRGB : rawRequested
    const configure = canvasConfigure(context)
    if (!configure) {
        return { colorOutput: SRGB, configuration }
    }
    if (requested === DISPLAY_P3) {
        const rawEnv = ownProp(opts, 'env')
        const env = rawEnv === undefined ? globalThis : rawEnv
        if (displaySupportsP3(env)) {
            const config = isRecord(configuration) ? configuration : null
            const usage = ownProp(config, 'usage') ?? RENDER_ATTACHMENT
            if (!config || !Number.isInteger(usage) || usage < 0 || usage > 0xffffffff) {
                configure(configuration)
                return { colorOutput: SRGB, configuration }
            }
            const toneMapping = ownProp(opts, 'toneMapping')
            const wide = { ...cloneRecordWithout(config, WIDE_OVERRIDDEN_KEYS), format: P3_CANVAS_FORMAT, usage: (usage | COPY_SRC) >>> 0 }
            const modes = toneMapping === 'extended' ? ['extended', 'standard'] : ['standard']
            for (let i = 0; i < modes.length; i++) {
                const mode = modes[i]
                const candidate = { ...wide, colorSpace: DISPLAY_P3, toneMapping: { mode } }
                try {
                    configure(candidate)
                    // WebIDL silently ignores unsupported dictionary members.
                    const getConfiguration = readInstanceProp(context, 'getConfiguration')
                    const actual = typeof getConfiguration === 'function'
                        ? Reflect.apply(getConfiguration, context, [])
                        : undefined
                    if (isRecord(actual) && readInstanceProp(actual, 'colorSpace') === DISPLAY_P3 && readInstanceProp(actual, 'format') === P3_CANVAS_FORMAT) {
                        if (mode === 'standard') {
                            return { colorOutput: DISPLAY_P3, configuration: candidate }
                        }
                        const actualToneMapping = readInstanceProp(actual, 'toneMapping')
                        if (isRecord(actualToneMapping) && readInstanceProp(actualToneMapping, 'mode') === 'extended') {
                            return { colorOutput: DISPLAY_P3, configuration: candidate }
                        }
                    }
                } catch {
                    // Try the next configuration, ending with the original sRGB canvas.
                }
            }
        }
    }
    configure(configuration)
    return { colorOutput: SRGB, configuration }
}

/**
 * The display's gamut query, or null where the environment has none.
 * @param {object} [env=globalThis]
 * @returns {MediaQueryList|null}
 */
export function gamutQuery(env = globalThis) {
    try {
        const matchMedia = readInstanceProp(env, 'matchMedia')
        return typeof matchMedia === 'function'
            ? (Reflect.apply(matchMedia, env, ['(color-gamut: p3)']) ?? null)
            : null
    } catch {
        return null
    }
}

/**
 * Set a WebGL2 drawing buffer to Display P3 where the browser supports it, and
 * report the space in effect.
 * @param {WebGL2RenderingContext} gl
 * @returns {'srgb'|'display-p3'}
 */
export function configureWebGL2ColorOutput(gl) {
    if (!hasInstanceProp(gl, 'drawingBufferColorSpace')) return SRGB
    try {
        gl.drawingBufferColorSpace = DISPLAY_P3
        return readInstanceProp(gl, 'drawingBufferColorSpace') === DISPLAY_P3 ? DISPLAY_P3 : SRGB
    } catch {
        return SRGB
    }
}

function formatPassId(passId) {
    if (typeof passId === 'string') return passId
    try {
        return String(passId)
    } catch {
        try {
            return Object.prototype.toString.call(passId)
        } catch {
            return '[unformattable]'
        }
    }
}

/**
 * Refuse a pass that writes to 'screen' under 'display-p3'. Such a pass renders
 * into the canvas directly and skips the present conversion, so its colors
 * would show as Display P3 values. No effect writes to 'screen'.
 * @param {'srgb'|'display-p3'} colorOutput
 * @param {string} passId
 */
export function refuseScreenOutput(colorOutput, passId) {
    if (colorOutput === DISPLAY_P3) {
        throw new Error(`Pass ${formatPassId(passId)} writes to screen, which skips the present conversion; under display-p3 a pass writes to a surface`)
    }
}

/** WebGL2's sized formats of a drawing buffer, for environments without a context's constants. */
const RGBA8 = 0x8058
const RGBA16F = 0x881A

/**
 * Give a WebGL2 drawing buffer a sized format with drawingBufferStorage(), at
 * its current size, and report whether the format is in effect. A 16-bit
 * float buffer needs EXT_color_buffer_float; without it the browser refuses
 * the format and the buffer stays as it was.
 * @param {WebGL2RenderingContext} gl
 * @param {number} format - RGBA8 or RGBA16F
 * @returns {boolean}
 */
function setDrawingBufferFormat(gl, format) {
    if (!isRecord(gl)) return false
    try {
        const drawingBufferStorage = readInstanceProp(gl, 'drawingBufferStorage')
        if (typeof drawingBufferStorage !== 'function') return false
        if (format === RGBA16F) {
            const getExtension = readInstanceProp(gl, 'getExtension')
            if (typeof getExtension !== 'function' || !Reflect.apply(getExtension, gl, ['EXT_color_buffer_float'])) {
                return false
            }
        }
        // drawingBufferStorage() clears the buffer, so a buffer already in the
        // format is not made again: a reused context keeps its last frame.
        if (readInstanceProp(gl, 'drawingBufferFormat') === format) return true
        Reflect.apply(drawingBufferStorage, gl, [format, readInstanceProp(gl, 'drawingBufferWidth'), readInstanceProp(gl, 'drawingBufferHeight')])
        return readInstanceProp(gl, 'drawingBufferFormat') === format
    } catch {
        return false
    }
}

/**
 * Set a WebGL2 canvas for a requested color output, and report what is in
 * effect.
 *
 * Under 'display-p3', the drawing buffer is set to Display P3 and given a
 * 16-bit float format, for the reason P3_CANVAS_FORMAT gives. Every other
 * outcome gives srgb in an 8-bit buffer: a fresh context already is, and is
 * left as it is; a context that an earlier pipeline left in Display P3 is put
 * back (restoreWebGL2Canvas). The drawing buffer keeps its format when the
 * canvas is resized.
 * @param {WebGL2RenderingContext} gl
 * @param {object} [options]
 * @param {'srgb'|'display-p3'} [options.requested='srgb']
 * @param {object} [options.env=globalThis] - Provides matchMedia
 * @returns {'srgb'|'display-p3'}
 */
export function configureWebGL2Canvas(gl, options = {}) {
    const opts = isRecord(options) ? options : {}
    const rawRequested = ownProp(opts, 'requested')
    const requested = rawRequested === undefined ? SRGB : rawRequested
    if (requested === DISPLAY_P3) {
        const rawEnv = ownProp(opts, 'env')
        const env = rawEnv === undefined ? globalThis : rawEnv
        if (displaySupportsP3(env) && configureWebGL2ColorOutput(gl) === DISPLAY_P3 &&
            setDrawingBufferFormat(gl, RGBA16F)) {
            return DISPLAY_P3
        }
    }
    restoreWebGL2Canvas(gl)
    return SRGB
}

/**
 * Put a WebGL2 canvas back to the default: srgb, in an 8-bit drawing buffer.
 * Only what differs from the default is set, so a fresh context is not
 * touched, and only a 16-bit float buffer, the one configureWebGL2Canvas
 * makes, is given an 8-bit buffer again.
 * @param {WebGL2RenderingContext} gl
 */
export function restoreWebGL2Canvas(gl) {
    if (!isRecord(gl)) return
    try {
        if (!hasInstanceProp(gl, 'drawingBufferColorSpace')) return
        if (readInstanceProp(gl, 'drawingBufferColorSpace') !== SRGB) {
            gl.drawingBufferColorSpace = SRGB
        }
    } catch {
        // A browser or lost context that refuses access keeps the space it has.
    }
    // Only the format this module sets is put back: a host's own format
    // (RGB8 for alpha: false, SRGB8_ALPHA8) is left as it is.
    try {
        if (readInstanceProp(gl, 'drawingBufferFormat') === RGBA16F) setDrawingBufferFormat(gl, RGBA8)
    } catch {
        // Ignore lost-context format read failures during restore.
    }
}

/**
 * The color output that the support checks allow: 'display-p3' only when the
 * host asks for it, the display reports a P3 gamut, and the backend's color
 * space check passes. Every other request gives 'srgb'. The renderer also
 * needs a 16-bit canvas or drawing buffer (configureWebGPUCanvas,
 * configureWebGL2Canvas), so it can report 'srgb' where this reports
 * 'display-p3'.
 * @param {object} options
 * @param {'srgb'|'display-p3'} [options.requested='srgb']
 * @param {'webgl2'|'webgpu'} options.backend
 * @param {object} [options.env=globalThis] - Provides matchMedia
 * @param {WebGL2RenderingContext} [options.gl] - For 'webgl2'
 * @param {GPUCanvasContext} [options.context] - For 'webgpu'
 * @param {GPUCanvasConfiguration} [options.configuration] - For 'webgpu'
 * @returns {'srgb'|'display-p3'}
 */
export function resolveColorOutput(options = {}) {
    const opts = isRecord(options) ? options : {}
    const rawRequested = ownProp(opts, 'requested')
    const requested = rawRequested === undefined ? SRGB : rawRequested
    if (requested !== DISPLAY_P3) return SRGB
    const rawEnv = ownProp(opts, 'env')
    const env = rawEnv === undefined ? globalThis : rawEnv
    if (!displaySupportsP3(env)) return SRGB
    const backend = ownProp(opts, 'backend')
    if (backend === 'webgpu') {
        const context = ownProp(opts, 'context')
        if (!context) return SRGB
        const configuration = ownProp(opts, 'configuration')
        return configuration ? configureWebGPUColorOutput(context, configuration) : SRGB
    }
    if (backend === 'webgl2') return configureWebGL2ColorOutput(ownProp(opts, 'gl'))
    return SRGB
}
