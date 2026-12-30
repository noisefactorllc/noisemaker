/**
 * Software rendering detection.
 *
 * A browser without a usable GPU renders WebGL2 through a CPU rasterizer
 * (SwiftShader, llvmpipe and similar). CanvasRenderer uses this verdict for
 * its opt-in single-frame mode (`softwareRendering: 'auto'`).
 *
 * The verdict must not flag a hardware GPU. A renderer string that names a
 * GPU therefore wins over a failed failIfMajorPerformanceCaveat probe, which
 * can also fail on a blocklisted hardware GPU. The probe decides only when
 * the renderer string is masked or missing.
 *
 * @module renderer/software-rendering
 */

const SOFTWARE_RASTERIZERS = [
    ['SwiftShader', /swiftshader/i],
    ['llvmpipe', /llvmpipe/i],
    ['softpipe', /softpipe/i],
    ['Microsoft Basic Render Driver', /microsoft basic render driver/i],
    ['Apple Software Renderer', /apple software renderer/i]
]

// Strings a browser reports in place of the real renderer name.
const MASKED_RENDERERS = /^(webkit webgl|mozilla)$/i

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value)
}

function ownProp(obj, key) {
    return isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function appendOwnArrayItem(target, value) {
    Object.defineProperty(target, target.length, {
        __proto__: null,
        value,
        writable: true,
        enumerable: true,
        configurable: true
    })
}

/**
 * Decide whether WebGL2 runs on a software rasterizer.
 * @param {object} probe
 * @param {boolean} probe.webgl2 - A WebGL2 context could be created
 * @param {boolean} probe.caveatPassed - A context with failIfMajorPerformanceCaveat: true was created
 * @param {string|null} probe.renderer - The (unmasked, when available) renderer string
 * @returns {{software: boolean, webgl2: boolean, renderer: string|null, caveatProbe: string|null, reasons: string[]}}
 */
export function classifySoftwareRendering(probe = {}) {
    const rawWebgl2 = ownProp(probe, 'webgl2')
    const webgl2 = rawWebgl2 === undefined ? false : rawWebgl2
    const rawCaveatPassed = ownProp(probe, 'caveatPassed')
    const caveatPassed = rawCaveatPassed === undefined ? false : rawCaveatPassed
    const rawRenderer = ownProp(probe, 'renderer')
    const renderer = rawRenderer === undefined ? null : rawRenderer
    const rendererStr = typeof renderer === 'string' ? renderer : null
    const name = rendererStr ? rendererStr.trim() : ''
    const caveatProbe = webgl2 ? (caveatPassed ? 'passed' : 'failed') : null
    const report = { software: false, webgl2: Boolean(webgl2), renderer: rendererStr, caveatProbe, reasons: [] }
    if (!webgl2) {
        appendOwnArrayItem(report.reasons, 'WebGL2 is unavailable')
        return report
    }
    let rasterizer = null
    for (let i = 0; i < SOFTWARE_RASTERIZERS.length; i++) {
        const entry = SOFTWARE_RASTERIZERS[i]
        if (entry[1].test(name)) {
            rasterizer = entry
            break
        }
    }
    if (rasterizer) {
        report.software = true
        appendOwnArrayItem(report.reasons, `renderer is the ${rasterizer[0]} software rasterizer: ${name}`)
    } else if (name && !MASKED_RENDERERS.test(name)) {
        appendOwnArrayItem(report.reasons, `renderer names a GPU: ${name}`)
        if (!caveatPassed) appendOwnArrayItem(report.reasons, 'the performance-caveat probe failed, but the named GPU decides')
    } else if (!caveatPassed) {
        report.software = true
        appendOwnArrayItem(report.reasons, 'the renderer is masked and the browser reports a major performance caveat')
    } else {
        appendOwnArrayItem(report.reasons, 'the renderer is masked and the browser reports no major performance caveat')
    }
    return report
}

function defaultCreateCanvas() {
    const Canvas = globalThis.OffscreenCanvas
    if (typeof Canvas === 'function') return new Canvas(1, 1)
    const doc = globalThis.document
    const createElement = doc?.createElement
    if (typeof createElement === 'function') return Reflect.apply(createElement, doc, ['canvas'])
    return null
}

function rendererName({ gl, getExtension }) {
    try {
        const getParameter = gl.getParameter
        if (typeof getParameter !== 'function') return null
        const info = getExtension ? Reflect.apply(getExtension, gl, ['WEBGL_debug_renderer_info']) : null
        const unmasked = info && typeof info === 'object' ? info.UNMASKED_RENDERER_WEBGL : undefined
        const param = Number.isInteger(unmasked) && unmasked >= 0
            ? unmasked
            : gl.RENDERER
        return Reflect.apply(getParameter, gl, [param]) ?? null
    } catch {
        return null
    }
}

function probeContext(createCanvas, contextAttributes, previous = null) {
    let gl
    try {
        const canvas = createCanvas()
        const getContext = canvas?.getContext
        if (typeof getContext !== 'function') return null
        const args = contextAttributes ? ['webgl2', contextAttributes] : ['webgl2']
        gl = Reflect.apply(getContext, canvas, args)
    } catch {
        return null
    }
    if (!gl) return null
    if (gl === previous?.gl) return previous
    // Detection and cleanup must use the same extension method.
    try {
        const getExtension = gl.getExtension
        return { gl, getExtension: typeof getExtension === 'function' ? getExtension : null }
    } catch {
        return { gl, getExtension: null }
    }
}

function release(context) {
    if (!context?.getExtension) return
    try {
        Reflect.apply(context.getExtension, context.gl, ['WEBGL_lose_context'])?.loseContext?.()
    } catch {
        // Ignore probe teardown errors so sibling probe contexts still release.
    }
}

function formatMode(value) {
    let array = false
    try {
        array = Array.isArray(value)
        if (array) {
            const length = value.length
            if (!Number.isSafeInteger(length) || length < 0 || length > 0xffffffff) {
                return '[unformattable]'
            }
            const entries = []
            for (let i = 0; i < length; i++) {
                if (!Object.hasOwn(value, i)) return '[sparse array]'
                appendOwnArrayItem(entries, value[i])
            }
            return JSON.stringify(entries)
        }
        const serialized = JSON.stringify(value)
        if (serialized !== undefined) return serialized
    } catch {
        if (array) return '[unformattable]'
        // Fall through to string formatting for cyclic objects, BigInt, or throwing getters.
    }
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
 * Resolve CanvasRenderer's softwareRendering option. 'off' (the default) runs
 * no detection; 'on' forces the mode; 'auto' follows detectSoftwareRendering().
 * @param {string} [mode='off'] - 'off' | 'auto' | 'on'
 * @param {function(): object} [detect] - Detection, replaceable for hosts that probe elsewhere
 * @returns {{mode: string, active: boolean, report: object|null}}
 */
export function resolveSoftwareRendering(mode = 'off', detect = detectSoftwareRendering) {
    if (mode === 'on') {
        return {
            mode, active: true,
            report: { software: true, webgl2: null, renderer: null, caveatProbe: null, reasons: ["softwareRendering is 'on'"] }
        }
    }
    if (mode === 'auto') {
        const rawReport = typeof detect === 'function' ? detect() : null
        const report = isRecord(rawReport) ? rawReport : null
        return { mode, active: Boolean(ownProp(report, 'software')), report }
    }
    if (mode !== 'off') {
        console.warn(`[CanvasRenderer] Unknown softwareRendering value ${formatMode(mode)}; using 'off'. Use 'off', 'auto' or 'on'.`)
    }
    return { mode: 'off', active: false, report: null }
}

/**
 * Probe WebGL2 on throwaway canvases and classify the result. The render
 * canvas is never touched, because a canvas keeps its first context type.
 * @param {object} [options]
 * @param {function(): (HTMLCanvasElement|OffscreenCanvas|null)} [options.createCanvas] - Canvas factory
 * @returns {ReturnType<typeof classifySoftwareRendering>}
 */
export function detectSoftwareRendering(options = {}) {
    let rawCreateCanvas
    try {
        rawCreateCanvas = ownProp(options, 'createCanvas')
    } catch {
        return classifySoftwareRendering()
    }
    const createCanvas = typeof rawCreateCanvas === 'function'
        ? rawCreateCanvas
        : defaultCreateCanvas
    let caveatContext = null
    let plainContext = null
    try {
        caveatContext = probeContext(createCanvas, { failIfMajorPerformanceCaveat: true })
        plainContext = probeContext(createCanvas, undefined, caveatContext)
        const context = plainContext || caveatContext
        return classifySoftwareRendering({
            webgl2: Boolean(context),
            caveatPassed: Boolean(caveatContext),
            renderer: context ? rendererName(context) : null
        })
    } finally {
        release(caveatContext)
        if (plainContext !== caveatContext) release(plainContext)
    }
}
