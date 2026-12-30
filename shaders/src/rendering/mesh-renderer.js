// shaders/src/rendering/mesh-renderer.js
import { createMeshGeometry, isTwoSidedMesh } from '../geometry/primitives.js'
import { meshTextureSize, packLoadedMesh } from '../geometry/geometry.js'
import { mat4, numericViewLength } from '../scene/linalg.js'
import {
  DEFAULT_COLOR,
  DEFAULT_INSTANCE_TEXTURE_ID,
  DEFAULT_UV_OFFSET,
  DEFAULT_UV_SCALE,
  INSTANCED_MESH_PROGRAM,
  determinant3x3,
  faceBillboard,
  flipCullMode,
  instancedDraws,
  normalizeCullMode,
  planInstancedBatches,
  surfaceBindingKey
} from './mesh-instancing.js'

const MAP_GET = Map.prototype.get
const MAP_SET = Map.prototype.set
const MAP_HAS = Map.prototype.has
const MAP_DELETE = Map.prototype.delete
const MAP_CLEAR = Map.prototype.clear
const SET_ADD = Set.prototype.add
const SET_HAS = Set.prototype.has
const SET_SIZE = Object.getOwnPropertyDescriptor(Set.prototype, 'size').get
const MAP_FOR_EACH = Map.prototype.forEach
const WEAK_MAP_GET = WeakMap.prototype.get
const WEAK_MAP_SET = WeakMap.prototype.set
const WEAK_SET_ADD = WeakSet.prototype.add
const WEAK_SET_DELETE = WeakSet.prototype.delete
const WEAK_SET_HAS = WeakSet.prototype.has
const ARRAY_SORT = Array.prototype.sort
const MAX_ARRAY_LENGTH = 0xffffffff
const MAX_PROTO_DEPTH = 64
const TypedArrayProto = Object.getPrototypeOf(Int8Array.prototype)
const typedArrayAt = TypedArrayProto.at

function isObjectPrototype(proto) {
  if (proto === Object.prototype) return true
  if (proto === null || typeof proto !== 'object') return false
  let parent
  try {
    parent = Object.getPrototypeOf(proto)
  } catch {
    return false
  }
  return parent === null &&
    Object.hasOwn(proto, 'constructor') &&
    Object.hasOwn(proto, 'hasOwnProperty') &&
    Object.hasOwn(proto, 'toString')
}

function readObjectProperty(target, key) {
  if (target === null || (typeof target !== 'object' && typeof target !== 'function') || Array.isArray(target)) {
    return undefined
  }
  let current = target
  let depth = 0
  const seen = new Set()
  while (current !== null && !isObjectPrototype(current) && depth < MAX_PROTO_DEPTH && !SET_HAS.call(seen, current)) {
    SET_ADD.call(seen, current)
    if (Object.hasOwn(current, key)) return target[key]
    try {
      current = Object.getPrototypeOf(current)
    } catch {
      return undefined
    }
    depth += 1
  }
  return undefined
}

function safeArrayLength(value) {
  if (!Array.isArray(value)) return 0
  const length = value.length
  return Number.isSafeInteger(length) && length >= 0 && length <= MAX_ARRAY_LENGTH ? length : 0
}

function defineOwnArraySlot(arr, index, item) {
  Object.defineProperty(arr, index, {
    __proto__: null,
    value: item,
    writable: true,
    enumerable: true,
    configurable: true
  })
}

function appendOwnArrayItem(arr, item) {
  defineOwnArraySlot(arr, arr.length, item)
}

function joinParts(parts, separator) {
  let result = ''
  for (let i = 0; i < parts.length; i++) {
    if (i > 0) result += separator
    result += parts[i]
  }
  return result
}

function copyMatrix16(out, src) {
  if (Array.isArray(src)) {
    for (let i = 0; i < 16; i++) {
      out[i] = Object.hasOwn(src, i) ? src[i] : 0
    }
    return out
  }
  if (numericViewLength(src) >= 16) {
    for (let i = 0; i < 16; i++) {
      out[i] = typedArrayAt.call(src, i)
    }
    return out
  }
  return mat4.copy(out, src)
}

// Instanced passes are reused by draw index, which can change between frames.
function setDeformation(pass, deform) {
  const safeDeform = deform && typeof deform === 'object' && !Array.isArray(deform) ? deform : undefined
  const prevDeform = ownProp(pass, 'deform')
  if (prevDeform === safeDeform) return
  const { uniforms, inputs } = pass
  if (prevDeform) {
    delete uniforms.u_deformStrength
    delete uniforms.u_deformFrequency
    delete uniforms.u_deformPhase
    delete inputs.u_deformHeight
    delete pass.deform
  }
  if (!safeDeform) return
  pass.deform = safeDeform
  uniforms.u_deformStrength = ownProp(safeDeform, 'strength')
  const frequency = ownProp(safeDeform, 'frequency')
  if (frequency !== undefined) uniforms.u_deformFrequency = frequency
  const phase = ownProp(safeDeform, 'phase')
  if (phase !== undefined) uniforms.u_deformPhase = phase
  const heightMap = ownProp(safeDeform, 'heightMap')
  if (heightMap) inputs.u_deformHeight = `global_${heightMap}`
}

/**
 * Shared stand-ins for "this node has no material" / "no pbr block".
 *
 * `mat.pbr || {}` and `materials[id] || {}` each minted a fresh object per node
 * per frame on the no-material path. They are only ever read, and freezing them
 * makes that a guarantee rather than a convention.
 */
const EMPTY_MATERIAL = Object.freeze({})
const EMPTY_PBR = Object.freeze({})
const EMPTY_MESH_PARAMS = Object.freeze({})

const DEFAULT_CLIP_PLANE = Object.freeze([0, 0, 0, 0])
const NO_PLANE_EDGES = Object.freeze([0, 0, 0, 0])
const DEFAULT_OUTPUTS = Object.freeze({
  color0: 'scene_gbuf_albedo_metallic',
  color1: 'scene_gbuf_normal_roughness',
  color2: 'scene_gbuf_position_emission',
  color3: 'scene_gbuf_depth'
})

/**
 * Pass id shared by every pass that fills the main scene G-buffer — mesh and
 * volume alike.
 *
 * It is not cosmetic. The WebGL2 backend keys its MRT framebuffer cache on
 * `mrt_${pass.id}_${outputIds.join('_')}`, and the depth renderbuffer hangs off
 * the framebuffer. Two passes writing the same four colour targets under
 * DIFFERENT ids therefore get two framebuffers with two independent depth
 * buffers: colour accumulates, depth does not, and the second pass tests
 * against a depth buffer the first never wrote (and, at clear:false, never
 * cleared either). WebGPU does not have this failure mode — it keys its depth
 * texture by size alone — so the two backends silently disagree.
 *
 * Sharing the id puts both renderers on one framebuffer and one depth buffer,
 * which is what "the volume composites against the mesh for free" depends on.
 * Pass variants that genuinely want their own depth — the planar reflection,
 * each probe face — pass their own passId, as they always have.
 */
