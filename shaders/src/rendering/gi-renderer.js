// shaders/src/rendering/gi-renderer.js
/**
 * What the scene renderer adds for gi(): the guide view, the passes that gather
 * and filter its light, and the textures of the area lights.
 *
 * The guide is a second, smaller view of the whole frame from the same place,
 * wider than the frame on every side. It ignores the tile, so all tiles of an
 * export read the same light. Nothing here depends on an earlier frame.
 *
 * A face of a cubemap export has six guides, one for each direction, so that the
 * light on both sides of an edge comes from the same surfaces.
 */

import { CameraNode } from '../scene/camera.js'
import { mat4 } from '../scene/linalg.js'
import { depthFormat } from './gbuffer.js'
import { EmitterSet, EMITTER_ROWS, MAX_EMITTERS } from './gi-emitters.js'
import { GI_MODE, giCubeGatherShader, giDepthShader, giFilterShader, giGatherShader, giKeepShader, giMeanShader } from './gi-shaders.js'
import { GiLightingPrograms, OwnPrograms } from './own-programs.js'
import { KeptMeans } from './still-surfaces.js'
import { WorldLight } from './world-light.js'

const MAX_SAFE_ARRAY_LENGTH = 0xffffffff
const MAX_PROTO_DEPTH = 64
const SET_ADD = Set.prototype.add
const SET_HAS = Set.prototype.has
const MAP_HAS = Map.prototype.has
const MAP_SIZE = Object.getOwnPropertyDescriptor(Map.prototype, 'size').get
const WEAK_SET_HAS = WeakSet.prototype.has
const WEAK_SET_ADD = WeakSet.prototype.add

function isNativeMap(value) {
  if (value === null || typeof value !== 'object') return false
  try {
    MAP_SIZE.call(value)
    return true
  } catch {
    return false
  }
}

function isObjectPrototype(proto) {
  return proto !== null &&
    Object.getPrototypeOf(proto) === null &&
    Object.hasOwn(proto, 'constructor') &&
    Object.hasOwn(proto, 'hasOwnProperty') &&
    Object.hasOwn(proto, 'isPrototypeOf') &&
    Object.hasOwn(proto, 'toString')
}

function isPlainRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value)
}

