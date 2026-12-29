/**
 * An example of a capability provider that a host registers: example/gradient,
 * version 1. It draws a vertical gradient between two colors on a CPU canvas
 * and uploads it into a texture of the effect, and draws it again when either
 * color changes value.
 *
 * A host registers it before it registers a package that declares it:
 *
 *   import { registerPortableCapability } from 'noisemaker shaders core'
 *   import { gradientProvider } from './gradient.js'
 *   registerPortableCapability(gradientProvider)
 *
 * The package in ../examples/host-provider carries the same descriptor as a file, so an editor
 * or a command-line tool can check its declaration without this code.
 */

export const GRADIENT_DESCRIPTOR = Object.freeze({
    id: 'example/gradient',
    version: 1,
    description: 'A vertical gradient from one color at the top to another at the bottom, drawn on a CPU canvas into a texture',
    bindings: {
        parameters: {
            top: { types: ['vec3', 'color'], required: true },
            bottom: { types: ['vec3', 'color'], required: true },
        },
        textures: { target: { required: true } },
    },
    dependencies: { parameters: ['top', 'bottom'], resources: ['target'] },
    uploadOrientation: 'flipY',
})

const channel = value => {
    const numeric = typeof value === 'number' && Number.isFinite(value) ? value : 0
    return Math.round(Math.min(1, Math.max(0, numeric)) * 255)
}

const isRecord = value => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const ownProp = (obj, key) => (isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined)

const normalizeColor = (value, fallback) => {
    const src = Array.isArray(value) || ArrayBuffer.isView(value) ? value : null
    const isArray = Array.isArray(src)
    return [0, 1, 2].map(index => {
        const raw = src && index < src.length && (!isArray || Object.hasOwn(src, index)) ? src[index] : fallback[index]
        return typeof raw === 'number' && Number.isFinite(raw) ? raw : fallback[index]
    })
}

export const gradientProvider = Object.freeze({
    id: GRADIENT_DESCRIPTOR.id,
    version: GRADIENT_DESCRIPTOR.version,
    descriptor: GRADIENT_DESCRIPTOR,
    // create() runs once for each effect that declares the capability. The
    // host's createCanvas service, when it gives one, makes the canvas.
    create(options) {
        const bindings = ownProp(options, 'bindings')
        const paramBindings = ownProp(bindings, 'parameters')
        const textureBindings = ownProp(bindings, 'textures')
        const top = ownProp(paramBindings, 'top')
        const bottom = ownProp(paramBindings, 'bottom')
        const target = ownProp(textureBindings, 'target')
        if (typeof top !== 'string' || !top || typeof bottom !== 'string' || !bottom || typeof target !== 'string' || !target) {
            throw new TypeError('gradientProvider requires bindings.parameters.{top,bottom} and bindings.textures.target')
        }
        const host = ownProp(options, 'host')
        const createCanvas = host && typeof host.createCanvas === 'function'
            ? ((width, height) => host.createCanvas(width, height))
            : ((width, height) => {
                if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
                    throw new Error('gradientProvider requires host.createCanvas when document is unavailable')
                }
                const canvas = document.createElement('canvas')
                canvas.width = width
                canvas.height = height
                return canvas
            })
        return {
            async asyncInit(context) {
                const width = ownProp(context, 'width')
                const height = ownProp(context, 'height')
                const params = ownProp(context, 'params')
                if (!Number.isSafeInteger(width) || width <= 0 || !Number.isSafeInteger(height) || height <= 0) {
                    throw new RangeError('gradientProvider requires positive integer width and height')
                }
                if (typeof context?.updateTexture !== 'function') {
                    throw new TypeError('gradientProvider requires context.updateTexture')
                }
                const canvas = createCanvas(width, height)
                const ctx = canvas && typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null
                if (!ctx || typeof ctx.fillRect !== 'function') {
                    throw new Error('gradientProvider could not acquire a 2D canvas context')
                }
                const paramMap = params && typeof params === 'object' ? params : null
                const rawTop = paramMap && Object.hasOwn(paramMap, top) ? paramMap[top] : undefined
                const rawBottom = paramMap && Object.hasOwn(paramMap, bottom) ? paramMap[bottom] : undefined
                const from = normalizeColor(rawTop, [0, 0, 0])
                const to = normalizeColor(rawBottom, [1, 1, 1])
                for (let row = 0; row < height; row++) {
                    if (typeof context.isCancelled === 'function' && context.isCancelled()) return
                    const t = height > 1 ? row / (height - 1) : 0
                    const [r, g, b] = from.map((value, index) => {
                        const end = to[index]
                        if (t === 1) return channel(end)
                        const delta = end - value
                        return channel(Number.isFinite(delta) ? value + delta * t : value * (1 - t) + end * t)
                    })
                    ctx.fillStyle = `rgb(${r}, ${g}, ${b})`
                    ctx.fillRect(0, row, width, 1)
                }
                if (typeof context.isCancelled === 'function' && context.isCancelled()) return
                context.updateTexture(target, canvas)
            },
        }
    },
})