export const SCENE_GBUFFER_PASS_ID = 'scene_gbuf_pass'

/** Nodes already reported as having a singular world transform. */
const SINGULAR_WARNED = new WeakSet()

// Clipping a sloping edge to a tile creates new endpoints. Rounding those
// endpoints can move the edge across sample centers far from the tile seam.
// Apply the same edge rule to the full view and every tile, including
// uncut planes. Hardware tie-breaking varies across rasterizers.
function setPlaneCoverage(state, camera, width, height, enabled, meshType, meshParams, deform) {
  const u = state.uniforms
  u.u_planeEdges = NO_PLANE_EDGES
  u.u_planeBounds = NO_PLANE_EDGES
  if (!enabled || deform) return
  const tile = ownProp(camera, 'tile')
  const projection = ownProp(camera, 'projection')
  if (projection !== 'orthographic' || meshType !== 'plane' || isTwoSidedMesh({ meshType, meshParams })) return

  const fullWidth = ownProp(tile, 'fullWidth') ?? width
  const fullHeight = ownProp(tile, 'fullHeight') ?? height
  const tileX = ownProp(tile, 'x') ?? 0
  const tileY = ownProp(tile, 'y') ?? 0
  const orthoHeight = ownProp(camera, 'orthoHeight')
  if (typeof fullWidth !== 'number' || !Number.isFinite(fullWidth) || fullWidth <= 0 ||
      typeof fullHeight !== 'number' || !Number.isFinite(fullHeight) || fullHeight <= 0 ||
      typeof tileX !== 'number' || !Number.isFinite(tileX) ||
      typeof tileY !== 'number' || !Number.isFinite(tileY) ||
      typeof orthoHeight !== 'number' || !Number.isFinite(orthoHeight) || orthoHeight <= 0) {
    return
  }

  const plane = state.plane ??= {
    matrix: mat4.create(), scale: [0, 0], offset: [0, 0],
    edges: [0, 0, 0, 0], bounds: [0, 0, 0, 0]
  }
  const m = mat4.multiply(plane.matrix, u.u_viewMatrix, u.u_modelMatrix)
  const pixels = fullHeight / orthoHeight
  const halfX = (ownProp(meshParams, 'width') ?? 1) * pixels * 0.5
  const halfZ = (ownProp(meshParams, 'height') ?? 1) * pixels * 0.5
  // Use the same subpixel grid before subtracting any tile offset.
  const ax = subpixel(m[0] * halfX), ay = subpixel(m[1] * halfX)
  const bx = subpixel(m[8] * halfZ), by = subpixel(m[9] * halfZ)
  const area = Math.abs(ax * by - ay * bx)
  if (!(area > 0) || !Number.isFinite(area)) return
  const cx = subpixel(m[12] * pixels + fullWidth * 0.5) - tileX
  const cy = subpixel(m[13] * pixels + fullHeight * 0.5) - tileY
  const rx = Math.abs(ax) + Math.abs(bx), ry = Math.abs(ay) + Math.abs(by)
  if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(rx) || !Number.isFinite(ry) ||
      cx + rx <= 0 || cx - rx >= width || cy + ry <= 0 || cy - ry >= height) return

  // Orient each normal toward the right (up for horizontal edges in
  // the G-buffer's bottom-left pixel coordinates).
  // A half-open interval then assigns a shared edge to just one plane.
  const a = ay < 0 || (ay === 0 && ax > 0) ? -1 : 1
  const b = by < 0 || (by === 0 && bx > 0) ? -1 : 1
  plane.edges[0] = a * ay
  plane.edges[1] = -a * ax
  plane.edges[2] = b * by
  plane.edges[3] = -b * bx
  plane.bounds[0] = cx
  plane.bounds[1] = cy
  plane.bounds[2] = area
  u.u_planeEdges = plane.edges
  u.u_planeBounds = plane.bounds

  // Extend each edge by half a pixel in its normal direction. Extrapolate
  // the UVs with the geometry to preserve the original material mapping.
  const sx = 1 + 0.5 * Math.hypot(bx, by) / area
  const sz = 1 + 0.5 * Math.hypot(ax, ay) / area
  copyMatrix16(m, u.u_modelMatrix)
  for (let i = 0; i < 3; i++) {
    m[i] *= sx
    m[8 + i] *= sz
  }
  plane.scale[0] = u.u_uvScale[0] * sx
  plane.scale[1] = u.u_uvScale[1] * sz
  for (let i = 0; i < 2; i++) {
    plane.offset[i] = u.u_uvOffset[i] + 0.5 * (u.u_uvScale[i] - plane.scale[i])
  }
  u.u_modelMatrix = m
  u.u_uvScale = plane.scale
  u.u_uvOffset = plane.offset
}

function subpixel(value) {
  return Math.round(value * 256) / 256
}

export function formatDiagnosticText(value) {
  if (typeof value === 'string') return value
  if (typeof value === 'symbol') return value.toString()
  try {
    return String(value)
  } catch {
    try {
      return Object.prototype.toString.call(value)
    } catch {
      return '[Unformattable]'
    }
  }
}

