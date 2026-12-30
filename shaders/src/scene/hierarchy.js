import { isFloat32View, mat4 } from './math.js'
import { formatNodeId, isVectorLike } from './node.js'

// Index children first: a mesh can precede its ancestors and omit its parent.
export function sceneAncestry(nodes, caller) {
    if (!Array.isArray(nodes)) {
        throw new TypeError(`${caller} ir.nodes must be an array`)
    }
    const parents = new Map()
    for (let index = 0; index < nodes.length; index++) {
        const node = Object.hasOwn(nodes, index) ? nodes[index] : null
        if (!node || typeof node !== 'object' || Array.isArray(node)) {
            throw new TypeError(`${caller} ir.nodes[${index}] must be an object`)
        }
        const children = Object.hasOwn(node, 'children') ? node.children : null
        if (!Array.isArray(children)) continue
        for (let i = 0; i < children.length; i++) {
            if (Object.hasOwn(children, i)) parents.set(children[i], index)
        }
    }
    return function* ancestry(index) {
        const seen = new Set()
        while (index != null) {
            if (!Number.isInteger(index) || index < 0 || index >= nodes.length) {
                throw new RangeError(`${caller} parent index ${formatNodeId(index)} out of bounds for ${nodes.length} nodes`)
            }
            if (seen.has(index)) throw new RangeError(`${caller} detected a parent cycle at node index ${index}`)
            seen.add(index)
            yield index
            const node = nodes[index]
            const explicitParent = Object.hasOwn(node, 'parent') ? node.parent : undefined
            index = explicitParent !== undefined ? explicitParent : parents.get(index)
        }
    }
}

/** Visit only declarations in scene and group child positions, in source order. */
export function* sceneCameras(scene) {
    const seen = new WeakSet()
    const stack = []
    function enter(group) {
        if (!group || typeof group !== 'object' || Array.isArray(group) || seen.has(group)) return
        seen.add(group)
        const args = Object.hasOwn(group, 'args') ? group.args : null
        if (Array.isArray(args)) stack.push({ args, index: 0 })
    }
    enter(scene)
    while (stack.length) {
        const frame = stack[stack.length - 1]
        const args = frame.args
        if (frame.index >= args.length) {
            stack.pop()
            continue
        }
        const i = frame.index++
        if (!Object.hasOwn(args, i)) continue
        const child = args[i]
        if (!child || typeof child !== 'object' || Array.isArray(child)) continue
        const childType = Object.hasOwn(child, 'type') ? child.type : null
        const childChain = Object.hasOwn(child, 'chain') ? child.chain : null
        const head = childType === 'Chain' && Array.isArray(childChain)
            ? (Object.hasOwn(childChain, 0) ? childChain[0] : null)
            : child
        if (!head || typeof head !== 'object' || Array.isArray(head)) continue
        const headType = Object.hasOwn(head, 'type') ? head.type : null
        if (headType !== 'Call') continue
        const headName = Object.hasOwn(head, 'name') ? head.name : null
        if (headName === 'camera') yield head
        if (headName === 'group') enter(head)
    }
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
    const isArrayM = Array.isArray(m)
    for (let i = 0; i < 16; i++) {
        if ((isArrayM && !Object.hasOwn(m, i)) || typeof m[i] !== 'number' || !Number.isFinite(m[i])) {
            throw new RangeError(`${fnName} requires a finite 16-element matrix`)
        }
    }
    const isArrayV = Array.isArray(v)
    for (let i = 0; i < 3; i++) {
        if ((isArrayV && !Object.hasOwn(v, i)) || typeof v[i] !== 'number' || !Number.isFinite(v[i])) {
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
    const f32 = isFloat32View(out)
    if (!Number.isFinite(f32 ? Math.fround(ox) : ox) ||
        !Number.isFinite(f32 ? Math.fround(oy) : oy) ||
        !Number.isFinite(f32 ? Math.fround(oz) : oz)) {
        throw new RangeError('Invalid transformed point')
    }
    out[0] = ox
    out[1] = oy
    out[2] = oz
    return out
}

const inverse64 = new Float64Array(16)

/** Directions use the inverse transpose, including for negative scales. */
export function worldDirection(out, m, v) {
    assertTransformArgs(out, m, v, 'worldDirection')
    // Keep the inverse in double precision until the direction is normalized.
    const inverse = mat4.invert(inverse64, m)
    if (!inverse) throw new RangeError('Singular camera or light parent transform')
    const vMax = Math.max(Math.abs(v[0]), Math.abs(v[1]), Math.abs(v[2]))
    if (vMax === 0) throw new RangeError('Invalid transformed direction')
    const x = v[0] / vMax, y = v[1] / vMax, z = v[2] / vMax
    let dx = inverse[0] * x + inverse[1] * y + inverse[2] * z
    let dy = inverse[4] * x + inverse[5] * y + inverse[6] * z
    let dz = inverse[8] * x + inverse[9] * y + inverse[10] * z
    let length = Math.hypot(dx, dy, dz)
    if (!Number.isFinite(length) || length === 0) {
        const invMax = Math.max(
            Math.abs(inverse[0]), Math.abs(inverse[1]), Math.abs(inverse[2]),
            Math.abs(inverse[4]), Math.abs(inverse[5]), Math.abs(inverse[6]),
            Math.abs(inverse[8]), Math.abs(inverse[9]), Math.abs(inverse[10])
        )
        if (!Number.isFinite(invMax) || invMax === 0) throw new RangeError('Invalid transformed direction')
        dx = (inverse[0] / invMax) * x + (inverse[1] / invMax) * y + (inverse[2] / invMax) * z
        dy = (inverse[4] / invMax) * x + (inverse[5] / invMax) * y + (inverse[6] / invMax) * z
        dz = (inverse[8] / invMax) * x + (inverse[9] / invMax) * y + (inverse[10] / invMax) * z
        length = Math.hypot(dx, dy, dz)
        if (!Number.isFinite(length) || length === 0) throw new RangeError('Invalid transformed direction')
    }
    out[0] = dx / length
    out[1] = dy / length
    out[2] = dz / length
    return out
}
