// shaders/src/rendering/gi-renderer.js
/**
 * What the scene renderer adds for gi(): the guide view, the passes that gather
 * and filter its light, and the textures of the area lights.
 *
 * The guide is a second, smaller view of the whole frame from the same place,
 * wider than the frame on every side. It ignores the tile, so all tiles of an
 * export read the same light. Nothing here depends on an earlier frame.
 */

import { CameraNode } from '../scene/camera.js'
import { mat4 } from '../scene/linalg.js'
import { EmitterSet, EMITTER_ROWS, MAX_EMITTERS } from './gi-emitters.js'
import { GI_MODE, giFilterShader, giGatherShader, giMeanShader } from './gi-shaders.js'

/** How much wider and higher the guide is than the frame. */
const MARGIN = 1.25
/** The most pixels of the frame's short side that the guide keeps, without its margin. */
const SHORT_SIDE = 360
/** The most pixels of the guide along either side. */
const LONG_SIDE = 2048

export const GUIDE_GBUFFER_PASS_ID = 'scene_gi_gbuf_pass'
export const GUIDE_GBUF_OUTPUTS = Object.freeze({
  color0: 'scene_gi_gbuf_albedo_metallic',
  color1: 'scene_gi_gbuf_normal_roughness',
  color2: 'scene_gi_gbuf_position_emission',
  color3: 'scene_gi_gbuf_depth'
})
// The source of the gather goes to the first, the result of the last filter to
// the second. The distance in alpha needs all 32 bits.
const LIGHT_A = 'scene_gi_light_a'
const LIGHT_B = 'scene_gi_light_b'
const EMITTER_TEXTURE = 'scene_gi_emitters'
const MEAN_TEXTURE = 'scene_gi_emitter_means'

const GUIDE_TEXTURES = Object.freeze([
  [GUIDE_GBUF_OUTPUTS.color0, 'rgba16f'],
  [GUIDE_GBUF_OUTPUTS.color1, 'rgba16f'],
  [GUIDE_GBUF_OUTPUTS.color2, 'rgba16f'],
  [GUIDE_GBUF_OUTPUTS.color3, 'r32f'],
  [LIGHT_A, 'rgba32f'],
  [LIGHT_B, 'rgba32f']
])

/**
 * The size of the guide for a frame.
 * @param {number} width - Width of the whole frame, not of a tile
 * @param {number} height
 * @param {number[]} [out]
 * @returns {number[]} Width and height in pixels
 */
export function guideSize(width, height, out = [0, 0]) {
  const scale = Math.min(
    MARGIN,
    MARGIN * SHORT_SIDE / Math.min(width, height),
    LONG_SIDE / Math.max(width, height)
  )
  out[0] = Math.max(1, Math.round(width * scale))
  out[1] = Math.max(1, Math.round(height * scale))
  return out
}

let generations = 0

/** The guide's camera draws with the view matrix of the view it surrounds. */
class GuideCamera extends CameraNode {
  getViewMatrix() {
    return this._viewMatrix
  }
}