function ownProp(obj, key) {
  return obj && typeof obj === 'object' && !Array.isArray(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

/**
 * Invert `modelMatrix` into `out`, falling back to identity when it is singular.
 *
 * `invert` returns null on a singular matrix and leaves `out`
 * UNTOUCHED. Because these output buffers are reused across frames, an
 * unchecked call does not fail loudly: frame 1 keeps whatever `mat4.create()`
 * left, and every frame after it keeps the PREVIOUS frame's inverse. For a
 * volume that inverse IS the ray transform, so the node quietly renders from a
 * stale camera-relative pose. A degenerate scale — any axis at 0, e.g. a mesh
 * flattened to a card — is the way this is normally reached.
 *
 * Identity is the honest fallback: it draws the untransformed body rather than
 * a lie. The warning is once per node because this sits on the per-frame path.
 * @param {Float32Array} out - Destination matrix, written in every case
 * @param {Float32Array} modelMatrix - World matrix to invert
 * @param {object} node - Node being drawn, for the diagnostic
 * @param {string} kind - 'volume' or 'mesh', for the diagnostic
 * @returns {boolean} Whether the inverse was well-defined
 */
export function invertOrIdentity(out, modelMatrix, node, kind) {
  if (mat4.invert(out, modelMatrix)) return true
  mat4.identity(out)
  const hasNodeObj = node !== null && typeof node === 'object' && !Array.isArray(node)
  if (!hasNodeObj || !WEAK_SET_HAS.call(SINGULAR_WARNED, node)) {
    if (hasNodeObj) WEAK_SET_ADD.call(SINGULAR_WARNED, node)
    const rawScale = hasNodeObj ? ownProp(node, '_scale') : null
    let scale = 'unknown'
    if (Array.isArray(rawScale)) {
      const scaleLen = safeArrayLength(rawScale)
      const parts = []
      for (let i = 0; i < scaleLen; i++) {
        appendOwnArrayItem(parts, Object.hasOwn(rawScale, i) ? formatDiagnosticText(rawScale[i]) : '')
      }
      scale = joinParts(parts, ', ')
    }
    const rawId = hasNodeObj && Object.hasOwn(node, 'id') ? node.id : undefined
    const id = rawId !== undefined ? formatDiagnosticText(rawId) : 'unknown'
    const kindText = formatDiagnosticText(kind)
    console.warn(
      `Scene ${kindText} '${id}' has a singular world transform (scale [${scale}]) ` +
      'and cannot be inverted; falling back to an identity transform. ' +
      'A scale with a zero axis is the usual cause.'
    )
  }
  return false
}

function serializeMeshParams(value, seen = new WeakSet()) {
  if (typeof value === 'bigint') return `${value}n`
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? String(value)
  if (WEAK_SET_HAS.call(seen, value)) return '<Circular>'
  WEAK_SET_ADD.call(seen, value)
  try {
    if (Array.isArray(value)) {
      const length = safeArrayLength(value)
      const items = []
      for (let i = 0; i < length; i++) {
        appendOwnArrayItem(items, Object.hasOwn(value, i) ? serializeMeshParams(value[i], seen) : 'null')
      }
      return '[' + joinParts(items, ',') + ']'
    }
    const keys = Object.keys(value)
    const entries = []
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i]
      if (!Object.prototype.propertyIsEnumerable.call(value, k)) continue
      const prop = value[k]
      if (prop === undefined || typeof prop === 'function' || typeof prop === 'symbol') continue
      appendOwnArrayItem(entries, `${JSON.stringify(k)}:${serializeMeshParams(prop, seen)}`)
    }
    return '{' + joinParts(entries, ',') + '}'
  } finally {
    WEAK_SET_DELETE.call(seen, value)
  }
}

export function finiteVector(value, length, fallback) {
  if (!Array.isArray(value) || value.length !== length) return fallback
  for (let i = 0; i < length; i++) {
    if (!Object.hasOwn(value, i)) return fallback
  }
  const snapshot = []
  for (let i = 0; i < length; i++) {
    if (!Object.hasOwn(value, i)) return fallback
    const component = value[i]
    if (typeof component !== 'number' || !Number.isFinite(Math.fround(component))) return fallback
    appendOwnArrayItem(snapshot, component)
  }
  return snapshot
}

export function boundedNumber(value, fallback, min, max) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  const bounded = Math.min(max, Math.max(min, value))
  return Number.isFinite(Math.fround(bounded)) ? bounded : fallback
}

export function isFiniteClipPlane(value) {
  if (Array.isArray(value)) {
    if (value.length !== 4 ||
        !Object.hasOwn(value, 0) || !Object.hasOwn(value, 1) ||
        !Object.hasOwn(value, 2) || !Object.hasOwn(value, 3)) {
      return false
    }
    for (let i = 0; i < 4; i++) {
      if (!Object.hasOwn(value, i)) return false
      const component = value[i]
      if (typeof component !== 'number' || !Number.isFinite(Math.fround(component))) return false
    }
    return true
  }
  if (numericViewLength(value) !== 4) return false
  for (let i = 0; i < 4; i++) {
    let component
    try {
      component = typedArrayAt.call(value, i)
    } catch {
      return false
    }
    if (typeof component !== 'number' || !Number.isFinite(Math.fround(component))) return false
  }
  return true
}

/** The box around the vertices of a packed mesh: its middle and half its size. */
function vertexBounds({ positionData, vertexCount }) {
  const low = [Infinity, Infinity, Infinity]
  const high = [-Infinity, -Infinity, -Infinity]
  let hasFinite = false
  for (let at = 0; at < vertexCount * 4; at += 4) {
    const x = positionData[at]
    const y = positionData[at + 1]
    const z = positionData[at + 2]
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue
    hasFinite = true
    if (x < low[0]) low[0] = x
    if (x > high[0]) high[0] = x
    if (y < low[1]) low[1] = y
    if (y > high[1]) high[1] = y
    if (z < low[2]) low[2] = z
    if (z > high[2]) high[2] = z
  }
  if (!hasFinite) return { middle: [0, 0, 0], half: [0, 0, 0] }
  const middle = []
  const half = []
  for (let axis = 0; axis < 3; axis++) {
    appendOwnArrayItem(middle, (low[axis] + high[axis]) / 2)
    appendOwnArrayItem(half, (high[axis] - low[axis]) / 2)
  }
  return { middle, half }
}

function destroySafe(backend, id) {
  try {
    backend.destroyTexture(id)
  } catch {
    // Keep releasing the other textures even after a partial upload.
  }
}

function destroyMeshTextures(backend, meshId) {
  destroySafe(backend, `global_${meshId}_positions`)
  destroySafe(backend, `global_${meshId}_normals`)
  destroySafe(backend, `global_${meshId}_uvs`)
}

function modelFor(node, state, view, meshType, getWorldMatrix) {
  const world = Reflect.apply(getWorldMatrix, node, [])
  return meshType === 'billboard'
    ? faceBillboard(state.facing ??= mat4.create(), world, view)
    : world
}

function initializeStream(stream, id) {
  stream._instanceTextureId = id
  stream._instanceCapacity = 0
  stream._instanceBuffer = null
  stream._instanceTextureUploaded = false
  stream._instanceUploadPending = false
  stream._lastInstanceCount = 0
  return stream
}

export class MeshRenderer {
  constructor(backend) {
    this.backend = backend
    this._geometryCache = new Map()   // meshType + serialized params -> { texWidth, texHeight, vertexCount, meshId }
    this._geometryKeys = new WeakMap() // meshParams object -> serialized params string
    this._packed = new Map()          // geometry key -> { packed, bounds } that waits for its upload
    this._passStates = new Map()      // passId -> WeakMap<node, reusable pass state>
    this._instancedPassStates = new Map() // passId -> Array<reusable instanced pass state>
    this._variantStates = new Map()   // passId -> reusable { passes, viewMatrix, projMatrix }
    this._meshIdCounter = 0
    /** The plan of the frame's copies, which its views share. */
    this._framePlan = null
    initializeStream(this, DEFAULT_INSTANCE_TEXTURE_ID)
    this._forwardStream = null
    this.lastInstancingStats = null
  }

