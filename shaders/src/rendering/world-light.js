// shaders/src/rendering/world-light.js
/**
 * World light for gi(): bounced light from the meshes of the scene, wherever they are.
 *
 * The passes stand in world-shaders.js, the copy of the scene in world-bodies.js and the grid
 * of the probes in world-grid.js. The passes run between the lit guide and the filters of gi().
 *
 * Nothing builds up over time: every frame has the whole light. A frame keeps the rays and
 * their light from the one before only when nothing that they read has changed. Then it would
 * make the same ones again.
 */

import { GI_DEFAULTS } from '../scene/gi.js'
import { depthFormat, gBufferFormats } from './gbuffer.js'
import { EMITTER_ROWS, MAX_EMITTERS } from './gi-emitters.js'
import { GI_MODE, guideView } from './gi-shaders.js'
import { GiLightingPrograms, OwnPrograms } from './own-programs.js'
import { hasRayShape } from './ray-shapes.js'
import { KeptMeans } from './still-surfaces.js'
import { BODIES_PER_ROW, BODY_TEXELS, NODES_PER_ROW, WorldBodies } from './world-bodies.js'
import { LoopBoxes, WorldGrid } from './world-grid.js'
import {
  PATCH_TILE, TILE, worldGatherShader, worldJoinShader, worldSpreadShader, worldTraceShader
} from './world-shaders.js'

/**
 * The loop is looked at so many times, and less often in a scene of many bodies, where each time
 * costs more. Both numbers are prime, so a motion that comes back a whole number of times in the
 * loop is seen at as many places of its way, unless that number is a multiple of this one.
 */
const LOOP_TIMES = 127
const LOOP_TIMES_OF_MANY = 31
const MANY = 512
/**
 * From this square of its spread over its distance on, a patch opens into its rays. They cost
 * most of the gather, and with a lower limit nearly every patch of a small room opens.
 */
const OPENS = 0.1
/** So far above its surface a point looks out, in cells. */
const LOOKOUT = 0.1

export const HIT_OUTPUTS = Object.freeze({
  color0: 'scene_world_hit_albedo_metallic',
  color1: 'scene_world_hit_normal_inside',
  color2: 'scene_world_hit_position_emission',
  color3: 'scene_world_hit_depth'
})
export const HIT_LIGHT = 'scene_world_hit_light'
const PATCH_OUTPUTS = Object.freeze({
  color0: 'scene_world_patch_light',
  color1: 'scene_world_patch_place',
  color2: 'scene_world_patch_normal'
})
const PATCH_HIDDEN = 'scene_world_patch_hidden'
const BODIES = 'scene_world_bodies'
const TREE = 'scene_world_tree'
const MEANS = 'scene_world_means'
const EMITTERS = 'scene_world_emitters'
const SMALL = 'scene_world_light'
const SPREAD = 'scene_world_light_guide'
/** What the picture adds: nothing, the frame, or the six directions of a cubemap face. */
const PICTURES = Object.freeze(['none', 'frame', 'cube'])
const FALLBACK = 'scene_albedo_fallback'
const UV_ONE = Object.freeze([1, 1])
const UV_ZERO = Object.freeze([0, 0])
const NO_VIEW = Object.freeze([0, 0, 0, 0])
/** For a scene without a body. */
const EMPTY_TABLE = new Float32Array(BODIES_PER_ROW * BODY_TEXELS * 4)
const EMPTY_TREE = new Float32Array(NODES_PER_ROW * 2 * 4)
const TypedArrayProto = Object.getPrototypeOf(Int8Array.prototype)
const typedArrayLength = Object.getOwnPropertyDescriptor(TypedArrayProto, 'length').get
const typedArrayTag = Object.getOwnPropertyDescriptor(TypedArrayProto, Symbol.toStringTag).get
const MAP_CLEAR = Map.prototype.clear
const MAP_KEYS = Map.prototype.keys
const MAP_GET = Map.prototype.get
const MAP_SET = Map.prototype.set
const MAP_HAS = Map.prototype.has
const MAP_DELETE = Map.prototype.delete
const MAP_SIZE = Object.getOwnPropertyDescriptor(Map.prototype, 'size').get
const WEAK_MAP_GET = WeakMap.prototype.get
const WEAK_MAP_SET = WeakMap.prototype.set
const WEAK_SET_HAS = WeakSet.prototype.has
const WEAK_SET_ADD = WeakSet.prototype.add
const WEAK_SET_DELETE = WeakSet.prototype.delete

