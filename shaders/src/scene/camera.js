// shaders/src/scene/camera.js
import { SceneNode, hasId, isVectorLike } from './node.js'
import { mat4, lookAtMatrix, perspectiveMatrix, tileFrustumMatrix, orthographicMatrix, tileOrthographicMatrix } from './math.js'

function formatId(value) {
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

/**
 * A render camera. Cube faces always use the default perspective projection.
 *
 * The renderer resolves a scene camera's parent into world-space position,
 * target and up before computing the view matrix. Attaching a CameraNode to
 * a SceneNode directly still leaves these world-space fields unchanged.
 */
export class CameraNode extends SceneNode {
  constructor(options = {}) {
    const { id, fov = 60, near = 0.1, far = 1000, position, target, up } =
      options && typeof options === 'object' ? options : {}
    super({ id: hasId(id) ? id : 'camera', position })
    this.fov = fov
    this.projection = 'perspective'
    this.orthoHeight = 2
    this.near = near
    this.far = far
    this.target = isVectorLike(target) && target.length >= 3 ? [target[0], target[1], target[2]] : [0, 0, 0]
    this.up = isVectorLike(up) && up.length >= 3 ? [up[0], up[1], up[2]] : [0, 1, 0]
    this._warnedParenting = false
    /**
     * Tile rectangle for tiled hi-res export, or null for a full frame.
     *
     * Owned by SceneRenderer, which writes it on EVERY frame (null included) so
     * a tile can never outlive the export that set it. It lives here rather
     * than being threaded through the renderers because the mesh and volume
     * renderers consume `camera.getProjectionMatrix(aspect)` and nothing else —
     * putting the sub-frustum behind that call is what lets a tiled scene need
     * no changes below the camera. See tileFrustumMatrix.
     * @type {?{x: number, y: number, width: number, height: number,
     *          fullWidth: number, fullHeight: number}}
     */
    this.tile = null
    /**
     * The buffers getViewMatrix()/getProjectionMatrix() write into.
     *
     * A camera is asked for both matrices several times per frame — once per
     * pass group that draws through it — and each call used to mint a fresh
     * mat4 (plus three vec3s inside lookAt). Render loops must not allocate,
     * so the camera owns one buffer for each and rewrites it every call.
     *
     * Consequence for callers: the returned matrix is the CAMERA's, not the
     * caller's. It is valid until the next call on the same camera. A caller
     * that needs to keep a matrix past that — a pass descriptor that outlives
     * the frame, say — must copy it into its own buffer. Both matrices are
     * fully overwritten on every call, so neither can go stale.
     */
    this._viewMatrix = mat4.create()
    this._projectionMatrix = mat4.create()
  }

  getViewMatrix() {
    // Only complain when a parent would actually have moved us: an unparented
    // camera, or one under an identity transform, loses nothing. Warn once —
    // this sits on the per-frame path.
    if (!this._warnedParenting && this.parent && typeof this.parent.getWorldMatrix === 'function') {
      const parentWorld = this.parent.getWorldMatrix()
      let identity = true
      if (parentWorld && typeof parentWorld === 'object' && parentWorld.length >= 16) {
        for (let i = 0; i < 16; i++) {
          const expected = (i % 5 === 0) ? 1 : 0
          if (parentWorld[i] !== expected) { identity = false; break }
        }
      }
      if (!identity) {
        this._warnedParenting = true
        console.warn(
          `CameraNode '${formatId(this.id)}' has a transformed parent, but cameras ignore ` +
          'scene-graph parenting: the view matrix is built from position/target ' +
          'directly. Animate the camera itself instead.'
        )
      }
    }
    return lookAtMatrix(this._viewMatrix, this._position, this.target, this.up)
  }

  /**
   * @param {number} aspect - Aspect ratio of the target being rendered. Ignored
   *   while tiling: the tile derives its bounds from the FULL image's aspect,
   *   and the slice is what gives the tile its own.
   * @returns {Float32Array} The camera's own projection buffer, rewritten on
   *   every call. See _projectionMatrix.
   */
  getProjectionMatrix(aspect) {
    if (this.projection === 'orthographic') {
      return this.tile
        ? tileOrthographicMatrix(this._projectionMatrix, this.orthoHeight, this.near, this.far, this.tile)
        : orthographicMatrix(this._projectionMatrix, this.orthoHeight, aspect, this.near, this.far)
    }
    if (this.tile) {
      return tileFrustumMatrix(this._projectionMatrix, this.fov, this.near, this.far, this.tile)
    }
    return perspectiveMatrix(this._projectionMatrix, this.fov, aspect, this.near, this.far)
  }
}
