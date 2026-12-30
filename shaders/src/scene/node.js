// shaders/src/scene/node.js
import { composeTransform, mat4 } from './math.js'
import { numericViewLength } from './linalg.js'

export function ownOption(options, key, fallback = undefined) {
  if (!options || typeof options !== 'object' || Array.isArray(options) || ArrayBuffer.isView(options) || !Object.hasOwn(options, key)) {
    return fallback
  }
  const value = options[key]
  return value === undefined ? fallback : value
}

/**
 * Whether a node was given an id. An id is a string, a number or a boolean,
 * so 0 and false are ids. An absent or empty id is missing, and so is NaN,
 * which no lookup can match.
 */
export function hasId(id) {
  return id !== undefined && id !== null && id !== '' && !Number.isNaN(id)
}

export function formatNodeId(value) {
  if (typeof value === 'bigint') return `${value}n`
  try {
    return String(value)
  } catch {
    try {
      return Object.prototype.toString.call(value)
    } catch {
      return '[unprintable object]'
    }
  }
}

// Use the intrinsic tag so views from other realms follow the same vector checks.
const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype)
const typedArrayAt = typedArrayPrototype.at
const typedArrayLength = Object.getOwnPropertyDescriptor(typedArrayPrototype, 'length').get
const typedArrayTag = Object.getOwnPropertyDescriptor(typedArrayPrototype, Symbol.toStringTag).get

export function isVectorLike(v) {
  if (Array.isArray(v)) return true
  if (!ArrayBuffer.isView(v)) return false
  const tag = typedArrayTag.call(v)
  return tag !== undefined && tag !== 'BigInt64Array' && tag !== 'BigUint64Array'
}

export function vectorLength(values) {
  if (!isVectorLike(values)) return -1
  if (Array.isArray(values)) return values.length
  // A detached or out-of-bounds view must not masquerade as an empty vector.
  typedArrayAt.call(values, 0)
  return typedArrayLength.call(values)
}

export function hasOwnVec3Elements(v) {
  if (!Array.isArray(v)) return numericViewLength(v) >= 3
  return v.length >= 3 && Object.hasOwn(v, 0) && Object.hasOwn(v, 1) && Object.hasOwn(v, 2)
}

export function copyOwnVec3(v) {
  if (!hasOwnVec3Elements(v)) return null
  const result = [0, 0, 0]
  for (let i = 0; i < 3; i++) {
    if (!Object.hasOwn(v, i)) return null
    result[i] = v[i]
  }
  return result
}

function assertVec3(v, label) {
  const copy = copyOwnVec3(v)
  if (!copy) throw new TypeError(`${label} requires a 3-element vector`)
  return copy
}

function transformComponent(vector, index, label) {
  if (!Object.hasOwn(vector, index)) throw new TypeError(`${label} requires a 3-element vector`)
  return vector[index]
}

function writeChild(children, index, child) {
  Object.defineProperty(children, index, {
    __proto__: null,
    value: child, writable: true, enumerable: true, configurable: true
  })
}

export class SceneNode {
  constructor(options = {}) {
    const id = ownOption(options, 'id')
    const position = ownOption(options, 'position')
    const rotation = ownOption(options, 'rotation')
    const scale = ownOption(options, 'scale')
    this.id = hasId(id) ? id : null
    this.parent = null
    this.children = []

    this._position = copyOwnVec3(position) ?? [0, 0, 0]
    this._rotation = copyOwnVec3(rotation) ?? [0, 0, 0]
    this._scale = copyOwnVec3(scale) ?? [1, 1, 1]

    this._dirty = true
    this._localMatrix = mat4.create()
    this._worldMatrix = mat4.create()

    // The components the cached local matrix was actually composed from.
    // `position` and friends hand out the live array, so a host writing
    // `node.position[0] = 2` or `node.position[1] += dt` never reaches the
    // setter and never marks anything dirty: the cache stayed composed from
    // the old values while reading the property back showed the new ones, and
    // the frame did not move. getWorldMatrix() compares these nine numbers.
    this._composed = [0, 0, 0, 0, 0, 0, 0, 0, 0]

    // How a child notices an ancestor moved when no _markDirty ran. Each node
    // bumps its own version whenever it recomposes its world matrix, and
    // records the parent version it last composed against.
    this._worldVersion = 0
    this._parentVersion = -1
  }

  get position() {
    return this._position
  }

  set position(v) {
    this._position = assertVec3(v, 'SceneNode.position')
    this._markDirty()
  }

  get rotation() {
    return this._rotation
  }

  set rotation(v) {
    this._rotation = assertVec3(v, 'SceneNode.rotation')
    this._markDirty()
  }

  get scale() {
    return this._scale
  }

  set scale(v) {
    this._scale = assertVec3(v, 'SceneNode.scale')
    this._markDirty()
  }

  _markDirty() {
    this._dirty = true
    const children = this.children
    const count = children.length
    for (let i = 0; i < count; i++) {
      if (!Object.hasOwn(children, i)) continue
      const child = children[i]
      if (child instanceof SceneNode) child._markDirty()
    }
  }