  /**
   * Release every geometry texture and any growable instance texture this
   * renderer uploaded.
   *
   * Three textures are uploaded per distinct geometry and the cache is never
   * evicted, so without this each recompile with different mesh params — say
   * editing mesh("sphere", segments: N) live — stranded another set for the
   * lifetime of the backend.
   */
  dispose() {
    if (this.backend) {
      MAP_FOR_EACH.call(this._geometryCache, handle => {
        destroyMeshTextures(this.backend, handle.meshId)
      })
      if (this._forwardStream?._instanceTextureUploaded) destroySafe(this.backend, this._forwardStream._instanceTextureId)
      if (this._instanceTextureUploaded) {
        destroySafe(this.backend, this._instanceTextureId)
      }
    }
    MAP_CLEAR.call(this._geometryCache)
    MAP_CLEAR.call(this._packed)
    this._framePlan = null
    MAP_CLEAR.call(this._passStates)
    MAP_CLEAR.call(this._instancedPassStates)
    MAP_CLEAR.call(this._variantStates)
    this._forwardStream = null
    this._instanceCapacity = 0
    this._instanceBuffer = null
    this._instanceTextureUploaded = false
    this._instanceUploadPending = false
    this._lastInstanceCount = 0
    this.lastInstancingStats = null
  }

  /**
   * Reusable per-VARIANT state: the returned pass list and the view and
   * projection matrices that variant draws through.
   *
   * The list used to be a fresh `[]` per call and the two matrices a fresh
   * mat4 each (`camera.getViewMatrix()` / `getProjectionMatrix()` allocated
   * one per call), so a frame with a main view, a mirrored view and a probe
   * face paid for all three several times over.
   *
   * The matrices are COPIES of the camera's, not the camera's own buffers.
   * A camera now rewrites one buffer per matrix on every call, and the six
   * probe faces share a single camera — pointing all six variants' uniforms at
   * it would leave every face carrying the last face's view. One buffer per
   * variant keeps each pass holding the matrix it was actually built with,
   * which is what an inspecting caller (and every test that reads a recorded
   * pass) has always seen.
   * @param {string} passId - Pass variant this state belongs to
   * @returns {{passes: object[], viewMatrix: Float32Array, projMatrix: Float32Array}}
   */
  _variantState(passId) {
    let state = MAP_GET.call(this._variantStates, passId)
    if (!state) {
      state = { passes: [], viewMatrix: mat4.create(), projMatrix: mat4.create() }
      MAP_SET.call(this._variantStates, passId, state)
    }
    return state
  }

  /**
   * Reusable per-node pass state for one pass variant.
   *
   * Keyed by pass id (main, planar, probe) and then weakly by node, so a
   * recompile that rebuilds the scene tree does not pin the old nodes. The
   * returned objects are rewritten in place each frame; only their identity is
   * stable.
   * @param {string} passId - Pass variant this state belongs to
   * @param {object} node - Mesh node the pass draws
   * @param {object} handle - Geometry handle carrying the mesh texture ids
   * @returns {object} Reusable { pass, uniforms, inputs, normalMatrix, baseColorRgba }
   */
  _passState(passId, node, handle) {
    let byNode = MAP_GET.call(this._passStates, passId)
    if (!byNode) {
      byNode = new WeakMap()
      MAP_SET.call(this._passStates, passId, byNode)
    }
    let state = WEAK_MAP_GET.call(byNode, node)
    // The geometry handle changes if mesh params change, and the texture names
    // are derived from it, so rebuild when it does.
    if (state && state.meshId === handle.meshId) return state

    const normalMatrix = mat4.create()
    const baseColorRgba = [0, 0, 0, 1]
    const inputs = {
      u_positions: `global_${handle.meshId}_positions`,
      u_normals: `global_${handle.meshId}_normals`,
      u_uvs: `global_${handle.meshId}_uvs`
    }
    const uniforms = {
      u_modelMatrix: null,
      u_viewMatrix: null,
      u_projectionMatrix: null,
      u_normalMatrix: normalMatrix,
      u_baseColor: baseColorRgba,
      u_uvScale: null,
      u_uvOffset: null,
      u_metallic: 0,
      u_roughness: 1,
      u_emissionStrength: 0,
      u_hasAlbedoTexture: 0,
      u_clipPlane: null,
      u_clipEnabled: 0,
      u_meshTexWidth: handle.texWidth
    }
    const pass = {
      // All mesh passes share one MRT FBO + depth buffer
      id: passId,
      program: 'scene_mesh_gbuf',
      drawMode: 'triangles',
      // Stated explicitly rather than left undefined: the backends disagree
      // on the default. WebGL2 enables CULL_FACE and culls back faces; the
      // WebGPU MRT pipeline sets none, rendering double-sided.
      cullMode: 'back',
      count: handle.vertexCount,
      inputs,
      outputs: null,
      drawBuffers: 4,
      clear: false,
      uniforms
    }
    state = { pass, uniforms, inputs, normalMatrix, baseColorRgba, meshId: handle.meshId }
    WEAK_MAP_SET.call(byNode, node, state)
    return state
  }

  _instancedPassState(passId, drawIndex) {
    let list = MAP_GET.call(this._instancedPassStates, passId)
    if (!list) {
      list = []
      MAP_SET.call(this._instancedPassStates, passId, list)
    }
    let state = Object.hasOwn(list, drawIndex) ? list[drawIndex] : undefined
    if (state) return state

    const inputs = {
      u_positions: null,
      u_normals: null,
      u_uvs: null,
      u_instanceData: this._instanceTextureId
    }
    const uniforms = {
      u_viewMatrix: null,
      u_projectionMatrix: null,
      u_meshTexWidth: 1,
      u_instanceOffset: 0,
      u_instancesPerRow: 16,
      u_hasAlbedoTexture: 0,
      u_clipPlane: DEFAULT_CLIP_PLANE,
      u_clipEnabled: 0
    }
    const pass = {
      id: passId,
      program: INSTANCED_MESH_PROGRAM,
      drawMode: 'triangles',
      cullMode: 'back',
      count: 0,
      instanceCount: 1,
      inputs,
      outputs: null,
      drawBuffers: 4,
      clear: false,
      uniforms
    }
    state = { pass, uniforms, inputs }
    defineOwnArraySlot(list, drawIndex, state)
    return state
  }

