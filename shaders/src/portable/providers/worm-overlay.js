/**
 * The noisemaker/worm-overlay capability, version 1.
 *
 * Draws layers of worm traces on a CPU 2D canvas and uploads the canvas into
 * a texture of the effect as it draws. A recipe states, as data, how each
 * layer is traced from the seed and density parameters. filter/fibers,
 * filter/scratches and filter/strayHair are each drawn from a recipe.
 *
 * For layer L (from 0) of a recipe:
 *   layerSeed = seed * layerSeed.multiply + L * layerSeed.step + layerSeed.offset
 *   a formula { base, modulus, divide } is
 *     base + (layerSeed % modulus) / divide   when modulus is given (divide defaults to 1)
 *     base                                    when it is not
 *   density   = density.base + density * density.scale
 *   lineWidth = max(lineWidth.minimum, canvas width / lineWidth.divide)
 *   behavior  is a name, or { even, odd } chosen by layerSeed % 2
 *   color     is { random: { scale, offset }, alpha }, which draws red, green and
 *             blue as floor(random * scale + offset) in that order, or
 *             { rgb: [r, g, b], alpha }, which draws nothing
 *
 * The seed parameter reads as 1 when it is 0 or absent, and the density
 * parameter reads as recipe.densityDefault when it is absent. With
 * checkEachLayer, the overlay stops before each layer if its regeneration was
 * cancelled; the tracer also checks as it draws.
 */

import { traceWorms } from '../../cpu/wormTracer.js'

// The tracer's behaviors (../../cpu/wormTracer.js).
const BEHAVIORS = ['obedient', 'unruly', 'chaotic']

const formula = {
    type: 'object',
    properties: {
        base: { type: 'number', required: true },
        modulus: { type: 'integer', minimum: 1 },
        divide: { type: 'number' },
    },
}

// The duration multiplies the tracer's steps, so it is bounded; the catalog's
// overlays stay well within it.
const durationFormula = {
    type: 'object',
    properties: {
        base: { type: 'number', minimum: 0, maximum: 64, required: true },
        modulus: { type: 'integer', minimum: 1, maximum: 64 },
        divide: { type: 'number', minimum: 1 },
    },
}

/** The descriptor: what a declaration of this capability may give, as data. */
export const WORM_OVERLAY_DESCRIPTOR = Object.freeze({
    id: 'noisemaker/worm-overlay',
    version: 1,
    description: 'Layers of worm traces drawn on a CPU 2D canvas and uploaded into a texture as they are drawn',
    options: {
        recipe: {
            type: 'object',
            required: true,
            properties: {
                layers: { type: 'integer', minimum: 1, maximum: 16, required: true },
                checkEachLayer: { type: 'boolean', required: true },
                layerSeed: {
                    type: 'object',
                    required: true,
                    properties: {
                        multiply: { type: 'number', required: true },
                        step: { type: 'number', required: true },
                        offset: { type: 'number', required: true },
                    },
                },
                densityDefault: { type: 'number', required: true },
                density: {
                    type: 'object',
                    required: true,
                    properties: { base: { type: 'number', minimum: 0, maximum: 4, required: true }, scale: { type: 'number', minimum: 0, maximum: 4, required: true } },
                },
                kink: { ...formula, required: true },
                stride: { type: 'number', required: true },
                strideDeviation: { type: 'number', required: true },
                duration: { ...durationFormula, required: true },
                behavior: {
                    type: 'object',
                    required: true,
                    properties: {
                        name: { type: 'string', enum: BEHAVIORS },
                        even: { type: 'string', enum: BEHAVIORS },
                        odd: { type: 'string', enum: BEHAVIORS },
                    },
                },
                flowFreq: { ...formula, required: true },
                lineWidth: {
                    type: 'object',
                    required: true,
                    properties: { minimum: { type: 'number', required: true }, divide: { type: 'number', required: true } },
                },
                color: {
                    type: 'object',
                    required: true,
                    properties: {
                        random: {
                            type: 'object',
                            properties: { scale: { type: 'number', required: true }, offset: { type: 'number', required: true } },
                        },
                        rgb: { type: 'array', items: { type: 'number', minimum: 0, maximum: 255 } },
                        alpha: { type: 'number', minimum: 0, maximum: 1, required: true },
                    },
                },
            },
        },
    },
    bindings: {
        parameters: {
            seed: { types: ['int', 'float'], required: true },
            density: { types: ['float', 'int'] },
        },
        textures: { overlay: { required: true } },
    },
    dependencies: { parameters: ['seed', 'density'], resources: [] },
    uploadOrientation: 'flipY',
})

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function evaluate(spec, layerSeed) {
    const base = ownProp(spec, 'base')
    const modulus = ownProp(spec, 'modulus')
    const rawDivide = ownProp(spec, 'divide')
    const divide = rawDivide === undefined ? 1 : rawDivide
    if (modulus === undefined) return base
    const remainder = ((layerSeed % modulus) + modulus) % modulus
    return base + remainder / divide
}

