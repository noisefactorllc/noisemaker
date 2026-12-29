export const DEFAULT_REFERENCE_SIZE = 128
export const CATALOG_REFERENCE_SIZE = 256
export const ORIENTATION_MARGIN = 0.1
export const ORIENTATION_FLOOR = 0.25

export const DIHEDRAL_SQUARE = Object.freeze([
    'authored',
    'mirrorX',
    'flipY',
    'rotate180',
    'rotate90CW',
    'rotate90CCW',
    'transpose',
    'antiTranspose',
])

export const DIHEDRAL_RECT = Object.freeze([
    'authored',
    'mirrorX',
    'flipY',
    'rotate180',
])

export function isPlainRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isDetachedView(value) {
    return ArrayBuffer.isView(value) && Boolean(value.buffer?.detached)
}

function isSafeRgbaDimensions(width, height) {
    return (
        Number.isSafeInteger(width) &&
        width >= 1 &&
        Number.isSafeInteger(height) &&
        height >= 1 &&
        width <= Math.floor(Number.MAX_SAFE_INTEGER / 4) &&
        height <= Math.floor(Number.MAX_SAFE_INTEGER / (width * 4))
    )
}

export function ownProp(obj, key) {
    return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

export function ownOr(obj, key, fallback) {
    const value = ownProp(obj, key)
    return value === undefined ? fallback : value
}

function formatVal(value) {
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

export function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v
}

/**
 * Resolve the non-mirror symbolic `wrap` choice for an effect definition that
 * offers a `mirror` wrap mode: `clamp` when available, otherwise `repeat`.
 * Returns null when the effect does not offer a mirror wrap mode.
 * @param {object} definition
 * @returns {'clamp'|'repeat'|null}
 */
export function wrapOverrideForDefinition(definition) {
    const globals = ownProp(definition, 'globals')
    const wrap = ownProp(globals, 'wrap')
    const choices = ownProp(wrap, 'choices')
    if (!isPlainRecord(choices)) return null
    if (!Object.hasOwn(choices, 'mirror')) return null
    const clampChoice = ownProp(choices, 'clamp')
    if (clampChoice !== undefined && clampChoice !== null) {
        return 'clamp'
    }
    const repeatChoice = ownProp(choices, 'repeat')
    if (repeatChoice !== undefined && repeatChoice !== null) {
        return 'repeat'
    }
    throw new Error(`Effect ${formatVal(ownProp(definition, 'namespace'))}/${formatVal(ownProp(definition, 'func'))} offers mirror wrap with neither clamp nor repeat choice`)
}

/**
 * Generate a deterministic, CPU-authored asymmetric RGBA image (top row first)
 * that breaks all 8 dihedral symmetries (square) or all 4 rectangle-preserving
 * symmetries (non-square).
 * @param {number} width
 * @param {number} [height=width]
 * @returns {{ width: number, height: number, data: Uint8Array }}
 */
export function assertPositiveIntDimensions(width, height, fnName) {
    if (!isSafeRgbaDimensions(width, height)) {
        throw new RangeError(`${fnName} requires positive integer dimensions, got ${formatVal(width)}x${formatVal(height)}`)
    }
}

export function generateAsymmetricReference(width, height = width) {
    assertPositiveIntDimensions(width, height, 'generateAsymmetricReference')
    let seed = 0x2280f15
    const rand = () => {
        seed |= 0
        seed = (seed + 0x6d2b79f5) | 0
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }

    const shapes = Array.from({ length: 400 }, () => ({
        disc: rand() < 0.5,
        x: rand() * width,
        y: rand() * height,
        r: (3 / 256 + rand() * (15 / 256)) * Math.min(width, height),
        w: (4 / 256 + rand() * (30 / 256)) * width,
        h: (4 / 256 + rand() * (30 / 256)) * height,
        c: [
            Math.floor(rand() * 256),
            Math.floor(rand() * 256),
            Math.floor(rand() * 256),
            255,
        ],
    }))

    const data = new Uint8Array(width * height * 4)
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            let color = [96, 96, 96, 255]
            for (const s of shapes) {
                const hit = s.disc
                    ? Math.hypot(x + 0.5 - s.x, y + 0.5 - s.y) < s.r
                    : x >= s.x && x < s.x + s.w && y >= s.y && y < s.y + s.h
                if (hit) color = s.c
            }
            const idx = (y * width + x) * 4
            data[idx] = color[0]
            data[idx + 1] = color[1]
            data[idx + 2] = color[2]
            data[idx + 3] = color[3]
        }
    }
    return { width, height, data }
}