  _geometryKey(meshType, meshParams) {
    if (typeof meshType !== 'string') return null
    const params = meshParams && typeof meshParams === 'object' && !Array.isArray(meshParams) ? meshParams : EMPTY_MESH_PARAMS
    if (meshType === 'loaded') {
      const meshId = ownProp(params, 'meshId')
      const generation = ownProp(params, 'generation')
      const vertexCount = ownProp(params, 'vertexCount')
      const toPackedTextures = readObjectProperty(params, 'toPackedTextures')
      if (typeof toPackedTextures !== 'function' ||
          typeof meshId !== 'string' || meshId.length === 0 ||
          typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation < 1 ||
          typeof vertexCount !== 'number' || !Number.isSafeInteger(vertexCount) || vertexCount < 1) {
        throw new Error('Loaded mesh requires a resolved generation')
      }
      const wire = Object.hasOwn(params, 'wireframe') ? `\0wire:${formatDiagnosticText(params.wireframe)}` : ''
      return { key: `loaded\0${meshId}\0${generation}${wire}`, params }
    }
    let paramsKey = WEAK_MAP_GET.call(this._geometryKeys, params)
    if (paramsKey === undefined) {
      try {
        paramsKey = JSON.stringify(params)
      } catch {
        paramsKey = serializeMeshParams(params)
      }
      WEAK_MAP_SET.call(this._geometryKeys, params, paramsKey)
    }
    return { key: `${meshType}\0${paramsKey}`, params }
  }

  _prepareGeometry(meshType, meshParams) {
    const resolved = this._geometryKey(meshType, meshParams)
    if (!resolved) return null
    const cached = MAP_GET.call(this._geometryCache, resolved.key)
    if (cached) {
      return { key: resolved.key, handle: cached, cached: true, meshType, params: resolved.params, geo: null }
    }
    const geometry = createMeshGeometry(meshType, resolved.params)
    if (!geometry) return null
    const { geo, vertexCount } = geometry
    const { texWidth, texHeight } = meshTextureSize(vertexCount)
    return {
      key: resolved.key,
      handle: { meshId: resolved.key, texWidth, texHeight, vertexCount },
      cached: false,
      meshType,
      params: resolved.params,
      geo
    }
  }

  /**
   * Forget the reusable passes, and with them what a caller added to their inputs and
   * uniforms. The next frame builds them again.
   */
  forgetPasses() {
    MAP_CLEAR.call(this._passStates)
    MAP_CLEAR.call(this._instancedPassStates)
  }

  /** How many vertices the copies of these nodes have. Every view of a frame draws them. */
  countInstancedVertices(meshNodes) {
    const nodeCount = safeArrayLength(meshNodes)
    if (nodeCount === 0) return 0
    let count = 0
    for (let i = 0; i < nodeCount; i++) {
      if (!Object.hasOwn(meshNodes, i)) continue
      const node = meshNodes[i]
      if (!node || typeof node !== 'object' || Array.isArray(node)) continue
      const instances = ownProp(node, 'instances')
      const instanceCount = safeArrayLength(instances)
      if (instanceCount === 0) continue
      const prepared = this._prepareGeometry(ownProp(node, 'meshType'), ownProp(node, 'meshParams') || EMPTY_MESH_PARAMS)
      if (prepared) count += instanceCount * prepared.handle.vertexCount
    }
    return count
  }

  /** Pack a geometry and take the box around its vertices. Nothing is uploaded yet. */
  _packGeometry(prepared) {
    let ready = MAP_GET.call(this._packed, prepared.key)
    if (!ready) {
      const { texWidth, texHeight, vertexCount } = prepared.handle
      const packed = prepared.meshType === 'loaded'
        ? packLoadedMesh(prepared.geo, vertexCount, texWidth, texHeight)
        : prepared.geo.toPackedTextures(texWidth, texHeight)
      ready = { packed, bounds: vertexBounds(packed) }
      MAP_SET.call(this._packed, prepared.key, ready)
    }
    return ready
  }

  /**
   * The box of a mesh in its own axes. It uploads nothing, so copies that are
   * refused later leave the GPU as it was.
   * @returns {{middle: number[], half: number[]}|null}
   */
  getBounds(meshType, meshParams) {
    const prepared = this._prepareGeometry(meshType, meshParams || EMPTY_MESH_PARAMS)
    if (!prepared) return null
    return prepared.cached ? prepared.handle.bounds : this._packGeometry(prepared).bounds
  }

  _materializeGeometry(prepared) {
    if (prepared.cached) return prepared.handle
    const existing = MAP_GET.call(this._geometryCache, prepared.key)
    if (existing) return existing
    const { texWidth, texHeight } = prepared.handle
    const { packed, bounds } = this._packGeometry(prepared)
    MAP_DELETE.call(this._packed, prepared.key)
    const vertexCount = packed.vertexCount
    const meshId = `scene_mesh_${this._meshIdCounter++}`
    if (this.backend) {
      // Half precision loses different amounts of longitude on opposite
      // sides of the icosphere seam when a wrapped U crosses 1.
      const result = this.backend.uploadMeshData(meshId, packed.positionData, packed.normalData, packed.uvData,
        texWidth, texHeight, vertexCount, prepared.meshType === 'icosphere')
      if (prepared.meshType === 'loaded' && (result?.success === false ||
          (result?.vertexCount !== undefined && result.vertexCount !== vertexCount))) {
        destroyMeshTextures(this.backend, meshId)
        throw new Error(result.error || 'Incomplete mesh upload')
      }
    }
    const handle = { meshId, texWidth, texHeight, vertexCount, bounds }
    MAP_SET.call(this._geometryCache, prepared.key, handle)
    return handle
  }

  /**
   * Get or create the packed mesh textures for a mesh type,
   * upload them to the GPU, return handle with metadata.
   */
  getGeometry(meshType, meshParams) {
    const prepared = this._prepareGeometry(meshType, meshParams)
    if (!prepared) return null
    return this._materializeGeometry(prepared)
  }

