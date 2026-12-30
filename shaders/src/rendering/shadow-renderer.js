// shaders/src/rendering/shadow-renderer.js
/**
 * What the scene renderer adds for lights that cast shadows: one depth map for each
 * of them, drawn from the light, and what the programs of a G-buffer need to read it.
 *
 * A map follows from the scene of the frame alone. It does not depend on the camera,
 * so the main view, a tile, a mirrored view, a probe or cube face and the guide of
 * gi() all read the same one, in the same way. Nothing here depends on an earlier frame.
 */

import { CameraNode } from '../scene/camera.js'
import { MAX_SHADOWED_LIGHTS } from '../scene/light.js'
import { INSTANCED_MESH_PROGRAM } from './mesh-instancing.js'
import { deformProgram, deformVertexStage } from './deform-shaders.js'
import { geometryTargets } from './gbuffer.js'
import { OwnPrograms } from './own-programs.js'
import { CasterBoxes, SHADOW_MAP_SIZE, ShadowView } from './shadow-fit.js'
import { shadowDepthShader } from './shadow-shaders.js'
import { volumeFragmentGLSL, volumeFragmentWGSL } from './volume-shaders.js'

/**
 * The distance from a light's camera to the front of its map, as a share of the depth range.
 * A fixed distance would cost a very small scene the digits of its depth.
 */
const BEFORE = 2 ** -10
const MAX_SHADOW_LIGHTING_PROGRAMS = 8

/** The programs of a scene without shadows. */
const MESH_PROGRAM = 'scene_mesh_gbuf'
const VOLUME_PROGRAM = 'scene_volume_gbuf'

const MAP_GET = Map.prototype.get
const MAP_HAS = Map.prototype.has
const MAP_SET = Map.prototype.set
const MAP_DELETE = Map.prototype.delete
const MAP_CLEAR = Map.prototype.clear
const MAP_FOR_EACH = Map.prototype.forEach
const MAP_SIZE = Object.getOwnPropertyDescriptor(Map.prototype, 'size').get
const SET_SIZE = Object.getOwnPropertyDescriptor(Set.prototype, 'size').get
const SET_ADD = Set.prototype.add
const SET_HAS = Set.prototype.has
const SET_FOR_EACH = Set.prototype.forEach
const WEAK_MAP_GET = WeakMap.prototype.get
const WEAK_MAP_SET = WeakMap.prototype.set

function isNativeMap(value) {
  if (value === null || typeof value !== 'object') return false
  try {
    MAP_SIZE.call(value)
    return true
  } catch {
    return false
  }
}

function hasSpec(specs, id) {
  return isNativeMap(specs) ? MAP_HAS.call(specs, id) : specs.has(id)
}

function setSpec(specs, id, spec) {
  if (isNativeMap(specs)) MAP_SET.call(specs, id, spec)
  else specs.set(id, spec)
}

function firstMapKey(map) {
  let found = false
  let first
  MAP_FOR_EACH.call(map, (_value, key) => {
    if (!found) {
      found = true
      first = key
    }
  })
  return first
}

function appendOwnArrayItem(list, value) {
  Object.defineProperty(list, list.length, {
    __proto__: null,
    value,
    writable: true,
    enumerable: true,
    configurable: true
  })
}

const mapTexture = slot => `scene_shadow_map_${slot}`
const SLOTS = (() => {
  const slots = []
  for (let slot = 0; slot < MAX_SHADOWED_LIGHTS; slot++) {
    appendOwnArrayItem(slots, Object.freeze({
      texture: mapTexture(slot),
      outputs: Object.freeze({ color: mapTexture(slot) }),
      passId: `scene_shadow_pass_${slot}`,
      side: `u_shadowSide${slot}`,
      over: `u_shadowOver${slot}`,
      depth: `u_shadowDepth${slot}`,
      from: `u_shadowFrom${slot}`,
      map: `u_shadowMap${slot}`,
      input: `u_shadowTexture${slot}`
    }))
  }
  return Object.freeze(slots)
})()

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const MAX_ARRAY_LENGTH = 0xffffffff
const MAX_PROTO_DEPTH = 64
const TypedArrayProto = Object.getPrototypeOf(Int8Array.prototype)
const typedArrayLength = Object.getOwnPropertyDescriptor(TypedArrayProto, 'length').get
const typedArrayTag = Object.getOwnPropertyDescriptor(TypedArrayProto, Symbol.toStringTag).get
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

