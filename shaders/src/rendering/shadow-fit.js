// shaders/src/rendering/shadow-fit.js
/**
 * The place of a shadow map: which meshes its square must hold, and the light's
 * view that holds them.
 *
 * A box here is a middle and three half axes. The half axes need not stand at
 * right angles, because a world transform can shear.
 */

import { composeWorldMatrix, instanceRecordAt } from './mesh-instancing.js'
import { mat4, quat } from '../scene/linalg.js'

const SET_HAS = Set.prototype.has
const SET_ADD = Set.prototype.add
const SET_CLEAR = Set.prototype.clear

/** The size of a shadow map along both sides, in texels. */
export const SHADOW_MAP_SIZE = 2048

/** How many large flat meshes the square can leave out. */
const MOST_ASIDE = 16
/** The least length of such a mesh, as a part of the longest one. */
const LARGE = 0.5
/** The texels that a fit leaves free on each side, before its middle moves by up to half a texel. */
const FREE = 5
/** The half side of the square takes one of these many sizes for each doubling. */
const SIZES = 8
/**
 * What the vertices of a scene leave open, because they are 32-bit numbers: how far two
 * meshes may overlap and still count as touching, and the least side of a texel. Both
 * are shares of the largest coordinate.
 */
const TOUCHING = 2 ** -22
const FINEST = 2 ** -21
/** How far all steps to and from a map can move a place off its surface, as such a share. */
const ROUNDING = 2 ** -20
/**
 * How far behind the last box the depth range ends, in texels. A texel that no caster fills
 * holds the end of the range. The plane of a lit surface, at a texel up to 2√2 texels aside
 * and with the steepest slope of 64, must still lie before it.
 */
const BEHIND = 192
/** Below this a face stands along the light, and clears nothing. */
const EDGE_ON = 1e-3

const TYPED_ARRAY_PROTO = Object.getPrototypeOf(Uint8Array.prototype)
const TYPED_ARRAY_TAG = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, Symbol.toStringTag).get
const TYPED_ARRAY_LENGTH = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'length').get
const TYPED_ARRAY_AT = TYPED_ARRAY_PROTO.at

function isPlainRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value)
}

function safeArrayLength(value) {
  if (!Array.isArray(value)) return 0
  const length = value.length
  return Number.isSafeInteger(length) && length >= 0 && length <= 0xffffffff ? length : 0
}

function setOwnArraySlot(array, index, value) {
  if (Object.hasOwn(array, index)) array[index] = value
  else Object.defineProperty(array, index, { __proto__: null, value, writable: true, enumerable: true, configurable: true })
}

function readLiveVec3(vec) {
  if (!vec || typeof vec !== 'object') return null
  const tag = TYPED_ARRAY_TAG.call(vec)
  if (tag !== undefined) {
    if (tag === 'BigInt64Array' || tag === 'BigUint64Array') return null
    let len
    try {
      TYPED_ARRAY_AT.call(vec, 0)
      len = TYPED_ARRAY_LENGTH.call(vec)
    } catch {
      return null
    }
    if (len < 3) return null
    return [TYPED_ARRAY_AT.call(vec, 0), TYPED_ARRAY_AT.call(vec, 1), TYPED_ARRAY_AT.call(vec, 2)]
  }
  if (ArrayBuffer.isView(vec)) return null
  const v0 = Object.hasOwn(vec, 0) ? vec[0] : undefined
  const v1 = Object.hasOwn(vec, 1) ? vec[1] : undefined
  const v2 = Object.hasOwn(vec, 2) ? vec[2] : undefined
  return [v0, v1, v2]
}

function readLiveMatrix16(m, out) {
  if (!m || typeof m !== 'object') return false
  const tag = TYPED_ARRAY_TAG.call(m)
  if (tag !== undefined) {
    if (tag === 'BigInt64Array' || tag === 'BigUint64Array') return false
    let len
    try {
      TYPED_ARRAY_AT.call(m, 0)
      len = TYPED_ARRAY_LENGTH.call(m)
    } catch {
      return false
    }
    if (len < 16) return false
    for (let i = 0; i < 16; i++) out[i] = TYPED_ARRAY_AT.call(m, i)
    return true
  }
  if (safeArrayLength(m) < 16) return false
  for (let i = 0; i < 16; i++) {
    if (!Object.hasOwn(m, i)) return false
    out[i] = m[i]
  }
  return true
}