function behaviorOf(behavior, layerSeed) {
    const name = ownProp(behavior, 'name')
    if (name !== undefined) return name
    return (layerSeed % 2) === 0 ? ownProp(behavior, 'even') : ownProp(behavior, 'odd')
}

function colorFnOf(color) {
    const random = ownProp(color, 'random')
    const alpha = ownProp(color, 'alpha')
    if (random) {
        const scale = ownProp(random, 'scale')
        const offset = ownProp(random, 'offset')
        return (rng) => ({
            r: Math.floor(rng.float() * scale + offset),
            g: Math.floor(rng.float() * scale + offset),
            b: Math.floor(rng.float() * scale + offset),
            a: alpha
        })
    }
    const [r, g, b] = ownProp(color, 'rgb')
    return () => ({ r, g, b, a: alpha })
}

/**
 * The host's 2D canvas, as the overlay draws on it. willReadFrequently pins
 * the canvas to the software rasterizer: GPU-accelerated 2D canvases (Skia
 * Graphite on Metal, Skia Ganesh on GL) rasterize the same strokes
 * differently, so the overlay pixels would depend on the host.
 */
function defaultCreateCanvas(width, height) {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    return canvas
}

function formatValue(value) {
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

function assertPositiveSafeInteger(value, label) {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
        throw new RangeError(`drawWormOverlay ${label} must be a positive safe integer, got ${formatValue(value)}`)
    }
    return value
}

function assertNonNegativeSafeInteger(value, label) {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
        throw new RangeError(`drawWormOverlay ${label} must be a non-negative safe integer, got ${formatValue(value)}`)
    }
    return value
}

/**
 * Draw an overlay from a recipe, in an asyncInit context.
 * @param {object} recipe - The recipe option
 * @param {{seed: string, density?: string}} parameters - The parameter bindings: role to global name
 * @param {string} texture - The bound overlay texture's name
 * @param {object} context - The asyncInit context: { updateTexture, width, height, params, isCancelled }
 * @param {{createCanvas?: Function}} [host] - Host services
 * @param {{key: string|null, canvas: object|null}} [cache] - The full trace, kept for the next tile
 */