export class GiRenderer {
  constructor(backend, shaderLang) {
    this.backend = backend
    this._shaderLang = shaderLang
    // A compile can end after its renderer is released. With names of its own it
    // cannot touch the programs of the next one.
    const generation = ++generations
    this._names = {
      gather: `scene_gi_gather@${generation}`,
      filter: `scene_gi_filter@${generation}`,
      mean: `scene_gi_mean@${generation}`
    }
    /** The program of a lighting pass in a scene with gi(). */
    this.lightingProgram = `scene_lighting_gi@${generation}`
    this.emitters = new EmitterSet()
    this.camera = new GuideCamera({ id: '__scene_gi_guide_camera__' })
    this.width = 0
    this.height = 0
    this._size = [0, 0]
    this._programs = new Map()
    this._hasTables = false
    this._intensity = 0

    // The view of the guide, in the form that every gi() shader reads.
    this._forward = [0, 0, -1, 0]
    this._right = [1, 0, 0, 0]
    this._up = [0, 1, 0, 0]
    this._origin = [0, 0, 0]
    // Scale and offset from the uv of a pass to the uv of the guide.
    this._frame = [1, 1, 0, 0]
    this._whole = Object.freeze([1, 1, 0, 0])

    const guidePass = (id, program, from, to, uniforms) => ({
      id,
      program,
      inputs: { u_giLight: from, u_giNormal: GUIDE_GBUF_OUTPUTS.color1 },
      outputs: { color: to },
      clear: true,
      uniforms: { u_giForward: this._forward, u_giRight: this._right, u_giUp: this._up, ...uniforms }
    })
    this.gatherPass = guidePass('scene_gi_gather_pass', this._names.gather, LIGHT_A, LIGHT_B, { u_giRadius: 1 })
    this.filterPasses = [
      guidePass('scene_gi_filter_near_pass', this._names.filter, LIGHT_B, LIGHT_A, { u_giSpacing: 1 }),
      guidePass('scene_gi_filter_wide_pass', this._names.filter, LIGHT_A, LIGHT_B, { u_giSpacing: 4 })
    ]
    this._meanPasses = Array.from({ length: MAX_EMITTERS }, (_, slot) => ({
      id: `scene_gi_mean_pass_${slot}`,
      program: this._names.mean,
      inputs: { u_albedoTexture: null },
      outputs: { color: MEAN_TEXTURE },
      viewport: { x: slot, y: 0, w: 1, h: 1 },
      clear: false,
      uniforms: { u_uvScale: null, u_uvOffset: null }
    }))
  }

  /**
   * Take what a frame needs: its area lights and the place of its guide.
   * @param {GiNode} gi - The scene's gi()
   * @param {CameraNode} camera - The view that the frame draws
   * @param {number} width - Size of the frame, or of its tile
   * @param {number} height
   */
  prepare(gi, meshNodes, materials, camera, width, height) {
    this._intensity = gi.intensity
    this.gatherPass.uniforms.u_giRadius = gi.radius
    this._place(camera, width, height)
    this.emitters.collect(meshNodes, materials, this._origin)
  }

  _place(camera, width, height) {
    const { tile, near, far } = camera
    const fullWidth = tile ? tile.fullWidth : width
    const fullHeight = tile ? tile.fullHeight : height
    const [w, h] = guideSize(fullWidth, fullHeight, this._size)
    const guide = this.camera
    for (let i = 0; i < 3; i++) {
      this._origin[i] = guide._position[i] = camera._position[i]
      guide.target[i] = camera.target[i]
      guide.up[i] = camera.up[i]
    }
    const view = mat4.copy(guide._viewMatrix, camera.getViewMatrix())
    const parallel = camera.projection === 'orthographic'
    const half = parallel ? camera.orthoHeight / 2 : Math.tan(camera.fov * Math.PI / 360)
    const aspect = fullWidth / fullHeight
    // The margin or more on every side. The guide's size is in whole pixels.
    const halfHeight = half * MARGIN * Math.max(1, aspect * h / w)
    const halfWidth = halfHeight * w / h
    guide.projection = camera.projection
    if (parallel) guide.orthoHeight = 2 * halfHeight
    else guide.fov = Math.atan(halfHeight) * 360 / Math.PI
    guide.near = near
    guide.far = far

    for (let i = 0; i < 3; i++) {
      this._right[i] = view[i * 4] * halfWidth
      this._up[i] = view[i * 4 + 1] * halfHeight
      this._forward[i] = -view[i * 4 + 2]
    }
    this._forward[3] = parallel ? 1 : 0
    this._right[3] = near
    this._up[3] = far

    const scaleX = half * aspect / halfWidth
    const scaleY = half / halfHeight
    this._frame[0] = tile ? tile.width / fullWidth * scaleX : scaleX
    this._frame[1] = tile ? tile.height / fullHeight * scaleY : scaleY
    this._frame[2] = 0.5 + ((tile ? tile.x / fullWidth : 0) - 0.5) * scaleX
    this._frame[3] = 0.5 + ((tile ? tile.y / fullHeight : 0) - 0.5) * scaleY
  }

