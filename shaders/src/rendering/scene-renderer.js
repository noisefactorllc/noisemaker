// shaders/src/rendering/scene-renderer.js
//
// Orchestrates the full deferred rendering frame by constructing pass objects
// and executing them via the existing WebGL2 backend. Never calls gl.* directly.

import { isTwoSidedMesh } from '../geometry/primitives.js'
import { depthFormat, GBufferConfig, geometryTargets } from './gbuffer.js'
import { deformProgram, deformVertexStage } from './deform-shaders.js'
import { buildForwardMeshShaders, forwardBlendState } from './forward-shaders.js'
import { MeshRenderer, SCENE_GBUFFER_PASS_ID } from './mesh-renderer.js'
import {
  composeWorldMatrix, DEFAULT_MAX_SUBMITTED_VERTICES, determinant3x3,
  effectiveCullMode, INSTANCED_MESH_PROGRAM, PREVIOUS_SURFACE_PREFIX,
  SceneInstancingError, surfaceBindingKey
} from './mesh-instancing.js'
import { CUBE_DIRECTIONS, GiRenderer, GUIDE_GBUF_OUTPUTS, GUIDE_GBUFFER_PASS_ID } from './gi-renderer.js'
import { GI_MODE } from './gi-shaders.js'
import { HIT_LIGHT, HIT_OUTPUTS } from './world-light.js'
import { castsShadow, ShadowRenderer } from './shadow-renderer.js'
import { StillSurfaces } from './still-surfaces.js'
import { VolumeRenderer } from './volume-renderer.js'
import { volumeFragmentGLSL, volumeFragmentWGSL } from './volume-shaders.js'
import { presentShader, tonemapPresentShader } from './post-shaders.js'
import { CameraNode } from '../scene/camera.js'
import { includeGiLayout } from '../scene/gi.js'
import { worldDirection, worldPoint } from '../scene/hierarchy.js'
import { FOG_DEFAULTS, FOG_MODE_CODE, FOG_DISTANCE_CODE } from '../scene/fog.js'
import { CUBE_FACES } from '../renderer/cubeCamera.js'
import { ViewContext, resolveTile } from '../renderer/view-context.js'
import {
  mat4,
  planeFromWorldMatrix,
  reflectDirectionAcrossPlane,
  reflectPointAcrossPlane,
  viewUp
} from '../scene/math.js'