/**
 * Asymmetric 4-corner cube/heightmap reference image (top row first):
 * red=255 everywhere (density), green=255 on right half, blue=255 on top half.
 * All 4 quadrants have distinct colors (TL magenta, TR white, BL red, BR yellow),
 * breaking all 8 dihedral symmetries.
 * @param {number} width
 * @param {number} [height=width]
 * @returns {{ width: number, height: number, data: Uint8Array }}
 */
export function generateAsymmetricCubeReference(width, height = width) {
    assertPositiveIntDimensions(width, height, 'generateAsymmetricCubeReference')
    const data = new Uint8Array(width * height * 4)
    const halfX = width / 2
    const halfY = height / 2
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const idx = (y * width + x) * 4
            data[idx] = 255
            data[idx + 1] = x < halfX ? 0 : 255
            data[idx + 2] = y < halfY ? 255 : 0
            data[idx + 3] = 255
        }
    }
    return { width, height, data }
}

/**
 * CPU-authored uvMap reference image (top row first):
 * red rises to the right, green rises to the top.
 * @param {number} width
 * @param {number} [height=width]
 * @returns {{ width: number, height: number, data: Uint8Array }}
 */
export function generateUvReference(width, height = width) {
    assertPositiveIntDimensions(width, height, 'generateUvReference')
    const data = new Uint8Array(width * height * 4)
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const idx = (y * width + x) * 4
            data[idx] = Math.round(255 * (x + 0.5) / width)
            data[idx + 1] = Math.round(255 * (1 - (y + 0.5) / height))
            data[idx + 2] = 0
            data[idx + 3] = 255
        }
    }
    return { width, height, data }
}

/**
 * Top-left white quadrant over black (top row first) for locating control-map inputs.
 * @param {number} width
 * @param {number} [height=width]
 * @returns {{ width: number, height: number, data: Uint8Array }}
 */
export function generateQuadrantReference(width, height = width) {
    assertPositiveIntDimensions(width, height, 'generateQuadrantReference')
    const data = new Uint8Array(width * height * 4)
    const halfX = width / 2
    const halfY = height / 2
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const idx = (y * width + x) * 4
            const v = x < halfX && y < halfY ? 255 : 0
            data[idx] = v
            data[idx + 1] = v
            data[idx + 2] = v
            data[idx + 3] = 255
        }
    }
    return { width, height, data }
}

/**
 * Solid black RGBA reference image (top row first).
 * @param {number} width
 * @param {number} [height=width]
 * @returns {{ width: number, height: number, data: Uint8Array }}
 */
export function generateBlackReference(width, height = width) {
    assertPositiveIntDimensions(width, height, 'generateBlackReference')
    const data = new Uint8Array(width * height * 4)
    for (let i = 3; i < data.length; i += 4) data[i] = 255
    return { width, height, data }
}

function dihedralSourceCoords(name, x, y, width, height) {
    switch (name) {
        case 'authored': return [x, y]
        case 'mirrorX': return [width - 1 - x, y]
        case 'flipY': return [x, height - 1 - y]
        case 'rotate180': return [width - 1 - x, height - 1 - y]
        case 'rotate90CW': return [y, width - 1 - x]
        case 'rotate90CCW': return [height - 1 - y, x]
        case 'transpose': return [y, x]
        case 'antiTranspose': return [height - 1 - y, width - 1 - x]
        default:
            throw new Error(`Unknown dihedral transform: ${formatVal(name)}`)
    }
}

