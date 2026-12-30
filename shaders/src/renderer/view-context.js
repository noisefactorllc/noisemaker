// shaders/src/renderer/view-context.js
import { ProgramCamera, programCameraState, toWebGPUClip } from '../scene/camera-contract.js'
import { degToRad, lookAtMatrix, orthographicMatrix, perspectiveMatrix,
    tileFrustumMatrix, tileOrthographicMatrix } from '../scene/math.js'
import { mat4 } from '../scene/linalg.js'

/**
 * The view globals every effect pass receives beside `resolution` and
 * `aspect`, by uniform name, with their types. A shader declares the ones it
 * reads; the runtime supplies all of them on every frame.
 *
 * - `viewMatrix`: world to view.
 * - `projectionMatrix`: view to clip, in perspective, in the backend's own clip
 *   space (see ViewContext), and for the tile when tiling.
 * - `inverseViewProjection`: the inverse of `projectionMatrix * viewMatrix`.
 * - `viewPosition`: the camera position, in world units.
 * - `viewNear`, `viewFar`: the clip distances.
 * - `viewTanHalfFov`: tan(fov / 2), for a renderer that builds its own rays.
 * - `viewOrthoHeight`: the camera's vertical extent for an orthographic view,
 *   whose horizontal extent is this times `aspect`.
 */
export const VIEW_GLOBALS = Object.freeze({
    viewMatrix: 'mat4',
    projectionMatrix: 'mat4',
    inverseViewProjection: 'mat4',
    viewPosition: 'vec3',
    viewNear: 'float',
    viewFar: 'float',
    viewTanHalfFov: 'float',
    viewOrthoHeight: 'float'
})

const BACKENDS = ['webgl2', 'webgpu']
const PROJECTIONS = ['perspective', 'orthographic']

/**
 * Turn a pipeline tile region into a tile rectangle, or null.
 *
 * The region is the one Pipeline.setTileRegion receives: a bottom-left pixel
 * offset into the full image, plus the full image's size. The tile's own size
 * is the size being rendered, which a tiled export resizes to between tiles.
 *
 * Null means "the full frame", and so does a region that describes the whole
 * image: a degenerate tile is not a tile, and routing it through mat4.frustum
 * instead of mat4.perspective would perturb the matrix by an ulp for no
 * reason. A malformed region is ignored rather than allowed to poison a
 * projection with NaN. The rectangle is a fresh object only on the tiled path,
 * which is a one-shot capture, not a loop.
 * @param {?{offset: number[], fullResolution: number[]}} region - Tile region
 * @param {number} width - The width being rendered (this tile's width)
 * @param {number} height - The height being rendered (this tile's height)
 * @returns {?{x: number, y: number, width: number, height: number,
 *             fullWidth: number, fullHeight: number}}
 */
export function resolveTile(region, width, height) {
    if (!region || typeof region !== 'object' || Array.isArray(region)) return null
    const offset = Object.hasOwn(region, 'offset') ? region.offset : null
    const fullResolution = Object.hasOwn(region, 'fullResolution') ? region.fullResolution : null
    if (!Array.isArray(offset) || offset.length !== 2 || !Object.hasOwn(offset, 0) || !Object.hasOwn(offset, 1)) return null
    if (!Array.isArray(fullResolution) || fullResolution.length !== 2 || !Object.hasOwn(fullResolution, 0) || !Object.hasOwn(fullResolution, 1)) return null
    const x = offset[0]
    const y = offset[1]
    const fullWidth = fullResolution[0]
    const fullHeight = fullResolution[1]
    for (const value of [x, y, width, height, fullWidth, fullHeight]) {
        if (typeof value !== 'number' || !Number.isFinite(value)) return null
    }
    if (width <= 0 || height <= 0 || fullWidth <= 0 || fullHeight <= 0) return null
    if (x === 0 && y === 0 && fullWidth === width && fullHeight === height) return null
    return { x, y, width, height, fullWidth, fullHeight }
}

function validViewportSize(width, height) {
    return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0
}

function matrixSet() {
    return { projection: mat4.create(), viewProjection: mat4.create(), inverseViewProjection: mat4.create() }
}

function copyInto(out, values, length) {
    for (let i = 0; i < length; i++) out[i] = values[i]
    return out
}

const typedArrayToStringTag = Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(Uint8Array.prototype),
    Symbol.toStringTag,
)?.get

