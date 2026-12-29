// shaders/src/scene/camera-contract.js
import { lookAtMatrix, orthographicMatrix, perspectiveMatrix } from './math.js'
import { ownOption } from './node.js'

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

const VERTEX_CLIP_FROM_GL_GLSL = `vec4 nmClipFromGL(vec4 glClip) {
    return glClip;
}`

const VERTEX_IMAGE_TO_CLIP_GLSL = `vec4 nmImageToClip(vec2 imageCoord) {
    return vec4(imageCoord * 2.0 - 1.0, 0.0, 1.0);
}`

const VERTEX_CLIP_FROM_GL_WGSL = `fn nmClipFromGL(glClip: vec4<f32>) -> vec4<f32> {
    return vec4<f32>(glClip.x, -glClip.y, (glClip.z + glClip.w) * 0.5, glClip.w);
}`

const VERTEX_IMAGE_TO_CLIP_WGSL = `fn nmImageToClip(imageCoord: vec2<f32>) -> vec4<f32> {
    let ndc = imageCoord * 2.0 - vec2<f32>(1.0, 1.0);
    return vec4<f32>(ndc.x, -ndc.y, 0.0, 1.0);
}`

/**
 * Vertex-stage clip conversions in GLSL, paired with VERTEX_CLIP_WGSL.
 *
 * nmClipFromGL() leaves a GL clip position unchanged on WebGL2 and applies the
 * WebGPU Y flip and Z remap ([-w, w] to [0, w]) on WebGPU, matching
 * toWebGPUClip(). nmImageToClip() maps an image-space position in [0, 1]^2
 * (bottom-left origin, +y up) to a 2D target clip position with depth 0.
 *
 * Both backends inject these helpers into custom vertex shaders that call them,
 * so no effect vertex shader carries a backend-specific Y flip.
 */
export const VERTEX_CLIP_GLSL = `${VERTEX_CLIP_FROM_GL_GLSL}\n${VERTEX_IMAGE_TO_CLIP_GLSL}`

/**
 * The same vertex-stage clip conversions in WGSL.
 */
export const VERTEX_CLIP_WGSL = `${VERTEX_CLIP_FROM_GL_WGSL}\n${VERTEX_IMAGE_TO_CLIP_WGSL}`