/**
 * Whether the square can leave a mesh out. Such a mesh is convex, so it does not shadow
 * itself, and its shading normals are those of its faces. On a round mesh the two
 * differ, and the edge of its light would change at the edge of the square. The normals
 * of a box with a negative size point inward.
 */
function isFlat(node) {
  const deform = Object.hasOwn(node, 'deform') ? node.deform : undefined
  if (deform && !ArrayBuffer.isView(deform)) return false
  const meshType = Object.hasOwn(node, 'meshType') ? node.meshType : undefined
  if (meshType !== 'box') return meshType === 'plane' || meshType === 'grid'
  const meshParams = Object.hasOwn(node, 'meshParams') ? node.meshParams : undefined
  const size = isPlainRecord(meshParams) && Object.hasOwn(meshParams, 'size')
    ? meshParams.size
    : undefined
  const vec = readLiveVec3(size)
  if (!vec) return true
  return !(vec[0] < 0 || vec[1] < 0 || vec[2] < 0)
}

/** Numbers of one box: its middle, three half axes, its longest side and its largest coordinate. */
const STRIDE = 14
const LONGEST = 12
const FARTHEST = 13

/** The part of a face that rounding in 64-bit numbers can leave when a scale of 0 presses it into a line. */
const PRESSED = 2 ** -40

const axisLength = axis => Math.hypot(axis[0], axis[1], axis[2])
const isPressed = scale => Boolean(scale) && (scale[0] === 0 || scale[1] === 0 || scale[2] === 0)

/**
 * Whether a box keeps a face under the scales of its mesh and of the groups above. What a
 * scale of 0 presses into a line or a point casts nothing. The matrix of the mesh cannot tell,
 * because its 32-bit numbers can make a very thin face of a line. So the axes go up the
 * tree again in 64 bits, but only when a scale on the way is 0. Each such scale is judged by
 * its zeros alone, against the lengths that the axes have just before it. How large the other
 * scales make it all does not count.
 */
function keepsFace(node, half) {
  let pressed = false
  const chain = []
  const seen = new Set()
  for (let at = node; isPlainRecord(at) && !SET_HAS.call(seen, at); at = at.parent) {
    SET_ADD.call(seen, at)
    const scale = readLiveVec3(at.scale)
    const nodePressed = isPressed(scale)
    pressed ||= nodePressed
    setOwnArraySlot(chain, chain.length, { at, scale, nodePressed })
  }
  if (!pressed) return true
  const axes = [[half[0], 0, 0], [0, half[1], 0], [0, 0, half[2]]]
  const turn = new Float64Array(16)
  for (let c = 0; c < chain.length; c++) {
    const { at, scale, nodePressed } = chain[c]
    const sc = scale ?? [1, 1, 1]
    if (nodePressed) {
      const project = axis => [sc[0] === 0 ? 0 : axis[0], sc[1] === 0 ? 0 : axis[1], sc[2] === 0 ? 0 : axis[2]]
      const left = [project(axes[0]), project(axes[1]), project(axes[2])]
      let keeps = false
      for (let k = 0; k < 3 && !keeps; k++) {
        const a = left[k]
        const next = (k + 1) % 3
        const b = left[next]
        const face = Math.hypot(a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])
        keeps = face > PRESSED * axisLength(axes[k]) * axisLength(axes[next])
      }
      if (!keeps) return false
    }
    const rot = readLiveVec3(at.rotation) ?? [0, 0, 0]
    mat4.fromRotationTranslationScale(turn, quat.fromEuler(new Float64Array(4), rot[0], rot[1], rot[2]), [0, 0, 0], [1, 1, 1])
    // A quarter turn is exact, so that no scale can enlarge what rounding leaves of it.
    for (let i = 0; i < 12; i++) if (Math.abs(turn[i]) < 2 ** -50) turn[i] = 0
    for (let k = 0; k < 3; k++) {
      const axis = axes[k]
      const x = axis[0] * sc[0], y = axis[1] * sc[1], z = axis[2] * sc[2]
      for (let i = 0; i < 3; i++) axis[i] = turn[i] * x + turn[4 + i] * y + turn[8 + i] * z
    }
  }
  return true
}