function snapshotFiniteVector(value, length, float32 = false) {
    if (value == null || typeof value !== 'object') return null
    const array = Array.isArray(value)
    if (!array) {
        if (!ArrayBuffer.isView(value) || !typedArrayToStringTag) return null
        const tag = typedArrayToStringTag.call(value)
        if (tag === undefined || tag === 'BigInt64Array' || tag === 'BigUint64Array' || value.buffer?.detached) {
            return null
        }
    }
    if (value.length < length) return null
    const out = new Array(length)
    for (let i = 0; i < length; i++) {
        if (array && !Object.hasOwn(value, i)) return null
        const component = value[i]
        if (typeof component !== 'number' || !Number.isFinite(component) || (float32 && !Number.isFinite(Math.fround(component)))) {
            return null
        }
        out[i] = component
    }
    return out
}

function formatKey(value) {
    if (typeof value === 'string') return value
    if (typeof value === 'symbol') return value.toString()
    try {
        return String(value)
    } catch {
        try {
            const serialized = JSON.stringify(value)
            if (typeof serialized === 'string') return serialized
        } catch {
            // Fall through to tag
        }
        return '[unformattable]'
    }
}

/**
 * The view context: the one place a frame's view is worked out.
 *
 * It holds the program camera, the viewport (the output size, the aspect, the
 * tile region and the render scale), and for each backend the view and
 * projection matrices, their product and its inverse, in perspective and in
 * orthographic form. The renderer owns one, beside the pipeline and the scene
 * renderer: the scene renderer's main view reads it, and the pipeline hands
 * effect passes its view globals (VIEW_GLOBALS).
 *
 * Clip space. The 'webgl2' matrices are GL's. The 'webgpu' matrices are the
 * same with clip Y negated and clip Z remapped from [-w, w] to [0, w], the
 * conversion of the camera contract (camera-contract.js, toWebGPUClip), so that
 * no effect shader converts them itself. The scene's own WGSL vertex stages
 * take the GL matrices and make that conversion in the runtime's generated
 * code, as they did before.
 *
 * latch() works the view out from the camera and the viewport, into buffers
 * that live as long as the context, so a frame allocates nothing. A write to
 * the camera reaches the next latch.
 *
 * Who latches. Alone, a pipeline latches its context for each render, with the
 * size it renders at and its tile region, and a scene renderer latches its own
 * for each scene render. When one renderer draws a scene and runs the pipeline
 * over that context, the renderer owns the frame and holds the context
 * (hold()): it sets the frame's view itself, and neither reader latches it.
 * Otherwise a camera write while a scene render is in flight would give the
 * scene and the effect passes of one frame different views.
 */
export class ViewContext {
    /**
     * @param {ProgramCamera} [camera] - The program camera; a fresh default one
     *   when omitted
     */
    constructor(camera = new ProgramCamera()) {
        if (camera != null && (typeof camera !== 'object' || Array.isArray(camera))) {
            throw new TypeError('ViewContext camera must be a ProgramCamera')
        }
        /** @type {ProgramCamera} */
        this.camera = camera ?? new ProgramCamera()
        this.width = 1
        this.height = 1
        /** The full image's width over its height, which a tile also takes. */
        this.aspect = 1
        /** @type {?{offset: number[], fullResolution: number[], renderScale?: number}} */
        this.tileRegion = null
        /** The tile rectangle of resolveTile(), or null for the full frame. */
        this.tile = null
        this.renderScale = 1
        // The camera's fields at the last latch. Plain arrays of doubles, as
        // the scene's own camera held them, so CPU-side arithmetic on them
        // (a mirrored camera, say) is unchanged.
        this.position = [0, 0, 5]
        this.target = [0, 0, 0]
        this.up = [0, 1, 0]
        this.fov = 60
        this.orthoHeight = 2
        this.near = 0.1
        this.far = 1000
        this.tanHalfFov = Math.tan(degToRad(this.fov) * 0.5)
        this.viewMatrix = mat4.create()
        this._sets = {}
        for (const backend of BACKENDS) {
            this._sets[backend] = {}
            for (const projection of PROJECTIONS) this._sets[backend][projection] = matrixSet()
        }
        this._clip = new Float32Array(4)
        this._scratchView = mat4.create()
        this._scratchGlPerspective = mat4.create()
        this._scratchGlOrthographic = mat4.create()
        /** Whether a frame owner holds the context (hold()). */
        this.held = false
    }

    /**
     * Hold the context for a frame owner: its readers take the view the owner
     * sets, and do not latch it themselves.
     * @returns {ViewContext} this
     */
    hold() {
        this.held = true
        return this
    }

    /**
     * Return the context to its readers, which latch it again.
     * @returns {ViewContext} this
     */
    release() {
        this.held = false
        return this
    }