const GLSL_HEADER_DIRECTIVE_RE = /^(?:#[ \t]*(?:version|extension|define)(?:\b|$)|precision\s+)/
const GLSL_DEFINE_RE = /^#[ \t]*define(?:\b|$)/

/**
 * Lexically strip line (`//`) and block comments (`/* ... *\/`) while
 * preserving line breaks and replacing comment spans with spaces so adjacent
 * tokens never fuse. When `nestedBlockComments` is true (WGSL), nested
 * `/* ... /* ... *\/ ... *\/` depth is tracked.
 * @param {string} source
 * @param {{nestedBlockComments?: boolean}} [options]
 * @returns {string}
 */
function stripCommentsForScan(source, { nestedBlockComments = false } = {}) {
    let out = ''
    let i = 0
    let blockDepth = 0
    while (i < source.length) {
        const ch = source[i]
        const next = source[i + 1]
        if (blockDepth > 0) {
            if (nestedBlockComments && ch === '/' && next === '*') {
                blockDepth++
                out += '  '
                i += 2
            } else if (ch === '*' && next === '/') {
                blockDepth--
                out += '  '
                i += 2
            } else if (ch === '\n' || ch === '\r') {
                out += ch
                i++
            } else {
                out += ' '
                i++
            }
            continue
        }
        if (ch === '/' && next === '/') {
            out += '  '
            i += 2
            while (i < source.length && source[i] !== '\n' && source[i] !== '\r') {
                out += ' '
                i++
            }
            continue
        }
        if (ch === '/' && next === '*') {
            blockDepth = 1
            out += '  '
            i += 2
            continue
        }
        out += ch
        i++
    }
    return out
}

/**
 * Scan one GLSL physical line for non-comment active text and track whether a
 * block comment remains open at end-of-line. Also reports the offset right
 * after the closing `*\/` when a line entered inside a block comment exits it.
 * @param {string} line
 * @param {boolean} startInBlockComment
 * @returns {{active: string, inBlockComment: boolean, closedAt: number}}
 */
function scanGlslHeaderLine(line, startInBlockComment) {
    let active = ''
    let inBlockComment = startInBlockComment
    let closedAt = -1
    let i = 0
    while (i < line.length) {
        const ch = line[i]
        const next = line[i + 1]
        if (inBlockComment) {
            if (ch === '*' && next === '/') {
                inBlockComment = false
                if (startInBlockComment && closedAt === -1) closedAt = i + 2
                active += ' '
                i += 2
            } else {
                i++
            }
            continue
        }
        if (ch === '/' && next === '/') {
            break
        }
        if (ch === '/' && next === '*') {
            inBlockComment = true
            active += ' '
            i += 2
            continue
        }
        active += ch
        i++
    }
    return { active, inBlockComment, closedAt }
}

/**
 * Inject missing nmClipFromGL() / nmImageToClip() helpers into a GLSL vertex
 * shader that calls them. Inserts after leading #version, #extension, #define,
 * precision directives and header comments.
 * @param {string} source
 * @returns {string}
 */
export function injectVertexClipGLSL(source) {
    if (typeof source !== 'string' || !source) return source
    const scanned = stripCommentsForScan(source, { nestedBlockComments: false })
    const snippets = []
    if (/\bnmClipFromGL\s*\(/.test(scanned) && !/\bvec4\s+nmClipFromGL\s*\(/.test(scanned)) {
        snippets.push(VERTEX_CLIP_FROM_GL_GLSL)
    }
    if (/\bnmImageToClip\s*\(/.test(scanned) && !/\bvec4\s+nmImageToClip\s*\(/.test(scanned)) {
        snippets.push(VERTEX_IMAGE_TO_CLIP_GLSL)
    }
    if (snippets.length === 0) return source

    const snippetBlock = snippets.join('\n')
    // Keep separators in the odd slots so insertion preserves the original line endings.
    const lineBreak = /(\r\n?|\n)/
    const lines = source.split(lineBreak)
    let insertAt = 0
    let inBlockComment = false
    while (insertAt < lines.length) {
        const line = lines[insertAt]
        const { active, inBlockComment: nextInBlockComment, closedAt } = scanGlslHeaderLine(line, inBlockComment)
        const trimmedActive = active.trim()
        if (trimmedActive === '') {
            inBlockComment = nextInBlockComment
            insertAt += 2
            continue
        }
        if (/^precision\s+/.test(trimmedActive) && /;\s*\S/.test(trimmedActive)) {
            // The comment mask preserves offsets, including semicolons inside comments.
            const masked = scanned.split(lineBreak)[insertAt]
            const end = masked.match(/^(?:\s*precision\s+[^;]+;)+/)?.[0].length
            if (end && masked.slice(end).trim()) {
                lines[insertAt] = `${line.slice(0, end)}\n${snippetBlock}\n${line.slice(end)}`
                return lines.join('')
            }
        }
        if (GLSL_HEADER_DIRECTIVE_RE.test(trimmedActive)) {
            inBlockComment = nextInBlockComment
            const isDefine = GLSL_DEFINE_RE.test(trimmedActive)
            insertAt += 2
            if (isDefine && !inBlockComment) {
                let continued = line.trimEnd().endsWith('\\')
                while (continued && insertAt < lines.length) {
                    const contLine = lines[insertAt]
                    inBlockComment = scanGlslHeaderLine(contLine, inBlockComment).inBlockComment
                    continued = !inBlockComment && contLine.trimEnd().endsWith('\\')
                    insertAt += 2
                }
            }
            continue
        }
        if (inBlockComment && closedAt >= 0) {
            lines[insertAt] = `${line.slice(0, closedAt)}\n${snippetBlock}\n${line.slice(closedAt)}`
            return lines.join('')
        }
        break
    }
    lines.splice(insertAt, 0, insertAt >= lines.length ? `\n${snippetBlock}` : `${snippetBlock}\n`)
    return lines.join('')
}

/**
 * Append missing nmClipFromGL() / nmImageToClip() helpers to a WGSL shader
 * module that calls them. Appending preserves all original WGSL line numbers.
 * @param {string} source
 * @returns {string}
 */
export function injectVertexClipWGSL(source) {
    if (typeof source !== 'string' || !source) return source
    const scanned = stripCommentsForScan(source, { nestedBlockComments: true })
    const snippets = []
    if (/\bnmClipFromGL\s*\(/.test(scanned) && !/\bfn\s+nmClipFromGL\s*\(/.test(scanned)) {
        snippets.push(VERTEX_CLIP_FROM_GL_WGSL)
    }
    if (/\bnmImageToClip\s*\(/.test(scanned) && !/\bfn\s+nmImageToClip\s*\(/.test(scanned)) {
        snippets.push(VERTEX_IMAGE_TO_CLIP_WGSL)
    }
    if (snippets.length === 0) return source
    return `${source}\n\n${snippets.join('\n')}\n`
}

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

function isOwnVec3(value) {
    if (Array.isArray(value)) {
        return value.length === 3 &&
            Object.hasOwn(value, 0) && Object.hasOwn(value, 1) && Object.hasOwn(value, 2)
    }
    if (ArrayBuffer.isView(value)) {
        return !(value instanceof DataView) &&
            !(value instanceof BigInt64Array) &&
            !(value instanceof BigUint64Array) &&
            value.length === 3
    }
    return false
}

export function cameraPointsCoincide(pos, target) {
    if (!isOwnVec3(pos) || !isOwnVec3(target)) {
        throw new TypeError('cameraPointsCoincide requires two 3-element vectors')
    }
    return [0, 1, 2].every(i => Math.fround(pos[i]) === Math.fround(target[i]))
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
        const value = Object.hasOwn(camera, name) ? camera[name] : undefined
        if (spec.type === 'vec3') {
            const valid = isOwnVec3(value) &&
                [0, 1, 2].every(i => typeof value[i] === 'number' && Number.isFinite(value[i]))
            if (!valid) throw new TypeError(`camera.${name} must be three finite numbers`)
            if (![0, 1, 2].every(i => Number.isFinite(Math.fround(value[i])))) {
                throw new RangeError(`camera.${name} must fit the float32 view matrix`)
            }
        } else if (typeof value !== 'number' || !Number.isFinite(value)) {
            throw new TypeError(`camera.${name} must be a finite number`)
        }
    }
    if (cameraPointsCoincide(camera.pos, camera.target)) {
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
        if (!isRealProgramCamera(this) || !Object.hasOwn(this, '_written') || !(this._written instanceof Set)) {
            throw new TypeError('ProgramCamera.set requires a ProgramCamera instance')
        }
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

function formatDiagnosticValue(value) {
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

// Validate the fields with the rest of the camera and replace its state, or
// throw and leave it as it was.
function applyCameraFields(camera, fields) {
    if (fields === null || typeof fields !== 'object' || Array.isArray(fields)) {
        throw new TypeError('camera fields must be an object')
    }
    const next = { ...camera._state }
    for (const [name, value] of Object.entries(fields)) {
        if (!Object.hasOwn(CAMERA_FIELDS, name)) throw new TypeError(`camera has no field '${name}'`)
        next[name] = CAMERA_FIELDS[name].type === 'vec3' && isOwnVec3(value)
            ? [value[0], value[1], value[2]]
            : value
    }
    camera._state = validateProgramCamera(next)
}

function isRealProgramCamera(camera) {
    return camera instanceof ProgramCamera &&
        Object.hasOwn(camera, '_state') &&
        camera._state !== null &&
        typeof camera._state === 'object' &&
        !Array.isArray(camera._state)
}

function cameraField(camera, name) {
    if (isRealProgramCamera(camera)) return camera._state[name]
    return Object.hasOwn(camera, name) ? camera[name] : undefined
}

function isNumericMatrix16(value) {
    if (Array.isArray(value)) return value.length >= 16
    return ArrayBuffer.isView(value) &&
        !(value instanceof DataView) &&
        !(value instanceof BigInt64Array) &&
        !(value instanceof BigUint64Array) &&
        value.length >= 16
}

/**
 * The runtime's write of a program camera, from its program: the same
 * validation as ProgramCamera.set(), not recorded as a host write.
 * @param {ProgramCamera} camera
 * @param {object} fields - Any of the program camera's fields
 * @returns {ProgramCamera} camera
 */
export function commitProgramCamera(camera, fields) {
    if (!camera || typeof camera !== 'object' || Array.isArray(camera) ||
        !Object.hasOwn(camera, '_state') ||
        !camera._state || typeof camera._state !== 'object' || Array.isArray(camera._state)) {
        throw new TypeError('commitProgramCamera requires a ProgramCamera instance')
    }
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
    if (!camera || typeof camera !== 'object' || Array.isArray(camera) || !Object.hasOwn(camera, '_written') || !(camera._written instanceof Set)) {
        throw new TypeError('programCameraWrites requires a ProgramCamera instance')
    }
    return camera._written
}

/**
 * Forget the recorded writes, once the runtime has taken them.
 * @param {ProgramCamera} camera
 */
export function clearProgramCameraWrites(camera) {
    if (!camera || typeof camera !== 'object' || Array.isArray(camera) || !Object.hasOwn(camera, '_written') || !(camera._written instanceof Set)) {
        throw new TypeError('clearProgramCameraWrites requires a ProgramCamera instance')
    }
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
    if (!camera || typeof camera !== 'object' || Array.isArray(camera) ||
        !Object.hasOwn(camera, '_state') ||
        !camera._state || typeof camera._state !== 'object' || Array.isArray(camera._state)) {
        throw new TypeError('programCameraState requires a ProgramCamera instance')
    }
    return camera._state
}

/**
 * The view matrix of a program camera, written into `out`.
 * @param {Float32Array} out
 * @param {{pos: ArrayLike<number>, target: ArrayLike<number>, up: ArrayLike<number>}} camera
 * @returns {Float32Array} out
 */
export function viewMatrix(out, camera) {
    if (!isNumericMatrix16(out)) {
        throw new TypeError('viewMatrix requires a 16-element output matrix')
    }
    if (!camera || typeof camera !== 'object' || Array.isArray(camera)) {
        throw new TypeError('viewMatrix requires a camera object')
    }
    return lookAtMatrix(out, cameraField(camera, 'pos'), cameraField(camera, 'target'), cameraField(camera, 'up'))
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
export function projectionMatrix(out, camera, output, options = {}) {
    if (!isNumericMatrix16(out)) {
        throw new TypeError('projectionMatrix requires a 16-element output matrix')
    }
    if (!camera || typeof camera !== 'object' || Array.isArray(camera)) {
        throw new TypeError('projectionMatrix requires a camera object')
    }
    const projection = ownOption(options, 'projection', 'perspective')
    const backend = ownOption(options, 'backend', 'webgl2')
    const width = ownOption(output, 'width')
    const height = ownOption(output, 'height')
    if (!(typeof width === 'number' && Number.isFinite(width) && typeof height === 'number' && Number.isFinite(height) && width > 0 && height > 0)) {
        throw new RangeError('the output must have a positive width and height')
    }
    if (projection !== 'perspective' && projection !== 'orthographic') {
        throw new RangeError(`unknown projection '${formatDiagnosticValue(projection)}'`)
    }
    if (backend !== 'webgl2' && backend !== 'webgpu') {
        throw new RangeError(`unknown backend '${formatDiagnosticValue(backend)}'`)
    }
    const aspect = width / height
    if (projection === 'perspective') {
        perspectiveMatrix(out, cameraField(camera, 'fov'), aspect, cameraField(camera, 'near'), cameraField(camera, 'far'))
    } else {
        orthographicMatrix(out, cameraField(camera, 'height'), aspect, cameraField(camera, 'near'), cameraField(camera, 'far'))
    }
    if (backend === 'webgpu') {
        toWebGPUClip(out)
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
    if (!isNumericMatrix16(m)) {
        throw new TypeError('toWebGPUClip requires a 16-element matrix')
    }
    if (Array.isArray(m)) {
        for (let i = 0; i < 16; i++) {
            if (!Object.hasOwn(m, i)) {
                throw new TypeError('toWebGPUClip requires a 16-element matrix')
            }
        }
    }
    for (let column = 0; column < 4; column++) {
        const i = column * 4
        m[i + 1] = -m[i + 1]
        const sum = m[i + 2] + m[i + 3]
        m[i + 2] = Number.isFinite(sum) ? sum * 0.5 : m[i + 2] * 0.5 + m[i + 3] * 0.5
    }
    return m
}
