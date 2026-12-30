// shaders/src/rendering/world-bodies.js
/**
 * The copy of a scene that the probes of gi() look at: a table of its meshes and copies in
 * closed form, and a tree of boxes over them. Both go to the shaders as textures.
 *
 * A body takes 6 texels: three rows of the matrix from the world to its own axes; its kind
 * and three measures; base colour and metallic; emission, below 0 for an area light, the
 * column of the mean of its texture, or -1, and how deep its triangles lie inside it at most.
 *
 * A node takes 2: its low corner and the node to go on with when a ray misses it; its high
 * corner and its body, or -1. The nodes stand in the order of a walk, so the node below
 * another one is the next. A shader walks the tree without a stack.
 */

import { mat4 } from '../scene/linalg.js'
import { meanSurfaceKey } from './gi-emitters.js'
import { composeWorldMatrix, DEFAULT_COLOR, instanceRecordAt, readBoundedScalar, readFiniteVec } from './mesh-instancing.js'
import { rayShapeOf } from './ray-shapes.js'

/** Most meshes and copies of a scene with world light. */
export const MAX_WORLD_BODIES = 4096
export const BODY_TEXELS = 6
export const BODIES_PER_ROW = 128
export const NODES_PER_ROW = 512
const BODY_VALUES = BODY_TEXELS * 4
const NODE_VALUES = 8
/** A body that is pressed flat gets this part of its longest side. */
const THIN = 1e-4
/** Two sides that span less than this part of the longest one squared lie on a line. */
const LINE = 1e-6
/** A body is flat when its thinnest side is at most this part of its longest. */
const FLAT = 1 / 8
/** A box reaches a little beyond its body, so that rounding loses no ray. */
const ROOM = 1 + 1e-5

const own = (object, name) => (Object.hasOwn(object, name) ? object[name] : undefined)
const MAX_ARRAY_LENGTH = 0xffffffff

function safeArrayLength(value) {
  if (!Array.isArray(value)) return 0
  const length = value.length
  return Number.isSafeInteger(length) && length >= 0 && length <= MAX_ARRAY_LENGTH ? length : 0
}

const TYPED_ARRAY_PROTO = Object.getPrototypeOf(Uint8Array.prototype)
const TYPED_ARRAY_TAG = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, Symbol.toStringTag).get
const TYPED_ARRAY_LENGTH = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'length').get
const TYPED_ARRAY_AT = TYPED_ARRAY_PROTO.at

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
  if (!Array.isArray(m) || safeArrayLength(m) < 16) return false
  for (let i = 0; i < 16; i++) {
    if (!Object.hasOwn(m, i)) return false
    out[i] = m[i]
  }
  return true
}

/** Ten bits, with two free ones after each. */
function spread(bits) {
  let v = (bits | (bits << 16)) & 0x030000FF
  v = (v | (v << 8)) & 0x0300F00F
  v = (v | (v << 4)) & 0x030C30C3
  return (v | (v << 2)) & 0x09249249
}

/** The longest cross product of two of three vectors, as a unit vector in out. Returns its length. */
function widest(out, a, b, c) {
  let most = 0
  function consider(u, v) {
    const x = u[1] * v[2] - u[2] * v[1]
    const y = u[2] * v[0] - u[0] * v[2]
    const z = u[0] * v[1] - u[1] * v[0]
    const size = Math.hypot(x, y, z)
    if (!(size > most)) return
    most = size
    out[0] = x / size
    out[1] = y / size
    out[2] = z / size
  }
  consider(a, b)
  consider(b, c)
  consider(c, a)
  return most
}

/** The square of the length of a column. */
const square = (m, at) => m[at] * m[at] + m[at + 1] * m[at + 1] + m[at + 2] * m[at + 2]

/**
 * A flat mesh has no size along one axis. That axis only has to stand off its sheet, so it gets a
 * right angle to it.
 * @returns {boolean} Whether the other two span a surface
 */
function stand(m, half, axis) {
  const k = (axis + 1) % 3
  const l = (axis + 2) % 3
  const a = k * 4
  const b = l * 4
  const c = axis * 4
  const x = m[a + 1] * m[b + 2] - m[a + 2] * m[b + 1]
  const y = m[a + 2] * m[b] - m[a] * m[b + 2]
  const z = m[a] * m[b + 1] - m[a + 1] * m[b]
  const size = Math.sqrt(x * x + y * y + z * z)
  const longest = 4 * Math.max(square(m, a) * half[k] * half[k], square(m, b) * half[l] * half[l])
  const area = size * 4 * half[k] * half[l]
  if (!(area > 0 && area >= LINE * longest) || !Number.isFinite(area)) return false
  const long = Math.sqrt(longest) / size
  m[c] = x * long
  m[c + 1] = y * long
  m[c + 2] = z * long
  return true
}