function isPixelBuffer(value) {
    return Array.isArray(value) || (
        ArrayBuffer.isView(value) &&
        !(value instanceof DataView) &&
        !(value instanceof BigInt64Array) &&
        !(value instanceof BigUint64Array)
    )
}

function assertValidRgbaImage(image, label = 'image') {
    const data = ownProp(image, 'data')
    if (!isPlainRecord(image) || !isPixelBuffer(data)) {
        throw new TypeError(`${label} must provide width, height, and RGBA data`)
    }
    if (isDetachedView(data)) {
        throw new TypeError(`${label} data buffer must not be detached`)
    }
    const width = ownProp(image, 'width')
    const height = ownProp(image, 'height')
    if (!isSafeRgbaDimensions(width, height)) {
        throw new Error(`${label} has invalid dimensions: ${formatVal(width)}x${formatVal(height)}`)
    }
    const expectedLen = width * height * 4
    if (data.length !== expectedLen) {
        throw new Error(`${label} data length ${data.length} does not match ${width}x${height}x4`)
    }
    if (Array.isArray(data)) {
        const snapshot = new Float64Array(expectedLen)
        for (let i = 0; i < expectedLen; i++) {
            if (!Object.hasOwn(data, i)) {
                throw new RangeError(`${label} data has sparse hole at index ${i}`)
            }
            const value = data[i]
            if (typeof value !== 'number' || !Number.isFinite(value)) {
                throw new RangeError(`${label} data has non-finite sample at index ${i}`)
            }
            snapshot[i] = value
        }
        return { width, height, data: snapshot }
    }
    if (
        data instanceof Float32Array ||
        data instanceof Float64Array ||
        (typeof globalThis.Float16Array === 'function' && data instanceof globalThis.Float16Array)
    ) {
        for (let i = 0; i < expectedLen; i++) {
            if (!Number.isFinite(data[i])) {
                throw new RangeError(`${label} data has non-finite sample at index ${i}`)
            }
        }
    }
    return { width, height, data }
}

/**
 * Return a copy of an RGBA image under one dihedral symmetry transform.
 * @param {{ width: number, height: number, data: Uint8Array|Buffer }} image
 * @param {string} transformName
 * @returns {{ width: number, height: number, data: Uint8Array }}
 */
export function transformImage(image, transformName) {
    const { width, height, data } = assertValidRgbaImage(image)
    if (width !== height && !DIHEDRAL_RECT.includes(transformName)) {
        throw new Error(`Transform ${formatVal(transformName)} requires a square image (got ${width}x${height})`)
    }
    const out = new Uint8Array(width * height * 4)
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const [sx, sy] = dihedralSourceCoords(transformName, x, y, width, height)
            const src = (sy * width + sx) * 4
            const dst = (y * width + x) * 4
            out[dst] = data[src]
            out[dst + 1] = data[src + 1]
            out[dst + 2] = data[src + 2]
            out[dst + 3] = data[src + 3]
        }
    }
    return { width, height, data: out }
}

/**
 * Crop a sub-rectangle [x0, y0, x1, y1) from an RGBA image (top row first).
 */
export function cropImage(image, x0, y0, x1, y1) {
    const src = assertValidRgbaImage(image)
    if (
        !Number.isSafeInteger(x0) || !Number.isSafeInteger(y0) ||
        !Number.isSafeInteger(x1) || !Number.isSafeInteger(y1) ||
        x0 < 0 || y0 < 0 || x1 > src.width || y1 > src.height ||
        x1 <= x0 || y1 <= y0
    ) {
        throw new Error(`Invalid crop bounds [${formatVal(x0)}, ${formatVal(y0)}, ${formatVal(x1)}, ${formatVal(y1)}) for ${src.width}x${src.height} image`)
    }
    const width = x1 - x0
    const height = y1 - y0
    const data = new Uint8Array(width * height * 4)
    for (let y = 0; y < height; y++) {
        const srcRow = ((y0 + y) * src.width + x0) * 4
        const dstRow = y * width * 4
        data.set(src.data.subarray(srcRow, srcRow + width * 4), dstRow)
    }
    return { width, height, data }
}