function isNativeMap(value) {
  if (value === null || typeof value !== 'object') return false
  try {
    MAP_SIZE.call(value)
    return true
  } catch {
    return false
  }
}

function isPlainRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value)
}

function safeArrayLength(value) {
  if (!Array.isArray(value)) return 0
  const length = value.length
  return Number.isSafeInteger(length) && length >= 0 && length <= 0xffffffff ? length : 0
}

function ownArrayItem(list, index) {
  return Array.isArray(list) && Number.isInteger(index) && index >= 0 && index < safeArrayLength(list) && Object.hasOwn(list, index)
    ? list[index]
    : undefined
}

function defineOwnArraySlot(list, index, value) {
  Object.defineProperty(list, index, {
    __proto__: null,
    value, writable: true, enumerable: true, configurable: true
  })
}

function appendOwnArrayItem(list, item) {
  defineOwnArraySlot(list, list.length, item)
}

function snapshotMeshNodes(nodes) {
  const length = safeArrayLength(nodes)
  const meshes = []
  for (let i = 0; i < length; i++) {
    if (!Object.hasOwn(nodes, i)) continue
    const node = nodes[i]
    if (isPlainRecord(node)) {
      appendOwnArrayItem(meshes, node)
    }
  }
  return meshes
}

function readNumericTypedArrayLength(value) {
  if (!ArrayBuffer.isView(value)) return -1
  let tag
  try {
    tag = typedArrayTag.call(value)
  } catch {
    return -1
  }
  if (tag === undefined || tag === 'BigInt64Array' || tag === 'BigUint64Array') return -1
  try {
    const length = typedArrayLength.call(value)
    return length >= 0 ? length : -1
  } catch {
    return -1
  }
}

/**
 * What the bodies of a scene fill during its loop. The grid of the probes stands still in that.
 * @param {import('../scene/tree.js').SceneTree} tree
 * @param {(time: number) => void} setPhase - Moves the scene to a place of its loop, from 0 to 1
 * @returns {LoopBoxes}
 */
export function measureLoop(tree, setPhase) {
  const boxes = new LoopBoxes()
  const bodies = new WorldBodies()
  let times = 1
  try {
    for (let i = 0; i < times; i++) {
      setPhase(i / times)
      if (tree.hasReplicateNodes) tree.expandReplicatedInstances()
      boxes.widen(bodies.collect(tree.getMeshNodes()))
      if (i === 0) times = bodies.count > MANY ? LOOP_TIMES_OF_MANY : LOOP_TIMES
    }
  } catch {
    // A value that the scene cannot take at some time is reported by the frame of that time.
    // Until then each frame finds its own places for the probes.
    return new LoopBoxes()
  }
  return boxes
}

