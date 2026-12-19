// shaders/src/scene/tree.js
import { SceneNode, isVectorLike } from './node.js'
import { ProgramCamera, defaultProgramCamera } from './camera-contract.js'
import { LightNode } from './light.js'
import { FogNode } from './fog.js'
import { MeshNode } from './mesh-node.js'
import { createReplicationPlan, REPLICATE_VECTORS } from './replicate.js'
import { VolumeNode } from './volume-node.js'
import { SURFACE } from '../stability.js'

function isUnsafeKey(key) {
  return key === '__proto__' || key === 'constructor' || key === 'prototype'
}

function cloneSafeShallowObject(source) {
  const out = {}
  for (const [k, v] of Object.entries(source)) {
    if (isUnsafeKey(k)) continue
    out[k] = v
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
  const src = camera && typeof camera === 'object' ? camera : {}
  for (const [from, to] of [['fov', 'fov'], ['near', 'near'], ['far', 'far'], ['height', 'height']]) {
    if (src[from] !== undefined && src[from] !== null) fields[to] = src[from]
  }
  for (const [from, to] of [['position', 'pos'], ['target', 'target'], ['up', 'up']]) {
    const v = src[from]
    if (
      isVectorLike(v) &&
      v.length === 3 &&
      typeof v[0] === 'number' && Number.isFinite(v[0]) &&
      typeof v[1] === 'number' && Number.isFinite(v[1]) &&
      typeof v[2] === 'number' && Number.isFinite(v[2])
    ) {
      fields[to] = [v[0], v[1], v[2]]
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
    this.signalPhase = 0
  }

  static fromIR(ir, loadedMeshes) {
    const tree = new SceneTree()
    if (!ir || typeof ir !== 'object') {
      tree.environment = null
      return tree
    }

    if (ir.camera && typeof ir.camera === 'object') {
      assertNodeType('camera')
      tree.camera = programCameraFromIR(ir.camera)
      tree.projection = ir.camera.projection ?? 'perspective'
    }

    const lights = Array.isArray(ir.lights) ? ir.lights.filter(l => l && typeof l === 'object') : []
    if (lights.length > 0) assertNodeType('light')
    tree.lights = lights.map(l => new LightNode(l))

    // Clone settings, materials, and environment so collectBindings() can
    // sanitize descriptors on the live tree without mutating compiled sceneIR
    // (which Pipeline.getAudioInputRequirements() inspects).
    if (ir.settings && typeof ir.settings === 'object' && !Array.isArray(ir.settings)) {
      const clonedSettings = {}
      for (const [k, v] of Object.entries(ir.settings)) {
        if (isUnsafeKey(k)) continue
        clonedSettings[k] = Array.isArray(v) ? [...v] : v
      }
      tree.settings = clonedSettings
    } else {
      tree.settings = {}
    }
    if (ir.materials && typeof ir.materials === 'object' && !Array.isArray(ir.materials)) {
      const clonedMaterials = {}
      for (const [k, mat] of Object.entries(ir.materials)) {
        if (isUnsafeKey(k)) continue
        if (!mat || typeof mat !== 'object') {
          clonedMaterials[k] = mat
          continue
        }
        const safeMat = cloneSafeShallowObject(mat)
        clonedMaterials[k] = {
          ...safeMat,
          ...(Array.isArray(mat.baseColor) && { baseColor: [...mat.baseColor] }),
          ...(Array.isArray(mat.uvScale) && { uvScale: [...mat.uvScale] }),
          ...(Array.isArray(mat.uvOffset) && { uvOffset: [...mat.uvOffset] }),
          ...(mat.pbr && typeof mat.pbr === 'object' && !Array.isArray(mat.pbr) && { pbr: cloneSafeShallowObject(mat.pbr) })
        }
      }
      tree.materials = clonedMaterials
    } else {
      tree.materials = {}
    }
    if (ir.environment) assertNodeType('environment')
    tree.environment = ir.environment && typeof ir.environment === 'object'
      ? cloneSafeShallowObject(ir.environment)
      : null
    if (ir.fog) {
      assertNodeType('fog')
      tree.fog = new FogNode(ir.fog)
    }

    // Build scene nodes from flat IR node array
    const irNodes = Array.isArray(ir.nodes) ? ir.nodes : []
    let nodes = []
    if (irNodes.length > 0) {
      // First pass: create all nodes
      nodes = irNodes.map(desc => {
        if (!desc || typeof desc !== 'object') return null
        const transform = desc.transform && typeof desc.transform === 'object' ? desc.transform : {}
        const opts = {
          id: desc.id,
          position: transform.position,
          rotation: transform.rotation,
          scale: transform.scale
        }

        assertNodeType(desc.type)
        if (desc.type === 'mesh') {
          const loaded = desc.meshType === 'loaded'
          const snapshot = loaded && typeof loadedMeshes?.get === 'function' ? loadedMeshes.get(desc.meshRef)?.snapshot : null
          if (loaded && !snapshot) throw new Error(`Mesh ${formatValue(desc.meshRef)} is not loaded`)
          return new MeshNode({
            ...opts,
            meshType: desc.meshType,
            meshParams: snapshot ?? desc.meshParams,
            material: desc.material,
            planarReflection: desc.planarReflection
          })
        } else if (desc.type === 'volume') {
          return new VolumeNode({
            ...opts,
            surface: desc.surface,
            threshold: desc.threshold,
            mode: desc.mode,
            material: desc.material
          })
        }
        const node = new SceneNode(opts)
        if (desc.type === 'replicate') {
          node.replication = { copies: desc.copies, mode: desc.mode, curve: desc.curve }
          for (const field of REPLICATE_VECTORS) {
            node.replication[field] = isVectorLike(desc[field]) ? Array.from(desc[field]) : desc[field]
          }
        } else if (desc.type === 'iterate') {
          node.iteration = { binder: desc.binder, count: desc.count }
        }
        return node
      })

      // Second pass: wire up parent-child using children arrays
      irNodes.forEach((desc, i) => {
        if (!nodes[i] || !Array.isArray(desc?.children)) return
        for (const childIdx of desc.children) {
          if (!Number.isInteger(childIdx) || childIdx < 0 || childIdx >= nodes.length || !nodes[childIdx]) {
            throw new RangeError(`SceneTree.fromIR child index ${formatValue(childIdx)} out of bounds for ${nodes.length} nodes`)
          }
          nodes[i].addChild(nodes[childIdx])
        }
      })

      // Third pass: attach root-level nodes (those with no parent after pass 2) to synthetic root
      irNodes.forEach((_desc, i) => {
        if (nodes[i] && nodes[i].parent === null) {
          tree.root.addChild(nodes[i])
        }
      })

      if (nodes.some(node => node?.replication || node?.iteration)) {
        tree._replicationPlan = createReplicationPlan(ir, nodes, tree.materials)
      }
    }

    // Keep local camera fields and light bindings separate from the
    // world-space values each view draws with.
    const parentOf = index => {
      if (index == null) return null
      if (!Number.isInteger(index) || index < 0 || index >= nodes.length || irNodes[index]?.type !== 'group' || !nodes[index]) {
        throw new RangeError('A camera or light parent must name a group')
      }
      return nodes[index]
    }
    tree.cameraParent = parentOf(ir.camera?.parent)
    for (let i = 0; i < tree.lights.length; i++) {
      tree.lights[i].group = parentOf(lights[i].parent)
    }

    return tree
  }

  get hasReplicateNodes() {
    return Boolean(this._replicationPlan)
  }

  expandReplicatedInstances(phase = this.signalPhase ?? 0) {
    return this._replicationPlan?.expand(phase) ?? new Map()
  }

  getById(id) {
    return this._dfs(this.root, node => node.id === id)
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
    for (const child of node.children) {
      const found = this._dfs(child, predicate)
      if (found) return found
    }
    return null
  }

  _traverse(node, callback) {
    callback(node)
    for (const child of node.children) {
      this._traverse(child, callback)
    }
  }
}
