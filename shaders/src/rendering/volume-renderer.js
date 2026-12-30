// shaders/src/rendering/volume-renderer.js
import { degToRad } from '../scene/math.js'
import { mat4, numericViewLength } from '../scene/linalg.js'
import {
  SCENE_GBUFFER_PASS_ID,
  boundedNumber,
  finiteVector,
  formatDiagnosticText,
  invertOrIdentity,
  isFiniteClipPlane
} from './mesh-renderer.js'

/**
 * Shared stand-ins for "this node has no material" / "no pbr block".
 *
 * `materialRecord || {}` and `mat.pbr || {}` each minted a fresh object per
 * volume per frame on the no-material path. They are only ever read, and
 * freezing them makes that a guarantee rather than a convention.
 */
const EMPTY_MATERIAL = Object.freeze({})
const EMPTY_PBR = Object.freeze({})

const DEFAULT_COLOR = Object.freeze([1, 1, 1])
const DEFAULT_CLIP_PLANE = Object.freeze([0, 0, 0, 0])
/** Stand-in eye for a camera with no position, shared rather than minted. */
const DEFAULT_CAMERA_POSITION = Object.freeze([0, 0, 5])
const DEFAULT_OUTPUTS = Object.freeze({
  color0: 'scene_gbuf_albedo_metallic',
  color1: 'scene_gbuf_normal_roughness',
  color2: 'scene_gbuf_position_emission',
  color3: 'scene_gbuf_depth'
})

/**
 * The bounding box every volume node rasterizes.
 *
 * Size [2,2,2] spans local [-1,1]^3 — the body space every existing marcher
 * works in, so the slab test, step size and atlas sampling copied from render3d
 * need no rescaling. One entry in the shared geometry cache serves every volume
 * in the program.
 */
const BOX_PARAMS = Object.freeze({ size: Object.freeze([2, 2, 2]) })

/**
 * Resolution of the global vol0..vol7 atlases.
 *
 * The pipeline hardwires them to 64 x 4096 rgba16f, so anything routed through
 * a volN surface is a 64-cube regardless of the producing effect's volumeSize.
 * Phase 1 states that here rather than pretending to plumb a value through.
 */
const VOLUME_ATLAS_SIZE = 64

/**
 * The `u_mode` values the volume fragment shader branches on.
 *
 * mode is a per-NODE property, so it is a uniform on one program rather than a
 * second program: two volumes in one scene can want different algorithms, and
 * the scene renderer compiles its programs by name with no define machinery to
 * specialize them with. The shader names the same values (MODE_VOXEL 1).
 *
 * Anything unrecognized falls back to smooth. The compiler rejects an unknown
 * mode with a located error, so this only guards a hand-built tree — but an
 * out-of-range int would leave the shader's branch to chance.
 */
const VOLUME_MODES = Object.freeze(Object.assign(Object.create(null), { smooth: 0, voxel: 1 }))
const DEFAULT_VOLUME_MODE = 0

const MAX_ARRAY_LENGTH = 0xffffffff
const MAX_PROTO_DEPTH = 64
const SET_HAS = Set.prototype.has
const SET_ADD = Set.prototype.add
const MAP_GET = Map.prototype.get
const MAP_SET = Map.prototype.set
const MAP_CLEAR = Map.prototype.clear
const WEAK_MAP_GET = WeakMap.prototype.get
const WEAK_MAP_SET = WeakMap.prototype.set
const TypedArrayProto = Object.getPrototypeOf(Int8Array.prototype)
const typedArrayAt = TypedArrayProto.at
const typedArraySet = TypedArrayProto.set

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

