/**
 * WebGPU Backend Implementation
 *
 * Implements the Noisemaker Rendering Pipeline specification for WebGPU.
 * Handles render and compute passes, texture management, and uniform buffers.
 *
 * [MODIFIED 2024-01-XX] Added GPGPU fallback and entry point detection
 */

import { Backend } from '../backend.js'
import { isGLSLSource } from '../preflight.js'
import { FrameExportQueue } from '../frame-export.js'
import {
    DEFAULT_FRAGMENT_ENTRY_POINT,
    DEFAULT_VERTEX_ENTRY_POINT,
    DEFAULT_VERTEX_SHADER_WGSL
} from '../default-shaders.js'
import { injectVertexClipWGSL } from '../../scene/camera-contract.js'
import { numericViewLength } from '../../scene/linalg.js'
import { isFloat32View } from '../../scene/math.js'
import { WebGPUFrameExportAdapter } from './webgpu-frame-export.js'
import { packPointHalves, parseCanonicalStepKey } from '../point-resource.js'
import { DISPLAY_P3, SRGB, configureWebGPUCanvas, gamutQuery, refuseScreenOutput } from '../color-output.js'
import { DISPLAY_P3_WGSL, MEDIA_DISPLAY_P3_WGSL, decodesInDisplayP3, decodePhotoRgba8, isCanvasSource, rgba8UploadBytes } from '../display-p3-conversion.js'
import {
    DIAGNOSTIC_CODES,
    DiagnosticCollector,
    ShaderDiagnostic,
    parseWebGPUCompilationMessages,
    toDiagnostic,
    validateDefineEntry
} from './diagnostics.js'

const MAX_SINGLE_UNIFORM_ARRAY_BYTES = 1024 * 1024
const MAX_SAFE_ARRAY_LENGTH = 0xffffffff
const MAP_FOR_EACH = Map.prototype.forEach
const MAP_SET = Map.prototype.set
const SET_FOR_EACH = Set.prototype.forEach
const SET_ADD = Set.prototype.add

const TYPED_ARRAY_PROTO = Object.getPrototypeOf(Uint8Array.prototype)
const TYPED_ARRAY_BUFFER = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'buffer').get
const TYPED_ARRAY_BYTE_OFFSET = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'byteOffset').get
const TYPED_ARRAY_AT = TYPED_ARRAY_PROTO.at

function isPlainRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function safeArrayLength(array) {
    if (!Array.isArray(array)) return 0
    const len = array.length
    return Number.isSafeInteger(len) && len >= 0 && len <= MAX_SAFE_ARRAY_LENGTH ? len : 0
}

function appendOwnArrayItem(target, value) {
    Object.defineProperty(target, target.length, {
        __proto__: null,
        value,
        enumerable: true,
        writable: true,
        configurable: true
    })
}

function* ownItems(items) {
    if (!Array.isArray(items)) {
        yield* items
        return
    }
    const length = safeArrayLength(items)
    for (let i = 0; i < length; i++) {
        if (Object.hasOwn(items, i)) yield items[i]
    }
}

function removeOwnItem(items, index) {
    const length = safeArrayLength(items)
    for (let i = index + 1; i < length; i++) {
        if (Object.hasOwn(items, i)) {
            Object.defineProperty(items, i - 1, {
                __proto__: null,
                value: items[i], writable: true, enumerable: true, configurable: true
            })
        } else delete items[i - 1]
    }
    items.length = length - 1
}

function drainOwnItems(items) {
    const drained = []
    forEachOwnItem(items, item => appendOwnArrayItem(drained, item))
    if (items) items.length = 0
    return drained
}

function sortLayoutEntries(entries, compare) {
    for (let i = 1; i < entries.length; i++) {
        const item = entries[i]
        let pos = i
        while (pos > 0 && compare(entries[pos - 1], item) > 0) {
            entries[pos] = entries[pos - 1]
            pos--
        }
        entries[pos] = item
    }
}

function firstOutput(outputs) {
    const values = Object.values(outputs)
    return values.length ? values[0] : undefined
}

function forEachOwnItem(items, visit) {
    const count = safeArrayLength(items)
    for (let i = 0; i < count; i++) {
        if (Object.hasOwn(items, i)) visit(items[i], i)
    }
}

function joinOwnStrings(parts, separator) {
    let out = ''
    for (let i = 0; i < parts.length; i++) {
        if (i > 0) out += separator
        out += parts[i]
    }
    return out
}

function safeScalarNumber(value) {
    if (typeof value === 'number') return value
    if (typeof value === 'boolean') return value ? 1 : 0
    return 0
}

function readLiveNumericView(value) {
    if (!ArrayBuffer.isView(value)) return null
    const length = numericViewLength(value)
    if (!Number.isSafeInteger(length) || length < 0) return null
    try {
        TYPED_ARRAY_AT.call(value, 0)
    } catch {
        return null
    }
    return { length }
}

function readNumericElement(value, index, isView) {
    if (isView) {
        try {
            const raw = TYPED_ARRAY_AT.call(value, index)
            return typeof raw === 'number' ? raw : 0
        } catch {
            return 0
        }
    }
    if (!Object.hasOwn(value, index)) return 0
    return safeScalarNumber(value[index])
}

function safeUniformFloat(values, index) {
    if (Array.isArray(values) && !Object.hasOwn(values, index)) return 0
    const value = values[index]
    return typeof value === 'number' || typeof value === 'boolean' ? Number(value) : 0
}

/**
 * Full mip chain length for a 2D texture dimension pair.
 * @param {number} width
 * @param {number} height
 * @returns {number} level count (>= 1)
 */
function mipLevelCount(width, height) {
    const maxDim = Math.max(1, Math.floor(width), Math.floor(height))
    return Math.max(1, Math.floor(Math.log2(maxDim)) + 1)
}

/**
 * Size (>= 1) of one mip level for a dimension. Matches the WebGPU mip
 * level size rule (max(1, floor(dim / 2^level))).
 * @param {number} dim - Level-0 dimension
 * @param {number} level
 * @returns {number}
 */
function mipLevelSize(dim, level) {
    return Math.max(1, Math.floor(dim / Math.pow(2, level)))
}

function safeErrorString(value) {
    if (typeof value === 'symbol') return value.toString()
    try {
        return String(value)
    } catch {
        try {
            return Object.prototype.toString.call(value)
        } catch {
            return '[unformattable]'
        }
    }
}

/**
 * Advance past a WGSL nested block comment starting at `index`.
 * Returns the index immediately after the matching closing delimiter, or `-1`
 * if the comment is unterminated.
 * @param {string} source
 * @param {number} index
 * @returns {number}
 */
function skipWgslBlockComment(source, index) {
    const len = source.length
    let i = index + 2
    let depth = 1
    while (i < len && depth > 0) {
        if (source[i] === '/' && i + 1 < len && source[i + 1] === '*') {
            depth++
            i += 2
        } else if (source[i] === '*' && i + 1 < len && source[i + 1] === '/') {
            depth--
            i += 2
        } else {
            i++
        }
    }
    return depth === 0 ? i : -1
}

/**
 * Find the offset immediately after any leading WGSL global directives
 * (`enable`, `requires`, `diagnostic`) so injected `const` declarations are
 * placed after them. Returns `0` when no leading global directive is present.
 * @param {string} source
 * @returns {number}
 */
function findWgslDirectiveInsertOffset(source) {
    const len = source.length
    let i = 0
    let lastDirectiveEnd = 0

    const skipTrivia = (pos) => {
        let p = pos
        while (p < len) {
            const ch = source[p]
            if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\f' || ch === '\v') {
                p++
                continue
            }
            if (ch === '/' && p + 1 < len) {
                if (source[p + 1] === '/') {
                    p += 2
                    while (p < len && source[p] !== '\n' && source[p] !== '\r') {
                        p++
                    }
                    continue
                }
                if (source[p + 1] === '*') {
                    const after = skipWgslBlockComment(source, p)
                    if (after === -1) {
                        return -1
                    }
                    p = after
                    continue
                }
            }
            break
        }
        return p
    }

    while (i < len) {
        const next = skipTrivia(i)
        if (next === -1 || next >= len) {
            break
        }
        i = next

        let matched = null
        for (const kw of ownItems(['enable', 'requires', 'diagnostic'])) {
            if (
                source.startsWith(kw, i)
                && (i + kw.length === len || !/[A-Za-z0-9_]/.test(source[i + kw.length]))
            ) {
                matched = kw
                break
            }
        }
        if (!matched) {
            break
        }

        let j = i + matched.length
        let foundSemi = false
        while (j < len) {
            const ch = source[j]
            if (ch === '/' && j + 1 < len) {
                if (source[j + 1] === '/') {
                    j += 2
                    while (j < len && source[j] !== '\n' && source[j] !== '\r') {
                        j++
                    }
                    continue
                }
                if (source[j + 1] === '*') {
                    const after = skipWgslBlockComment(source, j)
                    if (after === -1) {
                        return lastDirectiveEnd
                    }
                    j = after
                    continue
                }
            }
            if (ch === ';') {
                j++
                foundSemi = true
                break
            }
            j++
        }
        if (!foundSemi) {
            break
        }

        let lineEnd = j
        while (lineEnd < len) {
            const ch = source[lineEnd]
            if (ch === ' ' || ch === '\t' || ch === '\f' || ch === '\v') {
                lineEnd++
                continue
            }
            if (ch === '/' && lineEnd + 1 < len && source[lineEnd + 1] === '/') {
                lineEnd += 2
                while (lineEnd < len && source[lineEnd] !== '\n' && source[lineEnd] !== '\r') {
                    lineEnd++
                }
                break
            }
            if (ch === '/' && lineEnd + 1 < len && source[lineEnd + 1] === '*') {
                const after = skipWgslBlockComment(source, lineEnd)
                if (after === -1 || /[\r\n]/.test(source.slice(lineEnd, after))) {
                    break
                }
                lineEnd = after
                continue
            }
            break
        }

        if (lineEnd < len && source[lineEnd] === '\r' && lineEnd + 1 < len && source[lineEnd + 1] === '\n') {
            lastDirectiveEnd = lineEnd + 2
            i = lastDirectiveEnd
        } else if (lineEnd < len && (source[lineEnd] === '\n' || source[lineEnd] === '\r')) {
            lastDirectiveEnd = lineEnd + 1
            i = lastDirectiveEnd
        } else {
            lastDirectiveEnd = j
            i = j
        }
    }

    return lastDirectiveEnd
}

// Shared resample shader: a fullscreen triangle that reads the source texture
// with textureLoad (works for filterable and unfilterable float formats alike).
// fsMip downsamples the bound single-mip source view with a nearest blit into
// the destination mip level; fsScale resamples the source to the destination
// size (used by the persistent-texture copy path when the destination has new
// dimensions).
const RESAMPLE_WGSL = /* wgsl */`
struct VsOut {
    @builtin(position) pos: vec4f,
}

@vertex
fn vs(@builtin(vertex_index) vi: u32) -> VsOut {
    var points = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
    var out: VsOut;
    out.pos = vec4f(points[vi], 0.0, 1.0);
    return out;
}

@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var<uniform> dims: vec4f;

struct FsParams {
    @builtin(position) frag: vec4f,
}

@fragment
fn fsMip(f: FsParams) -> @location(0) vec4f {
    let d = vec2u(f.frag.xy);
    let sourceSize = textureDimensions(src);
    let targetSize = max(sourceSize / 2u, vec2u(1u));
    let sourceCoord = min(vec2u((vec2f(d) + vec2f(0.5)) * vec2f(sourceSize) / vec2f(targetSize)), sourceSize - vec2u(1u));
    return textureLoad(src, sourceCoord, 0u);
}

@fragment
fn fsBoxMip(f: FsParams) -> @location(0) vec4f {
    let sourceSize = textureDimensions(src);
    let targetSize = max(sourceSize / 2u, vec2u(1u));
    let sourcePos = f.frag.xy * vec2f(sourceSize) / vec2f(targetSize) - vec2f(0.5);
    let base = min(vec2u(floor(sourcePos)), sourceSize - vec2u(1u));
    let next = min(base + vec2u(1u), sourceSize - vec2u(1u));
    let weight = fract(sourcePos);
    let top = mix(textureLoad(src, base, 0u),
        textureLoad(src, vec2u(next.x, base.y), 0u), weight.x);
    let bottom = mix(textureLoad(src, vec2u(base.x, next.y), 0u),
        textureLoad(src, next, 0u), weight.x);
    return mix(top, bottom, weight.y);
}

@fragment
fn fsScale(f: FsParams) -> @location(0) vec4f {
    let d = vec2u(f.frag.xy);
    let ratio = vec2f(dims.x, dims.y) / vec2f(dims.z, dims.w);
    let scaled = (vec2f(d) + vec2f(0.5)) * ratio;
    let maxCoord = vec2u(vec2f(max(dims.x - 1.0, 0.0), max(dims.y - 1.0, 0.0)));
    let coord = min(vec2u(scaled), maxCoord);
    return textureLoad(src, coord, 0u);
}
`

/**
 * Convert a float16 value (stored as uint16) to float32
 */
function float16ToFloat32(h) {
    const sign = (h >> 15) & 0x1
    const exponent = (h >> 10) & 0x1f
    const mantissa = h & 0x3ff

    if (exponent === 0) {
        // Denormalized number or zero
        if (mantissa === 0) {
            return sign ? -0 : 0
        }
        // Denormalized
        const f = mantissa / 1024
        return (sign ? -1 : 1) * f * Math.pow(2, -14)
    } else if (exponent === 31) {
        // Infinity or NaN
        if (mantissa === 0) {
            return sign ? -Infinity : Infinity
        }
        return NaN
    }

    // Normalized number
    const f = 1 + mantissa / 1024
    return (sign ? -1 : 1) * f * Math.pow(2, exponent - 15)
}

/**
 * Translate a pass's cull mode into WebGPU primitive state.
 *
 * WebGL2 uses CCW for unflipped geometry. WGSL flips clip Y for the
 * G-buffer, reversing the winding to CW. Forward draws into top-down
 * color keep the original CCW winding. Every
 * pipeline path derives its state here so the two backends cannot drift: the
 * MRT path previously set no cullMode at all (silently double-sided) while the
 * single-output 3D path hardcoded 'back' and ignored the pass entirely.
 * @param {string|undefined} cullMode - 'none' | 'front' | 'back' | undefined
 * @param {string} [fallback] - Culling when the pass specifies no side
 * @param {boolean} [flipped] - Whether the vertex shader flips clip Y
 * @returns {{cullMode: string, frontFace?: string}} WebGPU primitive state
 */
/** How many distinct viewport sizes keep a depth texture alive. */
const DEPTH_TEXTURE_CACHE_LIMIT = 4

/**
 * Strip WGSL line and nested block comments so brace/paren/declaration
 * scanning is not fooled by tokens inside comments. WGSL has no string
 * literals and supports nested block comments, so a single lexical pass
 * preserves line structure and token boundaries safely.
 * @param {string} source
 * @param {boolean} [keepAnnotations] Preserve component lists in line comments.
 * @returns {string}
 */
function stripWgslComments(source, keepAnnotations = false) {
    if (!source) return ''

    const parts = []
    let cursor = 0
    let slash = source.indexOf('/')
    while (slash !== -1) {
        const marker = source[slash + 1]
        if (marker !== '/' && marker !== '*') {
            slash = source.indexOf('/', slash + 1)
            continue
        }

        appendOwnArrayItem(parts, source.slice(cursor, slash))
        let end = slash + 2
        if (marker === '/') {
            while (end < source.length && source[end] !== '\n' && source[end] !== '\r') end++
            const annotation = keepAnnotations && /^\/\/[ \t]*\([\w, \t]+\)/.exec(source.slice(slash, end))
            appendOwnArrayItem(parts, annotation ? annotation[0].padEnd(end - slash) : ' '.repeat(end - slash))
        } else {
            let depth = 1
            while (depth > 0 && end < source.length) {
                const char = source[end]
                const next = source[end + 1]
                if (char === '/' && next === '*') {
                    depth++
                    end += 2
                } else if (char === '*' && next === '/') {
                    depth--
                    end += 2
                } else {
                    end++
                }
            }
            appendOwnArrayItem(parts, source.slice(slash, end).replace(/[^\r\n]+/g, line => ' '.repeat(line.length)))
        }
        cursor = end
        slash = source.indexOf('/', cursor)
    }

    if (cursor === 0) return source
    appendOwnArrayItem(parts, source.slice(cursor))
    return joinOwnStrings(parts, '')
}

function wgslMember(field) {
    const colon = field.indexOf(':')
    if (colon < 0) return null
    const attributes = field.slice(0, colon)
    const name = /(\w+)\s*$/.exec(attributes)?.[1]
    if (!name) return null
    let align = 0
    let size = 0
    for (const match of attributes.matchAll(/@(align|size)\s*\(\s*(\d+)[iu]?\s*\)/g)) {
        const value = Number(match[2])
        if (!Number.isSafeInteger(value)) return null
        if (match[1] === 'align') align = value
        else size = value
    }
    return { name, align, size, type: field.slice(colon + 1).replace(/\s+/g, '') }
}

// Use the same primitive sizes for the declared buffer and its write offsets.
function wgslPrimitive(type) {
    if (type === 'f32' || type === 'i32' || type === 'u32' || type === 'bool') {
        return { kind: type === 'bool' ? 'i32' : type, size: 4, align: 4, count: 1 }
    }
    if (type === 'f16') return { kind: 'f16', size: 2, align: 2, count: 1 }
    const vector = /^vec([234])(?:<(f32|i32|u32|f16)>|([fiuh]))$/.exec(type)
    if (vector) {
        const count = Number(vector[1])
        const elem = vector[2] || vector[3]
        const half = elem === 'f16' || elem === 'h'
        const bytes = half ? 2 : 4
        const kind = half ? 'f16' : elem[0] === 'i' ? 'i32s' : elem[0] === 'u' ? 'u32s' : 'floats'
        return { kind, size: count * bytes, align: (count === 3 ? 4 : count) * bytes, count }
    }
    const matrix = /^mat([234])x([234])(?:<f32>|f)$/.exec(type)
    if (!matrix) return null
    const columns = Number(matrix[1])
    const rows = Number(matrix[2])
    const stride = rows === 2 ? 2 : 4
    return { kind: rows === 3 ? 'paddedColumns' : 'floats', size: columns * stride * 4, align: stride * 4, count: columns * stride }
}

function escapeRegExp(text) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function skipBalancedParens(source, openIndex) {
    if (source[openIndex] !== '(') return -1
    let depth = 1
    for (let i = openIndex + 1; i < source.length; i++) {
        if (source[i] === '(') depth++
        else if (source[i] === ')' && --depth === 0) return i + 1
    }
    return -1
}

function scanWgslEntryPoints(strippedSource) {
    const entries = []
    const stageRegex = /@(vertex|fragment|compute)\b/g
    let match
    while ((match = stageRegex.exec(strippedSource)) !== null) {
        const stage = match[1]
        let pos = stageRegex.lastIndex
        while (pos < strippedSource.length) {
            while (pos < strippedSource.length && /\s/.test(strippedSource[pos])) pos++
            if (strippedSource[pos] !== '@') break
            pos++
            const attrStart = pos
            while (pos < strippedSource.length && /\w/.test(strippedSource[pos])) pos++
            if (pos === attrStart) {
                pos = -1
                break
            }
            while (pos < strippedSource.length && /\s/.test(strippedSource[pos])) pos++
            if (strippedSource[pos] === '(') {
                pos = skipBalancedParens(strippedSource, pos)
                if (pos < 0) break
            }
        }
        if (pos < 0) continue
        const fnMatch = /^fn\s+(\w+)\b/.exec(strippedSource.slice(pos))
        if (!fnMatch) continue
        const afterName = pos + fnMatch[0].length
        appendOwnArrayItem(entries, { stage, name: fnMatch[1], index: match.index, afterName })
        stageRegex.lastIndex = afterName
    }
    return entries
}

/**
 * Extract the body text of `struct <name> { ... }` by counting braces.
 *
 * The obvious regex — `struct\s+X\s*\{([^}]+)\}` — stops at the FIRST
 * closing brace, so any struct whose body contains nested braces parses short
 * (or not at all) and the caller silently falls back to a wrong layout.
 * @param {string} source - WGSL source to search
 * @param {string} name - Struct name
 * @returns {string|null} The body between the outermost braces, or null when
 *   the struct is absent or unterminated.
 */
export function extractWgslStructBody(source, name) {
    if (typeof source !== 'string' || typeof name !== 'string' || !source || !name) return null
    const cleaned = stripWgslComments(source)
    const decl = new RegExp(`\\bstruct\\s+${escapeRegExp(name)}\\s*\\{`)
    const match = decl.exec(cleaned)
    if (!match) return null
    const start = match.index + match[0].length
    let depth = 1
    for (let i = start; i < cleaned.length; i++) {
        const c = cleaned[i]
        if (c === '{') depth++
        else if (c === '}') {
            depth--
            if (depth === 0) return cleaned.slice(start, i)
        }
    }
    return null
}

/**
 * Count the `@location` outputs declared by a fragment entry point.
 *
 * Handles both return forms: a bare `-> @location(0) vec4f` and a struct
 * return whose members carry the locations. Vertex-stage varyings also use
 * `@location`, so this deliberately inspects only the fragment function's
 * return type rather than counting occurrences across the source.
 * @param {string} source - WGSL source containing the fragment stage
 * @param {string} entryPoint - Fragment entry point name
 * @returns {number} Output count; 1 when the return type cannot be resolved,
 *   which preserves the historical single-target assumption.
 */
