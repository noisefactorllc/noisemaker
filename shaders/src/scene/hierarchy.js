import { mat4 } from './math.js'

/** Visit only declarations in scene and group child positions, in source order. */
export function* sceneCameras(scene) {
    for (const child of scene?.args ?? []) {
        const head = child?.type === 'Chain' ? child.chain?.[0] : child
        if (head?.type !== 'Call') continue
        if (head.name === 'camera') yield head
        if (head.name === 'group') yield* sceneCameras(head)
    }
}

export function worldPoint(out, m, v) {
    const x = v[0], y = v[1], z = v[2]
    for (let i = 0; i < 3; i++) {
        out[i] = m[i] * x + m[4 + i] * y + m[8 + i] * z + m[12 + i]
    }
    return out
}

const inverse = mat4.create()

/** Directions use the inverse transpose, including for negative scales. */
export function worldDirection(out, m, v) {
    if (!mat4.invert(inverse, m)) throw new RangeError('Singular camera or light parent transform')
    const x = v[0], y = v[1], z = v[2]
    for (let i = 0; i < 3; i++) {
        out[i] = inverse[4 * i] * x + inverse[4 * i + 1] * y + inverse[4 * i + 2] * z
    }
    const length = Math.hypot(out[0], out[1], out[2])
    if (!Number.isFinite(length) || length === 0) throw new RangeError('Invalid transformed direction')
    for (let i = 0; i < 3; i++) out[i] /= length
    return out
}
