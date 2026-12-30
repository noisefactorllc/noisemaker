// shaders/src/rendering/gi-emitters.js
/**
 * The area lights of gi(): which emissive meshes light the scene directly, and
 * the shape and radiance the lighting pass reads for each.
 *
 * A box, a plane, a grid and an evenly scaled sphere light as themselves, and a
 * torus as a ring of thin tubes. A capsule, a cylinder and a stretched sphere
 * light as a box with their centre, their proportions and about their surface
 * area, and a cone as a box of about its surface area over its lower half. A
 * loaded mesh can be hollow, and a box in its place would give no light to what
 * stands inside, so it is not an area light.
 */

import { composeWorldMatrix, instanceRecordAt, normalizeCullMode, surfaceBindingKey } from './mesh-instancing.js'
import { mat4 } from '../scene/linalg.js'

/** The most area lights in one scene. The cost of each lighting pass grows with them. */
export const MAX_EMITTERS = 64

/** Texels for each emitter in the emitter texture. See EmitterSet.data. */
export const EMITTER_ROWS = 5

const SPHERE = 0
const BOX = 1
const PANEL = 2
const RING = 3
/** Added to the kind of an emitter whose radiance is multiplied by a mean: once for the first column of the means, twice for the second. */
const TEXTURED = 4

// Side of a square prism over the diameter of a cylinder with the same faces.
const PRISM_FOR_CYLINDER = Math.sqrt(Math.PI / 4)
// The least thickness of a box, as a share of its largest side.
const THIN = 1e-4
// How far a sphere's scale may differ between its axes.
const EVEN = 1e-3

const WHITE = Object.freeze([1, 1, 1])
const UV_ONE = Object.freeze([1, 1])
const UV_ZERO = Object.freeze([0, 0])
const X_AXIS = Object.freeze([1, 0, 0])
const Y_AXIS = Object.freeze([0, 1, 0])
const Z_AXIS = Object.freeze([0, 0, 1])

const MAX_ARRAY_LENGTH = 0xffffffff
const MAX_PROTO_DEPTH = 64

const MAP_GET = Map.prototype.get
const MAP_HAS = Map.prototype.has
const MAP_SET = Map.prototype.set
const SET_ADD = Set.prototype.add
const SET_CLEAR = Set.prototype.clear
const SET_HAS = Set.prototype.has
const WEAK_MAP_GET = WeakMap.prototype.get
const WEAK_MAP_SET = WeakMap.prototype.set

function isObjectPrototype(proto) {
  if (proto === Object.prototype) return true
  if (proto === null || typeof proto !== 'object') return false
  let parent
  try {
    parent = Object.getPrototypeOf(proto)
  } catch {
    return false
  }
  if (parent !== null) return false
  const ctorDesc = Object.getOwnPropertyDescriptor(proto, 'constructor')
  if (!ctorDesc || !Object.hasOwn(ctorDesc, 'value') || typeof ctorDesc.value !== 'function') return false
  return Object.hasOwn(proto, 'hasOwnProperty') && Object.hasOwn(proto, 'isPrototypeOf')
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value)
}

function own(record, key) {
  return isRecord(record) && Object.hasOwn(record, key) ? record[key] : undefined
}

function ownIndex(arr, index) {
  return Object.hasOwn(arr, index) ? arr[index] : undefined
}

function lookupMaterial(materials, materialId) {
  if (materials === null || typeof materials !== 'object' || ArrayBuffer.isView(materials)) return undefined
  if (Array.isArray(materials)) {
    if (typeof materialId === 'string' && !/^(?:0|[1-9]\d*)$/.test(materialId)) return undefined
    const idx = typeof materialId === 'number' ? materialId : Number(materialId)
    if (!Number.isSafeInteger(idx) || idx < 0 || idx > MAX_ARRAY_LENGTH) return undefined
    return Object.hasOwn(materials, idx) ? materials[idx] : undefined
  }
  return Object.hasOwn(materials, materialId) ? materials[materialId] : undefined
}