/** Whether a box has a face after its transform: two half axes that span something. */
function hasSurface(m, half) {
  for (let k = 0; k < 3; k++) {
    const a = k * 4
    const b = (k + 1) % 3 * 4
    if (half[k] * half[(k + 1) % 3] === 0) continue
    if (m[a + 1] * m[b + 2] !== m[a + 2] * m[b + 1] || m[a + 2] * m[b] !== m[a] * m[b + 2] || m[a] * m[b + 1] !== m[a + 1] * m[b]) return true
  }
  return false
}

// Fit a conservative local box before multiplying by the instance transform.
// Height maps use the normalized red channel. Never mutate a cached mesh box.
function casterBounds(source, deform) {
  if (!isPlainRecord(source)) return null
  const middle = Object.hasOwn(source, 'middle') ? readLiveVec3(source.middle) : null
  const half = Object.hasOwn(source, 'half') ? readLiveVec3(source.half) : null
  if (!middle || !half) return null
  for (let i = 0; i < 3; i++) {
    if (!Number.isFinite(middle[i]) || !Number.isFinite(half[i])) return null
  }
  const bounds = { middle, half }
  if (!isPlainRecord(deform)) return bounds
  const strength = Object.hasOwn(deform, 'strength') ? deform.strength : undefined
  if (!strength) return bounds
  const k = Math.abs(strength)
  const mode = Object.hasOwn(deform, 'mode') ? deform.mode : undefined
  const x = half[0] + Math.abs(middle[0])
  const y = half[1] + Math.abs(middle[1])
  const z = half[2] + Math.abs(middle[2])
  if (mode === 'twist') {
    const radius = Math.hypot(x, z)
    return { middle: [0, bounds.middle[1], 0], half: [radius, bounds.half[1], radius] }
  }
  if (mode === 'bend') {
    // Both |sin(ky)/k| and |(1 - cos(ky))/k| are bounded by |y|.
    return { middle: [0, 0, bounds.middle[2]], half: [x + y, x + y, bounds.half[2]] }
  }
  if (mode === 'taper') {
    const factor = 1 + k * y
    return { middle: [0, bounds.middle[1], 0], half: [factor * x, bounds.half[1], factor * z] }
  }
  half[1] += k
  return bounds
}

const CUBE = Object.freeze({ middle: Object.freeze([0, 0, 0]), half: Object.freeze([1, 1, 1]) })

/** The boxes of everything in a scene that can cast a shadow. */
export class CasterBoxes {
  constructor() {
    this.count = 0
    /** The mesh or volume of each box. A mesh with copies has one box for each copy. */
    this.owners = []
    this._data = new Float64Array(STRIDE * 64)
    this._baseWorld = new Float32Array(16)
    this._world = new Float32Array(16)
    this._addMatrix = new Float64Array(16)
    this._largest = []
  }

  /**
   * Take the boxes of a frame.
   * @param {object[]} meshNodes
   * @param {object[]} volumeNodes
   * @param {(node: object) => {middle: number[], half: number[]}|null} boundsOf -
   *   The box of a mesh in its own axes
   */
  collect(meshNodes, volumeNodes, boundsOf) {
    this.count = 0
    const volumeCount = safeArrayLength(volumeNodes)
    if (Array.isArray(meshNodes) && typeof boundsOf === 'function') {
      const meshCount = safeArrayLength(meshNodes)
      for (let i = 0; i < meshCount; i++) {
        if (!Object.hasOwn(meshNodes, i)) continue
        const node = meshNodes[i]
        if (!isPlainRecord(node)) continue
        const bounds = casterBounds(boundsOf(node), Object.hasOwn(node, 'deform') ? node.deform : undefined)
        if (!bounds || !keepsFace(node, bounds.half)) continue
        const matrix = node.getWorldMatrix()
        const instances = Object.hasOwn(node, 'instances') ? node.instances : undefined
        if (!Array.isArray(instances)) {
          this._add(node, bounds, matrix)
          continue
        }
        if (!readLiveMatrix16(matrix, this._baseWorld)) continue
        const nodeId = node.id
        const instanceCount = safeArrayLength(instances)
        for (let k = 0; k < instanceCount; k++) {
          const record = instanceRecordAt(instances, k, nodeId)
          const indexPath = Object.hasOwn(record, 'indexPath') ? record.indexPath : undefined
          composeWorldMatrix(this._world, this._baseWorld, record, nodeId, indexPath ?? [k])
          this._add(node, bounds, this._world)
        }
      }
    }
    for (let i = 0; i < volumeCount; i++) {
      if (!Object.hasOwn(volumeNodes, i)) continue
      const node = volumeNodes[i]
      if (isPlainRecord(node) && keepsFace(node, CUBE.half)) this._add(node, CUBE, node.getWorldMatrix())
    }
    this.owners.length = this.count
  }