export async function drawWormOverlay(recipe, parameters, texture, context, host = {}, cache = null) {
    if (!isRecord(recipe)) {
        throw new TypeError('drawWormOverlay requires a recipe object')
    }
    if (!isRecord(context)) {
        throw new TypeError('drawWormOverlay requires a context object')
    }
    const updateTexture = typeof context.updateTexture === 'function'
        ? (tex, src) => context.updateTexture(tex, src)
        : null
    const width = ownProp(context, 'width')
    const height = ownProp(context, 'height')
    const params = ownProp(context, 'params')
    const hasIsCancelled = typeof context.isCancelled === 'function'
    if (typeof updateTexture !== 'function') {
        throw new TypeError('drawWormOverlay requires context.updateTexture to be a function')
    }
    checkWormOverlayRecipe(recipe)
    assertPositiveSafeInteger(width, 'width')
    assertPositiveSafeInteger(height, 'height')
    // Worms depend on the whole image, so a tile traces the full image and
    // uploads its own window. Without a tile region the full resolution is
    // the canvas size, and the trace and upload are unchanged.
    let drawWidth = width
    let drawHeight = height
    const fullResolution = ownProp(context, 'fullResolution')
    if (fullResolution !== undefined && fullResolution !== null) {
        if (typeof fullResolution !== 'object') {
            throw new RangeError(`drawWormOverlay fullResolution must be a 2-element dimension pair, got ${formatValue(fullResolution)}`)
        }
        drawWidth = assertPositiveSafeInteger(
            Object.hasOwn(fullResolution, 0) ? fullResolution[0] : undefined,
            'drawWidth'
        )
        drawHeight = assertPositiveSafeInteger(
            Object.hasOwn(fullResolution, 1) ? fullResolution[1] : undefined,
            'drawHeight'
        )
    }
    let tileX = 0
    let tileY = 0
    const tileOffset = ownProp(context, 'tileOffset')
    if (tileOffset !== undefined && tileOffset !== null) {
        if (typeof tileOffset !== 'object') {
            throw new RangeError(`drawWormOverlay tileOffset must be a 2-element offset pair, got ${formatValue(tileOffset)}`)
        }
        tileX = assertNonNegativeSafeInteger(
            Object.hasOwn(tileOffset, 0) ? tileOffset[0] : undefined,
            'tileOffset[0]'
        )
        tileY = assertNonNegativeSafeInteger(
            Object.hasOwn(tileOffset, 1) ? tileOffset[1] : undefined,
            'tileOffset[1]'
        )
    }
    if (tileX > drawWidth - width || tileY > drawHeight - height) {
        throw new RangeError('drawWormOverlay tile lies outside the full resolution')
    }
    const tiled = drawWidth !== width || drawHeight !== height ||
        tileX !== 0 || tileY !== 0
    const safeParameters = isRecord(parameters) ? parameters : {}
    const safeParams = isRecord(params) ? params : {}
    const seedKey = ownProp(safeParameters, 'seed')
    const rawSeed = typeof seedKey === 'string' && Object.hasOwn(safeParams, seedKey) ? safeParams[seedKey] : undefined
    const seed = (typeof rawSeed === 'number' && Number.isFinite(rawSeed) ? rawSeed : undefined) || 1
    const layerSeedAt = layer => seed * recipe.layerSeed.multiply + layer * recipe.layerSeed.step + recipe.layerSeed.offset
    // The layer seed is linear. Check its extrema before creating or publishing a canvas.
    if (!Number.isFinite(layerSeedAt(0)) || !Number.isFinite(layerSeedAt(recipe.layers - 1))) {
        throw new RangeError('drawWormOverlay layer seed must be finite')
    }
    const densityKey = ownProp(safeParameters, 'density')
    const rawDensity = typeof densityKey === 'string' && Object.hasOwn(safeParams, densityKey) ? safeParams[densityKey] : undefined
    const density = typeof rawDensity === 'number' && Number.isFinite(rawDensity)
        ? rawDensity
        : ownProp(recipe, 'densityDefault')
    const createCanvas = host && typeof host === 'object' && !Array.isArray(host) && typeof host.createCanvas === 'function'
        ? (w, h) => host.createCanvas(w, h)
        : defaultCreateCanvas
    const cancelCheck = hasIsCancelled ? () => context.isCancelled() : () => false
    const checkEachLayer = Boolean(ownProp(recipe, 'checkEachLayer'))
    if ((tiled || !checkEachLayer) && cancelCheck()) return

    // The upload is the tile's window of the trace. The texture y axis runs
    // from the bottom (uploadOrientation 'flipY'), as the tile offset does.
    const publish = (source) => {
        if (!tiled) {
            updateTexture(texture, source)
            return
        }
        const output = createCanvas(width, height)
        const outCtx = output && typeof output.getContext === 'function'
            ? output.getContext('2d', { willReadFrequently: true })
            : null
        if (!outCtx) {
            throw new Error('drawWormOverlay: unable to acquire 2d canvas context for tile output')
        }
        outCtx.drawImage(source,
            tileX, drawHeight - height - tileY, width, height,
            0, 0, width, height)
        updateTexture(texture, output)
    }

    // The trace depends only on seed, density and image size, so a later tile
    // reuses it and uploads its window with no await.
    const cacheRecord = isRecord(cache) ? cache : null
    const cachedCanvas = cacheRecord ? ownProp(cacheRecord, 'canvas') : null
    const key = `${drawWidth}x${drawHeight}|${seed}|${density}`
    if (tiled && cacheRecord && ownProp(cacheRecord, 'key') === key && cachedCanvas) {
        publish(cachedCanvas)
        return
    }

    const canvas = createCanvas(drawWidth, drawHeight)
    const ctx = canvas && typeof canvas.getContext === 'function'
        ? canvas.getContext('2d', { willReadFrequently: true })
        : null
    if (!ctx) {
        throw new Error('drawWormOverlay: unable to acquire 2d canvas context')
    }
    ctx.clearRect(0, 0, drawWidth, drawHeight)
    // One pass uploads the cleared canvas before the first worm, as the
    // inline overlays do. Tiled output uploads nothing until the trace is
    // complete, so no cleared window can reach a tile frame.
    if (!tiled) publish(canvas)

    const traceDensity = recipe.density.base + density * recipe.density.scale
    const colorFn = colorFnOf(recipe.color)
    // A stopped trace must not be cached, even if the next check is false.
    let cancelledSeen = false
    const checkCancelled = () => {
        const stop = cancelCheck()
        if (stop) cancelledSeen = true
        return stop
    }

    for (let layer = 0; layer < recipe.layers; layer++) {
        if (cancelledSeen || (checkEachLayer && cancelCheck())) return

        const layerSeed = layerSeedAt(layer)

        await traceWorms(ctx, {
            width: drawWidth, height: drawHeight,
            seed: layerSeed,
            density: traceDensity,
            kink: evaluate(recipe.kink, layerSeed),
            stride: recipe.stride,
            strideDeviation: recipe.strideDeviation,
            duration: evaluate(recipe.duration, layerSeed),
            behavior: behaviorOf(recipe.behavior, layerSeed),
            flowFreq: evaluate(recipe.flowFreq, layerSeed),
            lineWidth: Math.max(recipe.lineWidth.minimum, drawWidth / recipe.lineWidth.divide),
            colorFn,
            isCancelled: checkCancelled,
            onProgress: tiled ? undefined : () => publish(canvas)
        })
    }
    if (cancelledSeen || cancelCheck()) return
    if (cacheRecord) {
        cacheRecord.key = key
        cacheRecord.canvas = canvas
    }
    // The tiled upload carries every layer; the one-pass trace uploaded at
    // its final progress step.
    if (tiled) publish(canvas)
}

