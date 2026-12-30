// shaders/src/scene/tree.js
import { isInstanceContainer } from '../rendering/mesh-instancing.js'
import { numericViewLength } from './linalg.js'
import { SceneNode } from './node.js'
import { ProgramCamera, defaultProgramCamera } from './camera-contract.js'
import { LightNode } from './light.js'
import { FogNode } from './fog.js'
import { GiNode, strengthVaries } from './gi.js'
import { MeshNode } from './mesh-node.js'
import { createReplicationPlan, REPLICATE_VECTORS } from './replicate.js'
import { VolumeNode } from './volume-node.js'
import { SURFACE } from '../stability.js'

const MAX_ARRAY_LENGTH = 0xffffffff
const MAX_PROTO_DEPTH = 64
const SET_ADD = Set.prototype.add
const SET_HAS = Set.prototype.has
const TypedArrayProto = Object.getPrototypeOf(Int8Array.prototype)
const typedArrayTag = Object.getOwnPropertyDescriptor(TypedArrayProto, Symbol.toStringTag).get
const typedArrayAt = TypedArrayProto.at

function isUnsafeKey(key) {
  return key === '__proto__' || key === 'constructor' || key === 'prototype'
}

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

function setOwnProperty(target, key, value) {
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

function appendOwnArrayItem(arr, item) {
  Object.defineProperty(arr, arr.length, {
    __proto__: null,
    value: item,
    writable: true,
    enumerable: true,
    configurable: true
  })
}

function safeArrayLength(value) {
  if (!Array.isArray(value)) return 0
  const length = value.length
  return Number.isSafeInteger(length) && length >= 0 && length <= MAX_ARRAY_LENGTH ? length : 0
}

function isNumericTypedArray(value) {
  if (!ArrayBuffer.isView(value)) return false
  let tag
  try {
    tag = typedArrayTag.call(value)
  } catch {
    return false
  }
  return tag !== undefined && tag !== 'BigInt64Array' && tag !== 'BigUint64Array'
}

function cloneSafeShallowObject(source, known = null) {
  const out = {}
  const keys = Object.keys(source)
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i]
    if (isUnsafeKey(k)) continue
    if (known && Object.hasOwn(known, k)) {
      setOwnProperty(out, k, known[k])
    } else if (Object.prototype.propertyIsEnumerable.call(source, k)) {
      setOwnProperty(out, k, source[k])
    }
  }
  return out
}

