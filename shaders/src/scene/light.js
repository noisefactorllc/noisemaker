// shaders/src/scene/light.js
import { SceneNode, copyOwnVec3, formatNodeId, ownOption } from './node.js'
import { worldDirection, worldPoint } from './hierarchy.js'

/** How many lights of a scene can cast shadows. Each of them has a depth map of its own. */
export const MAX_SHADOWED_LIGHTS = 2

export class LightNode extends SceneNode {
  constructor(options = {}) {
    const type = ownOption(options, 'type', 'point')
    const position = ownOption(options, 'position')
    const direction = ownOption(options, 'direction')
    const color = ownOption(options, 'color')
    const intensity = ownOption(options, 'intensity', 1)
    const falloff = ownOption(options, 'falloff')
    const angle = ownOption(options, 'angle')
    const penumbra = ownOption(options, 'penumbra')
    const shadow = ownOption(options, 'shadow')
    super({ id: `light_${formatNodeId(type)}`, position })
    this.lightType = type
    this.color = copyOwnVec3(color) ?? [1, 1, 1]
    this.intensity = intensity
    this.direction = copyOwnVec3(direction) ?? [0, -1, 0]
    this.group = null
    this._worldPosition = [0, 0, 0]
    this._worldDirection = [0, -1, 0]
    this.falloff = falloff != null ? falloff : 1
    // Spot cone half-angle in DEGREES. The DSL compiler (buildLight) and the
    // renderer (_buildLightingUniforms, which converts to radians) both use
    // degrees, so this default must match buildLight's default of 45.
    this.angle = angle != null ? angle : 45
    this.penumbra = penumbra != null ? penumbra : 0.1
    /** Whether meshes and volumes block the light. Only a directional light can cast shadows. */
    this.shadow = shadow === true && type === 'directional'
  }

  get worldPosition() {
    const group = this.group
    const getWorldMatrix = group?.getWorldMatrix
    return typeof getWorldMatrix === 'function'
      ? worldPoint(this._worldPosition, Reflect.apply(getWorldMatrix, group, []), this.position)
      : this.position
  }

  get worldDirection() {
    const group = this.group
    const getWorldMatrix = group?.getWorldMatrix
    return typeof getWorldMatrix === 'function'
      ? worldDirection(this._worldDirection, Reflect.apply(getWorldMatrix, group, []), this.direction)
      : this.direction
  }
}