function ownProp(obj, key) {
  return isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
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

function safeArrayLength(value) {
  if (!Array.isArray(value)) return 0
  const length = value.length
  return Number.isSafeInteger(length) && length >= 0 && length <= MAX_ARRAY_LENGTH ? length : 0
}

function appendOwnArrayItem(arr, item) {
  Object.defineProperty(arr, arr.length, {
    __proto__: null,
    value: item,
    writable: true,
    enumerable: true,
    configurable: true
  })
}

function readMatrix16(value, out) {
  if (Array.isArray(value)) {
    const length = value.length
    if (!Number.isSafeInteger(length) || length < 16 || length > MAX_ARRAY_LENGTH) return false
    for (let i = 0; i < 16; i++) {
      if (!Object.hasOwn(value, i)) return false
    }
    for (let i = 0; i < 16; i++) {
      if (!Object.hasOwn(value, i)) return false
      const component = value[i]
      if (typeof component !== 'number' || !Number.isFinite(Math.fround(component))) return false
      out[i] = component
    }
    return true
  }
  if (numericViewLength(value) < 16) return false
  for (let i = 0; i < 16; i++) {
    let component
    try {
      component = typedArrayAt.call(value, i)
    } catch {
      return false
    }
    if (typeof component !== 'number' || !Number.isFinite(Math.fround(component))) return false
    out[i] = component
  }
  return true
}

function isRayExtent(value) {
  return typeof value === 'number' && Math.fround(value) > 0 && Number.isFinite(Math.fround(value))
}

function setRayFrame(rayRect, rayHalf, camera, projMatrix, width, height) {
  const rawTile = ownProp(camera, 'tile')
  const x = ownProp(rawTile, 'x')
  const y = ownProp(rawTile, 'y')
  const w = ownProp(rawTile, 'width')
  const h = ownProp(rawTile, 'height')
  const fw = ownProp(rawTile, 'fullWidth')
  const fh = ownProp(rawTile, 'fullHeight')
  const hasTile = typeof x === 'number' && Number.isFinite(Math.fround(x)) &&
    typeof y === 'number' && Number.isFinite(Math.fround(y)) &&
    isRayExtent(w) && isRayExtent(h) && isRayExtent(fw) && isRayExtent(fh)
  const isOrtho = projMatrix[15] === 1
  const fullWidth = hasTile ? fw : width
  const fullHeight = hasTile ? fh : height
  const tileWidth = hasTile ? w : fullWidth
  const tileHeight = hasTile ? h : fullHeight
  const fullAspect = fullWidth / fullHeight

  if (isOrtho) {
    const orthoHeight = ownProp(camera, 'orthoHeight')
    if (typeof orthoHeight === 'number' && Number.isFinite(orthoHeight) && orthoHeight > 0) {
      const halfH = orthoHeight * 0.5
      const halfW = halfH * fullAspect
      if (isRayExtent(halfW) && isRayExtent(halfH)) {
        const matchesProj =
          Math.abs(projMatrix[0] * halfW * (tileWidth / fullWidth) - 1) < 1e-3 &&
          Math.abs(projMatrix[5] * halfH * (tileHeight / fullHeight) - 1) < 1e-3 &&
          (hasTile || (projMatrix[12] === 0 && projMatrix[13] === 0))
        if (matchesProj) {
          rayRect[0] = hasTile ? x : 0
          rayRect[1] = hasTile ? y : 0
          rayRect[2] = fullWidth
          rayRect[3] = fullHeight
          rayHalf[0] = halfW
          rayHalf[1] = halfH
          rayHalf[2] = 0
          rayHalf[3] = 0
          return
        }
      }
    }
  } else {
    const fov = ownProp(camera, 'fov')
    if (typeof fov === 'number' && Number.isFinite(fov) && fov > 0 && fov < 180) {
      const halfH = Math.tan(degToRad(fov) * 0.5)
      const halfW = halfH * fullAspect
      if (isRayExtent(halfW) && isRayExtent(halfH)) {
        const matchesProj =
          Math.abs(projMatrix[0] * halfW * (tileWidth / fullWidth) - 1) < 1e-3 &&
          Math.abs(projMatrix[5] * halfH * (tileHeight / fullHeight) - 1) < 1e-3 &&
          (hasTile || (projMatrix[8] === 0 && projMatrix[9] === 0))
        if (matchesProj) {
          rayRect[0] = hasTile ? x : 0
          rayRect[1] = hasTile ? y : 0
          rayRect[2] = fullWidth
          rayRect[3] = fullHeight
          rayHalf[0] = halfW
          rayHalf[1] = halfH
          rayHalf[2] = 0
          rayHalf[3] = 0
          return
        }
      }
    }
  }

  rayRect[0] = 0
  rayRect[1] = 0
  rayRect[2] = width
  rayRect[3] = height
  const rawSx = (typeof projMatrix[0] === 'number' && Number.isFinite(projMatrix[0]) && projMatrix[0] !== 0)
    ? 1 / projMatrix[0] : 1
  const rawSy = (typeof projMatrix[5] === 'number' && Number.isFinite(projMatrix[5]) && projMatrix[5] !== 0)
    ? 1 / projMatrix[5] : 1
  const sx = Number.isFinite(Math.fround(rawSx)) ? rawSx : 1
  const sy = Number.isFinite(Math.fround(rawSy)) ? rawSy : 1
  const ox = isOrtho ? -projMatrix[12] : projMatrix[8]
  const oy = isOrtho ? -projMatrix[13] : projMatrix[9]
  const cx = (typeof ox === 'number' && Number.isFinite(ox)) ? ox * sx : 0
  const cy = (typeof oy === 'number' && Number.isFinite(oy)) ? oy * sy : 0
  rayHalf[0] = sx
  rayHalf[1] = sy
  rayHalf[2] = Number.isFinite(Math.fround(cx)) ? cx + 0 : 0
  rayHalf[3] = Number.isFinite(Math.fround(cy)) ? cy + 0 : 0
}

/**
 * Builds the G-buffer fill passes for volume() scene nodes.
 *
 * Parallel to MeshRenderer, and deliberately not part of it: what it emits is a
 * raymarch, not geometry. It does share the mesh renderer's geometry cache —
 * the bounding box is an ordinary primitive and there is no reason to upload a
 * second copy of one, or to duplicate the cache's disposal.
 */
export class VolumeRenderer {
  /**
   * @param {MeshRenderer} meshRenderer - Owns the geometry cache the bounding
   *   box is uploaded through, and the textures it is released with.
   */
  constructor(meshRenderer) {
    this.meshRenderer = meshRenderer
    // Keyed by pass id (main, planar, each probe face) and then weakly by node,
    // exactly as MeshRenderer does: the same node now has one pass object per
    // G-buffer variant, and a single shared object would carry the last
    // variant's outputs and camera into every earlier one within a frame.
    this._passStates = new Map() // passId -> WeakMap<node, reusable pass state>
    this._variantStates = new Map() // passId -> reusable { passes, viewMatrix, projMatrix }
  }

  dispose() {
    // Box geometry belongs to the mesh renderer's cache, which disposes it.
    MAP_CLEAR.call(this._passStates)
    MAP_CLEAR.call(this._variantStates)
  }

  /** Forget the reusable passes. See MeshRenderer.forgetPasses(). */
  forgetPasses() {
    MAP_CLEAR.call(this._passStates)
  }

  /**
   * Reusable per-VARIANT state — the pass list and this variant's view and
   * projection matrices — mirroring MeshRenderer._variantState, and for the
   * same reasons: the list was a fresh `[]` per call, the matrices a fresh
   * mat4 per camera query, and the copy is what keeps each variant's uniforms
   * holding the matrix that variant was built with when several variants share
   * one camera.
   * @param {string} passId - Pass variant this state belongs to
   * @returns {{passes: object[], viewMatrix: Float32Array, projMatrix: Float32Array}}
   */
  _variantState(passId) {
    let state = MAP_GET.call(this._variantStates, passId)
    if (!state) {
      state = {
        passes: [],
        viewMatrix: mat4.create(),
        projMatrix: mat4.create(),
        scratchView: mat4.create(),
        scratchProj: mat4.create(),
        scratchModel: mat4.create(),
        rayRect: [0, 0, 1, 1],
        rayHalf: [1, 1, 0, 0]
      }
      MAP_SET.call(this._variantStates, passId, state)
    }
    return state
  }

  /**
   * Reusable per-node pass state for one pass variant, mirroring
   * MeshRenderer._passState.
   *
   * Rewritten in place each frame; only the identity is stable. Rebuilding
   * these per frame would allocate two matrices, a colour array, three texture
   * names and three object literals per volume per variant per frame.
   * @param {string} passId - Pass variant this state belongs to
   * @param {object} node - Volume node the pass draws
   * @param {object} handle - Geometry handle carrying the box texture ids
   * @param {string} surface - Volume atlas selected for this draw
   * @returns {object} Reusable { pass, uniforms, inputs, invModelMatrix, normalMatrix, baseColorRgba }
   */
  _passState(passId, node, handle, surface) {
    let byNode = MAP_GET.call(this._passStates, passId)
    if (!byNode) {
      byNode = new WeakMap()
      MAP_SET.call(this._passStates, passId, byNode)
    }
    let state = WEAK_MAP_GET.call(byNode, node)
    // The texture names derive from the geometry handle, so rebuild if it moves.
    if (state && state.meshId === handle.meshId) return state

    const modelMatrix = mat4.create()
    const invModelMatrix = mat4.create()
    const normalMatrix = mat4.create()
    const baseColorRgba = [0, 0, 0, 1]
    const inputs = {
      u_positions: `global_${handle.meshId}_positions`,
      u_normals: `global_${handle.meshId}_normals`,
      u_uvs: `global_${handle.meshId}_uvs`,
      // frameState.surfaces already routes vol0..vol7 from the pipeline, so
      // this resolves with no extra plumbing. The content is this frame's when
      // a chain before the scene wrote it, and the previous frame's otherwise,
      // as for surface(oN) materials and environment(oN).
      u_volumeAtlas: `global_${formatDiagnosticText(surface)}`
    }
    const uniforms = {
      u_modelMatrix: null,
      u_invModelMatrix: invModelMatrix,
      u_viewMatrix: null,
      u_projectionMatrix: null,
      u_normalMatrix: normalMatrix,
      u_cameraPos: null,
      u_meshTexWidth: handle.texWidth,
      u_volumeSize: VOLUME_ATLAS_SIZE,
      u_threshold: 0.5,
      u_mode: DEFAULT_VOLUME_MODE,
      u_baseColor: baseColorRgba,
      u_hasMaterial: 0,
      u_metallic: 0,
      u_roughness: 1,
      u_emissionStrength: 0,
      u_clipPlane: null,
      u_clipEnabled: 0,
      u_rayRect: null,
      u_rayHalf: null
    }
    const pass = {
      // Deliberately the SAME id the mesh passes of this variant use. On WebGL2
      // that is what puts both on one framebuffer and therefore one depth
      // buffer, which is what the volume/mesh compositing depends on. See
      // SCENE_GBUFFER_PASS_ID.
      id: passId,
      program: 'scene_volume_gbuf',
      // 'triangles' is what attaches a depth buffer and enables the depth test
      // on BOTH backends; without it the volume could not composite against
      // meshes at all.
      drawMode: 'triangles',
      // Back faces only. One fragment per covered pixel, and the box stays
      // drawn when the camera is inside it. Stated rather than defaulted: the
      // backends disagree on the default for an MRT triangles pass.
      //
      // The same value is correct in the mirrored planar variant, and that is
      // derived rather than inherited. The reflection camera is built by
      // lookAt() from a mirrored position, target and up, and lookAt always
      // produces a proper rigid frame — determinant +1, measured — so the
      // mirroring never reaches the winding: a back face seen from the mirrored
      // eye is genuinely a back face. (The planar MESH passes use 'none' for an
      // unrelated reason: single-sided geometry such as a plane, viewed from the
      // far side of the reflector, would vanish under any culling. A closed box
      // has no such problem.) 'front' therefore stays both one-fragment-per-
      // pixel and robust to the mirrored eye landing inside the box, which
      // 'back' would not be.
      cullMode: 'front',
      count: handle.vertexCount,
      inputs,
      outputs: null,
      drawBuffers: 4,
      clear: false,
      uniforms
    }
    state = {
      pass,
      uniforms,
      inputs,
      modelMatrix,
      invModelMatrix,
      normalMatrix,
      baseColorRgba,
      meshId: handle.meshId,
      surface
    }
    WEAK_MAP_SET.call(byNode, node, state)
    return state
  }

  /**
   * Build a pass per volume node, filling one scene G-buffer variant.
   * @param {object[]} volumeNodes - Nodes from SceneTree.getVolumeNodes()
   * @param {object} materials - Interned material records by key
   * @param {CameraNode} camera - View the volume is marched from
   * @param {number} width - G-buffer width
   * @param {number} height - G-buffer height
   * @param {object} [opts]
   * @param {object} [opts.outputs] - colorN -> texture id map. Defaults to the
   *   main G-buffer; the planar reflection and each probe face pass their own.
   * @param {string} [opts.passId] - Pass id, which is what the WebGL2 backend
   *   keys its MRT framebuffer (and therefore its depth buffer) on. Must be the
   *   SAME id the mesh passes of this variant use.
   * @param {Float32Array|number[]} [opts.clipPlane] - World-space plane
   *   (xyz = normal, w = -dot(normal, point)); a marched hit behind it is
   *   discarded. Absent means no clipping.
   * @param {boolean} [opts.firstClear=false] - Whether the first volume pass is
   *   the first pass into this G-buffer variant this frame and must therefore
   *   clear it. Mesh passes run first, so this is true only when the variant's
   *   mesh list came out empty.
   */
  buildVolumePasses(volumeNodes, materials, camera, width, height, opts = {}) {
    const safeOpts = isRecord(opts) ? opts : {}
    const passId = ownProp(safeOpts, 'passId') ?? SCENE_GBUFFER_PASS_ID
    // Reused across frames; the caller consumes it before asking for the same
    // variant again. See MeshRenderer._variantState.
    const variant = this._variantState(passId)
    const passes = variant.passes
    passes.length = 0
    const volumeCount = safeArrayLength(volumeNodes)
    if (volumeCount === 0) return passes
    const getGeometry = readObjectProperty(this.meshRenderer, 'getGeometry')
    if (typeof getGeometry !== 'function') {
      throw new TypeError('VolumeRenderer.buildVolumePasses requires a meshRenderer with getGeometry()')
    }
    const getViewMatrix = readObjectProperty(camera, 'getViewMatrix')
    const getProjectionMatrix = readObjectProperty(camera, 'getProjectionMatrix')
    if (typeof getViewMatrix !== 'function' || typeof getProjectionMatrix !== 'function') {
      throw new TypeError('VolumeRenderer.buildVolumePasses requires a camera with getViewMatrix() and getProjectionMatrix()')
    }
    if (!isRayExtent(width) || !isRayExtent(height)) {
      throw new RangeError(
        `VolumeRenderer.buildVolumePasses requires positive finite width and height, got ${formatDiagnosticText(width)}x${formatDiagnosticText(height)}`
      )
    }

    const rawClipPlane = ownProp(safeOpts, 'clipPlane')
    let clipPlane = DEFAULT_CLIP_PLANE
    let clipEnabled = 0
    if (rawClipPlane !== undefined && rawClipPlane !== null) {
      if (!isFiniteClipPlane(rawClipPlane)) {
        throw new TypeError('VolumeRenderer.buildVolumePasses opts.clipPlane must be a 4-element finite numeric vector')
      }
      clipPlane = rawClipPlane
      clipEnabled = 1
    }

    const geometry = Reflect.apply(getGeometry, this.meshRenderer, ['box', BOX_PARAMS])
    if (!geometry) return passes
    const handle = {
      meshId: ownProp(geometry, 'meshId'),
      vertexCount: ownProp(geometry, 'vertexCount'),
      texWidth: ownProp(geometry, 'texWidth')
    }
    if (typeof handle.meshId !== 'string' || handle.meshId.length === 0 ||
        typeof handle.vertexCount !== 'number' || !Number.isSafeInteger(handle.vertexCount) || handle.vertexCount < 1 ||
        typeof handle.texWidth !== 'number' || !Number.isSafeInteger(handle.texWidth) || handle.texWidth < 1) {
      throw new TypeError('VolumeRenderer.buildVolumePasses requires a valid box geometry handle')
    }

    const aspect = width / height
    const rawView = Reflect.apply(getViewMatrix, camera, [])
    if (!readMatrix16(rawView, variant.scratchView)) {
      throw new TypeError('VolumeRenderer.buildVolumePasses: camera.getViewMatrix() must return a 16-element matrix')
    }
    const rawProj = Reflect.apply(getProjectionMatrix, camera, [aspect])
    if (!readMatrix16(rawProj, variant.scratchProj)) {
      throw new TypeError('VolumeRenderer.buildVolumePasses: camera.getProjectionMatrix() must return a 16-element matrix')
    }
    typedArraySet.call(variant.viewMatrix, variant.scratchView)
    typedArraySet.call(variant.projMatrix, variant.scratchProj)
    const viewMatrix = variant.viewMatrix
    const projMatrix = variant.projMatrix
    setRayFrame(variant.rayRect, variant.rayHalf, camera, projMatrix, width, height)
    const cameraPos = finiteVector(readObjectProperty(camera, '_position'), 3, DEFAULT_CAMERA_POSITION)
    const firstClear = ownProp(safeOpts, 'firstClear') === true
    const rawOutputs = ownProp(safeOpts, 'outputs')
    const outputs = isRecord(rawOutputs) ? rawOutputs : DEFAULT_OUTPUTS

    for (let i = 0; i < volumeCount; i++) {
      if (!Object.hasOwn(volumeNodes, i)) continue
      const node = volumeNodes[i]
      if (!isRecord(node)) continue
      const getWorldMatrix = readObjectProperty(node, 'getWorldMatrix')
      if (typeof getWorldMatrix !== 'function') continue
      const rawModel = Reflect.apply(getWorldMatrix, node, [])
      if (!readMatrix16(rawModel, variant.scratchModel)) continue

      const materialId = ownProp(node, 'materialId')
      const hasValidMatId = (typeof materialId === 'string' && materialId.length > 0) || Number.isFinite(materialId)
      const rawMaterial = hasValidMatId ? ownProp(materials, materialId) : undefined
      const materialRecord = isRecord(rawMaterial) ? rawMaterial : undefined
      const mat = materialRecord || EMPTY_MATERIAL
      const rawPbr = ownProp(mat, 'pbr')
      const pbr = isRecord(rawPbr) ? rawPbr : EMPTY_PBR
      const baseColor = finiteVector(ownProp(mat, 'baseColor'), 3, DEFAULT_COLOR)
      const metallic = boundedNumber(ownProp(pbr, 'metallic'), 0, 0, 1)
      const roughness = boundedNumber(ownProp(pbr, 'roughness'), 1, 0.045, 1)
      const emission = boundedNumber(ownProp(mat, 'emission'), 0, 0, Number.POSITIVE_INFINITY)

      const surface = ownProp(node, 'surface')
      const state = this._passState(passId, node, handle, surface)
      const { pass, uniforms, inputs, modelMatrix, invModelMatrix, normalMatrix, baseColorRgba } = state

      if (!Object.is(state.surface, surface)) {
        state.surface = surface
        inputs.u_volumeAtlas = `global_${formatDiagnosticText(surface)}`
      }

      typedArraySet.call(modelMatrix, variant.scratchModel)
      // World -> local carries the ray into the box's own [-1,1] space. A
      // singular transform has no such inverse; identity (and one warning) is
      // the honest answer, because an unchecked invert would leave the reused
      // buffer holding the PREVIOUS frame's ray transform. See
      // invertOrIdentity.
      invertOrIdentity(invModelMatrix, modelMatrix, node, 'volume')
      // Local -> world for the field gradient. transpose(inverse(model)) is the
      // normal matrix, which is exactly what the mesh vertex shader uses to
      // carry ITS local vertex normals to world; the gradient is no different.
      mat4.transpose(normalMatrix, invModelMatrix)

      baseColorRgba[0] = baseColor[0]
      baseColorRgba[1] = baseColor[1]
      baseColorRgba[2] = baseColor[2]
      baseColorRgba[3] = 1.0

      pass.count = handle.vertexCount
      pass.outputs = outputs
      pass.clear = firstClear && passes.length === 0

      uniforms.u_modelMatrix = modelMatrix
      uniforms.u_viewMatrix = viewMatrix
      uniforms.u_projectionMatrix = projMatrix
      uniforms.u_cameraPos = cameraPos
      uniforms.u_meshTexWidth = handle.texWidth
      uniforms.u_threshold = boundedNumber(ownProp(node, 'threshold'), 0.5, 0, 1)
      // Rewritten every frame like every other uniform here: the pass state is
      // reused in place, so a mode written only at construction would pin the
      // node to whatever it was built with.
      const mode = ownProp(node, 'mode')
      uniforms.u_mode = (typeof mode === 'string' && Object.hasOwn(VOLUME_MODES, mode))
        ? VOLUME_MODES[mode]
        : DEFAULT_VOLUME_MODE
      // A material replaces the atlas-derived albedo outright; without one the
      // shader falls back to the volume's own RGB. surface() albedo is rejected
      // at compile time (an isosurface has no UVs), so there is never a texture.
      uniforms.u_hasMaterial = materialRecord ? 1 : 0
      uniforms.u_metallic = metallic
      uniforms.u_roughness = roughness
      uniforms.u_emissionStrength = emission
      uniforms.u_clipPlane = clipPlane
      uniforms.u_clipEnabled = clipEnabled
      uniforms.u_rayRect = variant.rayRect
      uniforms.u_rayHalf = variant.rayHalf

      appendOwnArrayItem(passes, pass)
    }
    return passes
  }
}