/**
 * What a recipe must hold beyond its descriptor's schema, which a schema of
 * this form cannot state. A recipe that fails is refused when the effect
 * registers, rather than failing on every draw.
 * @param {object} recipe
 */
export function checkWormOverlayRecipe(recipe) {
    if (!isRecord(recipe)) {
        throw new Error('the worm overlay recipe is refused: recipe must be an object')
    }
    const problems = []
    const layers = ownProp(recipe, 'layers')
    if (!Number.isSafeInteger(layers) || layers < 1) {
        problems.push('layers must be a positive integer')
    }
    for (const key of ['densityDefault', 'stride', 'strideDeviation']) {
        const value = ownProp(recipe, key)
        if (typeof value !== 'number' || !Number.isFinite(value)) {
            problems.push(`${key} must be a finite number`)
        }
    }
    const layerSeed = ownProp(recipe, 'layerSeed')
    const density = ownProp(recipe, 'density')
    const color = ownProp(recipe, 'color')
    const behavior = ownProp(recipe, 'behavior')
    if (!isRecord(layerSeed)) {
        problems.push('layerSeed must be an object')
    } else {
        for (const key of ['multiply', 'step', 'offset']) {
            const value = ownProp(layerSeed, key)
            if (typeof value !== 'number' || !Number.isFinite(value)) {
                problems.push(`layerSeed.${key} must be a finite number`)
            }
        }
    }
    if (!isRecord(density)) {
        problems.push('density must be an object')
    } else {
        for (const key of ['base', 'scale']) {
            const value = ownProp(density, key)
            if (typeof value !== 'number' || !Number.isFinite(value)) {
                problems.push(`density.${key} must be a finite number`)
            }
        }
    }
    if (!isRecord(color)) {
        problems.push('color must be an object')
    } else {
        const colorRandom = ownProp(color, 'random')
        const colorRgb = ownProp(color, 'rgb')
        const colorAlpha = ownProp(color, 'alpha')
        const hasRandom = colorRandom !== undefined
        const hasRgb = colorRgb !== undefined
        if (hasRandom === hasRgb) problems.push('color gives one of random and rgb')
        if (hasRandom) {
            if (!isRecord(colorRandom)) {
                problems.push('color.random must be an object')
            } else {
                for (const key of ['scale', 'offset']) {
                    const value = ownProp(colorRandom, key)
                    if (typeof value !== 'number' || !Number.isFinite(value)) {
                        problems.push(`color.random.${key} must be a finite number`)
                    }
                }
            }
        }
        const validRgb = Array.isArray(colorRgb) &&
            colorRgb.length === 3 &&
            Object.hasOwn(colorRgb, 0) && typeof colorRgb[0] === 'number' && Number.isFinite(colorRgb[0]) &&
            Object.hasOwn(colorRgb, 1) && typeof colorRgb[1] === 'number' && Number.isFinite(colorRgb[1]) &&
            Object.hasOwn(colorRgb, 2) && typeof colorRgb[2] === 'number' && Number.isFinite(colorRgb[2])
        if (hasRgb && !validRgb) {
            problems.push('color.rgb holds three finite numbers for red, green and blue')
        }
        if (typeof colorAlpha !== 'number' || !Number.isFinite(colorAlpha) || colorAlpha < 0 || colorAlpha > 1) {
            problems.push('color.alpha must be a finite number between 0 and 1')
        }
    }
    if (!isRecord(behavior)) {
        problems.push('behavior must be an object')
    } else {
        const name = ownProp(behavior, 'name')
        const even = ownProp(behavior, 'even')
        const odd = ownProp(behavior, 'odd')
        if (name === undefined && (even === undefined || odd === undefined)) {
            problems.push('behavior gives a name, or both even and odd')
        }
        if (name !== undefined && (even !== undefined || odd !== undefined)) {
            problems.push('behavior gives a name or even and odd, not both')
        }
        if (name !== undefined && !BEHAVIORS.includes(name)) {
            problems.push(`behavior.name must be one of ${BEHAVIORS.join(', ')}`)
        }
        if (even !== undefined && !BEHAVIORS.includes(even)) {
            problems.push(`behavior.even must be one of ${BEHAVIORS.join(', ')}`)
        }
        if (odd !== undefined && !BEHAVIORS.includes(odd)) {
            problems.push(`behavior.odd must be one of ${BEHAVIORS.join(', ')}`)
        }
    }
    for (const field of ['kink', 'duration', 'flowFreq']) {
        const spec = ownProp(recipe, field)
        if (!isRecord(spec)) {
            problems.push(`${field} must be an object`)
        } else {
            const base = ownProp(spec, 'base')
            const modulus = ownProp(spec, 'modulus')
            const divide = ownProp(spec, 'divide')
            if (typeof base !== 'number' || !Number.isFinite(base)) {
                problems.push(`${field}.base must be a finite number`)
            }
            if (modulus !== undefined && (!Number.isSafeInteger(modulus) || modulus < 1)) {
                problems.push(`${field}.modulus must be a positive integer`)
            }
            if (divide !== undefined && (typeof divide !== 'number' || !Number.isFinite(divide) || divide <= 0)) {
                problems.push(`${field}.divide must be a positive finite number`)
            }
        }
    }
    const lineWidth = ownProp(recipe, 'lineWidth')
    if (!isRecord(lineWidth)) {
        problems.push('lineWidth must be an object')
    } else {
        const minimum = ownProp(lineWidth, 'minimum')
        const divide = ownProp(lineWidth, 'divide')
        if (typeof minimum !== 'number' || !Number.isFinite(minimum)) {
            problems.push('lineWidth.minimum must be a finite number')
        }
        if (typeof divide !== 'number' || !Number.isFinite(divide) || divide <= 0) {
            problems.push('lineWidth.divide must be a positive finite number')
        }
    }
    if (problems.length) throw new Error(`the worm overlay recipe is refused: ${problems.join('; ')}`)
}

