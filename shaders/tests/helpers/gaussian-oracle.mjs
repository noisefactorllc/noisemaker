// Double-precision reference. Transform the local standard deviation vectors
// separately, then differentiate the homogeneous divide along each vector.
import { projectionMatrix, viewMatrix } from '../../src/scene/camera-contract.js'

export const camera = {
    pos: [0, 0, 0], target: [0, 0, -1], up: [0, 1, 0],
    near: 1, far: 9, fov: 90, height: 4,
}
export const raster = { width: 201, height: 201 }

const dot = (a, b) => a.reduce((sum, x, i) => sum + x * b[i], 0)
const transform = (m, v) => [0, 1, 2, 3].map(i =>
    m[i] * v[0] + m[i + 4] * v[1] + m[i + 8] * v[2] + m[i + 12] * v[3])

const isRecord = value => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const ownProp = (obj, key) => (isRecord(obj) && Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined)
const ownOrDefault = (obj, key, fallback) => {
    const value = ownProp(obj, key)
    return value === undefined ? fallback : value
}
function formatLabel(value) {
    if (typeof value === 'symbol') return value.toString()
    try {
        return String(value)
    } catch {
        return '[unprintable]'
    }
}

function assertNotDetached(value, label) {
    if (ArrayBuffer.isView(value) && value.buffer?.detached) {
        throw new TypeError(`${label} must not use a detached ArrayBuffer`)
    }
}

function isNumericList(value) {
    return Array.isArray(value) || (
        ArrayBuffer.isView(value) &&
        !(value instanceof DataView) &&
        !(value instanceof BigInt64Array) &&
        !(value instanceof BigUint64Array) &&
        !value.buffer?.detached
    )
}

function readDenseFiniteList(value, expectedLength, label, errorCtor = RangeError) {
    assertNotDetached(value, label)
    if (!isNumericList(value) || value.length !== expectedLength) {
        throw new TypeError(label)
    }
    const isArray = Array.isArray(value)
    const out = new Array(expectedLength)
    for (let i = 0; i < expectedLength; i++) {
        if ((isArray && !Object.prototype.hasOwnProperty.call(value, i)) ||
            typeof value[i] !== 'number' || !Number.isFinite(value[i])) {
            throw new errorCtor(label)
        }
        out[i] = value[i]
    }
    return out
}

function hasDenseIndices(value) {
    if (!Array.isArray(value)) return true
    for (let i = 0; i < value.length; i++) {
        if (!Object.prototype.hasOwnProperty.call(value, i)) return false
    }
    return true
}

function assertSize(size) {
    const width = ownProp(size, 'width')
    const height = ownProp(size, 'height')
    if (!isRecord(size) ||
        typeof width !== 'number' || !Number.isFinite(width) || width <= 0 ||
        typeof height !== 'number' || !Number.isFinite(height) || height <= 0) {
        throw new TypeError('size must be a plain object with positive finite width and height')
    }
}

export function rotationRows(rotation) {
    assertNotDetached(rotation, 'rotation')
    if (!isNumericList(rotation) || rotation.length !== 4) {
        throw new TypeError('rotation must be a 4-element quaternion')
    }
    const q = readDenseFiniteList(rotation, 4, 'rotation components must be finite numbers', RangeError)
    const length = Math.hypot(...q)
    if (!Number.isFinite(length) || length === 0) {
        throw new RangeError('rotation quaternion must have non-zero norm')
    }
    const [x, y, z, w] = q.map(v => v / length)
    return [
        [1 - 2 * (y*y + z*z), 2 * (x*y - z*w), 2 * (x*z + y*w)],
        [2 * (x*y + z*w), 1 - 2 * (x*x + z*z), 2 * (y*z - x*w)],
        [2 * (x*z - y*w), 2 * (y*z + x*w), 1 - 2 * (x*x + y*y)],
    ]
}