/**
 * Resize an RGBA image with bilinear sampling (top row first).
 */
export function resizeImage(image, dstWidth, dstHeight) {
    const src = assertValidRgbaImage(image)
    if (!isSafeRgbaDimensions(dstWidth, dstHeight)) {
        throw new Error(`Invalid resize dimensions: ${formatVal(dstWidth)}x${formatVal(dstHeight)}`)
    }
    const data = new Uint8Array(dstWidth * dstHeight * 4)
    for (let y = 0; y < dstHeight; y++) {
        const fy = (y + 0.5) / dstHeight * src.height - 0.5
        const y0 = clamp(Math.floor(fy), 0, src.height - 1)
        const y1 = clamp(y0 + 1, 0, src.height - 1)
        const wy = clamp(fy - y0, 0, 1)
        for (let x = 0; x < dstWidth; x++) {
            const fx = (x + 0.5) / dstWidth * src.width - 0.5
            const x0 = clamp(Math.floor(fx), 0, src.width - 1)
            const x1 = clamp(x0 + 1, 0, src.width - 1)
            const wx = clamp(fx - x0, 0, 1)
            const i00 = (y0 * src.width + x0) * 4
            const i10 = (y0 * src.width + x1) * 4
            const i01 = (y1 * src.width + x0) * 4
            const i11 = (y1 * src.width + x1) * 4
            const dst = (y * dstWidth + x) * 4
            for (let c = 0; c < 4; c++) {
                const top = src.data[i00 + c] * (1 - wx) + src.data[i10 + c] * wx
                const bot = src.data[i01 + c] * (1 - wx) + src.data[i11 + c] * wx
                data[dst + c] = Math.round(top * (1 - wy) + bot * wy)
            }
        }
    }
    return { width: dstWidth, height: dstHeight, data }
}

function extractChannels(image) {
    const { width, height, data } = image
    const n = width * height
    const channels = [new Float32Array(n), new Float32Array(n), new Float32Array(n), new Float32Array(n)]
    for (let i = 0; i < n; i++) {
        const r = data[i * 4]
        const g = data[i * 4 + 1]
        const b = data[i * 4 + 2]
        channels[0][i] = r
        channels[1][i] = g
        channels[2][i] = b
        channels[3][i] = r * 0.299 + g * 0.587 + b * 0.114
    }
    return channels
}

function sobelMagnitude(luma, width, height) {
    const out = new Float32Array(width * height)
    for (let y = 1; y < height - 1; y++) {
        for (let x = 1; x < width - 1; x++) {
            const p = (dx, dy) => luma[(y + dy) * width + x + dx]
            const gx = p(1, -1) + 2 * p(1, 0) + p(1, 1) - p(-1, -1) - 2 * p(-1, 0) - p(-1, 1)
            const gy = p(-1, 1) + 2 * p(0, 1) + p(1, 1) - p(-1, -1) - 2 * p(0, -1) - p(1, -1)
            out[y * width + x] = Math.hypot(gx, gy)
        }
    }
    return out
}

function normalizedCrossCorrelation(a, b) {
    const n = a.length
    if (n === 0 || b.length !== n) {
        throw new Error(`Channel length mismatch: ${a.length} vs ${b.length}`)
    }
    const aIsArray = Array.isArray(a)
    const bIsArray = Array.isArray(b)
    const aVals = aIsArray ? new Float64Array(n) : a
    const bVals = bIsArray ? new Float64Array(n) : b
    let ma = 0
    let mb = 0
    for (let i = 0; i < n; i++) {
        const av = aIsArray && !Object.hasOwn(a, i) ? undefined : a[i]
        const bv = bIsArray && !Object.hasOwn(b, i) ? undefined : b[i]
        if (typeof av !== 'number' || typeof bv !== 'number' || !Number.isFinite(av) || !Number.isFinite(bv)) {
            throw new Error(`Non-finite feature sample at index ${i}`)
        }
        if (aIsArray) aVals[i] = av
        if (bIsArray) bVals[i] = bv
        ma += av
        mb += bv
    }
    ma /= n
    mb /= n
    let ab = 0
    let aa = 0
    let bb = 0
    for (let i = 0; i < n; i++) {
        const da = aVals[i] - ma
        const db = bVals[i] - mb
        ab += da * db
        aa += da * da
        bb += db * db
    }
    return aa < 1e-6 * n || bb < 1e-6 * n ? 0 : ab / Math.sqrt(aa * bb)
}

