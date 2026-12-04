// shaders/src/scene/camera-contract.js
import { lookAtMatrix, orthographicMatrix, perspectiveMatrix } from './math.js'

/**
 * The camera contract: the conventions every renderer and effect shares, the
 * program camera with its defaults, binding ranges and rules, and the
 * projection matrices for each backend.
 *
 * The world is right-handed: +X is to the right, +Y is up and +Z points toward
 * the viewer of the default camera. Seen from above, the image top is -Z. A
 * volume at unit placement spans [-1, 1] on each axis.
 *
 * Angles are degrees. A positive rotation follows the right-hand rule. An
 * Euler rotation turns about X, then Y, then Z: R = Rz * Ry * Rx.
 *
 * The image is the presented frame: origin at the bottom left, +x to the right
 * and +y up, in [0, 1] across the full output. A tile's offset is measured
 * from the same corner. IMAGE_COORD_GLSL and IMAGE_COORD_WGSL convert a
 * fragment coordinate to it.
 */
export const WORLD = Object.freeze({
    handedness: 'right',
    right: Object.freeze([1, 0, 0]),
    up: Object.freeze([0, 1, 0]),
    towardViewer: Object.freeze([0, 0, 1]),
    topSeenFromAbove: Object.freeze([0, 0, -1]),
    unitVolume: Object.freeze([-1, 1])
})

export const ANGLES = Object.freeze({
    unit: 'degrees',
    positive: 'right-hand',
    eulerOrder: Object.freeze(['x', 'y', 'z'])
})

export const IMAGE = Object.freeze({
    origin: 'bottom-left',
    x: 'right',
    y: 'up',
    range: Object.freeze([0, 1])
})

/**
 * The fragment coordinate to image coordinates, in GLSL.
 *
 * fragCoord is gl_FragCoord.xy, tileOffset the tile's pixel offset from the
 * bottom left of the full output, and fullResolution the full output's size.
 */
export const IMAGE_COORD_GLSL = `vec2 nmImageCoord(vec2 fragCoord, vec2 tileOffset, vec2 fullResolution) {
    return (fragCoord + tileOffset) / fullResolution;
}`

/**
 * The same conversion in WGSL, with fragCoord the @builtin(position).xy.
 *
 * The arithmetic is the GLSL one. A 2D surface holds its bottom row first on
 * WebGPU as on WebGL2, so @builtin(position).y counts rows up from the image
 * bottom, as gl_FragCoord.y does.
 */
export const IMAGE_COORD_WGSL = `fn nmImageCoord(fragCoord: vec2<f32>, tileOffset: vec2<f32>, fullResolution: vec2<f32>) -> vec2<f32> {
    return (fragCoord + tileOffset) / fullResolution;
}`

/**
 * The program camera's fields: type, default and the range a binding selects
 * within. A literal value is checked by validateProgramCamera() alone, so the
 * ranges apply only to what a binding selects.
 */
export const CAMERA_FIELDS = Object.freeze({
    pos: field('vec3', [0, 0, 5], -100, 100),
    target: field('vec3', [0, 0, 0], -100, 100),
    up: field('vec3', [0, 1, 0], -1, 1),
    fov: field('float', 60, 1, 179),
    height: field('float', 2, 0.01, 100),
    near: field('float', 0.1, 0.0001, 10000),
    far: field('float', 1000, 0.0001, 10000)
})

function field(type, value, min, max) {
    return Object.freeze({
        type,
        default: Array.isArray(value) ? Object.freeze(value) : value,
        range: Object.freeze([min, max])
    })
}

/** A fresh copy of the default program camera. */
export function defaultProgramCamera() {
    const camera = {}
    for (const [name, spec] of Object.entries(CAMERA_FIELDS)) {
        camera[name] = spec.type === 'vec3' ? [...spec.default] : spec.default
    }
    return camera
}

