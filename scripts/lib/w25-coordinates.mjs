import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { readPortableCatalog } from './portable-catalog.mjs'
import { evaluateCheckResults, readW25Waves } from './w25-waves.mjs'
import { agreementProgram } from '../../shaders/tests/agreement-cases.mjs'

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
export const MANIFEST_RELATIVE = 'shaders/effects/manifest.json'
export const DEFAULT_REFERENCE_SIZE = 128
export const CATALOG_REFERENCE_SIZE = 256
export const ORIENTATION_MARGIN = 0.1
export const ORIENTATION_FLOOR = 0.25

const PI = Math.PI
const TAU = Math.PI * 2

/**
 * Approved exemptions whose flips or mirrors are their purpose.
 * Every ID is validated strictly against shaders/effects/manifest.json.
 */
export const COORDINATE_EXEMPTIONS = Object.freeze({
    'filter/flipMirror': 'flip and mirror modes are its purpose',
    'filter/tile': 'symmetry and mirror tiling are its purpose',
    'filter/lensFlare': 'radially inverted lens reflection is its purpose',
    'mixer/split': 'split and mirror symmetry are its purpose',
})

/**
 * Approved mode-level exemptions: only the named flip parameter is exempt.
 * The effect itself is still orientation-checked upright at default parameters.
 */
export const COORDINATE_PARAM_EXEMPTIONS = Object.freeze({
    'synth/media': Object.freeze({
        param: 'flip',
        reason: 'flip mode is its purpose; default flip (none) is orientation-checked upright',
    }),
})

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

const compareNames = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

function isPlainRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isRegularFile(targetPath) {
    try {
        return fs.statSync(targetPath).isFile()
    } catch {
        return false
    }
}