function readObjectProperty(target, key) {
  if (target === null || (typeof target !== 'object' && typeof target !== 'function') || Array.isArray(target) || ArrayBuffer.isView(target)) {
    return undefined
  }
  let current = target
  let depth = 0
  const seen = new Set()
  while (current !== null && !isObjectPrototype(current) && depth < MAX_PROTO_DEPTH && !SET_HAS.call(seen, current)) {
    SET_ADD.call(seen, current)
    if (Object.hasOwn(current, key)) return Reflect.get(current, key, target)
    try {
      current = Object.getPrototypeOf(current)
    } catch {
      return undefined
    }
    depth += 1
  }
  return undefined
}

function appendOwnArrayItem(arr, value) {
  Object.defineProperty(arr, arr.length, {
    __proto__: null,
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  })
}

// A copy inherits history with its surface. A replacement has its own read.
export function meanSurfaceKey(material, record) {
  return surfaceFor(key => own(material, key), record)
}

function surfaceFor(readDefault, record) {
  const surface = own(record, 'albedoSurface')
  const previous = own(record, 'previousFrame')
  if (surface !== undefined) return surfaceBindingKey(surface, previous)
  return surfaceBindingKey(readDefault('albedoSurface'), previous === undefined ? readDefault('previousFrame') : previous)
}

function dimension(params, key, fallback) {
  const value = own(params, key)
  return typeof value === 'number' && Number.isFinite(value) ? Math.abs(value) : fallback
}

const TYPED_ARRAY_PROTO = Object.getPrototypeOf(Uint8Array.prototype)
const TYPED_ARRAY_TAG = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, Symbol.toStringTag).get
const TYPED_ARRAY_LENGTH = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'length').get
const TYPED_ARRAY_AT = TYPED_ARRAY_PROTO.at
const TYPED_ARRAY_SET = TYPED_ARRAY_PROTO.set
const TYPED_ARRAY_FILL = TYPED_ARRAY_PROTO.fill

function liveFloatViewLength(value) {
  const tag = TYPED_ARRAY_TAG.call(value)
  if (tag !== 'Float32Array' && tag !== 'Float64Array') return -1
  try {
    TYPED_ARRAY_AT.call(value, 0)
    return TYPED_ARRAY_LENGTH.call(value)
  } catch {
    return -1
  }
}

function readMatrix16(value, out, requireFinite = true) {
  if (Array.isArray(value)) {
    const len = value.length
    if (!Number.isSafeInteger(len) || len < 16 || len > MAX_ARRAY_LENGTH) return false
    for (let i = 0; i < 16; i++) {
      if (!Object.hasOwn(value, i)) return false
      const c = value[i]
      if (typeof c !== 'number' || (requireFinite && !Number.isFinite(c))) return false
      out[i] = c
    }
    return true
  }
  if (liveFloatViewLength(value) < 16) return false
  for (let i = 0; i < 16; i++) {
    let c
    try {
      c = TYPED_ARRAY_AT.call(value, i)
    } catch {
      return false
    }
    if (typeof c !== 'number' || (requireFinite && !Number.isFinite(c))) return false
    out[i] = c
  }
  return true
}

function readOrigin3(origin) {
  const out = []
  if (Array.isArray(origin)) {
    const len = origin.length
    const validLen = Number.isSafeInteger(len) && len >= 0 && len <= MAX_ARRAY_LENGTH ? len : 0
    for (let k = 0; k < 3; k++) {
      const v = k < validLen && Object.hasOwn(origin, k) ? origin[k] : 0
      appendOwnArrayItem(out, typeof v === 'number' && Number.isFinite(v) ? v : 0)
    }
    return out
  }
  const viewLen = liveFloatViewLength(origin)
  if (viewLen >= 0) {
    for (let k = 0; k < 3; k++) {
      let v = 0
      if (k < viewLen) {
        try {
          v = TYPED_ARRAY_AT.call(origin, k)
        } catch {
          v = 0
        }
      }
      appendOwnArrayItem(out, typeof v === 'number' && Number.isFinite(v) ? v : 0)
    }
    return out
  }
  if (isRecord(origin)) {
    for (let k = 0; k < 3; k++) {
      const v = Object.hasOwn(origin, k) ? origin[k] : 0
      appendOwnArrayItem(out, typeof v === 'number' && Number.isFinite(v) ? v : 0)
    }
    return out
  }
  return [0, 0, 0]
}