export function countFragmentOutputs(source, entryPoint) {
    if (typeof source !== 'string' || typeof entryPoint !== 'string' || !source || !entryPoint) return 1
    const cleaned = stripWgslComments(source)
    const scannedEntries = scanWgslEntryPoints(cleaned)
    let entry = null
    for (let i = 0; i < scannedEntries.length; i++) {
        const candidate = scannedEntries[i]
        if (candidate.stage === 'fragment' && candidate.name === entryPoint) {
            entry = candidate
            break
        }
    }
    if (!entry) return 1

    // Skip the parameter list.
    let openParen = entry.afterName
    while (openParen < cleaned.length && /\s/.test(cleaned[openParen])) openParen++
    if (cleaned[openParen] !== '(') return 1
    const i = skipBalancedParens(cleaned, openParen)
    if (i < 0) return 1
    const bodyStart = cleaned.indexOf('{', i)
    if (bodyStart < 0) return 1
    const returnDecl = cleaned.slice(i, bodyStart)
    if (!returnDecl.includes('->')) return 1

    const inlineLocations = returnDecl.match(/@location\s*\(/g)
    if (inlineLocations) return inlineLocations.length

    const typeMatch = /->\s*([A-Za-z_]\w*)/.exec(returnDecl)
    if (!typeMatch) return 1
    const structBody = extractWgslStructBody(cleaned, typeMatch[1])
    if (!structBody) return 1
    return (structBody.match(/@location\s*\(/g) || []).length || 1
}

function canReuseFloatTexture(texture, width, height, usage) {
    return texture && texture.width === width && texture.height === height &&
        texture.gpuFormat === 'rgba32float' && !texture.is3D && !texture.cube &&
        (texture.usage & usage) === usage
}

export function resolveCullState(cullMode, fallback = 'none', flipped = true) {
    const mode = cullMode ?? fallback
    if (mode === 'none') return { cullMode: 'none' }
    return { cullMode: mode === 'front' ? 'front' : 'back', frontFace: flipped ? 'cw' : 'ccw' }
}

export class WebGPUBackend extends Backend {
    /**
     * @param {GPUDevice} device
     * @param {GPUCanvasContext|null} context
     * @param {object} [options]
     * @param {GPUCanvasConfiguration} [options.canvasConfiguration] - The configuration the canvas was given
     * @param {'srgb'|'display-p3'} [options.colorOutput='srgb'] - The color output in effect
     * @param {{requested: string, configuration: GPUCanvasConfiguration, env?: object}} [options.colorRequest] -
     *   What the host asked for and the sRGB configuration, to reconfigure the canvas after a display change
     */
    constructor(device, context, options = {}) {
        if (!device || typeof device !== 'object' || Array.isArray(device)) {
            throw new TypeError('WebGPUBackend requires a GPUDevice object')
        }
        const opts = (options && typeof options === 'object' && !Array.isArray(options)) ? options : {}
        const rawCanvasConfiguration = Object.hasOwn(opts, 'canvasConfiguration') ? opts.canvasConfiguration : undefined
        const canvasConfiguration = rawCanvasConfiguration === undefined ? null : rawCanvasConfiguration
        const rawColorOutput = Object.hasOwn(opts, 'colorOutput') ? opts.colorOutput : undefined
        const colorOutput = rawColorOutput === undefined ? SRGB : rawColorOutput
        const rawColorRequest = Object.hasOwn(opts, 'colorRequest') ? opts.colorRequest : undefined
        const colorRequest = rawColorRequest === undefined ? null : rawColorRequest
        super(device)
        this.device = device
        this.context = context
        this.queue = device.queue ?? null
        this.pipelines = new Map() // programId -> render or compute pipeline
        this.bindGroups = new Map() // passId -> bind group
        this.samplers = new Map() // config -> sampler
        this.storageBuffers = new Map() // bufferId -> GPUBuffer
        this.retiredStorageBuffers = [] // Replaced buffers awaiting submission completion
        this.commandEncoder = null
        this._sharesRenderPass = false // Within executePasses()
        this._sharedRenderPass = null // { passEncoder, depthTexture, views } of the open one
        this._pendingFrameWork = new Set()
        this.defaultVertexModule = null
        // The row order readPixels() returns: row 0 is the image top, on both
        // backends. A harness reads this to know that no row needs turning over.
        this.readbackOrder = 'top-down'
        // The canvas format is the one the canvas was configured with. A Display
        // P3 canvas has its own format (color-output.js), so the preferred
        // format at construction is only the last resort.
        let configured = canvasConfiguration
        if (!configured && typeof context?.getConfiguration === 'function') {
            try { configured = context.getConfiguration() } catch { configured = null }
        }
        this.canvasConfiguration = configured ?? null
        this.canvasFormat = configured?.format ?? ((typeof navigator !== 'undefined' && navigator.gpu?.getPreferredCanvasFormat)
            ? navigator.gpu.getPreferredCanvasFormat()
            : null)
        this.colorOutput = colorOutput === DISPLAY_P3 ? DISPLAY_P3 : SRGB

        // A display-p3 request follows the display: when the window moves to a
        // display of another gamut, the canvas is configured again at the next
        // frame.
        this._colorRequest = colorRequest
        this._colorOutputStale = false
        this._canvasCopyRequests = []
        this._gamutQuery = context && colorRequest?.requested === DISPLAY_P3 ? gamutQuery(colorRequest.env) : null
        if (this._gamutQuery?.addEventListener) {
            this._onGamutChange = () => { this._colorOutputStale = true }
            this._gamutQuery.addEventListener('change', this._onGamutChange)
        }

        // Depth textures for 3D mesh rendering, cached by viewport size.
        // A frame may encode probe and screen passes at different sizes into
        // one command buffer; destroying the first depth target while those
        // commands are pending invalidates the entire submission.
        this.depthTextures = new Map()

        // Uniform buffer pool for efficient buffer reuse
        this.uniformBufferPool = []
        this.activeUniformBuffers = []

        // Pre-allocated objects for hot path to avoid per-frame GC pressure
        this._mergedUniforms = Object.create(null)  // Reused in createUniformBuffer
        this._mergedUniformKeys = []  // Track keys to clear efficiently
        // Pre-allocated typed arrays for single uniform buffers (common sizes)
        this._singleUniformFloat32 = new Float32Array(4)  // Up to vec4
        this._singleUniformInt32 = new Int32Array(4)  // Up to vec4
        this._singleUniformMat3Float32 = new Float32Array(12)  // mat3x3<f32>: 3 cols padded to vec4
        // Pre-allocated uniform buffer data (reuse for packUniforms)
        this._uniformBufferData = new ArrayBuffer(512)  // Large enough for most cases
        this._uniformDataView = new DataView(this._uniformBufferData)
        this._uniformBufferSize = 512

        // Structured diagnostics for device-validation failures
        this.diagnostics = new DiagnosticCollector()
        this.dummyTexture = null

        // Listen for uncaptured errors
        this._onUncapturedError = (event) => {
            const err = event && typeof event === 'object' ? event.error : undefined
            let rawMessage
            try {
                rawMessage = err && typeof err === 'object' ? err.message : undefined
            } catch {
                rawMessage = undefined
            }
            const detail = rawMessage ? safeErrorString(rawMessage) : safeErrorString(err)
            console.error('WebGPU uncaptured error:', detail)
            this.diagnostics.add({
                code: DIAGNOSTIC_CODES.DEVICE_VALIDATION,
                backend: 'webgpu',
                stage: 'device-validation',
                detail
            })
        }
        if (typeof this.device.addEventListener === 'function') {
            this.device.addEventListener('uncapturederror', this._onUncapturedError)
        }
    }

    createFrameExportQueue(options = {}) {
        const opts = isPlainRecord(options) ? options : {}
        const rawGpuConstants = Object.hasOwn(opts, 'gpuConstants') ? opts.gpuConstants : undefined
        const gpuConstants = rawGpuConstants === undefined ? globalThis : rawGpuConstants
        const queueOptions = {}
        const optKeys = Object.keys(opts)
        for (let i = 0; i < optKeys.length; i++) {
            const key = optKeys[i]
            if (key === 'gpuConstants') continue
            Object.defineProperty(queueOptions, key, {
                __proto__: null,
                value: opts[key],
                enumerable: true,
                writable: true,
                configurable: true
            })
        }
        return new FrameExportQueue(
            new WebGPUFrameExportAdapter(this, gpuConstants),
            queueOptions
        )
    }

    /**
     * Parse a global texture reference and extract the surface name.
     * Supports both "global_name" (underscore) and "globalName" (camelCase) patterns.
     * Returns null if not a global reference.
     */
    parseGlobalName(texId) {
        if (typeof texId !== 'string') return null

        // Pattern 1: "global_name" (underscore separator)
        if (texId.startsWith('global_')) {
            return texId.replace('global_', '')
        }

        // Pattern 2: "globalName" (camelCase)
        if (texId.startsWith('global') && texId.length > 6) {
            const suffix = texId.slice(6)
            if (/^[A-Z0-9]/.test(suffix)) {
                return suffix.charAt(0).toLowerCase() + suffix.slice(1)
            }
        }

        return null
    }

    /**
     * Detect if running on a mobile device.
     * Uses user agent and touch capability as heuristics.
     * @returns {boolean}
     */
    static detectMobile() {
        if (typeof navigator === 'undefined') return false
        const ua = navigator.userAgent || ''
        // Check for mobile user agents
        if (/iPhone|iPad|iPod|Android|webOS|BlackBerry|IEMobile|Opera Mini/i.test(ua)) {
            return true
        }
        // Also check for touch-primary devices with small screens
        if (typeof window !== 'undefined' && 'ontouchstart' in window) {
            // Touch device with screen width suggesting mobile/tablet
            return window.screen.width <= 1024
        }
        return false
    }

    async init() {
        // Detect mobile device and populate capabilities
        const isMobile = WebGPUBackend.detectMobile()

        // WebGPU has good float support, but we still cap state size on mobile for memory
        this.capabilities = {
            isMobile,
            floatBlend: true,  // WebGPU always supports blending on float textures
            floatLinear: true, // WebGPU always supports linear filtering on float textures
            colorBufferFloat: true,  // WebGPU always supports float render targets
            maxDrawBuffers: 8,  // WebGPU supports many color attachments
            maxTextureSize: this.device.limits.maxTextureDimension2D || 8192,
            // Color-attachment byte budget for MRT passes — the device limit
            // is authoritative here (default 32 unless raised at requestDevice)
            maxColorBytesPerSample: this.device.limits.maxColorAttachmentBytesPerSample || 32,
            // Cap particle state texture size on mobile to prevent OOM
            maxStateSize: isMobile ? 512 : 2048
        }

        // Create default sampler (linear filtering)
        this.samplers.set('default', this.device.createSampler({
            minFilter: 'linear',
            magFilter: 'linear',
            addressModeU: 'clamp-to-edge',
            addressModeV: 'clamp-to-edge'
        }))

        // Create nearest sampler for pixel-perfect sampling
        this.samplers.set('nearest', this.device.createSampler({
            minFilter: 'nearest',
            magFilter: 'nearest',
            addressModeU: 'clamp-to-edge',
            addressModeV: 'clamp-to-edge'
        }))

        // Create repeat sampler for tiling textures
        this.samplers.set('repeat', this.device.createSampler({
            minFilter: 'linear',
            magFilter: 'linear',
            addressModeU: 'repeat',
            addressModeV: 'repeat'
        }))

        // Sampler for mipmapped cube textures (linear magnification + trilinear
        // minification, matching WebGL2 createCubeTexture).
        this.samplers.set('mipmap', this.device.createSampler({
            minFilter: 'linear',
            magFilter: 'linear',
            mipmapFilter: 'linear',
            addressModeU: 'clamp-to-edge',
            addressModeV: 'clamp-to-edge'
        }))

        // Sampler for mipmapped 2D textures (opt-in via texture spec `mipmaps: true`).
        // Matches WebGL2 createTexture, which sets MAG_FILTER = NEAREST and
        // MIN_FILTER = LINEAR_MIPMAP_LINEAR so level-0 reads stay nearest while
        // positive LOD reads filter trilinearly across the mip chain.
        this.samplers.set('mipmap2d', this.device.createSampler({
            minFilter: 'linear',
            magFilter: 'nearest',
            mipmapFilter: 'linear',
            addressModeU: 'clamp-to-edge',
            addressModeV: 'clamp-to-edge'
        }))

        // Create a 1x1 black dummy texture for shaders that declare optional inputs
        const dummyTexture = this.device.createTexture({
            size: { width: 1, height: 1, depthOrArrayLayers: 1 },
            format: 'rgba8unorm',
            usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
        })
        // Initialize to transparent black
        this.device.queue.writeTexture(
            { texture: dummyTexture },
            new Uint8Array([0, 0, 0, 0]),
            { bytesPerRow: 4 },
            { width: 1, height: 1, depthOrArrayLayers: 1 }
        )
        if (this.dummyTexture) {
            this.dummyTexture.destroy()
        }
        this.dummyTexture = dummyTexture
        this.dummyTextureView = dummyTexture.createView()

        return Promise.resolve()
    }

    createTexture(id, spec) {
        if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
            throw new TypeError('createTexture requires a texture spec object')
        }
        const width = Object.hasOwn(spec, 'width') ? spec.width : undefined
        const height = Object.hasOwn(spec, 'height') ? spec.height : undefined
        const requestedFormat = Object.hasOwn(spec, 'format') ? spec.format : undefined
        const mipmaps = Object.hasOwn(spec, 'mipmaps') ? spec.mipmaps : undefined
        const persistent = Object.hasOwn(spec, 'persistent') ? spec.persistent : undefined
        const rowOrder = Object.hasOwn(spec, 'rowOrder') ? spec.rowOrder : undefined
        const rawUsage = Object.hasOwn(spec, 'usage') ? spec.usage : undefined
        const format = this.resolveFormat(requestedFormat)
        // Include copySrc + copyDst in default usage so the texture can serve as
        // both the source and destination of copyTextureToTexture (used by the
        // chain-handoff path at line ~480). Without copyDst Dawn rejects the
        // copy with "Destination texture needs to have CopyDst and RenderAttachment
        // usage", which surfaces as a soft validation error per affected effect.
        const usage = this.resolveUsage(rawUsage || ['render', 'sample', 'copySrc', 'copyDst'])

        // Opt-in mip chain: allocate the full chain up front; the Pipeline
        // calls generateMipmaps() with mipmapped texture ids after each frame.
        const mipLevels = mipmaps ? mipLevelCount(width, height) : 1

        const texture = this.device.createTexture({
            size: {
                width,
                height,
                depthOrArrayLayers: 1
            },
            format,
            mipLevelCount: mipLevels,
            usage
        })

        let view
        const mipViews = []
        try {
            view = texture.createView()

            // Per-level single-mip views: level 0 is the render/compute write
            // target (WebGPU render and storage bindings require exactly one mip
            // level per view); the default view stays the full chain for sampling.
            for (let level = 0; level < mipLevels; level++) {
                appendOwnArrayItem(mipViews, texture.createView({ baseMipLevel: level, mipLevelCount: 1 }))
            }
        } catch (error) {
            try {
                texture?.destroy?.()
            } catch {
                // Preserve original view creation error.
            }
            throw error
        }

        const previous = this.textures.get(id)
        this.textures.set(id, {
            handle: texture,
            view,
            renderView: mipViews[0],
            mipViews,
            width,
            height,
            format: requestedFormat,
            gpuFormat: format,
            usage,  // Store the usage flags for later checks
            mipmaps: mipLevels > 1,
            mipLevels,
            persistent: !!persistent,
            // The order the texture holds the image's rows in. A 2D surface
            // holds its bottom row first, as on WebGL2; a target that the
            // scene's deferred fullscreen passes write holds its top row first,
            // and its creator says so. readPixels() turns the first kind over.
            rowOrder: rowOrder === 'top-down' ? 'top-down' : 'bottom-up'
        })
        if (previous) {
            previous.handle?.destroy?.()
            previous.displayP3?.staging?.destroy?.()
        }

        return texture
    }

    /**
     * Create a 3D texture for volumetric data.
     * WebGPU has full 3D texture support including storage textures for compute shaders.
     */
    createTexture3D(id, spec) {
        if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
            throw new TypeError('createTexture3D requires a texture spec object')
        }
        const width = Object.hasOwn(spec, 'width') ? spec.width : undefined
        const height = Object.hasOwn(spec, 'height') ? spec.height : undefined
        const depth = Object.hasOwn(spec, 'depth') ? spec.depth : undefined
        const requestedFormat = Object.hasOwn(spec, 'format') ? spec.format : undefined
        const rawUsage = Object.hasOwn(spec, 'usage') ? spec.usage : undefined
        const rawFilter = Object.hasOwn(spec, 'filter') ? spec.filter : undefined
        const format = this.resolveFormat(requestedFormat)
        // Include storage usage for compute shader write access. copyDst lets
        // the chain-handoff path target this texture without Dawn rejecting.
        const usage = this.resolveUsage(rawUsage || ['storage', 'sample', 'copySrc', 'copyDst'])

        const record = {
            width,
            height,
            depth,
            format: requestedFormat,
            gpuFormat: format,
            usage,
            is3D: true,
            filter: rawFilter || 'linear'
        }
        const texture = this.device.createTexture({
            size: {
                width,
                height,
                depthOrArrayLayers: depth
            },
            dimension: '3d',
            format,
            usage
        })

        record.handle = texture
        try {
            record.view = texture.createView({ dimension: '3d' })
        } catch (error) {
            try {
                texture?.destroy?.()
            } catch {
                // Preserve original view creation error.
            }
            throw error
        }

        const previous = this.textures.get(id)
        this.textures.set(id, record)
        if (previous) {
            previous.handle?.destroy?.()
            previous.displayP3?.staging?.destroy?.()
        }

        return texture
    }

    destroyTexture(id) {
        const tex = this.textures.get(id)
        if (!tex) return
        this.textures.delete(id)
        let firstError = null
        try {
            tex.handle?.destroy?.()
        } catch (err) {
            firstError = err
        }
        try {
            tex.displayP3?.staging?.destroy?.()
        } catch (err) {
            if (!firstError) firstError = err
        }
        if (firstError) throw firstError
    }

    /**
     * Allocate a cube-map texture (6 faces, all same size).
     * @param {string} id - Texture identifier
     * @param {{ size: number, format?: string, usage?: string[] }} options - Cube face specification
     */
    createCubeTexture(id, spec) {
        if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
            throw new TypeError('createCubeTexture requires a texture spec object')
        }
        const size = Object.hasOwn(spec, 'size') ? spec.size : undefined
        const format = Object.hasOwn(spec, 'format') && spec.format !== undefined ? spec.format : 'rgba8'
        const mipmaps = Object.hasOwn(spec, 'mipmaps') && spec.mipmaps !== undefined ? spec.mipmaps : false
        const rawUsage = Object.hasOwn(spec, 'usage') ? spec.usage : undefined
        const requestedUsage = Array.isArray(rawUsage) ? rawUsage : null
        const requestedUsageLen = requestedUsage ? safeArrayLength(requestedUsage) : 0
        let hasRenderUsage = false
        for (let i = 0; i < requestedUsageLen; i++) {
            if (Object.hasOwn(requestedUsage, i) && requestedUsage[i] === 'render') {
                hasRenderUsage = true
                break
            }
        }
        const device = this.device
        const gpuFormat = this.resolveFormat(format)
        const mipLevels = mipmaps ? mipLevelCount(size, size) : 1
        let usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
        if (hasRenderUsage) usage |= GPUTextureUsage.RENDER_ATTACHMENT
        const handle = device.createTexture({
            size: [size, size, 6],
            format: gpuFormat,
            dimension: '2d',
            mipLevelCount: mipLevels,
            usage
        })
        let view
        const faceViews = []
        const mipFaceViews = []
        try {
            view = handle.createView({ dimension: 'cube' })
            if (hasRenderUsage) {
                for (let face = 0; face < 6; face++) {
                    const levels = []
                    for (let level = 0; level < mipLevels; level++) {
                        appendOwnArrayItem(levels, handle.createView({
                            dimension: '2d',
                            baseArrayLayer: face,
                            arrayLayerCount: 1,
                            baseMipLevel: level,
                            mipLevelCount: 1
                        }))
                    }
                    appendOwnArrayItem(faceViews, levels[0])
                    appendOwnArrayItem(mipFaceViews, levels)
                }
            }
        } catch (error) {
            try {
                handle?.destroy?.()
            } catch {
                // Preserve original view creation error.
            }
            throw error
        }
        const previous = this.textures.get(id)
        this.textures.set(id, {
            handle,
            view,
            faceViews,
            mipFaceViews,
            width: size,
            height: size,
            format,
            gpuFormat,
            cube: true,
            mipmaps: mipLevels > 1,
            mipLevels
        })
        if (previous) {
            previous.handle?.destroy?.()
            previous.displayP3?.staging?.destroy?.()
        }
        return this.textures.get(id)
    }

    /**
     * Upload mesh data (positions/normals/uvs) to a mesh surface's textures.
     * Used by meshLoader effect when loading OBJ files.
     * @param {string} meshId - Mesh surface ID (e.g., "mesh0")
     * @param {Float32Array} positionData - RGBA32F position data (xyz, w=valid flag)
     * @param {Float32Array} normalData - RGBA16F normal data (xyz, w=0)
     * @param {Float32Array} uvData - RGBA16F UV data (uv, zw=0)
     * @param {number} width - Texture width
     * @param {number} height - Texture height
     * @param {number} vertexCount - Number of valid vertices
     * @returns {{ success: boolean, vertexCount: number }}
     */
    uploadMeshData(meshId, positionData, normalData, uvData, width, height, vertexCount) {
        const device = this.device

        // Note: All use rgba32float because we're uploading Float32Array data.
        // WebGPU doesn't auto-convert Float32 -> Float16 like WebGL2's gl.FLOAT type does.
        const specs = [
            { id: `global_${meshId}_positions`, data: positionData },
            { id: `global_${meshId}_normals`, data: normalData },
            { id: `global_${meshId}_uvs`, data: uvData }
        ]
        const format = 'rgba32f'
        const gpuFormat = 'rgba32float'

        const writeData = (handle, data, gpuFormat) => {
            // Calculate bytes per row (must be aligned to 256 bytes for WebGPU)
            const bytesPerPixel = gpuFormat === 'rgba32float' ? 16 : 8
            const unalignedBytesPerRow = width * bytesPerPixel
            const bytesPerRow = Math.ceil(unalignedBytesPerRow / 256) * 256

            // If alignment padding is needed, create padded buffer
            let uploadData = data
            if (bytesPerRow !== unalignedBytesPerRow) {
                const paddedData = new Float32Array((bytesPerRow / 4) * height)
                const srcRowFloats = width * 4
                const dstRowFloats = bytesPerRow / 4
                for (let y = 0; y < height; y++) {
                    paddedData.set(data.subarray(y * srcRowFloats, (y + 1) * srcRowFloats), y * dstRowFloats)
                }
                uploadData = paddedData
            }

            device.queue.writeTexture(
                { texture: handle },
                uploadData,
                { bytesPerRow, rowsPerImage: height },
                { width, height }
            )
        }

        const usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST |
            GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.STORAGE_BINDING
        const createdHandles = []
        const staged = []
        const inPlace = []
        try {
            for (let i = 0; i < specs.length; i++) {
                const { id, data } = specs[i]
                const existing = this.textures.get(id)
                if (!canReuseFloatTexture(existing, width, height, usage)) {
                    const handle = device.createTexture({
                        size: { width, height, depthOrArrayLayers: 1 },
                        format: gpuFormat,
                        usage
                    })
                    appendOwnArrayItem(createdHandles, handle)
                    const view = handle.createView()
                    writeData(handle, data, gpuFormat)
                    appendOwnArrayItem(staged, {
                        id,
                        existing,
                        entry: { handle, view, width, height, format, gpuFormat, usage }
                    })
                } else {
                    appendOwnArrayItem(inPlace, { handle: existing.handle, data, gpuFormat })
                }
            }
            for (let i = 0; i < inPlace.length; i++) {
                const { handle, data, gpuFormat } = inPlace[i]
                writeData(handle, data, gpuFormat)
            }
        } catch (err) {
            for (let i = 0; i < createdHandles.length; i++) {
                try {
                    createdHandles[i].destroy()
                } catch {
                    // Preserve original mesh upload error.
                }
            }
            throw err
        }

        for (let i = 0; i < staged.length; i++) {
            const { id, existing, entry } = staged[i]
            if (existing) this.destroyTexture(id)
            this.textures.set(id, entry)
        }

        return { success: true, vertexCount }
    }

    /**
     * Upload a CPU-side Float32Array as a 2D RGBA32F texture.
     * @param {string} id - Texture identifier
     * @param {Float32Array} data - RGBA float data (width * height * 4 elements)
     * @param {number} width - Texture width
     * @param {number} height - Texture height
     */
    uploadDataTexture(id, data, width, height) {
        const device = this.device
        const bytesPerRow = width * 4 * 4  // 4 channels * 4 bytes per float
        const alignedBytesPerRow = Math.ceil(bytesPerRow / 256) * 256

        let uploadData = data
        if (alignedBytesPerRow !== bytesPerRow) {
            const srcRowFloats = width * 4
            const dstRowFloats = alignedBytesPerRow / 4
            const paddedData = new Float32Array(dstRowFloats * height)
            for (let y = 0; y < height; y++) {
                paddedData.set(data.subarray(y * srcRowFloats, (y + 1) * srcRowFloats), y * dstRowFloats)
            }
            uploadData = paddedData
        }

        const existing = this.textures.get(id)
        const usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
        if (!canReuseFloatTexture(existing, width, height, usage)) {
            const handle = device.createTexture({
                size: [width, height],
                format: 'rgba32float',
                usage
            })
            let view
            try {
                view = handle.createView()
                device.queue.writeTexture(
                    { texture: handle },
                    uploadData,
                    { bytesPerRow: alignedBytesPerRow, rowsPerImage: height },
                    { width, height }
                )
            } catch (err) {
                try {
                    handle.destroy()
                } catch {
                    // Preserve original data texture upload error.
                }
                throw err
            }
            if (existing) this.destroyTexture(id)
            this.textures.set(id, {
                handle, width, height, format: 'rgba32float', gpuFormat: 'rgba32float', usage, view
            })
        } else {
            device.queue.writeTexture(
                { texture: existing.handle },
                uploadData,
                { bytesPerRow: alignedBytesPerRow, rowsPerImage: height },
                { width, height }
            )
        }
    }

    /**
     * Move a texture record from one id to another, for a host upload that
     * changes key (CanvasRenderer.moveState()). A texture under the new id
     * is destroyed first.
     * @param {string} fromId
     * @param {string} toId
     * @returns {boolean} False when no texture has `fromId`
     */
    moveTexture(fromId, toId) {
        const tex = this.textures.get(fromId)
        if (!tex || fromId === toId) return false
        if (this.textures.has(toId)) this.destroyTexture(toId)
        this.textures.set(toId, tex)
        this.textures.delete(fromId)
        return true
    }

    /**
     * Update a texture from an external source (video, image, canvas).
     * This is used for media input effects that need to display camera/video content.
     * @param {string} id - Texture ID
     * @param {HTMLVideoElement|HTMLImageElement|HTMLCanvasElement|OffscreenCanvas|ImageBitmap|VideoFrame} source - Borrowed media source
     * @param {object} [options] - Update options
     * @param {boolean} [options.flipY=true] - Whether to flip the Y axis
     * @param {CanvasRenderingContext2D} [options.context2d] - The source
     *   canvas's 2D context, when the caller holds one
     * @returns {{ width: number, height: number }} Source dimensions
     *
     * Must stay synchronous to match WebGL2Backend and the documented
     * CanvasRenderer contract: callers read `.width`/`.height` off the return
     * value to publish the source's intrinsic size (e.g. synth/media's
     * imageSize uniform). Declaring this `async` returned a Promise instead,
     * so those reads silently yielded undefined on WebGPU. Every write below
     * is a queue submission, so there is nothing to await.
     * VideoFrame crop, display size, rotation, color and alpha follow external
     * image copy semantics. The caller owns the frame and may close it after
     * submission returns; this method neither retains nor closes its handle.
     */
    updateTextureFromSource(id, source, options = {}) {
        let tex = this.textures.get(id)

        // Get source dimensions
        let width, height
        if (typeof VideoFrame === 'function' && source instanceof VideoFrame) {
            width = source.displayWidth
            height = source.displayHeight
        } else if (typeof HTMLVideoElement === 'function' && source instanceof HTMLVideoElement) {
            width = source.videoWidth
            height = source.videoHeight
        } else if (typeof HTMLImageElement === 'function' && source instanceof HTMLImageElement) {
            width = source.naturalWidth || source.width
            height = source.naturalHeight || source.height
        } else if (isCanvasSource(source) || (typeof ImageBitmap === 'function' && source instanceof ImageBitmap)) {
            width = source.width
            height = source.height
        } else {
            console.warn(`[updateTextureFromSource] Unknown source type for ${id}`)
            return { width: 0, height: 0 }
        }

        if (width === 0 || height === 0) {
            return { width: 0, height: 0 }
        }

        const opts = options && typeof options === 'object' && !Array.isArray(options) ? options : null
        const flipY = !(opts && Object.hasOwn(opts, 'flipY') && opts.flipY === false)
        const optContext2d = opts && Object.hasOwn(opts, 'context2d') ? opts.context2d : undefined

        // A program that declares `gamut p3` decodes its media in Display P3
        // (gamutOf, which the pipeline sets). Camera frames and a 2D
        // canvas whose context is srgb keep the default upload.
        if (this.gamutOf?.() === 'p3' && decodesInDisplayP3(source, optContext2d)) {
            const p3Context2d = optContext2d?.canvas === source ? optContext2d : null
            const uploaded = this._uploadDisplayP3(id, source, width, height, flipY, p3Context2d)
            if (uploaded) return uploaded
        }

        // Create texture if it doesn't exist, if dimensions changed, or if a
        // Display P3 upload left a float texture in its place
        const existing = tex
        const needsCreate = !existing || existing.width !== width || existing.height !== height || existing.displayP3
        let newTexture = null

        try {
            if (needsCreate) {
                const usage = GPUTextureUsage.TEXTURE_BINDING |
                              GPUTextureUsage.COPY_DST |
                              GPUTextureUsage.RENDER_ATTACHMENT
                newTexture = this.device.createTexture({
                    size: { width, height, depthOrArrayLayers: 1 },
                    format: 'rgba8unorm',
                    usage
                })

                const view = newTexture.createView()

                tex = {
                    handle: newTexture,
                    view,
                    width,
                    height,
                    format: 'rgba8',
                    gpuFormat: 'rgba8unorm',
                    usage,
                    isExternal: true
                }
            }

            // A 2D canvas keeps premultiplied pixels. WebGL2's texImage2D uploads
            // them unpremultiplied byte-for-byte as getImageData returns them,
            // while copyExternalImageToTexture unpremultiplies on the GPU and
            // rounds low-alpha texels differently. A canvas created with
            // willReadFrequently keeps its pixels in CPU memory, so upload it from
            // getImageData and both backends sample the same bytes. GPU-backed
            // canvases stay on copyExternalImageToTexture, which avoids a GPU
            // readback on every upload.
            // The caller hands over the 2D context. Asking the canvas for one
            // here created a 2D context on a canvas that had none yet, and a
            // canvas keeps the first context type it gets, so the renderer that
            // owned it could no longer take a WebGPU or WebGL2 context.
            const context2d = optContext2d?.canvas === source ? optContext2d : null
            if (context2d?.getContextAttributes?.().willReadFrequently) {
                const pixels = context2d.getImageData(0, 0, width, height).data
                const rowBytes = width * 4
                let data = pixels
                if (flipY) {
                    data = new Uint8Array(pixels.length)
                    for (let row = 0; row < height; row++) {
                        const from = (height - 1 - row) * rowBytes
                        data.set(pixels.subarray(from, from + rowBytes), row * rowBytes)
                    }
                }
                this.device.queue.writeTexture(
                    { texture: tex.handle },
                    data,
                    { bytesPerRow: rowBytes, rowsPerImage: height },
                    { width, height }
                )
            } else {
                // Use copyExternalImageToTexture for efficient video/image upload
                try {
                    this.device.queue.copyExternalImageToTexture(
                        { source, flipY },
                        { texture: tex.handle },
                        { width, height }
                    )
                } catch (err) {
                    // A canvas without a rendering context has no pixels and cannot
                    // be copied. WebGL2 uploads it as transparent black; so does this.
                    if (!isCanvasSource(source) || err?.name !== 'OperationError') throw err
                    this.device.queue.writeTexture(
                        { texture: tex.handle },
                        new Uint8Array(width * height * 4),
                        { bytesPerRow: width * 4, rowsPerImage: height },
                        { width, height }
                    )
                }
            }
        } catch (err) {
            if (newTexture) {
                try {
                    newTexture.destroy()
                } catch {
                    // Preserve original source texture upload error.
                }
            }
            throw err
        }

        if (needsCreate) {
            if (existing) this.destroyTexture(id)
            this.textures.set(id, tex)
        }

        return { width, height }
    }


    /**
     * Upload a source in Display P3, for a program that declares `gamut p3`.
     * Stage still images and willReadFrequently canvases using decoded
     * Display P3 pixels. Other sources use an external image copy. A render
     * pass converts the staging texture to extended sRGB in the 16-bit float
     * media texture so colors outside sRGB stay.
     * @private
     */
    _uploadDisplayP3(id, source, width, height, flipY, context2d) {
        let pixels
        if (context2d?.getContextAttributes?.().willReadFrequently) {
            const image = context2d.getImageData(0, 0, width, height, { colorSpace: DISPLAY_P3 })
            if (image.colorSpace !== DISPLAY_P3) return null
            pixels = image.data
        } else {
            // An external copy can clip a photo to sRGB before converting it.
            pixels = decodePhotoRgba8(source, width, height, DISPLAY_P3)
        }
        const stagingFormat = pixels ? 'rgba8unorm' : 'rgba16float'
        const existing = this.textures.get(id)
        const needsCreate = !existing || existing.width !== width || existing.height !== height || existing.displayP3?.stagingFormat !== stagingFormat
        let newHandle = null
        let newStaging = null
        let targetTex = existing

        try {
            if (needsCreate) {
                const usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT
                newHandle = this.device.createTexture({ size: { width, height, depthOrArrayLayers: 1 }, format: 'rgba16float', usage })
                newStaging = this.device.createTexture({ size: { width, height, depthOrArrayLayers: 1 }, format: stagingFormat, usage })
                const view = newHandle.createView()
                const stagingView = newStaging.createView()
                targetTex = {
                    handle: newHandle,
                    view,
                    width,
                    height,
                    format: 'rgba16f',
                    gpuFormat: 'rgba16float',
                    usage,
                    isExternal: true,
                    displayP3: { staging: newStaging, stagingView, stagingFormat }
                }
            }

            const { staging } = targetTex.displayP3
            if (pixels) {
                const data = rgba8UploadBytes(pixels, width, height, flipY)
                this.device.queue.writeTexture({ texture: staging }, data, { bytesPerRow: width * 4, rowsPerImage: height }, { width, height })
            } else {
                try {
                    this.device.queue.copyExternalImageToTexture(
                        { source, flipY },
                        { texture: staging, colorSpace: 'display-p3' },
                        { width, height }
                    )
                } catch (err) {
                    // As the default upload does: a canvas that cannot be read uploads as transparent black.
                    if (!isCanvasSource(source) || err?.name !== 'OperationError') throw err
                    this.device.queue.writeTexture({ texture: staging }, new Uint16Array(width * height * 4), { bytesPerRow: width * 8, rowsPerImage: height }, { width, height })
                }
            }

            // The conversion to extended sRGB, texel for texel.
            this._mediaDisplayP3Pipeline ??= this._createMediaDisplayP3Pipeline()
            const bindGroup = this.device.createBindGroup({
                layout: this._mediaDisplayP3Pipeline.getBindGroupLayout(0),
                entries: [{ binding: 0, resource: targetTex.displayP3.stagingView }]
            })
            const encoder = this.device.createCommandEncoder()
            const pass = encoder.beginRenderPass({
                colorAttachments: [{ view: targetTex.view, clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' }]
            })
            pass.setPipeline(this._mediaDisplayP3Pipeline)
            pass.setBindGroup(0, bindGroup)
            pass.draw(3, 1, 0, 0)
            pass.end()
            this.queue.submit([encoder.finish()])
        } catch (err) {
            if (newStaging) {
                try {
                    newStaging.destroy()
                } catch {
                    // Preserve original Display P3 upload error.
                }
            }
            if (newHandle) {
                try {
                    newHandle.destroy()
                } catch {
                    // Preserve original Display P3 upload error.
                }
            }
            throw err
        }

        if (needsCreate) {
            if (existing) this.destroyTexture(id)
            this.textures.set(id, targetTex)
        }
        return { width, height }
    }

    /** @private The render pipeline that converts a Display P3 staging texture to extended sRGB. */
    _createMediaDisplayP3Pipeline() {
        const code = `
            @vertex
            fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
                var points = array<vec2<f32>, 3>(vec2<f32>(-1.0, -1.0), vec2<f32>(3.0, -1.0), vec2<f32>(-1.0, 3.0));
                return vec4<f32>(points[i], 0.0, 1.0);
            }
            @group(0) @binding(0) var src: texture_2d<f32>;
            ${MEDIA_DISPLAY_P3_WGSL}
            @fragment
            fn fs(@builtin(position) position: vec4<f32>) -> @location(0) vec4<f32> {
                let p3 = textureLoad(src, vec2<u32>(position.xy), 0);
                return vec4<f32>(nmDisplayP3ToSrgb(p3.rgb), p3.a);
            }
        `
        const module = this.device.createShaderModule({ code })
        return this.device.createRenderPipeline({
            layout: 'auto',
            vertex: { module, entryPoint: 'vs' },
            fragment: { module, entryPoint: 'fs', targets: [{ format: 'rgba16float' }] },
            primitive: { topology: 'triangle-list' }
        })
    }

    /**
     * Copy one texture to another (blit operation).
     * Used for surface copy operations.
     * @param {string} srcId - Source texture ID
     * @param {string} dstId - Destination texture ID
     */
    copyTexture(srcId, dstId) {
        const srcTex = this.textures.get(srcId)
        const dstTex = this.textures.get(dstId)

        if (!srcTex || !dstTex) {
            console.warn(`[copyTexture] Missing texture: src=${srcId} (${!!srcTex}), dst=${dstId} (${!!dstTex})`)
            return
        }

        const srcFormat = srcTex.gpuFormat || this.resolveFormat(srcTex.format || 'rgba16float')
        const dstFormat = dstTex.gpuFormat || this.resolveFormat(dstTex.format || 'rgba16float')
        const srcUsage = typeof srcTex.usage === 'number'
            ? srcTex.usage
            : (typeof srcTex.handle?.usage === 'number' ? srcTex.handle.usage : 0)
        const dstUsage = typeof dstTex.usage === 'number'
            ? dstTex.usage
            : (typeof dstTex.handle?.usage === 'number' ? dstTex.handle.usage : 0)
        const hasUsageEnum = typeof GPUTextureUsage !== 'undefined'
        const missingCopySrc = hasUsageEnum && srcUsage !== 0 && (srcUsage & GPUTextureUsage.COPY_SRC) === 0
        const missingCopyDst = hasUsageEnum && dstUsage !== 0 && (dstUsage & GPUTextureUsage.COPY_DST) === 0
        const incompatible = srcFormat !== dstFormat || missingCopySrc || missingCopyDst

        if (srcTex.is3D || dstTex.is3D) {
            // The resample pass only accepts 2D textures.
            if (!srcTex.is3D || !dstTex.is3D || incompatible ||
                srcTex.width !== dstTex.width || srcTex.height !== dstTex.height ||
                srcTex.depth !== dstTex.depth ||
                !Number.isInteger(srcTex.depth) || srcTex.depth <= 0) {
                console.warn(
                    `[copyTexture] Incompatible 3D texture copy: src=${srcId} (${srcTex.width}x${srcTex.height}x${srcTex.depth ?? 1} ${srcFormat}), ` +
                    `dst=${dstId} (${dstTex.width}x${dstTex.height}x${dstTex.depth ?? 1} ${dstFormat})`
                )
                return
            }
            const commandEncoder = this.device.createCommandEncoder()
            commandEncoder.copyTextureToTexture(
                { texture: srcTex.handle },
                { texture: dstTex.handle },
                [srcTex.width, srcTex.height, srcTex.depth]
            )
            this.device.queue.submit([commandEncoder.finish()])
            return
        }

        // Dimension-, format-, mip-, or usage-incompatible 2D copies need the
        // resample pass; copyTextureToTexture requires identical size/format
        // and COPY_SRC / COPY_DST usage flags.
        if (srcTex.width !== dstTex.width || srcTex.height !== dstTex.height ||
            srcTex.mipLevels > 1 || dstTex.mipLevels > 1 || incompatible) {
            this.copyTextureScaled(srcId, dstId)
            return
        }

        // Create a command encoder for the copy operation
        const commandEncoder = this.device.createCommandEncoder()

        commandEncoder.copyTextureToTexture(
            { texture: srcTex.handle },
            { texture: dstTex.handle },
            [srcTex.width, srcTex.height, 1]
        )

        // Submit immediately
        this.device.queue.submit([commandEncoder.finish()])
    }

    /**
     * Get or create a render pipeline for the shared resample shader.
     * Uses layout:'auto' so the fsMip variant (which ignores the dims uniform)
     * only binds its texture. Cached per gpu format + entry point.
     * @param {string} gpuFormat - Destination color attachment format
     * @param {string} entryPoint - 'fsMip' or 'fsScale'
     * @returns {GPURenderPipeline}
     */
    getResamplePipeline(gpuFormat, entryPoint) {
        const key = `${gpuFormat}|${entryPoint}`
        let pipeline = this.resamplePipelines?.get(key)
        if (!pipeline) {
            if (!this.resamplePipelines) {
                this.resamplePipelines = new Map()
                this.resampleModule = this.device.createShaderModule({ code: RESAMPLE_WGSL })
            }
            pipeline = this.device.createRenderPipeline({
                layout: 'auto',
                vertex: { module: this.resampleModule, entryPoint: 'vs' },
                fragment: {
                    module: this.resampleModule,
                    entryPoint,
                    targets: [{ format: gpuFormat }]
                },
                primitive: { topology: 'triangle-list' }
            })
            this.resamplePipelines.set(key, pipeline)
        }
        return pipeline
    }

    /**
     * Copy one texture into another, resampling when the dimensions differ.
     * The destination must be a 2D renderable texture. If the source has a mip
     * chain, only level 0 is copied (chains are regenerated by generateMipmaps).
     * @param {string} srcId - Source texture id
     * @param {string} dstId - Destination texture id
     */
    copyTextureScaled(srcId, dstId) {
        const srcTex = this.textures.get(srcId)
        const dstTex = this.textures.get(dstId)
        if (!srcTex || !dstTex || dstTex.is3D) {
            console.warn(`[copyTextureScaled] Incompatible textures: src=${srcId}, dst=${dstId}`)
            return
        }

        const srcView = srcTex.renderView || srcTex.view
        const dstFormat = dstTex.gpuFormat || this.resolveFormat(dstTex.format || 'rgba16float')
        const pipeline = this.getResamplePipeline(dstFormat, 'fsScale')

        // dims = [srcWidth, srcHeight, dstWidth, dstHeight]
        const dimsBuffer = this.device.createBuffer({
            size: 16,
            usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
        })
        try {
            this.device.queue.writeBuffer(dimsBuffer, 0, new Float32Array([
                srcTex.width, srcTex.height, dstTex.width, dstTex.height
            ]))

            const entries = [
                { binding: 0, resource: srcView },
                { binding: 1, resource: { buffer: dimsBuffer } }
            ]

            const encoder = this.device.createCommandEncoder()
            const renderPass = encoder.beginRenderPass({
                colorAttachments: [{
                    view: dstTex.renderView || dstTex.view,
                    clearValue: { r: 0, g: 0, b: 0, a: 0 },
                    loadOp: 'clear',
                    storeOp: 'store'
                }]
            })
            renderPass.setPipeline(pipeline)
            renderPass.setBindGroup(0, this.device.createBindGroup({
                layout: pipeline.getBindGroupLayout(0),
                entries
            }))
            renderPass.draw(3)
            renderPass.end()
            this.device.queue.submit([encoder.finish()])
        } finally {
            dimsBuffer.destroy()
        }
    }

    /**
     * Regenerate the mip chain of mipmapped 2D textures from level 0.
     * Called by the Pipeline after each frame's passes for every texture
     * authored with `mipmaps: true`. Each level renders a nearest blit
     * of the previous level into that level's single-mip view. Textures
     * without a mip chain are skipped.
     * @param {string[]} ids - Texture ids to regenerate
     */
    generateMipmaps(ids) {
        const resolvedIds = []
        if (Array.isArray(ids)) {
            const len = safeArrayLength(ids)
            for (let i = 0; i < len; i++) {
                if (Object.hasOwn(ids, i)) appendOwnArrayItem(resolvedIds, ids[i])
            }
        } else if (ids instanceof Set) {
            for (const id of Set.prototype.values.call(ids)) {
                appendOwnArrayItem(resolvedIds, id)
            }
        } else {
            return
        }

        for (let idx = 0; idx < resolvedIds.length; idx++) {
            const id = resolvedIds[idx]
            const tex = this.textures.get(id)
            if (!tex || !tex.mipmaps || tex.is3D || !tex.mipViews) continue

            const dstFormat = tex.gpuFormat || this.resolveFormat(tex.format || 'rgba16float')
            const pipeline = this.getResamplePipeline(dstFormat, 'fsMip')

            for (let level = 1; level < tex.mipLevels; level++) {
                // Cache the per-level bind group on the texture record: the
                // source view and layout are fixed for the texture lifetime,
                // so recreating it every frame would be a per-frame
                // allocation in the render loop.
                if (!tex.mipBindGroups) tex.mipBindGroups = new Array(tex.mipLevels)
                let bindGroup = Object.hasOwn(tex.mipBindGroups, level) ? tex.mipBindGroups[level] : undefined
                if (!bindGroup) {
                    bindGroup = this.device.createBindGroup({
                        layout: pipeline.getBindGroupLayout(0),
                        entries: [
                            { binding: 0, resource: tex.mipViews[level - 1] }
                        ]
                    })
                    Object.defineProperty(tex.mipBindGroups, level, {
                        __proto__: null,
                        value: bindGroup,
                        enumerable: true,
                        writable: true,
                        configurable: true
                    })
                }

                const encoder = this.device.createCommandEncoder()
                const renderPass = encoder.beginRenderPass({
                    colorAttachments: [{
                        view: tex.mipViews[level],
                        clearValue: { r: 0, g: 0, b: 0, a: 0 },
                        loadOp: 'clear',
                        storeOp: 'store'
                    }]
                })
                renderPass.setPipeline(pipeline)
                renderPass.setViewport(0, 0, mipLevelSize(tex.width, level), mipLevelSize(tex.height, level), 0, 1)
                renderPass.setBindGroup(0, bindGroup)
                renderPass.draw(3)
                renderPass.end()
                this.device.queue.submit([encoder.finish()])
            }
        }
    }

    /** Box-filter the scene's dedicated environment or probe mip chain. */
    generateSceneSpecularMipmaps(id, firstFace = 0, faceCount = 1) {
        const tex = this.textures.get(id)
        if (!tex?.mipmaps) return
        const pipeline = this.getResamplePipeline(tex.gpuFormat, 'fsBoxMip')
        const encoder = this.commandEncoder || this.device.createCommandEncoder()
        const baseFace = Number.isFinite(firstFace) ? Math.trunc(firstFace) : 0
        const faces = tex.cube ? faceCount : 1
        if (!tex.sceneMipBindGroups) tex.sceneMipBindGroups = new Map()
        for (let offset = 0; offset < faces; offset++) {
            const face = tex.cube ? (((baseFace + offset) % 6) + 6) % 6 : 0
            const views = tex.cube ? tex.mipFaceViews[face] : tex.mipViews
            for (let level = 1; level < tex.mipLevels; level++) {
                const key = face * tex.mipLevels + level
                let bindGroup = tex.sceneMipBindGroups.get(key)
                if (!bindGroup) {
                    bindGroup = this.device.createBindGroup({
                        layout: pipeline.getBindGroupLayout(0),
                        entries: [{ binding: 0, resource: views[level - 1] }]
                    })
                    tex.sceneMipBindGroups.set(key, bindGroup)
                }
                const pass = encoder.beginRenderPass({
                    colorAttachments: [{
                        view: views[level],
                        loadOp: 'clear',
                        storeOp: 'store'
                    }]
                })
                pass.setPipeline(pipeline)
                pass.setBindGroup(0, bindGroup)
                pass.draw(3)
                pass.end()
            }
        }
        if (!this.commandEncoder) this.device.queue.submit([encoder.finish()])
    }

    /**
     * Clear a texture to transparent black.
     * Used to clear surfaces when chains are deleted.
     * @param {string} id - Texture ID
     */
    clearTexture(id) {
        const tex = this.textures.get(id)

        if (!tex) {
            return
        }

        // Create a command encoder for the clear operation
        const commandEncoder = this.device.createCommandEncoder()

        // Begin a render pass that clears to transparent black
        const renderPass = commandEncoder.beginRenderPass({
            colorAttachments: [{
                view: tex.renderView || tex.view,
                clearValue: { r: 0, g: 0, b: 0, a: 0 },
                loadOp: 'clear',
                storeOp: 'store'
            }]
        })

        renderPass.end()

        // Submit immediately
        this.device.queue.submit([commandEncoder.finish()])
    }

    /**
     * Record a missing render target as a structured diagnostic, matching the
     * WebGL2 backend. The console warning at each call site is unchanged; the
     * record is deduplicated per kind|output|pass so per-frame rendering
     * cannot grow it unboundedly.
     * @param {'mrt'|'storage-surface'|'copy-output'} kind
     * @param {string|null} outputId
     * @param {string|null} passId
     */
    _recordMissingRenderTarget(kind, outputId, passId) {
        if (!this._warnedMissingRenderTargets) this._warnedMissingRenderTargets = new Set()
        const key = `${kind}|${outputId}|${passId}`
        if (this._warnedMissingRenderTargets.has(key)) return
        this._warnedMissingRenderTargets.add(key)
        this.diagnostics.add({
            code: DIAGNOSTIC_CODES.MISSING_RENDER_TARGET,
            backend: 'webgpu',
            stage: 'render',
            kind,
            pass: passId,
            output: outputId
        })
    }

    /**
     * Resolve the WGSL shader source from a program spec.
     * Looks for sources in order: wgsl, non-GLSL source, non-GLSL fragment
     */
    resolveWGSLSource(spec) {
        if (!isPlainRecord(spec)) return null

        // Prefer explicit WGSL source
        const wgsl = ownProp(spec, 'wgsl')
        if (wgsl) return wgsl

        // Fall back to generic source field when it is not GLSL
        const source = ownProp(spec, 'source')
        if (source && !isGLSLSource(source)) {
            return source
        }

        // For fragment shaders, might be under 'fragment' key
        const fragment = ownProp(spec, 'fragment')
        if (fragment && !isGLSLSource(fragment)) {
            return fragment
        }

        return null
    }

    async compileProgram(id, spec) {
        const program = await this.buildProgram(id, spec)
        await this.checkBuildDevice()
        this.programs.set(id, program)
        return program
    }

    assertDeviceAlive() {
        if (this._buildLoss) throw this._buildLoss
    }

    // Some implementations resolve the last pipeline with an unusable handle
    // just before delivering device.lost. Yield once per batch before handing
    // its programs to a frame.
    async checkBuildDevice() {
        if (this.device.lost) await new Promise(resolve => setTimeout(resolve, 0))
        this.assertDeviceAlive()
    }

    cancelBuilds(error) {
        this._buildLoss = error
        for (const reject of ownItems(this._building || [])) reject(error)
        this._building?.clear()
    }

    // All modules must pass validation before even the fastest program can
    // ask for a pipeline. Failed sources still report in graph order.
    beginBuild(count) {
        let finish
        const checked = new Promise(resolve => { finish = resolve })
        return {
            failed: () => finish(false),
            ready() {
                if (--count === 0) finish(true)
                return checked
            }
        }
    }

    // One device-loss listener covers all in-flight module and pipeline builds.
    // A settled build must not leave a handler on a long-lived device promise.
    async buildProgram(id, spec, batch) {
        return this._duringBuild(() => this._buildProgram(id, spec, batch), batch)
    }

    // A new winding needs another raster pipeline, but the vertex and
    // fragment modules are identical. Do not expose an unresolved cache
    // entry to a frame still drawing the accepted tree.
    async prepareGeometryTargets(id, program, targets) {
        const candidate = { ...program, pipelineCache: new Map() }
        MAP_FOR_EACH.call(program.pipelineCache, (pipeline, key) => MAP_SET.call(candidate.pipelineCache, key, pipeline))
        const targetLen = safeArrayLength(targets)
        await this._duringBuild(() => {
            const jobs = []
            for (let i = 0; i < targetLen; i++) {
                if (!Object.hasOwn(targets, i)) continue
                const target = targets[i]
                if (!isPlainRecord(target)) continue
                const rawFormats = ownProp(target, 'formats')
                const formatLen = safeArrayLength(rawFormats)
                const formats = []
                for (let j = 0; j < formatLen; j++) {
                    if (!Object.hasOwn(rawFormats, j)) continue
                    appendOwnArrayItem(formats, this.resolveFormat(rawFormats[j]))
                }
                const targetOpts = {
                    blend: ownProp(target, 'blend'),
                    topology: ownProp(target, 'topology'),
                    depth: ownProp(target, 'depth'),
                    depthWrite: ownProp(target, 'depthWrite'),
                    cullMode: ownProp(target, 'cullMode'),
                    formats
                }
                appendOwnArrayItem(jobs, this.resolveMRTRenderPipeline(candidate, targetOpts, id))
            }
            return Promise.all(ownItems(jobs))
        })
        return () => {
            MAP_FOR_EACH.call(candidate.pipelineCache, (pipeline, key) => {
                if (!program.pipelineCache.has(key)) MAP_SET.call(program.pipelineCache, key, pipeline)
            })
        }
    }

    async _duringBuild(start, batch) {
        this.assertDeviceAlive()
        if (!this._building) {
            this._building = new Set()
            this.device.lost?.then(info => {
                this.cancelBuilds(new Error(`WebGPU device lost: ${info?.message || info?.reason || 'unknown reason'}`))
            })
        }
        let cancel
        const lost = new Promise((_, reject) => { cancel = reject })
        this._building.add(cancel)
        try {
            const program = await Promise.race([start(), lost])
            this.assertDeviceAlive()
            return program
        } catch (error) {
            batch?.failed()
            throw error
        } finally {
            this._building.delete(cancel)
        }
    }

    async _buildProgram(id, spec, batch) {
        const source = this.resolveWGSLSource(spec)

        if (!source) {
            const keys = isPlainRecord(spec) ? joinOwnStrings(Object.keys(spec), ', ') : ''
            throw new ShaderDiagnostic({
                code: 'ERR_NO_WGSL_SOURCE',
                backend: 'webgpu',
                stage: 'missing-source',
                program: id,
                detail: `No WGSL shader source found for program '${id}'. Available keys: ${keys}`
            })
        }

        // Snapshot own spec properties once (never re-reading getters or inheriting Object.prototype)
        const rawDefines = ownProp(spec, 'defines')
        const rawVertexWGSL = ownProp(spec, 'vertexWGSL')
        const vertexWGSL = rawVertexWGSL || ownProp(spec, 'vertexWgsl')
        const processedSource = this.injectDefines(source, isPlainRecord(rawDefines) ? rawDefines : null)

        // Detect entry point names from comment-stripped source
        const detectedEntryPoints = this.detectEntryPoints(processedSource)
        const hasComputeEntry = detectedEntryPoints.compute !== null
        const hasFragmentEntry = detectedEntryPoints.fragment !== null
        const enhancedSpec = {
            fragmentEntryPoint: detectedEntryPoints.fragment || ownProp(spec, 'fragmentEntryPoint'),
            vertexEntryPoint: detectedEntryPoints.vertex || ownProp(spec, 'vertexEntryPoint'),
            computeEntryPoint: detectedEntryPoints.compute || ownProp(spec, 'computeEntryPoint'),
            entryPoint: ownProp(spec, 'entryPoint'),
            vertexWGSL,
            targets: ownProp(spec, 'targets'),
            blend: ownProp(spec, 'blend'),
            topology: ownProp(spec, 'topology'),
            perBindingUniforms: ownProp(spec, 'perBindingUniforms'),
            uniformLayout: ownProp(spec, 'uniformLayout')
        }

        // IMPORTANT: If shader has @compute but no @fragment, ALWAYS compile as compute
        // This handles cases where definition says "render" but WGSL is a compute shader
        if (hasComputeEntry && !hasFragmentEntry) {
            return this.compileComputeProgram(id, processedSource, enhancedSpec, batch)
        }

        // If shader has @fragment, compile as render (even if it also has @compute)
        if (hasFragmentEntry) {
            return this.compileRenderProgram(id, processedSource, enhancedSpec, batch)
        }

        // Fallback: compile as render
        return this.compileRenderProgram(id, processedSource, enhancedSpec, batch)
    }

    /**
     * Delete a compiled program that no graph renders with. Destroys the
     * program's pipelines and shader modules; WebGPU destroy() is idempotent,
     * so a program released twice (retention handback, then prune) is safe.
     * The backend's shared default vertex module outlives individual
     * programs and is never destroyed here.
     * @param {object} program - An entry of this.programs
     */
    releaseProgram(program) {
        if (!program) return
        if (program.pipelineCache instanceof Map) {
            for (const pipeline of program.pipelineCache.values()) pipeline?.destroy?.()
            program.pipelineCache.clear()
        }
        if (program.pipelines instanceof Map) {
            for (const pipeline of program.pipelines.values()) pipeline?.destroy?.()
            program.pipelines.clear()
        }
        if (program.pipeline) {
            program.pipeline.destroy?.()
            program.pipeline = null
        }
        if (program.module && program.module !== this.defaultVertexModule) {
            program.module.destroy?.()
        }
        if (program.fragmentModule && program.fragmentModule !== this.defaultVertexModule) {
            program.fragmentModule.destroy?.()
        }
        if (program.vertexModule && program.vertexModule !== this.defaultVertexModule) {
            program.vertexModule.destroy?.()
        }
    }

    _skipBalancedParens(source, openIndex) {
        return skipBalancedParens(source, openIndex)
    }

    _scanWgslEntryPoints(strippedSource) {
        return scanWgslEntryPoints(strippedSource)
    }

    /**
     * Detect entry point names from WGSL source.
     * Looks for @vertex fn name and @fragment fn name patterns.
     */
    detectEntryPoints(source) {
        const result = { vertex: null, fragment: null, compute: null }
        const stripped = this.stripWGSLComments(source)
        for (const entry of ownItems(this._scanWgslEntryPoints(stripped))) {
            if (result[entry.stage] === null) {
                result[entry.stage] = entry.name
            }
        }
        return result
    }

    /**
     * Parse which bindings are used by each entry point in a multi-entry-point shader.
     * Returns a Map of entryPoint -> Set of binding indices.
     */
    parseEntryPointBindings(source, bindings) {
        const entryPointBindings = new Map()
        // Resources used in helper functions are part of the selected entry's
        // auto layout too. Comments must not introduce a resource or call edge.
        source = this.stripWGSLComments(source)
        const functionBodies = new Map()
        const functionRegex = /\bfn\s+(\w+)\s*\(/g
        let functionMatch
        while ((functionMatch = functionRegex.exec(source)) !== null) {
            const parametersStart = functionRegex.lastIndex
            let parametersEnd = parametersStart
            let parentheses = 1
            for (; parametersEnd < source.length && parentheses > 0; parametersEnd++) {
                if (source[parametersEnd] === '(') parentheses++
                else if (source[parametersEnd] === ')') parentheses--
            }
            if (parentheses !== 0) continue
            const parameters = new Set()
            const parameterSource = source.slice(parametersStart, parametersEnd - 1)
            const parameterRegex = /(?:^|,)\s*(?:@\w+\s*\([^)]*\)\s*)*([A-Za-z_]\w*)\s*:/g
            for (const parameter of parameterSource.matchAll(parameterRegex)) SET_ADD.call(parameters, parameter[1])
            const openingBrace = source.indexOf('{', parametersEnd)
            if (openingBrace < 0) continue
            const start = openingBrace + 1
            let depth = 1
            let end = start
            for (; end < source.length && depth > 0; end++) {
                if (source[end] === '{') depth++
                else if (source[end] === '}') depth--
            }
            functionBodies.set(functionMatch[1], { body: source.slice(start, end - 1), parameters })
            functionRegex.lastIndex = end
        }

        const bindingByName = new Map()
        forEachOwnItem(bindings, binding => {
            const name = ownProp(binding, 'name')
            if (typeof name === 'string' && Object.hasOwn(binding, 'binding')) bindingByName.set(name, binding.binding)
        })
        const analyzeBody = ({ body, parameters }) => {
            const tokens = body.match(/[A-Za-z_]\w*|\d+\w*|[{}().,:;<>]/g) || []
            const scopes = [new Set()]
            SET_FOR_EACH.call(parameters, name => SET_ADD.call(scopes[0], name))
            const tokenAt = i => i >= 0 && i < tokens.length ? tokens[i] : undefined
            const used = new Set()
            const calls = new Set()
            const forBodyOpens = new Set()
            const forBodyDepths = []
            const declarations = new Set()
            const pendingDeclarations = []
            for (let i = 0; i < tokens.length; i++) {
                const token = tokens[i]
                if (token === ';') {
                    // WGSL local names enter scope after their declaration,
                    // so an initializer can still refer to a global of that name.
                    for (let j = 0; j < pendingDeclarations.length; j++) {
                        const declaration = pendingDeclarations[j]
                        SET_ADD.call(declaration.scope, declaration.name)
                    }
                    pendingDeclarations.length = 0
                    continue
                }
                if (token === 'for' && tokenAt(i + 1) === '(') {
                    let parentheses = 0
                    let end = i + 1
                    for (; end < tokens.length; end++) {
                        if (tokens[end] === '(') parentheses++
                        else if (tokens[end] === ')' && --parentheses === 0) break
                    }
                    if (tokenAt(end + 1) === '{') {
                        appendOwnArrayItem(scopes, new Set())
                        SET_ADD.call(forBodyOpens, end + 1)
                    }
                    continue
                }
                if (token === '{') {
                    appendOwnArrayItem(scopes, new Set())
                    if (forBodyOpens.has(i)) appendOwnArrayItem(forBodyDepths, scopes.length)
                    continue
                }
                if (token === '}') {
                    const closingDepth = scopes.length
                    if (closingDepth > 1) scopes.length--
                    if (forBodyDepths.length && forBodyDepths[forBodyDepths.length - 1] === closingDepth) {
                        scopes.length--
                        forBodyDepths.length--
                    }
                    continue
                }
                if (token === 'let' || token === 'var' || token === 'const') {
                    let nameIndex = i + 1
                    if (token === 'var' && tokenAt(nameIndex) === '<') {
                        let brackets = 1
                        for (nameIndex++; nameIndex < tokens.length && brackets > 0; nameIndex++) {
                            if (tokenAt(nameIndex) === '<') brackets++
                            else if (tokenAt(nameIndex) === '>') brackets--
                        }
                    }
                    const localName = tokenAt(nameIndex)
                    if (localName && /^[A-Za-z_]\w*$/.test(localName)) {
                        SET_ADD.call(declarations, nameIndex)
                        appendOwnArrayItem(pendingDeclarations, { name: localName, scope: scopes[scopes.length - 1] })
                    }
                }
                if (declarations.has(i)) continue
                if (bindingByName.has(token) && tokenAt(i - 1) !== '.') {
                    let shadowed = false
                    for (const scope of ownItems(scopes)) {
                        if (scope.has(token)) {
                            shadowed = true
                            break
                        }
                    }
                    if (!shadowed) SET_ADD.call(used, bindingByName.get(token))
                }
                if (functionBodies.has(token) && tokenAt(i + 1) === '(' && tokenAt(i - 1) !== '.') {
                    SET_ADD.call(calls, token)
                }
            }
            return { used, calls }
        }

        // Find all entry points with their function bodies
        const entries = this._scanWgslEntryPoints(source)
        const entryCount = safeArrayLength(entries)
        for (let i = 0; i < entryCount; i++) {
            if (!Object.hasOwn(entries, i)) continue
            const entry = entries[i]
            const entryPoint = entry.name
            let pos = entry.afterName
            while (pos < source.length && /\s/.test(source[pos])) pos++
            if (source[pos] !== '(') continue
            const paramsEnd = this._skipBalancedParens(source, pos)
            if (paramsEnd < 0) continue
            const openBrace = source.indexOf('{', paramsEnd)
            if (openBrace < 0) continue
            const startIdx = openBrace + 1

            // Find the matching closing brace (simple brace counting)
            let braceCount = 1
            let endIdx = startIdx
            for (let i = startIdx; i < source.length && braceCount > 0; i++) {
                if (source[i] === '{') braceCount++
                else if (source[i] === '}') braceCount--
                endIdx = i
            }

            const reachable = [{ body: source.slice(startIdx, endIdx),
                parameters: functionBodies.get(entryPoint)?.parameters || new Set() }]
            const visited = new Set()
            SET_ADD.call(visited, entryPoint)
            const usedBindings = new Set()
            for (let index = 0; index < reachable.length; index++) {
                const { used, calls } = analyzeBody(reachable[index])
                SET_FOR_EACH.call(used, binding => SET_ADD.call(usedBindings, binding))
                SET_FOR_EACH.call(calls, name => {
                    if (visited.has(name)) return
                    SET_ADD.call(visited, name)
                    appendOwnArrayItem(reachable, functionBodies.get(name))
                })
            }

            entryPointBindings.set(entryPoint, usedBindings)
        }

        return entryPointBindings
    }

    async _linkPipeline(id, create) {
        try {
            return await create()
        } catch (error) {
            this.assertDeviceAlive()
            throw new ShaderDiagnostic({
                code: 'ERR_SHADER_LINK', backend: 'webgpu', stage: 'link',
                program: id, detail: error.message
            })
        }
    }

    // During a build the cache also coalesces identical targets across passes.
    // Only a host changing attachments after compilation needs the synchronous path.
    _makeRenderPipeline(program, key, descriptor, id) {
        const cache = program.pipelineCache
        if (id === undefined) {
            cache.set(key, this.device.createRenderPipeline(descriptor))
        } else {
            const job = this._linkPipeline(id, () => this.device.createRenderPipelineAsync(descriptor))
            cache.set(key, job.then(pipeline => {
                cache.set(key, pipeline)
                return pipeline
            }))
        }
    }

    async compileComputeProgram(id, source, spec, batch) {
        //const _t0 = performance.now()
        const module = this.device.createShaderModule({ code: source })
        //const _tModule = performance.now()
        const compilationInfo = await module.getCompilationInfo()
        //const _tInfo = performance.now()
        const messages = compilationInfo?.messages
        const msgLen = safeArrayLength(messages)
        const errors = []
        const errorLines = []
        for (let i = 0; i < msgLen; i++) {
            if (!Object.hasOwn(messages, i)) continue
            const m = messages[i]
            if (m && m.type === 'error') {
                appendOwnArrayItem(errors, m)
                appendOwnArrayItem(errorLines, `Line ${m.lineNum}: ${m.message}`)
            }
        }

        if (errors.length > 0) {
            throw new ShaderDiagnostic({
                code: 'ERR_SHADER_COMPILE',
                backend: 'webgpu',
                stage: 'compile',
                program: id,
                detail: joinOwnStrings(errorLines, '\n'),
                messages: parseWebGPUCompilationMessages(errors),
                source
            })
        }

        // Parse binding declarations from the shader
        const bindings = this.parseShaderBindings(source)

        // Detect all compute entry points in the shader
        const strippedSource = this.stripWGSLComments(source)
        const scannedEntries = this._scanWgslEntryPoints(strippedSource)
        const entryPoints = []
        for (let i = 0; i < scannedEntries.length; i++) {
            const entry = scannedEntries[i]
            if (entry.stage === 'compute') appendOwnArrayItem(entryPoints, entry.name)
        }

        // Parse which bindings each entry point uses (for multi-entry-point shaders)
        const entryPointBindings = this.parseEntryPointBindings(source, bindings)

        // Create pipelines map for multi-entry-point support
        const pipelines = new Map()

        // Create default pipeline for the first/specified entry point
        const defaultEntryPoint = ownProp(spec, 'computeEntryPoint') || (entryPoints.length && entryPoints[0]) || 'main'
        //const _tBeforePipeline = performance.now()
        if (batch && !await batch.ready()) return null
        this.assertDeviceAlive()
        const entries = new Set()
        const rawTargets = ownProp(spec, 'targets')
        const targetLen = safeArrayLength(rawTargets)
        for (let i = 0; i < targetLen; i++) {
            if (!Object.hasOwn(rawTargets, i)) continue
            const t = rawTargets[i]
            entries.add(ownProp(t, 'entryPoint') || defaultEntryPoint)
        }
        if (!entries.size) entries.add(defaultEntryPoint)
        const linkJobs = []
        for (const entryPoint of Set.prototype.values.call(entries)) {
            appendOwnArrayItem(linkJobs, (async () => {
                const pipeline = await this._linkPipeline(id, () => this.device.createComputePipelineAsync({
                    layout: 'auto', compute: { module, entryPoint }
                }))
                pipelines.set(entryPoint, pipeline)
            })())
        }
        await Promise.all(ownItems(linkJobs))
        const defaultPipeline = pipelines.get(defaultEntryPoint) || pipelines.values().next().value

        const programInfo = {
            module,
            pipeline: defaultPipeline,  // Keep for backward compatibility
            pipelines,  // Map of entry point -> pipeline
            isCompute: true,
            entryPoint: defaultEntryPoint,
            entryPoints,  // All available entry points
            entryPointBindings,  // Map of entry point -> Set of used binding indices
            bindings,  // Store parsed bindings for bind group creation
            samplerTextureNames: this.parseSamplerTextureUses(source),
            // True if the source contains any `@binding` declarations at all,
            // even ones filtered out as dead.
            _sourceHasBindings: this.hasShaderBindings(source),
            // Use definition-provided uniformLayout if available, fall back to shader parsing
            packedUniformLayout: ownProp(spec, 'uniformLayout') || this.parsePackedUniformLayout(source),
            // Minimum size of any var<uniform> struct in the shader (computed from
            // the source). The bind-group buffer must be at least this big or
            // Dawn rejects with "Binding size (X) is smaller than the minimum
            // binding size (Y)". Catches cases where the packed-layout parser
            // under-estimates because the shader only references a subset of slots.
            declaredUniformBufferSize: this.parseDeclaredUniformBufferSize(source)
        }

        return programInfo
    }

    async compileRenderProgram(id, source, spec, batch) {
        //const _t0 = performance.now()
        // Parse binding declarations from the shader
        let bindings = this.parseShaderBindings(source)
        let sourceHasBindings = this.hasShaderBindings(source)

        // Check if source contains a real @vertex entry point (combined shader)
        const detectedEntryPoints = this.detectEntryPoints(source)
        const hasVertex = detectedEntryPoints.vertex !== null
        const mainSource = hasVertex ? injectVertexClipWGSL(source) : source

        // Compile module (will be used for both vertex and fragment if combined)
        const mainModule = this.device.createShaderModule({ code: mainSource })
        //const _tModule = performance.now()
        const moduleInfo = await mainModule.getCompilationInfo()
        //const _tInfo = performance.now()
        const mainMessages = moduleInfo?.messages
        const mainMsgLen = safeArrayLength(mainMessages)
        const moduleErrors = []
        const moduleErrorLines = []
        for (let i = 0; i < mainMsgLen; i++) {
            if (!Object.hasOwn(mainMessages, i)) continue
            const m = mainMessages[i]
            if (m && m.type === 'error') {
                appendOwnArrayItem(moduleErrors, m)
                appendOwnArrayItem(moduleErrorLines, `Line ${m.lineNum}: ${m.message}`)
            }
        }

        if (moduleErrors.length > 0) {
            throw new ShaderDiagnostic({
                code: 'ERR_SHADER_COMPILE',
                backend: 'webgpu',
                stage: 'compile',
                program: id,
                detail: joinOwnStrings(moduleErrorLines, '\n'),
                messages: parseWebGPUCompilationMessages(moduleErrors),
                source: mainSource
            })
        }

        // Handle vertex module
        let vertexModule
        let vertexEntryPoint
        let vertexSource = ''
        let fragmentModule = mainModule
        const rawVertexWGSL = ownProp(spec, 'vertexWGSL') || ownProp(spec, 'vertexWgsl') || null
        const specVertexEntryPoint = ownProp(spec, 'vertexEntryPoint')

        if (rawVertexWGSL) {
            // Separate vertex shader source provided
            vertexSource = injectVertexClipWGSL(rawVertexWGSL)
            vertexModule = this.device.createShaderModule({ code: vertexSource })
            const vertexInfo = await vertexModule.getCompilationInfo()
            const vertexMessages = vertexInfo?.messages
            const vertexMsgLen = safeArrayLength(vertexMessages)
            const vertexErrors = []
            const vertexErrorLines = []
            for (let i = 0; i < vertexMsgLen; i++) {
                if (!Object.hasOwn(vertexMessages, i)) continue
                const m = vertexMessages[i]
                if (m && m.type === 'error') {
                    appendOwnArrayItem(vertexErrors, m)
                    appendOwnArrayItem(vertexErrorLines, `Line ${m.lineNum}: ${m.message}`)
                }
            }

            if (vertexErrors.length > 0) {
                throw new ShaderDiagnostic({
                    code: 'ERR_SHADER_COMPILE',
                    backend: 'webgpu',
                    stage: 'compile',
                    program: id,
                    detail: joinOwnStrings(vertexErrorLines, '\n'),
                    messages: parseWebGPUCompilationMessages(vertexErrors),
                    source: vertexSource
                })
            }

            vertexEntryPoint = specVertexEntryPoint || DEFAULT_VERTEX_ENTRY_POINT

            // Parse vertex shader bindings and merge with fragment bindings
            const vertexBindings = this.parseShaderBindings(vertexSource)
            sourceHasBindings = sourceHasBindings || this.hasShaderBindings(vertexSource)
            if (vertexBindings.length > 0) {
                // Merge, preferring vertex bindings for conflicts (same group/binding)
                const existingKeys = new Set()
                for (let i = 0; i < bindings.length; i++) {
                    const b = bindings[i]
                    existingKeys.add(`${b.group}:${b.binding}`)
                }
                for (let i = 0; i < vertexBindings.length; i++) {
                    const vb = vertexBindings[i]
                    if (!existingKeys.has(`${vb.group}:${vb.binding}`)) {
                        appendOwnArrayItem(bindings, vb)
                    }
                }
                // Re-sort by group then binding
                sortLayoutEntries(bindings, (a, b) => {
                    if (a.group !== b.group) return a.group - b.group
                    return a.binding - b.binding
                })
            }
        } else if (hasVertex) {
            // Combined shader - same module for vertex and fragment
            vertexModule = mainModule
            vertexEntryPoint = specVertexEntryPoint || DEFAULT_VERTEX_ENTRY_POINT
        } else {
            // No vertex in source, use default fullscreen triangle
            vertexModule = this.getDefaultVertexModule()
            vertexEntryPoint = DEFAULT_VERTEX_ENTRY_POINT
        }

        const fragmentEntryPoint = ownProp(spec, 'fragmentEntryPoint') || ownProp(spec, 'entryPoint') || DEFAULT_FRAGMENT_ENTRY_POINT
        const fragmentOutputCount = countFragmentOutputs(source, fragmentEntryPoint)
        const programInfo = {
            module: fragmentModule,
            pipeline: null,
            isCompute: false,
            vertexModule,
            fragmentModule,
            vertexEntryPoint,
            fragmentEntryPoint,
            pipelineCache: new Map(),
            fragmentOutputCount,
            bindings, // Store parsed bindings for bind group creation
            // Per-binding uniform packing (opt-in via spec.perBindingUniforms).
            // The default path packs ONE program-wide uniform buffer and binds
            // it to every struct binding — fine for 2D effects, which declare a
            // single struct, but wrong for scene programs whose vertex and
            // fragment stages declare different structs, or whose structs
            // contain arrays of structs (lights). Scene programs opt in; the
            // 203 effect programs keep the existing path untouched.
            perBindingUniforms: ownProp(spec, 'perBindingUniforms') === true,
            _wgslSources: [source, rawVertexWGSL],
            _bindingLayoutCache: new Map(),
            samplerTextureNames: this.parseSamplerTextureUses(source + '\n' + (vertexSource || '')),
            // See compileComputeProgram for what this flag is for.
            _sourceHasBindings: sourceHasBindings,
            // Use definition-provided uniformLayout if available, fall back to shader parsing
            packedUniformLayout: ownProp(spec, 'uniformLayout') || this.parsePackedUniformLayout(source),
            // Minimum size of any var<uniform> struct in the shader (computed from
            // the source). The bind-group buffer must be at least this big or
            // Dawn rejects with "Binding size (X) is smaller than the minimum
            // binding size (Y)". Catches cases where the packed-layout parser
            // under-estimates because the shader only references a subset of slots.
            declaredUniformBufferSize: Math.max(
                this.parseDeclaredUniformBufferSize(source),
                vertexSource ? this.parseDeclaredUniformBufferSize(vertexSource) : 0
            )
        }

        if (batch && !await batch.ready()) return null
        this.assertDeviceAlive()
        const rawTargets = ownProp(spec, 'targets')
        const targets = rawTargets !== undefined
            ? rawTargets
            : (fragmentOutputCount <= 1 && !/@builtin\(\s*frag_depth\s*\)/.test(source)
                ? [{ formats: ['rgba16f'], blend: ownProp(spec, 'blend'), topology: ownProp(spec, 'topology') }]
                : [])
        const targetLen = safeArrayLength(targets)
        const pending = []
        for (let i = 0; i < targetLen; i++) {
            if (!Object.hasOwn(targets, i)) continue
            const target = targets[i]
            if (!isPlainRecord(target)) continue
            const rawFormats = ownProp(target, 'formats')
            const formatLen = safeArrayLength(rawFormats)
            const formats = []
            for (let j = 0; j < formatLen; j++) {
                if (!Object.hasOwn(rawFormats, j)) continue
                appendOwnArrayItem(formats, this.resolveFormat(rawFormats[j]))
            }
            const depth = ownProp(target, 'depth')
            const depthWrite = ownProp(target, 'depthWrite')
            const options = {
                blend: ownProp(target, 'blend'),
                topology: ownProp(target, 'topology'),
                cullMode: ownProp(target, 'cullMode'),
                depth,
                depthWrite,
                formats,
                format: Object.hasOwn(formats, 0) ? formats[0] : undefined
            }
            if (formats.length > 1) {
                appendOwnArrayItem(pending, this.resolveMRTRenderPipeline(programInfo, options, id))
            } else if (depth || depthWrite === false) {
                appendOwnArrayItem(pending, this.resolve3DRenderPipeline(programInfo, options, id))
            } else {
                appendOwnArrayItem(pending, this.resolveRenderPipeline(programInfo, options, id))
            }
        }
        const ready = await Promise.all(ownItems(pending))
        programInfo.pipeline = ready.length ? ready[0] ?? null : null
        return programInfo
    }

    /**
     * Parse the source for `var<uniform> name: StructName;` and return the
     * minimum byte size of the referenced struct, computed from its field
     * declarations. Handles `array<vec4<f32>, N>`, `array<f32, N>`, scalar
     * fields, and vector fields. Returns 0 if no struct is found.
     *
     * Used as a buffer-size floor in createUniformBuffer so the runtime never
     * allocates a uniform buffer smaller than the shader's declared struct,
     * which Dawn rejects.
     */
    parseDeclaredUniformBufferSize(source) {
        const cleaned = stripWgslComments(source)
        // Find any struct used as a uniform binding.
        const bindingRegex = /\bvar\s*<\s*uniform\s*>\s+\w+\s*:\s*(\w+)\s*;/g
        let largestSize = 0
        let bindingMatch
        while ((bindingMatch = bindingRegex.exec(cleaned)) !== null) {
            const structName = bindingMatch[1]
            // Find the matching struct declaration.
            const body = extractWgslStructBody(cleaned, structName)
            if (body === null) continue
            // Compute the byte size of the struct body, resolving nested structs.
            const visiting = new Set()
            visiting.add(structName)
            const size = this.computeWgslStructSize(body, cleaned, visiting)
            if (size > largestSize) largestSize = size
        }
        return largestSize
    }

    /**
     * Build a byte layout for ONE binding's struct type, resolving nested
     * structs and arrays of structs against the program's own sources.
     * Returns { entries: [{name, offset, kind: 'f32'|'i32'|'floats', count}],
     * structSize } or null when the type can't be resolved.
     *
     * Array-of-struct fields flatten to `field[i].member` entry names, which
     * is exactly how scene passes address them (`u_lights[0].position`).
     * Fields prefixed `_` or `pad` advance the offset but produce no entry.
     */
    getBindingStructLayout(program, typeDecl) {
        if (program._bindingLayoutCache?.has(typeDecl)) {
            return program._bindingLayoutCache.get(typeDecl)
        }
        const sources = program._wgslSources
        const sourceCount = safeArrayLength(sources)
        let structBody = null
        let structSource = null
        for (let i = 0; i < sourceCount; i++) {
            if (!Object.hasOwn(sources, i)) continue
            const src = sources[i]
            if (!src) continue
            const body = extractWgslStructBody(src, typeDecl)
            if (body !== null) { structBody = body; structSource = src; break }
        }

        // A null layout sends createBindGroup to the shared program-wide
        // uniform buffer, which cannot represent scene structs — so say why
        // rather than rendering something wrong in silence. The result (null
        // included) is cached, so this warns once per program, not per frame.
        let layout = null
        if (structBody === null) {
            console.warn(`[webgpu] uniform struct '${typeDecl}' is not declared in this program's WGSL; ` +
                'falling back to the shared program-wide uniform buffer, which cannot represent scene structs')
        } else {
            const visiting = new Set()
            visiting.add(typeDecl)
            layout = this._layoutStructBody(structBody, structSource, '', visiting)
            if (!layout) {
                console.warn(`[webgpu] uniform struct '${typeDecl}' is declared but could not be laid out ` +
                    '(unresolvable member type); falling back to the shared program-wide uniform buffer, ' +
                    'which cannot represent scene structs')
            }
        }
        program._bindingLayoutCache?.set(typeDecl, layout)
        return layout
    }

    /** @private Recursive worker for getBindingStructLayout. */
    _layoutStructBody(body, source, prefix, visiting = new Set()) {
        const cleaned = stripWgslComments(body)
        // Split fields at top-level commas (commas inside <> must not split)
        const fields = []
        let depth = 0, start = 0
        for (let i = 0; i < cleaned.length; i++) {
            const c = cleaned[i]
            if (c === '<') depth++
            else if (c === '>') depth--
            else if ((c === ',' || c === ';') && depth === 0) {
                const piece = cleaned.slice(start, i).trim()
                if (piece) appendOwnArrayItem(fields, piece)
                start = i + 1
            }
        }
        const tail = cleaned.slice(start).trim()
        if (tail) appendOwnArrayItem(fields, tail)

        const entries = []
        let offset = 0
        let maxAlign = 4

        for (let fieldIndex = 0; fieldIndex < fields.length; fieldIndex++) {
            const field = fields[fieldIndex]
            const member = wgslMember(field)
            if (!member) continue
            const { name, type: typeExpr } = member
            const isPad = name.startsWith('_') || name.toLowerCase().startsWith('pad')

            const arrayMatch = /^array<(.+),(\d+)[ui]?>$/.exec(typeExpr)
            if (arrayMatch) {
                const elemType = arrayMatch[1]
                const count = Number(arrayMatch[2])
                if (!Number.isSafeInteger(count)) return null
                // Resolve element: nested struct, or scalar/vector/matrix with 16-byte uniform stride
                const elemBody = /^[A-Za-z_]\w*$/.test(elemType) && !visiting.has(elemType)
                    ? extractWgslStructBody(source, elemType)
                    : null
                if (elemBody !== null) {
                    const nextVisiting = new Set(Set.prototype.values.call(visiting))
                    nextVisiting.add(elemType)
                    const elemLayout = this._layoutStructBody(elemBody, source, '', nextVisiting)
                    if (!elemLayout) return null
                    // Array element stride rounds up to 16
                    const align = Math.max(16, elemLayout.align, member.align)
                    const stride = Math.ceil(elemLayout.structSize / 16) * 16
                    const totalBytes = stride * count
                    offset = Math.ceil(offset / align) * align
                    if (!Number.isSafeInteger(totalBytes) || !Number.isSafeInteger(offset + totalBytes)) return null
                    if (!isPad) {
                        for (let i = 0; i < count; i++) {
                            for (let j = 0; j < elemLayout.entries.length; j++) {
                                const e = elemLayout.entries[j]
                                appendOwnArrayItem(entries, {
                                    name: `${prefix}${name}[${i}].${e.name}`,
                                    offset: offset + i * stride + e.offset,
                                    kind: e.kind,
                                    count: e.count
                                })
                            }
                        }
                    }
                    offset += Math.max(totalBytes, member.size)
                    maxAlign = Math.max(maxAlign, align)
                    continue
                }
                const elemPrim = wgslPrimitive(elemType)
                if (!elemPrim) return null
                const align = Math.max(16, member.align)
                const stride = Math.ceil(elemPrim.size / 16) * 16
                const totalBytes = stride * count
                offset = Math.ceil(offset / align) * align
                if (!Number.isSafeInteger(totalBytes) || !Number.isSafeInteger(offset + totalBytes)) return null
                if (!isPad) {
                    for (let i = 0; i < count; i++) {
                        appendOwnArrayItem(entries, {
                            name: `${prefix}${name}[${i}]`,
                            offset: offset + i * stride,
                            kind: elemPrim.kind,
                            count: elemPrim.count
                        })
                    }
                }
                offset += Math.max(totalBytes, member.size)
                maxAlign = Math.max(maxAlign, align)
                continue
            }

            const prim = wgslPrimitive(typeExpr)
            if (prim) {
                const align = Math.max(member.align, prim.align)
                offset = Math.ceil(offset / align) * align
                if (!isPad) {
                    appendOwnArrayItem(entries, { name: `${prefix}${name}`, offset, kind: prim.kind, count: prim.count })
                }
                offset += Math.max(member.size, prim.size)
                maxAlign = Math.max(maxAlign, align)
                continue
            }

            // Direct nested struct member
            const nestedBody = /^[A-Za-z_]\w*$/.test(typeExpr) && !visiting.has(typeExpr)
                ? extractWgslStructBody(source, typeExpr)
                : null
            if (nestedBody !== null) {
                const nextVisiting = new Set(Set.prototype.values.call(visiting))
                nextVisiting.add(typeExpr)
                const nestedLayout = this._layoutStructBody(nestedBody, source, '', nextVisiting)
                if (!nestedLayout) return null
                const align = Math.max(16, member.align, nestedLayout.align)
                offset = Math.ceil(offset / align) * align
                if (!isPad) {
                    for (let i = 0; i < nestedLayout.entries.length; i++) {
                        const e = nestedLayout.entries[i]
                        appendOwnArrayItem(entries, {
                            name: `${prefix}${name}.${e.name}`,
                            offset: offset + e.offset,
                            kind: e.kind,
                            count: e.count
                        })
                    }
                }
                offset += Math.max(member.size, Math.ceil(nestedLayout.structSize / 16) * 16)
                maxAlign = Math.max(maxAlign, align)
                continue
            }

            // Unresolvable member type — bail so callers fall back
            return null
        }

        return { entries, structSize: Math.ceil(offset / maxAlign) * maxAlign, align: maxAlign }
    }

    /**
     * Pack pass+global uniforms into a zero-filled buffer per a
     * getBindingStructLayout result, writing by field name. mat3x3 values
     * arriving as 9 floats are expanded to WGSL's column-padded 12-float form.
     */
    packBindingStruct(layout, uniforms) {
        const structSize = isPlainRecord(layout) && Number.isSafeInteger(layout.structSize) && layout.structSize > 0
            ? layout.structSize
            : 16
        const buffer = new ArrayBuffer(Math.max(structSize, 16))
        const view = new DataView(buffer)
        if (!isPlainRecord(uniforms) || !isPlainRecord(layout)) {
            return new Uint8Array(buffer)
        }
        const entries = ownProp(layout, 'entries')
        const entryLen = safeArrayLength(entries)
        for (let idx = 0; idx < entryLen; idx++) {
            if (!Object.hasOwn(entries, idx)) continue
            const entry = entries[idx]
            if (!isPlainRecord(entry) || typeof entry.name !== 'string' || !Object.hasOwn(uniforms, entry.name)) continue
            const value = uniforms[entry.name]
            if (value === undefined || value === null) continue
            if (entry.kind === 'i32') {
                view.setInt32(entry.offset, Math.round(safeScalarNumber(value)), true)
            } else if (entry.kind === 'u32') {
                view.setUint32(entry.offset, Math.round(safeScalarNumber(value)) >>> 0, true)
            } else if (entry.kind === 'f32') {
                view.setFloat32(entry.offset, safeScalarNumber(value), true)
            } else {
                const isScalar = typeof value === 'number' || typeof value === 'boolean'
                const liveView = !isScalar ? readLiveNumericView(value) : null
                const isView = liveView !== null
                const isArr = !isScalar && !isView && Array.isArray(value)
                const arrLen = isScalar ? 1 : isView ? liveView.length : isArr ? safeArrayLength(value) : 0
                if (arrLen === 0) continue

                if (entry.kind === 'i32s' || entry.kind === 'u32s') {
                    const n = Math.min(entry.count, arrLen)
                    for (let i = 0; i < n; i++) {
                        const raw = isScalar ? safeScalarNumber(value) : readNumericElement(value, i, isView)
                        if (entry.kind === 'u32s') {
                            view.setUint32(entry.offset + i * 4, Math.round(raw) >>> 0, true)
                        } else {
                            view.setInt32(entry.offset + i * 4, Math.round(raw), true)
                        }
                    }
                } else if (entry.kind === 'f16') {
                    const n = Math.min(entry.count, arrLen)
                    const floats = new Float32Array(n)
                    for (let i = 0; i < n; i++) {
                        floats[i] = isScalar ? safeScalarNumber(value) : readNumericElement(value, i, isView)
                    }
                    const halves = packPointHalves(floats)
                    new Uint8Array(buffer, entry.offset, halves.byteLength).set(new Uint8Array(halves.buffer, halves.byteOffset, halves.byteLength))
                } else if (entry.kind === 'paddedColumns' && arrLen === (entry.count / 4) * 3) {
                    for (let i = 0; i < arrLen; i++) {
                        const raw = isScalar ? safeScalarNumber(value) : readNumericElement(value, i, isView)
                        view.setFloat32(entry.offset + (i + Math.floor(i / 3)) * 4, raw, true)
                    }
                } else {
                    const n = Math.min(entry.count, arrLen)
                    for (let i = 0; i < n; i++) {
                        const raw = isScalar ? safeScalarNumber(value) : readNumericElement(value, i, isView)
                        view.setFloat32(entry.offset + i * 4, raw, true)
                    }
                }
            }
        }
        return new Uint8Array(buffer)
    }

    /**
     * Given the body of a WGSL struct (the contents inside the braces),
     * compute its minimum byte size following std140-compatible alignment
     * rules used by WebGPU uniform buffers.
     *
     * This is a defensive estimator — it errs toward larger sizes when in
     * doubt, since over-allocation is harmless but under-allocation causes
     * Dawn to reject the bind group.
     */
    _computeWgslStructLayout(body, source = null, visiting = new Set(), offsets = null) {
        // Strip comments so they don't interfere with field parsing.
        const cleaned = stripWgslComments(body)

        // Split the struct body into fields at top-level commas only —
        // commas inside `<>` (generic args like `array<vec4<f32>, 2>`) must
        // not split a field. A naive `[^,]+` regex would break on the inner
        // comma and miss the second half of the type expression.
        const fields = []
        let depth = 0
        let start = 0
        for (let i = 0; i < cleaned.length; i++) {
            const c = cleaned[i]
            if (c === '<') depth++
            else if (c === '>') depth--
            else if ((c === ',' || c === ';') && depth === 0) {
                const piece = cleaned.slice(start, i).trim()
                if (piece) appendOwnArrayItem(fields, piece)
                start = i + 1
            }
        }
        const tail = cleaned.slice(start).trim()
        if (tail) appendOwnArrayItem(fields, tail)

        let offset = 0
        let maxAlign = 4
        for (let fieldIndex = 0; fieldIndex < fields.length; fieldIndex++) {
            const field = fields[fieldIndex]
            const member = wgslMember(field)
            if (!member) continue
            const natural = this.computeWgslTypeSize(member.type, source, visiting)
            const size = Math.max(member.size, natural.size)
            const align = Math.max(member.align, natural.align)
            if (size === 0) continue
            offset = Math.ceil(offset / align) * align
            offsets?.set(member.name, offset)
            offset += size
            if (align > maxAlign) maxAlign = align
        }
        // WGSL struct size is rounded up to the largest member alignment.
        return { size: Math.ceil(offset / maxAlign) * maxAlign, align: maxAlign }
    }

    computeWgslStructSize(body, source = null, visiting = new Set()) {
        return this._computeWgslStructLayout(body, source, visiting).size
    }

    _wgslFieldOffsets(body, source) {
        const offsets = new Map()
        this._computeWgslStructLayout(body, source, new Set(), offsets)
        return offsets
    }

    /**
     * Compute size + alignment for a WGSL type expression. Resolves nested
     * struct types against `source` when provided. Returns `{ size: 0, align: 4 }`
     * for unrecognized types.
     */
    computeWgslTypeSize(typeExpr, source = null, visiting = new Set()) {
        if (typeof typeExpr !== 'string') return { size: 0, align: 4 }
        // array<T, N> — N is required for uniform-buffer use
        const arrayMatch = /^array\s*<\s*(.+?)\s*,\s*(\d+)[ui]?\s*>$/.exec(typeExpr)
        if (arrayMatch) {
            const elemType = arrayMatch[1]
            const count = Number(arrayMatch[2])
            if (!Number.isSafeInteger(count)) return { size: 0, align: 4 }
            const elem = this.computeWgslTypeSize(elemType, source, visiting)
            // For uniform buffers, the array element stride rounds up to 16 bytes.
            const stride = elem.size > 0 ? Math.ceil(elem.size / 16) * 16 : 16
            const totalBytes = stride * count
            if (!Number.isSafeInteger(totalBytes)) return { size: 0, align: 4 }
            return { size: totalBytes, align: Math.max(elem.align, 16) }
        }
        // Scalars and vectors
        const t = typeExpr.replace(/\s+/g, '')
        const primitive = wgslPrimitive(t)
        if (primitive) return { size: primitive.size, align: primitive.align }

        if (source && /^[A-Za-z_]\w*$/.test(t) && !visiting.has(t)) {
            const nestedBody = extractWgslStructBody(source, t)
            if (nestedBody !== null) {
                const nextVisiting = new Set(Set.prototype.values.call(visiting))
                nextVisiting.add(t)
                const nested = this._computeWgslStructLayout(nestedBody, source, nextVisiting)
                if (nested.size > 0) {
                    return {
                        size: Math.ceil(nested.size / 16) * 16,
                        align: Math.max(nested.align, 16)
                    }
                }
            }
        }
        return { size: 0, align: 4 }
    }

    /**
     * Parse WGSL shader to extract packed uniform layout.
     *
     * Supports multiple patterns:
     * 1. Array-based: uniforms.data[N].xyz unpacking statements
     * 2. Named struct with comments: struct FooParams { field : vec4<f32>, // (name1, name2, name3, name4) }
     * 3. Named struct with params. prefix: let x = params.field.x; patterns
     *
     * Returns an array of {name, slot, components} sorted by slot then component offset.
     *
     * @param {string} source - WGSL shader source
     * @returns {Array<{name: string, slot: number, components: string}>|null}
     */
    parsePackedUniformLayout(source) {
        // Try byte-based struct layout for direct field access (u.field pattern)
        const byteLayout = this.parseWgslStructByteLayout(source)
        if (byteLayout && byteLayout.length > 0) {
            return { type: 'byte', layout: byteLayout }
        }

        // Try to parse named struct with comment annotations
        const namedStructLayout = this.parseNamedStructLayout(source)
        if (namedStructLayout && namedStructLayout.length > 0) {
            return namedStructLayout
        }

        // Try to parse params.field.component access patterns
        const paramsAccessLayout = this.parseParamsAccessLayout(source)
        if (paramsAccessLayout && paramsAccessLayout.length > 0) {
            return paramsAccessLayout
        }

        // Fall back to array-based pattern (uniforms.data[N])
        source = this.stripWGSLComments(source)
        if (!source.includes('uniforms.data[')) {
            return null
        }

        const layout = []
        // Match various unpacking patterns:
        // - varName = uniforms.data[N].xyz;
        // - let varName: type = uniforms.data[N].xyz;
        // - varName = i32(uniforms.data[N].x);
        // - varName = uniforms.data[N].xyz > 0.5; (for booleans)
        // - varName = max(1, i32(uniforms.data[N].w)); (for clamped values)
        // The regex captures the variable name (which may follow 'let' and have a type annotation)
        // Keep the type on one line so an earlier struct field cannot capture the assignment.
        const unpackRegex = /(?:let\s+)?(\w+)(?:\s*:\s*[^\r\n=]+)?\s*=\s*(?:max\s*\([^,]+,\s*)?(?:i32\s*\(\s*)?uniforms\.data\[(\d+)\]\.([xyzw]+)/g

        let match
        while ((match = unpackRegex.exec(source)) !== null) {
            const name = match[1]
            const slot = Number(match[2])
            if (!Number.isSafeInteger(slot)) continue
            const components = match[3]

            appendOwnArrayItem(layout, { name, slot, components })
        }

        if (layout.length === 0) {
            return null
        }

        // Sort by slot, then by component offset (x=0, y=1, z=2, w=3)
        const componentOrder = { x: 0, y: 1, z: 2, w: 3 }
        sortLayoutEntries(layout, (a, b) => {
            if (a.slot !== b.slot) return a.slot - b.slot
            return componentOrder[a.components[0]] - componentOrder[b.components[0]]
        })

        return layout
    }

    /**
     * Parse WGSL struct layout with byte offsets for direct field access patterns.
     * Handles structs where fields are accessed as u.fieldName (not u.field.component).
     * Calculates proper WGSL alignment for each field.
     *
     * NOTE: This function skips structs that have comment annotations with component names
     * like `// (width, height, channels, frequency)` - those should be handled by
     * parseNamedStructLayout instead which maps individual uniform names to struct components.
     *
     * @param {string} source - WGSL shader source
     * @returns {Array<{name: string, offset: number, size: number, type: string}>|null}
     */
    parseWgslStructByteLayout(source) {
        // Strip WGSL line and nested block comments while keeping 1-to-1 offsets
        // so commented-out structs, fields, or array<...> mentions cannot skew
        // layout offsets, while rawBody still preserves component annotations.
        const cleanSource = this.stripWGSLComments(source)

        // Find struct definitions named Uniforms, Params, etc.
        const structRegex = /struct\s+(\w*(?:Params|Uniforms|Config|Settings))\s*\{([^}]+)\}/gi
        let structMatch
        while ((structMatch = structRegex.exec(cleanSource)) !== null) {
            const binding = new RegExp(`\\bvar\\s*<\\s*uniform\\s*>\\s+(\\w+)\\s*:\\s*${structMatch[1]}\\s*;`).exec(cleanSource)
            if (binding && new RegExp(`\\b${binding[1]}\\s*\\.\\s*\\w+`).test(cleanSource)) break
        }

        if (!structMatch) {
            return null
        }

        const cleanBody = structMatch[2]
        const rawBodyStart = structMatch.index + structMatch[0].indexOf('{') + 1
        const rawBody = source.slice(rawBodyStart, rawBodyStart + cleanBody.length)

        // Skip structs that have comment annotations with component names
        // These should be handled by parseNamedStructLayout which properly maps
        // individual uniform names (width, height, time, etc.) to struct field components
        // Pattern: // (name1, name2, name3, name4) — a comma-separated identifier list.
        // Require the comma-separated list of identifiers so prose comments that merely
        // contain parentheses (e.g. "// (metric was here — now a compile-time define)")
        // don't false-trigger the slot-based parser, which would mispack a struct of
        // plain named fields and leave the shader reading garbage uniforms.
        if (/\/\/\s*\(\s*\w+(?:\s*,\s*\w+)+\s*\)/.test(stripWgslComments(rawBody, true))) {
            return null
        }

        // Skip structs that contain array fields - they use different packing
        if (/\barray\s*</.test(cleanBody)) {
            return null
        }

        // Parse fields with WGSL type syntax
        // Handles: fieldName: f32, fieldName: vec2f, fieldName: vec3<f32>,
        // fieldName: mat4x4<f32> (the view globals), etc.
        const fieldRegex = /(\w+)\s*:\s*(f32|i32|u32|vec2f|vec3f|vec4f|vec2<f32>|vec3<f32>|vec4<f32>|vec2i|vec3i|vec4i|vec2<i32>|vec3<i32>|vec4<i32>|vec2u|vec3u|vec4u|vec2<u32>|vec3<u32>|vec4<u32>|mat4x4f|mat4x4<f32>)/gi

        const layout = []
        let offset = 0
        let maxAlign = 4  // Track max alignment for struct size rounding

        let fieldMatch
        while ((fieldMatch = fieldRegex.exec(cleanBody)) !== null) {
            const fieldName = fieldMatch[1]
            const fieldType = fieldMatch[2].toLowerCase()

            const { size, align, baseType, components } = this.getWgslTypeInfo(fieldType)
            maxAlign = Math.max(maxAlign, align)

            // Apply alignment
            offset = Math.ceil(offset / align) * align

            // Skip padding/internal fields from the layout, but still advance offset
            if (fieldName.startsWith('_') || fieldName.toLowerCase().startsWith('pad')) {
                offset += size
                continue
            }

            appendOwnArrayItem(layout, {
                name: fieldName,
                offset,
                size,
                type: baseType,
                components
            })

            offset += size
        }

        // WGSL struct size must be multiple of largest member alignment
        const structSize = Math.ceil(offset / maxAlign) * maxAlign

        // Return layout with structSize metadata
        if (layout.length > 0) {
            layout.structSize = structSize
            return layout
        }
        return null
    }

    /**
     * Get size, alignment, and type info for WGSL types.
     */
    getWgslTypeInfo(type) {
        const typeMap = {
            'f32': { size: 4, align: 4, baseType: 'float', components: 1 },
            'i32': { size: 4, align: 4, baseType: 'int', components: 1 },
            'u32': { size: 4, align: 4, baseType: 'uint', components: 1 },
            'vec2f': { size: 8, align: 8, baseType: 'float', components: 2 },
            'vec2<f32>': { size: 8, align: 8, baseType: 'float', components: 2 },
            'vec3f': { size: 12, align: 16, baseType: 'float', components: 3 },
            'vec3<f32>': { size: 12, align: 16, baseType: 'float', components: 3 },
            'vec4f': { size: 16, align: 16, baseType: 'float', components: 4 },
            'vec4<f32>': { size: 16, align: 16, baseType: 'float', components: 4 },
            'vec2i': { size: 8, align: 8, baseType: 'int', components: 2 },
            'vec2<i32>': { size: 8, align: 8, baseType: 'int', components: 2 },
            'vec3i': { size: 12, align: 16, baseType: 'int', components: 3 },
            'vec3<i32>': { size: 12, align: 16, baseType: 'int', components: 3 },
            'vec4i': { size: 16, align: 16, baseType: 'int', components: 4 },
            'vec4<i32>': { size: 16, align: 16, baseType: 'int', components: 4 },
            'vec2u': { size: 8, align: 8, baseType: 'uint', components: 2 },
            'vec2<u32>': { size: 8, align: 8, baseType: 'uint', components: 2 },
            'vec3u': { size: 12, align: 16, baseType: 'uint', components: 3 },
            'vec3<u32>': { size: 12, align: 16, baseType: 'uint', components: 3 },
            'vec4u': { size: 16, align: 16, baseType: 'uint', components: 4 },
            'vec4<u32>': { size: 16, align: 16, baseType: 'uint', components: 4 },
            // Four vec4<f32> columns, written from a column-major array of 16.
            'mat4x4f': { size: 64, align: 16, baseType: 'float', components: 16 },
            'mat4x4<f32>': { size: 64, align: 16, baseType: 'float', components: 16 },
        }
        const key = typeof type === 'string' ? type.toLowerCase() : ''
        return Object.hasOwn(typeMap, key) ? typeMap[key] : { size: 4, align: 4, baseType: 'float', components: 1 }
    }

    /**
     * Parse WGSL struct definition with comment annotations to extract uniform layout.
     * Looks for patterns like:
     *   struct FooParams {
     *       dims_freq : vec4<f32>,  // (width, height, channels, frequency)
     *       settings : vec4<f32>,   // (octaves, displacement, splineOrder, _)
     *   }
     *
     * @param {string} source - WGSL shader source
     * @returns {Array<{name: string, slot: number, components: string}>|null}
     */
    parseNamedStructLayout(source) {
        source = stripWgslComments(source, true)
        const layout = []
        const componentNames = ['x', 'y', 'z', 'w']

        // Find struct definitions that look like param structs (name ends with Params, Uniforms, etc.)
        const structRegex = /struct\s+(\w*(?:Params|Uniforms|Config|Settings))\s*\{([^}]+)\}/gi

        let structMatch
        while ((structMatch = structRegex.exec(source)) !== null) {
            const structBody = structMatch[2]
            const offsets = this._wgslFieldOffsets(structBody, source)

            // Parse each field in the struct
            // Pattern: fieldName : type, // (name1, name2, name3, name4)
            // Also handles fields without comments
            const fieldRegex = /(\w+)\s*:\s*(vec[234](?:[fiu]|<\s*[fiu]32\s*>)|f32|i32|u32|array<[^>]+>)[^,;\r\n]*(?:,|;)?[ \t]*(?:\/\/[ \t]*\(([^)]+)\))?/gi

            let fieldMatch
            while ((fieldMatch = fieldRegex.exec(structBody)) !== null) {
                const fieldName = fieldMatch[1]
                const fieldType = fieldMatch[2]
                const commentNames = fieldMatch[3]

                const offset = offsets.get(fieldName)
                if (offset === undefined || offset % 4 !== 0) continue
                const slot = Math.floor(offset / 16)
                const lane = (offset % 16) / 4
                let numComponents = 4 // Default to vec4
                if (fieldType === 'f32' || fieldType === 'i32' || fieldType === 'u32') {
                    numComponents = 1
                } else if (fieldType.startsWith('vec2')) {
                    numComponents = 2
                } else if (fieldType.startsWith('vec3')) {
                    numComponents = 3
                } else if (fieldType.startsWith('vec4')) {
                    numComponents = 4
                }

                if (commentNames) {
                    // Parse comment: (name1, name2, name3, name4) or (name1, name2, _, _)
                    const names = commentNames.split(',')

                    for (let i = 0; i < Math.min(names.length, numComponents); i++) {
                        const name = names[i].trim()
                        // Skip placeholders like '_', 'pad', 'unused', 'padding', '_pad0', etc.
                        if (name && name !== '_' && !name.toLowerCase().startsWith('pad') &&
                            !name.toLowerCase().startsWith('unused') && !name.startsWith('_')) {
                            appendOwnArrayItem(layout, {
                                name,
                                slot,
                                components: componentNames[lane + i]
                            })
                        }
                    }
                } else {
                    // No comment - use the field name as the uniform name for single-component fields
                    // or skip for vec4 fields (they're typically packed internal storage)
                    if (numComponents === 1) {
                        appendOwnArrayItem(layout, {
                            name: fieldName,
                            slot,
                            components: componentNames[lane]
                        })
                    }
                }
            }
        }

        return layout.length > 0 ? layout : null
    }

    /**
     * Parse WGSL shader for params.field.component access patterns.
     * Looks for patterns like:
     *   let frequency = params.dims_freq.w;
     *   let time = params.settings.y;
     *
     * This works with named structs by analyzing how fields are accessed.
     *
     * @param {string} source - WGSL shader source
     * @returns {Array<{name: string, slot: number, components: string}>|null}
     */
    parseParamsAccessLayout(source) {
        source = this.stripWGSLComments(source)
        const layout = []
        const structRegex = /struct\s+\w*(?:Params|Uniforms|Config|Settings)\s*\{([^}]+)\}/gi
        const structMatch = structRegex.exec(source)

        if (!structMatch) {
            return null
        }

        const offsets = this._wgslFieldOffsets(structMatch[1], source)

        // Now parse access patterns: let varName = params.fieldName.component;
        // or: varName = params.fieldName.component;
        const accessRegex = /(?:let\s+)?(\w+)(?:\s*:\s*[^={};\r\n]+)?\s*=\s*(?:i32\s*\(\s*)?params\.(\w+)\.([xyzw]+)/g

        let accessMatch
        while ((accessMatch = accessRegex.exec(source)) !== null) {
            const varName = accessMatch[1]
            const fieldName = accessMatch[2]
            const offset = offsets.get(fieldName)
            if (offset === undefined || offset % 4 !== 0) continue
            const lane = (offset % 16) / 4
            const components = accessMatch[3].replace(/[xyzw]/g, c => 'xyzw'[lane + 'xyzw'.indexOf(c)])
            appendOwnArrayItem(layout, { name: varName, slot: Math.floor(offset / 16), components })
        }

        // Sort by slot, then by component offset
        const componentOrder = { x: 0, y: 1, z: 2, w: 3 }
        sortLayoutEntries(layout, (a, b) => {
            if (a.slot !== b.slot) return a.slot - b.slot
            return componentOrder[a.components[0]] - componentOrder[b.components[0]]
        })

        return layout.length > 0 ? layout : null
    }

    /**
     * Parse WGSL shader source to extract binding declarations.
     * Returns an array of binding info objects sorted by binding index.
     *
     * @param {string} source - WGSL shader source
     * @returns {Array<{binding: number, group: number, type: string, name: string}>}
     */
    parseShaderBindings(source) {
        const bindings = []
        const sourceNoComments = this.stripWGSLComments(source)

        // The group and binding attributes can appear in either order.
        // Patterns:
        // @group(0) @binding(0) var<uniform> name: type;
        // @group(0) @binding(0) var name: texture_2d<f32>;
        // @group(0) @binding(0) var name: sampler;
        // @group(0) @binding(0) var name: texture_storage_2d<rgba16float, write>;
        const bindingRegex = /@(group|binding)\s*\(\s*(\d+)\s*\)\s*@(group|binding)\s*\(\s*(\d+)\s*\)\s*var(?:<([^>]+)>)?\s+(\w+)\s*:\s*([^;]+)/g

        let match
        while ((match = bindingRegex.exec(sourceNoComments)) !== null) {
            if (match[1] === match[3]) continue
            const group = Number(match[1] === 'group' ? match[2] : match[4])
            const binding = Number(match[1] === 'binding' ? match[2] : match[4])
            if (!Number.isSafeInteger(group) || !Number.isSafeInteger(binding)) continue
            const storage = match[5] || '' // e.g., 'uniform', 'storage, read_write'
            const name = match[6]
            const typeDecl = match[7].trim()

            // Determine binding type
            let bindingType = 'unknown'
            if (typeDecl.includes('texture_storage_2d') || typeDecl.includes('texture_storage_3d')) {
                bindingType = 'storage_texture'
            } else if (
                typeDecl.includes('texture_2d') ||
                typeDecl.includes('texture_3d') ||
                typeDecl.includes('texture_cube')
            ) {
                bindingType = 'texture'
            } else if (typeDecl === 'sampler') {
                bindingType = 'sampler'
            } else if (storage.includes('uniform')) {
                bindingType = 'uniform'
            } else if (storage.includes('storage')) {
                bindingType = 'storage'
            }

            appendOwnArrayItem(bindings, {
                group,
                binding,
                type: bindingType,
                name,
                storage,
                typeDecl
            })
        }

        // Drop bindings that are declared but never referenced anywhere in the
        // shader body. Dawn's auto-generated bind group layout DCEs unused
        // bindings, so if we still hand them to createBindGroup we get a
        // "binding index N not present in the bind group layout" error from
        // the asynchronous validation path (which the synchronous try/catch
        // around createBindGroup can't see, since WebGPU validation errors
        // surface via the uncaptured error event, not as thrown exceptions).
        //
        // Strategy: strip comments, then count word-boundary occurrences
        // of each binding name. A count of 1 means only the declaration line
        // mentions it, so the binding is dead. Storage textures are never
        // dropped — they're typically MRT outputs whose name only appears in
        // textureStore() calls that the regex would match anyway, but we
        // exclude them defensively to avoid corrupting compute pipelines.
        const filtered = []
        forEachOwnItem(bindings, b => {
            if (b.type === 'storage_texture' || b.type === 'storage') {
                appendOwnArrayItem(filtered, b)
                return
            }
            // Match `name` as a whole word (so `inputTex` doesn't match `inputTex2`).
            const re = new RegExp(`\\b${b.name}\\b`, 'g')
            const count = (sourceNoComments.match(re) || []).length
            if (count > 1) appendOwnArrayItem(filtered, b)
        })

        // Sort by group then binding
        sortLayoutEntries(filtered, (a, b) => {
            if (a.group !== b.group) return a.group - b.group
            return a.binding - b.binding
        })

        return filtered
    }

    /**
     * Cache the texture associated with each sampler at compile time. WGSL
     * binding declarations have no required order, so the actual sampling
     * calls determine which texture's authored filter applies. A sampler used
     * with multiple textures has no single inferred filter; callers retain
     * their existing default or provide an explicit samplerTypes override.
     */
    parseSamplerTextureUses(source) {
        const clean = this.stripWGSLComments(source)
        const names = new Map()
        const samples = /\btextureSample\w*\s*\(\s*(\w+)\s*,\s*(\w+)\s*,/g
        let match
        while ((match = samples.exec(clean)) !== null) {
            const textureName = match[1]
            const samplerName = match[2]
            if (!names.has(samplerName)) names.set(samplerName, textureName)
            else if (names.get(samplerName) !== textureName) names.set(samplerName, null)
        }
        return names
    }

    hasShaderBindings(source) {
        return /@binding\s*\(/.test(this.stripWGSLComments(source))
    }

    stripWGSLComments(source) {
        return stripWgslComments(source)
    }

    getDefaultVertexModule() {
        if (!this.defaultVertexModule) {
            this.defaultVertexModule = this.device.createShaderModule({
                code: DEFAULT_VERTEX_SHADER_WGSL
            })
        }
        return this.defaultVertexModule
    }

    injectDefines(source, defines) {
        if (!isPlainRecord(defines) || Object.keys(defines).length === 0) {
            return source
        }

        let injected = ''

        for (const { 0: key, 1: value } of ownItems(Object.entries(defines))) {
            validateDefineEntry(key, value, 'webgpu', { checkInt32: true })
            // WGSL uses const declarations instead of #define
            if (typeof value === 'boolean') {
                injected += `const ${key}: bool = ${value};\n`
            } else if (typeof value === 'number') {
                if (Number.isInteger(value)) {
                    injected += `const ${key}: i32 = ${value};\n`
                } else {
                    injected += `const ${key}: f32 = ${value};\n`
                }
            } else {
                injected += `const ${key} = ${value};\n`
            }
        }

        const insertAt = findWgslDirectiveInsertOffset(source)
        if (insertAt === 0) {
            return injected + source
        }

        const prefix = source.slice(0, insertAt)
        const suffix = source.slice(insertAt)
        const sep = /[\r\n]$/.test(prefix) ? '' : '\n'
        return prefix + sep + injected + suffix
    }

    executePass(pass, state) {
        const program = this.programs.get(pass.program)


        if (!program) {
            throw {
                code: 'ERR_PROGRAM_NOT_FOUND',
                pass: pass.id,
                program: pass.program
            }
        }

        if (program.isCompute) {
            this._endSharedRenderPass()
            this.executeComputePass(pass, program, state)
        } else {
            this.executeRenderPass(pass, program, state)
        }
    }

    /**
     * Neighbors with the same targets share one render pass. A GPU that works in tiles loads and
     * stores all targets of a render pass, which costs more than drawing a small mesh.
     */
    executePasses(passes, state) {
        this._sharesRenderPass = true
        try {
            super.executePasses(passes, state)
        } finally {
            this._sharesRenderPass = false
            this._endSharedRenderPass()
        }
    }

    /**
     * Begin a render pass. Within executePasses() go on in the open one when it has the same
     * targets and this pass keeps what they hold.
     * @param {object[]} colorAttachments
     * @param {GPUTexture|null} [depthTexture]
     * @param {'load'|'clear'} [depthLoadOp]
     * @returns {GPURenderPassEncoder} For _endRenderPass()
     */
    _beginRenderPass(colorAttachments, depthTexture = null, depthLoadOp = 'load') {
        const shared = this._sharedRenderPass
        if (shared) {
            let canShare = depthLoadOp === 'load' && shared.depthTexture === depthTexture && shared.views.length === colorAttachments.length
            for (let i = 0; canShare && i < colorAttachments.length; i++) {
                const attachment = colorAttachments[i]
                if (attachment.loadOp !== 'load' || attachment.view !== shared.views[i]) {
                    canShare = false
                }
            }
            if (canShare) {
                return shared.passEncoder
            }
            this._endSharedRenderPass()
        }
        const descriptor = { colorAttachments }
        if (depthTexture) {
            descriptor.depthStencilAttachment = {
                view: depthTexture.createView(),
                depthClearValue: 1.0,
                depthLoadOp,
                depthStoreOp: 'store'
            }
        }
        const passEncoder = this.commandEncoder.beginRenderPass(descriptor)
        if (this._sharesRenderPass) {
            const views = []
            for (let i = 0; i < colorAttachments.length; i++) {
                appendOwnArrayItem(views, colorAttachments[i].view)
            }
            this._sharedRenderPass = { passEncoder, depthTexture, views }
        }
        return passEncoder
    }

    _endRenderPass(passEncoder) {
        if (passEncoder !== this._sharedRenderPass?.passEncoder) passEncoder.end()
    }

    _endSharedRenderPass() {
        const shared = this._sharedRenderPass
        this._sharedRenderPass = null
        shared?.passEncoder.end()
    }

    executeRenderPass(pass, program, state) {
        // Check for MRT (Multiple Render Targets)
        const outputKeys = Object.keys(pass.outputs || {})
        const isMRT = pass.drawBuffers > 1 || outputKeys.length > 1

        if (isMRT) {
            this.executeMRTRenderPass(pass, program, state, outputKeys)
            return
        }

        // Single output pass (original logic)
        let outputId = pass.outputs.color || firstOutput(pass.outputs)

        // Resolve global output to current write buffer
        const outputSurfaceName = this.parseGlobalName(outputId)
        if (outputSurfaceName) {
            if (state.writeSurfaces && state.writeSurfaces[outputSurfaceName]) {
                outputId = state.writeSurfaces[outputSurfaceName]
            }
        }

        let outputTex = this.textures.get(outputId) || state.surfaces?.[outputId]
        // Mipmapped textures render into level 0; the default view spans the
        // whole chain (for sampling) and is not a valid render attachment.
        let targetView = outputTex?.renderView || outputTex?.view

        if (outputTex?.cube) {
            const face = pass.cubeFace
            if (!Number.isInteger(face) || face < 0 || face > 5 || !outputTex.faceViews?.[face]) {
                throw {
                    code: 'ERR_INVALID_CUBE_FACE',
                    pass: pass.id,
                    texture: outputId,
                    face
                }
            }
            targetView = outputTex.faceViews[face]
        }

        // Handle screen output (direct to canvas)
        if (!outputTex && outputId === 'screen' && this.context) {
            refuseScreenOutput(this.colorOutput, pass.id)
            const currentTexture = this.context.getCurrentTexture()
            outputTex = {
                handle: currentTexture,
                view: currentTexture.createView(),
                width: this.context.canvas?.width,
                height: this.context.canvas?.height,
                format: this.canvasFormat,
                gpuFormat: this.canvasFormat
            }
            targetView = outputTex.view
        }

        if (!outputTex) {
            throw {
                code: 'ERR_TEXTURE_NOT_FOUND',
                pass: pass.id,
                texture: outputId
            }
        }

        // Resolve viewport
        const viewport = this.resolveViewport(pass, outputTex)

        // Configure color attachment
        const colorAttachment = {
            view: targetView,
            clearValue: { r: 0, g: 0, b: 0, a: 0 },
            loadOp: pass.clear ? 'clear' : 'load',
            storeOp: 'store'
        }

        // Get or create pipeline for this output format - do this BEFORE creating bind group
        const resolvedFormat = outputTex.gpuFormat || this.resolveFormat(outputTex.format || 'rgba16float')

        // Check if this is a 3D triangles pass - needs depth buffer and back-face culling
        const is3DPass = pass.drawMode === 'triangles'

        let pipeline
        let depthTex = null

        if (is3DPass) {
            const depthWrite = !(state?.scenePasses === true && pass.depthWrite === false)
            if (depthWrite) depthTex = this.getDepthTexture(outputTex.width, outputTex.height)

            pipeline = this.resolve3DRenderPipeline(program, {
                depthWrite,
                blend: pass.blend,
                format: resolvedFormat,
                cullMode: pass.cullMode
            })
        } else {
            // Standard 2D rendering
            pipeline = this.resolveRenderPipeline(program, {
                blend: pass.blend,
                topology: (pass.drawMode === 'points') ? 'point-list' : 'triangle-list',
                format: resolvedFormat
            })
        }

        let triangleInstanceCount = 1
        if (pass.drawMode === 'triangles') {
            const rawInstanceCount = ownProp(pass, 'instanceCount')
            if (rawInstanceCount !== undefined) {
                if (!Number.isSafeInteger(rawInstanceCount) || rawInstanceCount < 1) {
                    throw new RangeError(
                        `WebGPUBackend: pass '${safeErrorString(pass.id)}' instanceCount must be a positive integer, got ${safeErrorString(rawInstanceCount)}`
                    )
                }
                triangleInstanceCount = rawInstanceCount
            }
        }

        // Begin render pass
        const passEncoder = this._beginRenderPass([colorAttachment], depthTex, depthTex && pass.clear !== false ? 'clear' : 'load')

        // Create bind group for this pass using the ACTUAL pipeline's layout
        const bindGroup = this.createBindGroup(pass, program, state, pipeline)

        passEncoder.setPipeline(pipeline)
        if (bindGroup !== null) passEncoder.setBindGroup(0, bindGroup)

        if (viewport) {
            passEncoder.setViewport(viewport.x, viewport.y, viewport.w, viewport.h, 0, 1)
        }

        // Draw
        if (pass.drawMode === 'points') {
            const count = this.resolvePointCount(pass, state, outputId, outputTex)
            passEncoder.draw(count, 1, 0, 0)
        } else if (pass.drawMode === 'billboards') {
            // Billboard mode: 6 vertices per particle (2 triangles = 1 quad)
            const count = this.resolvePointCount(pass, state, outputId, outputTex)
            passEncoder.draw(count * 6, 1, 0, 0)
        } else if (pass.drawMode === 'triangles') {
            // Triangle mesh mode: vertices read from mesh textures
            const count = this.resolveMeshVertexCount(pass, state, outputTex)
            passEncoder.draw(count, triangleInstanceCount, 0, 0)
        } else {
            passEncoder.draw(3, 1, 0, 0) // Full-screen triangle
        }

        this._endRenderPass(passEncoder)
    }

    /**
     * Execute a render pass with Multiple Render Targets (MRT)
     * Used for agent simulation passes that output to multiple state textures
     */
    executeMRTRenderPass(pass, program, state, outputKeys) {
        const colorAttachments = []
        const formats = []
        let viewportTex = null

        // Resolve each output texture
        const outputKeyLen = safeArrayLength(outputKeys)
        for (let i = 0; i < outputKeyLen; i++) {
            if (!Object.hasOwn(outputKeys, i)) continue
            const outputKey = outputKeys[i]
            let outputId = pass.outputs[outputKey]

            // Resolve global output to current write buffer
            const outputSurfaceName = this.parseGlobalName(outputId)
            if (outputSurfaceName) {
                if (state.writeSurfaces && state.writeSurfaces[outputSurfaceName]) {
                    outputId = state.writeSurfaces[outputSurfaceName]
                }
            }

            const tex = this.textures.get(outputId) || state.surfaces?.[outputId]
            if (!tex) {
                console.warn(`[executeMRTRenderPass] Texture not found for ${outputId} in pass ${pass.id}`)
                this._recordMissingRenderTarget('mrt', outputId, pass.id ?? null)
                continue
            }

            // A cube texture's `view` has dimension 'cube', which is not a
            // legal colour attachment: attaching it fails render-pass
            // validation a long way from the cause. The single-output path
            // picks one face via pass.cubeFace, but an MRT pass has no way to
            // say which face each attachment writes, so reject it here.
            if (tex.cube) {
                throw new Error(
                    `Pass '${pass.id}' targets cube texture '${outputId}' from a multiple-render-target pass. ` +
                    'Cube render targets are supported only on single-output passes, which select a face via cubeFace.'
                )
            }

            if (!viewportTex) viewportTex = tex

            const resolvedFormat = tex.gpuFormat || this.resolveFormat(tex.format || 'rgba16float')
            appendOwnArrayItem(formats, resolvedFormat)

            appendOwnArrayItem(colorAttachments, {
                view: tex.renderView || tex.view,
                clearValue: { r: 0, g: 0, b: 0, a: 0 },
                loadOp: pass.clear ? 'clear' : 'load',
                storeOp: 'store'
            })
        }

        if (colorAttachments.length === 0) {
            throw {
                code: 'ERR_NO_MRT_OUTPUTS',
                pass: pass.id
            }
        }

        // Get or create MRT pipeline
        // 3D mesh MRT passes (scene G-buffer) need a depth test like the
        // single-output 3D path; without it fragments paint in submission
        // order and far surfaces overwrite near ones.
        const isMRT3D = pass.drawMode === 'triangles'

        const pipeline = this.resolveMRTRenderPipeline(program, {
            blend: pass.blend,
            topology: (pass.drawMode === 'points') ? 'point-list' : 'triangle-list',
            formats,
            depth: isMRT3D,
            cullMode: pass.cullMode
        })

        const depthTex = isMRT3D && viewportTex ? this.getDepthTexture(viewportTex.width, viewportTex.height) : null
        let mrtTriangleInstanceCount = 1
        if (isMRT3D) {
            const rawMrtInstanceCount = ownProp(pass, 'instanceCount')
            if (rawMrtInstanceCount !== undefined) {
                if (!Number.isSafeInteger(rawMrtInstanceCount) || rawMrtInstanceCount < 1) {
                    throw new RangeError(
                        `WebGPUBackend: pass '${safeErrorString(pass.id)}' instanceCount must be a positive integer, got ${safeErrorString(rawMrtInstanceCount)}`
                    )
                }
                mrtTriangleInstanceCount = rawMrtInstanceCount
            }
        }
        // Begin render pass with multiple color attachments. Batched mesh passes
        // set clear:false after the first mesh and must keep the accumulated
        // depth (mirrors the WebGL2 backend).
        const passEncoder = this._beginRenderPass(colorAttachments, depthTex, depthTex && pass.clear !== false ? 'clear' : 'load')

        // Set viewport (honoring authored pass viewport when declared, else first output texture)
        const viewport = this.resolveViewport(pass, viewportTex)
        if (viewport) {
            passEncoder.setViewport(viewport.x, viewport.y, viewport.w, viewport.h, 0, 1)
        }

        // Create bind group for this pass
        const bindGroup = this.createBindGroup(pass, program, state, pipeline)

        passEncoder.setPipeline(pipeline)
        if (bindGroup !== null) passEncoder.setBindGroup(0, bindGroup)

        // Draw
        if (pass.drawMode === 'points') {
            const count = this.resolvePointCount(pass, state, null, viewportTex)
            passEncoder.draw(count, 1, 0, 0)
        } else if (pass.drawMode === 'billboards') {
            // Billboard mode: 6 vertices per particle (2 triangles = 1 quad)
            const count = this.resolvePointCount(pass, state, null, viewportTex)
            passEncoder.draw(count * 6, 1, 0, 0)
        } else if (pass.drawMode === 'triangles') {
            // Triangle mesh mode: vertices read from mesh textures
            const count = this.resolveMeshVertexCount(pass, state, viewportTex)
            passEncoder.draw(count, mrtTriangleInstanceCount, 0, 0)
        } else {
            passEncoder.draw(3, 1, 0, 0) // Full-screen triangle
        }

        this._endRenderPass(passEncoder)
    }

    /**
     * Get or create a render pipeline with multiple render targets
     */
    resolveMRTRenderPipeline(program, { blend, topology, formats, depth = false, cullMode }, buildId) {
        const cullState = resolveCullState(cullMode, 'none')
        const formatLen = safeArrayLength(formats)
        const formatList = []
        for (let i = 0; i < formatLen; i++) {
            if (Object.hasOwn(formats, i)) appendOwnArrayItem(formatList, formats[i])
        }
        const key = `mrt_${topology || 'triangle-list'}_${joinOwnStrings(formatList, '_')}_${blend ? JSON.stringify(blend) : 'noblend'}_${depth ? 'depth' : 'nodepth'}_${cullState.cullMode}`

        if (!program.pipelineCache.has(key)) {
            // Build targets array for all outputs
            const targets = []
            for (let i = 0; i < formatList.length; i++) {
                appendOwnArrayItem(targets, {
                    format: formatList[i],
                    blend: this.resolveBlendState(blend)
                })
            }

            const descriptor = {
                layout: 'auto',
                vertex: {
                    module: program.vertexModule || this.getDefaultVertexModule(),
                    entryPoint: program.vertexEntryPoint || DEFAULT_VERTEX_ENTRY_POINT
                },
                fragment: {
                    module: program.fragmentModule || program.module,
                    entryPoint: program.fragmentEntryPoint || DEFAULT_FRAGMENT_ENTRY_POINT,
                    targets
                },
                primitive: {
                    topology: topology || 'triangle-list',
                    // Default 'none': the MRT path also carries the fullscreen
                    // GPGPU passes that compute-style effects compile down to,
                    // and WebGL2 only culls when drawMode is 'triangles'. Mesh
                    // passes ask for 'back' explicitly.
                    //
                    // Note the asymmetry if an MRT *triangles* pass is ever
                    // added: WebGL2 back-culls any triangles pass whose
                    // cullMode is not 'none', while this default leaves it
                    // unculled — so such a pass must state its cullMode
                    // explicitly or the two backends will disagree.
                    ...cullState
                }
            }
            if (depth) {
                descriptor.depthStencil = {
                    format: 'depth24plus',
                    depthWriteEnabled: true,
                    depthCompare: 'less'
                }
            }
            this._makeRenderPipeline(program, key, descriptor, buildId)
        }

        return program.pipelineCache.get(key)
    }

    /**
     * Get or create a depth texture for 3D mesh rendering.
     * @param {number} width - Required width
     * @param {number} height - Required height
     * @returns {GPUTexture} - Depth texture for mesh rendering
     */
    getDepthTexture(width, height) {
        if (!this.depthTextures) this.depthTextures = new Map()
        const key = `${width}x${height}`
        let depthTexture = this.depthTextures.get(key)
        if (depthTexture) {
            // Refresh recency: Map iterates in insertion order, so re-inserting
            // moves this size to the young end for eviction purposes.
            this.depthTextures.delete(key)
            this.depthTextures.set(key, depthTexture)
            return depthTexture
        }
        depthTexture = this.device.createTexture({
            size: { width, height, depthOrArrayLayers: 1 },
            format: 'depth24plus',
            usage: GPUTextureUsage.RENDER_ATTACHMENT
        })
        this.depthTextures.set(key, depthTexture)

        // Bound the cache. Keyed by size and never evicted, a resize drag
        // allocated one depth24plus texture per distinct viewport size and kept
        // every one of them until destroy().
        let evictBudget = this.depthTextures.size
        while (this.depthTextures.size > DEPTH_TEXTURE_CACHE_LIMIT && evictBudget-- > 0) {
            const oldestKey = this.depthTextures.keys().next().value
            const evicted = this.depthTextures.get(oldestKey)
            this.depthTextures.delete(oldestKey)
            this.retireDepthTexture(evicted)
        }
        return depthTexture
    }

    /**
     * Destroy an evicted depth texture once the GPU has finished with it.
     *
     * Destroying a texture an in-flight command buffer still references is a
     * validation error, which is why eviction cannot be immediate.
     *
     * Each eviction gets its OWN onSubmittedWorkDone(). That promise covers
     * exactly the submits outstanding when it was requested, so batching later
     * retirements behind the first one would release a texture a subsequent
     * submit can still reference. One promise per eviction is safe because the
     * victim is the LRU entry — last used in a frame that has already been
     * submitted — and eviction only happens during a resize drag, so the extra
     * promises cost nothing.
     * @param {GPUTexture} texture - Evicted depth texture
     */
    retireDepthTexture(texture) {
        if (!texture) return
        if (!this._retiredDepthTextures) this._retiredDepthTextures = []
        appendOwnArrayItem(this._retiredDepthTextures, texture)
        const finish = () => {
            const pending = this._retiredDepthTextures
            if (!pending) return
            // Teardown may have drained this list before submission finished.
            const length = safeArrayLength(pending)
            for (let i = 0; i < length; i++) {
                if (!Object.hasOwn(pending, i) || pending[i] !== texture) continue
                removeOwnItem(pending, i)
                texture.destroy()
                break
            }
        }
        this.device.queue.onSubmittedWorkDone().then(finish, finish)
    }

    /**
     * Get or create a render pipeline for 3D mesh rendering with depth test and back-face culling.
     */
    resolve3DRenderPipeline(program, { blend, format, cullMode, depthWrite = true }, buildId) {
        const key = `${depthWrite ? '3d' : '3d-forward'}|${format || 'rgba16float'}|${blend ? JSON.stringify(blend) : 'noblend'}|${cullMode || 'back'}`

        if (!program.pipelineCache.has(key)) {
            this._makeRenderPipeline(program, key, {
                layout: 'auto',
                vertex: {
                    module: program.vertexModule || this.getDefaultVertexModule(),
                    entryPoint: program.vertexEntryPoint || DEFAULT_VERTEX_ENTRY_POINT
                },
                fragment: {
                    module: program.fragmentModule || program.module,
                    entryPoint: program.fragmentEntryPoint || DEFAULT_FRAGMENT_ENTRY_POINT,
                    targets: [{
                        format: format || 'rgba16float',
                        blend: this.resolveBlendState(blend)
                    }]
                },
                primitive: {
                    topology: 'triangle-list',
                    // Forward draws keep clip Y when writing top-down color.
                    // Preserve the pass cull side, including mirrored meshes.
                    ...resolveCullState(cullMode, 'back', depthWrite)
                },
                depthStencil: depthWrite ? {
                    format: 'depth24plus',
                    depthWriteEnabled: true,
                    depthCompare: 'less'
                } : undefined
            }, buildId)
        }

        return program.pipelineCache.get(key)
    }

    resolveRenderPipeline(program, { blend, topology, format }, buildId) {
        const key = this.getPipelineKey({ blend, topology, format })

        if (!program.pipelineCache.has(key)) {
            this._makeRenderPipeline(program, key, {
                layout: 'auto',
                vertex: {
                    module: program.vertexModule || this.getDefaultVertexModule(),
                    entryPoint: program.vertexEntryPoint || DEFAULT_VERTEX_ENTRY_POINT
                },
                fragment: {
                    module: program.fragmentModule || program.module,
                    entryPoint: program.fragmentEntryPoint || DEFAULT_FRAGMENT_ENTRY_POINT,
                    targets: [{
                        format: format || 'rgba16float',
                        blend: this.resolveBlendState(blend)
                    }]
                },
                primitive: {
                    topology: topology || 'triangle-list'
                }
            }, buildId)
        }

        return program.pipelineCache.get(key)
    }

    getPipelineKey({ blend, topology, format }) {
        const blendKey = blend ? JSON.stringify(blend) : 'noblend'
        const topoKey = topology || 'triangle-list'
        return `${topoKey}|${blendKey}|${format || 'rgba16float'}`
    }

    resolveBlendState(blend) {
        if (!blend) return undefined

        const defaultBlend = {
            color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
            alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' }
        }

        if (Array.isArray(blend)) {
            const srcFactor = Object.hasOwn(blend, 0) ? blend[0] : undefined
            const dstFactor = Object.hasOwn(blend, 1) ? blend[1] : undefined
            const toFactor = (factor) => {
                // Convert uppercase WebGL-style constants to lowercase WebGPU-style
                if (typeof factor === 'string') {
                    const normalized = factor.toLowerCase().replace(/_/g, '-')
                    switch (normalized) {
                        case 'src-color': return 'src'
                        case 'dst-color': return 'dst'
                        case 'one-minus-src-color': return 'one-minus-src'
                        case 'one-minus-dst-color': return 'one-minus-dst'
                        default: return normalized
                    }
                }
                return null
            }

            const resolvedSrc = toFactor(srcFactor) || defaultBlend.color.srcFactor
            const resolvedDst = toFactor(dstFactor) || defaultBlend.color.dstFactor

            return {
                color: { srcFactor: resolvedSrc, dstFactor: resolvedDst, operation: 'add' },
                alpha: { srcFactor: resolvedSrc, dstFactor: resolvedDst, operation: 'add' }
            }
        }

        return defaultBlend
    }

    resolveViewport(pass, tex) {
        // Authored viewport resolution: the pipeline-resolved
        // numbers take precedence over a raw spec; a manually supplied
        // numeric viewport keeps its legacy direct read. Applies to both
        // texture targets and screen (authored y=0 addresses the bottom row
        // of the presented image).
        const viewport = pass.viewportResolved || pass.viewport
        if (viewport) {
            return { x: viewport.x, y: viewport.y, w: viewport.w, h: viewport.h }
        }

        if (tex?.width && tex?.height) {
            return { x: 0, y: 0, w: tex.width, h: tex.height }
        }

        if (this.context?.canvas) {
            return { x: 0, y: 0, w: this.context.canvas.width, h: this.context.canvas.height }
        }

        return null
    }

    resolvePointCount(pass, state, outputId, outputTex) {
        let count = pass.count || 1000

        if (count === 'auto' || count === 'screen' || count === 'input') {
            let refTex = null

            if (count === 'input' && pass.inputs) {
                // For particle systems, prefer xyzTex (state texture) over inputTex
                const stateInputId = pass.inputs.xyzTex || pass.inputs.inputTex
                if (stateInputId) {
                    const surfaceName = this.parseGlobalName(stateInputId)
                    if (surfaceName) {
                        refTex = state.surfaces?.[surfaceName]
                    } else {
                        refTex = this.textures.get(stateInputId)
                    }
                }
            } else {
                refTex = outputTex || this.textures.get(outputId)
            }

            if (refTex && refTex.width && refTex.height) {
                count = refTex.width * refTex.height
            } else if (this.context?.canvas) {
                count = this.context.canvas.width * this.context.canvas.height
            }
        }

        return count
    }

    /**
     * Resolve vertex count for mesh triangle draw mode.
     * Derives count from mesh position texture dimensions or explicit count.
     */
    resolveMeshVertexCount(pass, state) {
        let count = pass.count || 3  // Default to 1 triangle

        // Check if countUniform is specified - read count from uniforms at runtime
        // If uniform value is 0 or undefined, fall through to auto-detection
        if (pass.countUniform) {
            const uniformName = pass.countUniform
            // Look up in pass uniforms, then state globalUniforms
            let uniformValue = pass.uniforms?.[uniformName]
            if (uniformValue === undefined) {
                uniformValue = state.globalUniforms?.[uniformName]
            }
            if (typeof uniformValue === 'number' && uniformValue > 0) {
                count = uniformValue
                return count  // Explicit count set, use it
            }
        }

        // Auto-detect from mesh texture dimensions
        if (count === 'auto' || count === 'screen' || count === 'input' || count <= 0) {
            let refTex = null

            if (pass.inputs) {
                // For mesh rendering, prefer meshPositions texture
                const meshInputId = pass.inputs.meshPositions || pass.inputs.inputTex
                if (meshInputId) {
                    refTex = this.textures.get(meshInputId)
                    if (!refTex) {
                        // Try unscoped name (strip chain or element-id scope suffix)
                        const unscopedId = meshInputId.replace(/(?:_chain_\d+|_id_.+)$/, '')
                        if (unscopedId !== meshInputId) {
                            refTex = this.textures.get(unscopedId)
                        }
                    }
                    if (!refTex) {
                        const surfaceName = this.parseGlobalName(meshInputId)
                        if (surfaceName) {
                            refTex = state.surfaces?.[surfaceName]
                        }
                    }
                }
            }

            if (refTex && refTex.width && refTex.height) {
                count = refTex.width * refTex.height
            } else {
                count = 3  // Fallback to 1 triangle
            }
        }

        return count
    }

    /**
     * Get or create a compute pipeline for a specific entry point.
     * Supports multi-entry-point shaders like blur (downsample_main, upsample_main).
     */
    getComputePipeline(program, entryPoint) {
        const targetEntryPoint = entryPoint || program.entryPoint || 'main'

        // Check if pipeline already exists for this entry point
        if (program.pipelines?.has(targetEntryPoint)) {
            return program.pipelines.get(targetEntryPoint)
        }

        // Create new pipeline for this entry point
        const pipeline = this.device.createComputePipeline({
            layout: 'auto',
            compute: {
                module: program.module,
                entryPoint: targetEntryPoint
            }
        })

        // Cache it
        if (program.pipelines) {
            program.pipelines.set(targetEntryPoint, pipeline)
        }

        return pipeline
    }

    executeComputePass(pass, program, state) {
        // Get the pipeline for this pass's entry point (supports multi-entry-point shaders)
        const pipeline = this.getComputePipeline(program, pass.entryPoint)

        // Create bind group for this pass using the specific pipeline
        const bindGroup = this.createBindGroup(pass, program, state, pipeline)

        // Determine workgroup dispatch size
        const workgroups = this.resolveWorkgroups(pass, state)

        // Begin compute pass
        const passEncoder = this.commandEncoder.beginComputePass()
        passEncoder.setPipeline(pipeline)
        if (bindGroup !== null) passEncoder.setBindGroup(0, bindGroup)
        passEncoder.dispatchWorkgroups(workgroups[0], workgroups[1], workgroups[2])
        passEncoder.end()

        // Check if this compute pass writes to an output buffer and needs a buffer-to-texture copy
        // Support both naming conventions: output_buffer (snake_case) and outputBuffer (camelCase)
        let outputBufferBinding
        for (const binding of ownItems(program.bindings ?? [])) {
            if ((binding.name === 'output_buffer' || binding.name === 'outputBuffer') && binding.type === 'storage') {
                outputBufferBinding = binding
                break
            }
        }
        if (outputBufferBinding && pass.outputs) {
            // Get the output texture to copy to
            const outputId = pass.outputs.color || pass.outputs.fragColor || firstOutput(pass.outputs)
            if (outputId) {
                this.copyBufferToTexture(state, outputId, outputBufferBinding.name)
            }
        }
    }

    _resolveComputeTargetTexture(pass, state) {
        if (!isPlainRecord(pass)) return null
        const candidateIds = []
        const seenCandidates = new Set()
        const addCandidate = (id) => {
            if (id && !seenCandidates.has(id)) {
                seenCandidates.add(id)
                appendOwnArrayItem(candidateIds, id)
            }
        }
        const rawOutputs = ownProp(pass, 'outputs')
        const outputs = isPlainRecord(rawOutputs) ? rawOutputs : null
        const rawStorageTextures = ownProp(pass, 'storageTextures')
        const storageTextures = isPlainRecord(rawStorageTextures) ? rawStorageTextures : null
        if (outputs && Object.hasOwn(outputs, 'color')) addCandidate(outputs.color)
        if (outputs) {
            const outKeys = Object.keys(outputs)
            for (let i = 0; i < outKeys.length; i++) addCandidate(outputs[outKeys[i]])
        }
        if (storageTextures) {
            const stKeys = Object.keys(storageTextures)
            for (let i = 0; i < stKeys.length; i++) addCandidate(storageTextures[stKeys[i]])
        }
        const rawGraph = ownProp(state, 'graph')
        const graph = isPlainRecord(rawGraph) ? rawGraph : null
        const rawWriteSurfaces = ownProp(state, 'writeSurfaces')
        const writeSurfaces = isPlainRecord(rawWriteSurfaces) ? rawWriteSurfaces : null

        for (let i = 0; i < candidateIds.length; i++) {
            const textureId = candidateIds[i]
            if (textureId === 'outputTex') {
                const renderSurfaceName = ownProp(graph, 'renderSurface')
                const writeTexId = renderSurfaceName && writeSurfaces && Object.hasOwn(writeSurfaces, renderSurfaceName)
                    ? writeSurfaces[renderSurfaceName]
                    : null
                if (writeTexId) {
                    const texture = this.textures.get(writeTexId)
                    if (texture) return texture
                }
            }

            const directWriteTexId = writeSurfaces && Object.hasOwn(writeSurfaces, textureId)
                ? writeSurfaces[textureId]
                : undefined
            if (directWriteTexId) {
                const texture = this.textures.get(directWriteTexId)
                if (texture) return texture
            }

            const surfaceName = this.parseGlobalName(textureId)
            if (surfaceName) {
                const writeTexId = writeSurfaces && Object.hasOwn(writeSurfaces, surfaceName)
                    ? writeSurfaces[surfaceName]
                    : undefined
                if (writeTexId) {
                    const texture = this.textures.get(writeTexId)
                    if (texture) return texture
                }
            }

            const texture = this.textures.get(textureId)
            if (texture) return texture
        }

        return null
    }

    _passUniform(pass, state, name) {
        const passUniforms = ownProp(pass, 'uniforms')
        if (isPlainRecord(passUniforms) && Object.hasOwn(passUniforms, name)) return passUniforms[name]
        const globalUniforms = ownProp(state, 'globalUniforms')
        if (isPlainRecord(globalUniforms) && Object.hasOwn(globalUniforms, name)) return globalUniforms[name]
        return undefined
    }

    resolveWorkgroups(pass, state) {
        const rawWorkgroups = ownProp(pass, 'workgroups')
        if (rawWorkgroups !== undefined) {
            const wgLen = safeArrayLength(rawWorkgroups)
            if (!Array.isArray(rawWorkgroups) || wgLen === 0) {
                throw {
                    code: 'ERR_COMPUTE_DISPATCH_UNRESOLVED',
                    pass: ownProp(pass, 'id'),
                    detail: 'Invalid workgroups specification'
                }
            }
            const resolved = []
            for (let i = 0; i < wgLen; i++) {
                const value = Object.hasOwn(rawWorkgroups, i) ? rawWorkgroups[i] : undefined
                if (typeof value === 'string') {
                    const count = this._passUniform(pass, state, value)
                    if (Number.isSafeInteger(count) && count > 0) {
                        appendOwnArrayItem(resolved, count)
                        continue
                    }
                    throw {
                        code: 'ERR_COMPUTE_DISPATCH_UNRESOLVED',
                        pass: ownProp(pass, 'id'),
                        detail: `Invalid workgroup count for uniform ${value}`
                    }
                }
                appendOwnArrayItem(resolved, value)
            }
            return resolved
        }

        const rawSize = ownProp(pass, 'size')
        if (isPlainRecord(rawSize)) {
            const x = ownProp(rawSize, 'x') ?? ownProp(rawSize, 'width')
            const y = ownProp(rawSize, 'y') ?? ownProp(rawSize, 'height')
            const z = ownProp(rawSize, 'z') ?? ownProp(rawSize, 'depth') ?? 1
            if (x && y) {
                return [x, y, z]
            }
        }

        // Try to get output dimensions from render outputs or storage textures
        const output = this._resolveComputeTargetTexture(pass, state)

        if (output && output.width && output.height) {
            return [
                Math.ceil(output.width / 8),
                Math.ceil(output.height / 8),
                output.depth || 1
            ]
        }

        // Fall back to screen dimensions from state
        const width = ownProp(state, 'screenWidth')
        const height = ownProp(state, 'screenHeight')

        if (width && height) {
            return [
                Math.ceil(width / 8),
                Math.ceil(height / 8),
                1
            ]
        }

        throw {
            code: 'ERR_COMPUTE_DISPATCH_UNRESOLVED',
            pass: ownProp(pass, 'id'),
            detail: 'Compute dispatch dimensions could not be inferred'
        }
    }

    /**
     * Create a bind group for a pass.
     *
     * Uses the parsed shader bindings to create entries that match what the shader expects.
     * This handles the various binding conventions used in existing WGSL shaders:
     * - Individual uniform bindings (one per uniform variable)
     * - Texture + sampler pairs
     * - Uniform buffer structs
     * @param {Object} pipeline - Optional resolved pipeline to use for layout (for topology variants)
     */
    createBindGroup(pass, program, state, pipeline = null) {
        if (!Array.isArray(program.bindings)) {
            return this.createLegacyBindGroup(pass, program, state, pipeline)
        }
        let bindings = program.bindings
        const passEntryPoint = ownProp(pass, 'entryPoint')
        const rawPassInputs = ownProp(pass, 'inputs')
        const passInputs = isPlainRecord(rawPassInputs) ? rawPassInputs : null
        const rawPassOutputs = ownProp(pass, 'outputs')
        const passOutputs = isPlainRecord(rawPassOutputs) ? rawPassOutputs : null
        const rawPassStorageTextures = ownProp(pass, 'storageTextures')
        const passStorageTextures = isPlainRecord(rawPassStorageTextures) ? rawPassStorageTextures : null

        // For multi-entry-point compute shaders, filter bindings based on pass resources
        // This prevents including bindings that are optimized out by WebGPU for this entry point
        if (passEntryPoint && program.isCompute) {
            const neededBindingNames = new Set()

            // Add all input names
            if (passInputs) {
                const inputKeys = Object.keys(passInputs)
                for (let i = 0; i < inputKeys.length; i++) neededBindingNames.add(inputKeys[i])
            }

            // Add all output names
            if (passOutputs) {
                const outputKeys = Object.keys(passOutputs)
                for (let i = 0; i < outputKeys.length; i++) neededBindingNames.add(outputKeys[i])
            }

            // A storage texture is mapped separately from ordinary pass outputs.
            // Keep only storage declarations used by the selected entry point;
            // auto layouts omit declarations used exclusively by another entry.
            const usedBindings = program.entryPointBindings?.get(passEntryPoint)
            if (passStorageTextures) {
                const storageKeys = Object.keys(passStorageTextures)
                for (let i = 0; i < storageKeys.length; i++) {
                    const storageName = storageKeys[i]
                    let matchedBinding = null
                    for (let j = 0; j < bindings.length; j++) {
                        const b = bindings[j]
                        if (b.name === storageName && b.type === 'storage_texture') {
                            matchedBinding = b
                            break
                        }
                    }
                    if (matchedBinding && (!usedBindings || usedBindings.has(matchedBinding.binding))) {
                        neededBindingNames.add(storageName)
                    }
                }
            }

            for (let i = 0; i < bindings.length; i++) {
                const binding = bindings[i]
                if (binding.type === 'storage' || binding.type === 'uniform' || binding.type === 'sampler') {
                    if (!usedBindings || usedBindings.has(binding.binding)) neededBindingNames.add(binding.name)
                }
            }

            // Filter bindings to only those explicitly used by this pass
            const filtered = []
            for (let i = 0; i < bindings.length; i++) {
                const b = bindings[i]
                if (neededBindingNames.has(b.name)) appendOwnArrayItem(filtered, b)
            }
            bindings = filtered
        }

        // An automatic layout can omit group 0 when the entry point uses no resources.
        if (bindings.length === 0) return null

        const entries = []
        // Bind each view and choose its sampler from the same resolved texture.
        const textureMap = new Map()
        if (passInputs) {
            const inputKeys = Object.keys(passInputs)
            for (let i = 0; i < inputKeys.length; i++) {
                const inputName = inputKeys[i]
                const texId = passInputs[inputName]
                let texture

                // Parse global texture reference
                const surfaceName = this.parseGlobalName(texId)

                // Mesh data textures (global_meshN_positions/normals/uvs) are static
                // uploads from loadOBJ, not ping-pong surfaces. Chain scoping can create
                // a same-named ping-pong surface in state.surfaces; binding that empty
                // surface instead of the uploaded mesh texture makes the vertex shader
                // read zeroed positions and the mesh renders degenerate (blank). Resolve
                // these to the uploaded texture by its chain-stripped name first.
                const unscopedMeshId = typeof texId === 'string' ? texId.replace(/(?:_chain_\d+|_id_.+)$/, '') : texId
                const isMeshData = typeof unscopedMeshId === 'string' &&
                    /^global_mesh\d+_(?:positions|normals|uvs)$/.test(unscopedMeshId)

                const surfaces = ownProp(state, 'surfaces')
                const surfaceEntry = surfaceName && isPlainRecord(surfaces) && Object.hasOwn(surfaces, surfaceName)
                    ? surfaces[surfaceName]
                    : null
                if (surfaceEntry && !isMeshData && surfaceEntry.view) {
                    texture = surfaceEntry
                } else {
                    texture = this.textures.get(texId)
                    if (!texture && (surfaceName || isMeshData) && unscopedMeshId !== texId) {
                        texture = this.textures.get(unscopedMeshId)
                    }
                }
                if (texture) {
                    textureMap.set(inputName, texture)
                    if (inputName === 'inputTex') {
                        textureMap.set('tex0', texture)
                        textureMap.set('inputColor', texture)
                    }
                }
            }
        }

        // WebGL2 createTexture sets NEAREST min/mag on every surface render target
        // (and NEAREST mag + LINEAR_MIPMAP_LINEAR min on 2D textures with mipmaps: true);
        // WebGPU historically bound the LINEAR 'default' sampler for all inputs
        // when a pass declared no samplerTypes, so filter effects sampled their
        // intermediate surface input LINEAR on WebGPU vs NEAREST on WebGL2 — a parity
        // gap. Mirror WebGL2: surface inputs sample NEAREST, 2D mipmapped inputs
        // sample 'mipmap2d' (nearest mag, trilinear min), and external (video/image)
        // uploads keep LINEAR. Cube textures (such as the reflection probe) use
        // their own explicit samplerTypes entry and must not flip 2D inputs.
        let inputSamplerDefault = 'nearest'
        for (const texture of textureMap.values()) {
            if (texture.isExternal) {
                inputSamplerDefault = 'default'
                break
            }
            if (texture.mipmaps && !texture.cube) inputSamplerDefault = 'mipmap2d'
        }

        // Create entries based on parsed shader bindings
        const rawSamplerTypes = ownProp(pass, 'samplerTypes')
        const samplerTypes = isPlainRecord(rawSamplerTypes) ? rawSamplerTypes : null
        for (let bi = 0; bi < bindings.length; bi++) {
            const binding = bindings[bi]
            if (binding.group !== 0) continue // Only support group 0 for now

            const entry = { binding: binding.binding }

            if (binding.type === 'texture') {
                // Find the texture view for this binding
                let view = textureMap.get(binding.name)?.view
                if (!view) {
                    // Try to find by common patterns
                    if (binding.name.startsWith('tex')) {
                        const idx = parseCanonicalStepKey(binding.name.slice(3))
                        const inputKeys = Object.keys(passInputs || {})
                        if (idx !== null && idx < inputKeys.length) {
                            view = textureMap.get(inputKeys[idx])?.view
                        }
                    }
                    // Removed aggressive fallback to first available texture
                    // This allows falling through to dummyTextureView (transparent black)
                    // which is correct for optional/unbound textures.
                }

                // Use dummy texture if no view found - ensures bind group completeness
                if (!view) {
                    view = this.dummyTextureView
                }

                if (view) {
                    entry.resource = view
                    appendOwnArrayItem(entries, entry)
                }
            } else if (binding.type === 'sampler') {
                let samplerType = samplerTypes && Object.hasOwn(samplerTypes, binding.name)
                    ? samplerTypes[binding.name]
                    : undefined
                if (!samplerType) {
                    const sampledName = program.samplerTextureNames?.get(binding.name)
                    const sampledTexture = textureMap.get(sampledName)
                    samplerType = sampledTexture?.is3D
                        ? (sampledTexture.filter === 'nearest' ? 'nearest' : 'default')
                        : sampledTexture?.cube
                            ? (sampledTexture.mipmaps ? 'mipmap' : 'default')
                            : inputSamplerDefault
                }
                entry.resource = this.samplers.get(samplerType) || this.samplers.get('default')
                appendOwnArrayItem(entries, entry)
            } else if (binding.type === 'uniform') {
                // Check if this is a struct or individual uniform
                const isStruct = binding.typeDecl && !binding.typeDecl.includes('<') &&
                    binding.typeDecl !== 'f32' && binding.typeDecl !== 'i32' &&
                    binding.typeDecl !== 'u32' && binding.typeDecl !== 'bool' &&
                    !binding.typeDecl.startsWith('vec') && !binding.typeDecl.startsWith('mat')


                if (isStruct) {
                    // Scene programs opt in to per-binding struct packing: each
                    // struct binding gets its own buffer laid out from its own
                    // declaration (the vertex and fragment stages declare
                    // different structs, and lights are an array of structs —
                    // neither is representable by the shared program-wide
                    // buffer below).
                    let uniformBuffer = null
                    if (program.perBindingUniforms) {
                        const layout = this.getBindingStructLayout(program, binding.typeDecl)
                        if (layout) {
                            const merged = Object.create(null)
                            const stateGlobals = ownProp(state, 'globalUniforms')
                            if (isPlainRecord(stateGlobals)) Object.assign(merged, stateGlobals)
                            const localUniforms = ownProp(pass, 'uniforms')
                            if (isPlainRecord(localUniforms)) Object.assign(merged, localUniforms)
                            const data = this.packBindingStruct(layout, merged)
                            uniformBuffer = this.getBufferFromPool(data.byteLength)
                            if (!uniformBuffer) {
                                uniformBuffer = this.device.createBuffer({
                                    size: data.byteLength,
                                    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
                                })
                            }
                            this.queue.writeBuffer(uniformBuffer, 0, data.buffer, 0, data.byteLength)
                            appendOwnArrayItem(this.activeUniformBuffers, uniformBuffer)
                        }
                    }
                    // Default: one program-wide uniform buffer (2D effect path)
                    if (!uniformBuffer) {
                        uniformBuffer = this.createUniformBuffer(pass, state, program)
                    }
                    if (uniformBuffer) {
                        entry.resource = { buffer: uniformBuffer }
                        appendOwnArrayItem(entries, entry)
                    }
                } else {
                    // Individual uniform - create small buffer for this value
                    // Use 0 as default for missing/invalid uniforms to ensure bind group completeness
                    let value = this._passUniform(pass, state, binding.name)

                    // Handle missing, null, or invalid values by providing sensible defaults
                    if (value === undefined || value === null ||
                        (typeof value !== 'number' && typeof value !== 'boolean' &&
                         !this._isUniformArray(value))) {
                        // Provide sensible defaults based on type
                        if (binding.typeDecl === 'i32' || binding.typeDecl === 'u32') {
                            value = 0
                        } else if (binding.typeDecl.startsWith('vec2')) {
                            value = [0, 0]
                        } else if (binding.typeDecl.startsWith('vec3')) {
                            value = [0, 0, 0]
                        } else if (binding.typeDecl.startsWith('vec4')) {
                            value = [0, 0, 0, 0]
                        } else if (binding.typeDecl.startsWith('array<')) {
                            // array<vec4<f32>, N> / array<f32, N> / etc.
                            // Default to a zero-filled flat float buffer sized for the array,
                            // so the bind group buffer matches the shader's expected size.
                            const m = binding.typeDecl.match(/^array<\s*([^,>]+(?:<[^>]+>)?)\s*,\s*(\d+)\s*>/)
                            if (m) {
                                const elemType = m[1].trim()
                                let stride = 16 // vec4 stride
                                if (elemType === 'f32' || elemType === 'i32' || elemType === 'u32') stride = 4
                                else if (elemType.startsWith('vec2')) stride = 8
                                else if (elemType.startsWith('vec3') || elemType.startsWith('vec4')) stride = 16
                                const count = this._safeUniformArrayCount(m[2], stride)
                                value = count !== null ? Array.from({ __proto__: null, length: (count * stride) / 4 }, () => 0) : 0
                            } else {
                                value = 0
                            }
                        } else if (binding.typeDecl.startsWith('mat3')) {
                            // mat3x3<f32>: identity is the neutral transform default, and
                            // yields a correct 48-byte buffer instead of a 4-byte scalar.
                            value = [1, 0, 0, 0, 1, 0, 0, 0, 1]
                        } else if (binding.typeDecl.startsWith('mat4x4')) {
                            value = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
                        } else {
                            value = 0 // Default for f32 and others
                        }
                    }
                    const buffer = this.createSingleUniformBuffer(value, binding.typeDecl)
                    if (buffer) {
                        entry.resource = { buffer }
                        appendOwnArrayItem(this.activeUniformBuffers, buffer)
                        appendOwnArrayItem(entries, entry)
                    }
                }
            } else if (binding.type === 'storage') {
                // Storage buffers - create or get storage buffer
                const storage = this.createStorageBuffer(binding, pass, state)
                if (storage) {
                    entry.resource = { buffer: storage }
                    appendOwnArrayItem(entries, entry)
                }
            } else if (binding.type === 'storage_texture') {
                // Storage textures for compute shader output
                const storageView = this.createStorageTextureView(binding, pass, state)
                if (storageView) {
                    entry.resource = storageView
                    appendOwnArrayItem(entries, entry)
                }
            }
        }

        const targetPipeline = pipeline || program.pipeline
        return this.createBindGroupFromEntries(targetPipeline.getBindGroupLayout(0), entries)
    }

    /**
     * Create a bind group from explicit entries, retrying with progressively
     * filtered entries when the browser reports optimized-out bindings.
     * The retry decision is made from the structured diagnostic union
     * (parsed `bindingIndex`), not by re-matching the raw browser string.
     */
    createBindGroupFromEntries(layout, entries) {
        try {
            return this.device.createBindGroup({
                layout,
                entries
            })
        } catch (err) {
            // Fall back to retry loop only on binding errors
            const diagnostic = toDiagnostic(err, { backend: 'webgpu', stage: 'bind' })
            if (diagnostic.bindingIndex === undefined) {
                throw err
            }

            // Use retry loop with filtered entries (rare case)
            let currentEntries = entries
            const maxRetries = 10

            for (let attempt = 0; attempt < maxRetries; attempt++) {
                const problemBinding = diagnostic.bindingIndex
                const filteredEntries = []
                for (let i = 0; i < currentEntries.length; i++) {
                    const item = currentEntries[i]
                    if (item.binding !== problemBinding) appendOwnArrayItem(filteredEntries, item)
                }
                currentEntries = filteredEntries

                try {
                    return this.device.createBindGroup({
                        layout,
                        entries: currentEntries
                    })
                } catch (retryErr) {
                    const retryDiagnostic = toDiagnostic(retryErr, { backend: 'webgpu', stage: 'bind' })
                    if (retryDiagnostic.bindingIndex === undefined) {
                        throw retryErr
                    }
                    diagnostic.bindingIndex = retryDiagnostic.bindingIndex
                    continue
                }
            }

            throw err
        }
    }

    /**
     * Create a buffer for a single uniform value.
     * Reuses pre-allocated typed arrays to minimize per-frame allocations.
     */
    _safeUniformArrayCount(rawCount, stride) {
        const count = Number(rawCount)
        if (!Number.isSafeInteger(count) || count <= 0) return null
        const byteSize = count * stride
        if (!Number.isSafeInteger(byteSize)) return null
        const limits = this.device?.limits
        const bindingSize = limits?.maxUniformBufferBindingSize
        const bufferSize = limits?.maxBufferSize
        const maxUniform = Number.isFinite(bindingSize) && bindingSize > 0 ? bindingSize : Number.POSITIVE_INFINITY
        const maxBuf = Number.isFinite(bufferSize) && bufferSize > 0 ? bufferSize : Number.POSITIVE_INFINITY
        const limit = Math.min(maxUniform, maxBuf, MAX_SINGLE_UNIFORM_ARRAY_BYTES)
        if (byteSize > limit) return null
        return count
    }

    createSingleUniformBuffer(value, typeDecl) {
        let data
        let byteLength

        if (typeof value === 'boolean' && typeDecl !== 'i32' && typeDecl !== 'u32') {
            // A boolean bound to an f32 uniform: write 1.0 or 0.0. The int
            // bits of 1 read as an f32 are a denormal the GPU flushes to
            // zero, so `x != 0.0` never held (filter/pixelSort's darkest).
            this._singleUniformFloat32[0] = value ? 1 : 0
            data = this._singleUniformFloat32
            byteLength = 4
        } else if (typeof value === 'boolean') {
            // Reuse pre-allocated int32 array
            this._singleUniformInt32[0] = value ? 1 : 0
            data = this._singleUniformInt32
            byteLength = 4
        } else if (typeof value === 'number') {
            if (typeDecl === 'i32' || typeDecl === 'u32') {
                this._singleUniformInt32[0] = Math.round(value)
                data = this._singleUniformInt32
                byteLength = 4
            } else {
                this._singleUniformFloat32[0] = value
                data = this._singleUniformFloat32
                byteLength = 4
            }
        } else if (this._isUniformArray(value)) {
            const view = ArrayBuffer.isView(value)
            const length = view ? numericViewLength(value) : value.length
            if (!Number.isSafeInteger(length) || length < 0) return null
            // A shrunken buffer reports the same length as a live empty view.
            if (view && length === 0) {
                try {
                    Float32Array.prototype.at.call(value, 0)
                } catch {
                    return null
                }
            }
            if (length >= 2 && length <= 4) {
                const kind = typeof typeDecl === 'string' && wgslPrimitive(typeDecl.replace(/\s+/g, ''))?.kind
                const integer = kind === 'i32s' || kind === 'u32s'
                data = integer ? this._singleUniformInt32 : this._singleUniformFloat32
                for (let i = 0; i < length; i++) {
                    const component = safeUniformFloat(value, i)
                    data[i] = integer ? Math.round(component) : component
                }
                if (length === 3) data[3] = 0
                byteLength = length === 2 ? 8 : 16
            } else if (length === 9) {
                // mat3x3<f32>: 3 columns, each padded to vec4 (16 bytes) = 48 bytes total.
                // Reuse the pre-allocated buffer to honor this function's no-per-frame-alloc contract.
                const mat3buf = this._singleUniformMat3Float32
                for (let col = 0; col < 3; col++) {
                    mat3buf[col * 4 + 0] = safeUniformFloat(value, col * 3 + 0)
                    mat3buf[col * 4 + 1] = safeUniformFloat(value, col * 3 + 1)
                    mat3buf[col * 4 + 2] = safeUniformFloat(value, col * 3 + 2)
                    mat3buf[col * 4 + 3] = 0  // column padding
                }
                data = mat3buf
                byteLength = 48
            } else {
                // Fallback for other sizes — handle large arrays (e.g. audio waveform
                // declared as array<vec4<f32>, 32> in WGSL, which needs a 512-byte
                // buffer). When the typeDecl indicates a vec4 array, pad each input
                // entry up to 16-byte stride so the buffer size matches the shader's
                // expected minimum binding size.
                let size = length
                if (typeof typeDecl === 'string' && /^array<\s*vec4/.test(typeDecl)) {
                    const m = typeDecl.match(/^array<[^,>]+(?:<[^>]+>)?\s*,\s*(\d+)\s*>/)
                    const rawCount = m ? m[1] : Math.ceil(length / 4)
                    const count = this._safeUniformArrayCount(rawCount, 16)
                    if (count === null) return null
                    size = count * 4
                } else if (length && this._safeUniformArrayCount(length, 4) === null) {
                    return null
                }
                if (isFloat32View(value) && length === size) {
                    data = value
                } else {
                    data = new Float32Array(size)
                    const copyLen = Math.min(length, size)
                    for (let i = 0; i < copyLen; i++) data[i] = safeUniformFloat(value, i)
                }
                byteLength = size * Float32Array.BYTES_PER_ELEMENT
            }
        }

        if (!data) return null

        // Get buffer from pool or create new one
        const bufferSize = Math.max(byteLength, 16)
        let buffer = this.getBufferFromPool(bufferSize)

        if (!buffer) {
            buffer = this.device.createBuffer({
                size: bufferSize,
                usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
            })
        }

        // A caller-supplied Float32Array can shadow its backing store and offset.
        this.queue.writeBuffer(buffer, 0, TYPED_ARRAY_BUFFER.call(data), TYPED_ARRAY_BYTE_OFFSET.call(data), byteLength)
        return buffer
    }

    /**
     * Create or get a storage buffer for compute shaders.
     * Storage buffers persist across passes within an effect.
     *
     * @param {object} binding - Parsed binding info from shader
     * @param {object} pass - Pass definition
     * @param {object} state - Current render state (includes screenWidth, screenHeight)
     * @returns {GPUBuffer|null}
     */
    createStorageBuffer(binding, pass, state) {
        const bufferName = binding.name
        const rawWidth = state?.screenWidth
        const rawHeight = state?.screenHeight
        const width = rawWidth === undefined || rawWidth === null ? 1280 : rawWidth
        const height = rawHeight === undefined || rawHeight === null ? 720 : rawHeight
        if (!Number.isSafeInteger(width) || width <= 0 || !Number.isSafeInteger(height) || height <= 0) {
            return null
        }

        // Determine buffer size based on binding type and context
        let byteSize = 0

        // For output buffers (both naming conventions): 4 floats per pixel (RGBA) * width * height
        if (bufferName === 'output_buffer' || bufferName === 'outputBuffer') {
            byteSize = width * height * 4 * 4 // 4 channels * 4 bytes per float
        }
        // For stats_buffer: enough for all workgroups + 2 for final result
        // Max workgroups = ceil(width/8) * ceil(height/8)
        else if (bufferName === 'stats_buffer') {
            const workgroupsX = Math.ceil(width / 8)
            const workgroupsY = Math.ceil(height / 8)
            const numWorkgroups = workgroupsX * workgroupsY
            // Layout: [global_min, global_max, wg0_min, wg0_max, ...]
            // 2 floats for final + 2 floats per workgroup
            byteSize = (2 + numWorkgroups * 2) * 4 // floats * 4 bytes
        }
        // For downsample buffers and others, estimate based on typical usage
        else if (bufferName.includes('downsample')) {
            // Assume 1/16 of original size
            byteSize = Math.ceil(width / 4) * Math.ceil(height / 4) * 4 * 4
        }
        else {
            // Default to screen-sized RGBA buffer
            byteSize = width * height * 4 * 4
        }

        if (!Number.isSafeInteger(byteSize) || byteSize <= 0) return null

        // Ensure minimum size and alignment
        byteSize = Math.max(256, byteSize)
        const alignedByteSize = Math.ceil(byteSize / 256) * 256 // Align to 256 bytes
        if (!Number.isSafeInteger(alignedByteSize) || alignedByteSize <= 0) return null
        const maxBufferSize = this.device?.limits?.maxBufferSize
        if (maxBufferSize !== undefined && alignedByteSize > maxBufferSize) return null
        byteSize = alignedByteSize

        const existing = this.storageBuffers.get(bufferName)
        if (existing?.size >= byteSize) return existing

        const buffer = this.device.createBuffer({
            size: byteSize,
            usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST
        })

        if (existing) appendOwnArrayItem(this.retiredStorageBuffers, existing)
        this.storageBuffers.set(bufferName, buffer)
        return buffer
    }

    /**
     * Create a storage texture view for compute shader output.
     * Storage textures allow direct writes from compute shaders via textureStore().
     *
     * @param {object} binding - Parsed binding info from shader
     * @param {object} pass - Pass definition
     * @param {object} state - Current render state
     * @returns {GPUTextureView|null}
     */
    createStorageTextureView(binding, pass, state) {
        // Determine which texture to use
        // Look in pass.storageTextures for mapping: shader_name -> texture_id
        const rawStorageTextures = ownProp(pass, 'storageTextures')
        const storageTextures = isPlainRecord(rawStorageTextures) ? rawStorageTextures : null
        const textureId = storageTextures && Object.hasOwn(storageTextures, binding.name)
            ? storageTextures[binding.name]
            : undefined


        if (!textureId) {
            // Default to outputTex if no explicit mapping
            if (binding.name === 'output_texture') {
                return this.getOutputStorageView(state)
            }
            console.warn(`No storage texture mapping for ${binding.name}`)
            return null
        }

        // Map textureId to actual texture via state.writeSurfaces
        if (textureId === 'outputTex') {
            return this.getOutputStorageView(state)
        }

        const rawWriteSurfaces = ownProp(state, 'writeSurfaces')
        const writeSurfaces = isPlainRecord(rawWriteSurfaces) ? rawWriteSurfaces : null

        // Check if it's a surface reference (o0-o7)
        const surfacePattern = /^o[0-7]$/
        if (surfacePattern.test(textureId)) {
            const writeTex = writeSurfaces && Object.hasOwn(writeSurfaces, textureId)
                ? writeSurfaces[textureId]
                : undefined
            if (writeTex) {
                const texture = this.textures.get(writeTex)
                if (texture) {
                    // Mipmapped textures write into level 0 (single-mip view);
                    // the default view spans the whole chain and is not a
                    // valid storage binding.
                    return texture.renderView || texture.view
                }
            }
        }

        // Check if it's a global surface reference
        const surfaceName = this.parseGlobalName(textureId)
        if (surfaceName) {
            const writeTex = writeSurfaces && Object.hasOwn(writeSurfaces, surfaceName)
                ? writeSurfaces[surfaceName]
                : undefined
            if (writeTex) {
                const texture = this.textures.get(writeTex)
                if (texture) {
                    // Mipmapped textures write into level 0 (single-mip view);
                    // the default view spans the whole chain and is not a
                    // valid storage binding.
                    return texture.renderView || texture.view
                }
            }
        }

        // Look up in textures map
        const texture = this.textures.get(textureId)
        if (texture) {
            return texture.renderView || texture.view
        }

        console.warn(`Storage texture ${textureId} not found`)
        return null
    }

    /**
     * Get the storage texture view for compute output.
     * Uses the render surface's write texture which has STORAGE_BINDING usage.
     */
    getOutputStorageView(state) {
        // Use the graph's render surface, not a hardcoded default
        const renderSurfaceName = state?.graph?.renderSurface
        if (renderSurfaceName) {
            const writeTex = state?.writeSurfaces?.[renderSurfaceName]
            if (writeTex) {
                const texture = this.textures.get(writeTex)
                if (texture) {
                    // Mipmapped textures write into level 0 (single-mip view);
                    // the default view spans the whole chain and is not a
                    // valid storage binding.
                    return texture.renderView || texture.view
                }
            }
        }

        // Fallback: create a temporary storage texture if surface not available
        console.warn('Render surface write texture not found, using fallback storage texture')
        this._recordMissingRenderTarget('storage-surface', renderSurfaceName ?? null, null)
        const width = state?.screenWidth || 1280
        const height = state?.screenHeight || 720
        const key = `outputStorage_${width}x${height}`

        if (!this.storageTextures) {
            this.storageTextures = new Map()
        }

        if (this.storageTextures.has(key)) {
            return this.storageTextures.get(key).view
        }

        const texture = this.device.createTexture({
            size: { width, height },
            format: 'rgba16float',
            // Include COPY_DST so copyTextureToTexture can target this texture
            // (used by the chain-handoff path). Without it Dawn rejects with
            // "Destination texture needs to have CopyDst and RenderAttachment
            // usage" — this storage texture has RENDER_ATTACHMENT but was
            // missing COPY_DST.
            usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING |
                   GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT
        })

        let view
        try {
            view = texture.createView()
        } catch (error) {
            try {
                texture?.destroy?.()
            } catch {
                // Preserve original createView error.
            }
            throw error
        }
        this.storageTextures.set(key, { texture, view, width, height })

        return view
    }

    /**
     * Legacy bind group creation for shaders that don't have parsed bindings.
     */
    createLegacyBindGroup(pass, program, state, pipeline = null) {
        const target = pipeline || program.pipeline
        // A standalone MRT shader without a target layout cannot use this legacy path.
        if (!target) {
            const outputs = program.fragmentOutputCount ?? 'multiple'
            throw new Error(
                `Program '${pass.program}' has no eager pipeline to take a bind group layout from: ` +
                `its fragment stage declares ${outputs} @location outputs, so it is MRT-only. ` +
                `The legacy bind group path is for shaders with no @binding declarations at all; ` +
                `declare them so the parsed-binding path builds the group instead.`
            )
        }

        const entries = []
        let binding = 0
        const legacyInputs = ownProp(pass, 'inputs')
        const legacySamplerTypes = ownProp(pass, 'samplerTypes')

        // Bind input textures (alternating texture/sampler)
        if (isPlainRecord(legacyInputs)) {
            const inputKeys = Object.keys(legacyInputs)
            for (let i = 0; i < inputKeys.length; i++) {
                const samplerName = inputKeys[i]
                const texId = legacyInputs[samplerName]
                let textureView

                // "none" means bind the dummy/blank texture
                if (texId === 'none') {
                    textureView = this.dummyTextureView
                } else {
                    const surfaceName = this.parseGlobalName(texId)
                    if (surfaceName) {
                        // Global surface - use the current read texture from state
                        // The pipeline handles ping-pong via updateFrameSurfaceBindings
                        const surfaces = ownProp(state, 'surfaces')
                        textureView = isPlainRecord(surfaces) && Object.hasOwn(surfaces, surfaceName)
                            ? surfaces[surfaceName]?.view
                            : undefined
                    } else {
                        textureView = this.textures.get(texId)?.view
                    }
                }

                // Fall back to dummy texture if texture not found
                if (!textureView) {
                    textureView = this.dummyTextureView
                }

                if (textureView) {
                    appendOwnArrayItem(entries, {
                        binding: binding++,
                        resource: textureView
                    })

                    // Match WebGL2 surface filtering (NEAREST) for surface inputs;
                    // external (video/image) uploads are LINEAR on WebGL2, keep LINEAR.
                    // 3D textures honor their authored `filter` spec; mipmapped
                    // 2D textures sample through the mipmap-capable sampler.
                    const texRec = this.textures.get(texId) ||
                        (typeof texId === 'string' ? this.textures.get(texId.replace(/(?:_chain_\d+|_id_.+)$/, '')) : null)
                    const legacyDefault = texRec?.isExternal ? 'default'
                        : texRec?.is3D ? (texRec.filter === 'linear' ? 'default' : 'nearest')
                        : texRec?.mipmaps ? (texRec.cube ? 'mipmap' : 'mipmap2d') : 'nearest'
                    const explicitSampler = isPlainRecord(legacySamplerTypes) && Object.hasOwn(legacySamplerTypes, samplerName)
                        ? legacySamplerTypes[samplerName]
                        : undefined
                    const samplerType = explicitSampler || legacyDefault
                    appendOwnArrayItem(entries, {
                        binding: binding++,
                        resource: this.samplers.get(samplerType) || this.samplers.get('default')
                    })
                }
            }
        }

        // Create uniform buffer if needed
        if (ownProp(pass, 'uniforms') || ownProp(state, 'globalUniforms')) {
            const uniformBuffer = this.createUniformBuffer(pass, state)
            if (uniformBuffer) {
                appendOwnArrayItem(entries, {
                    binding: binding++,
                    resource: {
                        buffer: uniformBuffer
                    }
                })
            }
        }

        const bindGroup = this.device.createBindGroup({
            layout: target.getBindGroupLayout(0),
            entries
        })

        return bindGroup
    }

    /**
     * Create a uniform buffer with proper std140 alignment.
     *
     * Alignment rules (simplified for common types):
     * - float, int, uint, bool: 4-byte align
     * - vec2: 8-byte align
     * - vec3, vec4: 16-byte align
     * - mat3: 48 bytes (3 x vec4 with 16-byte align)
     * - mat4: 64 bytes (4 x vec4)
     */
    createUniformBuffer(pass, state, program = null) {
        // Merge uniforms into pre-allocated object to avoid per-frame allocation
        // Pass uniforms first (from DSL/effect defaults), then globalUniforms on top
        const merged = this._mergedUniforms
        const mergedKeys = this._mergedUniformKeys

        // Clear previous keys (set to undefined to avoid delete deopt)
        for (let i = 0; i < mergedKeys.length; i++) {
            merged[mergedKeys[i]] = undefined
        }
        mergedKeys.length = 0

        // Copy pass uniforms (these include resolved oscillators, midi, audio values)
        const rawPassUniforms = ownProp(pass, 'uniforms')
        const passUniforms = isPlainRecord(rawPassUniforms) ? rawPassUniforms : null
        if (passUniforms) {
            for (const key in passUniforms) {
                if (!Object.hasOwn(passUniforms, key)) continue
                const val = passUniforms[key]
                if (val !== undefined) {
                    merged[key] = val
                    appendOwnArrayItem(mergedKeys, key)
                }
            }
        }

        // Copy global uniforms (time, resolution, etc.) but SKIP keys already in pass.uniforms
        // Pass uniforms take precedence because they contain resolved automation values
        const rawGlobalUniforms = ownProp(state, 'globalUniforms')
        const globalUniforms = isPlainRecord(rawGlobalUniforms) ? rawGlobalUniforms : null
        if (globalUniforms) {
            for (const key in globalUniforms) {
                if (!Object.hasOwn(globalUniforms, key)) continue
                // Skip if pass.uniforms already has this key - pass.uniforms has resolved automation values
                if (passUniforms && Object.hasOwn(passUniforms, key)) continue
                const val = globalUniforms[key]
                if (val !== undefined) {
                    if (merged[key] === undefined) {
                        appendOwnArrayItem(mergedKeys, key)
                    }
                    merged[key] = val
                }
            }
        }

        if (mergedKeys.length === 0) {
            return null
        }

        // Check if program has a packed uniform layout
        const packedLayout = program?.packedUniformLayout

        // Pack uniforms into buffer using layout if available
        const data = packedLayout
            ? this.packUniformsWithLayout(merged, packedLayout)
            : this.packUniforms(merged)

        // Determine the buffer size we actually need. Some shaders declare a
        // Uniforms struct whose minimum binding size exceeds what the packed
        // layout parser inferred (e.g. `data: array<vec4<f32>, 2>` is 32 bytes
        // but if the parser only matched references to data[0] the inferred
        // size collapses to 16). Use the program's `declaredUniformBufferSize`
        // if known so the buffer matches the shader's actual struct.
        const declaredMin = program?.declaredUniformBufferSize || 0
        const bufferSize = Math.max(data.byteLength, declaredMin, 16)

        // Get or create buffer from pool. Note: pool entries are sized large
        // enough for any prior request, so the pool is fine for the larger
        // declared size too.
        let buffer = this.getBufferFromPool(bufferSize)

        if (!buffer) {
            buffer = this.device.createBuffer({
                size: bufferSize,
                usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
            })
        }

        if (data.byteLength < bufferSize) {
            const padded = new Uint8Array(bufferSize)
            padded.set(new Uint8Array(data.buffer || data, data.byteOffset || 0, data.byteLength))
            this.queue.writeBuffer(buffer, 0, padded.buffer, 0, bufferSize)
        } else {
            this.queue.writeBuffer(buffer, 0, data.buffer || data, data.byteOffset || 0, data.byteLength)
        }
        appendOwnArrayItem(this.activeUniformBuffers, buffer)

        return buffer
    }

    /**
     * Get a buffer from the pool or return null if none available.
     */
    getBufferFromPool(requiredSize) {
        const pool = this.uniformBufferPool
        const count = safeArrayLength(pool)
        for (let i = 0; i < count; i++) {
            if (!Object.hasOwn(pool, i)) continue
            const buffer = pool[i]
            if (buffer.size >= requiredSize) {
                removeOwnItem(pool, i)
                return buffer
            }
        }
        return null
    }

    /**
     * Pack uniforms into an ArrayBuffer following std140 alignment rules.
     * Reuses pre-allocated buffer when possible to minimize per-frame allocations.
     */
    packUniforms(uniforms) {
        const alignTo = (currentOffset, alignment) => {
            return Math.ceil(currentOffset / alignment) * alignment
        }

        // Snapshot own entries once and calculate exact required size including std140 alignment padding
        const snapshot = []
        let estimatedSize = 0
        if (isPlainRecord(uniforms)) {
            const keys = Object.keys(uniforms)
            for (let k = 0; k < keys.length; k++) {
                const value = uniforms[keys[k]]
                if (value === undefined || value === null) continue
                if (typeof value === 'boolean' || typeof value === 'number') {
                    estimatedSize = alignTo(estimatedSize, 4) + 4
                    appendOwnArrayItem(snapshot, { kind: typeof value, value, len: 0 })
                } else if (Array.isArray(value)) {
                    const len = safeArrayLength(value)
                    if (len === 0 || len * 4 > MAX_SINGLE_UNIFORM_ARRAY_BYTES) continue
                    const copy = new Float32Array(len)
                    for (let i = 0; i < len; i++) {
                        copy[i] = readNumericElement(value, i, false)
                    }
                    if (len === 2) {
                        estimatedSize = alignTo(estimatedSize, 8) + 8
                    } else if (len === 3 || len === 4) {
                        estimatedSize = alignTo(estimatedSize, 16) + 16
                    } else if (len === 9) {
                        estimatedSize = alignTo(estimatedSize, 16) + 48
                    } else if (len === 16) {
                        estimatedSize = alignTo(estimatedSize, 16) + 64
                    } else {
                        estimatedSize = alignTo(estimatedSize, 4) + len * 4
                    }
                    appendOwnArrayItem(snapshot, { kind: 'array', value: copy, len })
                }
            }
        }

        // Round up to next 16 bytes and add padding for struct compatibility
        // Many compute shaders use vec4-packed structs up to 256 bytes
        const bufferSize = Math.max(256, Math.ceil((estimatedSize + 64) / 16) * 16)

        // Reuse pre-allocated buffer if large enough, otherwise allocate new one
        let buffer, view
        if (bufferSize <= this._uniformBufferSize) {
            buffer = this._uniformBufferData
            view = this._uniformDataView
            new Uint8Array(buffer, 0, bufferSize).fill(0)
        } else {
            // Need larger buffer - allocate and cache for future reuse
            this._uniformBufferData = new ArrayBuffer(bufferSize)
            this._uniformDataView = new DataView(this._uniformBufferData)
            this._uniformBufferSize = bufferSize
            buffer = this._uniformBufferData
            view = this._uniformDataView
        }

        let offset = 0

        for (let idx = 0; idx < snapshot.length; idx++) {
            const item = snapshot[idx]
            const { kind, value, len } = item

            if (kind === 'boolean') {
                // bool -> i32
                offset = alignTo(offset, 4)
                view.setInt32(offset, value ? 1 : 0, true)
                offset += 4
            } else if (kind === 'number') {
                offset = alignTo(offset, 4)
                view.setFloat32(offset, value, true)
                offset += 4
            } else if (kind === 'array') {
                // Handle vectors
                if (len === 2) {
                    // vec2: 8-byte align
                    offset = alignTo(offset, 8)
                    view.setFloat32(offset, value[0], true)
                    view.setFloat32(offset + 4, value[1], true)
                    offset += 8
                } else if (len === 3) {
                    // vec3: 16-byte align (stored as vec4 in std140)
                    offset = alignTo(offset, 16)
                    view.setFloat32(offset, value[0], true)
                    view.setFloat32(offset + 4, value[1], true)
                    view.setFloat32(offset + 8, value[2], true)
                    // padding
                    offset += 16
                } else if (len === 4) {
                    // vec4: 16-byte align
                    offset = alignTo(offset, 16)
                    for (let i = 0; i < 4; i++) {
                        view.setFloat32(offset + i * 4, value[i], true)
                    }
                    offset += 16
                } else if (len === 9) {
                    // mat3: 3 vec4s (each vec3 padded to vec4)
                    offset = alignTo(offset, 16)
                    for (let col = 0; col < 3; col++) {
                        for (let row = 0; row < 3; row++) {
                            view.setFloat32(offset + row * 4, value[col * 3 + row], true)
                        }
                        offset += 16
                    }
                } else if (len === 16) {
                    // mat4: 4 vec4s
                    offset = alignTo(offset, 16)
                    for (let i = 0; i < 16; i++) {
                        view.setFloat32(offset + i * 4, value[i], true)
                    }
                    offset += 64
                } else {
                    // Generic array
                    for (let i = 0; i < len; i++) {
                        offset = alignTo(offset, 4)
                        view.setFloat32(offset, value[i], true)
                        offset += 4
                    }
                }
            }
        }

        // Return the buffer - ensure minimum size for struct compatibility
        // Many compute shaders expect larger uniform buffers for their structs
        const usedSize = Math.max(256, alignTo(offset, 16))
        return new Uint8Array(buffer, 0, usedSize)
    }

    /**
     * Pack uniforms into an ArrayBuffer according to a parsed layout.
     * The layout specifies where each uniform should be placed in the array<vec4<f32>, N> struct.
     *
     * Supports three layout formats:
     * 1. Byte layout (from parseWgslStructByteLayout): { type: 'byte', layout: [...] }
     * 2. Array format (from shader parsing): [{ name: 'time', slot: 0, components: 'z' }, ...]
     * 3. Object format (from effect definition): { time: { slot: 0, components: 'z' }, ... }
     *
     * @param {Object} uniforms - Map of uniform names to values
     * @param {Array|Object} layout - Layout specification
     * @returns {Uint8Array}
     */
    _resolveUniformAlias(name, uniforms, { includeChannelCount = false } = {}) {
        if (typeof name !== 'string') return undefined
        const hasRecord = isPlainRecord(uniforms)
        if (hasRecord && Object.hasOwn(uniforms, name)) {
            const direct = uniforms[name]
            if (direct !== undefined) return direct
        }
        if ((name === 'width' || name === 'height') && hasRecord && Object.hasOwn(uniforms, 'resolution')) {
            const resolution = uniforms.resolution
            const idx = name === 'width' ? 0 : 1
            if (ArrayBuffer.isView(resolution)) {
                const live = readLiveNumericView(resolution)
                if (live && idx < live.length) {
                    return TYPED_ARRAY_AT.call(resolution, idx)
                }
            } else if (Array.isArray(resolution) && idx < safeArrayLength(resolution) && Object.hasOwn(resolution, idx)) {
                return resolution[idx]
            }
        }
        if (name === 'channels') return 4.0
        if (includeChannelCount && name === 'channelCount') return 4.0
        return undefined
    }

    packUniformsWithLayout(uniforms, layout) {
        if (!layout || typeof layout !== 'object') {
            return new Uint8Array(16)
        }
        // Check for byte-based layout format
        const byteEntries = this._byteLayoutEntries(layout)
        if (byteEntries !== null) {
            return this.packUniformsWithByteLayout(uniforms, byteEntries)
        }

        // Snapshot valid entries once and find max slot in a single pass
        let maxSlot = 0
        const resolvedEntries = []
        if (Array.isArray(layout)) {
            const layoutLen = safeArrayLength(layout)
            for (let idx = 0; idx < layoutLen; idx++) {
                if (!Object.hasOwn(layout, idx)) continue
                const entry = layout[idx]
                if (!isPlainRecord(entry)) continue
                const slot = Object.hasOwn(entry, 'slot') ? entry.slot : undefined
                if (!this._isValidPackedSlot(slot)) continue
                maxSlot = Math.max(maxSlot, slot)
                const components = Object.hasOwn(entry, 'components') ? entry.components : undefined
                const compOff = this._packedComponentOffset(components)
                if (compOff < 0) continue
                const name = Object.hasOwn(entry, 'name') ? entry.name : undefined
                appendOwnArrayItem(resolvedEntries, { slot, compOff, count: components.length, name })
            }
        } else {
            const layoutKeys = Object.keys(layout)
            for (let idx = 0; idx < layoutKeys.length; idx++) {
                const name = layoutKeys[idx]
                const spec = layout[name]
                if (!isPlainRecord(spec)) continue
                const slot = Object.hasOwn(spec, 'slot') ? spec.slot : undefined
                if (!this._isValidPackedSlot(slot)) continue
                maxSlot = Math.max(maxSlot, slot)
                const components = Object.hasOwn(spec, 'components') ? spec.components : undefined
                const compOff = this._packedComponentOffset(components)
                if (compOff < 0) continue
                appendOwnArrayItem(resolvedEntries, { slot, compOff, count: components.length, name })
            }
        }

        // Each slot is a vec4 (16 bytes); empty layouts return a 16-byte zeroed buffer like WebGL2
        const bufferSize = (maxSlot + 1) * 16
        const buffer = new ArrayBuffer(bufferSize)
        const view = new DataView(buffer)

        for (let idx = 0; idx < resolvedEntries.length; idx++) {
            const { slot, compOff, count, name } = resolvedEntries[idx]
            const value = this._resolveUniformAlias(name, uniforms)
            if (value === undefined || value === null) {
                continue
            }

            const offset = slot * 16 + compOff

            if (count === 1) {
                if (typeof value === 'boolean') {
                    view.setFloat32(offset, value ? 1.0 : 0.0, true)
                } else if (typeof value === 'number') {
                    view.setFloat32(offset, value, true)
                }
            } else if (ArrayBuffer.isView(value)) {
                const live = readLiveNumericView(value)
                if (live) {
                    const writeCount = Math.min(live.length, count)
                    for (let i = 0; i < writeCount; i++) {
                        const raw = TYPED_ARRAY_AT.call(value, i)
                        if (typeof raw === 'number') {
                            view.setFloat32(offset + i * 4, raw, true)
                        }
                    }
                }
            } else if (Array.isArray(value)) {
                const writeCount = Math.min(safeArrayLength(value), count)
                for (let i = 0; i < writeCount; i++) {
                    if (!Object.hasOwn(value, i)) continue
                    const raw = value[i]
                    if (typeof raw === 'number' || typeof raw === 'boolean') {
                        view.setFloat32(offset + i * 4, Number(raw), true)
                    }
                }
            } else if (typeof value === 'number') {
                view.setFloat32(offset, value, true)
            }
        }

        return new Uint8Array(buffer)
    }

    /**
     * Pack uniforms into an ArrayBuffer using byte-based layout.
     * Each entry specifies exact byte offset and type for the uniform.
     *
     * @param {Object} uniforms - Map of uniform names to values
     * @param {Array<{name: string, offset: number, size: number, type: string, components: number}>} layout
     * @returns {Uint8Array}
     */
    packUniformsWithByteLayout(uniforms, layout) {
        if (!Array.isArray(layout)) {
            return new Uint8Array(16)
        }
        const buffer = new ArrayBuffer(this._byteLayoutSize(layout))
        this._writeByteUniforms(new DataView(buffer), uniforms, layout)
        return new Uint8Array(buffer)
    }

    beginFrame() {
        if (this._colorOutputStale) this._reconfigureColorOutput()

        // Return active buffers to pool
        const active = this.activeUniformBuffers
        const pool = this.uniformBufferPool
        for (let i = safeArrayLength(active) - 1; i >= 0; i--) {
            if (Object.hasOwn(active, i)) appendOwnArrayItem(pool, active[i])
        }
        active.length = 0

        // Create command encoder for this frame
        this.commandEncoder = this.device.createCommandEncoder()
    }

    endFrame() {
        // Submit commands
        if (this.commandEncoder) {
            const encoder = this.commandEncoder
            const commandBuffer = encoder.finish()
            this.commandEncoder = null
            this.queue.submit([commandBuffer])
            // A resized storage buffer may still be referenced by commands
            // encoded earlier in this frame. Release it only after submission.
            if (this.retiredStorageBuffers.length > 0) {
                const retired = drainOwnItems(this.retiredStorageBuffers)
                if (!this._pendingRetiredStorageBuffers) this._pendingRetiredStorageBuffers = new Set()
                this._pendingRetiredStorageBuffers.add(retired)
                const releaseBatch = () => {
                    if (!this._pendingRetiredStorageBuffers?.delete(retired)) return
                    forEachOwnItem(retired, buffer => buffer.destroy())
                }
                this.queue.onSubmittedWorkDone().then(releaseBatch, releaseBatch)
            }
        }
    }

    /**
     * Close a frame that threw before endFrame(). The pipeline does not publish
     * an aborted frame, so its encoded commands are dropped, not submitted: a
     * pass that threw may have left its pass encoder open, which would make
     * the whole command buffer invalid. Clearing the encoder also sends work
     * after the frame to its own submission (generateSceneSpecularMipmaps())
     * instead of an encoder that nothing submits. Storage buffers retired
     * during the frame stay queued, and the next endFrame() releases them.
     */
    abortFrame() {
        this.commandEncoder = null
    }

    /**
     * Wait for commands already submitted to the WebGPU queue to finish.
     * Races against device.lost so a lost device never stalls callers.
     * @returns {Promise<void>}
     */
    waitForSubmittedWork() {
        const onDone = this.queue?.onSubmittedWorkDone
        if (typeof onDone !== 'function') return Promise.resolve()
        const work = Promise.resolve(onDone.call(this.queue))
        const lost = this.device?.lost
        if (lost && typeof lost.then === 'function') {
            return Promise.race([work, lost]).then(() => {})
        }
        return work.then(() => {})
    }

    /**
     * Track an in-flight paced simulation render so readPixels() and
     * waitForIdle() wait until all pending simulation steps and draw passes
     * have completed.
     * @param {Promise<void>|null} promise
     * @returns {Promise<void>|null}
     */
    trackPendingFrameWork(promise) {
        if (!promise || typeof promise.then !== 'function') return promise
        const pending = (this._pendingFrameWork ??= new Set())
        pending.add(promise)
        const cleanup = () => {
            pending.delete(promise)
        }
        promise.then(cleanup, cleanup)
        return promise
    }

    /**
     * Wait until any pending paced simulation work on this backend settles.
     * @returns {Promise<void>}
     */
    async waitForPendingFrameWork() {
        while (this._pendingFrameWork?.size > 0) {
            await Promise.allSettled(this._pendingFrameWork)
        }
    }

    /**
     * Resolve once all pending paced simulation work and submitted queue work
     * have retired.
     * @returns {Promise<void>}
     */
    async waitForIdle() {
        if (this._pendingFrameWork?.size > 0) {
            await this.waitForPendingFrameWork()
        }
        if (!this.queue) return
        await this.queue.onSubmittedWorkDone()
    }

    /**
     * Configure the canvas again for the requested color output, after a
     * display change. A new canvas format needs a new blit pipeline; pass
     * pipelines are kept per format already.
     * @private
     */
    _reconfigureColorOutput() {
        this._colorOutputStale = false
        if (!this.context || !this._colorRequest) return
        const { colorOutput, configuration } = configureWebGPUCanvas(this.context, this._colorRequest.configuration, this._colorRequest)
        this.colorOutput = colorOutput
        this.canvasConfiguration = configuration
        if (colorOutput !== DISPLAY_P3) {
            forEachOwnItem(drainOwnItems(this._canvasCopyRequests), ({ reject }) => {
                reject(new Error('The canvas left the display-p3 path before the next present; read an srgb canvas with toBlob'))
            })
        }
        if (configuration.format !== this.canvasFormat) {
            this.canvasFormat = configuration.format
            this._blitPipeline = null
        }
    }

    /**
     * A copy of the presented canvas, read back after the next present. The
     * backend encodes the copy in the same submission as the present blit:
     * the texture from getCurrentTexture() is presented when the task ends,
     * so a later read sees another texture. Only the display-p3
     * path has the copy, because only its canvas has the COPY_SRC usage. Read
     * an srgb canvas with toBlob.
     * @returns {Promise<{width: number, height: number, format: string, bytesPerPixel: number, data: Uint8Array}>}
     */
    readCanvasCopy() {
        if (this._colorOutputReleased) {
            return Promise.reject(new Error('The backend was released; read the canvas copy from the current pipeline'))
        }
        if (this.colorOutput !== DISPLAY_P3 || !this.context) {
            return Promise.reject(new Error('The canvas copy exists only on the display-p3 path; read an srgb canvas with toBlob'))
        }
        return new Promise((resolve, reject) => {
            appendOwnArrayItem(this._canvasCopyRequests ??= [], { resolve, reject })
        })
    }

    /**
     * @param {string} textureId - The surface to present
     * @param {object} [options]
     * @param {string|null} [options.gamut] - The program's gamut directive: 'p3' skips the sRGB clamp on a Display P3 canvas
     */
    present(textureId, options = {}) {
        const opts = options && typeof options === 'object' ? options : {}
        const rawGamut = Object.hasOwn(opts, 'gamut') ? opts.gamut : undefined
        const gamut = rawGamut === undefined ? null : rawGamut
        if (!this.context) return

        const tex = this.textures.get(textureId)
        if (!tex) return

        // Use a render pass to blit the texture to the canvas
        // This handles format conversion (e.g., rgba16float -> bgra8unorm)
        const canvasTexture = this.context.getCurrentTexture()
        const exactPixels = tex.width === canvasTexture.width && tex.height === canvasTexture.height
        const blit = { unclamped: gamut === 'p3' }
        const pipeline = this.getBlitPipeline(blit)
        const bindGroup = this.createBlitBindGroup(tex, exactPixels, blit)

        const commandEncoder = this.device.createCommandEncoder()
        const canvasView = canvasTexture.createView()

        const renderPass = commandEncoder.beginRenderPass({
            colorAttachments: [{
                view: canvasView,
                clearValue: { r: 0, g: 0, b: 0, a: 0 },
                loadOp: 'clear',
                storeOp: 'store'
            }]
        })

        renderPass.setPipeline(pipeline)
        renderPass.setBindGroup(0, bindGroup)
        renderPass.draw(3, 1, 0, 0) // Full-screen triangle
        renderPass.end()

        // Only a display-p3 canvas has the COPY_SRC usage that the copy needs.
        const copy = this.colorOutput === DISPLAY_P3 && this._canvasCopyRequests?.length > 0
            ? this._encodeCanvasCopy(commandEncoder, canvasTexture)
            : null

        try {
            this.queue.submit([commandEncoder.finish()])
        } catch (error) {
            if (copy) {
                try {
                    copy.buffer.destroy()
                } catch {
                    // Preserve original submit/finish failure.
                }
                forEachOwnItem(copy.requests, ({ reject }) => reject(error))
            }
            throw error
        }

        if (copy) this._resolveCanvasCopy(copy)
    }

    /**
     * Encode the canvas copy, or refuse the waiting requests when the copy
     * buffer would exceed the device's maxBufferSize: a buffer the device
     * refuses makes the whole submission invalid, the present blit with it.
     * @private
     */
    _encodeCanvasCopy(commandEncoder, canvasTexture) {
        const requests = drainOwnItems(this._canvasCopyRequests)
        const format = this.canvasFormat
        const bytesPerPixel = format === 'rgba16float' ? 8 : 4
        const width = canvasTexture.width
        const height = canvasTexture.height
        const rowBytes = Number.isSafeInteger(width) && width > 0 ? width * bytesPerPixel : Number.NaN
        const bytesPerRow = Number.isSafeInteger(rowBytes) ? Math.ceil(rowBytes / 256) * 256 : Number.NaN
        const size = Number.isSafeInteger(bytesPerRow) && Number.isSafeInteger(height) && height > 0
            ? bytesPerRow * height
            : Number.NaN
        if (!Number.isSafeInteger(size) || size <= 0) {
            forEachOwnItem(requests, ({ reject }) => reject(new RangeError(`Invalid canvas copy dimensions ${width}x${height}`)))
            return null
        }
        const limit = this.device.limits?.maxBufferSize
        if (limit !== undefined && size > limit) {
            forEachOwnItem(requests, ({ reject }) => reject(new Error(`The canvas copy needs ${size} bytes, more than the device's maxBufferSize of ${limit}`)))
            return null
        }
        let buffer = null
        try {
            buffer = this.device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
            commandEncoder.copyTextureToBuffer({ texture: canvasTexture }, { buffer, bytesPerRow }, { width, height })
            return { requests, buffer, format, bytesPerPixel, width, height, bytesPerRow }
        } catch (error) {
            if (buffer) {
                try {
                    buffer.destroy()
                } catch {
                    // Preserve original copy encoding failure.
                }
            }
            forEachOwnItem(requests, ({ reject }) => reject(error))
            throw error
        }
    }

    /** @private */
    _resolveCanvasCopy({ requests, buffer, format, bytesPerPixel, width, height, bytesPerRow }) {
        buffer.mapAsync(GPUMapMode.READ).then(() => {
            const padded = new Uint8Array(buffer.getMappedRange())
            const rowBytes = width * bytesPerPixel
            const data = new Uint8Array(rowBytes * height)
            for (let row = 0; row < height; row++) data.set(padded.subarray(row * bytesPerRow, row * bytesPerRow + rowBytes), row * rowBytes)
            buffer.unmap()
            buffer.destroy()
            // Each request gets its own pixel array, so one caller cannot change another's.
            forEachOwnItem(requests, ({ resolve }, index) => resolve({ width, height, format, bytesPerPixel, data: index === 0 ? data : data.slice() }))
        }).catch(error => {
            // A map that fails, or a read of the mapped range that throws,
            // refuses the requests. Destroying a destroyed buffer does nothing.
            buffer.destroy()
            forEachOwnItem(requests, ({ reject }) => reject(error))
        })
    }

    destroy(options = {}) {
        this.cancelBuilds(new Error('WebGPU backend disposed during program build'))
        // First, so that a teardown step that throws cannot leave the display
        // listener, device error listener, or a copy waiting.
        this.releaseColorOutput('The backend was destroyed before the next present')
        if (this.device?.removeEventListener && this._onUncapturedError) {
            this.device.removeEventListener('uncapturederror', this._onUncapturedError)
        }
        this._onUncapturedError = null

        const opts = options && typeof options === 'object' && !Array.isArray(options) ? options : null
        const skipTextures = opts && Object.hasOwn(opts, 'skipTextures') ? opts.skipTextures : false
        if (!skipTextures) {
            for (const id of ownItems(Array.from(this.textures.keys()))) {
                this.destroyTexture(id)
            }

            this.textures.clear()
        }

        // Default dummy texture and fallback storage textures live outside
        // this.textures, so free them explicitly regardless of skipTextures.
        if (this.dummyTexture) {
            this.dummyTexture.destroy()
            this.dummyTexture = null
            this.dummyTextureView = null
        }

        if (this.storageTextures) {
            for (const entry of this.storageTextures.values()) {
                entry?.texture?.destroy?.()
            }
            this.storageTextures.clear()
        }

        // Depth textures are owned by the backend but live outside
        // this.textures, so free it explicitly regardless of skipTextures —
        // neither teardown path reaches it through the texture registry.
        if (this.depthTextures) {
            for (const depthTexture of this.depthTextures.values()) {
                depthTexture.destroy()
            }
            this.depthTextures.clear()
        }

        // Evictions waiting on onSubmittedWorkDone() would otherwise fire after
        // teardown, against a device that is on its way out. Release them here
        // and empty the list, which is also how the deferred callbacks above
        // learn there is nothing left for them to do.
        if (this._retiredDepthTextures) {
            forEachOwnItem(this._retiredDepthTextures, retired => retired.destroy())
            this._retiredDepthTextures.length = 0
        }

        this.programs.clear()
        this.pipelines.clear()
        this.bindGroups.clear()
        this.samplers.clear()

        for (const buffer of this.storageBuffers.values()) buffer.destroy()
        this.storageBuffers.clear()
        forEachOwnItem(this.retiredStorageBuffers, buffer => buffer.destroy())
        this.retiredStorageBuffers = []
        if (this._pendingRetiredStorageBuffers) {
            for (const batch of this._pendingRetiredStorageBuffers) {
                forEachOwnItem(batch, buffer => buffer.destroy())
            }
            this._pendingRetiredStorageBuffers.clear()
        }

        forEachOwnItem(this.uniformBufferPool, buffer => buffer?.destroy?.())
        this.uniformBufferPool = []

        forEachOwnItem(this.activeUniformBuffers, buffer => buffer?.destroy?.())
        this.activeUniformBuffers = []
        this._pendingFrameWork?.clear()

        if (this.context?.unconfigure) {
            try {
                // A replacement backend can configure the same canvas before this
                // backend is disposed. Only release a configuration we still own.
                if (!this.context.getConfiguration || this.context.getConfiguration()?.device === this.device) {
                    this.context.unconfigure()
                }
            } catch (err) {
                console.warn('Failed to unconfigure WebGPU canvas context', err)
            }
        }

        this.context = null
        this.queue = null
    }

    /**
     * Stop following the display, and refuse the canvas copies that wait for
     * a present and every later one. destroy() does this. A pipeline disposed after its backend
     * was lost does not destroy the backend, so it calls this alone: the
     * display listener would otherwise keep the backend reachable.
     * @param {string} [reason] - The message of the refused copies
     */
    releaseColorOutput(reason = 'The backend was released before the next present') {
        if (this._gamutQuery?.removeEventListener && this._onGamutChange) {
            this._gamutQuery.removeEventListener('change', this._onGamutChange)
        }
        this._gamutQuery = null
        this._colorOutputStale = false
        this._colorOutputReleased = true
        forEachOwnItem(drainOwnItems(this._canvasCopyRequests), ({ reject }) => reject(new Error(reason)))
    }

    /**
     * Get or create the blit pipeline to the canvas: as before under srgb, and through the present
     * conversion under display-p3, unclamped for a program that declares
     * `gamut p3`. One pipeline is kept at a time.
     * @param {object} [options]
     * @param {boolean} [options.unclamped=false]
     */
    getBlitPipeline(options) {
        const opts = options && typeof options === 'object' && !Array.isArray(options) ? options : {}
        const unclamped = Object.hasOwn(opts, 'unclamped') && opts.unclamped !== undefined ? opts.unclamped : false
        const extended = unclamped && this.canvasConfiguration?.toneMapping?.mode === 'extended'
        const conversion = extended ? 'nmPresentDisplayP3Extended' : unclamped ? 'nmPresentDisplayP3Unclamped' : 'nmPresentDisplayP3'
        const key = this.colorOutput === DISPLAY_P3 ? `${DISPLAY_P3}${extended ? ':extended' : unclamped ? ':unclamped' : ''}` : this.colorOutput
        if (this._blitPipeline && this._blitPipelineColorOutput === key) return this._blitPipeline

        const blitShaderSource = `
            struct VertexOutput {
                @builtin(position) position: vec4<f32>,
                @location(0) uv: vec2<f32>,
            }
            
            @vertex
            fn vs_main(@builtin(vertex_index) vertexIndex: u32) -> VertexOutput {
                var pos = array<vec2<f32>, 3>(
                    vec2<f32>(-1.0, -1.0),
                    vec2<f32>(3.0, -1.0),
                    vec2<f32>(-1.0, 3.0)
                );
                // Standard UVs - internal blits now handle Y-flip
                var uv = array<vec2<f32>, 3>(
                    vec2<f32>(0.0, 0.0),
                    vec2<f32>(2.0, 0.0),
                    vec2<f32>(0.0, 2.0)
                );
                var output: VertexOutput;
                output.position = vec4<f32>(pos[vertexIndex], 0.0, 1.0);
                output.uv = uv[vertexIndex];
                return output;
            }
            
            @group(0) @binding(0) var srcTex: texture_2d<f32>;
            @group(0) @binding(1) var srcSampler: sampler;
            
            @fragment
            fn fs_main(input: VertexOutput) -> @location(0) vec4<f32> {
                return textureSample(srcTex, srcSampler, input.uv);
            }
        `

        // The display-p3 path presents through the conversion
        // (display-p3-conversion.js); srgb as before.
        const code = this.colorOutput === DISPLAY_P3
            ? blitShaderSource
                .replace('@fragment', `${DISPLAY_P3_WGSL}\n            @fragment`)
                .replace('return textureSample(srcTex, srcSampler, input.uv);',
                    `return ${conversion}(textureSample(srcTex, srcSampler, input.uv));`)
            : blitShaderSource
        const module = this.device.createShaderModule({ code })
        const pipeline = this.device.createRenderPipeline({
            layout: 'auto',
            vertex: {
                module,
                entryPoint: 'vs_main'
            },
            fragment: {
                module,
                entryPoint: 'fs_main',
                targets: [{
                    format: this.canvasFormat || 'bgra8unorm'
                }]
            },
            primitive: {
                topology: 'triangle-list'
            }
        })

        this._blitPipeline = pipeline
        this._blitPipelineColorOutput = key
        return this._blitPipeline
    }

    /**
     * Create a bind group for blitting a texture to the canvas
     */
    createBlitBindGroup(tex, exactPixels = false, blit = {}) {
        const pipeline = this.getBlitPipeline(blit)
        // Interpolated UVs can drift from texel centers. Avoid mixing neighbors
        // during a same-size copy, but retain linear filtering when scaling.
        const sampler = this.samplers.get(exactPixels ? 'nearest' : 'default')

        return this.device.createBindGroup({
            layout: pipeline.getBindGroupLayout(0),
            entries: [
                { binding: 0, resource: tex.view },
                { binding: 1, resource: sampler }
            ]
        })
    }

    /**
     * Get or create the buffer-to-texture compute pipeline.
     * This copies data from a storage buffer (output_buffer) to a storage texture.
     */
    /**
     * Get the render pipeline for copying storage buffer data to a texture.
     * Uses a fullscreen quad with a fragment shader that reads from the buffer.
     * @param {string} format - The target texture format
     */
    getBufferToTextureRenderPipeline(format) {
        const cacheKey = `bufferToTexture_${format}`
        if (this._bufferToTextureRenderPipelines?.has(cacheKey)) {
            return this._bufferToTextureRenderPipelines.get(cacheKey)
        }

        if (!this._bufferToTextureRenderPipelines) {
            this._bufferToTextureRenderPipelines = new Map()
        }

        const shaderSource = `
            struct BufferToTextureParams {
                width: u32,
                height: u32,
                _pad0: u32,
                _pad1: u32,
            }
            
            @group(0) @binding(0) var<storage, read> input_buffer: array<f32>;
            @group(0) @binding(1) var<uniform> params: BufferToTextureParams;
            
            struct VertexOutput {
                @builtin(position) position: vec4<f32>,
            }
            
            @vertex
            fn vs_main(@builtin(vertex_index) vertexIndex: u32) -> VertexOutput {
                // Fullscreen triangle
                var pos = array<vec2<f32>, 3>(
                    vec2<f32>(-1.0, -1.0),
                    vec2<f32>(3.0, -1.0),
                    vec2<f32>(-1.0, 3.0)
                );
                
                var output: VertexOutput;
                output.position = vec4<f32>(pos[vertexIndex], 0.0, 1.0);
                return output;
            }
            
            @fragment
            fn fs_main(input: VertexOutput) -> @location(0) vec4<f32> {
                // Use fragment position directly (in pixels)
                let x = u32(input.position.x);
                let y = u32(input.position.y);
                
                if (x >= params.width || y >= params.height) {
                    return vec4<f32>(0.0, 0.0, 0.0, 1.0);
                }
                
                let pixel_idx = y * params.width + x;
                let base = pixel_idx * 4u;
                
                return vec4<f32>(
                    input_buffer[base + 0u],
                    input_buffer[base + 1u],
                    input_buffer[base + 2u],
                    input_buffer[base + 3u]
                );
            }
        `

        const module = this.device.createShaderModule({ code: shaderSource })

        const pipeline = this.device.createRenderPipeline({
            layout: 'auto',
            vertex: {
                module,
                entryPoint: 'vs_main'
            },
            fragment: {
                module,
                entryPoint: 'fs_main',
                targets: [{ format }]
            },
            primitive: {
                topology: 'triangle-list'
            }
        })

        this._bufferToTextureRenderPipelines.set(cacheKey, pipeline)
        return pipeline
    }

    /**
     * Copy data from output_buffer storage buffer to a texture.
     * Uses a render pass with a fullscreen triangle to read from the buffer
     * and write to the texture via fragment shader output.
     */
    copyBufferToTexture(state, outputId, bufferName = 'output_buffer') {
        // Get the output storage buffer by name
        const outputBuffer = this.storageBuffers.get(bufferName)
        if (!outputBuffer) {
            console.warn(`[copyBufferToTexture] ${bufferName} not found`)
            return
        }

        // Resolve the output texture
        let outputTex = null
        const surfaceName = this.parseGlobalName(outputId)
        if (surfaceName) {
            const writeTexId = state.writeSurfaces?.[surfaceName]
            if (writeTexId) {
                outputTex = this.textures.get(writeTexId)
            }
        }
        if (!outputTex && outputId === 'outputTex') {
            // Try to get the render surface's write texture
            const renderSurfaceName = state?.graph?.renderSurface
            if (renderSurfaceName) {
                const writeTexId = state.writeSurfaces?.[renderSurfaceName]
                if (writeTexId) {
                    outputTex = this.textures.get(writeTexId)
                }
            }
        }
        if (!outputTex) {
            outputTex = this.textures.get(outputId)
        }

        if (!outputTex) {
            console.warn(`[copyBufferToTexture] Output texture not found: ${outputId}`)
            this._recordMissingRenderTarget('copy-output', outputId, null)
            return
        }

        const width = state.screenWidth || outputTex.width
        const height = state.screenHeight || outputTex.height

        // Create params uniform buffer
        const paramsData = new Uint32Array([width, height, 0, 0])
        const paramsBuffer = this.device.createBuffer({
            size: 16,
            usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
        })
        try {
            this.queue.writeBuffer(paramsBuffer, 0, paramsData)

            // Get the pipeline for this texture format
            const format = outputTex.gpuFormat || 'rgba8unorm'
            const pipeline = this.getBufferToTextureRenderPipeline(format)

            // Create bind group
            const bindGroup = this.device.createBindGroup({
                layout: pipeline.getBindGroupLayout(0),
                entries: [
                    { binding: 0, resource: { buffer: outputBuffer } },
                    { binding: 1, resource: { buffer: paramsBuffer } }
                ]
            })

            // Execute the render pass
            const passEncoder = this.commandEncoder.beginRenderPass({
                colorAttachments: [{
                    view: outputTex.renderView || outputTex.view,
                    loadOp: 'clear',
                    storeOp: 'store',
                    clearValue: { r: 0, g: 0, b: 0, a: 1 }
                }]
            })
            passEncoder.setPipeline(pipeline)
            passEncoder.setBindGroup(0, bindGroup)
            passEncoder.draw(3, 1, 0, 0)  // Fullscreen triangle
            passEncoder.end()
        } catch (err) {
            paramsBuffer.destroy?.()
            throw err
        }

        // Clean up params buffer
        appendOwnArrayItem(this.activeUniformBuffers, paramsBuffer)
    }

    resolveFormat(format) {
        const formats = {
            'rgba8': 'rgba8unorm',
            'rgba16f': 'rgba16float',
            'rgba32f': 'rgba32float',
            'r8': 'r8unorm',
            'r16f': 'r16float',
            'r32f': 'r32float',
            'rg8': 'rg8unorm',
            'rg16f': 'rg16float',
            'rg32f': 'rg32float',
            // Pass-through for already-resolved formats
            'rgba8unorm': 'rgba8unorm',
            'rgba16float': 'rgba16float',
            'rgba32float': 'rgba32float',
            'r8unorm': 'r8unorm',
            'r16float': 'r16float',
            'r32float': 'r32float',
            'bgra8unorm': 'bgra8unorm'
        }

        const resolved = typeof format === 'string' && Object.hasOwn(formats, format)
            ? formats[format]
            : null
        return resolved || (typeof format === 'string' ? format : '') || 'rgba8unorm'
    }

    resolveUsage(usageArray) {
        if (!Array.isArray(usageArray)) return 0
        const len = safeArrayLength(usageArray)
        let usage = 0

        for (let i = 0; i < len; i++) {
            if (!Object.hasOwn(usageArray, i)) continue
            switch (usageArray[i]) {
                case 'render':
                    usage |= GPUTextureUsage.RENDER_ATTACHMENT
                    break
                case 'sample':
                    usage |= GPUTextureUsage.TEXTURE_BINDING
                    break
                case 'storage':
                    usage |= GPUTextureUsage.STORAGE_BINDING
                    break
                case 'copySrc':
                    usage |= GPUTextureUsage.COPY_SRC
                    break
                case 'copyDst':
                    usage |= GPUTextureUsage.COPY_DST
                    break
            }
        }

        return usage
    }

    getName() {
        return 'WebGPU'
    }

    /**
     * Read pixels from a texture for testing purposes.
     * Note: This is async due to WebGPU's buffer mapping requirements.
     *
     * Returns RGBA8 (0-255), whatever the texture's internal format, top row
     * first (readbackOrder), as WebGL2Backend.readPixels() does. A texture
     * holds its bottom row first unless it was created with rowOrder
     * 'top-down', so the rows of every other texture are turned over on the
     * way out. Single-channel formats (r32float, r16float — scene_gbuf_depth is
     * r32f) expand to greyscale: the value in R, G and B with alpha opaque,
     * rather than R-only, so the same RGB-mean helpers that consume the colour
     * surfaces read a depth surface as the greyscale image it is. Float values
     * are scaled by 255 and clamped, matching the existing rgba16float and
     * rgba32float paths.
     * @param {string} textureId - The texture ID to read from
     * @returns {Promise<{width: number, height: number, data: Uint8Array}>}
     */
    async readPixels(textureId) {
        if (this._pendingFrameWork?.size > 0) {
            await this.waitForPendingFrameWork()
        }
        const tex = this.textures.get(textureId)
        if (!tex) {
            throw new Error(`Texture ${safeErrorString(textureId)} not found`)
        }

        const { handle, width, height, gpuFormat, format } = tex
        const resolvedFormat = this.resolveFormat(gpuFormat || format)

        // Determine bytes per pixel based on format
        let bytesPerPixel = 4 // Default for rgba8unorm / bgra8unorm
        if (resolvedFormat === 'rgba16float') {
            bytesPerPixel = 8 // 2 bytes per channel * 4 channels
        } else if (resolvedFormat === 'rgba32float') {
            bytesPerPixel = 16 // 4 bytes per channel * 4 channels
        } else if (resolvedFormat === 'r8unorm') {
            bytesPerPixel = 1 // 1 byte per channel * 1 channel
        } else if (resolvedFormat === 'r16float') {
            bytesPerPixel = 2 // 2 bytes per channel * 1 channel
        } else if (resolvedFormat === 'r32float') {
            bytesPerPixel = 4 // 4 bytes per channel * 1 channel
        } else if (resolvedFormat === 'rg8unorm') {
            bytesPerPixel = 2 // 1 byte per channel * 2 channels
        } else if (resolvedFormat === 'rg16float') {
            bytesPerPixel = 4 // 2 bytes per channel * 2 channels
        } else if (resolvedFormat === 'rg32float') {
            bytesPerPixel = 8 // 4 bytes per channel * 2 channels
        }

        const rowBytes = Number.isSafeInteger(width) && width > 0 ? width * bytesPerPixel : Number.NaN
        const bytesPerRow = Number.isSafeInteger(rowBytes) ? Math.ceil(rowBytes / 256) * 256 : Number.NaN
        const bufferSize = Number.isSafeInteger(bytesPerRow) && Number.isSafeInteger(height) && height > 0
            ? bytesPerRow * height
            : Number.NaN
        if (!Number.isSafeInteger(bufferSize) || bufferSize <= 0) {
            throw new RangeError(`Invalid readPixels texture dimensions ${safeErrorString(width)}x${safeErrorString(height)}`)
        }

        // Create staging buffer for reading
        const stagingBuffer = this.device.createBuffer({
            size: bufferSize,
            usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
        })

        let mapped = false
        try {
            // Copy texture to staging buffer
            const commandEncoder = this.device.createCommandEncoder()
            commandEncoder.copyTextureToBuffer(
                { texture: handle },
                { buffer: stagingBuffer, bytesPerRow },
                { width, height, depthOrArrayLayers: 1 }
            )
            this.queue.submit([commandEncoder.finish()])

            // Map and read the buffer
            await stagingBuffer.mapAsync(GPUMapMode.READ)
            mapped = true
            const mappedRange = stagingBuffer.getMappedRange()

            // Convert to Uint8Array output (0-255 per channel), top row first:
            // source row `row` lands in output row outRow(row).
            const data = new Uint8Array(width * height * 4)
            const outRow = tex.rowOrder === 'top-down' ? row => row : row => height - 1 - row

            if (resolvedFormat === 'rgba16float') {
                // Read as float16 and convert to uint8
                const srcData = new Uint16Array(mappedRange)
                for (let row = 0; row < height; row++) {
                    const srcRowOffset = (row * bytesPerRow) / 2 // Uint16Array offset
                    for (let col = 0; col < width; col++) {
                        const srcPixel = srcRowOffset + col * 4
                        const dstPixel = (outRow(row) * width + col) * 4
                        // Convert float16 to float32 then to uint8
                        for (let c = 0; c < 4; c++) {
                            const f16 = srcData[srcPixel + c]
                            const f32 = float16ToFloat32(f16)
                            data[dstPixel + c] = Math.max(0, Math.min(255, Math.round(f32 * 255)))
                        }
                    }
                }
            } else if (resolvedFormat === 'rgba32float') {
                // Read as float32 and convert to uint8
                const srcData = new Float32Array(mappedRange)
                for (let row = 0; row < height; row++) {
                    const srcRowOffset = (row * bytesPerRow) / 4 // Float32Array offset
                    for (let col = 0; col < width; col++) {
                        const srcPixel = srcRowOffset + col * 4
                        const dstPixel = (outRow(row) * width + col) * 4
                        for (let c = 0; c < 4; c++) {
                            const f32 = srcData[srcPixel + c]
                            data[dstPixel + c] = Math.max(0, Math.min(255, Math.round(f32 * 255)))
                        }
                    }
                }
            } else if (resolvedFormat === 'r8unorm') {
                const srcData = new Uint8Array(mappedRange)
                for (let row = 0; row < height; row++) {
                    const srcRowOffset = row * bytesPerRow
                    for (let col = 0; col < width; col++) {
                        const v = srcData[srcRowOffset + col]
                        const dstPixel = (outRow(row) * width + col) * 4
                        data[dstPixel] = v
                        data[dstPixel + 1] = v
                        data[dstPixel + 2] = v
                        data[dstPixel + 3] = 255
                    }
                }
            } else if (resolvedFormat === 'r32float' || resolvedFormat === 'r16float') {
                // Single-channel float: ONE value per pixel, not four. Falling
                // through to the rgba8unorm branch below reinterpreted the float's
                // raw bytes as four unorm channels.
                const isHalf = resolvedFormat === 'r16float'
                const bytesPerElement = isHalf ? 2 : 4
                const srcData = isHalf ? new Uint16Array(mappedRange) : new Float32Array(mappedRange)
                const elementsPerRow = bytesPerRow / bytesPerElement
                for (let row = 0; row < height; row++) {
                    const srcRowOffset = row * elementsPerRow
                    for (let col = 0; col < width; col++) {
                        const raw = srcData[srcRowOffset + col]
                        const f32 = isHalf ? float16ToFloat32(raw) : raw
                        const v = Math.max(0, Math.min(255, Math.round(f32 * 255)))
                        const dstPixel = (outRow(row) * width + col) * 4
                        data[dstPixel] = v
                        data[dstPixel + 1] = v
                        data[dstPixel + 2] = v
                        data[dstPixel + 3] = 255
                    }
                }
            } else if (resolvedFormat === 'rg8unorm') {
                const srcData = new Uint8Array(mappedRange)
                for (let row = 0; row < height; row++) {
                    const srcRowOffset = row * bytesPerRow
                    for (let col = 0; col < width; col++) {
                        const srcPixel = srcRowOffset + col * 2
                        const dstPixel = (outRow(row) * width + col) * 4
                        data[dstPixel] = srcData[srcPixel]
                        data[dstPixel + 1] = srcData[srcPixel + 1]
                        data[dstPixel + 2] = 0
                        data[dstPixel + 3] = 255
                    }
                }
            } else if (resolvedFormat === 'rg32float' || resolvedFormat === 'rg16float') {
                const isHalf = resolvedFormat === 'rg16float'
                const bytesPerChannel = isHalf ? 2 : 4
                const srcData = isHalf ? new Uint16Array(mappedRange) : new Float32Array(mappedRange)
                const elementsPerRow = bytesPerRow / bytesPerChannel
                for (let row = 0; row < height; row++) {
                    const srcRowOffset = row * elementsPerRow
                    for (let col = 0; col < width; col++) {
                        const srcPixel = srcRowOffset + col * 2
                        const rRaw = srcData[srcPixel]
                        const gRaw = srcData[srcPixel + 1]
                        const rF32 = isHalf ? float16ToFloat32(rRaw) : rRaw
                        const gF32 = isHalf ? float16ToFloat32(gRaw) : gRaw
                        const dstPixel = (outRow(row) * width + col) * 4
                        data[dstPixel] = Math.max(0, Math.min(255, Math.round(rF32 * 255)))
                        data[dstPixel + 1] = Math.max(0, Math.min(255, Math.round(gF32 * 255)))
                        data[dstPixel + 2] = 0
                        data[dstPixel + 3] = 255
                    }
                }
            } else if (resolvedFormat === 'bgra8unorm') {
                const srcData = new Uint8Array(mappedRange)
                for (let row = 0; row < height; row++) {
                    const srcRowOffset = row * bytesPerRow
                    for (let col = 0; col < width; col++) {
                        const srcPixel = srcRowOffset + col * 4
                        const dstPixel = (outRow(row) * width + col) * 4
                        data[dstPixel] = srcData[srcPixel + 2]
                        data[dstPixel + 1] = srcData[srcPixel + 1]
                        data[dstPixel + 2] = srcData[srcPixel]
                        data[dstPixel + 3] = srcData[srcPixel + 3]
                    }
                }
            } else {
                // Assume rgba8unorm - direct copy (removing row padding)
                const srcData = new Uint8Array(mappedRange)
                for (let row = 0; row < height; row++) {
                    const srcOffset = row * bytesPerRow
                    const dstOffset = outRow(row) * width * 4
                    data.set(srcData.subarray(srcOffset, srcOffset + width * 4), dstOffset)
                }
            }

            return { width, height, data }
        } finally {
            if (mapped) {
                try {
                    stagingBuffer.unmap()
                } catch {
                    // Best-effort unmap before destroy.
                }
            }
            stagingBuffer.destroy()
        }
    }

    static async isAvailable() {
        if (typeof navigator === 'undefined' || !navigator.gpu) {
            return false
        }

        try {
            const adapter = await navigator.gpu.requestAdapter()
            return !!adapter
        } catch {
            return false
        }
    }
}
