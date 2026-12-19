// shaders/src/scene/light.js
import { SceneNode, isVectorLike } from './node.js'
import { worldDirection, worldPoint } from './hierarchy.js'

function formatType(value) {
  if (typeof value === 'string') return value
  if (typeof value === 'symbol') return value.toString()
  if (typeof value === 'bigint') return `${value}n`
  if (value === null || value === undefined || typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  try {
    return String(value)
  } catch {
    try {
      return Object.prototype.toString.call(value)
    } catch {
      return '[unprintable object]'
    }
  }
}

export class LightNode extends SceneNode {
  constructor(options = {}) {
    const { type = 'point', position, direction, color, intensity = 1, falloff, angle, penumbra } =
      options && typeof options === 'object' ? options : {}
    super({ id: `light_${formatType(type)}`, position })
    this.lightType = type
    this.color = isVectorLike(color) && color.length >= 3 ? [color[0], color[1], color[2]] : [1, 1, 1]
    this.intensity = intensity
    this.direction = isVectorLike(direction) && direction.length >= 3 ? [direction[0], direction[1], direction[2]] : [0, -1, 0]
    this.group = null
    this._worldPosition = [0, 0, 0]
    this._worldDirection = [0, -1, 0]
    this.falloff = falloff != null ? falloff : 1
    // Spot cone half-angle in DEGREES. The DSL compiler (buildLight) and the
    // renderer (_buildLightingUniforms, which converts to radians) both use
    // degrees, so this default must match buildLight's default of 45.
    this.angle = angle != null ? angle : 45
    this.penumbra = penumbra != null ? penumbra : 0.1
  }

  get worldPosition() {
    return this.group && typeof this.group.getWorldMatrix === 'function'
      ? worldPoint(this._worldPosition, this.group.getWorldMatrix(), this.position)
      : this.position
  }

  get worldDirection() {
    return this.group && typeof this.group.getWorldMatrix === 'function'
      ? worldDirection(this._worldDirection, this.group.getWorldMatrix(), this.direction)
      : this.direction
  }
}
