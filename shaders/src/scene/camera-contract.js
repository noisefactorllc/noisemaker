// shaders/src/scene/camera-contract.js
import { lookAtMatrix, orthographicMatrix, perspectiveMatrix } from './math.js'
import { ownOption } from './node.js'

const TYPED_ARRAY_PROTO = Object.getPrototypeOf(Uint8Array.prototype)
const TYPED_ARRAY_TAG = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, Symbol.toStringTag).get
const TYPED_ARRAY_LENGTH = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'length').get
const TYPED_ARRAY_AT = TYPED_ARRAY_PROTO.at
const SET_ADD = Set.prototype.add
const SET_CLEAR = Set.prototype.clear
const PROP_IS_ENUM = Object.prototype.propertyIsEnumerable

function appendOwnArrayItem(array, value) {
    Object.defineProperty(array, array.length, {
        __proto__: null,
        value,
        writable: true,
        enumerable: true,
        configurable: true,
    })
}

function defineOwnIndex(array, index, value) {
    Object.defineProperty(array, index, {
        __proto__: null,
        value,
        writable: true,
        enumerable: true,
        configurable: true,
    })
}

function joinOwnStrings(items, sep) {
    let out = ''
    for (let i = 0; i < items.length; i++) {
        if (i > 0) out += sep
        out += items[i]
    }
    return out
}

function liveNumericTypedArrayLength(value) {
    if (!ArrayBuffer.isView(value)) return -1
    const tag = TYPED_ARRAY_TAG.call(value)
    if (tag === undefined || tag === 'BigInt64Array' || tag === 'BigUint64Array') return -1
    try {
        const len = TYPED_ARRAY_LENGTH.call(value)
        if (len > 0) TYPED_ARRAY_AT.call(value, 0)
        return len
    } catch {
        return -1
    }
}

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
        appendOwnArrayItem(snippets, VERTEX_CLIP_FROM_GL_GLSL)
    }
    if (/\bnmImageToClip\s*\(/.test(scanned) && !/\bvec4\s+nmImageToClip\s*\(/.test(scanned)) {
        appendOwnArrayItem(snippets, VERTEX_IMAGE_TO_CLIP_GLSL)
    }
    if (snippets.length === 0) return source

    const snippetBlock = joinOwnStrings(snippets, '\n')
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
                defineOwnIndex(lines, insertAt, `${line.slice(0, end)}\n${snippetBlock}\n${line.slice(end)}`)
                return joinOwnStrings(lines, '')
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
            defineOwnIndex(lines, insertAt, `${line.slice(0, closedAt)}\n${snippetBlock}\n${line.slice(closedAt)}`)
            return joinOwnStrings(lines, '')
        }
        break
    }
    const inserted = insertAt >= lines.length ? `\n${snippetBlock}` : `${snippetBlock}\n`
    let out = ''
    for (let i = 0; i < lines.length; i++) {
        if (i === insertAt) out += inserted
        out += lines[i]
    }
    if (insertAt >= lines.length) out += inserted
    return out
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
        appendOwnArrayItem(snippets, VERTEX_CLIP_FROM_GL_WGSL)
    }
    if (/\bnmImageToClip\s*\(/.test(scanned) && !/\bfn\s+nmImageToClip\s*\(/.test(scanned)) {
        appendOwnArrayItem(snippets, VERTEX_IMAGE_TO_CLIP_WGSL)
    }
    if (snippets.length === 0) return source
    return `${source}\n\n${joinOwnStrings(snippets, '\n')}\n`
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

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value)
}

function readOwnVec3(value, requireFinite = false) {
    if (Array.isArray(value)) {
        if (value.length !== 3) return null
        const out = [0, 0, 0]
        for (let i = 0; i < 3; i++) {
            if (!Object.hasOwn(value, i)) return null
            const elem = value[i]
            if (requireFinite && (typeof elem !== 'number' || !Number.isFinite(elem))) return null
            out[i] = elem
        }
        return out
    }
    if (liveNumericTypedArrayLength(value) !== 3) return null
    const out = [
        TYPED_ARRAY_AT.call(value, 0),
        TYPED_ARRAY_AT.call(value, 1),
        TYPED_ARRAY_AT.call(value, 2)
    ]
    if (requireFinite && (!Number.isFinite(out[0]) || !Number.isFinite(out[1]) || !Number.isFinite(out[2]))) {
        return null
    }
    return out
}