export class WorldLight {
  /**
   * @param {object} backend
   * @param {'glsl'|'wgsl'} shaderLang
   * @param {object} guide - What gi() shares: the vectors of its view, which it writes in
   *   place, the names of its textures, and its passes
   * @param {boolean} withPicture - Whether light from close by comes from the picture
   * @param {number} generation - Keeps the names of its programs apart from those of others
   * @param {import('./still-surfaces.js').StillSurfaces|null} [still] - Knows the textures that cannot have changed
   */
  constructor(backend, shaderLang, guide, withPicture, generation, still = null) {
    this.backend = backend
    this._shaderLang = shaderLang
    this._names = {
      trace: `scene_world_trace@${generation}`,
      gather: `scene_world_gather@${generation}`,
      spread: `scene_world_spread@${generation}`
    }
    for (let i = 0; i < PICTURES.length; i++) {
      const picture = PICTURES[i]
      this._names[picture] = `scene_world_join_${picture}@${generation}`
    }
    this._lighting = new GiLightingPrograms(backend, 'scene_world_lighting', generation)
    this.bodies = new WorldBodies()
    this.grid = new WorldGrid()
    this.withPicture = withPicture
    this._programs = new OwnPrograms(backend)
    this._layouts = new WeakMap()
    this._cube = false
    this._shadowed = false
    this._boxes = new LoopBoxes()
    this._textures = new Map()
    this._surfaces = []
    this._meanOf = surface => this._columnOf(surface)
    this._means = new KeptMeans(still)
    this._emitters = new Float32Array(MAX_EMITTERS * EMITTER_ROWS * 4)
    this._emitterCount = 0
    /** Whether something can change that no number here shows, such as a texture. */
    this._alive = true
    this._kept = new Float64Array(256)
    this._length = 0
    this._loop = null
    /** Whether the textures hold the bodies of this frame. */
    this._sent = false
    /** Whether they hold the rays of the last frame, and their light. */
    this._holds = false
    /** Whether they hold the patches of those rays. With a picture these follow the camera. */
    this._joined = false

    this._first = [0, 0, 0, 1]
    this._many = [2, 2, 2, 1]
    this._read = [OPENS, LOOKOUT, 0]
    this._origin = [0, 0, 0, 0]
    this._corner = [0, 0, 0]
    this._guide = guide

    const grid = { u_worldFirst: this._first, u_worldMany: this._many }
    this.tracePass = this._createTracePass()
    const { forward, right, up } = guide
    const uniforms = { u_giForward: forward, u_giRight: right, u_giUp: up, u_giOrigin: this._origin, ...grid }
    const inputs = { u_giLight: guide.source, u_giNormal: guide.normal, u_hitLight: HIT_LIGHT, u_hitNormal: HIT_OUTPUTS.color1 }
    const patches = { u_hitDepth: HIT_OUTPUTS.color3, u_patchLight: PATCH_OUTPUTS.color0, u_patchPlace: PATCH_OUTPUTS.color1, u_patchNormal: PATCH_OUTPUTS.color2 }
    const pass = (step, program, more, outputs) => ({
      id: `scene_world_${step}_pass`,
      program,
      inputs: { ...inputs, ...more },
      outputs,
      drawBuffers: Object.keys(outputs).length,
      clear: true,
      uniforms: step === 'join' ? uniforms : { ...uniforms, u_worldRead: this._read }
    })
    const cube = { u_giCubeLight: guide.cubeLight, u_giCubeNormal: guide.cubeNormal }
    this._joinPasses = {}
    for (let i = 0; i < PICTURES.length; i++) {
      const picture = PICTURES[i]
      this._joinPasses[picture] = pass(
        'join',
        this._names[picture],
        picture === 'cube' ? cube : {},
        withPicture ? { ...PATCH_OUTPUTS, color3: PATCH_HIDDEN } : PATCH_OUTPUTS
      )
    }
    if (withPicture) patches.u_patchHidden = PATCH_HIDDEN
    this._gatherPass = pass('gather', this._names.gather, patches, { color: SMALL })
    this._spreadPass = pass('spread', this._names.spread,
      { ...patches, u_worldLight: SMALL, ...(withPicture ? { u_pictureLight: guide.gathered } : {}) }, { color: SPREAD })
    const filterPasses = guide.filterPasses
    const near = Array.isArray(filterPasses) ? ownArrayItem(filterPasses, 0) : filterPasses?.[0]
    const wide = Array.isArray(filterPasses) ? ownArrayItem(filterPasses, 1) : filterPasses?.[1]
    const from = (filter, name) => ({ ...filter, id: `scene_world_filter_${name}_pass`, inputs: { ...filter.inputs, u_giLight: SPREAD } })
    this._filters = { near: from(near, 'near'), wide: from(wide, 'wide') }
    this._meanPasses = []
  }

  _createTracePass() {
    return {
      id: 'scene_world_trace_pass',
      program: this._names.trace,
      inputs: { u_worldBodies: BODIES, u_worldTree: TREE, u_worldMeans: FALLBACK },
      outputs: HIT_OUTPUTS,
      drawBuffers: 4,
      clear: true,
      uniforms: { u_worldFirst: this._first, u_worldMany: this._many, u_worldNodes: 0 }
    }
  }