function vector(value, fallback, out) {
  const expected = fallback.length
  const snapshot = []
  if (Array.isArray(value)) {
    if (value.length !== expected) return fallback
    for (let i = 0; i < expected; i++) {
      const component = ownIndex(value, i)
      if (!Number.isFinite(component)) return fallback
      appendOwnArrayItem(snapshot, component)
    }
  } else {
    if (liveFloatViewLength(value) !== expected) return fallback
    for (let i = 0; i < expected; i++) {
      const component = TYPED_ARRAY_AT.call(value, i)
      if (!Number.isFinite(component)) return fallback
      appendOwnArrayItem(snapshot, component)
    }
  }
  if (out) {
    for (let i = 0; i < expected; i++) out[i] = snapshot[i]
    return out
  }
  return snapshot
}

// Instance overrides take priority. Only snapshot a shared field when a
// copy actually needs it, including the components of vector defaults.
function materialReader(material) {
  const defaults = Object.create(null)
  return (key, fallback) => {
    if (!Object.hasOwn(defaults, key)) {
      const value = own(material, key)
      defaults[key] = fallback ? vector(value, fallback) : value
    }
    return defaults[key]
  }
}

function instanceVector(record, key, fallback, readDefault, out) {
  const value = own(record, key)
  return value == null ? readDefault(key, fallback) : vector(value, fallback, out)
}

/** Whether meshes of a type can be area lights. */
export function isAreaLight(meshType) {
  return localShape(meshType, null, { half: [0, 0, 0] })
}

/**
 * The shape of a mesh before its world transform.
 * @param {string} meshType
 * @param {object} params - Mesh parameters
 * @param {{kind: number, half: number[], flat: number, lift: number}} out - half
 *   sides along the local axes, the axis a panel faces along or -1, and how far the
 *   centre lies above the mesh's origin
 * @returns {boolean} false for a shape that is not an area light
 */
function localShape(meshType, params, out) {
  if (isRecord(params) && Object.hasOwn(params, 'wireframe')) return false
  const { half } = out
  out.kind = BOX
  out.flat = -1
  out.lift = 0
  switch (meshType) {
    case 'sphere':
    case 'icosphere':
      out.kind = SPHERE
      half[0] = half[1] = half[2] = dimension(params, 'radius', 1)
      return true
    case 'box': {
      const size = vector(own(params, 'size'), WHITE, half)
      for (let i = 0; i < 3; i++) half[i] = Math.abs(size[i]) / 2
      return true
    }
    case 'plane':
      out.kind = PANEL
      out.flat = 1
      half[0] = dimension(params, 'width', 1) / 2
      half[1] = 0
      half[2] = dimension(params, 'height', 1) / 2
      return true
    case 'grid':
      out.kind = PANEL
      out.flat = 2
      half[0] = dimension(params, 'width', 1) / 2
      half[1] = dimension(params, 'height', 1) / 2
      half[2] = 0
      return true
    case 'torus':
      out.kind = RING
      half[0] = half[2] = dimension(params, 'radius', 1)
      half[1] = dimension(params, 'tube', 0.4)
      return true
    case 'cylinder': {
      half[0] = half[2] = dimension(params, 'radius', 1) * PRISM_FOR_CYLINDER
      half[1] = dimension(params, 'height', 2) / 2 * PRISM_FOR_CYLINDER
      return true
    }
    case 'capsule': {
      const radius = dimension(params, 'radius', 0.5)
      const reach = Math.max(radius, dimension(params, 'height', 2) / 2)
      const share = Math.sqrt(Math.PI * reach / (2 * (radius + 2 * reach)))
      half[0] = half[2] = radius * share
      half[1] = reach * share
      return true
    }
    case 'cone': {
      const radius = dimension(params, 'radius', 1)
      const height = dimension(params, 'height', 2)
      const low = half[1] = height / 4
      // Subtracting low from the square root loses the width of a tall, narrow cone.
      const eighthArea = Math.PI * radius * (radius + Math.hypot(radius, height)) / 8
      half[0] = half[2] = eighthArea > 0 ? eighthArea / (Math.sqrt(low * low + eighthArea) + low) : 0
      out.lift = -low
      return true
    }
    default:
      return false
  }
}