  /** The material of a mesh with every field in its range, and the defaults for what it leaves out. */
  resolveMaterial(node, materials) {
    const materialId = ownProp(node, 'materialId')
    const hasValidMatId = (typeof materialId === 'string' && materialId.length > 0) ||
      (typeof materialId === 'number' && Number.isFinite(materialId))
    const rawMaterial = (hasValidMatId && materials && typeof materials === 'object' && !Array.isArray(materials) && Object.hasOwn(materials, materialId))
      ? materials[materialId]
      : undefined
    const mat = (rawMaterial && typeof rawMaterial === 'object' && !Array.isArray(rawMaterial)) ? rawMaterial : EMPTY_MATERIAL
    const rawPbr = ownProp(mat, 'pbr')
    const pbr = (rawPbr && typeof rawPbr === 'object' && !Array.isArray(rawPbr)) ? rawPbr : EMPTY_PBR
    const rawAlbedo = ownProp(mat, 'albedoSurface')
    const albedoSurface = typeof rawAlbedo === 'string' && rawAlbedo.length > 0 ? rawAlbedo : null
    const blend = ownProp(mat, 'blend')
    return {
      ...(blend && { blend }),
      baseColor: finiteVector(ownProp(mat, 'baseColor'), 3, DEFAULT_COLOR),
      uvScale: finiteVector(ownProp(mat, 'uvScale'), 2, DEFAULT_UV_SCALE),
      uvOffset: finiteVector(ownProp(mat, 'uvOffset'), 2, DEFAULT_UV_OFFSET),
      metallic: boundedNumber(ownProp(pbr, 'metallic'), 0, 0, 1),
      roughness: boundedNumber(ownProp(pbr, 'roughness'), 1, 0.045, 1),
      emission: boundedNumber(ownProp(mat, 'emission'), 0, 0, Number.POSITIVE_INFINITY),
      albedoSurface,
      ...(albedoSurface && ownProp(mat, 'previousFrame') === true && { previousFrame: true })
    }
  }

  /**
   * Build an array of pass objects for all mesh nodes.
   * @param {object} [opts]
   * @param {string|null} [opts.albedoFallbackTexture] - Texture to bind as
   *   albedo when a material has no surface source. WGSL declares the
   *   binding unconditionally, so WebGPU must always receive one; GLSL
   *   passes null and omits the input (the shader branch never samples it).
   * @param {EmitterSet|null} [opts.emitters] - The area lights of gi(). Their
   *   emission is written below 0, which only the lighting pass of gi() reads.
   * @param {Set<object>} [opts.leaveOut] - Single meshes that this view does not draw
   * @param {boolean} [opts.planeCoverage] - Expand planes only for shaders that clip their edges.
   * @param {number} [opts.frame] - The frame that this view belongs to. Its views
   *   share one plan of the copies: they pack the same rows in the same order.
   */
  buildMeshPasses(meshNodes, materials, camera, width, height, opts = {}) {
    const safeOpts = opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {}
    const passId = ownProp(safeOpts, 'passId') ?? SCENE_GBUFFER_PASS_ID
    const forward = passId === 'scene_forward'
    const planeCoverage = ownProp(safeOpts, 'planeCoverage') !== false
    // Reused across frames. The caller consumes the list before asking for the
    // same variant again — each executePass runs synchronously inside the
    // frame's own loop — so refilling it in place is safe.
    const variant = this._variantState(passId)
    const passes = variant.passes
    const nodeCount = safeArrayLength(meshNodes)
    if (nodeCount === 0) {
      passes.length = 0
      this.lastInstancingStats = null
      return passes
    }
    const getView = readObjectProperty(camera, 'getViewMatrix')
    const getProjection = typeof getView === 'function' ? readObjectProperty(camera, 'getProjectionMatrix') : undefined
    if (typeof getProjection !== 'function') {
      throw new TypeError('MeshRenderer.buildMeshPasses requires a camera with getViewMatrix() and getProjectionMatrix()')
    }
    if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0 ||
        typeof height !== 'number' || !Number.isFinite(height) || height <= 0) {
      throw new RangeError(
        `MeshRenderer.buildMeshPasses requires positive finite width and height, got ${formatDiagnosticText(width)}x${formatDiagnosticText(height)}`
      )
    }

    const cullMode = normalizeCullMode(ownProp(safeOpts, 'cullMode'), 'back')
    const rawClipPlane = ownProp(safeOpts, 'clipPlane')
    let clipPlane = DEFAULT_CLIP_PLANE
    let clipEnabled = 0
    if (rawClipPlane !== undefined && rawClipPlane !== null) {
      if (!isFiniteClipPlane(rawClipPlane)) {
        throw new TypeError('MeshRenderer.buildMeshPasses opts.clipPlane must be a 4-element finite numeric vector')
      }
      clipPlane = rawClipPlane
      clipEnabled = 1
    }

    const aspect = width / height
    const albedoFallback = ownProp(safeOpts, 'albedoFallbackTexture') ?? null
    const outputs = ownProp(safeOpts, 'outputs') ?? DEFAULT_OUTPUTS
    const excludeNode = ownProp(safeOpts, 'excludeNode')
    const leaveOut = ownProp(safeOpts, 'leaveOut') ?? null
    const frame = ownProp(safeOpts, 'frame')
    const viewCount = ownProp(safeOpts, 'viewCount') ?? 1
    const emitters = ownProp(safeOpts, 'emitters') ?? null
    const maxSubmittedVertices = ownProp(safeOpts, 'maxSubmittedVertices')
    const viewMatrix = copyMatrix16(variant.viewMatrix, Reflect.apply(getView, camera, []))
    const projMatrix = copyMatrix16(variant.projMatrix, Reflect.apply(getProjection, camera, [aspect]))

    // Snapshot meshNodes and node.instances once so getter mutations cannot extend loops or desync passes.
    const nodes = []
    const nodeInstances = []
    let hasInstanced = false
    for (let i = 0; i < nodeCount; i++) {
      if (!Object.hasOwn(meshNodes, i)) {
        appendOwnArrayItem(nodes, null)
        appendOwnArrayItem(nodeInstances, null)
        continue
      }
      const node = meshNodes[i]
      if (!node || typeof node !== 'object' || Array.isArray(node)) {
        appendOwnArrayItem(nodes, null)
        appendOwnArrayItem(nodeInstances, null)
        continue
      }
      appendOwnArrayItem(nodes, node)
      const instances = node !== excludeNode ? ownProp(node, 'instances') : null
      if (Array.isArray(instances)) {
        appendOwnArrayItem(nodeInstances, instances)
        hasInstanced = true
      } else {
        appendOwnArrayItem(nodeInstances, null)
      }
    }

