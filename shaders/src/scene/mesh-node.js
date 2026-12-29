// shaders/src/scene/mesh-node.js
import { SceneNode, hasId, ownOption } from './node.js'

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
    const meshType = ownOption(options, 'meshType')
    const rawMeshParams = ownOption(options, 'meshParams')
    const meshParams = rawMeshParams && typeof rawMeshParams === 'object' && !Array.isArray(rawMeshParams)
      ? rawMeshParams
      : {}
    const material = ownOption(options, 'material', null)
    const planarReflection = ownOption(options, 'planarReflection', false)
    const instances = ownOption(options, 'instances', null)
    const position = ownOption(options, 'position')
    const rotation = ownOption(options, 'rotation')
    const scale = ownOption(options, 'scale')
    const id = ownOption(options, 'id')
    super({ id: hasId(id) ? id : `mesh_${formatIdSuffix(meshType)}`, position, rotation, scale })
    this.meshType = meshType
    this.meshParams = meshParams
    this.materialId = material
    const deform = ownOption(options, 'deform')
    if (deform && typeof deform === 'object' && !Array.isArray(deform)) {
      this.deform = Object.freeze({ ...deform })
    }
    this.planarReflection = planarReflection === true
    if (instances !== null && instances !== undefined) {
      this.instances = instances
    }
  }
}
