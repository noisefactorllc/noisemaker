// shaders/src/scene/mesh-node.js
import { SceneNode, hasId } from './node.js'

function formatIdSuffix(value) {
  if (typeof value === 'string') return value
  if (typeof value === 'symbol') return value.toString()
  try {
    return String(value)
  } catch {
    return 'unknown'
  }
}

export class MeshNode extends SceneNode {
  constructor(options = {}) {
    const {
      meshType,
      meshParams = {},
      material = null,
      planarReflection = false,
      instances = null,
      position,
      rotation,
      scale,
      id
    } = options && typeof options === 'object' ? options : {}
    super({ id: hasId(id) ? id : `mesh_${formatIdSuffix(meshType)}`, position, rotation, scale })
    this.meshType = meshType
    this.meshParams = meshParams
    this.materialId = material
    this.planarReflection = planarReflection === true
    if (instances !== null && instances !== undefined) {
      this.instances = instances
    }
  }
}