function transformPlane(plane, width, height, transformName) {
    const out = new Float32Array(width * height)
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const [sx, sy] = dihedralSourceCoords(transformName, x, y, width, height)
            out[y * width + x] = plane[sy * width + sx]
        }
    }
    return out
}

/**
 * Precompute RGB, luma and Sobel edge features for an RGBA image.
 */
export function imageFeatures(image) {
    const validated = assertValidRgbaImage(image)
    const channels = extractChannels(validated)
    const edge = sobelMagnitude(channels[3], validated.width, validated.height)
    return { width: validated.width, height: validated.height, channels, edge }
}

function snapshotFeaturePlane(plane) {
    if (!Array.isArray(plane)) return plane
    const n = plane.length
    const out = new Float64Array(n)
    for (let i = 0; i < n; i++) {
        if (!Object.hasOwn(plane, i)) {
            throw new Error(`Non-finite feature sample at index ${i}`)
        }
        const value = plane[i]
        if (typeof value !== 'number' || !Number.isFinite(value)) {
            throw new Error(`Non-finite feature sample at index ${i}`)
        }
        out[i] = value
    }
    return out
}

function assertValidFeatures(feat, fnName, rawChannels = ownProp(feat, 'channels')) {
    const rawEdge = ownProp(feat, 'edge')
    if (!Array.isArray(rawChannels) || rawChannels.length === 0 || !isPixelBuffer(rawEdge)) {
        throw new TypeError(`${fnName} requires precomputed image feature objects`)
    }
    if (isDetachedView(rawEdge)) {
        throw new TypeError(`${fnName} feature buffers must not be detached`)
    }
    const channels = []
    for (let i = 0; i < rawChannels.length; i++) {
        if (!Object.hasOwn(rawChannels, i)) {
            throw new TypeError(`${fnName} requires precomputed image feature objects`)
        }
        const channel = rawChannels[i]
        if (!isPixelBuffer(channel)) {
            throw new TypeError(`${fnName} requires precomputed image feature objects`)
        }
        if (isDetachedView(channel)) {
            throw new TypeError(`${fnName} feature buffers must not be detached`)
        }
        channels.push(snapshotFeaturePlane(channel))
    }
    return { channels, edge: snapshotFeaturePlane(rawEdge) }
}

function assertFeaturePlaneLengths(feat, width, height, label) {
    const expectedLen = width * height
    if (!Number.isSafeInteger(expectedLen)) {
        throw new RangeError(`${label} feature dimensions overflow safe integer length: ${width}x${height}`)
    }
    for (let i = 0; i < feat.channels.length; i++) {
        if (feat.channels[i].length !== expectedLen) {
            throw new Error(`${label} channel ${i} length ${feat.channels[i].length} does not match ${width}x${height}`)
        }
    }
    if (feat.edge.length !== expectedLen) {
        throw new Error(`${label} edge length ${feat.edge.length} does not match ${width}x${height}`)
    }
}

/**
 * Maximum |NCC| similarity between two same-sized feature sets.
 */
export function featureSimilarity(a, b) {
    const featA = assertValidFeatures(a, 'featureSimilarity')
    const featB = assertValidFeatures(b, 'featureSimilarity')
    let best = 0
    for (const ca of featA.channels) {
        for (const cb of featB.channels) {
            best = Math.max(best, Math.abs(normalizedCrossCorrelation(ca, cb)))
        }
    }
    best = Math.max(best, normalizedCrossCorrelation(featA.edge, featB.edge))
    return Number(best.toFixed(4))
}