/**
 * Give a body a thickness again when it is pressed to a sheet, by an axis of its own or by a
 * group above it. What counts are the sides of its box in the world. The matrix alone does not
 * tell: a small body can be a large mesh that is scaled down.
 * @param {ArrayLike<number>} m - Its matrix, written in place
 * @param {number[]} half - Half the sides of its box in its own axes
 * @returns {boolean} Whether the body has a surface
 */
function solid(m, half) {
  const flat = half[0] === 0 ? 0 : half[1] === 0 ? 1 : half[2] === 0 ? 2 : -1
  if (flat >= 0) return stand(m, half, flat)
  const whole = 8 * half[0] * half[1] * half[2]
  const volume = () => whole * Math.abs(m[0] * (m[5] * m[10] - m[6] * m[9]) + m[4] * (m[9] * m[2] - m[10] * m[1]) + m[8] * (m[1] * m[6] - m[2] * m[5]))
  const longest = 2 * Math.sqrt(Math.max(square(m, 0) * half[0] * half[0], square(m, 4) * half[1] * half[1], square(m, 8) * half[2] * half[2]))
  if (!(longest > 0) || !Number.isFinite(longest)) return false
  // Nearly every body ends here.
  const cube = longest ** 3
  if (volume() >= THIN * cube) return true
  const col = (k) => {
    const scale = 2 * half[k] / longest
    return [m[k * 4] * scale, m[k * 4 + 1] * scale, m[k * 4 + 2] * scale]
  }
  const a = col(0)
  const b = col(1)
  const c = col(2)
  const lost = [0, 0, 0]
  const area = widest(lost, a, b, c)
  // What is left is a line.
  if (!(area >= LINE)) return false
  if (volume() >= THIN * cube * area) return true
  // The way in the body's own box that the transform makes (almost) nothing of.
  const from = [0, 0, 0]
  widest(from, [a[0], b[0], c[0]], [a[1], b[1], c[1]], [a[2], b[2], c[2]])
  for (let s = 0; s < 2; s++) {
    const side = s === 0 ? 1 : -2
    // The first try can meet what little thickness there is from the other side.
    for (let k = 0; k < 3; k++) for (let r = 0; r < 3; r++) m[k * 4 + r] += side * THIN * longest * lost[r] * from[k] / (2 * half[k])
    if (volume() >= THIN * cube * area / 2) return true
  }
  return false
}

function checkTexture(data, length) {
  for (let i = 0; i < length; i++) {
    if (!Number.isFinite(data[i])) throw new RangeError('World light data must fit a finite float texture')
  }
}

/** Whether two stretches of numbers differ, and copies the first over the second. */
function take(from, to, length) {
  let differs = false
  for (let i = 0; i < length; i++) {
    if (Object.is(from[i], to[i])) continue
    to[i] = from[i]
    differs = true
  }
  return differs
}

function bodyColor(value, nodeId, indexPath) {
  // Validate the same RGB values that will be written into the table.
  if (Array.isArray(value) && value.length === 3) {
    value = [own(value, 0), own(value, 1), own(value, 2)]
  }
  return readFiniteVec(value, 3, DEFAULT_COLOR, 'baseColor', nodeId, indexPath)
}

function materialDefaults(material) {
  const fields = Object.create(null)
  function read(key) {
    if (!Object.hasOwn(fields, key)) {
      const value = own(material, key)
      fields[key] = key === 'baseColor' ? bodyColor(value) : value
    }
    return fields[key]
  }
  return {
    albedoSurface: own(material, 'albedoSurface'),
    previousFrame: own(material, 'previousFrame'),
    read
  }
}

export class WorldBodies {
  constructor() {
    /** Meshes and copies of the scene that have a closed form. */
    this.count = 0
    /** Nodes of the tree. 0 when nothing has a surface. */
    this.nodeCount = 0
    /** The box of each body: low corner, high corner. Low is above high for one without a surface. */
    this.boxes = new Float64Array(0)
    /** The longest side of each body that is flat, and 0 for the others. */
    this.flats = new Float64Array(0)
    this.table = new Float32Array(0)
    this.nodes = new Float32Array(0)
    /** Whether the last collect() changed the table or the tree. */
    this.changed = false
    this._table = new Float32Array(0)
    this._nodes = new Float32Array(0)
    this._keys = new Float64Array(0)
    this._shape = { kind: 0, measures: [0, 0, 0], half: [0, 0, 0], depth: 0, upright: false }
    this._baseWorld = mat4.create()
    this._world = mat4.create()
    this._inverse = mat4.create()
  }