  /**
   * Compile the programs. Await it before the frame opens.
   * @param {GBufferConfig} config
   * @param {number} lightCount
   * @param {() => boolean} live - Whether the owner still wants them
   */
  async compile(config, lightCount, live) {
    const lang = this._shaderLang
    const programs = [
      [this.lightingProgram, lightCount, () => config.getDeferredLightingShader(lang, lightCount, true)],
      [this._names.gather, 0, () => giGatherShader(lang)],
      [this._names.filter, 0, () => giFilterShader(lang)],
      [this._names.mean, 0, () => giMeanShader(lang)]
    ]
    for (const [id, version, source] of programs) {
      if (this._programs.get(id) === version) continue
      if (!live()) return
      await this.backend.compileProgram(id, { fragment: source(), perBindingUniforms: true })
      this._programs.set(id, version)
    }
  }

  /** Create the textures of this frame and send its area lights. */
  allocate() {
    const [width, height] = this._size
    if (width !== this.width || height !== this.height) {
      this._releaseGuide()
      this.width = width
      this.height = height
      for (const [id, format] of GUIDE_TEXTURES) {
        const spec = { width, height, format, usage: ['render', 'sample', 'copySrc'] }
        if (this._shaderLang === 'wgsl' && format === 'rgba32f') spec.rowOrder = 'top-down'
        this.backend.createTexture(id, spec)
      }
    }
    if (!this._hasTables) {
      this._hasTables = true
      this.backend.createTexture(MEAN_TEXTURE, { width: MAX_EMITTERS, height: 1, format: 'rgba16f', usage: ['render', 'sample', 'copySrc'] })
    }
    this.backend.uploadDataTexture(EMITTER_TEXTURE, this.emitters.data, MAX_EMITTERS, EMITTER_ROWS)
  }

  /** Take the mean of each emitter texture, before any lighting pass. */
  drawMeans(frameState) {
    const { textures, textureCount } = this.emitters
    for (let i = 0; i < textureCount; i++) {
      const { slot, surface, uvScale, uvOffset } = textures[i]
      const pass = this._meanPasses[slot]
      pass.inputs.u_albedoTexture = `global_${surface}`
      pass.uniforms.u_uvScale = uvScale
      pass.uniforms.u_uvOffset = uvOffset
      this.backend.executePass(pass, frameState)
    }
  }

  /** Gather and filter the light that the source pass wrote. */
  drawBounce(frameState) {
    this.backend.executePass(this.gatherPass, frameState)
    this.backend.executePass(this.filterPasses[0], frameState)
    this.backend.executePass(this.filterPasses[1], frameState)
  }

  /**
   * Give a lighting pass its share of gi().
   * @param {object} pass - Pass descriptor with lightingProgram
   * @param {number} mode - One of GI_MODE
   */
  bind(pass, mode) {
    const { inputs, uniforms } = pass
    inputs.u_giLight = LIGHT_B
    inputs.u_giNormal = GUIDE_GBUF_OUTPUTS.color1
    inputs.u_giEmitters = EMITTER_TEXTURE
    inputs.u_giMeans = MEAN_TEXTURE
    uniforms.u_giForward = this._forward
    uniforms.u_giRight = this._right
    uniforms.u_giUp = this._up
    uniforms.u_giFrame = mode === GI_MODE.source ? this._whole : this._frame
    uniforms.u_giOrigin = this._origin
    uniforms.u_giIntensity = this._intensity
    uniforms.u_giMode = mode
    uniforms.u_giEmitterCount = this.emitters.count
  }

  /** The target of the pass that lights the guide. */
  get source() {
    return LIGHT_A
  }

  _releaseGuide() {
    if (this.width > 0) for (const [id] of GUIDE_TEXTURES) this.backend.destroyTexture(id)
    this.width = 0
    this.height = 0
  }

  /**
   * Release every texture and program.
   * @param {(id: string) => void} releaseProgram
   */
  release(releaseProgram) {
    this._releaseGuide()
    if (this._hasTables) {
      this.backend.destroyTexture(MEAN_TEXTURE)
      this.backend.destroyTexture(EMITTER_TEXTURE)
      this._hasTables = false
    }
    for (const id of this._programs.keys()) releaseProgram(id)
    this._programs.clear()
    this.emitters.clear()
  }
}