export function project(point, options) {
    if (!isRecord(point)) {
        throw new TypeError('point must be a plain object')
    }
    if (!isRecord(options)) {
        throw new TypeError('options must be a plain object')
    }
    const projection = ownProp(options, 'projection')
    const backend = ownProp(options, 'backend')
    const size = ownOrDefault(options, 'size', raster)
    const view = ownOrDefault(options, 'view', camera)
    const localTransform = ownProp(options, 'localTransform')
    if (backend !== 'webgl2' && backend !== 'webgpu') {
        throw new TypeError(`backend must be webgl2 or webgpu (got ${formatLabel(backend)})`)
    }
    assertSize(size)
    if (!isRecord(view)) {
        throw new TypeError('view must be a plain object')
    }
    if (localTransform !== undefined && localTransform !== null) {
        assertNotDetached(localTransform, 'localTransform')
        if (!isNumericList(localTransform) || localTransform.length !== 16 || !hasDenseIndices(localTransform) || !Array.from(localTransform).every(Number.isFinite)) {
            throw new TypeError('localTransform must be a 16-element finite numeric array')
        }
    }
    const center = ownProp(point, 'center')
    const scale = ownProp(point, 'scale')
    const rotation = ownProp(point, 'rotation')
    const color = ownProp(point, 'color')
    const id = ownProp(point, 'id')
    assertNotDetached(center, 'point.center')
    assertNotDetached(scale, 'point.scale')
    assertNotDetached(rotation, 'point.rotation')
    assertNotDetached(color, 'point.color')
    if (!isNumericList(center) || center.length !== 3 || !hasDenseIndices(center)) {
        throw new TypeError('point.center must be a 3-element numeric list')
    }
    if (!isNumericList(scale) || scale.length !== 3 || !hasDenseIndices(scale)) {
        throw new TypeError('point.scale must be a 3-element numeric list')
    }
    if (!isNumericList(rotation) || rotation.length !== 4 || !hasDenseIndices(rotation)) {
        throw new TypeError('point.rotation must be a 4-element numeric list')
    }
    if (!isNumericList(color) || color.length !== 4 || !hasDenseIndices(color)) {
        throw new TypeError('point.color must be a 4-element numeric list')
    }
    const rotNorm = Math.hypot(...rotation)
    if (![...center, ...rotation, ...scale, ...color].every(Number.isFinite) ||
        scale.some(s => s <= 0) || !Number.isFinite(rotNorm) || rotNorm === 0) return null

    const v = viewMatrix(new Float64Array(16), view)
    const p = projectionMatrix(new Float64Array(16), view, size, { projection, backend })
    const toEye = a => transform(v, localTransform ? transform(localTransform, a) : a)
    const eye = toEye([...center, 1])
    const distance = -eye[2]
    if (distance < view.near || distance > view.far) return null

    const clip = transform(p, eye)
    const rows = rotationRows(rotation)
    const axes = scale.map((s, i) => transform(p, toEye([...rows.map(row => row[i] * s), 0])))
    if (![...clip, ...axes.flat()].every(Number.isFinite)) return null

    // Evaluate the ellipsoid's support against w +/- x and w +/- y
    // before division by w. A center outside the viewport may still contribute.
    for (const i of [0, 1]) {
        for (const sign of [-1, 1]) {
            const plane = a => a[3] + sign * a[i]
            if (plane(clip) < -3 * Math.hypot(...axes.map(plane))) return null
        }
    }

    const w = clip[3]
    const ySign = backend === 'webgpu' ? -1 : 1
    const derivative = (i, pixels) => axes.map(a =>
        pixels * (w * a[i] - clip[i] * a[3]) / (2 * w * w))
    const dx = derivative(0, size.width)
    const dy = derivative(1, size.height * ySign)
    const xx = dot(dx, dx), xy = dot(dx, dy), yy = dot(dy, dy)
    const m = Math.max(xx, yy)
    if (!Number.isFinite(m) || m < 2 ** -20) return null
    const a = xx / m, b = xy / m, c = yy / m
    const det = a * c - b * b
    if (!Number.isFinite(det) || det < 2 ** -16 || m * det / (a + c) < 2 ** -20) return null

    return {
        id, color, distance,
        depth: backend === 'webgpu' ? clip[2] / w : (1 + clip[2] / w) / 2,
        x: (1 + clip[0] / w) * size.width / 2,
        y: (1 + ySign * clip[1] / w) * size.height / 2,
        xx, xy, yy,
        radiusSquared: (u, v) => (c * u * u - 2 * b * u * v + a * v * v) / det / m,
    }
}

function compareIds(a, b) {
    if (!isNumericList(a) || a.length < 4 || !isNumericList(b) || b.length < 4) return 0
    for (let i = 0; i < 4; i++) {
        const diff = a[i] - b[i]
        if (Number.isFinite(diff) && diff !== 0) return diff
    }
    return 0
}

export function drawOrder(points, options) {
    if (!Array.isArray(points) || !hasDenseIndices(points)) {
        throw new TypeError('drawOrder requires a dense points array')
    }
    return points.map(point => project(point, options)).filter(Boolean).sort((a, b) =>
        b.distance - a.distance || compareIds(a.id, b.id))
}

// Top-row-first readback of a linear, transparent target.
export function sample(order, column, row, size = raster) {
    if (!Array.isArray(order) || !hasDenseIndices(order)) {
        throw new TypeError('sample requires a dense order array')
    }
    if (typeof column !== 'number' || !Number.isFinite(column)) {
        throw new RangeError('sample column must be finite')
    }
    if (typeof row !== 'number' || !Number.isFinite(row)) {
        throw new RangeError('sample row must be finite')
    }
    assertSize(size)
    const result = [0, 0, 0, 0]
    for (let idx = 0; idx < order.length; idx++) {
        const point = order[idx]
        if (!isRecord(point)) {
            throw new TypeError('sample order entries must be plain objects')
        }
        const radiusSquared = ownProp(point, 'radiusSquared')
        if (typeof radiusSquared !== 'function') {
            throw new TypeError('sample order entry requires a radiusSquared function')
        }
        const x = ownProp(point, 'x')
        const y = ownProp(point, 'y')
        if (typeof x !== 'number' || !Number.isFinite(x) || typeof y !== 'number' || !Number.isFinite(y)) {
            throw new RangeError('sample order entry requires finite x and y coordinates')
        }
        const color = readDenseFiniteList(ownProp(point, 'color'), 4, 'sample order entry requires a 4-element finite color list', RangeError)
        const r2 = radiusSquared(column + 0.5 - x, size.height - 0.5 - row - y)
        if (typeof r2 !== 'number' || !Number.isFinite(r2) || r2 < 0 || r2 > 9) continue
        const alpha = color[3] * Math.exp(-r2 / 2)
        for (let i = 0; i < 4; i++) {
            const src = i === 3 ? 1 : color[i]
            result[i] = src * alpha + result[i] * (1 - alpha)
        }
    }
    return result
}
