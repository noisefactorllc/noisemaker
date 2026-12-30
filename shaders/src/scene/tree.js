// shaders/src/scene/tree.js
import { isInstanceContainer } from '../rendering/mesh-instancing.js'
import { SceneNode, isVectorLike } from './node.js'
import { ProgramCamera, defaultProgramCamera } from './camera-contract.js'
import { LightNode } from './light.js'
import { FogNode } from './fog.js'
import { GiNode, strengthVaries } from './gi.js'
import { MeshNode } from './mesh-node.js'
import { createReplicationPlan, REPLICATE_VECTORS } from './replicate.js'
import { VolumeNode } from './volume-node.js'
import { SURFACE } from '../stability.js'

function isUnsafeKey(key) {
  return key === '__proto__' || key === 'constructor' || key === 'prototype'
}

function cloneSafeShallowObject(source, known = null) {
  const out = {}
  for (const k of Object.keys(source)) {
    if (isUnsafeKey(k)) continue
    if (known && Object.hasOwn(known, k)) {
      out[k] = known[k]
    } else if (Object.prototype.propertyIsEnumerable.call(source, k)) {
      out[k] = source[k]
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
  return Array.from({ length: arr.length }, (_, idx) => (Object.hasOwn(arr, idx) ? arr[idx] : undefined))
}

function snapshotDenseVector3(v) {
  if (!isVectorLike(v) || v.length !== 3) return null
  const isArray = Array.isArray(v)
  const out = [0, 0, 0]
  for (let i = 0; i < 3; i++) {
    if (isArray && !Object.hasOwn(v, i)) return null
    const coord = v[i]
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
  for (const [from, to] of [['fov', 'fov'], ['near', 'near'], ['far', 'far'], ['height', 'height']]) {
    const value = ownProp(src, from)
    if (value !== undefined && value !== null) fields[to] = value
  }
  for (const [from, to] of [['position', 'pos'], ['target', 'target'], ['up', 'up']]) {
    const v = snapshotDenseVector3(ownProp(src, from))
    if (v) {
      fields[to] = v
    }
  }
  if (fields.pos.length === 3 && fields.target.length === 3 &&
      [0, 1, 2].every(i => Math.fround(fields.pos[i]) === Math.fround(fields.target[i]))) {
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
    const lightCount = Array.isArray(irLights) ? irLights.length : 0
    for (let i = 0; i < lightCount; i++) {
      if (!Object.hasOwn(irLights, i)) continue
      const light = irLights[i]
      if (isPlainRecord(light)) lights.push(light)
    }
    if (lights.length > 0) assertNodeType('light')
    tree.lights = lights.map(l => new LightNode(l))

    // Clone settings, materials, and environment so collectBindings() can
    // sanitize descriptors on the live tree without mutating compiled sceneIR
    // (which Pipeline.getAudioInputRequirements() inspects).
    const irSettings = ownProp(ir, 'settings')
    if (isPlainRecord(irSettings)) {
      const clonedSettings = {}
      for (const [k, v] of Object.entries(irSettings)) {
        if (isUnsafeKey(k)) continue
        clonedSettings[k] = Array.isArray(v) ? cloneOwnArray(v) : v
      }
      tree.settings = clonedSettings
    } else {
      tree.settings = {}
    }
    const irMaterials = ownProp(ir, 'materials')
    if (isPlainRecord(irMaterials)) {
      const clonedMaterials = {}
      for (const [k, mat] of Object.entries(irMaterials)) {
        if (isUnsafeKey(k)) continue
        if (!mat || typeof mat !== 'object' || Array.isArray(mat)) {
          clonedMaterials[k] = mat
          continue
        }
        const baseColor = ownProp(mat, 'baseColor')
        const uvScale = ownProp(mat, 'uvScale')
        const uvOffset = ownProp(mat, 'uvOffset')
        const pbr = ownProp(mat, 'pbr')
        const blend = ownProp(mat, 'blend')
        const safeMat = cloneSafeShallowObject(mat, { baseColor, uvScale, uvOffset, pbr, blend })
        clonedMaterials[k] = {
          ...safeMat,
          ...(Array.isArray(baseColor) && { baseColor: cloneOwnArray(baseColor) }),
          ...(Array.isArray(uvScale) && { uvScale: cloneOwnArray(uvScale) }),
          ...(Array.isArray(uvOffset) && { uvOffset: cloneOwnArray(uvOffset) }),
          ...(isPlainRecord(pbr) && { pbr: cloneSafeShallowObject(pbr) }),
          ...(isPlainRecord(blend) && { blend: cloneSafeShallowObject(blend) })
        }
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
      for (const material of Object.values(tree.materials)) {
        if (isPlainRecord(material)) material.emissionVaries = strengthVaries(ownProp(material, 'emission'))
      }
    }

    // Build scene nodes from flat IR node array
    const rawNodes = ownProp(ir, 'nodes')
    const irNodes = Array.isArray(rawNodes) ? rawNodes : []
    const nodeCount = irNodes.length
    const descs = new Array(nodeCount)
    const descTypes = new Array(nodeCount)
    let nodes = []
    if (nodeCount > 0) {
      // First pass: create all nodes
      nodes = Array.from({ length: nodeCount }, (_, i) => {
        if (!Object.hasOwn(irNodes, i)) return null
        const desc = irNodes[i]
        if (!isPlainRecord(desc)) return null
        descs[i] = desc
        const rawTransform = ownProp(desc, 'transform')
        const transform = isPlainRecord(rawTransform) ? rawTransform : {}
        const opts = {
          id: ownProp(desc, 'id'),
          position: ownProp(transform, 'position'),
          rotation: ownProp(transform, 'rotation'),
          scale: ownProp(transform, 'scale')
        }

        const descType = ownProp(desc, 'type')
        descTypes[i] = descType
        assertNodeType(descType)
        if (descType === 'mesh') {
          const meshType = ownProp(desc, 'meshType')
          const meshRef = ownProp(desc, 'meshRef')
          const loaded = meshType === 'loaded'
          const lookup = loaded ? loadedMeshes?.get : null
          const loadedEntry = typeof lookup === 'function' ? Reflect.apply(lookup, loadedMeshes, [meshRef]) : null
          const snapshot = ownProp(loadedEntry, 'snapshot') ?? null
          if (loaded && !snapshot) throw new Error(`Mesh ${formatValue(meshRef)} is not loaded`)
          const meshParams = ownProp(desc, 'meshParams')
          const wireframe = ownProp(meshParams, 'wireframe')
          return new MeshNode({
            ...opts,
            meshType,
            meshParams: snapshot && wireframe !== undefined ? Object.freeze({ ...snapshot, wireframe }) : snapshot ?? meshParams,
            material: ownProp(desc, 'material'),
            deform: ownProp(desc, 'deform'),
            planarReflection: ownProp(desc, 'planarReflection')
          })
        } else if (descType === 'volume') {
          return new VolumeNode({
            ...opts,
            surface: ownProp(desc, 'surface'),
            threshold: ownProp(desc, 'threshold'),
            mode: ownProp(desc, 'mode'),
            material: ownProp(desc, 'material')
          })
        }
        const node = new SceneNode(opts)
        if (descType === 'replicate') {
          node.replication = {
            copies: ownProp(desc, 'copies'),
            mode: ownProp(desc, 'mode'),
            curve: ownProp(desc, 'curve')
          }
          for (const field of REPLICATE_VECTORS) {
            const rawField = ownProp(desc, field)
            node.replication[field] = isVectorLike(rawField)
              ? (Array.isArray(rawField)
                ? Array.from({ length: rawField.length }, (_, idx) => Object.hasOwn(rawField, idx) ? rawField[idx] : undefined)
                : Array.from(rawField))
              : rawField
          }
        } else if (descType === 'iterate') {
          node.iteration = { binder: ownProp(desc, 'binder'), count: ownProp(desc, 'count') }
        }
        return node
      })

      // Second pass: wire up parent-child using children arrays
      for (let i = 0; i < descs.length; i++) {
        if (!descs[i] || !nodes[i]) continue
        const children = ownProp(descs[i], 'children')
        if (!Array.isArray(children)) continue
        for (let c = 0, count = children.length; c < count; c++) {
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
        tree._replicationPlan = createReplicationPlan(ir, nodes, tree.materials)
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
    const found = this._dfs(this.root, node => node !== this.root && node.id === id)
    return found ?? (this.root.id === id ? this.root : null)
  }

  getMeshNodes() {
    const result = []
    this._traverse(this.root, node => {
      if (node instanceof MeshNode) {
        result.push(node)
      }
    })
    return result
  }

  getVolumeNodes() {
    const result = []
    this._traverse(this.root, node => {
      if (node instanceof VolumeNode) {
        result.push(node)
      }
    })
    return result
  }

  getPlanarReflector() {
    return this._dfs(
      this.root,
      node => node instanceof MeshNode && node.planarReflection
    )
  }

  updateWorldMatrices() {
    this._traverse(this.root, node => {
      node.getWorldMatrix()
    })
  }

  _dfs(node, predicate) {
    if (predicate(node)) return node
    for (let i = 0; i < node.children.length; i++) {
      if (!Object.hasOwn(node.children, i)) continue
      const child = node.children[i]
      if (!child || typeof child !== 'object') continue
      const found = this._dfs(child, predicate)
      if (found) return found
    }
    return null
  }

  _traverse(node, callback) {
    callback(node)
    for (let i = 0; i < node.children.length; i++) {
      if (!Object.hasOwn(node.children, i)) continue
      const child = node.children[i]
      if (!child || typeof child !== 'object') continue
      this._traverse(child, callback)
    }
  }
}
