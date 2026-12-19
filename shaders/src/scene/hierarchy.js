import { mat4 } from './math.js'
import { isVectorLike } from './node.js'

function* walkSceneCameras(scene, seen) {
    if (!scene || typeof scene !== 'object' || seen.has(scene)) return
    seen.add(scene)
    if (!Array.isArray(scene.args)) return
    for (const child of scene.args) {
        const head = child?.type === 'Chain' && Array.isArray(child.chain) ? child.chain[0] : child
        if (head?.type !== 'Call') continue
        if (head.name === 'camera') yield head
        if (head.name === 'group') yield* walkSceneCameras(head, seen)
    }
}

/** Visit only declarations in scene and group child positions, in source order. */
export function* sceneCameras(scene) {
    yield* walkSceneCameras(scene, new WeakSet())
}

function assertTransformArgs(out, m, v, fnName) {
    if (!Array.isArray(out) && !(isVectorLike(out) && out.length >= 3)) {
        throw new TypeError(`${fnName} requires an output vector`)
    }
    if (!isVectorLike(m) || m.length < 16) {
        throw new TypeError(`${fnName} requires a 16-element matrix`)
    }
    if (!isVectorLike(v) || v.length < 3) {
        throw new TypeError(`${fnName} requires a 3-element vector`)
    }
    for (let i = 0; i < 16; i++) {
        if (typeof m[i] !== 'number' || !Number.isFinite(m[i])) {
            throw new RangeError(`${fnName} requires a finite 16-element matrix`)
        }
    }
    for (let i = 0; i < 3; i++) {
        if (typeof v[i] !== 'number' || !Number.isFinite(v[i])) {
            throw new RangeError(`${fnName} requires a finite 3-element vector`)
        }
    }
}

export function worldPoint(out, m, v) {
    assertTransformArgs(out, m, v, 'worldPoint')
    const x = v[0], y = v[1], z = v[2]
    const ox = m[0] * x + m[4] * y + m[8] * z + m[12]
    const oy = m[1] * x + m[5] * y + m[9] * z + m[13]
    const oz = m[2] * x + m[6] * y + m[10] * z + m[14]
    if (!Number.isFinite(ox) || !Number.isFinite(oy) || !Number.isFinite(oz)) {
        throw new RangeError('Invalid transformed point')
    }
    out[0] = ox
    out[1] = oy
    out[2] = oz
    return out
}

const inverse = mat4.create()

/** Directions use the inverse transpose, including for negative scales. */
export function worldDirection(out, m, v) {
    assertTransformArgs(out, m, v, 'worldDirection')
    if (!mat4.invert(inverse, m)) throw new RangeError('Singular camera or light parent transform')
    const x = v[0], y = v[1], z = v[2]
    const dx = inverse[0] * x + inverse[1] * y + inverse[2] * z
    const dy = inverse[4] * x + inverse[5] * y + inverse[6] * z
    const dz = inverse[8] * x + inverse[9] * y + inverse[10] * z
    const length = Math.hypot(dx, dy, dz)
    if (!Number.isFinite(length) || length === 0) throw new RangeError('Invalid transformed direction')
    out[0] = dx / length
    out[1] = dy / length
    out[2] = dz / length
    return out
}