const cross = (out, a, b) => {
  const x = a[1] * b[2] - a[2] * b[1]
  const y = a[2] * b[0] - a[0] * b[2]
  const z = a[0] * b[1] - a[1] * b[0]
  out[0] = x
  out[1] = y
  out[2] = z
  return out
}
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const length = a => Math.hypot(a[0], a[1], a[2])
const scale = (out, a, k) => {
  out[0] = a[0] * k
  out[1] = a[1] * k
  out[2] = a[2] * k
  return out
}

/** An eighth of the surface of a box, from its half axes. */
function boxArea(row, scratch) {
  return length(cross(scratch, row[0], row[1])) + length(cross(scratch, row[1], row[2])) + length(cross(scratch, row[2], row[0]))
}

/**
 * How much a stretch changes the surface of a round shape, from how much it changes
 * areas that face along each axis. share is how much of the surface faces along b.
 * This is Thomsen's formula for the ellipsoid, within 1.1 percent of its surface.
 */
function stretchedSurface(a, b, c, share) {
  const p = 1.6075
  return ((a ** p + c ** p) * (1 - share) / 2 + b ** p * share) ** (1 / p)
}

/** The half side of a box over the half axis of an ellipsoid, for equal surfaces. */
function boxForEllipsoid(x, y, z) {
  const sides = x * y + y * z + z * x
  return sides > 0 ? Math.sqrt(Math.PI / 2 * stretchedSurface(x * y, y * z, z * x, 1 / 3) / sides) : 0
}