  /** Rows of the textures of the table and of the tree. */
  get rows() {
    return Math.max(1, Math.ceil(this.count / BODIES_PER_ROW))
  }

  get nodeRows() {
    return Math.max(1, Math.ceil(this.nodeCount / NODES_PER_ROW))
  }

  /**
   * Take the bodies of a frame, in scene order and copies in index order.
   * @param {object[]} meshNodes
   * @param {((node: object) => object)|null} materialOf - The resolved material of a mesh.
   *   Without it only the boxes are taken.
   * @param {{has: Function, copies: Function}|null} emitters - The area lights
   * @param {(surface: string) => number} meanOf - The column of the mean of a surface
   */
  collect(meshNodes, materialOf = null, emitters = null, meanOf = null) {
    const before = this.count
    this.count = 0
    if (Array.isArray(meshNodes)) {
      const meshCount = safeArrayLength(meshNodes)
      for (let i = 0; i < meshCount; i++) {
        const node = own(meshNodes, i)
        if (!node || typeof node !== 'object' || Array.isArray(node)) continue
        if (own(node, 'deform') || !rayShapeOf(own(node, 'meshType'), own(node, 'meshParams'), this._shape)) continue
        const source = materialOf && materialOf(node)
        const material = source && materialDefaults(source)
        const baseSurface = material && meanSurfaceKey(material)
        const mean = baseSurface ? meanOf(baseSurface) : -1
        const matrix = node.getWorldMatrix()
        if (!readLiveMatrix16(matrix, this._baseWorld)) continue
        const instances = own(node, 'instances')
        if (!Array.isArray(instances)) {
          mat4.copy(this._world, this._baseWorld)
          this._add(material, null, mean, emitters !== null && emitters.has(node))
          continue
        }
        const instanceCount = safeArrayLength(instances)
        const nodeId = own(node, 'id')
        const lights = emitters !== null ? emitters.copies(node) : undefined
        for (let k = 0; k < instanceCount; k++) {
          const record = instanceRecordAt(instances, k, nodeId)
          const indexPath = own(record, 'indexPath') ?? [k]
          composeWorldMatrix(this._world, this._baseWorld, record, nodeId, indexPath)
          const surface = material && meanSurfaceKey(material, record)
          this._add(material, record, surface === baseSurface ? mean : surface ? meanOf(surface) : -1,
            Boolean(lights && own(lights, k)), nodeId, indexPath)
        }
      }
    }
    if (!materialOf) return this
    const nodes = this.nodeCount
    this._plant()
    checkTexture(this._table, this.count * BODY_VALUES)
    checkTexture(this._nodes, this.nodeCount * NODE_VALUES)
    const table = take(this._table, this.table, this.count * BODY_VALUES)
    const tree = take(this._nodes, this.nodes, this.nodeCount * NODE_VALUES)
    this.changed = table || tree || before !== this.count || nodes !== this.nodeCount
    return this
  }

  _add(material, record, mean, areaLight, nodeId, indexPath) {
    if (this.count === MAX_WORLD_BODIES) {
      const error = new RangeError(`gi() with world light takes at most ${MAX_WORLD_BODIES} meshes and copies`)
      error.code = 'ERR_SCENE_WORLD_LIMIT'
      throw error
    }
    if ((this.count + 1) * 6 > this.boxes.length) this._grow()
    const { kind, measures, half, depth, upright } = this._shape
    const m = this._world
    const index = this.count++
    const box = index * 6
    const at = index * BODY_VALUES
    const table = this._table
    if (!solid(m, half) || !mat4.invert(this._inverse, m)) {
      // It keeps its place, so that no other body moves to it.
      this.boxes.fill(Infinity, box, box + 3)
      this.boxes.fill(-Infinity, box + 3, box + 6)
      this.flats[index] = 0
      table.fill(0, at, at + BODY_VALUES)
      return
    }
    const inverse = this._inverse
    for (let row = 0; row < 3; row++) {
      for (let column = 0; column < 4; column++) table[at + row * 4 + column] = inverse[column * 4 + row]
    }
    table[at + 12] = kind
    for (let k = 0; k < 3; k++) table[at + 13 + k] = measures[k]
    if (material) {
      const override = record && own(record, 'baseColor')
      const color = override == null ? material.read('baseColor') : bodyColor(override, nodeId, indexPath)
      for (let k = 0; k < 3; k++) table[at + 16 + k] = color[k]
      const metallic = record && own(record, 'metallic')
      table[at + 19] = metallic == null ? material.read('metallic') ?? 0
        : readBoundedScalar(metallic, 0, 0, 1, 'metallic', nodeId, indexPath)
      const glow = record && own(record, 'emission')
      const emission = glow == null ? material.read('emission') ?? 0
        : readBoundedScalar(glow, 0, 0, Infinity, 'emission', nodeId, indexPath)
      table[at + 20] = areaLight ? -emission : emission
      table[at + 21] = mean
    }
    let longest = 0
    let thinnest = Infinity
    let stretch = 0
    for (let k = 0; k < 3; k++) {
      const axis = Math.hypot(m[k * 4], m[k * 4 + 1], m[k * 4 + 2])
      if (!upright || k !== 1) stretch = Math.max(stretch, axis)
      const side = 2 * half[k] * axis
      longest = Math.max(longest, side)
      thinnest = Math.min(thinnest, side)
      const reach = (Math.abs(m[k]) * half[0] + Math.abs(m[4 + k]) * half[1] + Math.abs(m[8 + k]) * half[2]) * ROOM
      // Rounding in the shader grows with the distance from the origin.
      const room = reach + Math.abs(m[12 + k]) * 2 ** -22
      this.boxes[box + k] = m[12 + k] - room
      this.boxes[box + 3 + k] = m[12 + k] + room
    }
    table[at + 22] = depth * stretch
    this.flats[index] = thinnest <= longest * FLAT ? longest : 0
  }