function formatValue(value) {
  if (typeof value === 'string') return value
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

function isPlainRecord(value) {
  return value != null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
  return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function cloneOwnArray(arr) {
  const length = safeArrayLength(arr)
  const out = []
  for (let idx = 0; idx < length; idx++) {
    appendOwnArrayItem(out, Object.hasOwn(arr, idx) ? arr[idx] : undefined)
  }
  return out
}

function cloneNumericTypedArray(view) {
  const length = numericViewLength(view)
  const out = []
  for (let idx = 0; idx < length; idx++) {
    let val
    try {
      val = typedArrayAt.call(view, idx)
    } catch {
      return out
    }
    appendOwnArrayItem(out, val)
  }
  return out
}

function snapshotDenseVector3(v) {
  if (Array.isArray(v)) {
    const length = v.length
    if (length !== 3 || !Object.hasOwn(v, 0) || !Object.hasOwn(v, 1) || !Object.hasOwn(v, 2)) {
      return null
    }
    const out = [0, 0, 0]
    for (let i = 0; i < 3; i++) {
      if (!Object.hasOwn(v, i)) return null
      const coord = v[i]
      if (typeof coord !== 'number' || !Number.isFinite(coord)) return null
      out[i] = coord
    }
    return out
  }
  if (numericViewLength(v) !== 3) return null
  const out = [0, 0, 0]
  for (let i = 0; i < 3; i++) {
    let coord
    try {
      coord = typedArrayAt.call(v, i)
    } catch {
      return null
    }
    if (typeof coord !== 'number' || !Number.isFinite(coord)) return null
    out[i] = coord
  }
  return out
}

/** A scene tree builds only the node types the stability registry lists. */
function assertNodeType(type) {
  if (typeof type !== 'string' || !Object.hasOwn(SURFACE.nodeTypes, type)) {
    throw new Error(`Unknown scene node type '${formatValue(type)}'`)
  }
}

/**
 * The program camera of a scene's camera() statement.
 *
 * The scene compiler gives every field it reads. A field an IR leaves out
 * takes the program camera's default. A camera whose target equals its
 * position takes the view it shows today, the identity view: at the origin,
 * looking down -Z, with +Y up whatever its `up`. A program camera refuses
 * equal points.
 * @param {{fov?: number, near?: number, far?: number, position?: number[], target?: number[], up?: number[]}} camera
 * @returns {ProgramCamera}
 */
function programCameraFromIR(camera) {
  const fields = defaultProgramCamera()
  const src = isPlainRecord(camera) ? camera : {}
  const scalarPairs = [['fov', 'fov'], ['near', 'near'], ['far', 'far'], ['height', 'height']]
  for (let i = 0; i < scalarPairs.length; i++) {
    const value = ownProp(src, scalarPairs[i][0])
    if (value !== undefined && value !== null) fields[scalarPairs[i][1]] = value
  }
  const vecPairs = [['position', 'pos'], ['target', 'target'], ['up', 'up']]
  for (let i = 0; i < vecPairs.length; i++) {
    const v = snapshotDenseVector3(ownProp(src, vecPairs[i][0]))
    if (v) {
      fields[vecPairs[i][1]] = v
    }
  }
  if (fields.pos.length === 3 && fields.target.length === 3 &&
      Math.fround(fields.pos[0]) === Math.fround(fields.target[0]) &&
      Math.fround(fields.pos[1]) === Math.fround(fields.target[1]) &&
      Math.fround(fields.pos[2]) === Math.fround(fields.target[2])) {
    fields.pos = [0, 0, 0]
    fields.target = [0, 0, -1]
    fields.up = [0, 1, 0]
  }
  // A bound field stands at its default in the IR (scene-compiler buildCamera),
  // which can break a rule between two fields, as a bound near past a literal
  // far. The renderer replaces this camera with the evaluated program camera,
  // so such an IR takes the default camera here rather than failing the tree.
  try {
    return new ProgramCamera(fields)
  } catch (error) {
    if (error instanceof RangeError) return new ProgramCamera()
    throw error
  }
}

export class SceneTree {
  constructor() {
    this.root = new SceneNode({ id: '__root__' })
    this.camera = null
    this.projection = 'perspective'
    this.cameraParent = null
    this.lights = []
    this.settings = {}
    this.materials = {}
    this.environment = null
    this.fog = null
    this.gi = null
    /**
     * For world light: gives what the meshes fill during the loop, always the same boxes. See
     * measureLoop() of world-light.js. Without it the probes follow the meshes of each frame.
     * @type {(() => import('../rendering/world-grid.js').LoopBoxes)|null}
     */
    this.loopBoxes = null
    this.signalPhase = 0
  }

  static fromIR(ir, loadedMeshes) {
    const tree = new SceneTree()
    if (!isPlainRecord(ir)) {
      tree.environment = null
      return tree
    }

    const irCamera = ownProp(ir, 'camera')
    if (isPlainRecord(irCamera)) {
      assertNodeType('camera')
      tree.camera = programCameraFromIR(irCamera)
      tree.projection = ownProp(irCamera, 'projection') ?? 'perspective'
    }

    const irLights = ownProp(ir, 'lights')
    const lights = []
    const lightCount = safeArrayLength(irLights)
    for (let i = 0; i < lightCount; i++) {
      if (!Object.hasOwn(irLights, i)) continue
      const light = irLights[i]
      if (isPlainRecord(light)) appendOwnArrayItem(lights, light)
    }
    if (lights.length > 0) assertNodeType('light')
    const lightNodes = []
    for (let i = 0; i < lights.length; i++) {
      appendOwnArrayItem(lightNodes, new LightNode(lights[i]))
    }
    tree.lights = lightNodes

    // Clone settings, materials, and environment so collectBindings() can
    // sanitize descriptors on the live tree without mutating compiled sceneIR
    // (which Pipeline.getAudioInputRequirements() inspects).
    const irSettings = ownProp(ir, 'settings')
    if (isPlainRecord(irSettings)) {
      const clonedSettings = {}
      const settingKeys = Object.keys(irSettings)
      for (let i = 0; i < settingKeys.length; i++) {
        const k = settingKeys[i]
        if (isUnsafeKey(k) || !Object.prototype.propertyIsEnumerable.call(irSettings, k)) continue
        const v = irSettings[k]
        setOwnProperty(clonedSettings, k, Array.isArray(v) ? cloneOwnArray(v) : v)
      }
      tree.settings = clonedSettings
    } else {
      tree.settings = {}
    }
    const irMaterials = ownProp(ir, 'materials')
    if (isPlainRecord(irMaterials)) {
      const clonedMaterials = {}
      const matKeys = Object.keys(irMaterials)
      for (let i = 0; i < matKeys.length; i++) {
        const k = matKeys[i]
        if (isUnsafeKey(k) || !Object.prototype.propertyIsEnumerable.call(irMaterials, k)) continue
        const mat = irMaterials[k]
        if (!mat || typeof mat !== 'object' || Array.isArray(mat)) {
          setOwnProperty(clonedMaterials, k, mat)
          continue
        }
        const baseColor = ownProp(mat, 'baseColor')
        const uvScale = ownProp(mat, 'uvScale')
        const uvOffset = ownProp(mat, 'uvOffset')
        const pbr = ownProp(mat, 'pbr')
        const blend = ownProp(mat, 'blend')
        const safeMat = cloneSafeShallowObject(mat, { baseColor, uvScale, uvOffset, pbr, blend })
        setOwnProperty(clonedMaterials, k, {
          ...safeMat,
          ...(Array.isArray(baseColor) && { baseColor: cloneOwnArray(baseColor) }),
          ...(Array.isArray(uvScale) && { uvScale: cloneOwnArray(uvScale) }),
          ...(Array.isArray(uvOffset) && { uvOffset: cloneOwnArray(uvOffset) }),
          ...(isPlainRecord(pbr) && { pbr: cloneSafeShallowObject(pbr) }),
          ...(isPlainRecord(blend) && { blend: cloneSafeShallowObject(blend) })
        })
      }
      tree.materials = clonedMaterials
    } else {
      tree.materials = {}
    }
    const irEnvironment = ownProp(ir, 'environment')
    if (isPlainRecord(irEnvironment)) {
      assertNodeType('environment')
      tree.environment = cloneSafeShallowObject(irEnvironment)
    } else {
      tree.environment = null
    }
    const irFog = ownProp(ir, 'fog')
    if (isPlainRecord(irFog)) {
      assertNodeType('fog')
      tree.fog = new FogNode(irFog)
    }
    const irGi = ownProp(ir, 'gi')
    if (isPlainRecord(irGi)) {
      assertNodeType('gi')
      tree.gi = new GiNode(irGi)
      const matKeys = Object.keys(tree.materials)
      for (let i = 0; i < matKeys.length; i++) {
        const material = tree.materials[matKeys[i]]
        if (isPlainRecord(material)) {
          setOwnProperty(material, 'emissionVaries', strengthVaries(ownProp(material, 'emission')))
        }
      }
    }

    // Build scene nodes from flat IR node array
    const rawNodes = ownProp(ir, 'nodes')
    const irNodes = Array.isArray(rawNodes) ? rawNodes : []
    const nodeCount = safeArrayLength(irNodes)
    const descs = []
    const descTypes = []
    const nodes = []
    if (nodeCount > 0) {
      // First pass: create all nodes
      for (let i = 0; i < nodeCount; i++) {
        if (!Object.hasOwn(irNodes, i)) {
          appendOwnArrayItem(descs, undefined)
          appendOwnArrayItem(descTypes, undefined)
          appendOwnArrayItem(nodes, null)
          continue
        }
        const desc = irNodes[i]
        if (!isPlainRecord(desc)) {
          appendOwnArrayItem(descs, undefined)
          appendOwnArrayItem(descTypes, undefined)
          appendOwnArrayItem(nodes, null)
          continue
        }
        appendOwnArrayItem(descs, desc)
        const rawTransform = ownProp(desc, 'transform')
        const transform = isPlainRecord(rawTransform) ? rawTransform : {}
        const opts = {
          id: ownProp(desc, 'id'),
          position: ownProp(transform, 'position'),
          rotation: ownProp(transform, 'rotation'),
          scale: ownProp(transform, 'scale')
        }

        const descType = ownProp(desc, 'type')
        appendOwnArrayItem(descTypes, descType)
        assertNodeType(descType)
        if (descType === 'mesh') {
          const meshType = ownProp(desc, 'meshType')
          const meshRef = ownProp(desc, 'meshRef')
          const loaded = meshType === 'loaded'
          const lookup = loaded ? readObjectProperty(loadedMeshes, 'get') : null
          const loadedEntry = typeof lookup === 'function' ? Reflect.apply(lookup, loadedMeshes, [meshRef]) : null
          const snapshot = ownProp(loadedEntry, 'snapshot') ?? null
          if (loaded && !snapshot) throw new Error(`Mesh ${formatValue(meshRef)} is not loaded`)
          const meshParams = ownProp(desc, 'meshParams')
          const wireframe = ownProp(meshParams, 'wireframe')
          appendOwnArrayItem(nodes, new MeshNode({
            ...opts,
            meshType,
            meshParams: snapshot && wireframe !== undefined ? Object.freeze({ ...snapshot, wireframe }) : snapshot ?? meshParams,
            material: ownProp(desc, 'material'),
            deform: ownProp(desc, 'deform'),
            planarReflection: ownProp(desc, 'planarReflection')
          }))
          continue
        }
        if (descType === 'volume') {
          appendOwnArrayItem(nodes, new VolumeNode({
            ...opts,
            surface: ownProp(desc, 'surface'),
            threshold: ownProp(desc, 'threshold'),
            mode: ownProp(desc, 'mode'),
            material: ownProp(desc, 'material')
          }))
          continue
        }
        const node = new SceneNode(opts)
        if (descType === 'replicate') {
          node.replication = {
            copies: ownProp(desc, 'copies'),
            mode: ownProp(desc, 'mode'),
            curve: ownProp(desc, 'curve')
          }
          for (let f = 0; f < REPLICATE_VECTORS.length; f++) {
            const field = REPLICATE_VECTORS[f]
            const rawField = ownProp(desc, field)
            let clonedField = rawField
            if (Array.isArray(rawField)) {
              clonedField = cloneOwnArray(rawField)
            } else if (isNumericTypedArray(rawField)) {
              clonedField = cloneNumericTypedArray(rawField)
            }
            setOwnProperty(node.replication, field, clonedField)
          }
        } else if (descType === 'iterate') {
          node.iteration = { binder: ownProp(desc, 'binder'), count: ownProp(desc, 'count') }
        }
        appendOwnArrayItem(nodes, node)
      }

      // Second pass: wire up parent-child using children arrays
      for (let i = 0; i < descs.length; i++) {
        if (!descs[i] || !nodes[i]) continue
        const children = ownProp(descs[i], 'children')
        if (!Array.isArray(children)) continue
        for (let c = 0, count = safeArrayLength(children); c < count; c++) {
          const childIdx = Object.hasOwn(children, c) ? children[c] : undefined
          if (!Number.isInteger(childIdx) || childIdx < 0 || childIdx >= nodes.length || !nodes[childIdx]) {
            throw new RangeError(`SceneTree.fromIR child index ${formatValue(childIdx)} out of bounds for ${nodes.length} nodes`)
          }
          nodes[i].addChild(nodes[childIdx])
        }
      }

      // Third pass: attach root-level nodes (those with no parent after pass 2) to synthetic root
      for (let i = 0; i < nodes.length; i++) {
        if (nodes[i] && nodes[i].parent === null) {
          tree.root.addChild(nodes[i])
        }
      }

      let hasContainer = false
      for (let i = 0; i < descTypes.length; i++) {
        if (descs[i] && isInstanceContainer(descTypes[i])) {
          hasContainer = true
          break
        }
      }
      if (hasContainer) {
        // Plan against the same authored slots as the live nodes, even for accessor-backed arrays.
        tree._replicationPlan = createReplicationPlan({
          nodes: descs, materials: irMaterials, settings: irSettings, gi: irGi, lights
        }, nodes, tree.materials)
      }
    }

    // Keep local camera fields and light bindings separate from the
    // world-space values each view draws with.
    const parentOf = index => {
      if (index == null) return null
      if (!Number.isInteger(index) || index < 0 || index >= nodes.length || !descs[index] || descTypes[index] !== 'group' || !nodes[index]) {
        throw new RangeError('A camera or light parent must name a group')
      }
      return nodes[index]
    }
    tree.cameraParent = parentOf(ownProp(irCamera, 'parent'))
    for (let i = 0; i < tree.lights.length; i++) {
      tree.lights[i].group = parentOf(ownProp(lights[i], 'parent'))
    }

    return tree
  }

  get hasReplicateNodes() {
    return Boolean(this._replicationPlan)
  }

  readScatterFrame(pipeline) {
    return this._replicationPlan?.readFrame?.(pipeline)
  }

  expandReplicatedInstances(phase = this.signalPhase ?? 0, frame, preview = false) {
    const records = this._replicationPlan?.expand(phase, frame, preview) ?? new Map()
    if (isPlainRecord(frame)) this.scatterDiagnostics = ownProp(frame, 'diagnostics')
    return records
  }

  /**
   * Keep the copies as the last expansion published them.
   * @returns {() => void} Gives them back, after one more expansion at most
   */
  keepReplicatedInstances() {
    return this._replicationPlan?.keepRecords() ?? (() => {})
  }

  getById(id) {
    // An authored node can have the same id as the synthetic root.
    const found = this._dfs(this.root, node => node !== this.root && ownProp(node, 'id') === id)
    return found ?? (ownProp(this.root, 'id') === id ? this.root : null)
  }

  getMeshNodes() {
    const result = []
    this._traverse(this.root, node => {
      if (node instanceof MeshNode) {
        appendOwnArrayItem(result, node)
      }
    })
    return result
  }

  getVolumeNodes() {
    const result = []
    this._traverse(this.root, node => {
      if (node instanceof VolumeNode) {
        appendOwnArrayItem(result, node)
      }
    })
    return result
  }

  getPlanarReflector() {
    return this._dfs(
      this.root,
      node => node instanceof MeshNode && Boolean(ownProp(node, 'planarReflection'))
    )
  }

  updateWorldMatrices() {
    this._traverse(this.root, node => {
      const getWorldMatrix = readObjectProperty(node, 'getWorldMatrix')
      if (typeof getWorldMatrix === 'function') {
        Reflect.apply(getWorldMatrix, node, [])
      }
    })
  }

  _dfs(node, predicate, visited = new Set()) {
    if (!node || typeof node !== 'object' || SET_HAS.call(visited, node)) return null
    SET_ADD.call(visited, node)
    const children = ownProp(node, 'children')
    const childCount = safeArrayLength(children)
    if (predicate(node)) return node
    for (let i = 0; i < childCount; i++) {
      if (!Object.hasOwn(children, i)) continue
      const child = children[i]
      if (!child || typeof child !== 'object') continue
      const found = this._dfs(child, predicate, visited)
      if (found) return found
    }
    return null
  }

  _traverse(node, callback, visited = new Set()) {
    if (!node || typeof node !== 'object' || SET_HAS.call(visited, node)) return
    SET_ADD.call(visited, node)
    const children = ownProp(node, 'children')
    const childCount = safeArrayLength(children)
    callback(node)
    for (let i = 0; i < childCount; i++) {
      if (!Object.hasOwn(children, i)) continue
      const child = children[i]
      if (!child || typeof child !== 'object') continue
      this._traverse(child, callback, visited)
    }
  }
}