const MAX_ARRAY_LENGTH = 0xffffffff
const MAX_PROTO_DEPTH = 64
const MAP_CLEAR = Map.prototype.clear
const MAP_FOR_EACH = Map.prototype.forEach
const MAP_GET = Map.prototype.get
const MAP_HAS = Map.prototype.has
const MAP_SET = Map.prototype.set
const MAP_DELETE = Map.prototype.delete
const MAP_KEYS = Map.prototype.keys
const MAP_ENTRIES = Map.prototype.entries
const MAP_SIZE = Object.getOwnPropertyDescriptor(Map.prototype, 'size').get
const SET_ADD = Set.prototype.add
const SET_CLEAR = Set.prototype.clear
const SET_DELETE = Set.prototype.delete
const SET_FOR_EACH = Set.prototype.forEach
const SET_HAS = Set.prototype.has
const SET_SIZE = Object.getOwnPropertyDescriptor(Set.prototype, 'size').get
const WEAK_MAP_GET = WeakMap.prototype.get
const WEAK_MAP_SET = WeakMap.prototype.set
const WEAK_SET_ADD = WeakSet.prototype.add
const WEAK_SET_HAS = WeakSet.prototype.has
const TYPED_ARRAY_PROTO = Object.getPrototypeOf(Int8Array.prototype)
const typedArrayTag = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, Symbol.toStringTag).get
const typedArrayLength = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'length').get
const typedArrayByteLength = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'byteLength').get
const typedArrayAt = TYPED_ARRAY_PROTO.at

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function ownProp(obj, key) {
  return isPlainObject(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function isObjectPrototype(proto) {
  if (!proto || typeof proto !== 'object') return false
  if (proto === Object.prototype) return true
  let parent
  try {
    parent = Object.getPrototypeOf(proto)
  } catch {
    return false
  }
  if (parent !== null) return false
  try {
    const hasOwnDesc = Object.getOwnPropertyDescriptor(proto, 'hasOwnProperty')
    const toStringDesc = Object.getOwnPropertyDescriptor(proto, 'toString')
    return typeof hasOwnDesc?.value === 'function' && typeof toStringDesc?.value === 'function'
  } catch {
    return false
  }
}

function readObjectProperty(obj, key) {
  if (!isPlainObject(obj)) return undefined
  if (Object.hasOwn(obj, key)) return obj[key]
  const seen = new Set()
  SET_ADD.call(seen, obj)
  let cur = obj
  for (let depth = 0; depth < MAX_PROTO_DEPTH; depth++) {
    let next
    try {
      next = Object.getPrototypeOf(cur)
    } catch {
      return undefined
    }
    if (!next || typeof next !== 'object' || SET_HAS.call(seen, next) || isObjectPrototype(next)) {
      return undefined
    }
    SET_ADD.call(seen, next)
    let desc
    try {
      desc = Object.getOwnPropertyDescriptor(next, key)
    } catch {
      return undefined
    }
    if (desc) {
      return typeof desc.get === 'function' ? Reflect.apply(desc.get, obj, []) : desc.value
    }
    cur = next
  }
  return undefined
}

function safeArrayLength(arr) {
  if (!Array.isArray(arr)) return 0
  const len = arr.length
  return Number.isSafeInteger(len) && len >= 0 && len <= MAX_ARRAY_LENGTH ? len : 0
}

function numericViewLength(value) {
  if (!ArrayBuffer.isView(value)) return -1
  let tag
  try {
    tag = typedArrayTag.call(value)
  } catch {
    return -1
  }
  if (!tag || tag === 'BigInt64Array' || tag === 'BigUint64Array') return -1
  try {
    const byteLength = typedArrayByteLength.call(value)
    if (!Number.isSafeInteger(byteLength) || byteLength < 0) return -1
    const len = typedArrayLength.call(value)
    if (!Number.isSafeInteger(len) || len < 0) return -1
    return len
  } catch {
    return -1
  }
}

function setOwnProperty(target, key, value) {
  Object.defineProperty(target, key, {
    __proto__: null,
    value,
    writable: true,
    enumerable: true,
    configurable: true
  })
}

function appendOwnArrayItem(arr, value) {
  setOwnProperty(arr, arr.length, value)
}

function* ownItems(list) {
  for (let i = 0, count = safeArrayLength(list); i < count; i++) {
    if (Object.hasOwn(list, i)) yield list[i]
  }
}

function mapItems(list, transform) {
  const result = []
  for (let i = 0, count = safeArrayLength(list); i < count; i++) {
    if (Object.hasOwn(list, i)) appendOwnArrayItem(result, transform(list[i], i))
  }
  return result
}

function someItem(list, predicate) {
  for (const item of ownItems(list)) if (predicate(item)) return true
  return false
}

function windingProgram(programs, id) {
  if (!Object.hasOwn(programs, 'get') && Object.getPrototypeOf(programs) === Map.prototype) {
    try {
      return MAP_GET.call(programs, id)
    } catch {
      // A proxy around a Map must supply its own receiver.
    }
  }
  return programs.get(id)
}

function windingTargets(shadowed, modes) {
  const result = []
  for (const target of ownItems(geometryTargets(shadowed))) {
    if (SET_HAS.call(modes, target.cullMode)) appendOwnArrayItem(result, target)
  }
  return result
}

function readTable(backend, field) {
  const table = readObjectProperty(backend, field)
  if (!isPlainObject(table)) return null
  const get = readObjectProperty(table, 'get')
  const del = readObjectProperty(table, 'delete')
  return {
    table,
    get: typeof get === 'function' ? get : null,
    del: typeof del === 'function' ? del : null
  }
}

function readSceneTreeMethods(sceneTree) {
  if (!isPlainObject(sceneTree)) return null
  const getMeshNodes = readObjectProperty(sceneTree, 'getMeshNodes')
  const getVolumeNodes = readObjectProperty(sceneTree, 'getVolumeNodes')
  if (typeof getMeshNodes !== 'function' || typeof getVolumeNodes !== 'function') return null
  return { getMeshNodes, getVolumeNodes }
}

function hasBinding(bindings, target, channel) {
  const len = safeArrayLength(bindings)
  for (let i = 0; i < len; i++) {
    if (!Object.hasOwn(bindings, i)) continue
    const b = bindings[i]
    if (!isPlainObject(b)) continue
    if (ownProp(b, 'target') === target && ownProp(b, 'channel') === channel) return true
  }
  return false
}

const GBUF_TEXTURES = [
  { id: 'scene_gbuf_albedo_metallic', format: 'rgba16f' },
  { id: 'scene_gbuf_normal_roughness', format: 'rgba16f' },
  { id: 'scene_gbuf_position_emission', format: 'rgba16f' },
  { id: 'scene_gbuf_depth', format: 'r32f' }
]

// `fullscreen`: a deferred fullscreen pass writes it. On WebGPU such a pass
// keeps the default vertex stage's clip Y, so the texture holds its top row
// first, and each reader inverts v (gbuffer.js). See textureSpec().
const WORK_TEXTURES = [
  { id: 'scene_lit_color', format: 'rgba16f', fullscreen: true },
  { id: 'scene_ssao', format: 'rgba16f', fullscreen: true },
  { id: 'scene_planar_lit', format: 'rgba16f', fullscreen: true },
  { id: 'scene_reflect_color', format: 'rgba16f', fullscreen: true },
  // Bound as u_albedoTexture when a material has no surface source. The
  // shader branch never samples it (u_hasAlbedoTexture == 0) — it exists
  // because WGSL declares the binding unconditionally and WebGPU requires
  // every declared binding to be provided. Content is irrelevant.
  { id: 'scene_albedo_fallback', format: 'rgba16f' }
]

const PLANAR_GBUF_TEXTURES = [
  { id: 'scene_planar_gbuf_albedo_metallic', format: 'rgba16f' },
  { id: 'scene_planar_gbuf_normal_roughness', format: 'rgba16f' },
  { id: 'scene_planar_gbuf_position_emission', format: 'rgba16f' },
  { id: 'scene_planar_gbuf_depth', format: 'r32f' }
]

const PLANAR_GBUF_OUTPUTS = Object.freeze({
  color0: 'scene_planar_gbuf_albedo_metallic',
  color1: 'scene_planar_gbuf_normal_roughness',
  color2: 'scene_planar_gbuf_position_emission',
  color3: 'scene_planar_gbuf_depth'
})

/**
 * Pass id shared by every pass filling the mirrored G-buffer — mesh and volume
 * alike, for the same reason the main group shares one. See
 * SCENE_GBUFFER_PASS_ID: the WebGL2 MRT framebuffer, and the depth renderbuffer
 * hanging off it, are keyed on `mrt_${pass.id}_${outputs}`.
 */
const PLANAR_GBUFFER_PASS_ID = 'scene_planar_gbuf_pass'

/**
 * The same rule, once per cube face — and interned rather than built per face
 * per frame, since the probe re-renders a face on every frame it is active.
 */
const PROBE_GBUFFER_PASS_IDS = Object.freeze(
  mapItems(CUBE_FACES, (_, face) => `scene_probe_gbuf_face_${face}`)
)

const PROBE_GBUF_TEXTURES = [
  { id: 'scene_probe_gbuf_albedo_metallic', format: 'rgba16f' },
  { id: 'scene_probe_gbuf_normal_roughness', format: 'rgba16f' },
  { id: 'scene_probe_gbuf_position_emission', format: 'rgba16f' },
  { id: 'scene_probe_gbuf_depth', format: 'r32f' }
]

const PROBE_GBUF_USAGE = Object.freeze({ usage: ['render', 'sample'] })

const SCENE_PROGRAM_IDS = [
  'scene_mesh_gbuf',
  'scene_volume_gbuf',
  'scene_present',
  'scene_tonemap_present',
  'scene_ssao',
  'scene_ssr'
]

/**
 * Zero the four targets of a G-buffer.
 *
 * Not a draw. The previous form submitted a fullscreen triangle with
 * scene_present — a single-output program — against drawBuffers: 4. WebGPU
 * rejects that pipeline at interface matching, and WebGL2 accepts it but writes
 * only attachment 0, leaving normals, positions and depth undefined rather than
 * cleared. clearTexture zeroes each target directly and behaves the same on
 * both backends, which is also what the `depth <= 0` no-hit sentinel expects.
 *
 * Ordering constraint: on WebGPU, clearTexture submits its own command buffer
 * immediately, so these clears land AHEAD of anything recorded into the frame's
 * shared encoder — including work recorded earlier in the same frame. This
 * helper is therefore only valid when nothing has written the targets yet this
 * frame, which is what the zero-mesh call sites guarantee.
 * @param {object} backend - Active render backend
 * @param {object} outputs - colorN -> texture id map for the G-buffer
 */
function clearGBuffer(backend, outputs) {
  for (const id of ownItems(Object.values(outputs))) {
    backend.clearTexture(id)
  }
}

const PROBE_GBUF_OUTPUTS = Object.freeze({
  color0: 'scene_probe_gbuf_albedo_metallic',
  color1: 'scene_probe_gbuf_normal_roughness',
  color2: 'scene_probe_gbuf_position_emission',
  color3: 'scene_probe_gbuf_depth'
})

const REFLECTION_PROBE_TEXTURE = 'scene_reflection_probe'
const REFLECTION_PROBE_FALLBACK = 'scene_reflection_probe_fallback'
const FILTERED_ENV_TEXTURE = 'scene_environment_filtered'

/**
 * The scene's main view: a camera whose fields and matrices are those of the
 * frame view a scene render takes (SceneRenderer.render).
 *
 * The scene's passes draw through a camera, so the main view is one. Its
 * matrices are the frame view's own buffers, which nothing but the next scene
 * render rewrites, so the view cannot move under a render in flight. The
 * reflection camera mirrors it.
 */
class MainView extends CameraNode {
  constructor() {
    super({ id: '__scene_main_view__' })
    /** @type {?ViewContext} */
    this.view = null
  }

  /**
   * Resolve the local program camera for the scene without changing the latched view.
   * @param {ViewContext} view
   * @param {SceneTree} tree
   */
  readFrom(view, tree) {
    this.view = view
    this.projection = tree.projection ?? 'perspective'
    this.orthoHeight = view.orthoHeight
    this.transformed = !!tree.cameraParent
    if (this.transformed) {
      const m = tree.cameraParent.getWorldMatrix()
      worldPoint(this._position, m, view.position)
      worldPoint(this.target, m, view.target)
      worldDirection(this.up, m, view.up)
    } else {
      for (let i = 0; i < 3; i++) {
        this._position[i] = view.position[i]
        this.target[i] = view.target[i]
        this.up[i] = view.up[i]
      }
    }
    this.fov = view.fov
    this.near = view.near
    this.far = view.far
    this.tile = view.tile
  }

  getViewMatrix() {
    return this.transformed ? super.getViewMatrix() : this.view.viewMatrix
  }

  /**
   * The context's GL projection, for the tile when tiling. Its aspect is the
   * width over the height the scene renders at, the `aspect` callers pass.
   * @returns {Float32Array}
   */
  getProjectionMatrix() {
    // Overscan changes only the work frustum, never the latched output view.
    if (this.tile !== this.view.tile) return super.getProjectionMatrix(this.view.aspect)
    return this.view.matrices('webgl2', this.projection).projection
  }
}

function formatDiagnosticValue(value) {
  if (typeof value === 'string') return value
  if (typeof value === 'symbol') return value.toString()
  try {
    return String(value)
  } catch {
    try {
      return Object.prototype.toString.call(value)
    } catch {
      return '[unformattable]'
    }
  }
}

/**
 * Aim a camera out of `position` along one cube face.
 *
 * The two callers differ only in `upSign`, and that difference is the whole
 * distinction between the two cube conventions in this codebase:
 *
 * - The reflection probe renders INTO a cube texture and is sampled by
 *   direction, so it uses the face's own up (`+1`) — the GL cubemap
 *   convention CUBE_FACES is written in.
 * - A cubemap EXPORT is read back as six images that a consumer lays out or
 *   writes to disk, and those images follow the 2D cubemap renderers:
 *   `rd = cubeBasis * vec3(uv.x, -uv.y, 1.0)`, so the top row of a face points
 *   along MINUS the face's up (`-1`). A camera's image top is its own up, so
 *   the export camera takes the negated one. Negating up also flips the
 *   handedness of `cross(forward, up)` back to faceRight(), which is what
 *   keeps the horizontal direction matching too.
 * @param {CameraNode} camera - Camera to aim (mutated in place)
 * @param {ArrayLike<number>} position - Eye position
 * @param {number} face - CUBE_FACES index
 * @param {number} upSign - +1 for a cube-texture capture, -1 for a readback
 */
function aimCameraAtCubeFace(camera, position, face, upSign) {
  if (!Number.isInteger(face) || face < 0 || face >= CUBE_FACES.length) {
    throw new RangeError(`Invalid cubemap face index ${formatDiagnosticValue(face)}: expected an integer in 0..${CUBE_FACES.length - 1}`)
  }
  const cubeFace = CUBE_FACES[face]
  for (let i = 0; i < 3; i++) {
    camera._position[i] = position[i]
    camera.target[i] = position[i] + cubeFace.forward[i]
    camera.up[i] = upSign * cubeFace.up[i]
  }
}

// In an orthographic view all fragments face the same eye direction.
// A zero vector selects the per-fragment perspective calculation.
const PERSPECTIVE_VIEW = Object.freeze([0, 0, 0])
function parallelView(camera, out) {
  if (camera.projection !== 'orthographic') return PERSPECTIVE_VIEW
  const view = camera.getViewMatrix()
  out[0] = view[2]
  out[1] = view[6]
  out[2] = view[10]
  return out
}

const LIGHT_TYPE_CODE = Object.freeze(Object.assign(Object.create(null), { point: 0, directional: 1, spot: 2 }))

const LIGHT_UNIFORM_KEYS = []

/**
 * Uniform names for one light slot, interned per index.
 *
 * `u_lights[i].position` and its seven siblings were built from template
 * literals inside the per-frame uniform walk — eight strings per light per
 * frame. The names depend only on the index, so they are built once and reused
 * for the life of the module.
 * @param {number} index - Light slot
 * @returns {object} The eight uniform names for that slot
 */
function lightUniformKeys(index) {
  let keys = Object.hasOwn(LIGHT_UNIFORM_KEYS, index) ? LIGHT_UNIFORM_KEYS[index] : undefined
  if (!keys) {
    const prefix = `u_lights[${index}]`
    keys = {
      position: `${prefix}.position`,
      color: `${prefix}.color`,
      intensity: `${prefix}.intensity`,
      lightType: `${prefix}.lightType`,
      direction: `${prefix}.direction`,
      cosInner: `${prefix}.cosInner`,
      cosOuter: `${prefix}.cosOuter`,
      falloff: `${prefix}.falloff`
    }
    setOwnProperty(LIGHT_UNIFORM_KEYS, index, keys)
  }
  return keys
}

/**
 * Read-only stand-ins for values a scene may leave unset.
 *
 * Each was an inline literal on the per-frame path, so an unset background (or
 * a light with no explicit colour) minted a fresh array every tick. Frozen
 * because they are shared by every frame and every pass that falls back to
 * them.
 */
const DEFAULT_BACKGROUND = Object.freeze([0, 0, 0])
const DEFAULT_CAMERA_POSITION = Object.freeze([0, 0, 5])
const DEFAULT_TARGET = Object.freeze([0, 0, 0])
const DEFAULT_UP = Object.freeze([0, 1, 0])
const DEFAULT_LIGHT_POSITION = Object.freeze([0, 0, 0])
const DEFAULT_LIGHT_COLOR = Object.freeze([1, 1, 1])
const ZERO_LIGHT_COLOR = Object.freeze([0, 0, 0])
const DEFAULT_LIGHT_DIRECTION = Object.freeze([0, -1, 0])

function safeLightDirection(dir) {
  if (!dir || typeof dir !== 'object') return DEFAULT_LIGHT_DIRECTION
  let x, y, z
  if (ArrayBuffer.isView(dir)) {
    if (numericViewLength(dir) < 3) return DEFAULT_LIGHT_DIRECTION
    try {
      x = Number(typedArrayAt.call(dir, 0))
      y = Number(typedArrayAt.call(dir, 1))
      z = Number(typedArrayAt.call(dir, 2))
    } catch {
      return DEFAULT_LIGHT_DIRECTION
    }
  } else {
    let len
    try {
      len = dir.length
    } catch {
      return DEFAULT_LIGHT_DIRECTION
    }
    if (!Number.isSafeInteger(len) || len < 3) return DEFAULT_LIGHT_DIRECTION
    if (!Object.hasOwn(dir, 0) || !Object.hasOwn(dir, 1) || !Object.hasOwn(dir, 2)) {
      return DEFAULT_LIGHT_DIRECTION
    }
    try {
      x = Number(dir[0])
      if (!Object.hasOwn(dir, 1)) return DEFAULT_LIGHT_DIRECTION
      y = Number(dir[1])
      if (!Object.hasOwn(dir, 2)) return DEFAULT_LIGHT_DIRECTION
      z = Number(dir[2])
    } catch {
      return DEFAULT_LIGHT_DIRECTION
    }
  }
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    return DEFAULT_LIGHT_DIRECTION
  }
  const fx = Math.fround(x)
  const fy = Math.fround(y)
  const fz = Math.fround(z)
  const lenSq = Math.fround(Math.fround(fx * fx) + Math.fround(fy * fy) + Math.fround(fz * fz))
  if (lenSq === 0) return DEFAULT_LIGHT_DIRECTION
  if (!Number.isFinite(lenSq)) {
    const len = Math.hypot(x, y, z)
    return len > 0 && Number.isFinite(len) ? [x / len, y / len, z / len] : DEFAULT_LIGHT_DIRECTION
  }
  return [x, y, z]
}

/** The main G-buffer's targets, for the nothing-drew clear. */
const GBUF_OUTPUTS = Object.freeze({
  color0: 'scene_gbuf_albedo_metallic',
  color1: 'scene_gbuf_normal_roughness',
  color2: 'scene_gbuf_position_emission',
  color3: 'scene_gbuf_depth'
})

/** Hoisted out of planar reflector scans, checking own property only. */
const IS_PLANAR_REFLECTOR = node => Boolean(ownProp(node, 'planarReflection'))

function readProbeSettings(settings) {
  if (!isPlainObject(settings)) return null
  const position = Object.hasOwn(settings, 'reflectionProbe') ? settings.reflectionProbe : undefined
  const reflectionProbeSize = Object.hasOwn(settings, 'reflectionProbeSize') ? settings.reflectionProbeSize : undefined
  const size = reflectionProbeSize ?? 128
  if (!Array.isArray(position) || position.length !== 3 || !Number.isFinite(size)) return null
  if (!Object.hasOwn(position, 0) || !Object.hasOwn(position, 1) || !Object.hasOwn(position, 2)) return null
  const x = position[0]
  if (!Number.isFinite(x) || !Object.hasOwn(position, 1)) return null
  const y = position[1]
  if (!Number.isFinite(y) || !Object.hasOwn(position, 2)) return null
  const z = position[2]
  if (!Number.isFinite(z)) return null
  return { x, y, z, size }
}

/** Whether the settings ask for a reflection probe, at a place and of a size that can be drawn. */
function asksForProbe(settings) {
  return readProbeSettings(settings) !== null
}

function partitionMeshes(nodes, materials) {
  const len = safeArrayLength(nodes)
  const hasMaterials = isPlainObject(materials)
  let split = null
  for (let i = 0; i < len; i++) {
    if (!Object.hasOwn(nodes, i)) continue
    const node = nodes[i]
    const materialId = ownProp(node, 'materialId')
    const material = hasMaterials &&
      (typeof materialId === 'string' || typeof materialId === 'number') &&
      Object.hasOwn(materials, materialId)
      ? materials[materialId]
      : undefined
    if (isPlainObject(material) && Object.hasOwn(material, 'blend') && material.blend) {
      if (!split) {
        const opaque = []
        for (let j = 0; j < i; j++) {
          if (Object.hasOwn(nodes, j)) appendOwnArrayItem(opaque, nodes[j])
        }
        split = { opaque, forward: [] }
      }
      appendOwnArrayItem(split.forward, node)
    } else if (split) {
      appendOwnArrayItem(split.opaque, node)
    }
  }
  return split
}

function forwardId(instanced, surface, fog, mode) {
  return `scene_forward_${mode}_${Number(instanced)}${Number(surface)}${Number(fog)}`
}

const HAS_INSTANCES = node => {
  const instances = ownProp(node, 'instances')
  return Array.isArray(instances) && safeArrayLength(instances) > 0
}

function findPlanarReflector(nodes) {
  const len = safeArrayLength(nodes)
  for (let i = 0; i < len; i++) {
    if (!Object.hasOwn(nodes, i)) continue
    const node = nodes[i]
    if (IS_PLANAR_REFLECTOR(node)) return node
  }
  return null
}

function hasAnyInstances(nodes) {
  const len = safeArrayLength(nodes)
  for (let i = 0; i < len; i++) {
    if (!Object.hasOwn(nodes, i)) continue
    if (HAS_INSTANCES(nodes[i])) return true
  }
  return false
}

function hasAnyNonInstancedMesh(nodes) {
  const len = safeArrayLength(nodes)
  for (let i = 0; i < len; i++) {
    if (!Object.hasOwn(nodes, i)) continue
    const node = nodes[i]
    if (node && !HAS_INSTANCES(node)) return true
  }
  return false
}

function hasAnyShadowCaster(lights) {
  const len = safeArrayLength(lights)
  for (let i = 0; i < len; i++) {
    if (!Object.hasOwn(lights, i)) continue
    if (castsShadow(lights[i])) return true
  }
  return false
}

/**
 * Colour-attachment bytes per sample, by texture format.
 *
 * Mirrors Pipeline.mrtFormatBytes for the two formats the scene G-buffer uses.
 * The pipeline's own table has no r32f entry (its MRT surfaces are all rgba),
 * and a single-channel 32-bit target costs four bytes, not eight.
 */
const FORMAT_BYTES_PER_SAMPLE = Object.freeze({ rgba16f: 8, r32f: 4 })

/** What one G-buffer sample costs across its four colour attachments. */
function gbufferBytesPerSample() {
  let total = 0
  for (const tex of ownItems(GBUF_TEXTURES)) total += FORMAT_BYTES_PER_SAMPLE[tex.format]
  return total
}

const GBUF_BYTES_PER_SAMPLE = gbufferBytesPerSample()
const ALL_TEXTURES = [...ownItems(GBUF_TEXTURES), ...ownItems(PLANAR_GBUF_TEXTURES), ...ownItems(WORK_TEXTURES)]

/**
 * The createTexture() spec of one of ALL_TEXTURES. On WebGPU a fullscreen
 * target is created with rowOrder 'top-down', which is how it holds its rows,
 * so that the backend's readPixels() returns it top row first like every other
 * target. Every other texture holds its bottom row first on both backends.
 * `shadowed`: the depth of a G-buffer holds the shares of the lights that cast shadows as well.
 */
function textureSpec(tex, width, height, shaderLang, shadowed) {
  const format = tex.format === 'r32f' ? depthFormat(shadowed) : tex.format
  const spec = { width, height, format, usage: ['render', 'sample', 'copySrc'] }
  if (tex.fullscreen && shaderLang === 'wgsl') spec.rowOrder = 'top-down'
  return spec
}

function createSceneTexture(backend, created, id, spec, cube = false) {
  const texTable = readTable(backend, 'textures')
  const previous = texTable?.get ? Reflect.apply(texTable.get, texTable.table, [id]) : undefined
  try {
    if (cube) backend.createCubeTexture(id, spec)
    else backend.createTexture(id, spec)
  } catch (error) {
    // Include a newly registered target in rollback even if initialization failed.
    const afterTable = readTable(backend, 'textures')
    const current = afterTable?.get ? Reflect.apply(afterTable.get, afterTable.table, [id]) : undefined
    if (current && current !== previous) appendOwnArrayItem(created, id)
    throw error
  }
  appendOwnArrayItem(created, id)
}

/**
 * WebGPU's sampler for the reflection probe reads its filtered mip chain.
 * WebGL2 takes its filter from the texture and ignores this.
 */
const PROBE_SAMPLER_TYPES = Object.freeze({ u_probeSampler: 'mipmap' })

/**
 * One deferred-lighting pass, built once and rewritten in place each frame.
 *
 * The three variants — the main view, the mirrored planar view, and each probe
 * face — run one program over different G-buffers into different targets. What
 * is fixed for the life of a variant is set here; the program, the two swappable
 * inputs and the whole uniform block are the caller's.
 *
 * Input key ORDER is load-bearing on WebGL2, which assigns texture units in
 * insertion order, so it matches what these passes have always declared.
 * @param {string} id - Pass id
 * @param {object} gbuf - colorN -> texture id map of the G-buffer to light
 * @param {string} target - Texture the lit result is written to
 * @param {number} [cubeFace] - Cube face index; omitted for a 2D target
 * @returns {{pass: object, lightCount: number}} Reusable state; lightCount is
 *   how many light slots the uniform block currently carries
 */
function lightingPassState(id, gbuf, target, cubeFace) {
  const pass = {
    id,
    program: null,
    inputs: {
      u_albedoMetallic: gbuf.color0,
      u_normalRoughness: gbuf.color1,
      u_positionEmission: gbuf.color2,
      u_depth: gbuf.color3,
      u_ssao: 'scene_albedo_fallback',
      u_envTexture: 'scene_albedo_fallback',
      u_reflectionProbe: REFLECTION_PROBE_FALLBACK
    },
    outputs: { color0: target },
    drawBuffers: 1
  }
  // Inserted here, between drawBuffers and clear, so a probe face's descriptor
  // enumerates exactly as it did when it was rebuilt per frame.
  if (cubeFace !== undefined) pass.cubeFace = cubeFace
  pass.clear = true
  pass.uniforms = {}
  pass.samplerTypes = PROBE_SAMPLER_TYPES
  return { pass, lightCount: -1 }
}

let generations = 0

/**
 * Maximum unshadowed direct lighting shader variants kept per renderer lifecycle
 * (matching the 8 output surfaces o0..o7). Bounds retained GPU programs while
 * eliminating steady-state compile churn across alternating multi-scene light counts.
 */
const MAX_DIRECT_LIGHTING_PROGRAMS = 8

function specsEqual(a, b, seen = null) {
  if (Object.is(a, b)) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  const aArr = Array.isArray(a)
  if (aArr !== Array.isArray(b)) return false
  if (!seen) seen = new WeakMap()
  let seenForA = WEAK_MAP_GET.call(seen, a)
  if (seenForA && SET_HAS.call(seenForA, b)) return true
  if (!seenForA) {
    seenForA = new Set()
    WEAK_MAP_SET.call(seen, a, seenForA)
  }
  SET_ADD.call(seenForA, b)
  if (aArr) {
    const lenA = a.length
    const lenB = b.length
    if (!Number.isSafeInteger(lenA) || lenA < 0 || lenA > MAX_ARRAY_LENGTH || lenA !== lenB) return false
    for (let i = 0; i < lenA; i++) {
      const hasA = Object.hasOwn(a, i)
      const hasB = Object.hasOwn(b, i)
      if (hasA !== hasB) return false
      if (hasA && !specsEqual(a[i], b[i], seen)) return false
    }
    return true
  }
  const keysA = Object.keys(a)
  const keysB = Object.keys(b)
  if (keysA.length !== keysB.length) return false
  for (let i = 0; i < keysA.length; i++) {
    const key = keysA[i]
    if (!Object.hasOwn(a, key) || !Object.hasOwn(b, key) || !specsEqual(a[key], b[key], seen)) return false
  }
  return true
}

function mergeBatchSpec(specs, id, spec) {
  if (!MAP_HAS.call(specs, id)) {
    MAP_SET.call(specs, id, spec)
    return true
  }
  if (!specsEqual(MAP_GET.call(specs, id), spec)) {
    throw new Error(`Incompatible scene program spec for '${id}'`)
  }
  return false
}

function collectPreviousSurfaces(environment, meshNodes, forwardNodes, materials) {
  let names = null
  const add = (surface) => {
    if (typeof surface !== 'string' || surface.length === 0) return
    if (!names) names = new Set()
    SET_ADD.call(names, surface)
  }
  if (ownProp(environment, 'previousFrame') === true) {
    add(ownProp(environment, 'surface'))
  }
  const hasMaterials = isPlainObject(materials)
  const lists = [meshNodes, forwardNodes]
  for (let l = 0; l < lists.length; l++) {
    const list = lists[l]
    const listLen = safeArrayLength(list)
    for (let i = 0; i < listLen; i++) {
      if (!Object.hasOwn(list, i)) continue
      const node = list[i]
      if (!isPlainObject(node)) continue
      const materialId = ownProp(node, 'materialId')
      const hasValidMatId = (typeof materialId === 'string' && materialId.length > 0) ||
        (typeof materialId === 'number' && Number.isFinite(materialId))
      const rawMat = (hasValidMatId && hasMaterials && Object.hasOwn(materials, materialId))
        ? materials[materialId]
        : undefined
      const mat = isPlainObject(rawMat) ? rawMat : null
      const rawAlbedoSurface = mat ? ownProp(mat, 'albedoSurface') : undefined
      const nodeSurface = typeof rawAlbedoSurface === 'string' && rawAlbedoSurface.length > 0
        ? rawAlbedoSurface
        : null
      const nodePrevious = nodeSurface !== null && ownProp(mat, 'previousFrame') === true
      const instances = ownProp(node, 'instances')
      if (Array.isArray(instances)) {
        const instLen = safeArrayLength(instances)
        for (let k = 0; k < instLen; k++) {
          if (!Object.hasOwn(instances, k)) continue
          const record = instances[k]
          if (!isPlainObject(record)) continue
          const rawRecSurface = Object.hasOwn(record, 'albedoSurface') ? record.albedoSurface : undefined
          const recSurface = rawRecSurface !== undefined
            ? (typeof rawRecSurface === 'string' && rawRecSurface.length > 0 ? rawRecSurface : null)
            : nodeSurface
          if (!recSurface) continue
          const rawRecPrev = Object.hasOwn(record, 'previousFrame') ? record.previousFrame : undefined
          const recPrevious = rawRecPrev !== undefined
            ? rawRecPrev === true
            : (rawRecSurface === undefined && nodePrevious)
          if (recPrevious) add(recSurface)
        }
      } else if (nodePrevious) {
        add(nodeSurface)
      }
    }
  }
  return names
}

export class SceneRenderer {
  constructor(backend, existingPipeline) {
    this.backend = backend
    this.pipeline = existingPipeline
    this.meshRenderer = new MeshRenderer(backend)
    // Shares the mesh renderer's geometry cache: the bounding box every volume
    // rasterizes is an ordinary primitive.
    this.volumeRenderer = new VolumeRenderer(this.meshRenderer)
    this.gbufferConfig = null
    this._shaderLang = backend?.device ? 'wgsl' : 'glsl'
    this._width = 0
    this._height = 0
    this._initialized = false
    // The programs that compile while frames are drawn: see _renewPrograms().
    this._lightingPrograms = new Map()
    this._lightingProgram = null
    this._lastLightCount = undefined
    this._instancedMeshProgram = null
    this._instancedMeshProgramCompiled = false
    this._lifecycleEpoch = 0
    this._programRevision = 0
    this._disposedAtEpoch = -1
    this._frameIndex = 0
    // Which textures cannot have changed. gi() keeps their mean colors.
    this._still = new StillSurfaces(existingPipeline)
    // What gi() adds, and its lighting passes. Null in a scene without gi().
    this._gi = null
    this._giLighting = null
    this._giSequenceTrees = null
    this._giSourceToken = null
    // The maps of the lights that cast shadows, shared by an installed sequence.
    this._shadows = null
    this._shadowSequenceTrees = null
    this._alternateDepths = null
    // Whether the depth of the G-buffers has room for the shares of the lights that cast shadows.
    this._holdsShares = false
    // Settles when the frame that is being drawn ends. Null between frames.
    this._frameTurn = null
    // The caller owns the optional Gaussian view and its point resources.
    this.gaussianView = null
    this._probeSize = 0
    this._filteredEnvWidth = 0
    this._filteredEnvHeight = 0
    this._filteredEnvFormat = null
    this._filteredEnvReady = false
    this._filteredEnvOwnerToken = null
    this._filteredEnvLastNoEnvToken = null
    this._filteredEnvSequenceTokens = null
    this._probeInitialized = false
    this._probeNextFace = 0
    this._probeHasGi = false
    this._probeSourceTokens = new WeakMap()
    this._probeSourceToken = null
    this._probePosition = new Float32Array(3)
    // Pre-allocated per-frame view-projection (render loops must not allocate)
    this._viewProj = mat4.create()
    this._orthoView = [0, 0, 0]
    this._orthoMirror = [0, 0, 0]
    this._mirrorTile = {}
    this._reflectionViewProj = mat4.create()
    this._planePoint = new Float32Array(3)
    this._planeNormal = new Float32Array(3)
    this._clipPlane = new Float32Array(4)
    /**
     * The view context a scene render takes its view from. A renderer hands
     * its own over, the one its pipeline's effect passes read, and holds it
     * while it sets each frame's view (ViewContext.hold). Alone, the scene
     * renderer latches a context of its own, through its tree's camera.
     * @type {ViewContext}
     */
    this.viewContext = new ViewContext()
    // The view of the render in flight: a copy of the context's, which the main
    // view reads. A camera write or another frame's view during the render's
    // awaits changes the context, not this copy.
    this._frameView = new ViewContext()
    /**
     * The view of the last scene image a render completed, or null before the
     * first. A renderer gives it to the passes that composite that image.
     * @type {?ViewContext}
     */
    this.presentedView = null
    this._mainView = new MainView()
    this._reflectionCamera = new CameraNode({
      id: '__planar_reflection_camera__',
      position: [0, 0, 0],
      target: [0, 0, 0],
      up: [0, 1, 0]
    })
    this._probeCamera = new CameraNode({
      id: '__scene_reflection_probe_camera__',
      fov: 90,
      near: 0.1,
      far: 1000,
      position: [0, 0, 0],
      target: [0, 0, 1],
      up: [0, -1, 0]
    })
    /**
     * The camera a cubemap export renders each face through. The scene's own
     * camera is never touched: only its position, near and far are borrowed,
     * because a cube face is a 90-degree square view along a world axis.
     */
    this._cubeExportCamera = new CameraNode({
      id: '__scene_cubemap_export_camera__',
      fov: 90,
      near: 0.1,
      far: 1000,
      position: [0, 0, 0],
      target: [0, 0, 1],
      up: [0, 1, 0]
    })
    // Set only between beginCubemapExport() and endCubemapExport(): see
    // beginCubemapExport for why an export captures the probe exactly once.
    this._probeFrozen = false
    this._probeStateBeforeExport = null

    /**
     * Everything a frame hands the backend, built once and rewritten in place.
     *
     * The project bans per-frame allocation in render loops, and this file
     * said so over the view-projection buffers above while rebuilding a frame
     * state, five fullscreen pass descriptors, one more per probe face, and
     * every one of their inputs/outputs/uniform objects on each tick. The mesh
     * and volume renderers already reuse their per-node passes; these are the
     * rest of the frame.
     *
     * Only two things reshape any of this, and neither happens in a steady
     * loop: a light count change (which also recompiles the lighting shader,
     * and drops the surplus u_lights[] keys here) and a resize (which
     * reallocates textures, not descriptors — the ids are stable, so the
     * descriptors survive it untouched).
     */
    this._frameState = {
      // The passes of this frame come from the scene renderer, not from an
      // effect definition. WebGL2 applies the pass fields it does not read
      // for an effect pass, and reads a typed array as a vector uniform, only
      // for them (see WebGL2Backend.executePass and bindUniforms).
      scenePasses: true,
      frameIndex: 0,
      time: 0,
      globalUniforms: { u_time: 0, u_resolution: [0, 0], u_extendedColor: 0 },
      surfaces: {},
      writeSurfaces: {},
      screenWidth: 0,
      screenHeight: 0
    }
    // The names currently present in frameState.surfaces, and the buffer next
    // frame fills. A name the pipeline has stopped publishing has to be
    // deleted from the reused map rather than left to resolve against a
    // destroyed texture; the two arrays swap each frame so the bookkeeping
    // allocates nothing.
    this._surfaceNames = []
    this._surfaceNamesScratch = []
    /**
     * The flat grey settings.sky and settings.ground fall back to.
     *
     * It cannot be a frozen constant: the value is settings.ambient, which the
     * scene owns. One buffer serves both uniforms — they take the same value,
     * and a pass only ever reads them.
     */
    this._ambientColor = [0, 0, 0]
    this._fogColor = [0, 0, 0]
    this._identityMatrix = mat4.create()
    this._lightingViewMatrix = mat4.create()
    this._planarLightingViewMatrix = mat4.create()
    // SSAO's tile-local dither offset, (0,0) on every untiled frame.
    this._tileOffset = [0, 0]

    this._ssaoPass = {
      id: 'scene_ssao_pass',
      program: 'scene_ssao',
      inputs: {
        u_normalRoughness: 'scene_gbuf_normal_roughness',
        u_positionEmission: 'scene_gbuf_position_emission',
        u_depth: 'scene_gbuf_depth'
      },
      outputs: { color: 'scene_ssao' },
      clear: true,
      uniforms: {
        u_viewProj: this._viewProj,
        u_cameraPos: DEFAULT_CAMERA_POSITION,
        u_radius: 0.75,
        // The SSAO kernel-rotation hash seeds from the fragment coordinate,
        // which is tile-local under tiled export — without the tile's pixel
        // offset each tile re-dithers with a different phase. (0,0) leaves
        // untiled output byte-identical.
        u_tileOffset: this._tileOffset
      }
    }

    this._lightingPassState = lightingPassState(
      'scene_lighting', GBUF_OUTPUTS, 'scene_lit_color')
    this._planarLightingPassState = lightingPassState(
      'scene_planar_lighting', PLANAR_GBUF_OUTPUTS, 'scene_planar_lit')
    this._probeLightingPassStates = mapItems(CUBE_FACES, (_, face) => lightingPassState(
      `scene_probe_lighting_face_${face}`,
      PROBE_GBUF_OUTPUTS,
      REFLECTION_PROBE_TEXTURE,
      face
    ))

    this._ssrPass = {
      id: 'scene_ssr_pass',
      program: 'scene_ssr',
      inputs: {
        u_litColor: 'scene_lit_color',
        u_albedoMetallic: 'scene_gbuf_albedo_metallic',
        u_normalRoughness: 'scene_gbuf_normal_roughness',
        u_positionEmission: 'scene_gbuf_position_emission',
        u_depth: 'scene_gbuf_depth',
        u_planarReflection: 'scene_albedo_fallback'
      },
      outputs: { color: 'scene_reflect_color' },
      clear: true,
      uniforms: {
        u_viewProj: this._viewProj,
        u_reflectionViewProj: this._reflectionViewProj,
        u_cameraPos: DEFAULT_CAMERA_POSITION,
        u_reflStrength: 1,
        u_planarEnabled: 0,
        u_planePoint: this._planePoint,
        u_planeNormal: this._planeNormal
      }
    }

    this._environmentPass = {
      id: 'scene_environment_linear',
      program: 'scene_present',
      inputs: { u_texture: null },
      outputs: { color: FILTERED_ENV_TEXTURE },
      clear: true,
      uniforms: {}
    }

    this._presentPass = {
      id: 'scene_tonemap_present',
      program: 'scene_tonemap_present',
      inputs: { u_texture: 'scene_lit_color' },
      outputs: { color: 'screen' },
      clear: true,
      uniforms: { u_exposure: 1, u_sceneWindow: [0, 0, 1, 1] }
    }
  }

  /**
   * Refuse a device whose colour-attachment budget cannot hold the G-buffer.
   *
   * The 2D pipeline handles an over-budget MRT pass by demoting trailing
   * rgba32f attachments to rgba16f (Pipeline.applyMrtFormatBudget, measured
   * against `backend.capabilities.maxColorBytesPerSample`). The scene
   * G-buffer has nothing to demote — three rgba16f plus an r32f depth is
   * already the minimum the deferred shaders can reconstruct from — and it
   * bypasses that pass entirely, because these textures are created here
   * rather than declared in the pipeline's graph.
   *
   * So the budget is checked instead of trimmed. Without this the framebuffer
   * simply comes back FRAMEBUFFER_UNSUPPORTED on every frame, one console warn
   * at a time, with nothing on screen and no statement of why; a throw out of
   * initialize() surfaces through compile() where a host can report it.
   *
   * With shadows the depth has a second channel, which makes 32 bytes. No backend
   * reports a budget between the two: WebGL2 measures 16, 32 or more, and WebGPU
   * guarantees 32.
   * @private
   */
  _assertColorBudget() {
    const budget = this.backend?.capabilities?.maxColorBytesPerSample
    if (typeof budget !== 'number' || budget >= GBUF_BYTES_PER_SAMPLE) return
    let formats = ''
    for (const tex of ownItems(GBUF_TEXTURES)) formats += (formats ? ' + ' : '') + tex.format
    throw new Error(
      `Scene G-buffer pass '${SCENE_GBUFFER_PASS_ID}' needs ` +
      `${GBUF_BYTES_PER_SAMPLE} bytes per sample across ${GBUF_TEXTURES.length} ` +
      `colour attachments (${formats}), but this device allows ${budget}. ` +
      'The deferred scene renderer cannot run here; its attachment formats are ' +
      'already at the minimum the lighting pass can reconstruct from.'
    )
  }

  async initialize(width, height, deferPrograms = false) {
    this._assertColorBudget()
    const nextConfig = new GBufferConfig(width, height)
    const epoch = ++this._lifecycleEpoch
    this._renewPrograms()
    this._filteredEnvSequenceTokens = null
    this._releaseFilteredEnvironment()

    if (!this.backend) {
      this._width = width
      this._height = height
      this.gbufferConfig = nextConfig
      this._initialized = true
      return
    }

    const createdTextures = []
    const compiledPrograms = []
    this._basePrograms = new Set()
    this._winding = new WeakMap()
    this._windingPlans = new WeakMap()
    try {
      // Create G-buffer and work textures
      this._holdsShares = false
      for (const tex of ownItems(ALL_TEXTURES)) {
        createSceneTexture(this.backend, createdTextures, tex.id, textureSpec(tex, width, height, this._shaderLang, false))
      }
      if (typeof this.backend.createCubeTexture === 'function') {
        createSceneTexture(this.backend, createdTextures, REFLECTION_PROBE_FALLBACK, {
          size: 1,
          format: 'rgba8',
          usage: ['sample']
        }, true)
      }

      // Compile static shaders. perBindingUniforms opts scene programs into
      // the WebGPU backend's per-binding struct packing — the mesh pass binds
      // two different uniform structs (vertex matrices + fragment material),
      // and lighting carries an array of light structs; the default shared
      // program-wide buffer can represent neither.
      if (!deferPrograms) {
        const specs = this._baseSpecs(nextConfig, {
          meshes: true, volumes: true, environment: true, ssao: true, reflections: true
        })
        for (const { 0: id, 1: spec } of MAP_ENTRIES.call(specs)) {
          await this.backend.compileProgram(id, spec)
          appendOwnArrayItem(compiledPrograms, id)
          SET_ADD.call(this._basePrograms, id)
        }
      }

      if (epoch !== this._lifecycleEpoch) {
        if (!this._initialized && this._disposedAtEpoch === this._lifecycleEpoch) {
          for (const id of ownItems(compiledPrograms)) {
            try { this._releaseProgram(id) } catch { /* best-effort cleanup */ }
          }
          for (const id of ownItems(createdTextures)) {
            try { this.backend.destroyTexture(id) } catch { /* best-effort cleanup */ }
          }
        }
        return
      }

      this._width = width
      this._height = height
      this.gbufferConfig = nextConfig
      this._initialized = true
    } catch (error) {
      this._initialized = false
      for (const id of ownItems(compiledPrograms)) {
        try { this._releaseProgram(id) } catch { /* preserve original init error */ }
      }
      for (const id of ownItems(createdTextures)) {
        try { this.backend.destroyTexture(id) } catch { /* preserve original init error */ }
      }
      throw error
    }
  }

  resize(width, height) {
    if (!Number.isSafeInteger(width) || width < 1 || !Number.isSafeInteger(height) || height < 1) {
      throw new RangeError(`SceneRenderer resize dimensions must be positive safe integers, got ${formatDiagnosticValue(width)}x${formatDiagnosticValue(height)}`)
    }
    this._resizeTargets(width, height)
    this._width = width
    this._height = height
  }

  _resizeTargets(width, height) {
    const prevWidth = this.gbufferConfig?.width
    const prevHeight = this.gbufferConfig?.height
    if (this.gbufferConfig) this.gbufferConfig.resize(width, height)
    if (!this.backend || !this._initialized) return

    // Recreate textures at new size
    this._clearAlternateDepths()
    try {
      for (const tex of ownItems(ALL_TEXTURES)) {
        this.backend.destroyTexture(tex.id)
        this.backend.createTexture(tex.id, textureSpec(tex, width, height, this._shaderLang, this._holdsShares))
      }
    } catch (error) {
      if (this.gbufferConfig && Number.isSafeInteger(prevWidth) && Number.isSafeInteger(prevHeight)) {
        try { this.gbufferConfig.resize(prevWidth, prevHeight) } catch { /* preserve allocation error */ }
      }
      throw error
    }
  }

  /**
   * @param {SceneTree} sceneTree - Scene to draw
   * @param {Clock} clock - Supplies elapsed time
   * @param {string} [target='screen'] - Texture to present into. Scene
   *   programs pass a pipeline surface so 2D effects can consume the result.
   * @param {?{offset: number[], fullResolution: number[]}} [tileRegion=null] -
   *   The region set on the canvas for tiled hi-res export, or null for a full
   *   frame. The same object the 2D pipeline is given; the scene turns it into
   *   a camera sub-frustum rather than a fragment-coordinate shift.
   * @param {?CameraNode} [cameraOverride=null] - View to render instead of the
   *   main view. Cubemap export passes one camera per cube face; the scene
   *   tree is left untouched so the live view survives a capture.
   */
  /**
   * @param {?((name: string) => (string|null|undefined))} [previousSurface=null] -
   *   Optional lookup returning the protected frame-start read texture ID for
   *   an explicitly marked previous-frame surface input.
   */
  render(sceneTree, clock, target = 'screen', tileRegion = null, cameraOverride = null, previousSurface = null) {
    return this._inTurn(() => this._renderFrame(sceneTree, clock, target, tileRegion, cameraOverride, previousSurface))
  }

  /**
   * Draw one frame after the frames that were asked for before it. A frame waits
   * for its programs, and those, the view and the state of gi() belong to the
   * renderer. Disposal drops the frames that still wait.
   * @param {() => Promise<void>} draw
   */
  async _inTurn(draw) {
    const epoch = this._lifecycleEpoch
    while (this._frameTurn) {
      await this._frameTurn
      if (epoch !== this._lifecycleEpoch) return
    }
    let end
    const turn = this._frameTurn = new Promise(resolve => { end = resolve })
    try {
      await draw()
    } finally {
      if (this._frameTurn === turn) this._frameTurn = null
      end()
    }
  }

  async _renderFrame(sceneTree, clock, target, tileRegion, cameraOverride, previousSurface = null) {
    if (!this._initialized || !this.backend) return
    const treeMethods = readSceneTreeMethods(sceneTree)
    if (!treeMethods) {
      throw new TypeError('SceneRenderer.render requires a SceneTree')
    }

    const camera = cameraOverride || this._mainView
    let width = this._width
    let height = this._height
    const time = clock?.elapsed || 0

    // The frame's view. A renderer that holds the view context has latched it
    // for this frame; otherwise it is latched here, through the tree's camera.
    // The render takes a copy, because it awaits below and the context can
    // change meanwhile.
    //
    // The tile is written on EVERY frame, null included, so a tile set for
    // one export can never leak into a later untiled frame. Everything that
    // projects the main view — the mesh and volume G-buffer fills, the
    // mirrored planar view, and the view-projection SSAO and SSR reconstruct
    // through — reads this camera, so this tiles all of them. The reflection
    // probe deliberately does NOT: see _renderReflectionProbe.
    const view = this._frameView
    // A cube face already latched its own view before aiming the export camera.
    if (cameraOverride !== this._cubeExportCamera) {
      if (!this.viewContext.held) this.viewContext.latch(width, height, tileRegion, sceneTree.camera)
      view.copyFrom(this.viewContext)
    }
    if (cameraOverride) cameraOverride.tile = resolveTile(tileRegion, width, height)
    else this._mainView.readFrom(view, sceneTree)

    // Finish all builds before beginFrame(). A live edit during any build
    // can change the set of passes, so plan again after the await. The
    // ordinary frame has no async work between planning and drawing.
    const epoch = this._lifecycleEpoch
    if (sceneTree.hasReplicateNodes) {
      const capture = cameraOverride === this._cubeExportCamera && this._probeStateBeforeExport
      const pending = capture?.scatterFrame ?? sceneTree.readScatterFrame?.(this.pipeline)
      const frame = pending ? await pending : undefined
      if (epoch !== this._lifecycleEpoch) return
      if (capture && frame) capture.scatterFrame = frame
      sceneTree.expandReplicatedInstances(undefined, frame)
    }
    const extended = target !== 'screen' && this.pipeline?.graph?.gamut === 'p3'
    let meshNodes, volumeNodes, lights, settings, materials
    for (;;) {
      const meshes = Reflect.apply(treeMethods.getMeshNodes, sceneTree, [])
      const volumes = Reflect.apply(treeMethods.getVolumeNodes, sceneTree, [])
      meshNodes = Array.isArray(meshes) ? meshes : []
      volumeNodes = Array.isArray(volumes) ? volumes : []
      const rawLights = readObjectProperty(sceneTree, 'lights')
      lights = Array.isArray(rawLights) ? rawLights : []
      const rawSettings = readObjectProperty(sceneTree, 'settings')
      settings = isPlainObject(rawSettings) ? rawSettings : {}
      const rawMaterials = readObjectProperty(sceneTree, 'materials')
      materials = isPlainObject(rawMaterials) ? rawMaterials : {}
      const batch = this._plan(sceneTree, null, extended, cameraOverride === this._cubeExportCamera, meshNodes, volumeNodes)
      if (!MAP_SIZE.call(batch.specs) && !batch.extend.length) {
        this._accept(batch.accept)
        break
      }
      const programs = await this._stage(batch)
      if (!programs || epoch !== this._lifecycleEpoch) {
        programs?.discard()
        return
      }
      programs.install()
    }
    const split = partitionMeshes(meshNodes, materials)
    if (split) meshNodes = split.opaque
    const reflStrength = settings.reflections ?? 1
    const probeActive = reflStrength > 0 && this._prepareReflectionProbe(settings)
    if (probeActive) this._ensureReflectionProbeResources(this._resolvedProbeSize)
    const shadowed = hasAnyShadowCaster(lights)
    const giNode = sceneTree.gi ?? null
    const giActive = giNode !== null && giNode.intensity > 0
    if (this._giSequenceTrees && !WEAK_SET_HAS.call(this._giSequenceTrees, sceneTree)) this._giSequenceTrees = null
    if (this._gi && !this._giSequenceTrees &&
        (this._gi.mode !== giNode?.mode || (!giActive && !this._gi.fits(shadowed)))) this._releaseGi()
    if (!this._initialized || !this.backend || epoch !== this._lifecycleEpoch) return
    if (!shadowed && !giActive) this._useLightingProgram(Math.max(lights.length, 1))
    if (width !== this._width || height !== this._height) {
      // A resize while the programs compiled replaced every target.
      width = this._width
      height = this._height
      view.latch(width, height, tileRegion, view.camera)
      if (cameraOverride) cameraOverride.tile = resolveTile(tileRegion, width, height)
      else this._mainView.readFrom(view, sceneTree)
    }
    // SSAO and reflections sample neighbours across tile edges wherever
    // geometry writes depth. Keep the margin bounded and crop at presentation.
    const crop = this._presentPass.uniforms.u_sceneWindow
    crop[0] = crop[1] = 0
    crop[2] = crop[3] = 1
    const tile = camera.tile
    if (!cameraOverride && tile && ((settings.ssao ?? 1) > 0 || reflStrength > 0) &&
        (meshNodes.length > 0 || volumeNodes.length > 0)) {
      const { x, y, fullWidth, fullHeight } = tile
      if (Number.isSafeInteger(x) && Number.isSafeInteger(y) &&
          Number.isSafeInteger(fullWidth) && Number.isSafeInteger(fullHeight) &&
          x >= 0 && y >= 0 && x + width <= fullWidth && y + height <= fullHeight) {
        const limit = this.backend.capabilities?.maxTextureSize ?? 4096
        const margin = 64
        const w = Math.max(width, Math.min(width + 2 * margin, fullWidth, limit))
        const h = Math.max(height, Math.min(height + 2 * margin, fullHeight, limit))
        const left = Math.max(0, Math.min(x - Math.floor((w - width) / 2), fullWidth - w))
        const bottom = Math.max(0, Math.min(y - Math.floor((h - height) / 2), fullHeight - h))
        // The deferred WGSL targets store the top row first.
        crop[0] = (x - left) / w
        crop[1] = (this._shaderLang === 'wgsl' ? bottom + h - y - height : y - bottom) / h
        crop[2] = width / w
        crop[3] = height / h
        camera.tile = resolveTile({ offset: [left, bottom], fullResolution: [fullWidth, fullHeight] }, w, h)
        width = w
        height = h
      }
    }
    if (this.gbufferConfig.width !== width || this.gbufferConfig.height !== height) {
      this._resizeTargets(width, height)
    }
    // Probe, mirror and shadow views must see the same billboard as the main view.
    this.meshRenderer.billboardView = camera.getViewMatrix()
    const gi = giActive ? this._gi : null
    if (gi) {
      // Equal bodies and a missing loop do not identify the scene that produced the hits.
      const token = this._giSequenceTrees ? this._probeTokenFor(sceneTree) : null
      if (token !== this._giSourceToken) gi.forget()
      this._giSourceToken = token
      gi.prepare(giNode, meshNodes, materials, camera, width, height, cameraOverride === this._cubeExportCamera, {
        volumeNodes,
        meshRenderer: this.meshRenderer,
        loop: gi.world ? sceneTree.loopBoxes?.() ?? null : null,
        lightCount: Math.max(lights.length, 1),
        shadowed,
        environment: Boolean(sceneTree.environment)
      })
      gi.allocate()
    }
    if (this._shadowSequenceTrees && !WEAK_SET_HAS.call(this._shadowSequenceTrees, sceneTree)) this._setShadowSequence(null)
    if (!shadowed) this._releaseShadows(this._shadowSequenceTrees !== null)
    this._holdShares(shadowed)
    const shadows = shadowed ? this._shadows : null
    if (shadows) {
      shadows.prepare(lights, meshNodes, volumeNodes, this.meshRenderer)
      shadows.allocate()
    }

    // Rewritten in place: one frame state for the life of the renderer. See
    // the constructor.
    const frameState = this._frameState
    frameState.frameIndex = this._frameIndex++
    frameState.time = time
    // Scene programs outlive graph recompiles. Keep the texture handoff
    // in the current graph's working space, including all faces of a probe.
    if (frameState.globalUniforms.u_extendedColor !== Number(extended)) {
      this._probeInitialized = false
      this._probeNextFace = 0
      this._probeSourceToken = null
      frameState.globalUniforms.u_extendedColor = Number(extended)
    }
    // Nor may the probe keep faces from before gi() started or ended.
    if (this._probeHasGi !== giActive) {
      this._probeInitialized = false
      this._probeNextFace = 0
      this._probeSourceToken = null
      this._probeHasGi = giActive
    }
    // Nor may a different scene tree reuse faces captured for a prior tree on
    // the shared cubemap target. Token identity avoids retaining dead trees.
    const probeToken = probeActive ? this._probeTokenFor(sceneTree) : null
    if (probeActive && probeToken !== this._probeSourceToken) {
      this._probeFrozen = false
      this._probeInitialized = false
      this._probeNextFace = 0
      this._probeSourceToken = null
    }
    frameState.globalUniforms.u_time = time
    frameState.globalUniforms.u_resolution[0] = width
    frameState.globalUniforms.u_resolution[1] = height
    frameState.screenWidth = width
    frameState.screenHeight = height

    // Expose the pipeline's surfaces (read side) so scene passes can bind
    // global_oN. The scene renders at its chain's place in the program, so a
    // surface that an earlier chain wrote this frame has that write as its
    // read side, and any other surface has the previous frame's.
    //
    // The map is reused, so a name the pipeline has stopped publishing (a
    // recompile with fewer surfaces) has to be removed rather than left to
    // resolve against a destroyed texture.
    const surfaces = frameState.surfaces
    const previousNames = this._surfaceNames
    const currentNames = this._surfaceNamesScratch
    let count = 0
    const pipelineSurfaces = this.pipeline?.surfaces
    if (pipelineSurfaces) {
      for (const { 0: name, 1: surface } of pipelineSurfaces) {
        const tex = this.backend.textures?.get?.(surface.read)
        if (!tex) continue
        surfaces[name] = tex
        setOwnProperty(currentNames, count++, name)
      }
    }

    const pruneStaleSurfaces = (dropPrevious) => {
      if (dropPrevious) {
        let kept = 0
        for (let i = 0; i < count; i++) {
          const name = currentNames[i]
          if (name.startsWith(PREVIOUS_SURFACE_PREFIX)) delete surfaces[name]
          else setOwnProperty(currentNames, kept++, name)
        }
        count = kept
      }
      currentNames.length = count
      for (let i = 0; i < previousNames.length; i++) {
        const name = previousNames[i]
        let live = false
        for (let j = 0; j < count; j++) {
          if (currentNames[j] === name) { live = true; break }
        }
        if (!live) delete surfaces[name]
      }
      // Swap rather than copy: next frame's scratch is this frame's record.
      this._surfaceNames = currentNames
      this._surfaceNamesScratch = previousNames
    }

    const rawEnv = readObjectProperty(sceneTree, 'environment')
    const environment = isPlainObject(rawEnv) ? rawEnv : null
    const environmentSurface = environment ? ownProp(environment, 'surface') : undefined
    const environmentIsPrevious = ownProp(environment, 'previousFrame') === true
    let previousEnvironmentId = null
    try {
      if (environmentIsPrevious && (typeof environmentSurface !== 'string' || environmentSurface.length === 0)) {
        throw new Error('Previous-frame environment requires a surface name')
      }
      const requiredPrevious = collectPreviousSurfaces(environment, meshNodes, split?.forward, materials)
      if (requiredPrevious) {
        SET_FOR_EACH.call(requiredPrevious, name => {
          if (typeof previousSurface !== 'function') {
            throw new Error(`Previous-frame surface '${name}' requires a previousSurface lookup`)
          }
          const texId = previousSurface(name)
          if (typeof texId !== 'string' || texId.length === 0) {
            throw new Error(`Previous-frame surface '${name}' is unavailable`)
          }
          const texTable = readTable(this.backend, 'textures')
          const tex = texTable?.get ? Reflect.apply(texTable.get, texTable.table, [texId]) : undefined
          if (!tex) {
            throw new Error(`Previous-frame surface '${name}' texture '${texId}' is unavailable`)
          }
          const key = surfaceBindingKey(name, true)
          surfaces[key] = tex
          setOwnProperty(currentNames, count++, key)
          if (environmentIsPrevious && environmentSurface === name) {
            previousEnvironmentId = texId
          }
        })
      }
    } catch (error) {
      pruneStaleSurfaces(true)
      throw error
    }
    pruneStaleSurfaces(false)

    // Scene lighting samples the environment surface's read side. Keep its author
    // surface's filtering policy intact: only this scene-owned copy receives
    // box-filtered mips for rough specular integration.
    const treeToken = this._probeTokenFor(sceneTree)
    const environmentSourceId = environment
      ? (environmentIsPrevious
        ? previousEnvironmentId
        : this.pipeline?.surfaces?.get(environmentSurface)?.read)
      : null
    const envTexTable = environmentSourceId ? readTable(this.backend, 'textures') : null
    const source = envTexTable?.get ? Reflect.apply(envTexTable.get, envTexTable.table, [environmentSourceId]) : null
    const environmentBindingKey = environment
      ? surfaceBindingKey(environmentSurface, environmentIsPrevious)
      : null
    this._filteredEnvReady = false
    if (source) {
      const format = extended ? 'rgba16f' : source.format
      if (source.width !== this._filteredEnvWidth ||
          source.height !== this._filteredEnvHeight ||
          format !== this._filteredEnvFormat) {
        this.backend.destroyTexture(FILTERED_ENV_TEXTURE)
        this._filteredEnvWidth = 0
        this._filteredEnvHeight = 0
        this._filteredEnvFormat = null
        this._filteredEnvOwnerToken = null
        this.backend.createTexture(FILTERED_ENV_TEXTURE, {
          width: source.width,
          height: source.height,
          format,
          mipmaps: true,
          usage: ['render', 'sample', 'copyDst']
        })
        this._filteredEnvWidth = source.width
        this._filteredEnvHeight = source.height
        this._filteredEnvFormat = format
      }
      if (extended) {
        this._environmentPass.inputs.u_texture = `global_${environmentBindingKey}`
      } else {
        this.backend.copyTexture(environmentSourceId, FILTERED_ENV_TEXTURE)
        this.backend.generateSceneSpecularMipmaps(FILTERED_ENV_TEXTURE)
      }
      this._filteredEnvReady = true
      this._filteredEnvOwnerToken = treeToken
      this._filteredEnvLastNoEnvToken = null
    } else if (this._filteredEnvWidth > 0) {
      const inSequence = this._filteredEnvSequenceTokens !== null
      const keepFilteredEnv = !environment &&
        treeToken !== this._filteredEnvOwnerToken &&
        (inSequence
          ? SET_HAS.call(this._filteredEnvSequenceTokens, treeToken)
          : treeToken !== this._filteredEnvLastNoEnvToken)
      if (keepFilteredEnv) {
        if (!inSequence) this._filteredEnvLastNoEnvToken = treeToken
      } else {
        if (inSequence && !SET_HAS.call(this._filteredEnvSequenceTokens, treeToken)) {
          this._filteredEnvSequenceTokens = null
        }
        this._releaseFilteredEnvironment()
      }
    }

    // Bracket all scene passes in a backend frame. WebGL2 treats this as
    // cosmetic; WebGPU allocates its command encoder in beginFrame() and
    // submits in endFrame() — without the bracket every pass dereferences a
    // null encoder.
    this.backend.beginFrame(frameState)
    try {
      // Decode before building roughness mips so the box filter integrates
      // radiance. The source is still the 2D chain's encoded read surface.
      if (extended && this._filteredEnvReady) {
        this.backend.executePass(this._environmentPass, frameState)
        this.backend.generateSceneSpecularMipmaps(FILTERED_ENV_TEXTURE)
      }
      this._renderPasses(
        frameState,
        meshNodes,
        volumeNodes,
        materials,
        camera,
        lights,
        settings,
        sceneTree.environment ?? null,
        sceneTree.fog ?? null,
        target,
        width,
        height,
        probeActive,
        gi,
        shadows,
        split?.forward,
        probeToken
      )
      this.backend.endFrame()
    } catch (error) {
      gi?.forget()
      if (probeActive) {
        this._probeInitialized = false
        this._probeNextFace = 0
        this._probeSourceToken = null
      }
      if (typeof this.backend.abortFrame === 'function') {
        try { this.backend.abortFrame() } catch { /* preserve original render error */ }
      }
      throw error
    }

    // The image is complete. The passes that composite it take its view.
    if (!cameraOverride) {
      if (!this.presentedView) this.presentedView = new ViewContext()
      this.presentedView.copyFrom(view)
    }
  }

  /**
   * @private All per-frame pass execution; must contain no awaits, and must
   * not allocate: every descriptor, uniform block and default array it submits
   * is built once (in the constructor, or by the mesh and volume renderers)
   * and rewritten in place here.
   */
  _renderPasses(frameState, meshNodes, volumeNodes, materials, camera, lights, settings, environment, fog, target, width, height, probeActive, gi = null, shadows = null, forward = null, probeToken = null) {
    const reflStrength = settings.reflections ?? 1
    const aspect = width / height
    const reflector = reflStrength > 0
      ? findPlanarReflector(meshNodes)
      : null
    const planarActive = Boolean(
      reflector && this._preparePlanarReflection(reflector, camera, aspect)
    )
    const envSurface = environment ? ownProp(environment, 'surface') : undefined
    const envPrevious = ownProp(environment, 'previousFrame') === true
    const envTexture = environment
      ? (this._filteredEnvReady
        ? FILTERED_ENV_TEXTURE
        : `global_${surfaceBindingKey(envSurface, envPrevious)}`)
      : 'scene_albedo_fallback'
    const envIntensity = environment ? (ownProp(environment, 'intensity') ?? 1) : 0
    const ambient = settings.ambient ?? 0.1
    // One reused buffer behind both defaults — see _ambientColor.
    const ambientColor = this._ambientColor
    ambientColor[0] = ambient
    ambientColor[1] = ambient
    ambientColor[2] = ambient
    const sky = settings.sky ?? ambientColor
    const ground = settings.ground ?? ambientColor
    const background = settings.background ?? DEFAULT_BACKGROUND
    const cameraPosition = camera._position || DEFAULT_CAMERA_POSITION

    const activeViewCount = 1 +
      (planarActive ? 1 : 0) +
      (gi ? (gi.cube ? CUBE_DIRECTIONS : 1) : 0) +
      (shadows ? shadows.count : 0) +
      (probeActive && !this._probeFrozen ? (this._probeInitialized ? 1 : CUBE_FACES.length) : 0)

    const emitters = gi ? gi.emitters : null
    if (gi) gi.drawMeans(frameState)
    // First, because every G-buffer reads them.
    if (shadows) shadows.draw(frameState, this, meshNodes, volumeNodes, materials, emitters, activeViewCount)

    // A frozen probe is still sampled by lighting below; it is only the
    // capture that is skipped. See beginCubemapExport().
    if (probeActive && !this._probeFrozen) {
      this._renderReflectionProbe(
        frameState,
        meshNodes,
        volumeNodes,
        materials,
        lights,
        envTexture,
        envIntensity,
        background,
        sky,
        ground,
        activeViewCount,
        gi,
        shadows
      )
      this._probeSourceToken = probeToken
    }

    // --- 1. Mesh passes ---
    // The fallback albedo is bound on BOTH backends. WGSL needs every
    // declared binding provided; GLSL needs it because the mesh program is
    // shared across passes — a pass that sets the albedo sampler to unit N
    // leaves it there for the next pass, whose unit N may hold a G-buffer
    // texture that pass is writing (sampler-references-attachment feedback,
    // GL error 1282). Binding a texture every pass keeps the sampler unit
    // deterministic.
    const meshPasses = this.meshRenderer.buildMeshPasses(meshNodes, materials, camera, width, height, {
      albedoFallbackTexture: 'scene_albedo_fallback',
      viewCount: activeViewCount,
      frame: frameState.frameIndex,
      emitters
    })
    this._fill(meshPasses, frameState, shadows)

    // --- 1a. Volume passes ---
    // Each volume node rasterizes its bounding box into the SAME four targets
    // with the SAME depth attachment, so the hardware depth test composites
    // volumes against meshes for free on both backends. Depth alone would make
    // the order irrelevant; volumes run after meshes so the clear decision
    // below is deterministic rather than order-dependent.
    //
    // The mirrored G-buffer and each probe face repeat this pairing with their
    // own targets and their own pass id — a volume is a scene node, so every
    // view of the scene draws it.
    const volumePasses = this.volumeRenderer.buildVolumePasses(volumeNodes, materials, camera, width, height, {
      firstClear: meshPasses.length === 0
    })
    this._fill(volumePasses, frameState, shadows)

    // Nothing filled the G-buffer, so zero it directly — the `depth <= 0`
    // no-hit sentinel every downstream pass reads is backed by this clear.
    if (meshPasses.length === 0 && volumePasses.length === 0) {
      clearGBuffer(this.backend, GBUF_OUTPUTS)
    }

    // A planar reflector is a second view of the scene, not a screen-space
    // depth reconstruction. Render from the camera mirrored across the
    // receiver, omit the receiver itself, and clip geometry behind its plane.
    if (planarActive) {
      const planarMeshPasses = this.meshRenderer.buildMeshPasses(
        meshNodes,
        materials,
        this._reflectionCamera,
        width,
        height,
        {
          albedoFallbackTexture: 'scene_albedo_fallback',
          outputs: PLANAR_GBUF_OUTPUTS,
          passId: PLANAR_GBUFFER_PASS_ID,
          excludeNode: reflector,
          clipPlane: this._clipPlane,
          cullMode: 'none',
          viewCount: activeViewCount,
          frame: frameState.frameIndex,
          emitters
        }
      )
      this._fill(planarMeshPasses, frameState, shadows)
      // Volumes are mirrored on the same terms: same camera, same targets, same
      // pass id (hence the same depth buffer), same clip plane. No excludeNode
      // — a reflector is a mesh flag, so a volume can never be the receiver.
      // cullMode stays the renderer's own 'front': the reflection camera is a
      // proper rigid frame, so the mirroring does not flip the box's winding.
      // See VolumeRenderer._passState.
      const planarVolumePasses = this.volumeRenderer.buildVolumePasses(
        volumeNodes,
        materials,
        this._reflectionCamera,
        width,
        height,
        {
          outputs: PLANAR_GBUF_OUTPUTS,
          passId: PLANAR_GBUFFER_PASS_ID,
          clipPlane: this._clipPlane,
          firstClear: planarMeshPasses.length === 0
        }
      )
      this._fill(planarVolumePasses, frameState, shadows)
      if (planarMeshPasses.length === 0 && planarVolumePasses.length === 0) {
        clearGBuffer(this.backend, PLANAR_GBUF_OUTPUTS)
      }
    }

    // View-projection is shared by SSAO reprojection and SSR marching. While
    // tiling this is the TILE's: both passes project world points back into the
    // G-buffer they are reading, and that G-buffer holds only the tile.
    mat4.multiply(this._viewProj, camera.getProjectionMatrix(aspect), camera.getViewMatrix())
    const orthoView = parallelView(camera, this._orthoView)

    // --- 1b. SSAO pass ---
    // u_radius is a WORLD-space radius, so tiling does not rescale it: the
    // kernel is built around the world position the G-buffer stores and
    // reprojected through u_viewProj, which the tile already accounts for.
    // Anchor the kernel rotation to the work tile's origin, including its margin.
    const ssaoStrength = settings.ssao ?? 1
    if (ssaoStrength > 0) {
      const ssaoUniforms = this._ssaoPass.uniforms
      ssaoUniforms.u_cameraPos = cameraPosition
      ssaoUniforms.u_orthoView = orthoView
      ssaoUniforms.u_radius = settings.ssaoRadius ?? 0.75
      this._tileOffset[0] = camera.tile ? camera.tile.x : 0
      this._tileOffset[1] = camera.tile ? camera.tile.y : 0
      this.backend.executePass(this._ssaoPass, frameState)
    }

    if (gi) {
      this._renderGuide(
        frameState,
        gi,
        meshNodes,
        volumeNodes,
        materials,
        lights,
        envTexture,
        envIntensity,
        background,
        sky,
        ground,
        orthoView,
        activeViewCount,
        shadows
      )
    }

    // --- 2. Deferred lighting pass ---
    // (shader ensured before the frame opened — see render())
    const probeTexture = probeActive ? REFLECTION_PROBE_TEXTURE : REFLECTION_PROBE_FALLBACK

    if (planarActive) {
      const planar = gi ? this._giLighting.planar : this._planarLightingPassState
      planar.pass.inputs.u_envTexture = envTexture
      planar.pass.inputs.u_reflectionProbe = probeTexture
      const planarView = typeof this._reflectionCamera?.getViewMatrix === 'function'
        ? this._reflectionCamera.getViewMatrix()
        : this._identityMatrix
      this._planarLightingViewMatrix.set(planarView)
      this._buildLightingUniforms(
        planar,
        this._reflectionCamera._position,
        lights,
        background,
        sky,
        ground,
        0,
        envIntensity,
        probeActive ? 1 : 0,
        0,
        fog,
        this._planarLightingViewMatrix,
        parallelView(this._reflectionCamera, this._orthoMirror)
      )
      if (gi) gi.bind(planar.pass, GI_MODE.area)
      this._light(planar.pass, frameState, gi, shadows)
    }

    const lighting = gi ? this._giLighting.main : this._lightingPassState
    // With SSAO off, u_ssaoStrength is 0 so the shader ignores the sample —
    // any bindable texture satisfies the declaration. Same contract for the
    // environment at intensity 0.
    lighting.pass.inputs.u_ssao = ssaoStrength > 0 ? 'scene_ssao' : 'scene_albedo_fallback'
    lighting.pass.inputs.u_envTexture = envTexture
    lighting.pass.inputs.u_reflectionProbe = probeTexture
    const mainView = typeof camera?.getViewMatrix === 'function'
      ? camera.getViewMatrix()
      : this._identityMatrix
    this._lightingViewMatrix.set(mainView)
    this._buildLightingUniforms(
      lighting,
      cameraPosition,
      lights,
      background,
      sky,
      ground,
      ssaoStrength,
      envIntensity,
      probeActive ? 1 : 0,
      0,
      fog,
      this._lightingViewMatrix,
      orthoView
    )
    if (gi) gi.bind(lighting.pass, GI_MODE.view)
    this._light(lighting.pass, frameState, gi, shadows)
    if (this.gaussianView) {
      if (this.gaussianView.backend !== this.backend) throw new Error('Gaussian view belongs to a different backend')
      this.gaussianView.renderScene(camera, width, height)
    }

    // --- 2b. Reflections ---
    // The existing reflection stage composites the mirrored scene on the
    // explicit planar receiver, then uses SSR only for all other materials.
    // Keeping this in one fullscreen pass preserves WebGPU texture parity.
    //
    // The mirrored G-buffer covers the matching tile of the reflected view.
    // u_reflectionViewProj lands on the same texel as in a full frame.
    // The roughness blur can sample only within the tile.
    //
    // The SSR half cannot be tile-exact, and no projection fixes that: a ray
    // marched off the side of the tile has nothing to hit, because the geometry
    // it would have hit was never rasterized into this tile's G-buffer. The
    // march therefore breaks early and `edgeFade` (10% of the image, now 10% of
    // the TILE) attenuates hits near the border. Reflections seam more widely
    // than SSAO does, exactly as a 24-step screen-space march must. The 2D
    // pipeline accepts the identical trade for its own neighbourhood effects.
    if (reflStrength > 0) {
      const ssr = this._ssrPass
      ssr.inputs.u_planarReflection = planarActive ? 'scene_planar_lit' : 'scene_albedo_fallback'
      ssr.uniforms.u_cameraPos = cameraPosition
      ssr.uniforms.u_orthoView = orthoView
      ssr.uniforms.u_reflStrength = reflStrength
      ssr.uniforms.u_planarEnabled = planarActive ? 1 : 0
      this.backend.executePass(ssr, frameState)
    }

    // --- 3. Present (extended sRGB for P3 chains, tone mapped for SDR) ---
    // Tile-exact by construction: a fullscreen pass over the tile, mapping each
    // of the tile's texels through a per-pixel tone curve. Nothing here reads a
    // neighbour or a screen position, so the tile's output is byte-identical to
    // the corresponding rectangle of a full-frame present of the same input.
    const present = this._presentPass
    present.inputs.u_texture = reflStrength > 0 ? 'scene_reflect_color' : 'scene_lit_color'
    if (forward) {
      const passes = this.meshRenderer.buildMeshPasses(forward, materials, camera, width, height, {
        passId: 'scene_forward', planeCoverage: false, outputs: { color: present.inputs.u_texture }
      })
      const passLen = safeArrayLength(passes)
      const forwardLen = safeArrayLength(forward)
      for (let i = 0; i < passLen; i++) {
        if (!Object.hasOwn(passes, i)) continue
        const pass = passes[i]
        if (!isPlainObject(pass)) continue
        const forwardIndex = ownProp(pass, 'forwardIndex')
        if (!Number.isSafeInteger(forwardIndex) || forwardIndex < 0 || forwardIndex >= forwardLen || !Object.hasOwn(forward, forwardIndex)) continue
        const forwardNode = forward[forwardIndex]
        const materialId = ownProp(forwardNode, 'materialId')
        const mat = isPlainObject(materials) &&
          (typeof materialId === 'string' || typeof materialId === 'number') &&
          Object.hasOwn(materials, materialId)
          ? materials[materialId]
          : null
        const blend = ownProp(mat, 'blend')
        if (!isPlainObject(blend)) continue
        const instanced = ownProp(pass, 'instanceCount') !== undefined
        const deform = ownProp(pass, 'deform')
        const blendMode = ownProp(blend, 'mode')
        const passInputs = ownProp(pass, 'inputs')
        pass.program = deformProgram(forwardId(instanced, Boolean(ownProp(passInputs, 'u_albedoTexture')), Boolean(fog), blendMode), deform)
        pass.drawBuffers = 1
        pass.inputs.u_depth = 'scene_gbuf_depth'
        pass.blend = forwardBlendState(blendMode)
        pass.depthWrite = false
        pass.clear = false
        if (!instanced) pass.uniforms.u_opacity = ownProp(blend, 'opacity')
        pass.uniforms.u_extendedColor = frameState.globalUniforms.u_extendedColor
        if (fog) {
          for (const key of ownItems(['u_fogMode', 'u_fogDistanceMode', 'u_fogColor', 'u_fogNear', 'u_fogFar', 'u_fogDensity'])) {
            pass.uniforms[key] = lighting.pass.uniforms[key]
          }
        }
      }
      this.backend.executePasses(passes, frameState)
    }
    frameState.screenWidth = frameState.globalUniforms.u_resolution[0] = this._width
    frameState.screenHeight = frameState.globalUniforms.u_resolution[1] = this._height
    present.outputs.color = target
    present.uniforms.u_exposure = settings.exposure ?? 1
    this.backend.executePass(present, frameState)
  }

  /**
   * Draw the guide of gi() and leave the light that bounces between its surfaces.
   *
   * The lighting pass writes what each surface sends on: no specular light, no
   * fog, no SSAO, and no glow of a mesh that is an area light.
   */
  _renderGuide(frameState, gi, ...scene) {
    if (gi.cube) {
      for (let i = 0; i < CUBE_DIRECTIONS; i++) {
        gi.turn(i)
        this._lightGuide(frameState, gi, ...ownItems(scene))
        gi.keep(i, frameState)
      }
    } else this._lightGuide(frameState, gi, ...ownItems(scene))
    if (gi.world) this._lightHits(frameState, gi, ...ownItems(scene))
    gi.drawBounce(frameState)
  }

  /**
   * Light what the rays of world light meet, as the guide is lit. No camera takes part in it,
   * so both can stay from the frame before when nothing in them has changed.
   */
  _lightHits(frameState, gi, meshNodes, volumeNodes, materials, lights, envTexture, envIntensity, background, sky, ground, orthoView, viewCount, shadows) {
    const { world } = gi
    const { hits } = this._giLighting
    hits.pass.inputs.u_envTexture = envTexture
    this._buildLightingUniforms(hits, DEFAULT_CAMERA_POSITION, lights, background, sky, ground, 0, envIntensity)
    world.bind(hits.pass)
    if (shadows) {
      shadows.receive(world.tracePass)
      shadows.light(hits.pass)
    }
    if (world.keeps(hits.pass)) return
    world.trace(frameState)
    this._light(hits.pass, frameState, gi, shadows)
    world.hold()
  }

  _lightGuide(frameState, gi, meshNodes, volumeNodes, materials, lights, envTexture, envIntensity, background, sky, ground, orthoView, viewCount, shadows) {
    const { camera, width, height } = gi
    const meshPasses = this.meshRenderer.buildMeshPasses(meshNodes, materials, camera, width, height, {
      albedoFallbackTexture: 'scene_albedo_fallback',
      outputs: GUIDE_GBUF_OUTPUTS,
      passId: GUIDE_GBUFFER_PASS_ID,
      viewCount,
      frame: frameState.frameIndex,
      emitters: gi.emitters
    })
    this._fill(meshPasses, frameState, shadows)
    const volumePasses = this.volumeRenderer.buildVolumePasses(volumeNodes, materials, camera, width, height, {
      outputs: GUIDE_GBUF_OUTPUTS,
      passId: GUIDE_GBUFFER_PASS_ID,
      firstClear: meshPasses.length === 0
    })
    this._fill(volumePasses, frameState, shadows)
    if (meshPasses.length === 0 && volumePasses.length === 0) clearGBuffer(this.backend, GUIDE_GBUF_OUTPUTS)
    if (!gi.gathers) {
      this.backend.executePass(gi.depthPass, frameState)
      return
    }

    const source = this._giLighting.source
    source.pass.inputs.u_envTexture = envTexture
    this._buildLightingUniforms(source, camera._position, lights, background, sky, ground, 0, envIntensity, 0, 0, null, null, orthoView)
    gi.bind(source.pass, GI_MODE.source)
    this._light(source.pass, frameState, gi, shadows)
  }

  /** The lighting passes of a scene with gi(): the usual ones with its program, the guide's, and that of world light. */
  _createGiLighting() {
    const { lightingProgram, world } = this._gi
    const state = (id, gbuf, target, cubeFace, program = lightingProgram) => {
      const entry = lightingPassState(id, gbuf, target, cubeFace)
      entry.pass.program = program
      return entry
    }
    return {
      main: state('scene_lighting', GBUF_OUTPUTS, 'scene_lit_color'),
      planar: state('scene_planar_lighting', PLANAR_GBUF_OUTPUTS, 'scene_planar_lit'),
      probes: mapItems(CUBE_FACES, (_, face) => state(
        `scene_probe_lighting_face_${face}`, PROBE_GBUF_OUTPUTS, REFLECTION_PROBE_TEXTURE, face)),
      source: state('scene_gi_source', GUIDE_GBUF_OUTPUTS, this._gi.source),
      hits: world && state('scene_world_lighting', HIT_OUTPUTS, HIT_LIGHT, undefined, world.lightingProgram)
    }
  }

  // Winding is a property of the complete world matrix. An animated scale
  // on a parent or a repeat can change it without another compile request.
  _collectWindingModes(nodes, bindings, reflections, mesh, copies) {
    const nodeLen = safeArrayLength(nodes)
    const bindingLen = safeArrayLength(bindings)
    const mirrored = reflections && findPlanarReflector(nodes) !== null
    const instanceWorld = mat4.create()
    let hasMesh = false
    let hasCopies = false
    for (let n = 0; n < nodeLen; n++) {
      if (!Object.hasOwn(nodes, n)) continue
      const node = nodes[n]
      if (!isPlainObject(node)) continue
      const rawInstances = ownProp(node, 'instances')
      const instanceLen = Array.isArray(rawInstances) ? safeArrayLength(rawInstances) : 0
      const instanced = instanceLen > 0
      const modes = instanced ? copies : mesh
      if (instanced) hasCopies = true
      else hasMesh = true
      if (isTwoSidedMesh(node)) {
        SET_ADD.call(modes, 'none')
        continue
      }
      if (bindingLen > 0) {
        const seenParents = new Set()
        for (let p = node; isPlainObject(p) && !SET_HAS.call(seenParents, p); p = readObjectProperty(p, 'parent')) {
          SET_ADD.call(seenParents, p)
          const replication = ownProp(p, 'replication')
          let scaleDriven = false
          for (let bi = 0; bi < bindingLen; bi++) {
            if (!Object.hasOwn(bindings, bi)) continue
            const b = bindings[bi]
            if (!isPlainObject(b)) continue
            if (ownProp(b, 'channel') === 'scale') {
              const target = ownProp(b, 'target')
              if (target === p || (replication !== undefined && target === replication)) {
                scaleDriven = true
                break
              }
            }
          }
          if (scaleDriven) {
            SET_ADD.call(modes, 'front')
            SET_ADD.call(modes, 'back')
            break
          }
        }
      }
      if (!instanced) {
        if (!SET_HAS.call(modes, 'back') || !SET_HAS.call(modes, 'front')) {
          const getWorldMatrix = readObjectProperty(node, 'getWorldMatrix')
          const world = typeof getWorldMatrix === 'function' ? Reflect.apply(getWorldMatrix, node, []) : null
          SET_ADD.call(modes, world && determinant3x3(world) < 0 ? 'front' : 'back')
        }
        continue
      }
      // An instance can disable culling even after both winding directions are known.
      const getWorldMatrix = readObjectProperty(node, 'getWorldMatrix')
      const world = typeof getWorldMatrix === 'function' ? Reflect.apply(getWorldMatrix, node, []) : null
      const nodeId = ownProp(node, 'id')
      for (let i = 0; i < instanceLen && SET_SIZE.call(modes) < 3; i++) {
        if (!Object.hasOwn(rawInstances, i)) continue
        const instance = rawInstances[i]
        if (!isPlainObject(instance)) continue
        const mode = ownProp(instance, 'cullMode')
        const rawIndexPath = ownProp(instance, 'indexPath')
        const indexPath = Array.isArray(rawIndexPath) ? rawIndexPath : [i]
        composeWorldMatrix(instanceWorld, world, instance, nodeId, indexPath)
        SET_ADD.call(modes, effectiveCullMode(mode, instanceWorld))
      }
    }
    if (mirrored) {
      if (hasMesh) SET_ADD.call(mesh, 'none')
      if (hasCopies) SET_ADD.call(copies, 'none')
    }
  }

  _applyWinding(batch, mesh, copies, shadows) {
    if (!this.backend.prepareGeometryTargets) return
    const shadowed = Boolean(shadows)
    const windingPlans = this._windingPlans ?? (this._windingPlans = new WeakMap())
    let plans = WEAK_MAP_GET.call(windingPlans, batch)
    for (const { name, modes } of ownItems([
      { name: 'scene_mesh_gbuf', modes: mesh },
      { name: this._instancedMeshProgram, modes: copies }
    ])) {
      if (!SET_SIZE.call(modes)) continue
      const id = shadows ? shadows.receiverFor(name === this._instancedMeshProgram ? INSTANCED_MESH_PROGRAM : name) : name
      let entry = plans ? MAP_GET.call(plans, id) : undefined
      if (!entry) {
        const spec = MAP_GET.call(batch.specs, id)
        const program = windingProgram(this.backend.programs, id)
        if (!spec && !program) continue
        const ready = spec ? undefined : WEAK_MAP_GET.call(this._winding, program)
        const planned = new Set()
        SET_FOR_EACH.call(modes, mode => {
          if (!ready || !SET_HAS.call(ready, mode)) SET_ADD.call(planned, mode)
        })
        if (!SET_SIZE.call(planned)) continue
        const needed = windingTargets(shadowed, planned)
        if (!needed.length) continue
        if (!plans) {
          plans = new Map()
          WEAK_MAP_SET.call(windingPlans, batch, plans)
        }
        let extendEntry = null
        if (spec) {
          spec.targets = needed
        } else {
          extendEntry = [id, program, needed]
          appendOwnArrayItem(batch.extend, extendEntry)
        }
        entry = { shadowed, spec, program, ready, modes: planned, extendEntry }
        MAP_SET.call(plans, id, entry)
        appendOwnArrayItem(batch.accept, () => {
          const target = windingProgram(this.backend.programs, id)
          if (target && (spec || target === program)) {
            const current = WEAK_MAP_GET.call(this._winding, target) || ready
            const merged = new Set()
            if (current) SET_FOR_EACH.call(current, mode => SET_ADD.call(merged, mode))
            SET_FOR_EACH.call(entry.modes, mode => SET_ADD.call(merged, mode))
            WEAK_MAP_SET.call(this._winding, target, merged)
          }
        })
        continue
      }
      if (entry.shadowed !== shadowed) {
        throw new Error(`Incompatible winding targets for ${id}`)
      }
      let added = false
      SET_FOR_EACH.call(modes, mode => {
        if ((!entry.ready || !SET_HAS.call(entry.ready, mode)) && !SET_HAS.call(entry.modes, mode)) {
          SET_ADD.call(entry.modes, mode)
          added = true
        }
      })
      if (!added) continue
      const needed = windingTargets(shadowed, entry.modes)
      if (entry.spec) entry.spec.targets = needed
      else entry.extendEntry[2] = needed
    }
  }

  _planWinding(batch, nodes, bindings, reflections, shadows) {
    if (!this.backend.prepareGeometryTargets) return
    const mesh = new Set()
    const copies = new Set()
    this._collectWindingModes(nodes, bindings, reflections, mesh, copies)
    this._applyWinding(batch, mesh, copies, shadows)
  }

  // Keep the standalone initialize() contract. A canvas already has a tree,
  // so it can skip draws that neither the tree nor its live inputs can use.
  _baseSpecs(config, { meshes, volumes, environment, ssao, reflections }) {
    const lang = this._shaderLang
    const specs = new Map()
    const need = id => !SET_HAS.call(this._basePrograms, id)
    if (meshes && need('scene_mesh_gbuf')) {
      const vertex = config.getMeshVertexShader(lang)
      const fragment = config.getMeshFragmentShader(lang)
      MAP_SET.call(specs, 'scene_mesh_gbuf', {
        ...(lang === 'wgsl' ? { vertexWGSL: vertex, perBindingUniforms: true } : { vertex }),
        fragment, targets: geometryTargets(false)
      })
    }
    if (volumes && need('scene_volume_gbuf')) {
      const vertex = config.getMeshVertexShader(lang)
      MAP_SET.call(specs, 'scene_volume_gbuf', {
        ...(lang === 'wgsl' ? { vertexWGSL: vertex, perBindingUniforms: true } : { vertex }),
        fragment: lang === 'wgsl' ? volumeFragmentWGSL() : volumeFragmentGLSL(),
        targets: geometryTargets(false, true)
      })
    }
    const full = (id, fragment) => MAP_SET.call(specs, id, { fragment, perBindingUniforms: true })
    if (environment && need('scene_present')) full('scene_present', presentShader(lang, { linearize: true }))
    if (need('scene_tonemap_present')) full('scene_tonemap_present', tonemapPresentShader(lang))
    if (ssao && need('scene_ssao')) full('scene_ssao', config.getSSAOShader(lang))
    if (reflections && need('scene_ssr')) full('scene_ssr', config.getSSRShader(lang))
    return specs
  }

  // Plan against the proposed tree without changing state used by a frame of
  // the accepted tree. A host may also edit a live tree between frames.
  async prepare(tree, bindings, extended, cube = false) {
    const batch = this._plan(tree, bindings, extended, cube, tree.getMeshNodes() || [], tree.getVolumeNodes() || [])
    batch.onInstall = () => {
      this._giSequenceTrees = null
      this._setShadowSequence(null)
      this._filteredEnvSequenceTokens = null
      if (!tree?.environment) this._releaseFilteredEnvironment()
    }
    return this._stage(batch)
  }

  /**
   * @internal Stage compatible ordered scene trees as one renderer-owned program
   * batch with a single revision check, deduplicated compatible specs, merged
   * winding targets, and atomic install/discard semantics.
   * @param {Array<{tree: SceneTree, bindings?: Array|null}>} entries
   * @param {boolean} extended
   * @param {boolean} [cube=false]
   */
  async prepareSequence(entries, extended, cube = false) {
    const count = Array.isArray(entries) ? entries.length : 0
    if (!Number.isSafeInteger(count) || count < 1 || count > MAX_ARRAY_LENGTH) {
      throw new TypeError('SceneRenderer.prepareSequence requires a non-empty array of prepared scenes')
    }
    const validated = []
    for (let i = 0; i < count; i++) {
      if (!Object.hasOwn(entries, i)) {
        throw new TypeError('SceneRenderer.prepareSequence does not allow sparse entries')
      }
      const entry = entries[i]
      if (!entry || typeof entry !== 'object' || Array.isArray(entry) || !Object.hasOwn(entry, 'tree')) {
        throw new TypeError('SceneRenderer.prepareSequence entry requires a tree')
      }
      const tree = entry.tree
      if (!readSceneTreeMethods(tree)) {
        throw new TypeError('SceneRenderer.prepareSequence requires valid SceneTree instances')
      }
      const bindings = Object.hasOwn(entry, 'bindings') ? entry.bindings : null
      if (bindings !== null && bindings !== undefined && !Array.isArray(bindings)) {
        throw new TypeError('SceneRenderer.prepareSequence bindings must be an array or null')
      }
      appendOwnArrayItem(validated, { tree, bindings: bindings ?? null })
    }
    if (validated.length === 1) {
      return this.prepare(validated[0].tree, validated[0].bindings, extended, cube)
    }
    if (!this._initialized || !this.gbufferConfig || !this.backend) {
      throw new Error('SceneRenderer.prepareSequence requires an initialized renderer')
    }
    const epoch = this._lifecycleEpoch
    const batch = this._planSequence(validated, extended, cube)
    let sequenceTokens = null
    if (someItem(validated, entry => Boolean(entry.tree.environment))) {
      sequenceTokens = new Set()
      for (const entry of ownItems(validated)) {
        SET_ADD.call(sequenceTokens, this._probeTokenFor(entry.tree))
      }
    }
    batch.onInstall = () => {
      this._giSequenceTrees = batch.giTrees
      this._setShadowSequence(batch.shadowTrees, batch.mixedShadows)
      this._filteredEnvSequenceTokens = sequenceTokens
      if (!sequenceTokens) this._releaseFilteredEnvironment()
    }
    const staged = await this._stage(batch)
    if (!staged) return null
    if (epoch !== this._lifecycleEpoch) {
      staged.discard()
      return null
    }
    return staged
  }

  _collectTreeSpecs(tree, bindings, extended, nodes, split, volumeNodes, shadowed) {
    const volumes = safeArrayLength(volumeNodes) > 0
    const meshes = hasAnyNonInstancedMesh(nodes)
    const rawSettings = readObjectProperty(tree, 'settings')
    const settings = isPlainObject(rawSettings) ? rawSettings : {}
    const driven = (target, channel) => hasBinding(bindings, target, channel)
    const reflections = (settings.reflections ?? 1) > 0 || driven(settings, 'reflections')
    const specs = this._baseSpecs(this.gbufferConfig, {
      meshes: meshes && !shadowed, volumes: volumes && !shadowed,
      environment: extended && tree.environment,
      ssao: (settings.ssao ?? 1) > 0 || driven(settings, 'ssao'),
      reflections
    })
    if (!shadowed) {
      const nodeLen = safeArrayLength(nodes)
      for (let i = 0; i < nodeLen; i++) {
        if (!Object.hasOwn(nodes, i)) continue
        const node = nodes[i]
        const deform = ownProp(node, 'deform')
        if (!deform) continue
        const instanced = HAS_INSTANCES(node)
        const id = deformProgram(instanced ? INSTANCED_MESH_PROGRAM : 'scene_mesh_gbuf', deform)
        if (SET_HAS.call(this._basePrograms, id) || MAP_HAS.call(specs, id)) continue
        const lang = this._shaderLang
        MAP_SET.call(specs, id, {
          ...deformVertexStage(lang, deform, instanced),
          fragment: instanced ? this.gbufferConfig.getInstancedMeshFragmentShader(lang) : this.gbufferConfig.getMeshFragmentShader(lang),
          targets: geometryTargets(false)
        })
      }
    }
    if (split) {
      const hasFog = Boolean(tree.fog)
      const rawMaterials = readObjectProperty(tree, 'materials')
      const materials = isPlainObject(rawMaterials) ? rawMaterials : {}
      const forwardLen = safeArrayLength(split.forward)
      for (let i = 0; i < forwardLen; i++) {
        if (!Object.hasOwn(split.forward, i)) continue
        const node = split.forward[i]
        const materialId = ownProp(node, 'materialId')
        const material = (typeof materialId === 'string' || typeof materialId === 'number') && Object.hasOwn(materials, materialId)
          ? materials[materialId]
          : null
        const blend = ownProp(material, 'blend')
        if (!isPlainObject(blend)) continue
        const instanced = HAS_INSTANCES(node)
        const hasSurface = Boolean(ownProp(material, 'albedoSurface'))
        const blendMode = ownProp(blend, 'mode')
        const deform = ownProp(node, 'deform')
        const id = deformProgram(forwardId(instanced, hasSurface, hasFog, blendMode), deform)
        if (SET_HAS.call(this._basePrograms, id) || MAP_HAS.call(specs, id)) continue
        const shader = buildForwardMeshShaders({ instanced, hasSurface, hasFog, blendMode })
        MAP_SET.call(specs, id, {
          ...shader[this._shaderLang],
          ...(deform && deformVertexStage(this._shaderLang, deform, instanced, false, true)),
          targets: mapItems(['back', 'front', 'none'], cullMode => ({
            formats: ['rgba16f'], cullMode, blend: shader.blend, depthWrite: shader.depthWrite
          }))
        })
      }
    }
    return { specs, meshes, volumes, reflections }
  }

  _lightingNeeds(tree, bindings) {
    const driven = (target, channel) => hasBinding(bindings, target, channel)
    const indirect = tree.gi
    const variable = indirect && driven(indirect, 'intensity')
    const useGi = indirect && (indirect.intensity > 0 || variable)
    return { driven, useGi, direct: !useGi || variable }
  }

  _giFor(mode, active, shadowed) {
    if (this._gi?.mode === mode && (active || this._gi.fits(shadowed))) return this._gi
    return new GiRenderer(this.backend, this._shaderLang, mode, this._still)
  }

  _planGi(batch, gi, tree, nodes, copies, driven, count, cube, shadowed) {
    const mean = someItem(Object.values(tree.materials || {}), m =>
      m?.albedoSurface && (gi.world || m.emissionVaries || m.emission > 0 || driven(m, 'emission'))) ||
      (copies && someItem(nodes, n => someItem(n?.instances, r => r?.albedoSurface || r?.emission > 0)))
    gi.plan(this.gbufferConfig, count, cube, shadowed, batch, mean)
  }

  _installGi(batch, gi) {
    if (gi !== this._gi) appendOwnArrayItem(batch.accept, () => {
      this._releaseGi()
      this._gi = gi
      this._giLighting = this._createGiLighting()
    })
  }

  _planSequence(entries, extended, cube) {
    if (cube) throw new Error('Joint scene staging does not support cubemap export')
    const plans = []
    const distinctLightCounts = new Set()
    let layout = null
    for (const { tree, bindings } of ownItems(entries)) {
      const rawNodes = tree.getMeshNodes() || []
      const volumeNodes = tree.getVolumeNodes() || []
      const lights = Array.isArray(tree.lights) ? tree.lights : []
      const shadowed = hasAnyShadowCaster(lights)
      const needs = this._lightingNeeds(tree, bindings)
      layout = includeGiLayout(layout, tree.gi, shadowed, needs.useGi)
      const lightCount = Math.max(safeArrayLength(lights), 1)
      if (needs.direct && !shadowed) SET_ADD.call(distinctLightCounts, lightCount)
      const rawMaterials = readObjectProperty(tree, 'materials')
      const split = partitionMeshes(rawNodes, isPlainObject(rawMaterials) ? rawMaterials : {})
      const opaqueNodes = split ? split.opaque : rawNodes
      const copies = hasAnyInstances(opaqueNodes)
      appendOwnArrayItem(plans, { tree, bindings, opaqueNodes, split, volumeNodes, lightCount, copies, shadowed, needs })
    }
    if (SET_SIZE.call(distinctLightCounts) > MAX_DIRECT_LIGHTING_PROGRAMS) {
      throw new Error('Joint scene staging exceeds the direct lighting shader cache limit')
    }

    const batch = { specs: new Map(), accept: [], extend: [] }
    const addedBase = new Set()
    const plannedLighting = new Map()
    const cachedLightCounts = new Set()
    const meshWinding = new Set()
    const copyWinding = new Set()
    const shadowMeshWinding = new Set()
    const shadowCopyWinding = new Set()
    let shadows = null
    let plannedInstances = false

    // Collect and validate all non-lighting specs before allocating generation IDs.
    for (const plan of ownItems(plans)) {
      const { specs, meshes, volumes, reflections } = this._collectTreeSpecs(
        plan.tree, plan.bindings, extended, plan.opaqueNodes, plan.split, plan.volumeNodes, plan.shadowed
      )
      MAP_FOR_EACH.call(specs, (spec, id) => {
        mergeBatchSpec(batch.specs, id, spec)
        if (!SET_HAS.call(addedBase, id)) {
          SET_ADD.call(addedBase, id)
          appendOwnArrayItem(batch.accept, () => SET_ADD.call(this._basePrograms, id))
        }
      })
      if (plan.shadowed) {
        plan.shadowNeeds = {
          lightCount: plan.needs.direct ? plan.lightCount : 0, meshes, copies: plan.copies, volumes, nodes: plan.opaqueNodes
        }
      } else if (plan.copies && !this._instancedMeshProgramCompiled) {
        mergeBatchSpec(batch.specs, this._instancedMeshProgram, this._instancedMeshSpec())
        if (!plannedInstances) {
          plannedInstances = true
          appendOwnArrayItem(batch.accept, () => { this._instancedMeshProgramCompiled = true })
        }
      }
      if (this.backend.prepareGeometryTargets) {
        this._collectWindingModes(plan.opaqueNodes, plan.bindings, reflections,
          plan.shadowed ? shadowMeshWinding : meshWinding, plan.shadowed ? shadowCopyWinding : copyWinding)
      }
    }

    // Each lighting owner reserves the counts required by all of its trees.
    for (const plan of ownItems(plans)) {
      if (plan.shadowed) {
        shadows ??= this._shadows ?? new ShadowRenderer(this.backend, this._shaderLang)
        shadows.plan(this.gbufferConfig, plan.shadowNeeds, batch)
        continue
      }
      if (!plan.needs.direct) continue
      const count = plan.lightCount
      if (this._hasLightingProgram(count)) {
        SET_ADD.call(cachedLightCounts, count)
        continue
      }
      const spec = {
        fragment: this.gbufferConfig.getDeferredLightingShader(this._shaderLang, count),
        perBindingUniforms: true
      }
      if (MAP_HAS.call(plannedLighting, count)) {
        if (!specsEqual(MAP_GET.call(plannedLighting, count).spec, spec)) {
          throw new Error(`Incompatible scene lighting spec for ${count} lights`)
        }
        continue
      }
      const id = `scene_lighting@${++generations}`
      mergeBatchSpec(batch.specs, id, spec)
      MAP_SET.call(plannedLighting, count, { id, spec })
    }

    if (MAP_SIZE.call(plannedLighting) > 0) {
      if (SET_SIZE.call(cachedLightCounts) > 0) {
        appendOwnArrayItem(batch.accept, () => {
          SET_FOR_EACH.call(cachedLightCounts, count => this._touchLightingProgram(count))
        })
      }
      MAP_FOR_EACH.call(plannedLighting, ({ id }, count) => {
        appendOwnArrayItem(batch.accept, () => { this._registerLightingProgram(count, id) })
      })
    }

    this._applyWinding(batch, meshWinding, copyWinding, null)
    if (shadows) {
      if (shadows !== this._shadows) appendOwnArrayItem(batch.accept, () => { this._shadows = shadows })
      this._applyWinding(batch, shadowMeshWinding, shadowCopyWinding, shadows)
    }
    if (layout) {
      const gi = this._giFor(layout.mode, layout.active, layout.shadowed)
      for (const plan of ownItems(plans)) {
        if (plan.needs.useGi) this._planGi(batch, gi, plan.tree, plan.opaqueNodes, plan.copies,
          plan.needs.driven, plan.lightCount, cube, plan.shadowed)
      }
      this._installGi(batch, gi)
    }
    let trees = null
    if (shadows || layout) {
      trees = new WeakSet()
      for (const entry of ownItems(entries)) WEAK_SET_ADD.call(trees, entry.tree)
    }
    batch.shadowTrees = shadows ? trees : null
    batch.mixedShadows = Boolean(shadows) && someItem(plans, plan => !plan.shadowed)
    batch.giTrees = layout ? trees : null
    return batch
  }

  _plan(tree, bindings, extended, cube, nodes, volumeNodes) {
    const rawMaterials = readObjectProperty(tree, 'materials')
    const split = partitionMeshes(nodes, isPlainObject(rawMaterials) ? rawMaterials : {})
    if (split) nodes = split.opaque
    const rawLights = readObjectProperty(tree, 'lights')
    const lights = Array.isArray(rawLights) ? rawLights : []
    const count = Math.max(safeArrayLength(lights), 1)
    const shadowed = hasAnyShadowCaster(lights)
    const copies = hasAnyInstances(nodes)
    const { driven, useGi, direct } = this._lightingNeeds(tree, bindings)
    const indirect = tree.gi
    const { specs, meshes, volumes, reflections } = this._collectTreeSpecs(
      tree, bindings, extended, nodes, split, volumeNodes, shadowed
    )
    const batch = { specs, accept: [], extend: [] }
    for (const id of MAP_KEYS.call(specs)) appendOwnArrayItem(batch.accept, () => SET_ADD.call(this._basePrograms, id))
    if (!shadowed && direct) this._planLighting(batch, count)
    if (!shadowed && copies) this._planInstances(batch)
    if (shadowed) {
      const shadows = this._shadows ?? new ShadowRenderer(this.backend, this._shaderLang)
      shadows.plan(this.gbufferConfig, { lightCount: direct ? count : 0, meshes, copies, volumes, nodes }, batch)
      if (shadows !== this._shadows) appendOwnArrayItem(batch.accept, () => { this._shadows = shadows })
      this._planWinding(batch, nodes, bindings, reflections, shadows)
    } else {
      this._planWinding(batch, nodes, bindings, reflections, null)
    }
    if (useGi) {
      const gi = this._giFor(indirect.mode, indirect.intensity > 0, shadowed)
      this._planGi(batch, gi, tree, nodes, copies, driven, count, cube, shadowed)
      this._installGi(batch, gi)
    }
    return batch
  }

  _accept(changes) {
    if (changes.length) this._programRevision++
    for (const change of ownItems(changes)) change()
  }

  async _stage({ specs, accept, extend, onInstall }) {
    const revision = this._programRevision
    let staged
    if (extend.length) {
      const pending = mapItems(extend, args => this.backend.prepareGeometryTargets(args[0], args[1], args[2]))
      const installs = await Promise.all(ownItems(pending))
      for (const install of ownItems(installs)) appendOwnArrayItem(accept, install)
    }
    if (MAP_SIZE.call(specs)) {
      if (this.pipeline?.preparePrograms) {
        staged = await this.pipeline.preparePrograms(specs)
        if (!staged) return null
      } else {
        // Standalone renderers need no graph takeover. Dispose releases
        // anything that finished compiling after its renderer went away.
        let built = []
        const discard = () => {
          if (this._discardBuilding === discard) this._discardBuilding = null
          const pending = built
          built = []
          for (const id of ownItems(pending)) this._releaseProgram(id)
        }
        this._discardBuilding = discard
        const epoch = this._lifecycleEpoch
        try {
          for (const { 0: id, 1: spec } of MAP_ENTRIES.call(specs)) {
            await this.backend.compileProgram(id, spec)
            appendOwnArrayItem(built, id)
            if (epoch !== this._lifecycleEpoch) break
          }
        } catch (error) {
          discard()
          throw error
        }
        staged = { discard, install: () => {
          if (this._discardBuilding === discard) this._discardBuilding = null
        } }
      }
    }
    let settled = false
    return {
      current: () => !settled && revision === this._programRevision,
      install: () => {
        if (settled) return
        settled = true
        staged?.install?.(true)
        this._accept(accept)
        onInstall?.()
      },
      discard: recycle => {
        if (settled) return
        settled = true
        staged?.discard(recycle)
      }
    }
  }

  _releaseGi() {
    if (!this._gi) return
    this._programRevision++
    const gi = this._gi
    this._gi = null
    this._giLighting = null
    gi.release(id => this._releaseProgram(id))
  }

  _releaseShadows(retain = false) {
    if (!this._shadows) return
    if (retain && this._holdsShares === false) return
    const shadows = this._shadows
    if (!retain) {
      this._programRevision++
      this._shadows = null
    }
    const gi = this._giLighting
    const states = [this._lightingPassState, this._planarLightingPassState, ...ownItems(this._probeLightingPassStates)]
    if (gi) {
      appendOwnArrayItem(states, gi.main)
      appendOwnArrayItem(states, gi.planar)
      appendOwnArrayItem(states, gi.source)
      if (gi.hits) appendOwnArrayItem(states, gi.hits)
      for (const probe of ownItems(gi.probes)) appendOwnArrayItem(states, probe)
    }
    for (const lighting of ownItems(states)) shadows.unlight(lighting.pass)
    // The passes that filled a G-buffer hold its maps and programs.
    this.meshRenderer.forgetPasses()
    this.volumeRenderer.forgetPasses()
    if (!retain) shadows.release(id => this._releaseProgram(id))
  }

  /** Run the passes that fill a G-buffer. In a scene with shadows they read the maps. */
  _fill(passes, frameState, shadows) {
    if (!Array.isArray(passes)) return
    const len = passes.length
    if (!Number.isSafeInteger(len) || len < 0 || len > MAX_ARRAY_LENGTH) return
    for (let i = 0; i < len; i++) {
      if (!Object.hasOwn(passes, i)) continue
      const pass = passes[i]
      if (!isPlainObject(pass)) continue
      if (shadows) shadows.receive(pass)
      else {
        const deform = ownProp(pass, 'deform')
        const program = ownProp(pass, 'program')
        if (deform) pass.program = deformProgram(program, deform)
        else if (program === INSTANCED_MESH_PROGRAM) pass.program = this._instancedMeshProgram
      }
    }
    this.backend.executePasses(passes, frameState)
  }

  /** Run a lighting pass. Those of a scene with gi() keep the program of gi(). */
  _light(pass, frameState, gi, shadows) {
    if (!gi) pass.program = shadows ? shadows.lightingProgram : this._lightingProgram
    if (shadows) shadows.light(pass)
    this.backend.executePass(pass, frameState)
  }

  _clearAlternateDepths() {
    if (!this._alternateDepths) return
    SET_FOR_EACH.call(this._alternateDepths, id => this.backend.destroyTexture(id))
    SET_CLEAR.call(this._alternateDepths)
  }

  _setShadowSequence(trees, mixed = false) {
    this._clearAlternateDepths()
    this._shadowSequenceTrees = trees
    this._alternateDepths = mixed && typeof this.backend.moveTexture === 'function' ? new Set() : null
  }

  /**
   * Give the depth of the G-buffers room for the shares of the lights that cast shadows, or
   * take it back. The guide of gi() takes care of its own target.
   * @param {boolean} shadowed
   */
  _holdShares(shadowed) {
    if (this._holdsShares === shadowed) return
    const previous = this._holdsShares
    // Until every depth stands again they fit neither.
    this._holdsShares = null
    const exchange = (textures, width, height, usage) => {
      let depth
      for (const texture of ownItems(textures)) {
        if (texture.format === 'r32f') {
          depth = texture
          break
        }
      }
      // Keep the inactive layout between ordered draws. Move through the
      // backend so cached framebuffers follow the change of attachment.
      const saved = this._alternateDepths
      if (saved && previous !== null) {
        const old = `${depth.id}_${depthFormat(previous)}`
        const next = `${depth.id}_${depthFormat(shadowed)}`
        if (this.backend.moveTexture(depth.id, old)) SET_ADD.call(saved, old)
        if (SET_HAS.call(saved, next) && this.backend.moveTexture(next, depth.id)) {
          SET_DELETE.call(saved, next)
          return
        }
      } else {
        this.backend.destroyTexture(depth.id)
      }
      this.backend.createTexture(depth.id, { ...textureSpec(depth, width, height, this._shaderLang, shadowed), ...usage })
    }
    const { width, height } = this.gbufferConfig
    exchange(GBUF_TEXTURES, width, height)
    exchange(PLANAR_GBUF_TEXTURES, width, height)
    if (this._probeSize > 0) exchange(PROBE_GBUF_TEXTURES, this._probeSize, this._probeSize, PROBE_GBUF_USAGE)
    this._holdsShares = shadowed
  }

  _prepareReflectionProbe(settings) {
    const probe = readProbeSettings(settings)
    if (!probe) return false
    this._probePosition[0] = probe.x
    this._probePosition[1] = probe.y
    this._probePosition[2] = probe.z
    this._resolvedProbeSize = Math.min(512, Math.max(16, Math.round(probe.size)))
    return true
  }

  _probeTokenFor(sceneTree) {
    let token = WEAK_MAP_GET.call(this._probeSourceTokens, sceneTree)
    if (!token) {
      token = Symbol('probeSource')
      WEAK_MAP_SET.call(this._probeSourceTokens, sceneTree, token)
    }
    return token
  }

  _ensureReflectionProbeResources(size) {
    if (this._probeSize === size) return
    if (this._probeSize > 0) {
      this._clearAlternateDepths()
      for (const tex of ownItems(PROBE_GBUF_TEXTURES)) this.backend.destroyTexture(tex.id)
      this.backend.destroyTexture(REFLECTION_PROBE_TEXTURE)
      this._probeSize = 0
      this._probeInitialized = false
      this._probeNextFace = 0
      this._probeSourceToken = null
    }
    const created = []
    try {
      for (const tex of ownItems(PROBE_GBUF_TEXTURES)) {
        createSceneTexture(this.backend, created, tex.id, { ...textureSpec(tex, size, size, this._shaderLang, this._holdsShares), ...PROBE_GBUF_USAGE })
      }
      createSceneTexture(this.backend, created, REFLECTION_PROBE_TEXTURE, {
        size,
        format: 'rgba16f',
        mipmaps: true,
        usage: ['render', 'sample']
      }, true)
    } catch (error) {
      for (const id of ownItems(created)) {
        try { this.backend.destroyTexture(id) } catch { /* preserve original error */ }
      }
      this._probeSize = 0
      this._probeInitialized = false
      this._probeNextFace = 0
      this._probeSourceToken = null
      throw error
    }
    this._probeSize = size
    this._probeInitialized = false
    this._probeNextFace = 0
    this._probeSourceToken = null
  }

  /**
   * Capture the world-space reflection cubemap.
   *
   * TILING: the probe is never tiled, and `this._probeCamera.tile` is left null
   * for the life of the renderer. A probe face is not a view of the screen —
   * it is one 90-degree face of a cubemap at probe resolution, sampled by
   * reflection DIRECTION rather than by screen position. Restricting a face to
   * the screen tile's sub-rectangle would capture a fraction of that face's
   * world and leave every reflection direction outside it reading the wrong
   * texel, so each tile would carry a different, wrong cubemap. Capturing all
   * six full faces per tile is both correct and the same cost it always was.
   * @private
   */
  _renderReflectionProbe(frameState, meshNodes, volumeNodes, materials, lights, envTexture, envIntensity, background, sky, ground, viewCount = 1, gi = null, shadows = null) {
    const camera = this._probeCamera
    const position = this._probePosition

    const faceCount = this._probeInitialized ? 1 : CUBE_FACES.length
    const firstFace = this._probeInitialized ? this._probeNextFace : 0
    for (let faceOffset = 0; faceOffset < faceCount; faceOffset++) {
      const face = (firstFace + faceOffset) % CUBE_FACES.length
      // +1: the capture lands in a cube texture sampled by direction.
      aimCameraAtCubeFace(camera, position, face, 1)

      const passId = PROBE_GBUFFER_PASS_IDS[face]
      const meshPasses = this.meshRenderer.buildMeshPasses(
        meshNodes,
        materials,
        camera,
        this._probeSize,
        this._probeSize,
        {
          albedoFallbackTexture: 'scene_albedo_fallback',
          outputs: PROBE_GBUF_OUTPUTS,
          passId,
          viewCount,
          frame: frameState.frameIndex,
          emitters: gi ? gi.emitters : null
        }
      )
      this._fill(meshPasses, frameState, shadows)
      // Volumes come along on every face. The probe primes all six and then
      // amortizes to one face per frame, so a volume costs one extra march per
      // frame at probe resolution once the cube is up.
      const volumePasses = this.volumeRenderer.buildVolumePasses(
        volumeNodes,
        materials,
        camera,
        this._probeSize,
        this._probeSize,
        {
          outputs: PROBE_GBUF_OUTPUTS,
          passId,
          firstClear: meshPasses.length === 0
        }
      )
      this._fill(volumePasses, frameState, shadows)
      if (meshPasses.length === 0 && volumePasses.length === 0) {
        clearGBuffer(this.backend, PROBE_GBUF_OUTPUTS)
      }

      // One descriptor per face, built with the constructor. Only the
      // environment binding and the uniform block move between frames.
      const probeLighting = (gi ? this._giLighting.probes : this._probeLightingPassStates)[face]
      probeLighting.pass.inputs.u_envTexture = envTexture
      this._buildLightingUniforms(
        probeLighting,
        position,
        lights,
        background,
        sky,
        ground,
        0,
        envIntensity,
        0,
        1,
        null,
        this._identityMatrix
      )
      if (gi) gi.bind(probeLighting.pass, GI_MODE.area)
      this._light(probeLighting.pass, frameState, gi, shadows)
    }

    this.backend.generateSceneSpecularMipmaps(
      REFLECTION_PROBE_TEXTURE, firstFace, faceCount)

    if (this._probeInitialized) {
      this._probeNextFace = (this._probeNextFace + 1) % CUBE_FACES.length
    } else {
      this._probeInitialized = true
      this._probeNextFace = 0
    }
  }

  /**
   * Refuse a cubemap export whose copies are over the vertex budget of a frame. Nothing is
   * drawn or changed by then.
   *
   * The first face is the heaviest, because it captures every face of the probe. And each face
   * gathers the light of gi() from six views, where a normal frame has one. With world light
   * alone it has one as well. So a scene that draws can still be too large for an export.
   * @param {SceneTree} sceneTree - Scene to export, at the time of the export
   */
  checkCubemapBudget(sceneTree) {
    const treeMethods = readSceneTreeMethods(sceneTree)
    if (!treeMethods) {
      throw new TypeError('SceneRenderer.checkCubemapBudget requires a SceneTree')
    }
    if (readObjectProperty(sceneTree, 'hasReplicateNodes')) {
      const expand = readObjectProperty(sceneTree, 'expandReplicatedInstances')
      if (typeof expand === 'function') Reflect.apply(expand, sceneTree, [undefined, undefined, true])
    }
    const meshNodes = Reflect.apply(treeMethods.getMeshNodes, sceneTree, [])
    const vertices = this.meshRenderer.countInstancedVertices(meshNodes)
    if (vertices === 0) return
    const { face, frame } = this._countCubemapViews(sceneTree, meshNodes, treeMethods.getVolumeNodes)
    if (vertices * face <= DEFAULT_MAX_SUBMITTED_VERTICES) return
    throw new SceneInstancingError(
      'ERR_SCENE_INSTANCE_BUDGET',
      `A cubemap export of this scene submits ${vertices * face} instanced vertices (${vertices} vertices/view x ${face} views), where a normal frame submits ${vertices * frame} at most. That exceeds budget ${DEFAULT_MAX_SUBMITTED_VERTICES}`,
      { field: 'submittedVertices', limit: DEFAULT_MAX_SUBMITTED_VERTICES, actual: vertices * face }
    )
  }

  /** The views of the first face of an export, and of a normal frame that captures the whole probe. */
  _countCubemapViews(sceneTree, meshNodes, getVolumeNodes = null) {
    const rawSettings = readObjectProperty(sceneTree, 'settings')
    const settings = isPlainObject(rawSettings) ? rawSettings : {}
    const rawLights = readObjectProperty(sceneTree, 'lights')
    const lights = Array.isArray(rawLights) ? rawLights : []
    const reflects = (settings.reflections ?? 1) > 0
    const reflector = reflects ? findPlanarReflector(meshNodes) : null
    let views = 1
    if (reflector && this._takeReflectorPlane(reflector)) views++
    if (reflects && asksForProbe(settings)) views += CUBE_FACES.length
    if (hasAnyShadowCaster(lights)) {
      const shadows = this._shadows ?? new ShadowRenderer(this.backend, this._shaderLang)
      const volumeGetter = typeof getVolumeNodes === 'function' ? getVolumeNodes : readObjectProperty(sceneTree, 'getVolumeNodes')
      const volumeNodes = typeof volumeGetter === 'function' ? Reflect.apply(volumeGetter, sceneTree, []) : []
      shadows.prepare(lights, meshNodes, volumeNodes, this.meshRenderer)
      views += shadows.count
    }
    const giNode = readObjectProperty(sceneTree, 'gi')
    const gi = isPlainObject(giNode) && giNode.intensity > 0 ? giNode : null
    return { face: views + (!gi ? 0 : gi.mode === 'world' ? 1 : CUBE_DIRECTIONS), frame: views + (gi ? 1 : 0) }
  }

  /**
   * Open a cubemap export.
   *
   * Two things are arranged here, both about the reflection probe.
   *
   * The probe is a world-space cube captured from a fixed point, so it does
   * not change between export faces — one capture is correct for all six. The
   * first face therefore primes the whole cube (`_probeInitialized = false`),
   * and `renderCubemapFace` freezes it afterwards so the remaining five
   * faces sample the completed cube instead of re-rendering the same six
   * views five more times. Faces still light with the probe: only the capture
   * is skipped.
   *
   * A live render loop's amortization state is saved and restored, so an
   * export cannot move the rotation a running loop is partway through — the
   * cube it leaves behind is fully current either way.
   */
  beginCubemapExport() {
    if (!this._probeStateBeforeExport) {
      this._probeStateBeforeExport = {
        initialized: this._probeInitialized,
        nextFace: this._probeNextFace,
        sourceToken: this._probeSourceToken,
        started: false
      }
    }
    this._primeProbe()
  }

  _primeProbe() {
    this._probeFrozen = false
    this._probeInitialized = false
    this._probeNextFace = 0
    this._probeSourceToken = null
  }

  /**
   * Draw one cube face of a cubemap export.
   *
   * The full pass stack runs per face — G-buffer, SSAO, deferred lighting,
   * reflections, tone-mapped present — from a square 90-degree camera at the
   * main view's position, aimed along the face axis, with its near and far.
   * Never tiled: a face is sampled by direction, so a screen tile would
   * capture a fraction of it.
   * @param {SceneTree} sceneTree - Scene to draw
   * @param {Clock} clock - Supplies elapsed time; ticked once per export, not
   *   per face, so all six faces are the same instant
   * @param {number} face - CUBE_FACES index, 0..5 (+X,-X,+Y,-Y,+Z,-Z)
   * @param {string} target - Texture to present the face into
   */
  async renderCubemapFace(sceneTree, clock, face, target) {
    if (!Number.isInteger(face) || face < 0 || face >= CUBE_FACES.length) {
      throw new RangeError(`Invalid cubemap face index ${formatDiagnosticValue(face)}: expected an integer in 0..${CUBE_FACES.length - 1}`)
    }
    if (!sceneTree || typeof sceneTree !== 'object' || Array.isArray(sceneTree)) {
      throw new TypeError('SceneRenderer.renderCubemapFace requires a SceneTree')
    }
    const thisExport = this._probeStateBeforeExport
    await this._inTurn(async () => {
      // The camera as it is now, latched into the frame view: the export takes
      // no view from the context, and changes none there.
      const view = this._frameView.latch(this._width, this._height, null, sceneTree.camera)
      const camera = this._cubeExportCamera
      camera.near = view.near
      camera.far = view.far
      // -1: the face is read back as an image, not sampled as a cube texture.
      const position = sceneTree.cameraParent
        ? worldPoint(camera._position, sceneTree.cameraParent.getWorldMatrix(), view.position)
        : view.position
      aimCameraAtCubeFace(camera, position, face, -1)

      if (thisExport && !thisExport.started) {
        // A late face of an export that failed can have drawn the probe since.
        thisExport.started = true
        this._primeProbe()
      }
      try {
        await this._renderFrame(sceneTree, clock, target, null, camera)
        if (thisExport === this._probeStateBeforeExport) this._probeFrozen = thisExport !== null
      } finally {
        // An export that failed can end before its last face does.
        if (thisExport !== this._probeStateBeforeExport) this._gi?.releaseCube()
      }
    })
  }

  /** Close a cubemap export, restoring the live probe's amortization state. */
  endCubemapExport() {
    this._probeFrozen = false
    this._gi?.releaseCube()
    const saved = this._probeStateBeforeExport
    if (!saved) return
    if (!saved.started || this._probeSourceToken === saved.sourceToken) {
      this._probeInitialized = saved.initialized
      this._probeNextFace = saved.nextFace
      this._probeSourceToken = saved.sourceToken
    }
    this._probeStateBeforeExport = null
  }

  /** Take the plane of a reflector. A transform that collapses it leaves none. */
  _takeReflectorPlane(reflector) {
    planeFromWorldMatrix(
      this._planePoint,
      this._planeNormal,
      reflector.getWorldMatrix()
    )
    return Math.hypot(this._planeNormal[0], this._planeNormal[1], this._planeNormal[2]) >= 0.5
  }

  _preparePlanarReflection(reflector, camera, aspect) {
    if (!this._takeReflectorPlane(reflector)) return false

    const cameraPosition = camera._position || DEFAULT_CAMERA_POSITION
    const cameraSide =
      (cameraPosition[0] - this._planePoint[0]) * this._planeNormal[0] +
      (cameraPosition[1] - this._planePoint[1]) * this._planeNormal[1] +
      (cameraPosition[2] - this._planePoint[2]) * this._planeNormal[2]
    if (cameraSide < 0) {
      this._planeNormal[0] *= -1
      this._planeNormal[1] *= -1
      this._planeNormal[2] *= -1
    }

    const reflectedCamera = this._reflectionCamera
    reflectedCamera.fov = camera.fov
    reflectedCamera.projection = camera.projection
    reflectedCamera.orthoHeight = camera.orthoHeight
    reflectedCamera.near = camera.near
    reflectedCamera.far = camera.far
    // Mirroring both the forward and up vectors reverses the horizontal
    // axis of the view basis. An orthographic receiver at x therefore reads
    // the opposite strip of the reflected image. Keep the perspective path.
    const tile = camera.tile
    if (tile && camera.projection === 'orthographic') {
      reflectedCamera.tile = Object.assign(this._mirrorTile, tile)
      reflectedCamera.tile.x = tile.fullWidth - tile.width - tile.x
    } else {
      reflectedCamera.tile = tile
    }
    reflectPointAcrossPlane(
      reflectedCamera._position,
      cameraPosition,
      this._planePoint,
      this._planeNormal
    )
    reflectPointAcrossPlane(
      reflectedCamera.target,
      camera.target || DEFAULT_TARGET,
      this._planePoint,
      this._planeNormal
    )
    // The up vector the main view is built from, mirrored. For a camera aimed
    // straight up or down that is not its own `up`: see viewUp.
    viewUp(
      reflectedCamera.up,
      cameraPosition,
      camera.target || DEFAULT_TARGET,
      camera.up || DEFAULT_UP
    )
    reflectDirectionAcrossPlane(
      reflectedCamera.up,
      reflectedCamera.up,
      this._planeNormal
    )

    this._clipPlane[0] = this._planeNormal[0]
    this._clipPlane[1] = this._planeNormal[1]
    this._clipPlane[2] = this._planeNormal[2]
    this._clipPlane[3] = -(
      this._planeNormal[0] * this._planePoint[0] +
      this._planeNormal[1] * this._planePoint[1] +
      this._planeNormal[2] * this._planePoint[2]
    )

    mat4.multiply(
      this._reflectionViewProj,
      reflectedCamera.getProjectionMatrix(aspect),
      reflectedCamera.getViewMatrix()
    )
    return true
  }

  /**
   * Write one lighting variant's uniform block into its reused pass state.
   *
   * The block used to be a fresh object literal per variant per frame, plus
   * eight template-literal keys per light. Both are now written into the
   * descriptor the constructor built; `state.lightCount` records how many
   * light slots the block currently carries so a scene that DROPS a light does
   * not leave the surplus slots behind for the shader to read. That is a
   * rebuild, not a steady-state cost: the same change recompiles the lighting
   * shader in _planLighting.
   * @param {{pass: object, lightCount: number}} state - Reusable pass state
   * @param {ArrayLike<number>} cameraPosition - Eye the variant lights from
   * @param {object[]} lights - Scene lights
   * @param {ArrayLike<number>} background - Background colour
   * @param {ArrayLike<number>} sky - Upper hemisphere ambient
   * @param {ArrayLike<number>} ground - Lower hemisphere ambient
   * @param {number} ssaoStrength - 0 disables the AO sample
   * @param {number} envIntensity - 0 disables the environment sample
   * @param {number} [probeEnabled=0] - Whether specular samples the probe
   * @param {number} [probeCapture=0] - Whether this IS a probe capture
   */
  _buildLightingUniforms(
    state,
    cameraPosition,
    lights,
    background,
    sky,
    ground,
    ssaoStrength,
    envIntensity,
    probeEnabled = 0,
    probeCapture = 0,
    fog = null,
    viewMatrix = null,
    orthoView = PERSPECTIVE_VIEW
  ) {
    const uniforms = state.pass.uniforms
    uniforms.u_cameraPos = cameraPosition
    uniforms.u_orthoView = orthoView
    uniforms.u_backgroundColor = background
    uniforms.u_skyColor = sky
    uniforms.u_groundColor = ground
    uniforms.u_ssaoStrength = ssaoStrength
    uniforms.u_envIntensity = envIntensity
    uniforms.u_probeEnabled = probeEnabled
    uniforms.u_probeCapture = probeCapture
    if (fog && typeof fog === 'object' && !Array.isArray(fog) && probeCapture <= 0.5) {
      const fogMode = Object.hasOwn(fog, 'mode') ? fog.mode : undefined
      const fogDistance = Object.hasOwn(fog, 'distance') ? fog.distance : undefined
      const fogColorProp = Object.hasOwn(fog, 'color') ? fog.color : undefined
      const fogNear = Object.hasOwn(fog, 'near') ? fog.near : undefined
      const fogFar = Object.hasOwn(fog, 'far') ? fog.far : undefined
      const fogDensity = Object.hasOwn(fog, 'density') ? fog.density : undefined
      const modeCode = typeof fogMode === 'string' && Object.hasOwn(FOG_MODE_CODE, fogMode)
        ? FOG_MODE_CODE[fogMode]
        : FOG_MODE_CODE.linear
      const distCode = typeof fogDistance === 'string' && Object.hasOwn(FOG_DISTANCE_CODE, fogDistance)
        ? FOG_DISTANCE_CODE[fogDistance]
        : FOG_DISTANCE_CODE.radial
      const fogColor = this._fogColor
      const srcColor = Array.isArray(fogColorProp) ? fogColorProp : FOG_DEFAULTS.color
      const fc0 = Object.hasOwn(srcColor, 0) ? srcColor[0] : undefined
      const fc1 = Object.hasOwn(srcColor, 1) ? srcColor[1] : undefined
      const fc2 = Object.hasOwn(srcColor, 2) ? srcColor[2] : undefined
      fogColor[0] = Number.isFinite(fc0) ? Math.max(0, fc0) : 0
      fogColor[1] = Number.isFinite(fc1) ? Math.max(0, fc1) : 0
      fogColor[2] = Number.isFinite(fc2) ? Math.max(0, fc2) : 0
      uniforms.u_fogMode = modeCode
      uniforms.u_fogDistanceMode = distCode
      uniforms.u_fogColor = fogColor
      uniforms.u_fogNear = Number.isFinite(fogNear) ? fogNear : FOG_DEFAULTS.near
      uniforms.u_fogFar = Number.isFinite(fogFar) ? fogFar : FOG_DEFAULTS.far
      uniforms.u_fogDensity = Number.isFinite(fogDensity) && fogDensity >= 0 ? fogDensity : 0
    } else {
      uniforms.u_fogMode = FOG_MODE_CODE.none
      uniforms.u_fogDistanceMode = FOG_DISTANCE_CODE.radial
      this._fogColor[0] = 0
      this._fogColor[1] = 0
      this._fogColor[2] = 0
      uniforms.u_fogColor = this._fogColor
      uniforms.u_fogNear = FOG_DEFAULTS.near
      uniforms.u_fogFar = FOG_DEFAULTS.far
      uniforms.u_fogDensity = 0
    }
    uniforms.u_viewMatrix = viewMatrix || this._identityMatrix
    // Per-light uniforms. lightType: 0 = point, 1 = directional, 2 = spot.
    // _planLighting clamps NUM_LIGHTS to at least 1 because neither
    // GLSL nor WGSL allows zero-length uniform arrays. When a scene has no
    // lights, explicitly populate slot 0 with an inert zero-intensity
    // directional light so WebGL2 overwrites any previous light's uniforms
    // and WebGPU never evaluates a zeroed point-light slot at the origin.
    const lightList = Array.isArray(lights) ? lights : []
    const lightCount = safeArrayLength(lightList)
    if (lightCount === 0) {
      const keys = lightUniformKeys(0)
      uniforms[keys.position] = DEFAULT_LIGHT_POSITION
      uniforms[keys.color] = ZERO_LIGHT_COLOR
      uniforms[keys.intensity] = 0
      uniforms[keys.lightType] = LIGHT_TYPE_CODE.directional
      uniforms[keys.direction] = DEFAULT_LIGHT_DIRECTION
      uniforms[keys.cosInner] = 1
      uniforms[keys.cosOuter] = 1
      uniforms[keys.falloff] = 0
    } else {
      for (let i = 0; i < lightCount; i++) {
        const light = Object.hasOwn(lightList, i) ? lightList[i] : undefined
        const keys = lightUniformKeys(i)
        if (!isPlainObject(light)) {
          uniforms[keys.position] = DEFAULT_LIGHT_POSITION
          uniforms[keys.color] = ZERO_LIGHT_COLOR
          uniforms[keys.intensity] = 0
          uniforms[keys.lightType] = LIGHT_TYPE_CODE.directional
          uniforms[keys.direction] = DEFAULT_LIGHT_DIRECTION
          uniforms[keys.cosInner] = 1
          uniforms[keys.cosOuter] = 1
          uniforms[keys.falloff] = 0
          continue
        }
        const worldPos = readObjectProperty(light, 'worldPosition')
        const pos = worldPos ?? readObjectProperty(light, 'position')
        uniforms[keys.position] = pos ?? DEFAULT_LIGHT_POSITION
        uniforms[keys.color] = readObjectProperty(light, 'color') || DEFAULT_LIGHT_COLOR
        const intensity = readObjectProperty(light, 'intensity')
        const lightType = readObjectProperty(light, 'lightType')
        uniforms[keys.intensity] = Number.isFinite(intensity) ? intensity : 1
        uniforms[keys.lightType] = typeof lightType === 'string' && Object.hasOwn(LIGHT_TYPE_CODE, lightType)
          ? LIGHT_TYPE_CODE[lightType]
          : 0
        const worldDir = readObjectProperty(light, 'worldDirection')
        const dir = worldDir ?? readObjectProperty(light, 'direction')
        uniforms[keys.direction] = safeLightDirection(dir)
        const angle = readObjectProperty(light, 'angle')
        const penumbra = readObjectProperty(light, 'penumbra')
        const falloff = readObjectProperty(light, 'falloff')
        const rawAngle = Number.isFinite(angle) ? angle : 45
        const rawPenumbra = Number.isFinite(penumbra) ? penumbra : 0.1
        const angleRad = Math.min(Math.max(rawAngle, 0), 180) * Math.PI / 180
        const outerRad = Math.min(angleRad * (1 + Math.max(rawPenumbra, 0)), Math.PI)
        uniforms[keys.cosInner] = Math.cos(angleRad)
        uniforms[keys.cosOuter] = Math.cos(outerRad)
        uniforms[keys.falloff] = Number.isFinite(falloff) ? falloff : 0
      }
    }
    const slotCount = Math.max(lightCount, 1)
    for (let i = slotCount; i < state.lightCount; i++) {
      const keys = lightUniformKeys(i)
      delete uniforms[keys.position]
      delete uniforms[keys.color]
      delete uniforms[keys.intensity]
      delete uniforms[keys.lightType]
      delete uniforms[keys.direction]
      delete uniforms[keys.cosInner]
      delete uniforms[keys.cosOuter]
      delete uniforms[keys.falloff]
    }
    state.lightCount = slotCount
  }

  /**
   * Release the programs that compiled while frames were drawn, and name the next ones anew.
   * A backend registers a program when its compile ends. With names of its own, one that ends
   * after its lifecycle cannot touch the programs of a later one, here or in another renderer.
   */
  _renewPrograms() {
    this._giSequenceTrees = null
    this._setShadowSequence(null)
    MAP_FOR_EACH.call(this._lightingPrograms, entry => {
      try { this._releaseProgram(entry.id) } catch { /* best-effort cleanup */ }
    })
    MAP_CLEAR.call(this._lightingPrograms)
    this._lightingProgram = null
    this._lastLightCount = undefined
    try { this._releaseProgram(this._instancedMeshProgram) } catch { /* best-effort cleanup */ }
    const generation = ++generations
    this._instancedMeshProgram = `${INSTANCED_MESH_PROGRAM}@${generation}`
    this._instancedMeshProgramCompiled = false
  }

  _hasLightingProgram(count) {
    const entry = MAP_GET.call(this._lightingPrograms, count)
    if (!entry) return false
    const programs = readTable(this.backend, 'programs')
    return !programs?.get ||
      (entry.program !== undefined && entry.program === Reflect.apply(programs.get, programs.table, [entry.id]))
  }

  _registerLightingProgram(count, id) {
    const prev = MAP_GET.call(this._lightingPrograms, count)
    if (prev) {
      MAP_DELETE.call(this._lightingPrograms, count)
      if (prev.id !== id) {
        try { this._releaseProgram(prev.id) } catch { /* best-effort cleanup */ }
      }
    }
    const programs = readTable(this.backend, 'programs')
    const compiled = programs?.get ? Reflect.apply(programs.get, programs.table, [id]) : undefined
    MAP_SET.call(this._lightingPrograms, count, { id, program: compiled })
    this._lightingProgram = id
    this._lastLightCount = count
    let evictBudget = MAP_SIZE.call(this._lightingPrograms)
    while (MAP_SIZE.call(this._lightingPrograms) > MAX_DIRECT_LIGHTING_PROGRAMS && evictBudget-- > 0) {
      const oldestCount = MAP_KEYS.call(this._lightingPrograms).next().value
      const oldest = MAP_GET.call(this._lightingPrograms, oldestCount)
      MAP_DELETE.call(this._lightingPrograms, oldestCount)
      if (oldest && oldest.id !== id) {
        try { this._releaseProgram(oldest.id) } catch { /* best-effort cleanup */ }
      }
    }
  }

  _touchLightingProgram(count) {
    const entry = MAP_GET.call(this._lightingPrograms, count)
    if (!entry) return
    MAP_DELETE.call(this._lightingPrograms, count)
    MAP_SET.call(this._lightingPrograms, count, entry)
  }

  _useLightingProgram(count) {
    const entry = MAP_GET.call(this._lightingPrograms, count)
    if (!entry) return
    this._touchLightingProgram(count)
    this._lightingProgram = entry.id
    this._lastLightCount = count
  }

  _planLighting(batch, count) {
    if (this._hasLightingProgram(count)) return
    const id = `scene_lighting@${++generations}`
    const fragment = this.gbufferConfig.getDeferredLightingShader(this._shaderLang, count)
    MAP_SET.call(batch.specs, id, { fragment, perBindingUniforms: true })
    appendOwnArrayItem(batch.accept, () => { this._registerLightingProgram(count, id) })
  }

  _instancedMeshSpec() {
    const lang = this._shaderLang
    const spec = lang === 'wgsl'
      ? {
          vertexWGSL: this.gbufferConfig.getInstancedMeshVertexShader(lang),
          fragment: this.gbufferConfig.getInstancedMeshFragmentShader(lang),
          perBindingUniforms: true
        }
      : {
          vertex: this.gbufferConfig.getInstancedMeshVertexShader(lang),
          fragment: this.gbufferConfig.getInstancedMeshFragmentShader(lang)
        }
    return { ...spec, targets: geometryTargets(false) }
  }

  _planInstances(batch) {
    if (this._instancedMeshProgramCompiled) return
    MAP_SET.call(batch.specs, this._instancedMeshProgram, this._instancedMeshSpec())
    appendOwnArrayItem(batch.accept, () => { this._instancedMeshProgramCompiled = true })
  }

  /**
   * Release the geometry cache and per-node pass state without touching the
   * render targets. For a renderer that outlives the tree it drew — a
   * same-backend recompile — so geometry the new tree no longer declares is
   * not stranded on the GPU. The next render re-uploads what it needs.
   * @param {SceneTree|null} [next] - The new tree. With the same mode of gi() it takes over the
   *   programs and targets of that mode.
   */
  _releaseFilteredEnvironment() {
    if (this._filteredEnvWidth > 0) {
      try { this.backend?.destroyTexture?.(FILTERED_ENV_TEXTURE) } catch { /* best-effort cleanup */ }
    }
    this._filteredEnvWidth = 0
    this._filteredEnvHeight = 0
    this._filteredEnvFormat = null
    this._filteredEnvReady = false
    this._filteredEnvOwnerToken = null
    this._filteredEnvLastNoEnvToken = null
  }

  releaseGeometry(next = null) {
    // Keep the allocation, but refresh every face before lighting the new scene.
    this._primeProbe()
    this._giSequenceTrees = null
    this._setShadowSequence(null)
    this._filteredEnvSequenceTokens = null
    this._filteredEnvLastNoEnvToken = null
    if (next !== null && !next?.environment) this._releaseFilteredEnvironment()
    if (this.volumeRenderer) this.volumeRenderer.dispose()
    if (this.meshRenderer) this.meshRenderer.dispose()
    if (this._gi && this._gi.mode === next?.gi?.mode) this._gi.emitters.clear()
    else this._releaseGi()
  }

  _releaseProgram(id) {
    const programs = readTable(this.backend, 'programs')
    if (!programs) return
    if (programs.get) {
      const program = Reflect.apply(programs.get, programs.table, [id])
      if (!program) return
      if (programs.del) Reflect.apply(programs.del, programs.table, [id])
      const releaseProgram = readObjectProperty(this.backend, 'releaseProgram')
      if (typeof releaseProgram === 'function') Reflect.apply(releaseProgram, this.backend, [program])
    } else if (programs.del) {
      Reflect.apply(programs.del, programs.table, [id])
    }
  }

  dispose() {
    this._lifecycleEpoch++
    this._programRevision++
    this._disposedAtEpoch = this._lifecycleEpoch
    this._discardBuilding?.()
    this._initialized = false
    this._frameTurn = null
    this._probeFrozen = false
    this._probeStateBeforeExport = null
    this._probeSize = 0
    this._probeInitialized = false
    this._probeNextFace = 0
    this._probeSourceToken = null
    this._probeSourceTokens = new WeakMap()
    this._holdsShares = false
    this._filteredEnvWidth = 0
    this._filteredEnvHeight = 0
    this._filteredEnvFormat = null
    this._filteredEnvReady = false
    this._filteredEnvOwnerToken = null
    this._filteredEnvLastNoEnvToken = null
    this._filteredEnvSequenceTokens = null
    this._renewPrograms()
    if (!this.backend) return
    try { this._releaseShadows() } catch { /* best-effort cleanup */ }
    try { this._releaseGi() } catch { /* best-effort cleanup */ }
    const destroySafe = (id) => {
      try {
        this.backend.destroyTexture(id)
      } catch {
        // Best-effort cleanup during disposal.
      }
    }
    for (const tex of ownItems(ALL_TEXTURES)) {
      destroySafe(tex.id)
    }
    for (const tex of ownItems(PROBE_GBUF_TEXTURES)) {
      destroySafe(tex.id)
    }
    destroySafe(REFLECTION_PROBE_TEXTURE)
    destroySafe(REFLECTION_PROBE_FALLBACK)
    destroySafe(FILTERED_ENV_TEXTURE)
    const programs = [...ownItems(SCENE_PROGRAM_IDS)]
    if (this._basePrograms) {
      SET_FOR_EACH.call(this._basePrograms, id => {
        if (id.startsWith('scene_forward_') || id.includes('_deform_')) appendOwnArrayItem(programs, id)
      })
    }
    for (const id of ownItems(programs)) {
      try {
        this._releaseProgram(id)
      } catch {
        // Best-effort cleanup during disposal.
      }
    }
    // Mesh geometry lives in textures the mesh renderer owns — including the
    // bounding box the volume renderer draws, which shares that cache.
    if (this.volumeRenderer) {
      try { this.volumeRenderer.dispose() } catch { /* best-effort cleanup */ }
    }
    if (this.meshRenderer) {
      try { this.meshRenderer.dispose() } catch { /* best-effort cleanup */ }
    }
  }
}