function ownProp(obj, key) {
  return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function safeArrayLength(array) {
  if (!Array.isArray(array)) return -1
  const len = array.length
  return Number.isSafeInteger(len) && len >= 0 && len <= MAX_SAFE_ARRAY_LENGTH ? len : -1
}

function appendOwnArrayItem(target, value) {
  Object.defineProperty(target, target.length, {
    __proto__: null,
    value,
    enumerable: true,
    writable: true,
    configurable: true
  })
}

function setOwnArraySlot(target, index, value) {
  if (Array.isArray(target)) {
    Object.defineProperty(target, index, {
      __proto__: null,
      value,
      enumerable: true,
      writable: true,
      configurable: true
    })
  } else {
    target[index] = value
  }
}

function readObjectProperty(obj, key) {
  if (obj === null || (typeof obj !== 'object' && typeof obj !== 'function') || Array.isArray(obj) || ArrayBuffer.isView(obj)) {
    return undefined
  }
  let current = obj
  const seen = new Set()
  for (let depth = 0; current !== null && depth < MAX_PROTO_DEPTH; depth++) {
    if (SET_HAS.call(seen, current) || isObjectPrototype(current)) return undefined
    SET_ADD.call(seen, current)
    if (Object.hasOwn(current, key)) return obj[key]
    current = Object.getPrototypeOf(current)
  }
  return undefined
}

/** How much wider and higher the guide is than the frame. */
const MARGIN = 1.25
/** The most pixels of the frame's short side that the guide keeps, without its margin. */
const SHORT_SIDE = 360
/** The most pixels of the guide along either side. */
const LONG_SIDE = 2048

export const GUIDE_GBUFFER_PASS_ID = 'scene_gi_gbuf_pass'
export const GUIDE_GBUF_OUTPUTS = Object.freeze({
  color0: 'scene_gi_gbuf_albedo_metallic',
  color1: 'scene_gi_gbuf_normal_roughness',
  color2: 'scene_gi_gbuf_position_emission',
  color3: 'scene_gi_gbuf_depth'
})
// The source of the gather goes to the first, the result of the last filter to
// the second. The distance in alpha needs all 32 bits.
const LIGHT_A = 'scene_gi_light_a'
const LIGHT_B = 'scene_gi_light_b'
const EMITTER_TEXTURE = 'scene_gi_emitters'
const MEAN_TEXTURE = 'scene_gi_emitter_means'

// The light and the normals of six guides side by side.
const CUBE_LIGHT = 'scene_gi_cube_light'
const CUBE_NORMAL = 'scene_gi_cube_normal'
export const CUBE_DIRECTIONS = 6
// The way that each guide looks and its upper side, as an axis of the face's own
// view (0 right, 1 up, 2 forward) and a sign.
const CUBE_TURNS = Object.freeze([[0, 1, 1, 1], [0, -1, 1, 1], [2, -1, 1, 1], [1, 1, 2, -1], [1, -1, 2, 1], [2, 1, 1, 1]])

const GUIDE_TEXTURES = Object.freeze([
  [GUIDE_GBUF_OUTPUTS.color0, 'rgba16f'],
  [GUIDE_GBUF_OUTPUTS.color1, 'rgba16f'],
  [GUIDE_GBUF_OUTPUTS.color2, 'rgba16f'],
  [GUIDE_GBUF_OUTPUTS.color3, 'r32f'],
  [LIGHT_A, 'rgba32f'],
  [LIGHT_B, 'rgba32f']
])

/**
 * The size of the guide for a frame.
 * @param {number} width - Width of the whole frame, not of a tile
 * @param {number} height
 * @param {number[]} [out]
 * @returns {number[]} Width and height in pixels
 */
export function guideSize(width, height, out = [0, 0]) {
  if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) {
    throw new RangeError('Guide dimensions must be positive and finite')
  }
  const scale = Math.min(
    MARGIN,
    MARGIN * SHORT_SIDE / Math.min(width, height),
    LONG_SIDE / Math.max(width, height)
  )
  setOwnArraySlot(out, 0, Math.max(1, Math.round(width * scale)))
  setOwnArraySlot(out, 1, Math.max(1, Math.round(height * scale)))
  return out
}

/** The guide's camera draws with the view matrix of the view it surrounds. */
class GuideCamera extends CameraNode {
  getViewMatrix() {
    return this._viewMatrix
  }

  /** Look along another direction from the same place. */
  look(forward, up) {
    for (let i = 0; i < 3; i++) {
      this.target[i] = this._position[i] + forward[i]
      this.up[i] = up[i]
    }
    super.getViewMatrix()
  }
}

export class GiRenderer {
  /**
   * @param {object} backend
   * @param {'glsl'|'wgsl'} shaderLang
   * @param {'screen'|'world'|'full'} [mode] - For the whole life of this object
   * @param {import('./still-surfaces.js').StillSurfaces|null} [still] - Knows the textures that cannot have changed
   */
  constructor(backend, shaderLang, mode = 'screen', still = null) {
    this.backend = backend
    this._shaderLang = shaderLang
    this.mode = mode
    // A compile can end after its renderer is released. With names of its own it
    // cannot touch the programs of the next one.
    const generation = GiLightingPrograms.nextGeneration()
    this._names = {
      gather: `scene_gi_gather@${generation}`,
      filter: `scene_gi_filter@${generation}`,
      cube: `scene_gi_cube_gather@${generation}`,
      keep: `scene_gi_keep@${generation}`,
      depth: `scene_gi_depth@${generation}`,
      mean: `scene_gi_mean@${generation}`
    }
    this._lighting = new GiLightingPrograms(backend, 'scene_lighting_gi', generation)
    this.emitters = new EmitterSet()
    this.camera = new GuideCamera({ id: '__scene_gi_guide_camera__' })
    this.width = 0
    this.height = 0
    this._size = [0, 0]
    /** Whether the frame is a face of a cubemap export, which gathers from six guides. */
    this.cube = false
    /** Whether the depth holds the shares of lights that cast shadows: what a frame wants, and what the guide has. */
    this.shadowed = false
    this._guideShadowed = false
    this._cubeWidth = 0
    this._axes = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]
    this._extent = 1
    this._programs = new OwnPrograms(backend)
    this._shadowPlans = new WeakSet()
    this._hasTables = false
    this._means = new KeptMeans(still)
    this._intensity = 0