  /**
   * Take what a frame needs, before it opens.
   * @param {object} frame
   * @param {object[]} frame.meshNodes
   * @param {object[]} frame.volumeNodes
   * @param {object} frame.meshRenderer - Resolves materials
   * @param {object} frame.materials
   * @param {import('./gi-emitters.js').EmitterSet} frame.emitters - Those of this frame
   * @param {LoopBoxes|null} frame.loop - What the bodies fill during the whole loop
   * @param {number} [frame.lightCount] - Light slots of the accepted draw
   * @param {boolean} frame.shadowed - Whether a light casts shadows
   * @param {boolean} frame.environment - Whether a surface lights the scene
   * @param {number} radius - How far the gather of the picture may reach
   * @returns {number} How far it reaches here
   */
  prepare({ meshNodes, volumeNodes, meshRenderer, materials, emitters, loop, lightCount, shadowed, environment }, radius) {
    if (this._lighting.select(lightCount)) this._holds = false
    this._surfaces.length = 0
    const meshes = snapshotMeshNodes(meshNodes)
    this.bodies.collect(meshes, node => meshRenderer.resolveMaterial(node, materials), emitters, this._meanOf)
    if (this.bodies.changed) this._sent = false
    // Another scene can equal the one before it in every number here and differ in its triangles.
    if (!this._sent || loop !== this._loop) this._holds = false
    this._loop = loop
    this.grid.fit(this._frameBoxes(loop))
    const { grid, _first: first, _many: many } = this
    for (let k = 0; k < 3; k++) {
      this._corner[k] = first[k] = grid.first[k]
      many[k] = grid.many[k]
    }
    first[3] = grid.step
    many[3] = grid.tilesAcross
    this.tracePass.uniforms.u_worldNodes = this.bodies.nodeCount
    // The table of the area lights with an origin that no camera moves.
    emitters.relativeTo(first, this._emitters)
    this._emitterCount = emitters.count
    // A shadow of something that is not in the table can move without a sign here.
    let unseen = false
    if (shadowed) {
      if (Array.isArray(volumeNodes)) {
        const volumeCount = safeArrayLength(volumeNodes)
        for (let i = 0; i < volumeCount; i++) {
          if (Object.hasOwn(volumeNodes, i)) {
            unseen = true
            break
          }
        }
      }
      if (!unseen) {
        for (let i = 0; i < meshes.length; i++) {
          const node = meshes[i]
          const meshType = Object.hasOwn(node, 'meshType') ? node.meshType : undefined
          if (!hasRayShape(meshType)) {
            unseen = true
            break
          }
        }
      }
    }
    this._alive = environment || unseen || this._surfaces.length > 0 || emitters.textureCount > 0
    const reach = Math.max(0, Math.min(Number.isFinite(radius) ? radius : GI_DEFAULTS.radius, grid.step))
    this._read[2] = (reach / grid.step) ** 2
    for (let k = 0; k < 3; k++) this._origin[k] = this._guide.origin[k]
    return reach
  }

  /** The box of each body over the loop, widened where this frame leaves it. */
  _frameBoxes(loop) {
    const { bodies } = this
    if (!loop || loop.count !== bodies.count) return bodies
    if (loop.holds(bodies)) return loop
    this._boxes.copy(loop).widen(bodies)
    return this._boxes
  }

  _columnOf(surface) {
    const count = safeArrayLength(this._surfaces)
    for (let i = 0; i < count; i++) {
      if (Object.hasOwn(this._surfaces, i) && this._surfaces[i] === surface) return i
    }
    const column = this._surfaces.length
    appendOwnArrayItem(this._surfaces, surface)
    return column
  }