function ownProp(obj, key) {
  return obj !== null && typeof obj === 'object' && !Array.isArray(obj) && Object.hasOwn(obj, key)
    ? obj[key]
    : undefined
}

function safeArrayLength(value) {
  if (!Array.isArray(value)) return 0
  const length = value.length
  return Number.isSafeInteger(length) && length >= 0 && length <= MAX_ARRAY_LENGTH ? length : 0
}

function setOwnProperty(target, key, value) {
  if (target === null || typeof target !== 'object') return
  if (Object.hasOwn(target, key)) {
    target[key] = value
  } else {
    Object.defineProperty(target, key, {
      __proto__: null,
      value,
      writable: true,
      enumerable: true,
      configurable: true
    })
  }
}

function appendAccept(list, fn) {
  const array = Array.isArray(list)
  if (!array && (list === null || typeof list !== 'object')) return
  const push = array ? undefined : list.push
  if (array || push === Array.prototype.push) {
    const length = list.length ?? 0
    if (!Number.isSafeInteger(length) || length < 0 || length >= MAX_ARRAY_LENGTH) return
    Object.defineProperty(list, length, {
      __proto__: null,
      value: fn,
      writable: true,
      enumerable: true,
      configurable: true
    })
    if (!array) setOwnProperty(list, 'length', length + 1)
  } else if (typeof push === 'function') {
    Reflect.apply(push, list, [fn])
  }
}