    // The view of the guide, in the form that every gi() shader reads.
    this._forward = [0, 0, -1, 0]
    this._right = [1, 0, 0, 0]
    this._up = [0, 1, 0, 0]
    this._origin = [0, 0, 0]
    // Scale and offset from the uv of a pass to the uv of the guide.
    this._frame = [1, 1, 0, 0]
    this._whole = Object.freeze([1, 1, 0, 0])

    const guidePass = (id, program, from, to, uniforms) => ({
      id,
      program,
      inputs: { u_giLight: from, u_giNormal: GUIDE_GBUF_OUTPUTS.color1 },
      outputs: { color: to },
      clear: true,
      uniforms: { u_giForward: this._forward, u_giRight: this._right, u_giUp: this._up, ...uniforms }
    })
    this.gatherPass = guidePass('scene_gi_gather_pass', this._names.gather, LIGHT_A, LIGHT_B, { u_giRadius: 1 })
    this.filterPasses = [
      guidePass('scene_gi_filter_near_pass', this._names.filter, LIGHT_B, LIGHT_A, { u_giSpacing: 1 }),
      guidePass('scene_gi_filter_wide_pass', this._names.filter, LIGHT_A, LIGHT_B, { u_giSpacing: 4 })
    ]
    /** In the place of the lighting of the guide when nothing gathers its light. */
    this.depthPass = {
      id: 'scene_gi_depth_pass',
      program: this._names.depth,
      inputs: { u_depth: GUIDE_GBUF_OUTPUTS.color3 },
      outputs: { color: LIGHT_A },
      clear: true,
      uniforms: { u_giForward: this._forward, u_giRight: this._right, u_giUp: this._up }
    }
    this.cubePass = {
      id: 'scene_gi_cube_gather_pass',
      program: this._names.cube,
      inputs: { u_giLight: LIGHT_A, u_giCubeLight: CUBE_LIGHT, u_giCubeNormal: CUBE_NORMAL },
      outputs: { color: LIGHT_B },
      clear: true,
      uniforms: { ...this.gatherPass.uniforms }
    }
    const keepPass = (id, from, to) => ({
      id,
      program: this._names.keep,
      inputs: { u_giFrom: from },
      outputs: { color: to },
      viewport: { x: 0, y: 0, w: 0, h: 0 },
      clear: false,
      uniforms: { u_giLeft: 0 }
    })
    this.keepPasses = [
      keepPass('scene_gi_keep_light_pass', LIGHT_A, CUBE_LIGHT),
      keepPass('scene_gi_keep_normal_pass', GUIDE_GBUF_OUTPUTS.color1, CUBE_NORMAL)
    ]
    this._meanPasses = []
    for (let column = 0; column < MAX_EMITTERS; column++) {
      appendOwnArrayItem(this._meanPasses, {
        id: `scene_gi_mean_pass_${column}`,
        program: this._names.mean,
        inputs: { u_albedoTexture: null },
        outputs: { color: MEAN_TEXTURE },
        viewport: { x: column, y: 0, w: 1, h: 1 },
        clear: false,
        uniforms: { u_uvScale: null, u_uvOffset: null }
      })
    }
    /** Light from the scene itself, also from what the picture does not show. */
    this.world = mode === 'screen'
      ? null
      : new WorldLight(backend, shaderLang, {
        forward: this._forward,
        right: this._right,
        up: this._up,
        origin: this._origin,
        source: LIGHT_A,
        gathered: LIGHT_B,
        normal: GUIDE_GBUF_OUTPUTS.color1,
        cubeLight: CUBE_LIGHT,
        cubeNormal: CUBE_NORMAL,
        means: MEAN_TEXTURE,
        filterPasses: this.filterPasses
      }, mode === 'full', generation, still)
  }

  get lightingProgram() {
    return this._lighting.id
  }

  /** Whether the light of the guide itself is gathered. */
  get gathers() {
    return this.mode !== 'world'
  }

  /**
   * Take what a frame needs: its area lights and the place of its guide.
   * @param {GiNode} gi - The scene's gi()
   * @param {CameraNode} camera - The view that the frame draws
   * @param {number} width - Size of the frame, or of its tile
   * @param {number} height
   * @param {boolean} [cube] - Whether the frame is a face of a cubemap export
   * @param {object} [scene] - The light layout and any inputs to WorldLight.prepare()
   */
  prepare(gi, meshNodes, materials, camera, width, height, cube = false, scene = undefined) {
    const lightCount = readObjectProperty(scene, 'lightCount')
    this._lighting.select(lightCount)
    this._intensity = readObjectProperty(gi, 'intensity')
    this.cube = cube && this.gathers
    this._place(camera, width, height)
    this.emitters.collect(meshNodes, materials, this._origin)
    const giRadius = readObjectProperty(gi, 'radius')
    let reach = giRadius
    if (this.world) {
      const worldScene = {}
      if (isPlainRecord(scene)) {
        const sceneKeys = Object.keys(scene)
        for (let i = 0; i < sceneKeys.length; i++) {
          const key = sceneKeys[i]
          if (key === 'lightCount' || key === 'meshNodes' || key === 'materials' || key === 'emitters') continue
          if (Object.prototype.propertyIsEnumerable.call(scene, key)) {
            Object.defineProperty(worldScene, key, {
              __proto__: null,
              value: scene[key],
              enumerable: true,
              writable: true,
              configurable: true
            })
          }
        }
      }
      if (lightCount !== undefined) worldScene.lightCount = lightCount
      worldScene.meshNodes = meshNodes
      worldScene.materials = materials
      worldScene.emitters = this.emitters
      reach = this.world.prepare(worldScene, giRadius)
    }
    this.gatherPass.uniforms.u_giRadius = this.cubePass.uniforms.u_giRadius = reach
  }

  _place(camera, width, height) {
    const rawTile = readObjectProperty(camera, 'tile')
    const tile = isPlainRecord(rawTile) ? rawTile : null
    const near = readObjectProperty(camera, 'near')
    const far = readObjectProperty(camera, 'far')
    const fullWidth = tile ? ownProp(tile, 'fullWidth') : width
    const fullHeight = tile ? ownProp(tile, 'fullHeight') : height
    const size = guideSize(fullWidth, fullHeight, this._size)
    const w = size[0]
    const h = size[1]
    const guide = this.camera
    for (let i = 0; i < 3; i++) {
      this._origin[i] = guide._position[i] = camera._position[i]
      guide.target[i] = camera.target[i]
      guide.up[i] = camera.up[i]
    }
    const view = mat4.copy(guide._viewMatrix, camera.getViewMatrix())
    const projection = readObjectProperty(camera, 'projection')
    const parallel = projection === 'orthographic'
    const half = parallel ? readObjectProperty(camera, 'orthoHeight') / 2 : Math.tan(readObjectProperty(camera, 'fov') * Math.PI / 360)
    const aspect = fullWidth / fullHeight
    // The margin or more on every side. The guide's size is in whole pixels.
    const halfHeight = half * MARGIN * Math.max(1, aspect * h / w)
    const halfWidth = halfHeight * w / h
    guide.projection = projection
    if (parallel) guide.orthoHeight = 2 * halfHeight
    else guide.fov = Math.atan(halfHeight) * 360 / Math.PI
    guide.near = near
    guide.far = far

    for (let i = 0; i < 3; i++) {
      this._right[i] = view[i * 4] * halfWidth
      this._up[i] = view[i * 4 + 1] * halfHeight
      this._forward[i] = -view[i * 4 + 2]
    }
    this._forward[3] = parallel ? 1 : 0
    this._right[3] = near
    this._up[3] = far

    const scaleX = half * aspect / halfWidth
    const scaleY = half / halfHeight
    this._frame[0] = tile ? ownProp(tile, 'width') / fullWidth * scaleX : scaleX
    this._frame[1] = tile ? ownProp(tile, 'height') / fullHeight * scaleY : scaleY
    this._frame[2] = 0.5 + ((tile ? ownProp(tile, 'x') / fullWidth : 0) - 0.5) * scaleX
    this._frame[3] = 0.5 + ((tile ? ownProp(tile, 'y') / fullHeight : 0) - 0.5) * scaleY
  }

  /**
   * Turn the guide of a cube face to one of its six directions: right, left, back,
   * up, down, and the face's own way last. The shader of the gather finds a
   * direction by this order and by these upper sides.
   * @param {number} index
   */
  turn(index) {
    if (!Number.isInteger(index) || index < 0 || index >= CUBE_DIRECTIONS) {
      throw new RangeError(`Guide cube direction index must be an integer in 0..${CUBE_DIRECTIONS - 1}`)
    }
    const right = this._axes[0]
    const up = this._axes[1]
    const forward = this._axes[2]
    if (index === 0) {
      const extent = Math.hypot(this._up[0], this._up[1], this._up[2])
      if (!Number.isFinite(extent) || extent <= 0) {
        throw new RangeError('Guide camera up extent must be positive and finite')
      }
      this._extent = extent
      for (let i = 0; i < 3; i++) {
        right[i] = this._right[i] / this._extent
        up[i] = this._up[i] / this._extent
        forward[i] = this._forward[i]
      }
    }
    const turnEntry = CUBE_TURNS[index]
    const ahead = turnEntry[0]
    const way = turnEntry[1]
    const over = turnEntry[2]
    const side = turnEntry[3]
    const f = this._axes[ahead]
    const u = this._axes[over]
    for (let i = 0; i < 3; i++) {
      this._forward[i] = way * f[i]
      this._up[i] = side * u[i] * this._extent
    }
    for (let i = 0; i < 3; i++) {
      const j = (i + 1) % 3
      const k = (i + 2) % 3
      this._right[i] = this._forward[j] * this._up[k] - this._forward[k] * this._up[j]
    }
    this.camera.look(this._forward, this._up)
  }

  /**
   * Collect the programs before the frame opens.
   * @param {GBufferConfig} config
   * @param {number} lightCount
   * @param {boolean} cube - Whether the frame is a face of a cubemap export
   * @param {boolean} shadowed - Whether a light casts shadows
   * @param {object} batch - Programs and state to install together
   * @param {boolean} mean - Whether a material samples a surface
   */
  plan(config, lightCount, cube, shadowed, batch, mean) {
    const lang = this._shaderLang
    const light = { formats: ['rgba32f'] }
    const color = { formats: ['rgba16f'] }
    this._lighting.plan(batch, lightCount, shadowed,
      () => config.getDeferredLightingShader(lang, lightCount, true, shadowed), this.gathers ? [color, light] : [color])
    const programs = []
    if (!this.gathers) {
      appendOwnArrayItem(programs, [this._names.depth, 0, () => giDepthShader(lang), [light]])
    } else if (cube) {
      appendOwnArrayItem(programs, [this._names.cube, 0, () => giCubeGatherShader(lang), [light]])
      appendOwnArrayItem(programs, [this._names.keep, 0, () => giKeepShader(lang), [light, color]])
    } else {
      appendOwnArrayItem(programs, [this._names.gather, 0, () => giGatherShader(lang), [light]])
    }
    appendOwnArrayItem(programs, [this._names.filter, 0, () => giFilterShader(lang), [light]])
    appendOwnArrayItem(programs, [this._names.mean, 0, () => giMeanShader(lang), [color]])
    for (let i = 0; i < programs.length; i++) {
      const entry = programs[i]
      const id = entry[0]
      const version = entry[1]
      const source = entry[2]
      const targets = entry[3]
      const hasSpec = isNativeMap(batch.specs) ? MAP_HAS.call(batch.specs, id) : batch.specs.has(id)
      if (hasSpec || this._programs.has(id, version)) continue
      if (!mean && id === this._names.mean) continue
      this._programs.plan(batch, id, { fragment: source(), perBindingUniforms: true, targets }, version)
    }
    if (this.world) this.world.plan(config, lightCount, cube, shadowed, this._names.mean, batch)
    // The lighting plan already requires one shadow layout throughout the batch.
    if (this.shadowed !== shadowed && !WEAK_SET_HAS.call(this._shadowPlans, batch)) {
      WEAK_SET_ADD.call(this._shadowPlans, batch)
      appendOwnArrayItem(batch.accept, () => { this.shadowed = shadowed })
    }
  }

  /** Whether the programs and the guide that an idle gi() keeps fit a frame with or without shadows. */
  fits(shadowed) {
    return this.shadowed === shadowed && (this.width === 0 || this._guideShadowed === shadowed)
  }

  _readTexture(id) {
    const textures = readObjectProperty(this.backend, 'textures')
    const getFn = readObjectProperty(textures, 'get')
    return typeof getFn === 'function' ? getFn.call(textures, id) : undefined
  }

  /** A failed target does not yet belong to the cube or the emitter tables. */
  _createTarget(id, spec) {
    const previous = this._readTexture(id)
    try {
      this.backend.createTexture(id, spec)
    } catch (error) {
      const current = this._readTexture(id)
      if (current && current !== previous) {
        try { this.backend.destroyTexture(id) } catch { /* preserve the allocation error */ }
      }
      throw error
    }
  }

  /** Create the textures of this frame and send its area lights. */
  allocate() {
    const width = this._size[0]
    const height = this._size[1]
    // After one that could not be created all of them are made anew.
    const sized = width === this.width && height === this.height && this._guideShadowed !== null
    if (!sized || this.shadowed !== this._guideShadowed) {
      if (!sized) this._releaseGuide()
      const createdGuide = []
      this.width = width
      this.height = height
      // Until all of them stand the guide fits neither.
      this._guideShadowed = null
      try {
        for (let i = 0; i < GUIDE_TEXTURES.length; i++) {
          const entry = GUIDE_TEXTURES[i]
          const id = entry[0]
          const type = entry[1]
          // Only the depth changes with the shadows.
          if (sized && type !== 'r32f') continue
          if (sized) this.backend.destroyTexture(id)
          const format = type === 'r32f' ? depthFormat(this.shadowed) : type
          const spec = { width, height, format, usage: ['render', 'sample', 'copySrc'] }
          if (this._shaderLang === 'wgsl' && format === 'rgba32f') spec.rowOrder = 'top-down'
          this._createTarget(id, spec)
          if (!sized) appendOwnArrayItem(createdGuide, id)
        }
      } catch (error) {
        if (!sized) {
          for (let i = 0; i < createdGuide.length; i++) {
            try { this.backend.destroyTexture(createdGuide[i]) } catch { /* preserve the allocation error */ }
          }
          this.width = 0
          this.height = 0
          this._guideShadowed = false
        }
        throw error
      }
      this._guideShadowed = this.shadowed
    }
    if (this.cube && this._cubeWidth === 0) {
      const cubeWidth = width * CUBE_DIRECTIONS
      const spec = { width: cubeWidth, height, format: 'rgba32f', usage: ['render', 'sample', 'copySrc'] }
      // Each keeps the row order of the guide's own target.
      const normal = { ...spec, format: 'rgba16f' }
      if (this._shaderLang === 'wgsl') spec.rowOrder = 'top-down'
      this._createTarget(CUBE_LIGHT, spec)
      try {
        this._createTarget(CUBE_NORMAL, normal)
      } catch (error) {
        try { this.backend.destroyTexture(CUBE_LIGHT) } catch { /* preserve the allocation error */ }
        throw error
      }
      this._cubeWidth = cubeWidth
    }
    let createdMeanTable = false
    if (!this._hasTables) {
      this._createTarget(MEAN_TEXTURE, { width: MAX_EMITTERS, height: 1, format: 'rgba16f', usage: ['render', 'sample', 'copySrc'] })
      createdMeanTable = true
      this._means.forget()
    }
    try {
      this.backend.uploadDataTexture(EMITTER_TEXTURE, this.emitters.data, MAX_EMITTERS, EMITTER_ROWS)
    } catch (error) {
      if (createdMeanTable) {
        try { this.backend.destroyTexture(MEAN_TEXTURE) } catch { /* preserve the upload error */ }
      }
      throw error
    }
    if (createdMeanTable) this._hasTables = true
    this.world?.allocate(width, height)
  }

  /** Take the mean of each emitter texture, before any lighting pass. One that cannot have changed stays. */
  drawMeans(frameState) {
    const { textures, textureCount } = this.emitters
    const texLen = safeArrayLength(textures)
    if (texLen <= 0 || !Number.isSafeInteger(textureCount) || textureCount <= 0) return
    const count = Math.min(textureCount, texLen, this._meanPasses.length)
    for (let i = 0; i < count; i++) {
      if (!Object.hasOwn(textures, i)) continue
      const entry = textures[i]
      if (!isPlainRecord(entry)) continue
      const surface = ownProp(entry, 'surface')
      if (typeof surface !== 'string' || !surface) continue
      const uvScale = ownProp(entry, 'uvScale')
      const uvOffset = ownProp(entry, 'uvOffset')
      if (!this._means.due(i, surface, uvScale, uvOffset, frameState)) continue
      const pass = this._meanPasses[i]
      pass.inputs.u_albedoTexture = `global_${surface}`
      pass.uniforms.u_uvScale = uvScale
      pass.uniforms.u_uvOffset = uvOffset
      this.backend.executePass(pass, frameState)
    }
  }

  /** A frame that fails can take its passes with it. */
  forget() {
    this._means.forget()
    this.world?.forget()
  }

  /** Keep what the guide shows in one direction of a cube. */
  keep(index, frameState) {
    for (let i = 0; i < this.keepPasses.length; i++) {
      const pass = this.keepPasses[i]
      pass.uniforms.u_giLeft = pass.viewport.x = index * this.width
      pass.viewport.w = this.width
      pass.viewport.h = this.height
      this.backend.executePass(pass, frameState)
    }
  }

  /** Gather and filter the light that the source pass wrote. */
  drawBounce(frameState) {
    const gather = this.cube ? this.cubePass : this.gatherPass
    if (this.world) {
      this.world.draw(frameState, this.gathers ? gather : null)
      return
    }
    this.backend.executePass(gather, frameState)
    this.backend.executePass(this.filterPasses[0], frameState)
    this.backend.executePass(this.filterPasses[1], frameState)
  }

  /**
   * Give a lighting pass its share of gi().
   * @param {object} pass - Pass descriptor with lightingProgram
   * @param {number} mode - One of GI_MODE
   */
  bind(pass, mode) {
    pass.program = this.lightingProgram
    const { inputs, uniforms } = pass
    inputs.u_giLight = LIGHT_B
    inputs.u_giNormal = GUIDE_GBUF_OUTPUTS.color1
    inputs.u_giEmitters = EMITTER_TEXTURE
    inputs.u_giMeans = MEAN_TEXTURE
    uniforms.u_giForward = this._forward
    uniforms.u_giRight = this._right
    uniforms.u_giUp = this._up
    uniforms.u_giFrame = mode === GI_MODE.source ? this._whole : this._frame
    uniforms.u_giOrigin = this._origin
    uniforms.u_giIntensity = this._intensity
    uniforms.u_giMode = mode
    uniforms.u_giEmitterCount = this.emitters.count
  }

  /** The target of the pass that lights the guide. */
  get source() {
    return LIGHT_A
  }

  _releaseGuide() {
    this.releaseCube()
    const hadGuide = this.width > 0
    this.width = 0
    this.height = 0
    if (hadGuide) {
      for (let i = 0; i < GUIDE_TEXTURES.length; i++) {
        this.backend.destroyTexture(GUIDE_TEXTURES[i][0])
      }
    }
  }

  /** Release what only the faces of a cubemap export need. */
  releaseCube() {
    const hadCube = this._cubeWidth > 0
    this._cubeWidth = 0
    if (hadCube) {
      this.backend.destroyTexture(CUBE_LIGHT)
      this.backend.destroyTexture(CUBE_NORMAL)
    }
  }

  /**
   * Release every texture and program.
   * @param {(id: string) => void} releaseProgram
   */
  release(releaseProgram) {
    this.world?.release(releaseProgram)
    this._releaseGuide()
    if (this._hasTables) {
      this._hasTables = false
      this.backend.destroyTexture(MEAN_TEXTURE)
      this.backend.destroyTexture(EMITTER_TEXTURE)
    }
    this._lighting.release(releaseProgram)
    this._programs.release(releaseProgram)
    this.emitters.clear()
  }
}