/**
 * The provider: create() runs once per registered effect, and gives the
 * effect its asyncInit.
 * @param {{options: {recipe: object}, bindings: object, host: object}} input
 */
export function createWormOverlay(input) {
    if (!isRecord(input)) {
        throw new Error('the worm overlay provider requires an input object')
    }
    const options = ownProp(input, 'options')
    const bindings = ownProp(input, 'bindings')
    const rawHost = ownProp(input, 'host')
    if (!isRecord(options)) {
        throw new Error('the worm overlay provider requires an options object')
    }
    const recipe = ownProp(options, 'recipe')
    checkWormOverlayRecipe(recipe)
    if (!isRecord(bindings)) {
        throw new Error('the worm overlay provider requires a bindings object')
    }
    const rawParameters = ownProp(bindings, 'parameters')
    const parameters = isRecord(rawParameters) ? rawParameters : {}
    const textures = ownProp(bindings, 'textures')
    const texture = ownProp(textures, 'overlay')
    if (typeof texture !== 'string' || !texture) {
        throw new Error('the worm overlay provider requires a bindings.textures.overlay name')
    }
    const safeHost = isRecord(rawHost) ? rawHost : {}
    // One full-resolution trace serves every tile of the current seed,
    // density and image size.
    let cache = { key: null, canvas: null }
    return {
        asyncInit(context) {
            return drawWormOverlay(recipe, parameters, texture, context, safeHost, cache)
        },
        onDestroy() {
            cache = { key: null, canvas: null }
        }
    }
}