  addChild(node) {
    if (!(node instanceof SceneNode)) {
      throw new TypeError('SceneNode.addChild requires a SceneNode')
    }
    if (node === this) {
      throw new RangeError('SceneNode.addChild cannot add a node as a child of itself')
    }
    for (let ancestor = this.parent; ancestor !== null; ancestor = ancestor.parent) {
      if (ancestor === node) {
        throw new RangeError('SceneNode.addChild cannot create a parent-child cycle')
      }
    }
    const previous = node.parent
    if (previous) previous.removeChild(node)
    const children = this.children
    writeChild(children, children.length, node)
    node.parent = this
    node._markDirty()
  }

  removeChild(node) {
    const children = this.children
    const count = children.length
    for (let i = 0; i < count; i++) {
      if (!Object.hasOwn(children, i) || children[i] !== node) continue
      // Array.splice would copy inherited values into sparse slots.
      for (let j = i + 1; j < count; j++) {
        if (Object.hasOwn(children, j)) {
          writeChild(children, j - 1, children[j])
        } else {
          delete children[j - 1]
        }
      }
      children.length = count - 1
      node.parent = null
      // The cached world matrix still folds in this parent's transform, so
      // the detached subtree has to recompute from its own local transform.
      node._markDirty()
      return
    }
  }

  translate(x, y, z) {
    this._position[0] += x
    this._position[1] += y
    this._position[2] += z
    this._markDirty()
  }

  rotateX(degrees) {
    this._rotation[0] += degrees
    this._markDirty()
  }

  rotateY(degrees) {
    this._rotation[1] += degrees
    this._markDirty()
  }

  rotateZ(degrees) {
    this._rotation[2] += degrees
    this._markDirty()
  }

  lookAt(target) {
    const t = assertVec3(target, 'SceneNode.lookAt')
    const origin = assertVec3(this._position, 'SceneNode.position')
    let dx = t[0] - origin[0]
    let dy = t[1] - origin[1]
    let dz = t[2] - origin[2]
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz)) {
      const scale = Math.max(
        Math.abs(t[0]), Math.abs(t[1]), Math.abs(t[2]),
        Math.abs(origin[0]), Math.abs(origin[1]), Math.abs(origin[2])
      )
      if (scale > 0 && Number.isFinite(scale)) {
        dx = (t[0] / scale) - (origin[0] / scale)
        dy = (t[1] / scale) - (origin[1] / scale)
        dz = (t[2] / scale) - (origin[2] / scale)
      }
    }
    // Scale the pitch triangle so its horizontal length cannot overflow or lose subnormal components.
    const largest = Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz))
    const span = Number.isFinite(largest) && largest > 0 ? largest : 1
    const dist = Math.hypot(dx / span, dz / span)
    this._rotation[0] = -Math.atan2(dy / span, dist) * 180 / Math.PI
    // Yaw (rotation around Y): angle in XZ plane
    this._rotation[1] = Math.atan2(dx, dz) * 180 / Math.PI
    this._rotation[2] = 0
    this._markDirty()
  }

  getWorldMatrix() {
    // The parent is resolved FIRST and unconditionally: its own value check is
    // what turns an index assignment on an ancestor into a version bump here.
    // A clean parent returns after nine comparisons, so the walk to the root
    // is cheap; skipping it is what let a stale child matrix survive.
    const parent = this.parent
    const parentWorld = parent ? parent.getWorldMatrix() : null
    const parentVersion = parent ? parent._worldVersion : 0

    // Read each live component once and keep the clean path allocation-free.
    const p = this._position
    const r = this._rotation
    const s = this._scale
    const px = transformComponent(p, 0, 'SceneNode.position')
    const py = transformComponent(p, 1, 'SceneNode.position')
    const pz = transformComponent(p, 2, 'SceneNode.position')
    const rx = transformComponent(r, 0, 'SceneNode.rotation')
    const ry = transformComponent(r, 1, 'SceneNode.rotation')
    const rz = transformComponent(r, 2, 'SceneNode.rotation')
    const sx = transformComponent(s, 0, 'SceneNode.scale')
    const sy = transformComponent(s, 1, 'SceneNode.scale')
    const sz = transformComponent(s, 2, 'SceneNode.scale')
    const c = this._composed
    if (this._dirty || parentVersion !== this._parentVersion ||
        c[0] !== px || c[1] !== py || c[2] !== pz ||
        c[3] !== rx || c[4] !== ry || c[5] !== rz ||
        c[6] !== sx || c[7] !== sy || c[8] !== sz) {
      this._localMatrix = composeTransform([px, py, pz], [rx, ry, rz], [sx, sy, sz])
      c[0] = px; c[1] = py; c[2] = pz
      c[3] = rx; c[4] = ry; c[5] = rz
      c[6] = sx; c[7] = sy; c[8] = sz

      if (parentWorld) {
        mat4.multiply(this._worldMatrix, parentWorld, this._localMatrix)
      } else {
        mat4.copy(this._worldMatrix, this._localMatrix)
      }

      this._dirty = false
      this._parentVersion = parentVersion
      this._worldVersion++
    }
    return this._worldMatrix
  }
}