export class EmitterSet {
  constructor() {
    /**
     * One column for each emitter, five texels high:
     *   0  centre relative to the origin, kind (+4 for the first column of the means, +8 for the second)
     *   1  radiance, radius of a sphere
     *   2  first half axis of a box or panel, or radius vector of a ring
     *   3  second half axis, or the other radius vector
     *   4  third half axis of a box, the lit direction of a panel, or the radius of a
     *      ring's tube in x
     */
    this.data = new Float32Array(MAX_EMITTERS * EMITTER_ROWS * 4)
    /** The centre of each emitter in the world. */
    this.centres = new Float64Array(MAX_EMITTERS * 3)
    this.count = 0
    /** Whether the scene holds more emitters than this set. */
    this.overflow = false
    /** The mesh node and, for a copy, the instance index of each emitter. */
    this.owners = []
    /** What the columns of the means are taken from: { surface, uvScale, uvOffset }. Emitters with the same texture share one. */
    this.textures = []
    for (let i = 0; i < MAX_EMITTERS; i++) {
      appendOwnArrayItem(this.owners, { node: null, index: -1 })
      appendOwnArrayItem(this.textures, { surface: null, uvScale: UV_ONE, uvOffset: UV_ZERO })
    }
    this.textureCount = 0
    /** The meshes with area lights, and the flags of the copies of each. */
    this._nodes = new Set()
    this._copies = new WeakMap()
    this._shape = { kind: BOX, half: [0, 0, 0], flat: -1, lift: 0 }
    this._axes = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]
    this._row = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]
    this._scratch = [0, 0, 0]
    this._world = mat4.create()
    this._nodeWorld = mat4.create()
  }

  clear() {
    // Hold on to nothing of a scene that has ended.
    for (let i = 0; i < this.count; i++) this.owners[i].node = null
    for (let i = 0; i < this.textureCount; i++) {
      const entry = this.textures[i]
      entry.surface = null
      entry.uvScale = UV_ONE
      entry.uvOffset = UV_ZERO
    }
    this.count = 0
    this.overflow = false
    this.textureCount = 0
    SET_CLEAR.call(this._nodes)
  }

  /** Whether a mesh that is not instanced is an area light. */
  has(node) {
    return SET_HAS.call(this._nodes, node)
  }

  /** Which copies of an instanced mesh are area lights, by index, or undefined. */
  copies(node) {
    return SET_HAS.call(this._nodes, node) ? WEAK_MAP_GET.call(this._copies, node) : undefined
  }

  /**
   * Take the area lights of a frame, in scene order and copies in index order.
   * A mesh that can glow takes a place, also in a frame where its strength or its
   * size is 0, so an animation never moves a place from one mesh to another. The
   * compiler counts the same meshes. See countGlowing().
   * @param {object[]} meshNodes - Mesh nodes in scene order
   * @param {object} materials - Materials by ID
   * @param {ArrayLike<number>} origin - World position the centres are relative to
   */
  collect(meshNodes, materials, origin) {
    this.clear()
    const nodeCount = Array.isArray(meshNodes) ? meshNodes.length : 0
    if (!Number.isInteger(nodeCount) || nodeCount < 0 || nodeCount > MAX_ARRAY_LENGTH) return this
    const readers = new Map()
    let originSnap = null
    const readOrigin = () => (originSnap ??= readOrigin3(origin))
    for (let i = 0; i < nodeCount && !this.overflow; i++) {
      const node = ownIndex(meshNodes, i)
      if (!isRecord(node)) continue
      const id = readObjectProperty(node, 'materialId')
      const materialId = typeof id === 'number' ? String(id) : id
      if (!MAP_HAS.call(readers, materialId)) {
        const material = lookupMaterial(materials, materialId)
        MAP_SET.call(readers, materialId, isRecord(material) ? materialReader(material) : null)
      }
      const readDefault = MAP_GET.call(readers, materialId)
      if (!readDefault) continue
      const instances = readObjectProperty(node, 'instances')
      if (!Array.isArray(instances)) {
        const emission = this._emission(readDefault, null)
        if (emission !== null && this._shapeOf(node)) {
          const getWorldMatrix = readObjectProperty(node, 'getWorldMatrix')
          if (typeof getWorldMatrix !== 'function') continue
          const rawWorld = Reflect.apply(getWorldMatrix, node, [])
          if (!readMatrix16(rawWorld, this._nodeWorld)) continue
          this._add(node, -1, 0, this._nodeWorld, readDefault, null, readOrigin(), emission)
        }
        continue
      }
      const instanceCount = instances.length
      if (!Number.isInteger(instanceCount) || instanceCount < 1 || instanceCount > MAX_ARRAY_LENGTH) continue
      const nodeId = readObjectProperty(node, 'id')
      let shape
      let world
      for (let k = 0; k < instanceCount && !this.overflow; k++) {
        const record = instanceRecordAt(instances, k, nodeId)
        const emission = this._emission(readDefault, record)
        if (emission === null) continue
        if (shape === undefined) {
          shape = this._shapeOf(node)
          if (shape) {
            const getWorldMatrix = readObjectProperty(node, 'getWorldMatrix')
            if (typeof getWorldMatrix === 'function' && readMatrix16(Reflect.apply(getWorldMatrix, node, []), this._nodeWorld, false)) {
              world = this._nodeWorld
            } else {
              shape = false
            }
          }
        }
        if (!shape) continue
        composeWorldMatrix(this._world, world, record, nodeId, own(record, 'indexPath') ?? [k])
        this._add(node, k, instanceCount, this._world, readDefault, record, readOrigin(), emission)
      }
    }
    return this
  }

  /**
   * The same table with its centres relative to another origin.
   * @param {ArrayLike<number>} origin
   * @param {Float32Array} out - As long as data
   */
  relativeTo(origin, out) {
    TYPED_ARRAY_SET.call(out, this.data)
    if (this.count === 0) return out
    const o = readOrigin3(origin)
    const ox = o[0]
    const oy = o[1]
    const oz = o[2]
    for (let i = 0; i < this.count; i++) {
      const base = i * 4
      const c = i * 3
      out[base] = this.centres[c] - ox
      out[base + 1] = this.centres[c + 1] - oy
      out[base + 2] = this.centres[c + 2] - oz
    }
    return out
  }

  _emission(readDefault, record) {
    const value = own(record, 'emission') ?? readDefault('emission')
    if (Number.isFinite(value) && value > 0 && Number.isFinite(Math.fround(value))) return value
    // Animated emitters retain their slot even when the current frame is dark.
    return readDefault('emissionVaries') === true ? 0 : null
  }

  _shapeOf(node) {
    return !readObjectProperty(node, 'deform') && localShape(readObjectProperty(node, 'meshType'), readObjectProperty(node, 'meshParams'), this._shape)
  }

  _add(node, index, instanceCount, world, readDefault, record, origin, emission) {
    if (this.count === MAX_EMITTERS) {
      this.overflow = true
      return
    }
    const { kind, half, flat, lift } = this._shape
    const axes = this._axes
    const row = this._row
    for (let i = 0; i < 3; i++) {
      for (let k = 0; k < 3; k++) axes[i][k] = world[i * 4 + k]
      scale(row[i], row[i], 0)
    }
    const mirrored = dot(cross(this._scratch, axes[0], axes[1]), axes[2]) < 0
    let form = kind
    // How much light each unit of the form's surface sends, against the mesh's own:
    // 0 for a mesh that its size or transform leaves without a surface.
    let part = 1
    if (kind === SPHERE) {
      const x = length(axes[0])
      const y = length(axes[1])
      const z = length(axes[2])
      const size = Math.max(x, y, z)
      const even = Math.min(x, y, z) >= size * (1 - EVEN) &&
        Math.abs(dot(axes[0], axes[1])) <= EVEN * size * size &&
        Math.abs(dot(axes[1], axes[2])) <= EVEN * size * size &&
        Math.abs(dot(axes[2], axes[0])) <= EVEN * size * size
      if (even) row[0][0] = half[0] * (x + y + z) / 3
      else {
        form = BOX
        const side = half[0] * boxForEllipsoid(x, y, z)
        for (let i = 0; i < 3; i++) scale(row[i], axes[i], side)
      }
    } else if (kind === PANEL) {
      // u and v turn toward the local direction that the front faces.
      const u = flat === 1 ? 2 : 0
      const v = flat === 1 ? 0 : 1
      scale(row[0], axes[u], half[u])
      scale(row[1], axes[v], half[v])
      const cull = index < 0 ? 'back' : normalizeCullMode(own(record, 'cullMode'))
      if (cull === 'none') form = BOX
      else {
        cross(row[2], axes[u], axes[v])
        if (mirrored !== (cull === 'front')) scale(row[2], row[2], -1)
        if (!(dot(row[2], row[2]) > 0)) part = 0
      }
    } else if (kind === RING) {
      // The longer one first. The other can be 0.
      const first = length(axes[0]) >= length(axes[2]) ? 0 : 2
      scale(row[0], axes[first], half[0])
      scale(row[1], axes[2 - first], half[0])
      // The tube is as wide as the surface of the scaled torus asks for. Half of a
      // torus faces along its own axis, in the mean square. A torus that is pressed
      // to a line is drawn as thin as rounding leaves it, and lights as that. So does
      // a tube too thin for the 32-bit corners of its ring.
      const around = Math.sqrt((dot(axes[0], axes[0]) + dot(axes[2], axes[2])) / 2)
      const wide = (Math.fround(half[0] + half[1]) - Math.fround(half[0] - half[1])) / 2
      const front = half[1] * length(cross(this._scratch, axes[0], axes[1]))
      const above = wide * length(cross(this._scratch, axes[2], axes[0]))
      const side = half[1] * length(cross(this._scratch, axes[1], axes[2]))
      row[2][0] = around > 0 ? stretchedSurface(front, above, side, 1 / 2) / around : 0
      if (!(row[2][0] > 0)) part = 0
    } else {
      for (let i = 0; i < 3; i++) scale(row[i], axes[i], half[i])
    }
    if (form === BOX) part = this._thicken(row)
    if (form === SPHERE && !(row[0][0] > 0)) part = 0

    const slot = this.count
    const color = instanceVector(record, 'baseColor', WHITE, readDefault, this._scratch)
    let strength = part > 0 ? emission * part : 0
    // Keep the slot dark if any channel would overflow its float texture.
    for (let k = 0; k < 3; k++) {
      if (!Number.isFinite(Math.fround(color[k] * strength))) strength = 0
    }
    const surface = surfaceFor(readDefault, record)
    const { data } = this
    const texel = r => (r * MAX_EMITTERS + slot) * 4
    for (let k = 0; k < 3; k++) {
      const centre = this.centres[slot * 3 + k] = world[12 + k] + axes[1][k] * lift
      data[texel(0) + k] = centre - origin[k]
      data[texel(1) + k] = color[k] * strength
      for (let r = 0; r < 3; r++) data[texel(r + 2) + k] = row[r][k]
    }
    const column = !surface ? -1 : this._columnOf(surface,
      instanceVector(record, 'uvScale', UV_ONE, readDefault),
      instanceVector(record, 'uvOffset', UV_ZERO, readDefault))
    data[texel(0) + 3] = form + TEXTURED * (column + 1)
    data[texel(1) + 3] = form === SPHERE ? row[0][0] : 0
    this.owners[slot].node = node
    this.owners[slot].index = index
    this.count++
    if (index >= 0) {
      let copies = WEAK_MAP_GET.call(this._copies, node)
      if (!copies || TYPED_ARRAY_LENGTH.call(copies) !== instanceCount) {
        WEAK_MAP_SET.call(this._copies, node, copies = new Uint8Array(instanceCount))
      } else if (!SET_HAS.call(this._nodes, node)) {
        TYPED_ARRAY_FILL.call(copies, 0)
      }
      copies[index] = 1
    }
    SET_ADD.call(this._nodes, node)
  }

  /** The column with the mean of a part of a texture. */
  _columnOf(surface, uvScale, uvOffset) {
    const alike = (a, b) => a[0] === b[0] && a[1] === b[1]
    for (let i = 0; i < this.textureCount; i++) {
      const entry = this.textures[i]
      if (entry.surface === surface && alike(entry.uvScale, uvScale) && alike(entry.uvOffset, uvOffset)) return i
    }
    const entry = this.textures[this.textureCount]
    entry.surface = surface
    entry.uvScale = uvScale === UV_ONE ? UV_ONE : [uvScale[0], uvScale[1]]
    entry.uvOffset = uvOffset === UV_ZERO ? UV_ZERO : [uvOffset[0], uvOffset[1]]
    return this.textureCount++
  }

  /**
   * Give a box a least thickness, so that opposite faces stay apart.
   * @returns {number} The surface before over the surface after: 0 for a box
   *   that has none, as with two sides of 0
   */
  _thicken(row) {
    let long = 0
    for (let i = 1; i < 3; i++) if (length(row[i]) > length(row[long])) long = i
    const least = THIN * length(row[long])
    if (!(least > 0) || !Number.isFinite(least)) return 0
    const next = (long + 1) % 3
    const last = (long + 2) % 3
    const thinNext = length(row[next]) < least
    const thinLast = length(row[last]) < least
    if (!thinNext && !thinLast) return 1
    const before = boxArea(row, this._scratch)
    if (thinNext && thinLast) {
      // A bar. Any two directions across it do.
      const x = Math.abs(row[long][0])
      const y = Math.abs(row[long][1])
      const z = Math.abs(row[long][2])
      cross(row[next], row[long], x <= y && x <= z ? X_AXIS : y <= z ? Y_AXIS : Z_AXIS)
      scale(row[next], row[next], least / length(row[next]))
      cross(row[last], row[long], row[next])
      scale(row[last], row[last], least / length(row[last]))
    } else {
      const flat = thinNext ? next : last
      cross(row[flat], row[(flat + 1) % 3], row[(flat + 2) % 3])
      const size = length(row[flat])
      if (!(size > 0)) return 0
      scale(row[flat], row[flat], least / size)
    }
    return before / boxArea(row, this._scratch)
  }
}
