// shaders/src/scene/volume-node.js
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

/**
 * A density volume placed in the scene graph.
 *
 * `surface` names one of the pipeline's global volume atlases (vol0..vol7),
 * `threshold` is the level the renderer marches for, and `mode` picks the
 * algorithm that marches it: 'smooth' for the trilinear isosurface, 'voxel' for
 * the 3D-DDA walk of the atlas grid. Placement, parenting and dirty propagation
 * are the base node's; a volume has no children of its own, and it is
 * deliberately not a MeshNode so getMeshNodes() never hands one to the
 * rasterizer.
 */
export class VolumeNode extends SceneNode {
  constructor(options = {}) {
    const surface = ownOption(options, 'surface')
    const threshold = ownOption(options, 'threshold', 0.5)
    const mode = ownOption(options, 'mode', 'smooth')
    const material = ownOption(options, 'material', null)
    const position = ownOption(options, 'position')
    const rotation = ownOption(options, 'rotation')
    const scale = ownOption(options, 'scale')
    const id = ownOption(options, 'id')
    super({ id: hasId(id) ? id : `volume_${formatIdSuffix(surface)}`, position, rotation, scale })
    this.surface = surface
    this.threshold = threshold
    this.mode = mode
    this.materialId = material
  }
}
