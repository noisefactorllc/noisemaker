// shaders/src/scene/mesh-node.js
import { SceneNode, hasId } from './node.js'

export class MeshNode extends SceneNode {
  constructor(options = {}) {
    const {
      meshType,
      meshParams = {},
      material = null,
      planarReflection = false,
      position,
      rotation,
      scale,
      id
    } = options && typeof options === 'object' ? options : {}
    super({ id: hasId(id) ? id : `mesh_${meshType}`, position, rotation, scale })
    this.meshType = meshType
    this.meshParams = meshParams
    this.materialId = material
    this.planarReflection = planarReflection === true
  }
}