function hasOwnVec3Shape(value) {
    if (Array.isArray(value)) {
        return value.length === 3 && Object.hasOwn(value, 0) && Object.hasOwn(value, 1) && Object.hasOwn(value, 2)
    }
    return liveNumericTypedArrayLength(value) === 3
}

export function cameraPointsCoincide(pos, target) {
    if (!hasOwnVec3Shape(pos) || !hasOwnVec3Shape(target)) {
        throw new TypeError('cameraPointsCoincide requires two 3-element vectors')
    }
    const isPosArr = Array.isArray(pos)
    const isTargetArr = Array.isArray(target)
    for (let i = 0; i < 3; i++) {
        let pVal
        if (isPosArr) {
            if (!Object.hasOwn(pos, i)) {
                throw new TypeError('cameraPointsCoincide requires two 3-element vectors')
            }
            pVal = pos[i]
        } else {
            pVal = TYPED_ARRAY_AT.call(pos, i)
        }
        let tVal
        if (isTargetArr) {
            if (!Object.hasOwn(target, i)) {
                throw new TypeError('cameraPointsCoincide requires two 3-element vectors')
            }
            tVal = target[i]
        } else {
            tVal = TYPED_ARRAY_AT.call(target, i)
        }
        if (Math.fround(pVal) !== Math.fround(tVal)) return false
    }
    return true
}