export const wormOverlayProvider = Object.freeze({
    id: WORM_OVERLAY_DESCRIPTOR.id,
    version: WORM_OVERLAY_DESCRIPTOR.version,
    descriptor: WORM_OVERLAY_DESCRIPTOR,
    create: createWormOverlay,
})

/** The recipes of the catalog's overlays, as their definitions draw them. */
export const WORM_OVERLAY_RECIPES = /* @__PURE__ */ Object.freeze({
    fibers: {
        layers: 4,
        checkEachLayer: true,
        layerSeed: { multiply: 1000, step: 137, offset: 0 },
        densityDefault: 0.5,
        density: { base: 0.5, scale: 2.0 },
        kink: { base: 5, modulus: 5 },
        stride: 0.75,
        strideDeviation: 0.125,
        duration: { base: 1 },
        behavior: { name: 'chaotic' },
        flowFreq: { base: 4 },
        lineWidth: { minimum: 1.5, divide: 384 },
        color: { random: { scale: 200, offset: 55 }, alpha: 0.5 },
    },
    scratches: {
        layers: 4,
        checkEachLayer: true,
        layerSeed: { multiply: 1000, step: 251, offset: 0 },
        densityDefault: 0.3,
        density: { base: 0.1, scale: 0.4 },
        kink: { base: 0.125, modulus: 50, divide: 400 },
        stride: 0.75,
        strideDeviation: 0.5,
        duration: { base: 2, modulus: 3 },
        behavior: { even: 'obedient', odd: 'unruly' },
        flowFreq: { base: 2, modulus: 3 },
        lineWidth: { minimum: 0.5, divide: 1024 },
        color: { rgb: [255, 255, 255], alpha: 1.0 },
    },
    strayHair: {
        layers: 1,
        checkEachLayer: false,
        layerSeed: { multiply: 1000, step: 0, offset: 42 },
        densityDefault: 0.5,
        density: { base: 0.001, scale: 0.004 },
        kink: { base: 5, modulus: 45 },
        stride: 0.5,
        strideDeviation: 0.25,
        duration: { base: 8, modulus: 8 },
        behavior: { name: 'unruly' },
        flowFreq: { base: 4 },
        lineWidth: { minimum: 1, divide: 400 },
        color: { random: { scale: 30, offset: 0 }, alpha: 0.666 },
    },
})
