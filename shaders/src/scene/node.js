// shaders/src/scene/node.js
import { composeTransform, mat4 } from './math.js'

export function ownOption(options, key, fallback = undefined) {
  if (!options || typeof options !== 'object' || Array.isArray(options) || !Object.hasOwn(options, key)) {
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
const typedArrayTag = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag
).get

export function isVectorLike(v) {
  if (Array.isArray(v)) return true
  if (!ArrayBuffer.isView(v)) return false
  const tag = typedArrayTag.call(v)
  return tag !== undefined && tag !== 'BigInt64Array' && tag !== 'BigUint64Array'
}

export function hasOwnVec3Elements(v) {
  if (!isVectorLike(v) || v.length < 3) return false
  return ArrayBuffer.isView(v) || (Object.hasOwn(v, 0) && Object.hasOwn(v, 1) && Object.hasOwn(v, 2))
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
  if (!hasOwnVec3Elements(v)) {
    throw new TypeError(`${label} requires a 3-element vector`)
  }
  return [v[0], v[1], v[2]]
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

    this._position = hasOwnVec3Elements(position) ? [position[0], position[1], position[2]] : [0, 0, 0]
    this._rotation = hasOwnVec3Elements(rotation) ? [rotation[0], rotation[1], rotation[2]] : [0, 0, 0]
    this._scale = hasOwnVec3Elements(scale) ? [scale[0], scale[1], scale[2]] : [1, 1, 1]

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
    for (let i = 0; i < this.children.length; i++) {
      if (!Object.hasOwn(this.children, i)) continue
      const child = this.children[i]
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
    if (node.parent) {
      node.parent.removeChild(node)
    }
    this.children.push(node)
    node.parent = this
    node._markDirty()
  }

  removeChild(node) {
    const idx = this.children.indexOf(node)
    if (idx !== -1) {
      this.children.splice(idx, 1)
      node.parent = null
      // The cached world matrix still folds in this parent's transform, so
      // the detached subtree has to recompute from its own local transform.
      node._markDirty()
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
    let dx = t[0] - this._position[0]
    let dy = t[1] - this._position[1]
    let dz = t[2] - this._position[2]
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz)) {
      const scale = Math.max(
        Math.abs(t[0]), Math.abs(t[1]), Math.abs(t[2]),
        Math.abs(this._position[0]), Math.abs(this._position[1]), Math.abs(this._position[2])
      )
      if (scale > 0 && Number.isFinite(scale)) {
        dx = (t[0] / scale) - (this._position[0] / scale)
        dy = (t[1] / scale) - (this._position[1] / scale)
        dz = (t[2] / scale) - (this._position[2] / scale)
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

  /**
   * Whether any transform component differs from what the cached local matrix
   * was composed from. Nine comparisons; a NaN component reads as changed,
   * which recomposes a matrix that was already NaN and costs nothing else.
   */
  _componentsChanged() {
    const c = this._composed
    const p = this._position
    const r = this._rotation
    const s = this._scale
    return !Object.hasOwn(p, 0) || !Object.hasOwn(p, 1) || !Object.hasOwn(p, 2) ||
           !Object.hasOwn(r, 0) || !Object.hasOwn(r, 1) || !Object.hasOwn(r, 2) ||
           !Object.hasOwn(s, 0) || !Object.hasOwn(s, 1) || !Object.hasOwn(s, 2) ||
           c[0] !== p[0] || c[1] !== p[1] || c[2] !== p[2] ||
           c[3] !== r[0] || c[4] !== r[1] || c[5] !== r[2] ||
           c[6] !== s[0] || c[7] !== s[1] || c[8] !== s[2]
  }

  getWorldMatrix() {
    // The parent is resolved FIRST and unconditionally: its own value check is
    // what turns an index assignment on an ancestor into a version bump here.
    // A clean parent returns after nine comparisons, so the walk to the root
    // is cheap; skipping it is what let a stale child matrix survive.
    const parentWorld = this.parent ? this.parent.getWorldMatrix() : null
    const parentVersion = this.parent ? this.parent._worldVersion : 0

    if (this._dirty || parentVersion !== this._parentVersion || this._componentsChanged()) {
      this._localMatrix = composeTransform(this._position, this._rotation, this._scale)
      const c = this._composed
      c[0] = this._position[0]; c[1] = this._position[1]; c[2] = this._position[2]
      c[3] = this._rotation[0]; c[4] = this._rotation[1]; c[5] = this._rotation[2]
      c[6] = this._scale[0]; c[7] = this._scale[1]; c[8] = this._scale[2]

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