/**
 * Check a complete program camera against the rules, and return it.
 *
 * - pos, target and up are three finite numbers, and pos is not target. The
 *   two are compared at float32, the precision lookAtMatrix() builds from.
 * - 0 < fov <= 179 degrees.
 * - height > 0.
 * - 0 < near < far.
 *
 * A parallel up is not an error: the view takes the up of viewUp().
 * @param {object} camera
 * @returns {object} camera
 * @throws {TypeError} for an unknown or missing field, or a value of the wrong type
 * @throws {RangeError} for a value outside its rule
 */
export function validateProgramCamera(camera) {
    if (camera === null || typeof camera !== 'object' || Array.isArray(camera)) {
        throw new TypeError('camera must be an object')
    }
    for (const name of Object.keys(camera)) {
        if (!Object.hasOwn(CAMERA_FIELDS, name)) throw new TypeError(`camera has no field '${name}'`)
    }
    for (const [name, spec] of Object.entries(CAMERA_FIELDS)) {
        const value = camera[name]
        if (spec.type === 'vec3') {
            const valid = value != null && typeof value === 'object' && value.length === 3 &&
                [0, 1, 2].every(i => typeof value[i] === 'number' && Number.isFinite(value[i]))
            if (!valid) throw new TypeError(`camera.${name} must be three finite numbers`)
        } else if (typeof value !== 'number' || !Number.isFinite(value)) {
            throw new TypeError(`camera.${name} must be a finite number`)
        }
    }
    if ([0, 1, 2].every(i => Math.fround(camera.pos[i]) === Math.fround(camera.target[i]))) {
        throw new RangeError('camera.pos must not equal camera.target')
    }
    if (!(camera.fov > 0 && camera.fov <= 179)) {
        throw new RangeError(`camera.fov must be greater than 0 and at most 179 degrees (got ${camera.fov})`)
    }
    if (!(camera.height > 0)) {
        throw new RangeError(`camera.height must be greater than 0 (got ${camera.height})`)
    }
    if (!(camera.near > 0)) {
        throw new RangeError(`camera.near must be greater than 0 (got ${camera.near})`)
    }
    if (!(camera.far > camera.near)) {
        throw new RangeError(`camera.far must be greater than camera.near (got ${camera.far})`)
    }
    return camera
}

/**
 * The program camera a host reads and writes.
 *
 * Each field reads as a copy: a vec3 is a frozen array. A write is validated
 * with the rest of the camera and refused whole, leaving every field as it
 * was. set() writes several fields at once, so that a move of both pos and
 * target is judged on the pair. A write does not change the program text.
 *
 * The camera records the fields a write names, even when the value is the
 * same, so the runtime knows what a host wrote (programCameraWrites()). The
 * runtime's own commits (commitProgramCamera()) are not recorded.
 */
export class ProgramCamera {
    constructor(fields) {
        this._state = defaultProgramCamera()
        Object.defineProperty(this, '_written', { value: new Set(), enumerable: false })
        // Sealed, so that a write to a field the camera does not have fails
        // instead of adding a property nothing reads.
        Object.seal(this)
        if (fields !== undefined) this.set(fields)
    }

    /**
     * Write the given fields together.
     * @param {object} fields - Any of the program camera's fields
     * @returns {ProgramCamera} this
     */
    set(fields) {
        applyCameraFields(this, fields)
        for (const name of Object.keys(fields)) this._written.add(name)
        return this
    }

    /** A plain copy of every field. */
    toJSON() {
        const out = {}
        for (const name of Object.keys(CAMERA_FIELDS)) out[name] = this[name]
        return out
    }
}

// Validate the fields with the rest of the camera and replace its state, or
// throw and leave it as it was.
function applyCameraFields(camera, fields) {
    if (fields === null || typeof fields !== 'object' || Array.isArray(fields)) {
        throw new TypeError('camera fields must be an object')
    }
    const next = { ...camera._state }
    for (const [name, value] of Object.entries(fields)) {
        if (!Object.hasOwn(CAMERA_FIELDS, name)) throw new TypeError(`camera has no field '${name}'`)
        next[name] = CAMERA_FIELDS[name].type === 'vec3' && value != null && typeof value === 'object'
            ? Array.from(value)
            : value
    }
    camera._state = validateProgramCamera(next)
}