  /** Take one box. One without a surface, such as that of a mesh with a scale of 0, casts nothing. */
  _add(owner, { middle, half }, m) {
    if (!middle || !half || !readLiveMatrix16(m, this._addMatrix)) return
    const mat = this._addMatrix
    if (!hasSurface(mat, half)) return
    const at = this.count * STRIDE
    if (at + STRIDE > this._data.length) {
      const grown = new Float64Array(this._data.length * 2)
      grown.set(this._data)
      this._data = grown
    }
    const data = this._data
    let longest = 0
    for (let i = 0; i < 3; i++) {
      const center = mat[i] * middle[0] + mat[4 + i] * middle[1] + mat[8 + i] * middle[2] + mat[12 + i]
      if (!Number.isFinite(center)) return
      data[at + i] = center
    }
    for (let k = 0; k < 3; k++) {
      const x = mat[k * 4] * half[k]
      const y = mat[k * 4 + 1] * half[k]
      const z = mat[k * 4 + 2] * half[k]
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return
      data[at + 3 + k * 3] = x
      data[at + 4 + k * 3] = y
      data[at + 5 + k * 3] = z
      longest = Math.max(longest, x * x + y * y + z * z)
    }
    const longestLen = 2 * Math.sqrt(longest)
    if (!Number.isFinite(longestLen)) return
    data[at + LONGEST] = longestLen
    let farthest = 0
    for (let i = 0; i < 3; i++) {
      farthest = Math.max(farthest, Math.abs(data[at + i]) + Math.abs(data[at + 3 + i]) + Math.abs(data[at + 6 + i]) + Math.abs(data[at + 9 + i]))
    }
    if (!Number.isFinite(farthest)) return
    data[at + FARTHEST] = farthest
    setOwnArraySlot(this.owners, this.count++, owner)
  }

  /** The middle of a box along a direction. */
  along(index, x, y, z) {
    const at = index * STRIDE
    return this._data[at] * x + this._data[at + 1] * y + this._data[at + 2] * z
  }

  /** How far a box reaches from its middle along a direction. */
  reach(index, x, y, z) {
    const data = this._data
    const at = index * STRIDE
    return Math.abs(data[at + 3] * x + data[at + 4] * y + data[at + 5] * z) +
      Math.abs(data[at + 6] * x + data[at + 7] * y + data[at + 8] * z) +
      Math.abs(data[at + 9] * x + data[at + 10] * y + data[at + 11] * z)
  }

  /**
   * Whether box b lies on the light's side of a face of box a that faces the light.
   * Then no ray from b to the light meets a, so a cannot shadow b.
   * @param {number} a
   * @param {number} b
   * @param {number[]} toLight - Unit vector
   * @param {number} touching - How far the two may overlap, as a share of their largest coordinate
   */
  clears(a, b, toLight, touching) {
    const data = this._data
    const lightVec = readLiveVec3(toLight)
    if (!lightVec) return false
    const lx = lightVec[0]
    const ly = lightVec[1]
    const lz = lightVec[2]
    const allowed = touching * Math.max(data[a * STRIDE + FARTHEST], data[b * STRIDE + FARTHEST])
    for (let k = 0; k < 3; k++) {
      const u = a * STRIDE + 3 + (k + 1) % 3 * 3
      const v = a * STRIDE + 3 + (k + 2) % 3 * 3
      let x = data[u + 1] * data[v + 2] - data[u + 2] * data[v + 1]
      let y = data[u + 2] * data[v] - data[u] * data[v + 2]
      let z = data[u] * data[v + 1] - data[u + 1] * data[v]
      let length = Math.sqrt(x * x + y * y + z * z)
      if (!(length > 0)) continue
      const facing = (x * lx + y * ly + z * lz) / length
      if (Math.abs(facing) < EDGE_ON) continue
      if (facing < 0) length = -length
      x /= length
      y /= length
      z /= length
      const face = this.along(a, x, y, z)
      const thick = this.reach(a, x, y, z)
      const middle = this.along(b, x, y, z)
      const deep = this.reach(b, x, y, z)
      if (middle - deep >= face + thick - allowed) return true
    }
    return false
  }