    /**
     * Take another context's last latch, in place: the camera, the viewport,
     * the camera's fields and every matrix. The tile rectangle is shared, as
     * latch() replaces it rather than changing it.
     * @param {ViewContext} view - A latched view context
     * @returns {ViewContext} this
     */
    copyFrom(view) {
        if (!view || typeof view !== 'object' || Array.isArray(view)) {
            throw new TypeError('ViewContext.copyFrom requires a ViewContext')
        }
        const viewSets = view._sets
        const position = snapshotFiniteVector(view.position, 3)
        const target = snapshotFiniteVector(view.target, 3)
        const up = snapshotFiniteVector(view.up, 3)
        const viewMatrix = snapshotFiniteVector(view.viewMatrix, 16, true)
        if (!viewSets || typeof viewSets !== 'object' || Array.isArray(viewSets) ||
            !position || !target || !up || !viewMatrix) {
            throw new TypeError('ViewContext.copyFrom requires a ViewContext')
        }
        const snappedSets = {}
        for (const backend of BACKENDS) {
            const backendSets = Object.hasOwn(viewSets, backend) ? viewSets[backend] : null
            if (!backendSets || typeof backendSets !== 'object' || Array.isArray(backendSets)) {
                throw new TypeError('ViewContext.copyFrom requires a ViewContext')
            }
            snappedSets[backend] = {}
            for (const projection of PROJECTIONS) {
                const from = Object.hasOwn(backendSets, projection) ? backendSets[projection] : null
                if (!from || typeof from !== 'object' || Array.isArray(from)) {
                    throw new TypeError('ViewContext.copyFrom requires a ViewContext')
                }
                const projectionMat = snapshotFiniteVector(from.projection, 16, true)
                const viewProjectionMat = snapshotFiniteVector(from.viewProjection, 16, true)
                const inverseViewProjectionMat = snapshotFiniteVector(from.inverseViewProjection, 16, true)
                if (!projectionMat || !viewProjectionMat || !inverseViewProjectionMat) {
                    throw new TypeError('ViewContext.copyFrom requires a ViewContext')
                }
                snappedSets[backend][projection] = {
                    projection: projectionMat,
                    viewProjection: viewProjectionMat,
                    inverseViewProjection: inverseViewProjectionMat,
                }
            }
        }
        const { width, height } = view
        if (!validViewportSize(width, height)) {
            throw new TypeError('ViewContext.copyFrom requires a ViewContext')
        }
        this.camera = view.camera
        this.width = width
        this.height = height
        this.aspect = view.aspect
        this.tileRegion = view.tileRegion
        this.tile = view.tile
        this.renderScale = view.renderScale
        copyInto(this.position, position, 3)
        copyInto(this.target, target, 3)
        copyInto(this.up, up, 3)
        this.fov = view.fov
        this.orthoHeight = view.orthoHeight
        this.near = view.near
        this.far = view.far
        this.tanHalfFov = view.tanHalfFov
        copyInto(this.viewMatrix, viewMatrix, 16)
        for (const backend of BACKENDS) {
            for (const projection of PROJECTIONS) {
                const out = this._sets[backend][projection]
                const from = snappedSets[backend][projection]
                copyInto(out.projection, from.projection, 16)
                copyInto(out.viewProjection, from.viewProjection, 16)
                copyInto(out.inverseViewProjection, from.inverseViewProjection, 16)
            }
        }
        return this
    }

