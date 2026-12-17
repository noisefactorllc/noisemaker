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

export function rotationRows(rotation) {
    const length = Math.hypot(...rotation)
    const [x, y, z, w] = rotation.map(v => v / length)
    return [
        [1 - 2 * (y*y + z*z), 2 * (x*y - z*w), 2 * (x*z + y*w)],
        [2 * (x*y + z*w), 1 - 2 * (x*x + z*z), 2 * (y*z - x*w)],
        [2 * (x*z - y*w), 2 * (y*z + x*w), 1 - 2 * (x*x + y*y)],
    ]
}

export function project(point, {
    projection, backend, size = raster, view = camera, localTransform,
}) {
    const { center, scale, rotation, color, id } = point
    if (![...center, ...rotation, ...scale, ...color].every(Number.isFinite) ||
        scale.some(s => s <= 0) || !Math.hypot(...rotation)) return null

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

export function drawOrder(points, options) {
    return points.map(point => project(point, options)).filter(Boolean).sort((a, b) =>
        b.distance - a.distance || a.id[0] - b.id[0] || a.id[1] - b.id[1] ||
        a.id[2] - b.id[2] || a.id[3] - b.id[3])
}

// Top-row-first readback of a linear, transparent target.
export function sample(order, column, row, size = raster) {
    const result = [0, 0, 0, 0]
    for (const point of order) {
        const r2 = point.radiusSquared(column + 0.5 - point.x, size.height - 0.5 - row - point.y)
        if (r2 > 9) continue
        const alpha = point.color[3] * Math.exp(-r2 / 2)
        for (let i = 0; i < 4; i++) {
            const src = i === 3 ? 1 : point.color[i]
            result[i] = src * alpha + result[i] * (1 - alpha)
        }
    }
    return result
}