function readObjectProperty(target, key) {
  if (target === null || (typeof target !== 'object' && typeof target !== 'function')) {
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

function readProgramTable(backend) {
  const programs = readObjectProperty(backend, 'programs')
  if (isNativeMap(programs)) return { programs, get: MAP_GET }
  const get = readObjectProperty(programs, 'get')
  return typeof get === 'function' ? { programs, get } : null
}

function readDirection3(value) {
  if (Array.isArray(value)) {
    const length = value.length
    if (!Number.isSafeInteger(length) || length < 3 ||
        !Object.hasOwn(value, 0) || !Object.hasOwn(value, 1) || !Object.hasOwn(value, 2)) {
      return null
    }
    const x = value[0]
    if (typeof x !== 'number' || !Number.isFinite(x) || !Object.hasOwn(value, 1)) return null
    const y = value[1]
    if (typeof y !== 'number' || !Number.isFinite(y) || !Object.hasOwn(value, 2)) return null
    const z = value[2]
    return typeof z === 'number' && Number.isFinite(z) ? [x, y, z] : null
  }
  if (!ArrayBuffer.isView(value)) return null
  let tag
  try {
    tag = typedArrayTag.call(value)
  } catch {
    return null
  }
  if (tag === undefined || tag === 'BigInt64Array' || tag === 'BigUint64Array') return null
  let length
  try {
    length = typedArrayLength.call(value)
  } catch {
    return null
  }
  if (length < 3) return null
  let x
  let y
  let z
  try {
    x = typedArrayAt.call(value, 0)
    y = typedArrayAt.call(value, 1)
    z = typedArrayAt.call(value, 2)
  } catch {
    return null
  }
  return typeof x === 'number' && typeof y === 'number' && typeof z === 'number' &&
    Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)
    ? [x, y, z]
    : null
}

/** Whether a light asks for shadows. */
export function castsShadow(light) {
  if (light === null || typeof light !== 'object' || Array.isArray(light)) return false
  return Object.hasOwn(light, 'shadow') && light.shadow === true &&
    Object.hasOwn(light, 'lightType') && light.lightType === 'directional'
}

/** A camera that looks through the square of a map. */
class LightCamera extends CameraNode {
  constructor(id) {
    super({ id })
    this.projection = 'orthographic'
  }

  getViewMatrix() {
    return this._viewMatrix
  }

  /** Take the place of a fitted view. */
  look({ right, up, forward, middle, near, half, range }) {
    const matrix = this._viewMatrix
    const before = range * BEFORE
    for (let i = 0; i < 3; i++) {
      matrix[i * 4] = right[i]
      matrix[i * 4 + 1] = up[i]
      matrix[i * 4 + 2] = -forward[i]
      matrix[i * 4 + 3] = 0
      this._position[i] = right[i] * middle[0] + up[i] * middle[1] + forward[i] * (near - before)
    }
    matrix[12] = -middle[0]
    matrix[13] = -middle[1]
    matrix[14] = near - before
    matrix[15] = 1
    this.orthoHeight = 2 * half
    this.near = before
    this.far = before + range
  }
}

let generations = 0

export class ShadowRenderer {
  constructor(backend, shaderLang) {
    this.backend = backend
    this._shaderLang = shaderLang
    // A compile can end after its renderer is released. With names of its own it
    // cannot touch the programs of the next one.
    const own = name => `scene_shadow_${name}@${generation}`
    const generation = ++generations
    /** The programs that draw a map. */
    this._casters = { mesh: own('mesh'), copies: own('copies'), volume: own('volume') }
    /** The programs that fill a G-buffer and read the maps, by the ordinary ones that they stand in for. */
    this._receivers = new Map()
    MAP_SET.call(this._receivers, MESH_PROGRAM, own('receiver_mesh'))
    MAP_SET.call(this._receivers, INSTANCED_MESH_PROGRAM, own('receiver_copies'))
    MAP_SET.call(this._receivers, VOLUME_PROGRAM, own('receiver_volume'))
    /** The program of a lighting pass in a scene with shadows and without gi(). */
    this.lightingProgram = null
    /** Bounded cache of shadow lighting programs, keyed by light count. */
    this._lightingPrograms = new Map()
    this._lightingPlans = new WeakMap()
    /** What is compiled. */
    this._programs = new OwnPrograms(backend)
    this._boxes = new CasterBoxes()
    this._maps = []
    for (let i = 0; i < SLOTS.length; i++) {
      const slot = SLOTS[i]
      appendOwnArrayItem(this._maps, {
        slot,
        view: new ShadowView(),
        camera: new LightCamera(`__${slot.texture}_camera__`),
        created: false,
        // What the shaders read of it, in one block for all passes of a frame.
        side: [0, 0, 0, 0],
        over: [0, 0, 0, 0],
        depth: [0, 0, 0, 0],
        from: [0, 0, 0, 0],
        read: [0, 0, 0, 0]
      })
    }
    /** The maps of the frame. */
    this.count = 0
    /** The light of each map, or -1. */
    this._lights = [-1, -1]
    this._direction = [0, 0, 0]
  }

  receiverFor(program) {
    return MAP_GET.call(this._receivers, program) ?? program
  }

  _hasLightingProgram(count) {
    const entry = MAP_GET.call(this._lightingPrograms, count)
    if (!entry) return false
    const table = readProgramTable(this.backend)
    return !table ||
      (entry.program !== undefined && entry.program === Reflect.apply(table.get, table.programs, [entry.id]))
  }

  _releaseLightingProgram(entry) {
    const backend = this.backend
    const programs = readObjectProperty(backend, 'programs')
    if (programs === null || (typeof programs !== 'object' && typeof programs !== 'function')) return
    const isNativeMapObj = isNativeMap(programs)
    const getProgram = isNativeMapObj ? MAP_GET : readObjectProperty(programs, 'get')
    const deleteProgram = isNativeMapObj ? MAP_DELETE : readObjectProperty(programs, 'delete')
    if (typeof getProgram === 'function') {
      const program = Reflect.apply(getProgram, programs, [entry.id])
      if (!program) return
      if (entry.program !== undefined && program !== entry.program) return
      if (typeof deleteProgram === 'function') Reflect.apply(deleteProgram, programs, [entry.id])
      const releaseProgram = readObjectProperty(backend, 'releaseProgram')
      if (typeof releaseProgram === 'function') Reflect.apply(releaseProgram, backend, [program])
    } else if (typeof deleteProgram === 'function') {
      Reflect.apply(deleteProgram, programs, [entry.id])
    }
  }

  _registerLightingProgram(count, id) {
    const prev = MAP_GET.call(this._lightingPrograms, count)
    if (prev) {
      MAP_DELETE.call(this._lightingPrograms, count)
      if (prev.id !== id) {
        try { this._releaseLightingProgram(prev) } catch { /* best-effort cleanup */ }
      }
    }
    const table = readProgramTable(this.backend)
    MAP_SET.call(this._lightingPrograms, count, {
      id,
      program: table ? Reflect.apply(table.get, table.programs, [id]) : undefined
    })
    this.lightingProgram = id
    const evictLimit = Math.max(0, MAP_SIZE.call(this._lightingPrograms) - MAX_SHADOW_LIGHTING_PROGRAMS)
    for (let i = 0; i < evictLimit && MAP_SIZE.call(this._lightingPrograms) > MAX_SHADOW_LIGHTING_PROGRAMS; i++) {
      const oldestCount = firstMapKey(this._lightingPrograms)
      const oldest = MAP_GET.call(this._lightingPrograms, oldestCount)
      MAP_DELETE.call(this._lightingPrograms, oldestCount)
      if (oldest && oldest.id !== id) {
        try { this._releaseLightingProgram(oldest) } catch { /* best-effort cleanup */ }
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
    if (!this._hasLightingProgram(count)) return
    const entry = MAP_GET.call(this._lightingPrograms, count)
    if (!entry) return
    this._touchLightingProgram(count)
    this.lightingProgram = entry.id
  }

  /**
   * Collect what a frame needs: the programs that draw a map, those that read it while
   * they fill a G-buffer, and the lighting. Stage the batch before the frame opens.
   * @param {GBufferConfig} config
   * @param {{lightCount: number, meshes: boolean, copies: boolean, volumes: boolean}} needs - lightCount is 0
   *   when the frame lights with a program of gi()
   * @param {object} batch - Programs and state to install together
   */
  plan(config, needs, batch) {
    const safeNeeds = needs !== null && typeof needs === 'object' && !Array.isArray(needs) ? needs : null
    const rawLightCount = ownProp(safeNeeds, 'lightCount')
    const lightCount = typeof rawLightCount === 'number' && Number.isSafeInteger(rawLightCount) && rawLightCount > 0
      ? rawLightCount
      : 0
    const meshes = Boolean(ownProp(safeNeeds, 'meshes'))
    const copies = Boolean(ownProp(safeNeeds, 'copies'))
    const volumes = Boolean(ownProp(safeNeeds, 'volumes'))
    const nodes = ownProp(safeNeeds, 'nodes')
    const lang = this._shaderLang
    const wgsl = lang === 'wgsl'
    const volume = options => wgsl ? volumeFragmentWGSL(options) : volumeFragmentGLSL(options)
    const casters = this._casters
    const map = cullMode => ({ targets: [{ formats: ['rg32f'], depth: true, cullMode }] })
    const programs = [
      [casters.mesh, meshes, () => config.getMeshVertexShader(lang), () => shadowDepthShader(lang), map('none')],
      [casters.copies, copies, () => config.getInstancedMeshVertexShader(lang), () => shadowDepthShader(lang), map('none')],
      [casters.volume, volumes, () => config.getMeshVertexShader(lang), () => volume({ depthOnly: true }), map('front')],
      [MAP_GET.call(this._receivers, MESH_PROGRAM), meshes, () => config.getMeshVertexShader(lang, true), () => config.getMeshFragmentShader(lang, true), { targets: geometryTargets(true) }],
      [MAP_GET.call(this._receivers, INSTANCED_MESH_PROGRAM), copies, () => config.getInstancedMeshVertexShader(lang, true), () => config.getInstancedMeshFragmentShader(lang, true), { targets: geometryTargets(true) }],
      [MAP_GET.call(this._receivers, VOLUME_PROGRAM), volumes, () => config.getMeshVertexShader(lang), () => volume({ shadows: true }), { targets: geometryTargets(true, true) }]
    ]
    for (let i = 0; i < programs.length; i++) {
      const spec = programs[i]
      const id = spec[0]
      const needed = spec[1]
      const vertex = spec[2]
      const fragment = spec[3]
      const output = spec[4]
      if (!needed || this._programs.has(id) || hasSpec(batch.specs, id)) continue
      this._programs.plan(batch, id, wgsl
        ? { vertexWGSL: vertex(), fragment: fragment(), perBindingUniforms: true, ...output }
        : { vertex: vertex(), fragment: fragment() })
    }
    const nodeCount = safeArrayLength(nodes)
    for (let i = 0; i < nodeCount; i++) {
      if (!Object.hasOwn(nodes, i)) continue
      const node = nodes[i]
      if (node === null || typeof node !== 'object' || Array.isArray(node)) continue
      const deform = Object.hasOwn(node, 'deform') ? node.deform : undefined
      if (!deform) continue
      const instances = Object.hasOwn(node, 'instances') ? node.instances : undefined
      const hasCopies = safeArrayLength(instances) > 0
      const receiver = this.receiverFor(hasCopies ? INSTANCED_MESH_PROGRAM : MESH_PROGRAM)
      const bases = [hasCopies ? casters.copies : casters.mesh, receiver]
      for (let b = 0; b < 2; b++) {
        const base = bases[b]
        const id = deformProgram(base, deform)
        if (this._programs.has(id) || hasSpec(batch.specs, id)) continue
        const read = base === receiver
        const fragment = read
          ? (hasCopies ? config.getInstancedMeshFragmentShader(lang, true) : config.getMeshFragmentShader(lang, true))
          : shadowDepthShader(lang)
        this._programs.plan(batch, id, {
          ...deformVertexStage(lang, deform, hasCopies, read),
          fragment,
          ...(wgsl && (read ? { targets: geometryTargets(true) } : map('none')))
        })
      }
    }
    if (lightCount === 0) return
    let plan = WEAK_MAP_GET.call(this._lightingPlans, batch)
    if (!plan) {
      plan = { cached: new Set(), pending: new Map() }
      WEAK_MAP_SET.call(this._lightingPlans, batch, plan)
    }
    if (SET_HAS.call(plan.cached, lightCount) || MAP_HAS.call(plan.pending, lightCount)) return
    if (SET_SIZE.call(plan.cached) + MAP_SIZE.call(plan.pending) >= MAX_SHADOW_LIGHTING_PROGRAMS) {
      throw new Error('Joint scene staging exceeds the shadow lighting shader cache limit')
    }
    if (this._hasLightingProgram(lightCount)) {
      SET_ADD.call(plan.cached, lightCount)
      return
    }
    const id = `scene_shadow_lighting@${++generations}`
    setSpec(batch.specs, id, {
      fragment: config.getDeferredLightingShader(lang, lightCount, false, true),
      perBindingUniforms: true
    })
    MAP_SET.call(plan.pending, lightCount, id)
    if (MAP_SIZE.call(plan.pending) === 1) {
      // A later tree may need the oldest live program. Protect it only on install.
      appendAccept(batch.accept, () => {
        SET_FOR_EACH.call(plan.cached, count => {
          this._touchLightingProgram(count)
        })
        MAP_FOR_EACH.call(plan.pending, (progId, count) => {
          this._registerLightingProgram(count, progId)
        })
      })
    }
  }

  /**
   * Fit a map to each light of the frame that casts a shadow.
   *
   * The first lights that ask for a shadow get one. A program cannot ask for more, but a
   * host can. A light without intensity, or one before which no mesh can shadow another
   * point, has no map in this frame. It shines everywhere.
   * @param {LightNode[]} lights
   * @param {object[]} meshNodes
   * @param {object[]} volumeNodes
   * @param {MeshRenderer} meshRenderer
   */
  prepare(lights, meshNodes, volumeNodes, meshRenderer) {
    const lightCount = safeArrayLength(lights)
    this._useLightingProgram(Math.max(lightCount, 1))
    this.count = 0
    let asked = 0
    let collected = false
    for (let i = 0; i < lightCount && asked < MAX_SHADOWED_LIGHTS; i++) {
      if (!Object.hasOwn(lights, i)) continue
      const light = lights[i]
      if (!castsShadow(light)) continue
      asked++
      const intensity = Object.hasOwn(light, 'intensity') ? light.intensity : undefined
      if (!(typeof intensity === 'number' && intensity > 0)) continue
      const worldDir = readObjectProperty(light, 'worldDirection')
      const rawDir = worldDir ?? (Object.hasOwn(light, 'direction') ? light.direction : undefined)
      const direction = readDirection3(rawDir)
      if (!direction) continue
      const length = Math.hypot(direction[0], direction[1], direction[2])
      if (!(length > 0) || !Number.isFinite(length)) continue
      if (!collected) {
        this._boxes.collect(meshNodes, volumeNodes, node =>
          meshRenderer.getBounds(ownProp(node, 'meshType'), ownProp(node, 'meshParams')))
        collected = true
      }
      for (let k = 0; k < 3; k++) this._direction[k] = direction[k] / length
      const map = this._maps[this.count]
      if (!map.view.fit(this._direction, this._boxes)) continue
      map.camera.look(map.view)
      this._lights[this.count++] = i
    }
    for (let i = 0; i < MAX_SHADOWED_LIGHTS; i++) this._describe(this._maps[i], i < this.count)
    for (let i = this.count; i < MAX_SHADOWED_LIGHTS; i++) this._lights[i] = -1
  }

  /** Write what the shaders read of a map. */
  _describe({ view, side, over, depth, from, read }, used) {
    // A map without a light is never read.
    read[0] = used ? 1 : 0
    read[1] = used ? view.texel : 1
    read[2] = used ? view.range : 1
    read[3] = used ? view.widest : 1
    for (let k = 0; k < 3; k++) {
      side[k] = used ? view.right[k] : 0
      over[k] = used ? view.up[k] : 0
      depth[k] = used ? view.forward[k] : 0
      // A point near the middle, as a shader holds it. Places are taken from there, so
      // that the numbers stay small far from the origin.
      from[k] = used
        ? Math.fround(view.right[k] * view.middle[0] + view.up[k] * view.middle[1] + view.forward[k] * (view.near + view.range / 2))
        : 0
    }
    from[3] = used ? view.rounding : 0
    side[3] = used ? dot(view.right, from) - view.middle[0] : 0
    over[3] = used ? dot(view.up, from) - view.middle[1] : 0
    // Depth counts from the end of the range, as the map does.
    depth[3] = used ? dot(view.forward, from) - view.near - view.range : 0
  }

  /** Create the textures of this frame's maps. */
  allocate() {
    for (let i = 0; i < this.count; i++) {
      const map = this._maps[i]
      if (map.created) continue
      this.backend.createTexture(map.slot.texture, {
        width: SHADOW_MAP_SIZE,
        height: SHADOW_MAP_SIZE,
        format: 'rg32f',
        usage: ['render', 'sample', 'copySrc']
      })
      map.created = true
    }
  }

  /**
   * Draw the maps of the frame.
   *
   * The copies, materials and area lights are those of every other view of the frame.
   * So all views share one table of copies. WebGPU uploads it at once and draws from
   * it at the end of the frame.
   */
  draw(frameState, renderers, meshNodes, volumeNodes, materials, emitters, viewCount) {
    const meshRenderer = readObjectProperty(renderers, 'meshRenderer')
    const volumeRenderer = readObjectProperty(renderers, 'volumeRenderer')
    const frameIndex = readObjectProperty(frameState, 'frameIndex')
    for (let i = 0; i < this.count; i++) {
      const { slot, view, camera } = this._maps[i]
      const meshPasses = meshRenderer.buildMeshPasses(meshNodes, materials, camera, SHADOW_MAP_SIZE, SHADOW_MAP_SIZE, {
        albedoFallbackTexture: 'scene_albedo_fallback',
        outputs: slot.outputs,
        passId: slot.passId,
        // The depth fragment shader does not clip the coverage skirt.
        planeCoverage: false,
        // Both sides of a face block the light.
        cullMode: 'none',
        leaveOut: view.idle,
        viewCount,
        frame: frameIndex,
        emitters
      })
      const meshPassCount = safeArrayLength(meshPasses)
      for (let j = 0; j < meshPassCount; j++) {
        if (!Object.hasOwn(meshPasses, j)) continue
        const pass = meshPasses[j]
        if (pass === null || typeof pass !== 'object' || Array.isArray(pass)) continue
        const passUniforms = ownProp(pass, 'uniforms')
        if (passUniforms !== null && typeof passUniforms === 'object') {
          setOwnProperty(passUniforms, 'u_shadowScale', view.range / view.texel)
        }
        const instanceCount = ownProp(pass, 'instanceCount')
        const deform = ownProp(pass, 'deform')
        setOwnProperty(pass, 'program', deformProgram(instanceCount === undefined ? this._casters.mesh : this._casters.copies, deform))
      }
      this._drawPasses(meshPasses, frameState)
      const volumePasses = volumeRenderer.buildVolumePasses(volumeNodes, materials, camera, SHADOW_MAP_SIZE, SHADOW_MAP_SIZE, {
        outputs: slot.outputs,
        passId: slot.passId,
        firstClear: meshPassCount === 0
      })
      const volumePassCount = safeArrayLength(volumePasses)
      for (let j = 0; j < volumePassCount; j++) {
        if (!Object.hasOwn(volumePasses, j)) continue
        const pass = volumePasses[j]
        if (pass === null || typeof pass !== 'object' || Array.isArray(pass)) continue
        setOwnProperty(pass, 'program', this._casters.volume)
      }
      this._drawPasses(volumePasses, frameState)
    }
  }

  _drawPasses(passes, frameState) {
    const passCount = safeArrayLength(passes)
    for (let i = 0; i < passCount; i++) {
      if (!Object.hasOwn(passes, i)) continue
      const pass = passes[i]
      if (pass === null || typeof pass !== 'object' || Array.isArray(pass)) continue
      setOwnProperty(pass, 'drawBuffers', 1)
    }
    this.backend.executePasses(passes, frameState)
  }

  /**
   * Give a pass that fills a G-buffer the maps of the frame, and the program that reads them.
   * @param {object} pass - Pass descriptor
   */
  receive(pass) {
    if (pass === null || typeof pass !== 'object' || Array.isArray(pass)) return
    const inputs = ownProp(pass, 'inputs')
    const uniforms = ownProp(pass, 'uniforms')
    const program = ownProp(pass, 'program')
    const deform = ownProp(pass, 'deform')
    setOwnProperty(pass, 'program', deformProgram(this.receiverFor(program), deform))
    for (let i = 0; i < MAX_SHADOWED_LIGHTS; i++) {
      const { slot, side, over, depth, from, read } = this._maps[i]
      setOwnProperty(uniforms, slot.side, side)
      setOwnProperty(uniforms, slot.over, over)
      setOwnProperty(uniforms, slot.depth, depth)
      setOwnProperty(uniforms, slot.from, from)
      setOwnProperty(uniforms, slot.map, read)
      setOwnProperty(inputs, slot.input, i < this.count ? slot.texture : 'scene_albedo_fallback')
    }
  }

  /** Tell a lighting pass which lights the shares in the G-buffer belong to. */
  light(pass) {
    const uniforms = ownProp(pass, 'uniforms')
    setOwnProperty(uniforms, 'u_shadowLights', this._lights)
  }

  /** Take back what light() gave to a lighting pass. */
  unlight(pass) {
    const uniforms = ownProp(pass, 'uniforms')
    if (uniforms !== null && typeof uniforms === 'object' && Object.hasOwn(uniforms, 'u_shadowLights')) {
      delete uniforms.u_shadowLights
    }
  }

  /**
   * Release every texture and program.
   * @param {(id: string) => void} releaseProgram
   */
  release(releaseProgram) {
    let failure
    const attempt = fn => {
      try { fn() } catch (error) { failure ??= { error } }
    }
    const hasRelease = typeof releaseProgram === 'function'
    const release = hasRelease ? id => attempt(() => releaseProgram(id)) : null
    this.count = 0
    for (let i = 0; i < this._maps.length; i++) {
      const map = this._maps[i]
      if (!map.created) continue
      map.created = false
      attempt(() => this.backend.destroyTexture(map.slot.texture))
    }
    const entries = []
    MAP_FOR_EACH.call(this._lightingPrograms, entry => {
      appendOwnArrayItem(entries, entry)
    })
    MAP_CLEAR.call(this._lightingPrograms)
    this.lightingProgram = null
    if (release && entries.length > 0) {
      const table = readProgramTable(this.backend)
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i]
        if (table && entry.program !== undefined && Reflect.apply(table.get, table.programs, [entry.id]) !== entry.program) continue
        release(entry.id)
      }
    }
    this._programs.release(release)
    if (failure) throw failure.error
  }
}