function resolveFeatureInput(input, fnName) {
    const rawChannels = ownProp(input, 'channels')
    if (rawChannels === undefined) return imageFeatures(input)
    const { channels, edge } = assertValidFeatures(input, fnName, rawChannels)
    return {
        width: ownProp(input, 'width'),
        height: ownProp(input, 'height'),
        channels,
        edge,
    }
}

/**
 * Score an observed image against a reference image under all dihedral
 * orientations (8 for square images, 4 for non-square images).
 */
export function orientationScores(observed, reference) {
    if (!isPlainRecord(observed)) {
        throw new TypeError('orientationScores requires an observed image or feature object')
    }
    if (!isPlainRecord(reference)) {
        throw new TypeError('orientationScores requires a reference image or feature object')
    }
    const obsFeat = resolveFeatureInput(observed, 'orientationScores')
    const refFeat = resolveFeatureInput(reference, 'orientationScores')
    const obsW = obsFeat.width
    const obsH = obsFeat.height
    const refW = refFeat.width
    const refH = refFeat.height
    if (!Number.isSafeInteger(obsW) || obsW < 1 || !Number.isSafeInteger(obsH) || obsH < 1 ||
        !Number.isSafeInteger(refW) || refW < 1 || !Number.isSafeInteger(refH) || refH < 1) {
        throw new TypeError('orientationScores requires positive integer feature dimensions')
    }
    if (obsW !== refW || obsH !== refH) {
        throw new Error(`Image size mismatch: observed ${obsW}x${obsH} vs reference ${refW}x${refH}`)
    }
    assertFeaturePlaneLengths(obsFeat, obsW, obsH, 'observed')
    assertFeaturePlaneLengths(refFeat, refW, refH, 'reference')
    const transforms = obsW === obsH ? DIHEDRAL_SQUARE : DIHEDRAL_RECT
    const scores = {}
    for (const name of transforms) {
        let best = 0
        const refChannels = name === 'authored'
            ? refFeat.channels
            : refFeat.channels.map(c => transformPlane(c, refW, refH, name))
        for (const oc of obsFeat.channels) {
            for (const rc of refChannels) {
                best = Math.max(best, Math.abs(normalizedCrossCorrelation(oc, rc)))
            }
        }
        const refEdge = name === 'authored'
            ? refFeat.edge
            : transformPlane(refFeat.edge, refW, refH, name)
        best = Math.max(best, normalizedCrossCorrelation(obsFeat.edge, refEdge))
        scores[name] = Number(best.toFixed(4))
    }
    return scores
}

/**
 * Classify orientation scores into 'upright', 'FLIPPED:<transform>', 'no-image', or 'inconclusive'.
 */
export function classifyOrientation(scores, options = {}) {
    if (!isPlainRecord(scores)) {
        throw new TypeError('classifyOrientation requires a scores object')
    }
    if (options !== undefined && options !== null && !isPlainRecord(options)) {
        throw new TypeError('classifyOrientation options must be a plain object')
    }
    const margin = ownOr(options, 'margin', ORIENTATION_MARGIN)
    const floor = ownOr(options, 'floor', ORIENTATION_FLOOR)
    if (!Number.isFinite(margin) || margin < 0 || !Number.isFinite(floor) || floor < 0) {
        throw new RangeError(`Invalid classifyOrientation thresholds: margin=${formatVal(margin)}, floor=${formatVal(floor)}`)
    }
    let hasAuthored = false
    let authored = Number.NaN
    const others = []
    for (const name of Object.keys(scores)) {
        const value = scores[name]
        if (name === 'authored') {
            hasAuthored = true
            authored = value
        } else {
            others.push([name, value])
        }
    }
    if (!hasAuthored || !Number.isFinite(authored)) {
        throw new Error('classifyOrientation requires a finite authored score')
    }
    if (others.length === 0) {
        throw new Error('classifyOrientation requires at least one non-authored orientation score')
    }
    for (const [name, value] of others) {
        if (!Number.isFinite(value)) {
            throw new Error(`classifyOrientation score for ${name} must be finite, got ${formatVal(value)}`)
        }
    }
    others.sort((a, b) => b[1] - a[1])
    const [bestName, bestScore] = others[0]
    if (Math.max(authored, bestScore) === 0) return 'no-image'
    if (authored === bestScore) return 'inconclusive'
    if (authored >= floor && authored - bestScore >= margin) return 'upright'
    if (others[1]?.[1] === bestScore) return 'inconclusive'
    if (bestScore >= floor && bestScore - authored >= margin) return `FLIPPED:${bestName}`
    return 'inconclusive'
}