  /** The longest flat meshes, from the longest on. Equal ones keep the scene's order. */
  _findLargest() {
    const largest = this._largest
    largest.length = 0
    for (let i = 0; i < this.count; i++) {
      if (!isFlat(this.owners[i])) continue
      const length = this._length(i)
      let place = largest.length
      if (place < MOST_ASIDE) setOwnArraySlot(largest, place, i)
      else if (length > this._length(largest[place - 1])) place--
      else continue
      for (; place > 0 && this._length(largest[place - 1]) < length; place--) largest[place] = largest[place - 1]
      largest[place] = i
    }
    while (largest.length > 0 && this._length(largest[largest.length - 1]) < LARGE * this._length(largest[0])) largest.length--
    return largest
  }

  /** The longest side of a box. */
  _length(index) {
    return this._data[index * STRIDE + LONGEST]
  }

  /** The largest coordinate of any corner. */
  farthest() {
    let farthest = 0
    for (let i = 0; i < this.count; i++) farthest = Math.max(farthest, this._data[i * STRIDE + FARTHEST])
    return farthest
  }

  /**
   * Set aside large flat meshes that shadow none of each other.
   *
   * The square need not hold them. A point of theirs outside it is lit: the other
   * ones set aside do not shadow it, it does not shadow itself, and every other mesh
   * lies inside the square with all that it shadows.
   * @param {number[]} toLight - Unit vector
   * @param {number[]} aside - Takes the indices of the boxes
   */
  setAside(toLight, aside) {
    aside.length = 0
    const lightVec = readLiveVec3(toLight)
    if (!lightVec) return
    const largest = this._findLargest()
    for (let i = 0; i < largest.length; i++) {
      let clear = true
      for (let k = 0; k < aside.length && clear; k++) {
        clear = this.clears(aside[k], largest[i], lightVec, TOUCHING) && this.clears(largest[i], aside[k], lightVec, TOUCHING)
      }
      if (clear) setOwnArraySlot(aside, aside.length, largest[i])
    }
  }

  /** Whether a mesh that was set aside shadows nothing at all. Then the map need not draw it. */
  isIdle(index, toLight) {
    const owner = this.owners[index]
    if (owner && Object.hasOwn(owner, 'instances') && Array.isArray(owner.instances)) return false
    const lightVec = readLiveVec3(toLight)
    if (!lightVec) return false
    for (let i = 0; i < this.count; i++) {
      if (i !== index && !this.clears(index, i, lightVec, 0)) return false
    }
    return true
  }
}

/** The view from a light into its shadow map. Everything here is rewritten for each frame. */
export class ShadowView {
  constructor() {
    /** The map's axes in the world: its two sides, and the way that the light goes. */
    this.right = [1, 0, 0]
    this.up = [0, 0, -1]
    this.forward = [0, -1, 0]
    /** The middle of the square along its sides, and where the depth range begins. */
    this.middle = [0, 0]
    this.near = 0
    /** Half the side of the square, and the depth range, in world units. */
    this.half = 1
    this.range = 1
    /** How far rounding can move a place off its surface, in world units. */
    this.rounding = 0
    /**
     * What a comparison takes for the side of a texel. It is never less than that side, and it
     * follows the scene evenly. So a step of the grid does not change what a surface close
     * before another one shadows.
     */
    this.widest = 0
    /** The boxes that the square leaves out. */
    this.aside = []
    /** The meshes that the map does not draw. */
    this.idle = new Set()
    this._toLight = [0, 1, 0]
  }

