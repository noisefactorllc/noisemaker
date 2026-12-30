import { isFloat32View, mat4 } from './math.js'
import { formatNodeId } from './node.js'

const MAP_GET = Map.prototype.get
const MAP_SET = Map.prototype.set
const SET_ADD = Set.prototype.add
const SET_HAS = Set.prototype.has
const WEAK_SET_ADD = WeakSet.prototype.add
const WEAK_SET_HAS = WeakSet.prototype.has
const TYPED_ARRAY_PROTO = Object.getPrototypeOf(Uint8Array.prototype)
const TYPED_ARRAY_TAG = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, Symbol.toStringTag).get
const TYPED_ARRAY_LENGTH = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'length').get
const TYPED_ARRAY_AT = TYPED_ARRAY_PROTO.at

function defineOwnProperty(target, key, value) {
    Object.defineProperty(target, key, {
        __proto__: null,
        value, writable: true, enumerable: true, configurable: true
    })
}

function liveNumericTypedArrayLength(value) {
    const tag = TYPED_ARRAY_TAG.call(value)
    if (tag === undefined || tag === 'BigInt64Array' || tag === 'BigUint64Array') return -1
    try {
        TYPED_ARRAY_AT.call(value, 0)
        return TYPED_ARRAY_LENGTH.call(value)
    } catch {
        return -1
    }
}

function isNodeRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value)
}

// Index children first: a mesh can precede its ancestors and omit its parent.
export function sceneAncestry(nodes, caller) {
    if (!Array.isArray(nodes)) {
        throw new TypeError(`${caller} ir.nodes must be an array`)
    }
    const nodeCount = nodes.length
    const explicitParents = new Array(nodeCount)
    const parents = new Map()
    for (let index = 0; index < nodeCount; index++) {
        const node = Object.hasOwn(nodes, index) ? nodes[index] : null
        if (!isNodeRecord(node)) {
            throw new TypeError(`${caller} ir.nodes[${index}] must be an object`)
        }
        defineOwnProperty(explicitParents, index, Object.hasOwn(node, 'parent') ? node.parent : undefined)
        const children = Object.hasOwn(node, 'children') ? node.children : null
        if (!Array.isArray(children)) continue
        const childCount = children.length
        for (let i = 0; i < childCount; i++) {
            if (Object.hasOwn(children, i)) MAP_SET.call(parents, children[i], index)
        }
    }
    return function* ancestry(index) {
        const seen = new Set()
        while (index != null) {
            if (!Number.isInteger(index) || index < 0 || index >= nodeCount) {
                throw new RangeError(`${caller} parent index ${formatNodeId(index)} out of bounds for ${nodeCount} nodes`)
            }
            if (SET_HAS.call(seen, index)) throw new RangeError(`${caller} detected a parent cycle at node index ${index}`)
            SET_ADD.call(seen, index)
            yield index
            const explicitParent = explicitParents[index]
            index = explicitParent !== undefined ? explicitParent : MAP_GET.call(parents, index)
        }
    }
}

/** Visit only declarations in scene and group child positions, in source order. */
export function* sceneCameras(scene) {
    const seen = new WeakSet()
    const stack = []
    function enter(group) {
        if (!isNodeRecord(group) || WEAK_SET_HAS.call(seen, group)) return
        WEAK_SET_ADD.call(seen, group)
        const args = Object.hasOwn(group, 'args') ? group.args : null
        if (!Array.isArray(args)) return
        const length = args.length
        if (!Number.isSafeInteger(length) || length < 0 || length > 0xffffffff) return
        defineOwnProperty(stack, stack.length, { args, index: 0, length })
    }
    enter(scene)
    while (stack.length) {
        const frame = stack[stack.length - 1]
        const args = frame.args
        if (frame.index >= frame.length) {
            stack.length--
            continue
        }
        const i = frame.index++
        if (!Object.hasOwn(args, i)) continue
        const child = args[i]
        if (!isNodeRecord(child)) continue
        const childType = Object.hasOwn(child, 'type') ? child.type : null
        const childChain = childType === 'Chain' && Object.hasOwn(child, 'chain') ? child.chain : null
        const head = childType === 'Chain' && Array.isArray(childChain)
            ? (Object.hasOwn(childChain, 0) ? childChain[0] : null)
            : child
        if (!isNodeRecord(head)) continue
        const headType = head === child ? childType : (Object.hasOwn(head, 'type') ? head.type : null)
        if (headType !== 'Call') continue
        const headName = Object.hasOwn(head, 'name') ? head.name : null
        if (headName === 'camera') yield head
        if (headName === 'group') enter(head)
    }
}

function readFiniteSequence(source, count, typeErrorMessage, rangeErrorMessage) {
    if (Array.isArray(source)) {
        if (source.length < count) throw new TypeError(typeErrorMessage)
        const snapshot = new Float64Array(count)
        for (let i = 0; i < count; i++) {
            if (!Object.hasOwn(source, i)) throw new RangeError(rangeErrorMessage)
            const value = source[i]
            if (typeof value !== 'number' || !Number.isFinite(value)) {
                throw new RangeError(rangeErrorMessage)
            }
            snapshot[i] = value
        }
        return snapshot
    }
    if (liveNumericTypedArrayLength(source) < count) {
        throw new TypeError(typeErrorMessage)
    }
    const snapshot = new Float64Array(count)
    for (let i = 0; i < count; i++) {
        const value = TYPED_ARRAY_AT.call(source, i)
        if (!Number.isFinite(value)) {
            throw new RangeError(rangeErrorMessage)
        }
        snapshot[i] = value
    }
    return snapshot
}

function readTransformArgs(out, m, v, fnName) {
    const outIsArray = Array.isArray(out)
    if (!outIsArray && liveNumericTypedArrayLength(out) < 3) {
        throw new TypeError(`${fnName} requires an output vector`)
    }
    const mSnap = readFiniteSequence(
        m,
        16,
        `${fnName} requires a 16-element matrix`,
        `${fnName} requires a finite 16-element matrix`
    )
    const vSnap = readFiniteSequence(
        v,
        3,
        `${fnName} requires a 3-element vector`,
        `${fnName} requires a finite 3-element vector`
    )
    if (!outIsArray && liveNumericTypedArrayLength(out) < 3) {
        throw new TypeError(`${fnName} requires an output vector`)
    }
    return { mSnap, vSnap }
}

export function worldPoint(out, m, v) {
    const { mSnap, vSnap } = readTransformArgs(out, m, v, 'worldPoint')
    const x = vSnap[0], y = vSnap[1], z = vSnap[2]
    const ox = mSnap[0] * x + mSnap[4] * y + mSnap[8] * z + mSnap[12]
    const oy = mSnap[1] * x + mSnap[5] * y + mSnap[9] * z + mSnap[13]
    const oz = mSnap[2] * x + mSnap[6] * y + mSnap[10] * z + mSnap[14]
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
    const { mSnap, vSnap } = readTransformArgs(out, m, v, 'worldDirection')
    // Keep the inverse in double precision until the direction is normalized.
    const inverse = mat4.invert(inverse64, mSnap)
    if (!inverse) throw new RangeError('Singular camera or light parent transform')
    const vMax = Math.max(Math.abs(vSnap[0]), Math.abs(vSnap[1]), Math.abs(vSnap[2]))
    if (vMax === 0) throw new RangeError('Invalid transformed direction')
    const x = vSnap[0] / vMax, y = vSnap[1] / vMax, z = vSnap[2] / vMax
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