  /** A refused build must not invalidate the guide that the current scene uses. */
  plan(config, lightCount, cube, shadowed, meanProgram, batch) {
    const layout = WEAK_MAP_GET.call(this._layouts, batch)
    if (layout && (layout.cube !== cube || layout.meanProgram !== meanProgram || layout.shadowed !== shadowed)) {
      throw new Error('Joint scene staging cannot mix world lighting layouts')
    }
    if (!layout) WEAK_MAP_SET.call(this._layouts, batch, { cube, meanProgram, shadowed })
    if (!layout && (this._cube !== cube || this._meanProgram !== meanProgram || this._shadowed !== shadowed)) {
      appendOwnArrayItem(batch.accept, () => {
        this._cube = cube
        this._meanProgram = meanProgram
        if (this._shadowed !== shadowed) {
          this._shadowed = shadowed
          this.tracePass = this._createTracePass()
        }
      })
    }
    const lang = this._shaderLang
    const view = guideView(lang)
    const picture = this._pictureFor(cube)
    const join = []
    const joinOutputCount = Object.keys(this._joinPasses[picture].outputs).length
    for (let i = 0; i < joinOutputCount; i++) appendOwnArrayItem(join, 'rgba16f')
    const names = this._names
    const lighting = this._lighting.plan(batch, lightCount, shadowed,
      () => config.getDeferredLightingShader(lang, lightCount, 'hits', shadowed), [{ formats: ['rgba16f'] }])
    if (lighting) appendOwnArrayItem(batch.accept, () => { this._holds = false })
    const programs = [
      [names.trace, Number(shadowed), () => worldTraceShader(lang, shadowed), gBufferFormats(shadowed)],
      [names[picture], 0, () => worldJoinShader(lang, view, picture), join],
      [names.gather, 0, () => worldGatherShader(lang, view, this.withPicture)],
      [names.spread, 0, () => worldSpreadShader(lang, view, this.withPicture)]
    ]
    for (let i = 0; i < programs.length; i++) {
      const spec = programs[i]
      const id = spec[0]
      const version = spec[1]
      const source = spec[2]
      const formats = spec.length > 3 ? spec[3] : ['rgba32f']
      const hasSpec = isNativeMap(batch.specs) ? MAP_HAS.call(batch.specs, id) : batch.specs.has(id)
      if (hasSpec || this._programs.has(id, version)) continue
      this._programs.plan(batch, id, { fragment: source(), perBindingUniforms: true, targets: [{ formats }] }, version)
      if (id === names.trace) appendOwnArrayItem(batch.accept, () => { this._holds = false })
      if (id === names[picture]) appendOwnArrayItem(batch.accept, () => { this._joined = false })
    }
  }

  _pictureFor(cube) {
    return !this.withPicture ? 'none' : cube ? 'cube' : 'frame'
  }

  /** Create the textures of this frame and send the copy of the scene. */
  allocate(width, height) {
    const { grid, bodies } = this
    const topDown = this._shaderLang === 'wgsl' ? 'top-down' : undefined
    const across = grid.tilesAcross
    const down = grid.tilesDown
    const hitW = across * TILE
    const hitH = down * TILE
    const patchW = across * PATCH_TILE
    const patchH = down * PATCH_TILE
    const hitSpecs = [
      [HIT_OUTPUTS.color0, 'rgba16f', undefined],
      [HIT_OUTPUTS.color1, 'rgba16f', undefined],
      [HIT_OUTPUTS.color2, 'rgba16f', undefined],
      [HIT_OUTPUTS.color3, depthFormat(this._shadowed), undefined],
      [HIT_LIGHT, 'rgba16f', topDown]
    ]
    for (let i = 0; i < hitSpecs.length; i++) {
      const spec = hitSpecs[i]
      if (this._want(spec[0], hitW, hitH, spec[1], spec[2])) this._holds = false
    }
    const patchIds = Object.values(PATCH_OUTPUTS)
    for (let i = 0; i < patchIds.length; i++) {
      if (this._want(patchIds[i], patchW, patchH, 'rgba16f')) this._joined = false
    }
    if (this.withPicture) this._want(PATCH_HIDDEN, patchW, patchH, 'rgba16f')
    this._want(SMALL, Math.ceil(width / 2), Math.ceil(height / 2), 'rgba32f', topDown)
    this._want(SPREAD, width, height, 'rgba32f', topDown)

    MAP_SET.call(this._textures, BODIES, null)
    MAP_SET.call(this._textures, TREE, null)
    MAP_SET.call(this._textures, EMITTERS, null)
    if (!this._sent) {
      const { table, nodes, rows, nodeRows } = bodies
      const hasTable = readNumericTypedArrayLength(table) > 0
      this.backend.uploadDataTexture(BODIES, hasTable ? table : EMPTY_TABLE, BODIES_PER_ROW * BODY_TEXELS, hasTable ? rows : 1)
      const hasTree = readNumericTypedArrayLength(nodes) > 0
      this.backend.uploadDataTexture(TREE, hasTree ? nodes : EMPTY_TREE, NODES_PER_ROW * 2, hasTree ? nodeRows : 1)
      this._sent = true
    }
    this.backend.uploadDataTexture(EMITTERS, this._emitters, MAX_EMITTERS, EMITTER_ROWS)

    const { inputs } = this.tracePass
    if (this._surfaces.length === 0) this._drop(MEANS)
    else if (this._want(MEANS, this._surfaces.length, 1, 'rgba16f')) this._means.forget()
    inputs.u_worldMeans = this._surfaces.length > 0 ? MEANS : FALLBACK
  }