/**
 * The runtime's write of a program camera, from its program: the same
 * validation as ProgramCamera.set(), not recorded as a host write.
 * @param {ProgramCamera} camera
 * @param {object} fields - Any of the program camera's fields
 * @returns {ProgramCamera} camera
 */
export function commitProgramCamera(camera, fields) {
    applyCameraFields(camera, fields)
    return camera
}

/**
 * The names of the fields that writes have named since the runtime last
 * cleared them (clearProgramCameraWrites()). The set is the camera's own.
 * @param {ProgramCamera} camera
 * @returns {Set<string>}
 */
export function programCameraWrites(camera) {
    return camera._written
}

/**
 * Forget the recorded writes, once the runtime has taken them.
 * @param {ProgramCamera} camera
 */
export function clearProgramCameraWrites(camera) {
    camera._written.clear()
}

for (const [name, spec] of Object.entries(CAMERA_FIELDS)) {
    Object.defineProperty(ProgramCamera.prototype, name, {
        get() {
            const value = this._state[name]
            return spec.type === 'vec3' ? Object.freeze([...value]) : value
        },
        set(value) {
            this.set({ [name]: value })
        },
        enumerable: true,
        configurable: false
    })
}

/**
 * A program camera's fields as it holds them, without a copy, for the runtime's
 * per-frame reads, which must not allocate. A write replaces this object and
 * never changes it, so a reader takes what it needs and does not keep it.
 * @param {ProgramCamera} camera
 * @returns {{pos: number[], target: number[], up: number[], fov: number,
 *   height: number, near: number, far: number}}
 */
export function programCameraState(camera) {
    return camera._state
}

/**
 * The view matrix of a program camera, written into `out`.
 * @param {Float32Array} out
 * @param {{pos: ArrayLike<number>, target: ArrayLike<number>, up: ArrayLike<number>}} camera
 * @returns {Float32Array} out
 */
export function viewMatrix(out, camera) {
    return lookAtMatrix(out, camera.pos, camera.target, camera.up)
}

/**
 * The projection matrix of a program camera for one backend, written into
 * `out`.
 *
 * Perspective takes the vertical field of view `fov`, and orthographic the
 * vertical extent `height`. In both, the horizontal extent follows the
 * output's aspect, width over height.
 *
 * 'webgl2' is GL clip space. 'webgpu' is the same matrix with clip Y negated
 * and clip Z remapped from [-w, w] to [0, w], the conversion the scene's WGSL
 * vertex stage makes today (gbuffer.js, meshVertexWGSL). These conversions
 * stay inside the runtime: no effect shader makes them.
 * @param {Float32Array} out
 * @param {object} camera - A valid program camera
 * @param {{width: number, height: number}} output - The output's size in pixels
 * @param {{projection?: 'perspective'|'orthographic', backend?: 'webgl2'|'webgpu'}} [options]
 * @returns {Float32Array} out
 */
export function projectionMatrix(out, camera, output, { projection = 'perspective', backend = 'webgl2' } = {}) {
    if (!(output?.width > 0 && output?.height > 0)) {
        throw new RangeError('the output must have a positive width and height')
    }
    const aspect = output.width / output.height
    if (projection === 'perspective') {
        perspectiveMatrix(out, camera.fov, aspect, camera.near, camera.far)
    } else if (projection === 'orthographic') {
        orthographicMatrix(out, camera.height, aspect, camera.near, camera.far)
    } else {
        throw new RangeError(`unknown projection '${projection}'`)
    }
    if (backend === 'webgpu') {
        toWebGPUClip(out)
    } else if (backend !== 'webgl2') {
        throw new RangeError(`unknown backend '${backend}'`)
    }
    return out
}

/**
 * Left-multiply a GL projection by the WebGPU clip conversion, in place:
 * y' = -y, z' = (z + w) / 2.
 * @param {Float32Array} m - A GL projection, or a product that ends in one
 * @returns {Float32Array} m
 */
export function toWebGPUClip(m) {
    for (let column = 0; column < 4; column++) {
        const i = column * 4
        m[i + 1] = -m[i + 1]
        m[i + 2] = (m[i + 2] + m[i + 3]) * 0.5
    }
    return m
}