    /**
     * Work the view out for one frame.
     * @param {number} width - The width being rendered, in pixels
     * @param {number} height - The height being rendered, in pixels
     * @param {?{offset: number[], fullResolution: number[], renderScale?: number}} [tileRegion=null]
     *   The tile region of a tiled export, or null
     * @param {ProgramCamera} [camera=this.camera] - The camera to view through.
     *   A renderer's scene tree holds the renderer's own camera, so passing it
     *   changes nothing there; a scene renderer used alone passes its tree's.
     * @returns {ViewContext} this
     */
    latch(width, height, tileRegion = null, camera = this.camera) {
        const activeCamera = camera ?? this.camera ?? new ProgramCamera()
        const state = programCameraState(activeCamera)
        const validSize = validViewportSize(width, height)
        const tile = resolveTile(tileRegion, width, height)
        const frameAspect = validSize ? width / height : 1
        const aspect = tile ? tile.fullWidth / tile.fullHeight : frameAspect
        const rawRenderScale = tileRegion && typeof tileRegion === 'object' && !Array.isArray(tileRegion) &&
            Object.hasOwn(tileRegion, 'renderScale')
            ? tileRegion.renderScale
            : undefined
        const renderScale = typeof rawRenderScale === 'number' && Number.isFinite(rawRenderScale) && rawRenderScale > 0
            ? rawRenderScale
            : 1
        const tanHalfFov = Math.tan(degToRad(state.fov) * 0.5)

        // Compute view and projection matrices into scratch buffers before
        // mutating `this` so any validation error leaves the last latch intact.
        lookAtMatrix(this._scratchView, state.pos, state.target, state.up)
        if (tile) {
            tileFrustumMatrix(this._scratchGlPerspective, state.fov, state.near, state.far, tile)
            tileOrthographicMatrix(this._scratchGlOrthographic, state.height, state.near, state.far, tile)
        } else {
            perspectiveMatrix(this._scratchGlPerspective, state.fov, frameAspect, state.near, state.far)
            orthographicMatrix(this._scratchGlOrthographic, state.height, frameAspect, state.near, state.far)
        }

        this.camera = activeCamera
        this.width = validSize ? width : 1
        this.height = validSize ? height : 1
        this.tileRegion = tileRegion
        this.renderScale = renderScale
        this.tile = tile
        this.aspect = aspect
        copyInto(this.position, state.pos, 3)
        copyInto(this.target, state.target, 3)
        copyInto(this.up, state.up, 3)
        this.fov = state.fov
        this.orthoHeight = state.height
        this.near = state.near
        this.far = state.far
        this.tanHalfFov = tanHalfFov

        copyInto(this.viewMatrix, this._scratchView, 16)
        const gl = this._sets.webgl2
        copyInto(gl.perspective.projection, this._scratchGlPerspective, 16)
        copyInto(gl.orthographic.projection, this._scratchGlOrthographic, 16)
        for (const projection of PROJECTIONS) {
            toWebGPUClip(copyInto(this._sets.webgpu[projection].projection, gl[projection].projection, 16))
            for (const backend of BACKENDS) {
                const set = this._sets[backend][projection]
                mat4.multiply(set.viewProjection, set.projection, this.viewMatrix)
                if (!mat4.invert(set.inverseViewProjection, set.viewProjection)) set.inverseViewProjection.fill(0)
            }
        }
        return this
    }

    /**
     * The matrices of the last latch for one backend and projection. The
     * buffers are the context's own and are rewritten by the next latch.
     * @param {'webgl2'|'webgpu'} [backend='webgl2']
     * @param {'perspective'|'orthographic'} [projection='perspective']
     * @returns {{projection: Float32Array, viewProjection: Float32Array, inverseViewProjection: Float32Array}}
     */
    matrices(backend = 'webgl2', projection = 'perspective') {
        const backendSets = typeof backend === 'string' && Object.hasOwn(this._sets, backend) ? this._sets[backend] : null
        const set = backendSets && typeof projection === 'string' && Object.hasOwn(backendSets, projection) ? backendSets[projection] : null
        if (!set) throw new RangeError(`no view matrices for backend '${formatKey(backend)}' and projection '${formatKey(projection)}'`)
        return set
    }

    /**
     * A world point in view space.
     * @param {number[]|Float32Array} out - Receives x, y and z
     * @param {ArrayLike<number>} point - A world point
     * @returns {number[]|Float32Array} out
     */
    worldToView(out, point) {
        const m = this.viewMatrix
        const isArr = Array.isArray(point)
        const x = !isArr || Object.hasOwn(point, 0) ? point[0] : undefined
        const y = !isArr || Object.hasOwn(point, 1) ? point[1] : undefined
        const z = !isArr || Object.hasOwn(point, 2) ? point[2] : undefined
        out[0] = m[0] * x + m[4] * y + m[8] * z + m[12]
        out[1] = m[1] * x + m[5] * y + m[9] * z + m[13]
        out[2] = m[2] * x + m[6] * y + m[10] * z + m[14]
        return out
    }

    /**
     * A view-space point in clip space.
     * @param {number[]|Float32Array} out - Receives x, y, z and w
     * @param {ArrayLike<number>} point - A view-space point
     * @param {{backend?: 'webgl2'|'webgpu', projection?: 'perspective'|'orthographic'}} [options]
     * @returns {number[]|Float32Array} out
     */
    viewToClip(out, point, options = {}) {
        const opts = options && typeof options === 'object' && !Array.isArray(options) ? options : {}
        const rawBackend = Object.hasOwn(opts, 'backend') ? opts.backend : undefined
        const backend = rawBackend === undefined ? 'webgl2' : rawBackend
        const rawProjection = Object.hasOwn(opts, 'projection') ? opts.projection : undefined
        const projection = rawProjection === undefined ? 'perspective' : rawProjection
        const m = this.matrices(backend, projection).projection
        const isArr = Array.isArray(point)
        const x = !isArr || Object.hasOwn(point, 0) ? point[0] : undefined
        const y = !isArr || Object.hasOwn(point, 1) ? point[1] : undefined
        const z = !isArr || Object.hasOwn(point, 2) ? point[2] : undefined
        for (let row = 0; row < 4; row++) {
            out[row] = m[row] * x + m[4 + row] * y + m[8 + row] * z + m[12 + row]
        }
        return out
    }