/**
 * Mean absolute RGB channel difference between two same-sized RGBA images.
 */
export function meanAbsDiffRgb(a, b) {
    const imgA = assertValidRgbaImage(a, 'a')
    const imgB = assertValidRgbaImage(b, 'b')
    if (imgA.width !== imgB.width || imgA.height !== imgB.height) {
        throw new Error(`Image dimension mismatch: ${imgA.width}x${imgA.height} vs ${imgB.width}x${imgB.height}`)
    }
    let sum = 0
    const len = imgA.data.length
    for (let i = 0; i < len; i += 4) {
        for (let c = 0; c < 3; c++) {
            sum += Math.abs(imgA.data[i + c] - imgB.data[i + c])
        }
    }
    return sum / ((len / 4) * 3)
}

/**
 * Bilinearly sample a top-row-first RGBA image using Noisemaker's bottom-left
 * image coordinates (u in [0, 1] left-to-right, v in [0, 1] bottom-to-top).
 */
function sampleImageBottomLeft(image, u, v) {
    const { width, height, data } = image
    const fx = clamp(u, 0, 1) * width - 0.5
    const fy = (1 - clamp(v, 0, 1)) * height - 0.5
    const x0 = clamp(Math.floor(fx), 0, width - 1)
    const x1 = clamp(x0 + 1, 0, width - 1)
    const y0 = clamp(Math.floor(fy), 0, height - 1)
    const y1 = clamp(y0 + 1, 0, height - 1)
    const wx = clamp(fx - x0, 0, 1)
    const wy = clamp(fy - y0, 0, 1)
    const i00 = (y0 * width + x0) * 4
    const i10 = (y0 * width + x1) * 4
    const i01 = (y1 * width + x0) * 4
    const i11 = (y1 * width + x1) * 4
    const out = [0, 0, 0, 255]
    for (let c = 0; c < 3; c++) {
        const top = data[i00 + c] * (1 - wx) + data[i10 + c] * wx
        const bot = data[i01 + c] * (1 - wx) + data[i11 + c] * wx
        out[c] = top * (1 - wy) + bot * wy
    }
    return out
}

export function remapCpuImage(srcImage, mapPixel) {
    if (typeof mapPixel !== 'function') {
        throw new TypeError('remapCpuImage requires a mapPixel function')
    }
    const src = assertValidRgbaImage(srcImage, 'srcImage')
    const { width, height } = src
    const data = new Uint8Array(width * height * 4)
    const aspect = width / height
    for (let y = 0; y < height; y++) {
        const uvY = (height - 1 - y + 0.5) / height
        for (let x = 0; x < width; x++) {
            const uvX = (x + 0.5) / width
            const mapped = mapPixel(uvX, uvY, aspect)
            const u = ownProp(mapped, 'u')
            const v = ownProp(mapped, 'v')
            const rawWhiteMix = ownProp(mapped, 'whiteMix')
            const whiteMix = rawWhiteMix == null ? 0 : rawWhiteMix
            if (!Number.isFinite(u) || !Number.isFinite(v) || !Number.isFinite(whiteMix)) {
                throw new RangeError('remapCpuImage requires finite coordinates and whiteMix')
            }
            const rgb = sampleImageBottomLeft(src, u, v)
            const idx = (y * width + x) * 4
            data[idx] = Math.round(rgb[0] * (1 - whiteMix) + 255 * whiteMix)
            data[idx + 1] = Math.round(rgb[1] * (1 - whiteMix) + 255 * whiteMix)
            data[idx + 2] = Math.round(rgb[2] * (1 - whiteMix) + 255 * whiteMix)
            data[idx + 3] = 255
        }
    }
    return { width, height, data }
}