  get lightingProgram() {
    return this._lighting.id
  }

  /** Returns whether it had to create the texture. */
  _want(id, width, height, format, rowOrder) {
    const texture = MAP_GET.call(this._textures, id)
    if (texture && texture.width === width && texture.height === height && texture.format === format) return false
    // When the new one cannot be created, a later frame has to miss it.
    if (texture) this._drop(id)
    const spec = { width, height, format, usage: ['render', 'sample', 'copySrc'] }
    if (rowOrder) spec.rowOrder = rowOrder
    this.backend.createTexture(id, spec)
    MAP_SET.call(this._textures, id, { width, height, format })
    return true
  }

  _drop(id) {
    if (!MAP_HAS.call(this._textures, id)) return
    this.backend.destroyTexture(id)
    MAP_DELETE.call(this._textures, id)
  }

  /**
   * Give the pass that lights the hits what it reads of gi(). It has the lights of the scene
   * already. Nothing in it follows the camera.
   */
  bind(pass) {
    pass.program = this.lightingProgram
    const { inputs, uniforms } = pass
    inputs.u_giLight = this._guide.source
    inputs.u_giNormal = this._guide.normal
    inputs.u_giEmitters = EMITTERS
    inputs.u_giMeans = this._guide.means
    uniforms.u_giForward = NO_VIEW
    uniforms.u_giRight = NO_VIEW
    uniforms.u_giUp = NO_VIEW
    uniforms.u_giFrame = NO_VIEW
    uniforms.u_giOrigin = this._corner
    uniforms.u_giIntensity = 1
    uniforms.u_giMode = GI_MODE.source
    uniforms.u_giEmitterCount = this._emitterCount
    uniforms.u_worldFirst = this._first
    uniforms.u_worldMany = this._many
  }

  /**
   * Whether the hits of the last frame and their light are those of this one. Everything that
   * they read must be the same number. When it is not, trace() and the lighting have to run.
   * @param {object} lighting - The pass that lights the hits, ready to run
   */
  keeps(lighting) {
    let at = 0
    let same = true
    const seen = new WeakSet()
    const noteNumber = value => {
      if (at === this._kept.length) {
        const longer = new Float64Array(at * 2)
        longer.set(this._kept)
        this._kept = longer
      }
      if (!Object.is(this._kept[at], value)) {
        this._kept[at] = value
        same = false
      }
      at++
    }
    const note = value => {
      if (typeof value === 'number') {
        noteNumber(value)
      } else if (Array.isArray(value)) {
        if (WEAK_SET_HAS.call(seen, value)) return
        WEAK_SET_ADD.call(seen, value)
        const length = safeArrayLength(value)
        for (let i = 0; i < length; i++) {
          if (Object.hasOwn(value, i)) note(value[i])
        }
        WEAK_SET_DELETE.call(seen, value)
      } else if (ArrayBuffer.isView(value)) {
        const length = readNumericTypedArrayLength(value)
        for (let i = 0; i < length; i++) {
          const item = value[i]
          if (typeof item === 'number') noteNumber(item)
        }
      }
    }
    noteNumber(Number(this._shadowed))
    const passes = [this.tracePass, lighting]
    for (let p = 0; p < passes.length; p++) {
      const pass = passes[p]
      const uniforms = isPlainRecord(pass) && Object.hasOwn(pass, 'uniforms')
        ? pass.uniforms
        : null
      if (!isPlainRecord(uniforms)) continue
      const names = Object.keys(uniforms)
      for (let i = 0; i < names.length; i++) {
        const name = names[i]
        if (Object.prototype.propertyIsEnumerable.call(uniforms, name)) note(uniforms[name])
      }
    }
    note(this._emitters)
    if (at !== this._length) same = false
    this._length = at
    this._holds = this._holds && same && !this._alive
    return this._holds
  }