/** A fresh copy of the default program camera. */
export function defaultProgramCamera() {
    const camera = {}
    const names = Object.keys(CAMERA_FIELDS)
    for (let i = 0; i < names.length; i++) {
        const name = names[i]
        const spec = CAMERA_FIELDS[name]
        camera[name] = spec.type === 'vec3'
            ? [spec.default[0], spec.default[1], spec.default[2]]
            : spec.default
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
    if (!isRecord(camera)) {
        throw new TypeError('camera must be an object')
    }
    const cameraKeys = Object.keys(camera)
    for (let i = 0; i < cameraKeys.length; i++) {
        const name = cameraKeys[i]
        if (!Object.hasOwn(CAMERA_FIELDS, name)) throw new TypeError(`camera has no field '${name}'`)
    }
    const snap = Object.create(null)
    const fieldNames = Object.keys(CAMERA_FIELDS)
    for (let i = 0; i < fieldNames.length; i++) {
        const name = fieldNames[i]
        const spec = CAMERA_FIELDS[name]
        const value = Object.hasOwn(camera, name) ? camera[name] : undefined
        if (spec.type === 'vec3') {
            const vec = readOwnVec3(value, true)
            if (!vec) {
                throw new TypeError(`camera.${name} must be three finite numbers`)
            }
            if (!Number.isFinite(Math.fround(vec[0])) ||
                !Number.isFinite(Math.fround(vec[1])) ||
                !Number.isFinite(Math.fround(vec[2]))) {
                throw new RangeError(`camera.${name} must fit the float32 view matrix`)
            }
            snap[name] = vec
        } else if (typeof value !== 'number' || !Number.isFinite(value)) {
            throw new TypeError(`camera.${name} must be a finite number`)
        } else {
            snap[name] = value
        }
    }
    if (cameraPointsCoincide(snap.pos, snap.target)) {
        throw new RangeError('camera.pos must not equal camera.target')
    }
    if (!(snap.fov > 0 && snap.fov <= 179)) {
        throw new RangeError(`camera.fov must be greater than 0 and at most 179 degrees (got ${snap.fov})`)
    }
    if (!(snap.height > 0)) {
        throw new RangeError(`camera.height must be greater than 0 (got ${snap.height})`)
    }
    if (!(snap.near > 0)) {
        throw new RangeError(`camera.near must be greater than 0 (got ${snap.near})`)
    }
    if (!(snap.far > snap.near)) {
        throw new RangeError(`camera.far must be greater than camera.near (got ${snap.far})`)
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
        Object.defineProperty(this, '_written', { __proto__: null, value: new Set(), enumerable: false })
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
        const state = readCameraState(this, true)
        const written = state && cameraWriteSet(this)
        if (!written) {
            throw new TypeError('ProgramCamera.set requires a ProgramCamera instance')
        }
        const applied = applyCameraFields(this, state, fields)
        for (let i = 0; i < applied.length; i++) SET_ADD.call(written, applied[i])
        return this
    }

    /** A plain copy of every field. */
    toJSON() {
        const out = {}
        const fieldNames = Object.keys(CAMERA_FIELDS)
        for (let i = 0; i < fieldNames.length; i++) {
            const name = fieldNames[i]
            defineOwnIndex(out, name, this[name])
        }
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
function applyCameraFields(camera, state, fields) {
    if (!isRecord(fields)) {
        throw new TypeError('camera fields must be an object')
    }
    const next = { ...state }
    const applied = []
    const fieldNames = Object.keys(fields)
    for (let i = 0; i < fieldNames.length; i++) {
        const name = fieldNames[i]
        if (!PROP_IS_ENUM.call(fields, name)) continue
        if (!Object.hasOwn(CAMERA_FIELDS, name)) throw new TypeError(`camera has no field '${name}'`)
        const value = fields[name]
        next[name] = CAMERA_FIELDS[name].type === 'vec3'
            ? (readOwnVec3(value) ?? null)
            : value
        appendOwnArrayItem(applied, name)
    }
    camera._state = validateProgramCamera(next)
    return applied
}

const setSize = Object.getOwnPropertyDescriptor(Set.prototype, 'size').get

function cameraWriteSet(camera) {
    if (!isRecord(camera) || !Object.hasOwn(camera, '_written')) return null
    const written = camera._written
    try {
        setSize.call(written)
        return written
    } catch {
        return null
    }
}

function readCameraState(camera, requireInstance = false) {
    if (!isRecord(camera)) return null
    if (requireInstance && !(camera instanceof ProgramCamera)) return null
    if (!Object.hasOwn(camera, '_state')) return null
    const state = camera._state
    return isRecord(state) ? state : null
}

function readCameraField(camera, state, name) {
    if (state !== null) return state[name]
    return Object.hasOwn(camera, name) ? camera[name] : undefined
}

function isNumericMatrix16(value) {
    if (Array.isArray(value)) {
        const len = value.length
        return Number.isSafeInteger(len) && len >= 16 && len <= 0xffffffff
    }
    return liveNumericTypedArrayLength(value) >= 16
}

/**
 * The runtime's write of a program camera, from its program: the same
 * validation as ProgramCamera.set(), not recorded as a host write.
 * @param {ProgramCamera} camera
 * @param {object} fields - Any of the program camera's fields
 * @returns {ProgramCamera} camera
 */
export function commitProgramCamera(camera, fields) {
    const state = readCameraState(camera)
    if (!state) {
        throw new TypeError('commitProgramCamera requires a ProgramCamera instance')
    }
    applyCameraFields(camera, state, fields)
    return camera
}

/**
 * The names of the fields that writes have named since the runtime last
 * cleared them (clearProgramCameraWrites()). The set is the camera's own.
 * @param {ProgramCamera} camera
 * @returns {Set<string>}
 */
export function programCameraWrites(camera) {
    const written = cameraWriteSet(camera)
    if (!written) {
        throw new TypeError('programCameraWrites requires a ProgramCamera instance')
    }
    return written
}

/**
 * Forget the recorded writes, once the runtime has taken them.
 * @param {ProgramCamera} camera
 */
export function clearProgramCameraWrites(camera) {
    const written = cameraWriteSet(camera)
    if (!written) {
        throw new TypeError('clearProgramCameraWrites requires a ProgramCamera instance')
    }
    SET_CLEAR.call(written)
}

const CAMERA_FIELD_NAMES = Object.keys(CAMERA_FIELDS)
for (let i = 0; i < CAMERA_FIELD_NAMES.length; i++) {
    const name = CAMERA_FIELD_NAMES[i]
    const spec = CAMERA_FIELDS[name]
    Object.defineProperty(ProgramCamera.prototype, name, {
        __proto__: null,
        get() {
            const value = this._state[name]
            return spec.type === 'vec3' ? Object.freeze([value[0], value[1], value[2]]) : value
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
    const state = readCameraState(camera)
    if (!state) {
        throw new TypeError('programCameraState requires a ProgramCamera instance')
    }
    return state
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
    if (!isRecord(camera)) {
        throw new TypeError('viewMatrix requires a camera object')
    }
    const state = readCameraState(camera, true)
    return lookAtMatrix(
        out,
        readCameraField(camera, state, 'pos'),
        readCameraField(camera, state, 'target'),
        readCameraField(camera, state, 'up')
    )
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
    if (!isRecord(camera)) {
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
    const state = readCameraState(camera, true)
    if (projection === 'perspective') {
        perspectiveMatrix(
            out,
            readCameraField(camera, state, 'fov'),
            aspect,
            readCameraField(camera, state, 'near'),
            readCameraField(camera, state, 'far')
        )
    } else {
        orthographicMatrix(
            out,
            readCameraField(camera, state, 'height'),
            aspect,
            readCameraField(camera, state, 'near'),
            readCameraField(camera, state, 'far')
        )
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
    const ny = [0, 0, 0, 0]
    const nz = [0, 0, 0, 0]
    const isArr = Array.isArray(m)
    if (isArr) {
        for (let i = 0; i < 16; i++) {
            if (!Object.hasOwn(m, i)) {
                throw new TypeError('toWebGPUClip requires a 16-element matrix')
            }
        }
        for (let column = 0; column < 4; column++) {
            const i = column * 4
            if (!Object.hasOwn(m, i) || !Object.hasOwn(m, i + 1)) {
                throw new TypeError('toWebGPUClip requires a 16-element matrix')
            }
            const y = m[i + 1]
            if (!Object.hasOwn(m, i + 2)) {
                throw new TypeError('toWebGPUClip requires a 16-element matrix')
            }
            const z = m[i + 2]
            if (!Object.hasOwn(m, i + 3)) {
                throw new TypeError('toWebGPUClip requires a 16-element matrix')
            }
            const w = m[i + 3]
            ny[column] = -y
            const sum = z + w
            nz[column] = Number.isFinite(sum) ? sum * 0.5 : z * 0.5 + w * 0.5
        }
        for (let column = 0; column < 4; column++) {
            const i = column * 4
            if (!Object.hasOwn(m, i + 1) || !Object.hasOwn(m, i + 2)) {
                throw new TypeError('toWebGPUClip requires a 16-element matrix')
            }
        }
    } else {
        for (let column = 0; column < 4; column++) {
            const i = column * 4
            const y = TYPED_ARRAY_AT.call(m, i + 1)
            const z = TYPED_ARRAY_AT.call(m, i + 2)
            const w = TYPED_ARRAY_AT.call(m, i + 3)
            ny[column] = -y
            const sum = z + w
            nz[column] = Number.isFinite(sum) ? sum * 0.5 : z * 0.5 + w * 0.5
        }
    }
    for (let column = 0; column < 4; column++) {
        const i = column * 4
        if (isArr && !Object.hasOwn(m, i + 1)) {
            throw new TypeError('toWebGPUClip requires a 16-element matrix')
        }
        m[i + 1] = ny[column]
        if (isArr && !Object.hasOwn(m, i + 2)) {
            throw new TypeError('toWebGPUClip requires a 16-element matrix')
        }
        m[i + 2] = nz[column]
    }
    return m
}