/**
 * Score a remap effect's rendered output directly against its CPU-authored
 * mapping applied to each dihedral orientation of the CPU-authored reference.
 */
export function remapOrientationScores(observed, cpuReference, remapFn) {
    if (typeof remapFn !== 'function') {
        throw new TypeError('remapOrientationScores requires a remapFn function')
    }
    if (!isPlainRecord(observed)) {
        throw new TypeError('remapOrientationScores requires an observed image or feature object')
    }
    const refImage = assertValidRgbaImage(cpuReference, 'cpuReference')
    const obsFeat = resolveFeatureInput(observed, 'remapOrientationScores')
    const obsW = obsFeat.width
    const obsH = obsFeat.height
    if (!Number.isSafeInteger(obsW) || obsW < 1 || !Number.isSafeInteger(obsH) || obsH < 1) {
        throw new TypeError('remapOrientationScores requires positive integer feature dimensions')
    }
    if (obsW !== refImage.width || obsH !== refImage.height) {
        throw new Error(`Image size mismatch: observed ${obsW}x${obsH} vs reference ${refImage.width}x${refImage.height}`)
    }
    assertFeaturePlaneLengths(obsFeat, obsW, obsH, 'observed')
    const transforms = refImage.width === refImage.height ? DIHEDRAL_SQUARE : DIHEDRAL_RECT
    const scores = {}
    for (const name of transforms) {
        const inputVariant = name === 'authored' ? refImage : transformImage(refImage, name)
        const expected = remapFn(inputVariant)
        const expectedFeat = imageFeatures(expected)
        if (expectedFeat.width !== obsW || expectedFeat.height !== obsH) {
            throw new Error(`Remap output size mismatch for ${name}: expected ${obsW}x${obsH}, got ${expectedFeat.width}x${expectedFeat.height}`)
        }
        scores[name] = featureSimilarity(obsFeat, expectedFeat)
    }
    return scores
}

/**
 * Build a flat Portable probe effect that deliberately mirrors its input on
 * BOTH WebGL2 and WebGPU, so the independent CPU oracle must fail it on both.
 * @param {'x'|'y'} [axis='x']
 */
export function createMirrorMutationEffect(axis = 'x') {
    if (axis !== 'x' && axis !== 'y') {
        throw new Error(`Unknown mirror axis: ${formatVal(axis)}`)
    }
    const suffix = axis === 'x' ? 'X' : 'Y'
    const glslCoord = axis === 'x' ? 'vec2(1.0 - uv.x, uv.y)' : 'vec2(uv.x, 1.0 - uv.y)'
    const wgslCoord = axis === 'x' ? 'vec2<f32>(1.0 - uv.x, uv.y)' : 'vec2<f32>(uv.x, 1.0 - uv.y)'
    return {
        namespace: 'user',
        name: `mirrorMutation${suffix}`,
        func: `mirrorMutation${suffix}`,
        globals: {},
        passes: [
            {
                program: 'main',
                inputs: { inputTex: 'inputTex' },
                outputs: { fragColor: 'outputTex' },
            },
        ],
        shaders: {
            main: {
                glsl: `#version 300 es
precision highp float;
uniform sampler2D inputTex;
uniform vec2 resolution;
out vec4 fragColor;
void main() {
    vec2 uv = gl_FragCoord.xy / resolution;
    fragColor = texture(inputTex, ${glslCoord});
}`,
                wgsl: `@group(0) @binding(0) var u_sampler: sampler;
@group(0) @binding(1) var inputTex: texture_2d<f32>;
@fragment
fn main(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
    let dims = vec2<f32>(textureDimensions(inputTex, 0));
    let uv = pos.xy / dims;
    return textureSample(inputTex, u_sampler, ${wgslCoord});
}`,
            },
        },
    }
}