  /** The rays of this frame have their light. The next frame can keep both, unless this one read what no number shows. */
  hold() {
    this._holds = !this._alive
  }

  /** A frame that fails can take its passes with it. */
  forget() {
    this._holds = false
    this._joined = false
    this._means.forget()
  }

  /** Send out the rays. The lighting of what they met follows. The mean of a texture that cannot have changed stays. */
  trace(frameState) {
    this._joined = false
    const surfaceCount = this._surfaces.length
    for (let i = 0; i < surfaceCount; i++) {
      const surface = this._surfaces[i]
      let pass = Object.hasOwn(this._meanPasses, i) ? this._meanPasses[i] : undefined
      if (pass === undefined) {
        pass = {
          id: `scene_world_mean_pass_${i}`,
          program: null,
          surface: null,
          inputs: { u_albedoTexture: null },
          outputs: { color: MEANS },
          viewport: { x: i, y: 0, w: 1, h: 1 },
          clear: false,
          uniforms: { u_uvScale: UV_ONE, u_uvOffset: UV_ZERO }
        }
        defineOwnArraySlot(this._meanPasses, i, pass)
      }
      pass.program = this._meanProgram
      if (pass.surface !== surface) {
        pass.surface = surface
        pass.inputs.u_albedoTexture = `global_${surface}`
      }
      if (this._means.due(i, pass.surface, UV_ONE, UV_ZERO, frameState)) this.backend.executePass(pass, frameState)
    }
    this.backend.executePass(this.tracePass, frameState)
  }

  /**
   * Bring the light to the guide and filter it, in the place of the gather of gi().
   * @param {object} frameState
   * @param {object|null} gatherPass - The gather of the picture
   */
  draw(frameState, gatherPass) {
    const { backend } = this
    if (this.withPicture || !this._joined) backend.executePass(this._joinPasses[this._pictureFor(this._cube)], frameState)
    this._joined = true
    backend.executePass(this._gatherPass, frameState)
    if (gatherPass) backend.executePass(gatherPass, frameState)
    backend.executePass(this._spreadPass, frameState)
    // World light is smooth after the first joining. Only a picture needs both filters.
    if (gatherPass) {
      backend.executePass(this._filters.near, frameState)
      const filterPasses = this._guide.filterPasses
      const widePass = Array.isArray(filterPasses)
        ? ownArrayItem(filterPasses, 1)
        : filterPasses?.[1]
      backend.executePass(widePass, frameState)
    } else backend.executePass(this._filters.wide, frameState)
  }

  /** @param {(id: string) => void} releaseProgram */
  release(releaseProgram) {
    const textureIds = []
    const iter = MAP_KEYS.call(this._textures)
    for (let step = iter.next(); !step.done; step = iter.next()) {
      appendOwnArrayItem(textureIds, step.value)
    }
    MAP_CLEAR.call(this._textures)
    for (let i = 0; i < textureIds.length; i++) this.backend.destroyTexture(textureIds[i])
    this._lighting.release(releaseProgram)
    this._programs.release(releaseProgram)
    this.bodies.clear()
    this._sent = false
    this.forget()
  }
}
