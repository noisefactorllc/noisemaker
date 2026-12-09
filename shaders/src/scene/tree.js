// shaders/src/scene/tree.js
import { SceneNode } from './node.js'
import { ProgramCamera, defaultProgramCamera } from './camera-contract.js'
import { LightNode } from './light.js'
import { MeshNode } from './mesh-node.js'
import { VolumeNode } from './volume-node.js'
import { SURFACE } from '../stability.js'

/** A scene tree builds only the node types the stability registry lists. */
function assertNodeType(type) {
  if (!Object.hasOwn(SURFACE.nodeTypes, type)) {
    throw new Error(`Unknown scene node type '${type}'`)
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
  for (const [from, to] of [['fov', 'fov'], ['near', 'near'], ['far', 'far'], ['position', 'pos'], ['target', 'target'], ['up', 'up'], ['height', 'height']]) {
    if (camera[from] !== undefined) fields[to] = camera[from]
  }
  if ([0, 1, 2].every(i => Math.fround(fields.pos[i]) === Math.fround(fields.target[i]))) {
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
    this.lights = []
    this.settings = {}
    this.materials = {}
  }

  static fromIR(ir) {
    const tree = new SceneTree()

    if (ir.camera) {
      assertNodeType('camera')
      tree.camera = programCameraFromIR(ir.camera)
    }

    if (ir.lights) {
      if (ir.lights.length > 0) assertNodeType('light')
      tree.lights = ir.lights.map(l => new LightNode(l))
    }

    // Settings
    tree.settings = ir.settings || {}
    tree.materials = ir.materials || {}
    if (ir.environment) assertNodeType('environment')
    tree.environment = ir.environment || null

    // Build scene nodes from flat IR node array
    if (ir.nodes && ir.nodes.length > 0) {
      // First pass: create all nodes
      const nodes = ir.nodes.map(desc => {
        const transform = desc.transform || {}
        const opts = {
          id: desc.id,
          position: transform.position,
          rotation: transform.rotation,
          scale: transform.scale
        }

        assertNodeType(desc.type)
        if (desc.type === 'mesh') {
          return new MeshNode({
            ...opts,
            meshType: desc.meshType,
            meshParams: desc.meshParams,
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
        } else {
          return new SceneNode(opts)
        }
      })

      // Second pass: wire up parent-child using children arrays
      ir.nodes.forEach((desc, i) => {
        if (desc.children) {
          for (const childIdx of desc.children) {
            if (!Number.isInteger(childIdx) || childIdx < 0 || childIdx >= nodes.length) {
              throw new RangeError(`SceneTree.fromIR child index ${childIdx} out of bounds for ${nodes.length} nodes`)
            }
            nodes[i].addChild(nodes[childIdx])
          }
        }
      })

      // Third pass: attach root-level nodes (those with no parent after pass 2) to synthetic root
      ir.nodes.forEach((_desc, i) => {
        if (nodes[i].parent === null) {
          tree.root.addChild(nodes[i])
        }
      })
    }

    return tree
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