    if (!hasInstanced) {
      passes.length = 0
      this.lastInstancingStats = null
      for (let i = 0; i < nodeCount; i++) {
        const node = nodes[i]
        if (!node || node === excludeNode || (leaveOut !== null && SET_HAS.call(leaveOut, node))) continue
        const meshType = ownProp(node, 'meshType')
        const meshParams = ownProp(node, 'meshParams') || EMPTY_MESH_PARAMS
        const handle = this.getGeometry(meshType, meshParams)
        if (!handle) continue

        const getWorldMatrix = readObjectProperty(node, 'getWorldMatrix')
        if (typeof getWorldMatrix !== 'function') {
          throw new TypeError('MeshRenderer.buildMeshPasses requires each mesh node to have getWorldMatrix()')
        }
        const resolvedMat = this.resolveMaterial(node, materials)
        const { baseColor, uvScale, uvOffset, metallic, roughness, emission } = resolvedMat
        const deform = ownProp(node, 'deform')

        const state = this._passState(passId, node, handle)
        const modelMatrix = modelFor(node, state, this.billboardView ?? viewMatrix, meshType, getWorldMatrix)
        const { pass, uniforms, inputs, normalMatrix, baseColorRgba } = state

        invertOrIdentity(normalMatrix, modelMatrix, node, 'mesh')
        mat4.transpose(normalMatrix, normalMatrix)

        let hasAlbedoTexture = 0
        const albedoKey = surfaceBindingKey(resolvedMat.albedoSurface, resolvedMat.previousFrame === true)
        if (albedoKey) {
          inputs.u_albedoTexture = `global_${albedoKey}`
          hasAlbedoTexture = 1
        } else if (albedoFallback) {
          inputs.u_albedoTexture = albedoFallback
        } else {
          delete inputs.u_albedoTexture
        }

        baseColorRgba[0] = baseColor[0]
        baseColorRgba[1] = baseColor[1]
        baseColorRgba[2] = baseColor[2]
        baseColorRgba[3] = 1.0

        pass.cullMode = isTwoSidedMesh({ meshType, meshParams }) ? 'none' : (determinant3x3(modelMatrix) < 0 ? flipCullMode(cullMode) : cullMode)
        pass.count = handle.vertexCount
        pass.outputs = outputs
        pass.clear = passes.length === 0

        uniforms.u_modelMatrix = modelMatrix
        uniforms.u_viewMatrix = viewMatrix
        uniforms.u_projectionMatrix = projMatrix
        uniforms.u_uvScale = uvScale
        uniforms.u_uvOffset = uvOffset
        uniforms.u_metallic = metallic
        uniforms.u_roughness = roughness
        uniforms.u_emissionStrength = emitters !== null && emitters.has(node) ? -emission : emission
        uniforms.u_hasAlbedoTexture = hasAlbedoTexture
        uniforms.u_clipPlane = clipPlane
        uniforms.u_clipEnabled = clipEnabled
        uniforms.u_meshTexWidth = handle.texWidth
        setPlaneCoverage(state, camera, width, height, planeCoverage, meshType, meshParams, deform)

        pass.program = 'scene_mesh_gbuf'
        setDeformation(pass, deform)
        if (forward) pass.forwardIndex = i
        appendOwnArrayItem(passes, pass)
      }
      return passes
    }

    // Separate ordinary single-mesh nodes from instanced mesh nodes.
    // Validate and plan all instanced entries BEFORE uploading any new geometry
    // or mutating GPU instance storage so an invalid batch leaves prior GPU
    // resources and scene state untouched.
    // Checking, inverting and packing the copies again for each view of a frame
    // cost more than drawing them.
    // Both instance textures must survive until the frame is submitted.
    const stream = forward
      ? (this._forwardStream ??= initializeStream({}, this._instanceTextureId + '_forward'))
      : this
    let order = null
    if (forward) {
      order = new Map()
      for (let i = 0; i < nodeCount; i++) {
        const node = nodes[i]
        if (node) MAP_SET.call(order, node, i)
      }
    }
    const last = this._framePlan
    const cacheable = frame !== undefined && !Array.isArray(ownProp(excludeNode, 'instances'))
    const planned = cacheable && last !== null && last.frame === frame &&
      last.meshNodes === meshNodes && last.materials === materials && last.emitters === emitters
    const ordinaryNodes = []
    const instancedEntries = []
    const preparedByKey = planned ? last.preparedByKey : new Map()

    for (let i = 0; i < nodeCount; i++) {
      const node = nodes[i]
      if (!node || node === excludeNode) continue
      const instances = nodeInstances[i]
      if (instances !== null) {
        if (safeArrayLength(instances) === 0 || planned) continue
        const meshType = ownProp(node, 'meshType')
        const meshParams = ownProp(node, 'meshParams') || EMPTY_MESH_PARAMS
        const prepared = this._prepareGeometry(meshType, meshParams)
        if (!prepared) continue
        if (!MAP_HAS.call(preparedByKey, prepared.key)) MAP_SET.call(preparedByKey, prepared.key, prepared)
        const canonicalPrepared = MAP_GET.call(preparedByKey, prepared.key)
        appendOwnArrayItem(instancedEntries, {
          node,
          handle: canonicalPrepared.handle,
          prepared: canonicalPrepared,
          material: this.resolveMaterial(node, materials),
          twoSided: isTwoSidedMesh({ meshType, meshParams }),
          billboardView: meshType === 'billboard' ? this.billboardView ?? viewMatrix : null,
          instances,
          areaLights: emitters !== null ? emitters.copies(node) : undefined
        })
      } else if (leaveOut === null || !SET_HAS.call(leaveOut, node)) {
        appendOwnArrayItem(ordinaryNodes, node)
      }
    }

    let instancedPlan = null
    if (planned) {
      const draws = instancedDraws(last.plan.groups, cullMode, clipEnabled)
      const batchKeys = new Set()
      for (let i = 0, count = safeArrayLength(draws); i < count; i++) {
        if (Object.hasOwn(draws, i)) SET_ADD.call(batchKeys, draws[i].batchKey)
      }
      instancedPlan = { ...last.plan, draws, batchKeyCount: SET_SIZE.call(batchKeys), dirty: false }
    } else if (instancedEntries.length > 0) {
      instancedPlan = planInstancedBatches(instancedEntries, {
        cullMode,
        clipEnabled,
        viewCount,
        maxSubmittedVertices,
        currentCapacity: stream._instanceCapacity,
        reusableBuffer: stream._instanceBuffer,
        previousCount: stream._lastInstanceCount,
        forceUpload: !stream._instanceTextureUploaded
      })
      // Packing already changed the reusable buffer. If a mesh or instance
      // upload fails, the next plan can match that buffer but not the GPU.
      if (instancedPlan.dirty) stream._instanceUploadPending = true
      this._framePlan = cacheable ? { frame, meshNodes, materials, emitters, plan: instancedPlan, preparedByKey } : null
    }

    passes.length = 0