function isDirectory(targetPath) {
    try {
        return fs.statSync(targetPath).isDirectory()
    } catch {
        return false
    }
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

function ownProp(obj, key) {
    return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function ownOr(obj, key, fallback) {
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

function fract(x) {
    return x - Math.floor(x)
}

function posMod(x, m) {
    const r = x % m
    return r < 0 ? r + m : r
}

function smod(v, m) {
    return m * (0.75 - Math.abs(fract(v) - 0.5) - 0.25)
}

function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v
}

function smoothstep(edge0, edge1, x) {
    const t = clamp((x - edge0) / (edge1 - edge0), 0, 1)
    return t * t * (3 - 2 * t)
}

/**
 * Validate that every exempt ID exists in manifest.json. Fails closed on any
 * missing or misspelled exemption.
 * @param {Record<string, object>} manifest
 * @param {Record<string, string>} [exemptions=COORDINATE_EXEMPTIONS]
 * @param {Record<string, { param: string, reason: string }>} [paramExemptions=COORDINATE_PARAM_EXEMPTIONS]
 */
export function validateCoordinateExemptions(
    manifest,
    exemptions = COORDINATE_EXEMPTIONS,
    paramExemptions = COORDINATE_PARAM_EXEMPTIONS,
) {
    if (!isPlainRecord(manifest)) {
        throw new Error('manifest must be a plain object')
    }
    if (!isPlainRecord(exemptions)) {
        throw new Error('exemptions must be a plain object')
    }
    if (!isPlainRecord(paramExemptions)) {
        throw new Error('paramExemptions must be a plain object')
    }
    const missing = []
    for (const id of Object.keys(exemptions)) {
        if (!Object.prototype.hasOwnProperty.call(manifest, id)) {
            missing.push(id)
        }
    }
    for (const [id, spec] of Object.entries(paramExemptions)) {
        const param = ownProp(spec, 'param')
        if (!Object.prototype.hasOwnProperty.call(manifest, id)) {
            missing.push(id)
        } else if (typeof param !== 'string' || !param.trim() || param.includes('\0')) {
            throw new Error(`Parameter coordinate exemption for ${id} must name a parameter`)
        }
    }
    if (missing.length > 0) {
        throw new Error(`Coordinate exemption(s) missing from manifest.json: ${missing.join(', ')}`)
    }
    return Object.keys(exemptions).sort(compareNames)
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
    if (Object.hasOwn(choices, 'clamp') && choices.clamp !== null) {
        return 'clamp'
    }
    if (Object.hasOwn(choices, 'repeat') && choices.repeat !== null) {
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
function assertPositiveIntDimensions(width, height, fnName) {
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
        for (let i = 0; i < expectedLen; i++) {
            if (!Object.hasOwn(data, i)) {
                throw new RangeError(`${label} data has sparse hole at index ${i}`)
            }
            const value = data[i]
            if (typeof value !== 'number' || !Number.isFinite(value)) {
                throw new RangeError(`${label} data has non-finite sample at index ${i}`)
            }
        }
    } else if (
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
}

/**
 * Return a copy of an RGBA image under one dihedral symmetry transform.
 * @param {{ width: number, height: number, data: Uint8Array|Buffer }} image
 * @param {string} transformName
 * @returns {{ width: number, height: number, data: Uint8Array }}
 */
export function transformImage(image, transformName) {
    assertValidRgbaImage(image)
    const { width, height, data } = image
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
    assertValidRgbaImage(image)
    if (
        !Number.isSafeInteger(x0) || !Number.isSafeInteger(y0) ||
        !Number.isSafeInteger(x1) || !Number.isSafeInteger(y1) ||
        x0 < 0 || y0 < 0 || x1 > image.width || y1 > image.height ||
        x1 <= x0 || y1 <= y0
    ) {
        throw new Error(`Invalid crop bounds [${formatVal(x0)}, ${formatVal(y0)}, ${formatVal(x1)}, ${formatVal(y1)}) for ${image.width}x${image.height} image`)
    }
    const width = x1 - x0
    const height = y1 - y0
    const data = new Uint8Array(width * height * 4)
    const isArrayData = Array.isArray(image.data)
    for (let y = 0; y < height; y++) {
        const srcRow = ((y0 + y) * image.width + x0) * 4
        const dstRow = y * width * 4
        const rowSlice = isArrayData
            ? image.data.slice(srcRow, srcRow + width * 4)
            : image.data.subarray(srcRow, srcRow + width * 4)
        data.set(rowSlice, dstRow)
    }
    return { width, height, data }
}

/**
 * Resize an RGBA image with bilinear sampling (top row first).
 */
export function resizeImage(image, dstWidth, dstHeight) {
    assertValidRgbaImage(image)
    if (!isSafeRgbaDimensions(dstWidth, dstHeight)) {
        throw new Error(`Invalid resize dimensions: ${formatVal(dstWidth)}x${formatVal(dstHeight)}`)
    }
    const data = new Uint8Array(dstWidth * dstHeight * 4)
    for (let y = 0; y < dstHeight; y++) {
        const fy = (y + 0.5) / dstHeight * image.height - 0.5
        const y0 = clamp(Math.floor(fy), 0, image.height - 1)
        const y1 = clamp(y0 + 1, 0, image.height - 1)
        const wy = clamp(fy - y0, 0, 1)
        for (let x = 0; x < dstWidth; x++) {
            const fx = (x + 0.5) / dstWidth * image.width - 0.5
            const x0 = clamp(Math.floor(fx), 0, image.width - 1)
            const x1 = clamp(x0 + 1, 0, image.width - 1)
            const wx = clamp(fx - x0, 0, 1)
            const i00 = (y0 * image.width + x0) * 4
            const i10 = (y0 * image.width + x1) * 4
            const i01 = (y1 * image.width + x0) * 4
            const i11 = (y1 * image.width + x1) * 4
            const dst = (y * dstWidth + x) * 4
            for (let c = 0; c < 4; c++) {
                const top = image.data[i00 + c] * (1 - wx) + image.data[i10 + c] * wx
                const bot = image.data[i01 + c] * (1 - wx) + image.data[i11 + c] * wx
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
    let ma = 0
    let mb = 0
    for (let i = 0; i < n; i++) {
        const av = aIsArray && !Object.hasOwn(a, i) ? undefined : a[i]
        const bv = bIsArray && !Object.hasOwn(b, i) ? undefined : b[i]
        if (typeof av !== 'number' || typeof bv !== 'number' || !Number.isFinite(av) || !Number.isFinite(bv)) {
            throw new Error(`Non-finite feature sample at index ${i}`)
        }
        ma += av
        mb += bv
    }
    ma /= n
    mb /= n
    let ab = 0
    let aa = 0
    let bb = 0
    for (let i = 0; i < n; i++) {
        const da = a[i] - ma
        const db = b[i] - mb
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
    assertValidRgbaImage(image)
    const channels = extractChannels(image)
    const edge = sobelMagnitude(channels[3], image.width, image.height)
    return { width: image.width, height: image.height, channels, edge }
}

function assertValidFeatures(feat, fnName) {
    const channels = ownProp(feat, 'channels')
    const edge = ownProp(feat, 'edge')
    if (!Array.isArray(channels) || channels.length === 0 || !isPixelBuffer(edge)) {
        throw new TypeError(`${fnName} requires precomputed image feature objects`)
    }
    if (isDetachedView(edge)) {
        throw new TypeError(`${fnName} feature buffers must not be detached`)
    }
    for (let i = 0; i < channels.length; i++) {
        if (!Object.hasOwn(channels, i) || !isPixelBuffer(channels[i])) {
            throw new TypeError(`${fnName} requires precomputed image feature objects`)
        }
        if (isDetachedView(channels[i])) {
            throw new TypeError(`${fnName} feature buffers must not be detached`)
        }
    }
    return { channels, edge }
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
    const obsFeat = ownProp(observed, 'channels') !== undefined
        ? (assertValidFeatures(observed, 'orientationScores'), observed)
        : imageFeatures(observed)
    const refFeat = ownProp(reference, 'channels') !== undefined
        ? (assertValidFeatures(reference, 'orientationScores'), reference)
        : imageFeatures(reference)
    const obsW = ownProp(obsFeat, 'width')
    const obsH = ownProp(obsFeat, 'height')
    const refW = ownProp(refFeat, 'width')
    const refH = ownProp(refFeat, 'height')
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
    if (!Object.hasOwn(scores, 'authored') || !Number.isFinite(scores.authored)) {
        throw new Error('classifyOrientation requires a finite authored score')
    }
    const others = Object.entries(scores)
        .filter(([name]) => name !== 'authored')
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
    if (Math.max(scores.authored, bestScore) === 0) return 'no-image'
    if (scores.authored >= floor && scores.authored - bestScore >= margin) return 'upright'
    if (bestScore >= floor && bestScore - scores.authored >= margin) return `FLIPPED:${bestName}`
    return 'inconclusive'
}

/**
 * Mean absolute RGB channel difference between two same-sized RGBA images.
 */
export function meanAbsDiffRgb(a, b) {
    assertValidRgbaImage(a, 'a')
    assertValidRgbaImage(b, 'b')
    if (a.width !== b.width || a.height !== b.height) {
        throw new Error(`Image dimension mismatch: ${a.width}x${a.height} vs ${b.width}x${b.height}`)
    }
    let sum = 0
    const len = a.data.length
    for (let i = 0; i < len; i += 4) {
        for (let c = 0; c < 3; c++) {
            sum += Math.abs(a.data[i + c] - b.data[i + c])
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

function remapCpuImage(srcImage, mapPixel) {
    assertValidRgbaImage(srcImage, 'srcImage')
    const { width, height } = srcImage
    const data = new Uint8Array(width * height * 4)
    const aspect = width / height
    for (let y = 0; y < height; y++) {
        const uvY = (height - 1 - y + 0.5) / height
        for (let x = 0; x < width; x++) {
            const uvX = (x + 0.5) / width
            const mapped = mapPixel(uvX, uvY, aspect)
            const rgb = sampleImageBottomLeft(srcImage, mapped.u, mapped.v)
            const whiteMix = mapped.whiteMix ?? 0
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
 * Authored CPU coordinate mapping of filter/polar at default parameters
 * (mode: polar, scale: 0, rotation: 0, speed: 0, time: 0, aspectLens: true).
 */
export function remapPolar(srcImage) {
    return remapCpuImage(srcImage, (uvX, uvY, aspect) => {
        const cx = (uvX - 0.5) * aspect
        const cy = uvY - 0.5
        return {
            u: smod(Math.atan2(cy, cx) / TAU + 0.5, 1.0),
            v: smod(Math.hypot(cx, cy), 1.0),
        }
    })
}

/**
 * Authored CPU coordinate mapping of filter/tunnel at default parameters
 * (shape: circle, scale: 0, speed: 1, rotation: 0, center: 100, time: 0, aspectLens: true).
 */
export function remapTunnel(srcImage) {
    return remapCpuImage(srcImage, (uvX, uvY, aspect) => {
        const cx = (uvX - 0.5) * aspect
        const cy = uvY - 0.5
        const r = Math.hypot(cx, cy)
        const a = Math.atan2(cy, cx)
        const centerMask = smoothstep(0.0, 0.5, r)
        return {
            u: smod(0.3 / Math.max(r, 1e-6), 1.0),
            v: smod(a / PI, 1.0),
            whiteMix: 1.0 - centerMask,
        }
    })
}

/**
 * Authored CPU coordinate mapping of filter/kaleido at default parameters
 * (sides: 8, metric: circle, loopOffset: circle, loopScale: 1, speed: 5, wrap: true, direction: none, time: 0).
 */
export function remapKaleido(srcImage) {
    return remapCpuImage(srcImage, (uvX, uvY, aspect) => {
        const stX = uvX * aspect
        const stY = uvY
        const dx = stX - 0.5 * aspect
        const dy = stY - 0.5
        const dist = Math.hypot(dx, dy)
        const lf = 6.0
        const t = dist * lf * 5.0 * 0.01
        const blendy = (0.5 + 0.5 * Math.sin(t * TAU)) * (5.0 / 100.0 * 2.0)
        const r = dist + blendy
        const a = Math.atan2(dy, dx)
        const sides = 8.0
        const sector = TAU / sides
        let ma = posMod(a + PI * 0.5 - sector, sector)
        ma = Math.abs(ma - PI / sides)
        return {
            u: fract(r * Math.cos(ma)),
            v: fract(r * Math.sin(ma)),
        }
    })
}

// The catalog renders at time zero with the authored defaults. Map just
// the source coordinates, independently of glow, lighting and color.

function vjMapping(project) {
    const reflect = value => 1 - Math.abs(posMod(value, 2) - 1)
    return src => remapCpuImage(src, (u, v, aspect) => {
        const [x, y] = project((2 * u - 1) * aspect, 2 * v - 1)
        return { u: reflect(0.5 + x / (2 * aspect)), v: reflect(0.5 + y / 2) }
    })
}

function turn(x, y, angle) {
    const c = Math.cos(angle)
    const s = Math.sin(angle)
    return [c * x - s * y, s * x + c * y]
}

function endlessPrint(x, y) {
    // Logarithmic spiral with the sampling angle bent over a rolled ribbon.
    y -= 0.24
    const logR = Math.log(Math.max(0.003, Math.hypot(x, y)))
    const winding = 0.671 * logR * TAU
    const incline = 0.517 + 0.247
    const slope = 0.33 * Math.sin(1.84 * logR)
    const axisX = Math.cos(slope)
    const axisY = Math.sin(slope)
    const height = x * axisX + y * axisY
    const depth = Math.max(0.19, 1 + 0.47 * incline * height)
    const stretch = height * (1 / Math.cos(incline) - 1)
    const bankX = (x + axisX * stretch) / depth
    const bankY = (y + axisY * stretch) / depth
    const sweep = Math.atan2(bankY, bankX + 0.000001)
    const coil = 0.671 * Math.log(0.006 + Math.hypot(bankX, bankY)) - sweep / TAU
    const roll = 0.981 * Math.sin(3 * sweep + 0.67 * Math.sin(5 * sweep))
    const section = (coil - Math.round(coil)) / (0.271 * Math.cos(roll))
    const offset = Math.sqrt(Math.max(0, 1 - section ** 2)) * (0.23 * Math.sin(roll) + 0.156 * section)
    const angle = Math.atan2(y, x + 0.000001) + winding + 0.42 * Math.sin(winding)
        + (0.24 + 0.3) * Math.sin(2.46 * logR) + offset
    const radius = (0.96 + 0.18 * 0.53) * (0.57 + 0.43 * Math.cos(winding))
    return turn(radius, 0, angle)
}

function irisRelay(x, y) {
    const r = Math.hypot(x, y)
    const ring = 0.46 + 0.31 * 0.18
    const angle = Math.atan2(y, x) + 0.31 + 0.36 * Math.sin(r * 2.1) + 0.24
    const sector = angle * 9 / TAU
    const blade = Math.abs(sector - Math.round(sector))
    const bevel = Math.sqrt(Math.max(0, 1 - (blade * 1.82) ** 2))
    const radius = r * (1 - 0.174 * bevel * smoothstep(ring, ring + 0.189, r))
    const [a, b] = turn(radius, 0, blade * TAU / 9)
    const weight = smoothstep(ring, ring + 0.076, r)
    return [x + weight * ((a - 0.72) * 1.14 - x), y + weight * ((b - 0.21) * 1.14 - y)]
}

function liquidSplice(x, y) {
    let sx = x
    let sy = y
    let warp = 0.46
    for (let i = 0; i < 4; i++) {
        const lag = i - 0.51 * sy
        sx += warp * Math.sin(2.41 * sy + 2 * lag + 0.49 * Math.cos(3.31 * sx))
        sy += warp * Math.cos(2.73 * sx - 1.74 * i)
        const nextX = 1.39 * sx + 0.62 * sy
        sy = 1.39 * sy - 0.62 * sx
        sx = nextX
        warp *= 0.631
    }
    const seam = 0.32 * Math.sin(sx + 0.42 * Math.cos(sy)) + 0.112 * x
    const curl = Math.sin(3.2 * sy + 2.1 * Math.sin(1.4 * sx))
    const veil = Math.abs(seam) - 0.134 - 0.047 * curl
    const edge = 0.041 / (1 + (21 * veil) ** 2)
    return [
        x + 0.072 * sx + 0.16 * Math.sin(4 * seam) + curl * edge,
        y + 0.072 * sy + 0.16 * Math.cos(1.09 * sy) + 0.71 * Math.cos(1.82 * sy) * edge,
    ]
}

function prismSwarm(x, y) {
    const gx = (x + y * 0.57735) * 2.56
    const gy = y * 1.1547 * 2.56
    const cellX = Math.floor(gx)
    const cellY = Math.floor(gy)
    const side = fract(gx) + fract(gy) >= 1 ? 1 : -1
    const wave = Math.sin(cellX * 1.37 + cellY * 2.71 - 0.79 * Math.sin(Math.hypot(cellX, cellY)))
    const [dx, dy] = turn(fract(gx) - 0.5, fract(gy) - 0.5, 1.36 * wave + side * 0.24 * 1.4)
    const shift = 0.23 + 0.42 * 0.18
    return [x + shift * dx + side * 0.18 * wave, y + shift * dy + side * 0.117 * wave]
}

function spectralAccordion(x, y) {
    const phase = 2.22 * x + 0.39 * Math.sin(2.3 * y)
    const fold = Math.abs(phase - Math.round(phase)) - 0.25
    return [x + fold * (0.34 + 0.41 * 0.18), y + (0.15 + 0.24 * 0.29) * Math.sin(3.1 * x + 1.54 * y)]
}

function timeMosaic(x, y) {
    const gx = (x + 0.161 * Math.sin(2.36 * y)) * 1.89
    const gy = (y + 0.124 * Math.cos(2.31 * x)) * 1.89
    const cellX = Math.floor(gx)
    const cellY = Math.floor(gy)
    const roll = (0.73 * 0.24 + 1.06) * Math.cos(cellX + 0.86 * cellY - 0.97 * Math.sin(1.71 * Math.hypot(cellX, cellY)))
    const [dx, dy] = turn(fract(gx) - 0.5, fract(gy) - 0.5, roll)
    const size = 0.44 + 0.17 * 0.18
    return [(cellX + 0.5) / 1.89 + dx * size, (cellY + 0.5) / 1.89 + dy * size]
}

export const REMAP_ORACLES = Object.freeze({
    'filter/kaleido': remapKaleido,
    'filter/polar': remapPolar,
    'filter/tunnel': remapTunnel,
    'vj/endlessPrint': vjMapping(endlessPrint),
    'vj/irisRelay': vjMapping(irisRelay),
    'vj/liquidSplice': vjMapping(liquidSplice),
    'vj/prismSwarm': vjMapping(prismSwarm),
    'vj/spectralAccordion': vjMapping(spectralAccordion),
    'vj/timeMosaic': vjMapping(timeMosaic),
})

export const REMAP_EFFECT_IDS = Object.freeze(Object.keys(REMAP_ORACLES))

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
    assertValidRgbaImage(cpuReference, 'cpuReference')
    const obsFeat = ownProp(observed, 'channels') !== undefined
        ? (assertValidFeatures(observed, 'remapOrientationScores'), observed)
        : imageFeatures(observed)
    const obsW = ownProp(obsFeat, 'width')
    const obsH = ownProp(obsFeat, 'height')
    if (!Number.isSafeInteger(obsW) || obsW < 1 || !Number.isSafeInteger(obsH) || obsH < 1) {
        throw new TypeError('remapOrientationScores requires positive integer feature dimensions')
    }
    if (obsW !== cpuReference.width || obsH !== cpuReference.height) {
        throw new Error(`Image size mismatch: observed ${obsW}x${obsH} vs reference ${cpuReference.width}x${cpuReference.height}`)
    }
    assertFeaturePlaneLengths(obsFeat, obsW, obsH, 'observed')
    const transforms = cpuReference.width === cpuReference.height ? DIHEDRAL_SQUARE : DIHEDRAL_RECT
    const scores = {}
    for (const name of transforms) {
        const inputVariant = name === 'authored' ? cpuReference : transformImage(cpuReference, name)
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

/**
 * Read the canonical STATEFUL effect list from test_simulation_reproducibility_render.mjs.
 */
export function readStatefulEffectIds(repoRoot = REPO_ROOT) {
    if (typeof repoRoot !== 'string' || !repoRoot.trim() || repoRoot.includes('\0')) {
        throw new TypeError('readStatefulEffectIds requires a non-empty repoRoot path without NUL bytes')
    }
    if (!isDirectory(repoRoot)) {
        throw new Error(`readStatefulEffectIds repoRoot must be an existing directory: ${repoRoot}`)
    }
    const reproPath = path.join(repoRoot, 'shaders/tests/test_simulation_reproducibility_render.mjs')
    if (!isRegularFile(reproPath)) {
        throw new Error(`Missing or invalid reproducibility test file: ${reproPath}`)
    }
    const text = fs.readFileSync(reproPath, 'utf8')
    const match = text.match(/const STATEFUL = Object\.freeze\(\[([\s\S]*?)\]\)/)
    if (!match) throw new Error('Could not parse STATEFUL list from test_simulation_reproducibility_render.mjs')
    return [...match[1].matchAll(/'([^']+)'/g)].map(m => m[1]).sort(compareNames)
}

function joinKwargs(...parts) {
    return parts.filter(Boolean).join(', ')
}

function defaultReadsInputTex(definition) {
    const rawPasses = ownProp(definition, 'passes')
    let passes
    if (Array.isArray(rawPasses)) {
        passes = []
        for (let i = 0; i < rawPasses.length; i++) {
            if (Object.hasOwn(rawPasses, i)) passes.push(rawPasses[i])
        }
    } else if (isPlainRecord(rawPasses)) {
        passes = Object.values(rawPasses)
    } else {
        return false
    }
    return passes.some(p => {
        const inputs = ownProp(p, 'inputs')
        return isPlainRecord(inputs) && Object.values(inputs).includes('inputTex')
    })
}

/**
 * Build the complete catalog coordinate-check plan covering every effect in
 * shaders/effects/manifest.json.
 *
 * Every effect receives at least one explicit orientation or cross-backend
 * case:
 * - Approved exemptions: verified by explicit flip/mode checks and/or
 *   cross-backend agreement; never flagged as orientation failures.
 * - Remaps are checked against
 *   their authored CPU coordinate mapping across all 8 dihedral input variants.
 * - 3D renderers: checked from front and directly above (including
 *   render/meshRender, render/renderLit3d, render/renderLandscape3d,
 *   filter3d/palette3d, synth3d/heightmap3d, render/render3d, cubemaps).
 * - Mirror-wrap effects: automatically receive symbolic `wrap: clamp` (or
 *   `wrap: repeat` where `clamp` does not exist, e.g. filter/cellRefract).
 * - All remaining image-input stateless effects: checked directly against
 *   CPU-authored asymmetric reference pixels across all 8 dihedral orientations
 *   (with activation/control-map cases where defaults hide or modulate inputs).
 * - Stateful image-input & particle effects: covered via multi-step stateful /
 *   particle passthrough + heightGrid above-view checks and cross-backend match.
 * - No-image-input generators: cross-backend agreement at default parameters.
 */
export async function buildCatalogCoordinatePlan(repoRoot = REPO_ROOT, options = {}) {
    if (typeof repoRoot !== 'string' || !repoRoot.trim() || repoRoot.includes('\0')) {
        throw new TypeError('buildCatalogCoordinatePlan requires a non-empty repoRoot path without NUL bytes')
    }
    if (!isPlainRecord(options)) {
        throw new TypeError('buildCatalogCoordinatePlan options must be a plain object')
    }
    const size = ownOr(options, 'size', CATALOG_REFERENCE_SIZE)
    assertPositiveIntDimensions(size, size, 'buildCatalogCoordinatePlan')
    if (!isDirectory(repoRoot)) {
        throw new Error(`buildCatalogCoordinatePlan repoRoot must be an existing directory: ${repoRoot}`)
    }
    const manifestPath = path.join(repoRoot, MANIFEST_RELATIVE)
    if (!isRegularFile(manifestPath)) {
        throw new Error(`Missing or invalid manifest file: ${manifestPath}`)
    }
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    const exemptIds = validateCoordinateExemptions(manifest)
    const exemptSet = new Set(exemptIds)
    const statefulSet = new Set(readStatefulEffectIds(repoRoot))
    const catalog = await readPortableCatalog({ effectsRoot: path.join(repoRoot, 'shaders/effects') })
    const byId = new Map(catalog.map(entry => [entry.effectId, entry.definition]))
    for (const [id, spec] of Object.entries(COORDINATE_PARAM_EXEMPTIONS)) {
        const def = byId.get(id)
        const defGlobals = ownProp(def, 'globals')
        if (!isPlainRecord(defGlobals) || !Object.hasOwn(defGlobals, spec.param)) {
            throw new Error(`Parameter coordinate exemption ${id}.${spec.param} is missing from its definition`)
        }
    }
    const allIds = Object.keys(manifest).sort(compareNames)

    const SRC = `media(imageSize: [${size}, ${size}])`
    const GREY = 'solid(color: #808080)'
    const NOISE = 'noise(seed: 1, ridges: true)'
    const VOLUME_PREFIX = 'search synth, synth3d, filter3d, render'

    // Effects whose defaults do not sample their secondary surface input at all
    // unless activated.
    const ACTIVATE = {
        'classicNoisedeck/shapes3d': 'weight: 100, shapeA: cube, shapeB: cube, spinSpeed: 0, flipSpeed: 0, colorMode: diffuse',
        'synth/subdivide': 'inputMix: 100, depth: 1, density: 100, outline: 0, fill: solid, speed: 0',
    }

    // Effects whose default parameter values scatter/tile/distort so heavily that
    // full-frame NCC against the raw image is inconclusive even when upright;
    // verified with explicit geometry-preserving checks (and still with wrap override).
    const SPECIAL_STATELESS = new Set([
        'filter/bulge',
        'filter/chrome',
        'filter/degauss',
        'filter/glyphMap',
        'filter/pinch',
        'filter/repeat',
        'filter/rotate',
        'filter/scale',
        'filter/seamless',
        'filter/spiral',
        'filter/warp',
        'filter/waves',
        'filter/wormhole',
        'mixer/alphaMask',
        'mixer/mashup',
        'mixer/thresholdMix',
        'mixer/uvRemap',
        'classicNoisedeck/shapes3d',
        'synth/subdivide',
    ])

    const cases = []
    const wrapOverrides = {}
    const coveredIds = new Set()

    const addCase = (entry) => {
        coveredIds.add(entry.id)
        cases.push(entry)
    }

    for (const id of allIds) {
        const def = byId.get(id)
        if (!def) throw new Error(`Catalog entry missing definition for ${id}`)
        const ns = id.split('/')[0]
        const func = ownProp(def, 'func')
        const wrapChoice = wrapOverrideForDefinition(def)
        if (wrapChoice) wrapOverrides[id] = wrapChoice
        const wrapKw = wrapChoice ? `wrap: ${wrapChoice}` : ''
        const rawGlobals = ownProp(def, 'globals')
        const globals = isPlainRecord(rawGlobals) ? rawGlobals : {}
        const surfaces = Object.entries(globals)
            .filter(([, s]) => ownProp(s, 'type') === 'surface')
            .map(([name, s]) => ({ name, default: ownProp(s, 'default') }))
        const readsInputTex = defaultReadsInputTex(def)
        const agreeDsl = agreementProgram({ namespace: ns, instance: def })

        // 1. Approved whole-effect coordinate exemptions
        if (exemptSet.has(id)) {
            addCase({
                id,
                name: 'exempt (cross-backend agreement)',
                kind: 'exempt-agree',
                exempt: true,
                dsl: agreeDsl,
                effects: [id],
            })
            continue
        }

        // 1b. Parameter-exempt effects: only the named flip mode is exempt;
        // check the effect itself upright at default parameters.
        if (id === 'synth/media') {
            addCase({
                id,
                name: 'default flip (none) upright',
                kind: 'image',
                image: 'shapes',
                dsl: `search synth\n${SRC}.write(o0)\nrender(o0)`,
                effects: [id],
            })
            continue
        }

        // 2. Remaps with an independent coordinate model
        if (REMAP_EFFECT_IDS.includes(id)) {
            addCase({
                id,
                name: 'authored mapping matches upright input on both backends',
                kind: 'remap',
                remapId: id,
                image: 'shapes',
                dsl: `search ${ns}, synth\n${SRC}.${func}(${wrapKw}).write(o0)\nrender(o0)`,
                effects: [id, 'synth/media'],
            })
            continue
        }

        // 3. 3D renderers and volume/mesh effects
        if (id === 'render/meshRender') {
            addCase({
                id,
                name: 'front view places +X right and +Y up',
                kind: 'mesh3d-front',
                mesh: 'share/meshes/cube.obj',
                dsl: `search render\ncamera(pos: [0, 0, 10], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2)\nmeshLoader().meshRender(scale: 0.3, offset: vec3(0.45, 0.45, 0), rotation: vec3(0, 0, 0), bgColor: #000000, meshColor: #ffffff, ambientColor: #ffffff).write(o0)\nrender(o0)`,
                effects: ['render/meshLoader', 'render/meshRender'],
            })
            addCase({
                id,
                name: 'seen from above places +X right and -Z at screen top',
                kind: 'mesh3d-above',
                mesh: 'share/meshes/cube.obj',
                dsl: `search render\ncamera(pos: [0, 0, 10], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2)\nmeshLoader().meshRender(scale: 0.3, offset: vec3(0.45, 0, -0.45), rotation: vec3(90, 0, 0), bgColor: #000000, meshColor: #ffffff, ambientColor: #ffffff).write(o0)\nrender(o0)`,
                effects: ['render/meshLoader', 'render/meshRender'],
            })
            continue
        }

        if (id === 'render/meshLoader') {
            addCase({
                id,
                name: 'mesh loader preview cross-backend agreement',
                kind: 'agree',
                mesh: 'share/meshes/cube.obj',
                dsl: agreeDsl,
                effects: [id],
            })
            continue
        }

        if (id === 'filter3d/palette3d') {
            const refAbove = `${VOLUME_PREFIX}\nheightmap3d(heightTex: solid(color: #ffffff), colorTex: ${SRC}, volumeSize: x64, heightScale: 1).renderLit3d(rotation: vec3(90, 0, 0), translation: vec3(0, 0, 1.5), orbitSpeed: 0).write(o0)\nrender(o0)`
            const baseAbove = `${VOLUME_PREFIX}\nheightmap3d(heightTex: solid(color: #ffffff), colorTex: ${SRC}, volumeSize: x64, heightScale: 1).palette3d().renderLit3d(rotation: vec3(90, 0, 0), translation: vec3(0, 0, 1.5), orbitSpeed: 0).write(o0)\nrender(o0)`
            addCase({
                id,
                name: 'seen from above keeps renderLit3d volume geometry upright',
                kind: 'reference',
                image: 'shapes',
                dsl: baseAbove,
                refDsl: refAbove,
                effects: ['filter3d/palette3d', 'synth3d/heightmap3d', 'render/renderLit3d', 'synth/solid', 'synth/media'],
            })
            continue
        }

        if (id === 'render/renderLandscape3d' || id === 'synth3d/heightmap3d') {
            addCase({
                id,
                name: 'seen from above places image right (+X) right and top (-Z) top',
                kind: 'cube-above',
                image: 'cube',
                dsl: `${VOLUME_PREFIX}\nheightmap3d(heightTex: solid(color: #ffffff), colorTex: ${SRC}, volumeSize: x64, heightScale: 1).renderLandscape3d(viewMode: perspective, rotation: vec3(90, 0, 0), translation: vec3(0, 0, 0), zoom: 2, ambient: 1, diffuseIntensity: 0, specularIntensity: 0).write(o0)\nrender(o0)`,
                effects: ['render/renderLandscape3d', 'synth3d/heightmap3d', 'synth/solid', 'synth/media'],
            })
            continue
        }

        if (id === 'render/renderLit3d') {
            addCase({
                id,
                name: 'seen from above places image right (+X) right and top (-Z) top',
                kind: 'cube-above',
                image: 'cube',
                dsl: `${VOLUME_PREFIX}\nheightmap3d(heightTex: solid(color: #ffffff), colorTex: ${SRC}, volumeSize: x64, heightScale: 1).renderLit3d(rotation: vec3(90, 0, 0), translation: vec3(0, 0, 1.5), orbitSpeed: 0).write(o0)\nrender(o0)`,
                effects: ['render/renderLit3d', 'synth3d/heightmap3d', 'synth/solid', 'synth/media'],
            })
            continue
        }

        if (id === 'render/render3d') {
            addCase({
                id,
                name: 'seen from front places image right (+X) right',
                kind: 'cube-front',
                image: 'cube',
                dsl: `${VOLUME_PREFIX}\nheightmap3d(heightTex: solid(color: #ffffff), colorTex: ${SRC}, volumeSize: x64, heightScale: 1).render3d().write(o0)\nrender(o0)`,
                effects: ['render/render3d', 'synth3d/heightmap3d', 'synth/solid', 'synth/media'],
            })
            continue
        }

        if (id === 'render/renderCubemapSurface' || id === 'render/renderCubemap3d') {
            addCase({
                id,
                name: 'cubemap faces match WebGL2 and orient upright',
                kind: 'agree',
                dsl: agreeDsl,
                effects: [id],
            })
            continue
        }

        // 4. Stateful effects
        if (statefulSet.has(id)) {
            if ((ns === 'points' || ns === 'flows') && id !== 'points/heightGrid') {
                const sim = func
                addCase({
                    id,
                    name: 'passthrough preserves asymmetric input upright',
                    kind: 'image',
                    image: 'shapes',
                    dsl: `search ${ns}, render, synth\n${SRC}.pointsEmit(stateSize: x64).${sim}().pointsRender(density: 0, inputIntensity: 100, intensity: 0).write(o0)\nrender(o0)`,
                    effects: [id, 'render/pointsEmit', 'render/pointsRender', 'synth/media'],
                })
                continue
            }
            if (id === 'points/heightGrid' || id === 'render/pointsEmit' || id === 'render/pointsRender' || id === 'render/pointsBillboardRender') {
                const call = id === 'render/pointsBillboardRender'
                    ? 'pointsBillboardRender(viewMode: perspective, rotation: vec3(90.000210, 0, 0), density: 100, intensity: 0, inputIntensity: 0, pointSize: 2, depositOpacity: 100)'
                    : 'pointsRender(viewMode: perspective, rotation: vec3(90.000210, 0, 0), density: 100, intensity: 0, inputIntensity: 0)'
                addCase({
                    id,
                    name: 'seen from above shows asymmetric diffuse upright',
                    kind: 'cube-above-grid',
                    image: 'cube',
                    dsl: `search synth, points, render\ncamera(pos: [0, 0, 2], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2)\n${SRC}.write(o1)\nsolid(color: #ffffff).pointsEmit(stateSize: x128).heightGrid(gridScale: 80, heightScale: 0, diffuseTex: read(o1)).${call}.write(o0)\nrender(o0)`,
                    effects: ['synth/media', 'synth/solid', 'render/pointsEmit', 'points/heightGrid', id === 'render/pointsBillboardRender' ? 'render/pointsBillboardRender' : 'render/pointsRender'],
                })
                continue
            }
            if (id === 'filter/feedback' || id === 'filter/motionBlur' || id === 'filter/temporalAberration' || id === 'filter/convolutionFeedback') {
                const kw = id === 'filter/feedback' ? 'mix: 50' : ''
                addCase({
                    id,
                    name: 'stateful image input renders upright',
                    kind: 'stateful-image',
                    image: 'shapes',
                    dsl: `search filter, synth\n${SRC}.${func}(${kw}).write(o0)\nrender(o0)`,
                    effects: [id, 'synth/media'],
                })
                continue
            }
            if (id === 'render/loopBegin' || id === 'render/loopEnd') {
                addCase({
                    id,
                    name: 'stateful loop chain renders upright',
                    kind: 'stateful-image',
                    image: 'shapes',
                    dsl: `search render, synth\n${SRC}.loopBegin(alpha: 50).loopEnd().write(o0)\nrender(o0)`,
                    effects: ['render/loopBegin', 'render/loopEnd', 'synth/media'],
                })
                continue
            }
            // Remaining pure stateful generators (cellularAutomata, mnca, navierStokes, reactionDiffusion, roll, *3d, flow3d)
            addCase({
                id,
                name: 'stateful generator cross-backend agreement',
                kind: 'agree',
                dsl: agreeDsl,
                effects: [id],
            })
            continue
        }

        // 5. Special stateless effects with non-identity default distortion/tiling/masking
        if (SPECIAL_STATELESS.has(id)) {
            if (id === 'filter/repeat') {
                addCase({
                    id,
                    name: `inputTex upright (x: 1, y: 1, ${wrapKw})`,
                    kind: 'image',
                    image: 'shapes',
                    dsl: `search filter, synth\n${SRC}.repeat(x: 1, y: 1, ${wrapKw}).write(o0)\nrender(o0)`,
                    effects: [id, 'synth/media'],
                })
                continue
            }
            if (id === 'synth/subdivide') {
                const half = size / 2
                addCase({
                    id,
                    name: 'colorTex upright in cells with wrap override',
                    kind: 'cells',
                    image: 'cube',
                    cells: [[0, 0, half, half], [half, 0, size, half], [0, half, half, size], [half, half, size, size]],
                    dsl: `search synth\n${SRC}.write(o1)\nsubdivide(colorTex: read(o1), ${ownProp(ACTIVATE, id)}, ${wrapKw}).write(o0)\nrender(o0)`,
                    effects: [id, 'synth/media'],
                })
                continue
            }
            if (id === 'classicNoisedeck/shapes3d') {
                const pad = Math.round(size * 84 / 256)
                addCase({
                    id,
                    name: 'tex upright on front face of cube',
                    kind: 'cells',
                    image: 'cube',
                    cells: [[pad, pad, size - pad, size - pad]],
                    dsl: `search classicNoisedeck, synth\n${SRC}.write(o1)\nshapes3d(tex: read(o1), ${ownProp(ACTIVATE, id)}).write(o0)\nrender(o0)`,
                    effects: [id, 'synth/media'],
                })
                continue
            }
            if (id === 'mixer/uvRemap') {
                addCase({
                    id,
                    name: 'uvTex sampled through identity uvMap with wrap override',
                    kind: 'image',
                    image: 'shapes',
                    dsl: `search mixer, synth\n${SRC}.write(o1)\ntestPattern(pattern: uvMap).uvRemap(uvTex: read(o1), ${wrapKw}).write(o0)\nrender(o0)`,
                    effects: [id, 'synth/testPattern', 'synth/media'],
                })
                continue
            }
            if (id === 'mixer/mashup') {
                addCase({
                    id,
                    name: 'layers render upright',
                    kind: 'image',
                    image: 'shapes',
                    dsl: `search mixer, synth\n${SRC}.write(o1)\n${GREY}.write(o2)\nmashup(baseTex: read(o2), layers: 4, layer0Tex: read(o1), layer1Tex: read(o1), layer2Tex: read(o1), layer3Tex: read(o1)).write(o0)\nrender(o0)`,
                    effects: [id, 'synth/solid', 'synth/media'],
                })
                continue
            }
            if (id === 'mixer/alphaMask') {
                addCase({
                    id,
                    name: 'baseTex upright under mask',
                    kind: 'image',
                    image: 'shapes',
                    dsl: `search mixer, synth\n${SRC}.write(o1)\n${GREY}.write(o2)\n${GREY}.alphaMask(baseTex: read(o1), blendTex: read(o2), maskMode: true).write(o0)\nrender(o0)`,
                    effects: [id, 'synth/solid', 'synth/media'],
                })
                continue
            }
            if (id === 'mixer/thresholdMix') {
                addCase({
                    id,
                    name: 'blendTex upright at default mix',
                    kind: 'image',
                    image: 'shapes',
                    dsl: `search mixer, synth\n${SRC}.write(o1)\nsolid(color: #ffffff).thresholdMix(blendTex: read(o1)).write(o0)\nrender(o0)`,
                    effects: [id, 'synth/solid', 'synth/media'],
                })
                continue
            }
            const mildParams = ownProp({
                'filter/bulge': 'strength: 10',
                'filter/chrome': 'distortion: 0',
                'filter/degauss': 'displacement: 0.01',
                'filter/glyphMap': 'cellSize: 4',
                'filter/pinch': 'strength: 10',
                'filter/rotate': 'rotation: 3',
                'filter/scale': 'x: 0.9, y: 0.9',
                'filter/seamless': 'repeat: 1, blend: 0.1',
                'filter/spiral': 'strength: 10',
                'filter/warp': 'strength: 15',
                'filter/waves': 'strength: 10',
                'filter/wormhole': 'stride: 0',
            }, id)
            const kw = joinKwargs(mildParams, wrapKw)
            addCase({
                id,
                name: `inputTex upright (${kw})`,
                kind: 'image',
                image: 'shapes',
                dsl: `search ${ns}, synth\n${SRC}.${func}(${kw}).write(o0)\nrender(o0)`,
                effects: [id, 'synth/media'],
            })
            continue
        }

        // 6. Standard stateless image-input effects (chain inputTex or surface parameter)
        if (readsInputTex) {
            const others = surfaces.filter(s => s.default !== 'inputTex')
            const kw = joinKwargs(
                ...others.map(s => `${s.name}: read(o1)`),
                ownProp(ACTIVATE, id),
                wrapKw,
            )
            addCase({
                id,
                name: wrapChoice ? `inputTex (wrap: ${wrapChoice})` : 'inputTex',
                kind: 'image',
                image: 'shapes',
                dsl: `search ${ns}, synth\n${others.length ? `${GREY}.write(o1)\n` : ''}${SRC}.${func}(${kw}).write(o0)\nrender(o0)`,
                effects: [id, 'synth/media', ...(others.length ? ['synth/solid'] : [])],
            })
            // For control-map mixers/filters, also verify the control map is oriented top-left upright.
            if (['mixer/distortion', 'mixer/focusBlur', 'mixer/shadow', 'filter/parallax'].includes(id)) {
                const mapParam = ownProp({
                    'filter/parallax': 'heightTex',
                    'mixer/distortion': 'displacementTex',
                    'mixer/focusBlur': 'depthTex',
                    'mixer/shadow': 'blendTex',
                }, id)
                const extra = id === 'mixer/focusBlur'
                    ? 'focalDistance: 1, aperture: 10'
                    : id === 'mixer/distortion'
                        ? 'mode: displace, intensity: 100'
                        : ''
                const qKw = joinKwargs(`${mapParam}: read(o1)`, extra, wrapKw)
                addCase({
                    id,
                    name: `${mapParam} control map oriented upright`,
                    kind: 'quadrant',
                    image: 'quad',
                    dsl: `search ${ns}, synth\n${SRC}.write(o1)\n${NOISE}.${func}(${qKw}).write(o0)\nrender(o0)`,
                    effects: [id, 'synth/noise', 'synth/media'],
                })
            }
            continue
        }

        if (surfaces.length > 0) {
            if (id === 'synth/remap') {
                const program = ownProp(def, 'defaultProgram')
                if (typeof program !== 'string') {
                    throw new Error('synth/remap definition is missing defaultProgram')
                }
                const dsl = program
                    .replace('noise(ridges: true).write(o1)', `${SRC}.write(o1)`)
                    .replace('perlin(scale: 50).write(o2)', `${SRC}.write(o2)`)
                addCase({
                    id,
                    name: 'zone textures upright',
                    kind: 'image',
                    image: 'shapes',
                    dsl,
                    effects: [id, 'synth/media', 'synth/shape'],
                })
                continue
            }
            const primary = surfaces[0]
            const kw = joinKwargs(
                `${primary.name}: read(o1)`,
                ...surfaces.slice(1).map(o => `${o.name}: read(o2)`),
                ownProp(ACTIVATE, id),
                wrapKw,
            )
            addCase({
                id,
                name: `${primary.name}${wrapChoice ? ` (wrap: ${wrapChoice})` : ''}`,
                kind: 'image',
                image: 'shapes',
                dsl: `search ${ns}, synth\n${SRC}.write(o1)\n${surfaces.length > 1 ? `${GREY}.write(o2)\n` : ''}${func}(${kw}).write(o0)\nrender(o0)`,
                effects: [id, 'synth/media', ...(surfaces.length > 1 ? ['synth/solid'] : [])],
            })
            continue
        }

        // 7. No-image-input stateless generators
        addCase({
            id,
            name: 'no-image-input cross-backend agreement',
            kind: 'agree',
            dsl: agreeDsl,
            effects: [id],
        })
    }

    if (coveredIds.size !== allIds.length) {
        const missing = allIds.filter(id => !coveredIds.has(id))
        throw new Error(`Catalog coordinate plan missed ${missing.length} effect(s): ${missing.join(', ')}`)
    }

    return {
        allIds,
        exemptIds,
        paramExemptions: COORDINATE_PARAM_EXEMPTIONS,
        wrapOverrides,
        cases,
    }
}

/**
 * Evaluate coordinate-check failing effect IDs against the wave file ratchet.
 */
export function evaluateCoordinateFailures(failingIds, repoRoot = REPO_ROOT, waveFile = null) {
    if (!Array.isArray(failingIds)) {
        throw new TypeError('evaluateCoordinateFailures requires an array of failingIds')
    }
    for (let i = 0; i < failingIds.length; i++) {
        if (!Object.hasOwn(failingIds, i)) {
            throw new TypeError('evaluateCoordinateFailures failingIds must not contain sparse holes')
        }
        const id = failingIds[i]
        if (typeof id !== 'string' || !id.trim() || id.includes('\0')) {
            throw new TypeError('evaluateCoordinateFailures failingIds entries must be non-empty strings without NUL bytes')
        }
    }
    if (typeof repoRoot !== 'string' || !repoRoot.trim() || repoRoot.includes('\0')) {
        throw new TypeError('evaluateCoordinateFailures requires a non-empty repoRoot path without NUL bytes')
    }
    if (waveFile !== null && waveFile !== undefined && !isPlainRecord(waveFile)) {
        throw new TypeError('evaluateCoordinateFailures waveFile must be a plain object or null')
    }
    if ((waveFile === null || waveFile === undefined) && !isDirectory(repoRoot)) {
        throw new Error(`evaluateCoordinateFailures requires an existing repoRoot directory: ${repoRoot}`)
    }
    const doc = waveFile ?? readW25Waves(repoRoot)
    if (!doc) {
        return {
            ok: failingIds.length === 0,
            unexpected: [...failingIds].sort(compareNames),
            expected: [],
            problems: failingIds.map(id => `coordinates: ${id} failed (no wave file found)`),
        }
    }
    const expectedFailures = ownProp(doc, 'expectedFailures')
    if (expectedFailures !== undefined && expectedFailures !== null && !isPlainRecord(expectedFailures)) {
        throw new TypeError('evaluateCoordinateFailures waveFile.expectedFailures must be a plain object')
    }
    const expectedCoords = ownProp(expectedFailures, 'coordinates')
    if (expectedCoords !== undefined && expectedCoords !== null && !Array.isArray(expectedCoords)) {
        throw new TypeError('evaluateCoordinateFailures waveFile.expectedFailures.coordinates must be an array')
    }
    const expectedSet = new Set()
    if (Array.isArray(expectedCoords)) {
        for (let i = 0; i < expectedCoords.length; i++) {
            if (!Object.hasOwn(expectedCoords, i)) continue
            const id = expectedCoords[i]
            if (typeof id !== 'string' || !id.trim() || id.includes('\0')) {
                throw new TypeError('evaluateCoordinateFailures expectedFailures.coordinates entries must be non-empty strings without NUL bytes')
            }
            expectedSet.add(id)
        }
    }
    const sorted = [...new Set(failingIds)].sort(compareNames)
    const problems = evaluateCheckResults(doc, { coordinates: sorted })
    const expected = sorted.filter(id => expectedSet.has(id))
    const unexpected = sorted.filter(id => !expectedSet.has(id))
    return {
        ok: problems.length === 0,
        unexpected,
        expected,
        problems,
    }
}