  _grow() {
    const size = Math.min(MAX_WORLD_BODIES, Math.max(64, this.boxes.length / 6 * 2))
    const grown = (from, Type, length) => {
      const to = new Type(length)
      to.set(from)
      return to
    }
    const rows = Math.ceil(size / BODIES_PER_ROW)
    const nodeRows = Math.ceil(2 * size / NODES_PER_ROW)
    this.boxes = grown(this.boxes, Float64Array, size * 6)
    this.flats = grown(this.flats, Float64Array, size)
    this._keys = new Float64Array(size)
    const tableLength = rows * BODIES_PER_ROW * BODY_VALUES
    this.table = grown(this.table, Float32Array, tableLength)
    this._table = grown(this._table, Float32Array, tableLength)
    const nodeLength = nodeRows * NODES_PER_ROW * NODE_VALUES
    this.nodes = grown(this.nodes, Float32Array, nodeLength)
    this._nodes = grown(this._nodes, Float32Array, nodeLength)
  }

  /** Sort the bodies along a curve that fills their box, and halve that order again and again. */
  _plant() {
    const { boxes } = this
    this.nodeCount = 0
    const low = [Infinity, Infinity, Infinity]
    let side = 0
    for (let k = 0; k < 3; k++) {
      let high = -Infinity
      for (let i = 0; i < this.count; i++) {
        if (boxes[i * 6] > boxes[i * 6 + 3]) continue
        const middle = (boxes[i * 6 + k] + boxes[i * 6 + 3 + k]) / 2
        low[k] = Math.min(low[k], middle)
        high = Math.max(high, middle)
      }
      side = Math.max(side, high - low[k])
    }
    const cell = side > 0 ? 1023 / side : 0
    let bodies = 0
    for (let i = 0; i < this.count; i++) {
      if (boxes[i * 6] > boxes[i * 6 + 3]) continue
      let key = 0
      for (let k = 0; k < 3; k++) {
        key |= spread(Math.floor(((boxes[i * 6 + k] + boxes[i * 6 + 3 + k]) / 2 - low[k]) * cell)) << k
      }
      this._keys[bodies++] = key * MAX_WORLD_BODIES + i
    }
    if (bodies === 0) return
    this._keys.subarray(0, bodies).sort()
    this._branch(0, bodies)
  }

  /** Write the node of a stretch of the order, and all below it. Returns where it stands. */
  _branch(from, to) {
    const nodes = this._nodes
    const at = this.nodeCount++ * NODE_VALUES
    if (to - from === 1) {
      const body = this._keys[from] % MAX_WORLD_BODIES
      for (let k = 0; k < 3; k++) {
        nodes[at + k] = this.boxes[body * 6 + k]
        nodes[at + 4 + k] = this.boxes[body * 6 + 3 + k]
      }
      nodes[at + 7] = body
    } else {
      const middle = (from + to) >> 1
      const a = this._branch(from, middle)
      const b = this._branch(middle, to)
      for (let k = 0; k < 3; k++) {
        nodes[at + k] = Math.min(nodes[a + k], nodes[b + k])
        nodes[at + 4 + k] = Math.max(nodes[a + 4 + k], nodes[b + 4 + k])
      }
      nodes[at + 7] = -1
    }
    nodes[at + 3] = this.nodeCount
    return at
  }

  clear() {
    this.count = 0
    this.nodeCount = 0
    // The next scene is a new one, also when it equals this one.
    this.table.fill(NaN)
  }
}