  /** The side of a texel in world units. */
  get texel() {
    return 2 * this.half / SHADOW_MAP_SIZE
  }

  /**
   * Look along a light. The axes turn evenly with it. Only around straight up, against
   * the pole, no axes can do that.
   * @param {ArrayLike<number>} direction - Unit vector, the way that the light goes
   */
  aim(direction) {
    const { right, up, forward, _toLight: toLight } = this
    const dir = readLiveVec3(direction)
    const dx = dir ? dir[0] : 0
    const dy = dir ? dir[1] : -1
    const dz = dir ? dir[2] : 0
    const x = -dx
    const y = -dy
    const z = -dz
    toLight[0] = x
    toLight[1] = y
    toLight[2] = z
    forward[0] = dx
    forward[1] = dy
    forward[2] = dz
    // The first axis is (1 - kx², -x, -kxz), with k = 1 / (1 + y). Written with the
    // light's heading, it keeps its digits next to the pole.
    const aside = Math.hypot(x, z)
    const headingX = aside > 0 ? x / aside : 0
    const headingZ = aside > 0 ? z / aside : 0
    right[0] = 1 - (1 - y) * headingX * headingX
    right[1] = -x
    right[2] = -(1 - y) * headingX * headingZ
    up[0] = right[1] * forward[2] - right[2] * forward[1]
    up[1] = right[2] * forward[0] - right[0] * forward[2]
    up[2] = right[0] * forward[1] - right[1] * forward[0]
  }

  /**
   * Fit the square to the boxes of a scene.
   * @param {ArrayLike<number>} direction - Unit vector, the way that the light goes
   * @param {CasterBoxes} boxes
   * @returns {boolean} False when no mesh can shadow another point of the scene
   */
  fit(direction, boxes) {
    this.aim(direction)
    const { right, up, forward, aside, idle } = this
    boxes.setAside(this._toLight, aside)
    SET_CLEAR.call(idle)
    if (aside.length === boxes.count) return false

    let left = Infinity
    let far = -Infinity
    let low = Infinity
    let high = -Infinity
    let first = Infinity
    let last = -Infinity
    for (let i = 0; i < boxes.count; i++) {
      let middle = boxes.along(i, forward[0], forward[1], forward[2])
      let reach = boxes.reach(i, forward[0], forward[1], forward[2])
      first = Math.min(first, middle - reach)
      last = Math.max(last, middle + reach)
      let skipped = false
      for (let k = 0; k < aside.length && !skipped; k++) skipped = aside[k] === i
      if (skipped) continue
      middle = boxes.along(i, right[0], right[1], right[2])
      reach = boxes.reach(i, right[0], right[1], right[2])
      left = Math.min(left, middle - reach)
      far = Math.max(far, middle + reach)
      middle = boxes.along(i, up[0], up[1], up[2])
      reach = boxes.reach(i, up[0], up[1], up[2])
      low = Math.min(low, middle - reach)
      high = Math.max(high, middle + reach)
    }
    // Rounding the size up keeps the grid still while a caster moves.
    const needed = Math.max(far - left, high - low, 1e-6) / 2 / (1 - 2 * FREE / SHADOW_MAP_SIZE)
    const farthest = boxes.farthest()
    const finest = FINEST * farthest * SHADOW_MAP_SIZE / 2
    this.rounding = ROUNDING * farthest
    this.half = 2 ** (Math.ceil(Math.log2(Math.max(needed, finest)) * SIZES) / SIZES)
    this.widest = Math.max(needed, finest) * 2 ** (1 / SIZES) * 2 / SHADOW_MAP_SIZE
    const texel = this.texel
    this.middle[0] = Math.round((left + far) / 2 / texel) * texel
    this.middle[1] = Math.round((low + high) / 2 / texel) * texel
    const spare = (last - first) * 0.01 + 4 * texel
    this.near = first - spare
    this.range = last - first + 2 * spare + BEHIND * texel

    for (let i = 0; i < aside.length; i++) {
      const index = aside[i]
      if (boxes.isIdle(index, this._toLight)) SET_ADD.call(idle, boxes.owners[index])
    }
    return true
  }
}