    /**
     * The world point at a pixel and a depth.
     *
     * The pixel is in the full image's pixels, from its bottom-left corner
     * (Section 5.2 of the camera contract): a pixel's centre is at +0.5. In a
     * tiled frame it is the full image's pixel, and lies in the current tile.
     * The depth is the backend's depth-buffer value in [0, 1], 0 at `near`:
     * GL's window depth, or WebGPU's clip depth.
     * @param {number[]|Float32Array} out - Receives x, y and z
     * @param {number} x - Pixel x
     * @param {number} y - Pixel y
     * @param {number} depth - Depth-buffer value
     * @param {{backend?: 'webgl2'|'webgpu', projection?: 'perspective'|'orthographic'}} [options]
     * @returns {number[]|Float32Array} out
     */
    pixelToWorld(out, x, y, depth, options = {}) {
        const opts = options && typeof options === 'object' && !Array.isArray(options) ? options : {}
        const rawBackend = Object.hasOwn(opts, 'backend') ? opts.backend : undefined
        const backend = rawBackend === undefined ? 'webgl2' : rawBackend
        const rawProjection = Object.hasOwn(opts, 'projection') ? opts.projection : undefined
        const projection = rawProjection === undefined ? 'perspective' : rawProjection
        const m = this.matrices(backend, projection).inverseViewProjection
        const tile = this.tile
        const left = tile ? tile.x : 0
        const bottom = tile ? tile.y : 0
        const width = tile ? tile.width : this.width
        const height = tile ? tile.height : this.height
        if (!validViewportSize(width, height)) {
            out[0] = 0
            out[1] = 0
            out[2] = 0
            return out
        }
        const ndcX = 2 * (x - left) / width - 1
        const imageY = 2 * (y - bottom) / height - 1
        // WebGPU clip Y is negated (toWebGPUClip), and its depth is clip Z.
        const ndcY = backend === 'webgpu' ? -imageY : imageY
        const ndcZ = backend === 'webgpu' ? depth : 2 * depth - 1
        const clip = this._clip
        for (let row = 0; row < 4; row++) {
            clip[row] = m[row] * ndcX + m[4 + row] * ndcY + m[8 + row] * ndcZ + m[12 + row]
        }
        const w = clip[3]
        if (!Number.isFinite(w) || w === 0) {
            out[0] = 0
            out[1] = 0
            out[2] = 0
            return out
        }
        out[0] = clip[0] / w
        out[1] = clip[1] / w
        out[2] = clip[2] / w
        return out
    }

    /**
     * Write the view globals (VIEW_GLOBALS) of the last latch into a global
     * uniform record, in place: arrays it already holds are rewritten, so a
     * frame allocates nothing. Matrices and the position are plain arrays,
     * which every uniform path of both backends takes.
     * @param {object} globals - The pipeline's globalUniforms
     * @param {'webgl2'|'webgpu'} backend - The backend the record is for
     * @returns {object} globals
     */
    writeGlobals(globals, backend) {
        if (!globals || typeof globals !== 'object' || Array.isArray(globals)) {
            throw new TypeError('ViewContext.writeGlobals requires a globals object')
        }
        const set = this.matrices(backend, 'perspective')
        const ensureArray = (key, length) => {
            const existing = Object.hasOwn(globals, key) ? globals[key] : undefined
            if (Array.isArray(existing)) return existing
            const next = new Array(length).fill(0)
            globals[key] = next
            return next
        }
        const viewMatrix = ensureArray('viewMatrix', 16)
        const projectionMatrix = ensureArray('projectionMatrix', 16)
        const inverseViewProjection = ensureArray('inverseViewProjection', 16)
        const viewPosition = ensureArray('viewPosition', 3)
        copyInto(viewMatrix, this.viewMatrix, 16)
        copyInto(projectionMatrix, set.projection, 16)
        copyInto(inverseViewProjection, set.inverseViewProjection, 16)
        copyInto(viewPosition, this.position, 3)
        globals.viewNear = this.near
        globals.viewFar = this.far
        globals.viewTanHalfFov = this.tanHalfFov
        globals.viewOrthoHeight = this.orthoHeight
        return globals
    }
}