    for (let i = 0; i < ordinaryNodes.length; i++) {
      const node = ordinaryNodes[i]
      const meshType = ownProp(node, 'meshType')
      const meshParams = ownProp(node, 'meshParams') || EMPTY_MESH_PARAMS
      const handle = this.getGeometry(meshType, meshParams)
      if (!handle) continue

      const getWorldMatrix = readObjectProperty(node, 'getWorldMatrix')
      if (typeof getWorldMatrix !== 'function') {
        throw new TypeError('MeshRenderer.buildMeshPasses requires each mesh node to have getWorldMatrix()')
      }
      const resolvedMat = this.resolveMaterial(node, materials)
      const deform = ownProp(node, 'deform')

      // The pass, its inputs and its uniform block are built once per node and
      // rewritten in place on later frames. Rebuilding them allocated a normal
      // matrix, four texture-name strings, a base-colour array and three object
      // literals per mesh per frame.
      const state = this._passState(passId, node, handle)
      const modelMatrix = modelFor(node, state, this.billboardView ?? viewMatrix, meshType, getWorldMatrix)
      const { pass, uniforms, inputs, normalMatrix, baseColorRgba } = state

      invertOrIdentity(normalMatrix, modelMatrix, node, 'mesh')
      mat4.transpose(normalMatrix, normalMatrix)

      let hasAlbedoTexture = 0
      const albedoKey = surfaceBindingKey(resolvedMat.albedoSurface, resolvedMat.previousFrame === true)
      if (albedoKey) {
        // A DSL surface as albedo: sampled by mesh UV, from the surface's
        // read side: this frame's write when a chain before the scene wrote
        // it, the previous frame's otherwise.
        inputs.u_albedoTexture = `global_${albedoKey}`
        hasAlbedoTexture = 1
      } else if (albedoFallback) {
        inputs.u_albedoTexture = albedoFallback
      } else {
        delete inputs.u_albedoTexture
      }

      baseColorRgba[0] = resolvedMat.baseColor[0]
      baseColorRgba[1] = resolvedMat.baseColor[1]
      baseColorRgba[2] = resolvedMat.baseColor[2]
      baseColorRgba[3] = 1.0

      pass.cullMode = isTwoSidedMesh({ meshType, meshParams }) ? 'none' : (determinant3x3(modelMatrix) < 0 ? flipCullMode(cullMode) : cullMode)
      pass.count = handle.vertexCount
      pass.outputs = outputs
      pass.clear = passes.length === 0  // only first included mesh clears G-buffer

      uniforms.u_modelMatrix = modelMatrix
      uniforms.u_viewMatrix = viewMatrix
      uniforms.u_projectionMatrix = projMatrix
      uniforms.u_uvScale = resolvedMat.uvScale
      uniforms.u_uvOffset = resolvedMat.uvOffset
      uniforms.u_metallic = resolvedMat.metallic
      uniforms.u_roughness = resolvedMat.roughness
      uniforms.u_emissionStrength = emitters !== null && emitters.has(node) ? -resolvedMat.emission : resolvedMat.emission
      uniforms.u_hasAlbedoTexture = hasAlbedoTexture
      uniforms.u_clipPlane = clipPlane
      uniforms.u_clipEnabled = clipEnabled
      uniforms.u_meshTexWidth = handle.texWidth
      setPlaneCoverage(state, camera, width, height, planeCoverage, meshType, meshParams, deform)

      pass.program = 'scene_mesh_gbuf'
      setDeformation(pass, deform)
      if (forward) pass.forwardIndex = MAP_GET.call(order, node)
      appendOwnArrayItem(passes, pass)
    }

    if (instancedPlan && instancedPlan.draws.length > 0) {
      // Materialize validated geometries now that validation succeeded.
      const realHandleByKey = new Map()
      MAP_FOR_EACH.call(preparedByKey, (prepared, key) => {
        MAP_SET.call(realHandleByKey, key, this._materializeGeometry(prepared))
      })

      stream._instanceBuffer = instancedPlan.packedData
      stream._instanceCapacity = instancedPlan.layout.capacity
      stream._lastInstanceCount = instancedPlan.totalInstances

      if (stream._instanceUploadPending || !stream._instanceTextureUploaded) {
        if (this.backend && typeof this.backend.uploadDataTexture === 'function') {
          this.backend.uploadDataTexture(
            stream._instanceTextureId,
            instancedPlan.packedData,
            instancedPlan.layout.width,
            instancedPlan.layout.height
          )
          stream._instanceTextureUploaded = true
          stream._instanceUploadPending = false
        }
      }

      for (let d = 0; d < instancedPlan.draws.length; d++) {
        const draw = instancedPlan.draws[d]
        const handle = MAP_GET.call(realHandleByKey, draw.handle.meshId) || draw.handle
        const state = this._instancedPassState(passId, d)
        const { pass, uniforms, inputs } = state

        inputs.u_positions = `global_${handle.meshId}_positions`
        inputs.u_normals = `global_${handle.meshId}_normals`
        inputs.u_uvs = `global_${handle.meshId}_uvs`
        inputs.u_instanceData = stream._instanceTextureId

        let hasAlbedoTexture = 0
        const albedoKey = surfaceBindingKey(draw.albedoSurface, draw.previousFrame === true)
        if (albedoKey) {
          inputs.u_albedoTexture = `global_${albedoKey}`
          hasAlbedoTexture = 1
        } else if (albedoFallback) {
          inputs.u_albedoTexture = albedoFallback
        } else {
          delete inputs.u_albedoTexture
        }

        if (forward) {
          pass.forwardIndex = MAP_GET.call(order, draw.forward.node)
          uniforms.u_opacity = draw.forward.opacity
        }
        pass.program = draw.program
        setDeformation(pass, draw.deform)
        pass.cullMode = draw.cullMode
        pass.count = handle.vertexCount
        pass.instanceCount = draw.instanceCount
        pass.outputs = outputs
        pass.clear = passes.length === 0

        uniforms.u_viewMatrix = viewMatrix
        uniforms.u_projectionMatrix = projMatrix
        uniforms.u_meshTexWidth = handle.texWidth
        uniforms.u_instanceOffset = draw.instanceOffset
        uniforms.u_instancesPerRow = instancedPlan.layout.instancesPerRow
        uniforms.u_hasAlbedoTexture = hasAlbedoTexture
        uniforms.u_clipPlane = clipPlane
        uniforms.u_clipEnabled = clipEnabled

        appendOwnArrayItem(passes, pass)
      }

      this.lastInstancingStats = {
        drawCount: instancedPlan.draws.length,
        instanceCount: instancedPlan.totalInstances,
        batchKeyCount: instancedPlan.batchKeyCount,
        textureId: stream._instanceTextureId,
        textureWidth: instancedPlan.layout.width,
        textureHeight: instancedPlan.layout.height,
        textureBytes: instancedPlan.layout.byteLength,
        capacity: instancedPlan.layout.capacity,
        submittedVertices: instancedPlan.submittedVertices
      }
    } else {
      this.lastInstancingStats = null
    }

    if (forward) ARRAY_SORT.call(passes, (a, b) => a.forwardIndex - b.forwardIndex)
    return passes
  }
}
