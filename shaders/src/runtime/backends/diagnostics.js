/**
 * One structured diagnostic union for backend shader/compiler failures.
 *
 * Before this module the WebGL2 and WebGPU backends threw ad-hoc plain
 * object literals (`{ code, detail, ... }`) from their compile/link paths
 * and the WebGPU bind-group retry re-parsed raw browser error strings with
 * inline regexes. Every backend shader/compiler failure is now a
 * `ShaderDiagnostic` (a real `Error`) carrying:
 *
 *   - `code`     legacy machine code ('ERR_SHADER_COMPILE', 'ERR_SHADER_LINK',
 *                'ERR_SHADER_MISSING', 'ERR_NO_WGSL_SOURCE');
 *   - `backend`  'webgl2' | 'webgpu';
 *   - `stage`    'compile' | 'link' | 'missing-source' | 'bind' |
 *                'uniform-block';
 *   - `program`  program/pass id, when known;
 *   - `detail`   the raw browser/compiler string, byte-identical to the
 *                legacy thrown shape so `err.detail || err.message`
 *                consumers keep their output;
 *   - `messages` the parsed diagnostic union — one entry per compiler
 *                message with `severity` ('error' | 'warning' | 'info'),
 *                `line`, `column` (when the browser reports one) and
 *                `message` — so retry logic and tooling never re-parse the
 *                browser string themselves;
 *   - `source`   the offending shader source for compile diagnostics;
 *   - `bindingIndex` the parsed problem binding for bind-stage diagnostics.
 *
 * The legacy observable surface (`code`, `detail`, `program`, `source` as
 * enumerable own properties) is preserved, so existing consumers —
 * `formatError()` in compiler.js, the `err.detail || err.message ||
 * JSON.stringify(err)` fallbacks in pipeline.js/canvas.js, and the Shade
 * browser tool wrappers — keep working unchanged.
 */

export const DIAGNOSTIC_CODES = Object.freeze({
    COMPILE: 'ERR_SHADER_COMPILE',
    LINK: 'ERR_SHADER_LINK',
    MISSING_SOURCE: 'ERR_SHADER_MISSING',
    NO_SOURCE: 'ERR_NO_WGSL_SOURCE',
    UNIFORM_BLOCK: 'ERR_UNIFORM_BLOCK_TOO_LARGE',
    UNKNOWN_FORMAT_FALLBACK: 'ERR_UNKNOWN_FORMAT_FALLBACK',
    DIMENSION_FALLBACK: 'ERR_DIMENSION_FALLBACK',
    MISSING_RENDER_TARGET: 'ERR_MISSING_RENDER_TARGET',
    GL_ERROR: 'ERR_GL_ERROR',
    DEVICE_VALIDATION: 'ERR_DEVICE_VALIDATION'
})

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value)
}

function ownProp(obj, key) {
    return isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

// WebIDL exposes compilation messages through prototype accessors.
function compilationField(entry, key) {
    let current = entry
    for (let depth = 0; current !== null && depth < 64; depth++) {
        const next = Object.getPrototypeOf(current)
        if (current !== entry && next === null) break
        if (Object.hasOwn(current, key)) return Reflect.get(current, key, entry)
        current = next
    }
    return undefined
}

function writeRecord(records, index, record) {
    Object.defineProperty(records, index, {
        __proto__: null,
        value: record, writable: true, configurable: true, enumerable: true
    })
}

const DEFAULT_COLLECTOR_CAP = 64

/**
 * A capped, queryable collector for structured diagnostics that are recorded
 * rather than thrown — the silent WebGL format and dimension fallbacks
 * keep their historical behavior (no new rejection) but now surface
 * structured records instead of silence.
 */
export class DiagnosticCollector {
    constructor(cap = DEFAULT_COLLECTOR_CAP) {
        this.cap = typeof cap === 'number' && Number.isFinite(cap) && cap >= 1
            ? Math.floor(cap)
            : DEFAULT_COLLECTOR_CAP
        this.records = []
    }

    add(record) {
        const records = this.records
        const length = records.length
        if (length >= this.cap) {
            let write = 0
            for (let i = length - this.cap + 1; i < length; i++) {
                if (Object.hasOwn(records, i)) writeRecord(records, write++, records[i])
            }
            records.length = write
        }
        writeRecord(records, records.length, record)
        return record
    }

    clear() {
        this.records.length = 0
    }
}

/**
 * A single normalized compiler message.
 * @typedef {Object} DiagnosticMessage
 * @property {'error'|'warning'|'info'} severity
 * @property {number|undefined} line
 * @property {number|undefined} column
 * @property {string} message
 */

/**
 * A structured diagnostic thrown by backend compile/link/bind paths.
 * `code`, `detail`, `program` and `source` stay enumerable own properties
 * to preserve the legacy thrown-object serialization shape.
 */
export class ShaderDiagnostic extends Error {
    /**
     * @param {Object} spec
     * @param {string} spec.code legacy machine code (see DIAGNOSTIC_CODES)
     * @param {string} spec.backend 'webgl2' | 'webgpu'
     * @param {string} spec.stage 'compile' | 'link' | 'missing-source' | 'bind'
     * @param {string} [spec.detail] raw browser/compiler string
     * @param {DiagnosticMessage[]} [spec.messages] parsed compiler messages
     * @param {string} [spec.program] program/pass id
     * @param {string} [spec.source] offending shader source
     * @param {number} [spec.bindingIndex] parsed problem binding index
     */
    constructor(spec) {
        const s = isRecord(spec) ? spec : {}
        const rawDetail = ownProp(s, 'detail')
        const detail = rawDetail !== undefined && rawDetail !== null
            ? safeToString(rawDetail)
            : ''
        super(detail)

        this.name = 'ShaderDiagnostic'
        const code = ownProp(s, 'code')
        if (code !== undefined) this.code = code
        this.backend = ownProp(s, 'backend')
        this.stage = ownProp(s, 'stage')
        this.detail = detail
        const messages = ownProp(s, 'messages')
        this.messages = Array.isArray(messages) ? messages : []

        const program = ownProp(s, 'program')
        const source = ownProp(s, 'source')
        const bindingIndex = ownProp(s, 'bindingIndex')
        if (program !== undefined) this.program = program
        if (source !== undefined) this.source = source
        if (bindingIndex !== undefined) this.bindingIndex = bindingIndex
    }
}

function parseSafeNonNegativeInt(digits) {
    const value = Number(digits)
    return Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

/**
 * Parse a GLSL info log (browser/compiler string) into the structured
 * diagnostic union. Handles the ubiquitous `ERROR: 0:LINE: message` /
 * `WARNING: 0:LINE: message` forms; unprefixed driver prose is kept as an
 * info entry so nothing is lost.
 * @param {string} log
 * @returns {DiagnosticMessage[]}
 */
export function parseGLSLInfoLog(log) {
    if (typeof log !== 'string' || log.length === 0) return []

    const messages = []
    const lines = log.split(/\r\n|\r|\n/)
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i]
        if (line.length === 0) continue
        const match = /^(ERROR|WARNING):\s*\d+:(\d+):\s*(.*)$/.exec(line)
        if (match) {
            writeRecord(messages, messages.length, {
                severity: match[1].toLowerCase(),
                line: parseSafeNonNegativeInt(match[2]),
                column: undefined,
                message: match[3]
            })
        } else {
            writeRecord(messages, messages.length, {
                severity: 'info',
                line: undefined,
                column: undefined,
                message: line
            })
        }
    }
    return messages
}

/**
 * Parse WebGPU `getCompilationInfo()` entries into the structured
 * diagnostic union.
 * @param {Array<{type: string, lineNum?: number, linePos?: number, message: string}>} entries
 * @returns {DiagnosticMessage[]}
 */
export function parseWebGPUCompilationMessages(entries) {
    if (!Array.isArray(entries)) return []

    const length = entries.length
    if (!Number.isSafeInteger(length) || length < 0 || length > 0xffffffff) return []
    const messages = []
    for (let i = 0; i < length; i++) {
        if (!Object.hasOwn(entries, i)) continue
        const entry = entries[i]
        if (!isRecord(entry)) continue
        const line = compilationField(entry, 'lineNum')
        const column = compilationField(entry, 'linePos')
        writeRecord(messages, messages.length, {
            severity: compilationField(entry, 'type'),
            line: Number.isSafeInteger(line) && line >= 0 ? line : undefined,
            column: Number.isSafeInteger(column) && column >= 0 ? column : undefined,
            message: compilationField(entry, 'message')
        })
    }
    return messages
}

/**
 * Parse a generic browser/compiler error string into the pieces retry logic
 * needs. Currently the only string-form contract the backends retry on is
 * the WebGPU "binding index N not present in the bind group layout"
 * validation error; the parsed `bindingIndex` replaces inline regex
 * matching in the retry loop.
 * @param {string} text
 * @returns {{ stage: string|undefined, bindingIndex: number|undefined, messages: DiagnosticMessage[] }}
 */
export function parseDiagnosticText(text) {
    const parsed = { stage: undefined, bindingIndex: undefined, messages: [] }
    if (typeof text !== 'string' || text.length === 0) return parsed

    const bindingMatch = /binding index (\d+) not present/.exec(text)
    if (bindingMatch) {
        const bindingIndex = parseSafeNonNegativeInt(bindingMatch[1])
        if (bindingIndex !== undefined) {
            parsed.stage = 'bind'
            parsed.bindingIndex = bindingIndex
        }
    }

    parsed.messages = parseGLSLInfoLog(text)
    return parsed
}

const DEFINE_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/
const WGSL_I32_MIN = -2147483648
const WGSL_I32_MAX = 2147483647

function safeToString(value) {
    try {
        return String(value)
    } catch {
        try {
            return Object.prototype.toString.call(value)
        } catch {
            return '[Unformattable error]'
        }
    }
}

/**
 * Validate a shader define key/value pair before injecting it into GLSL or WGSL source.
 * @param {string} key
 * @param {unknown} value
 * @param {'webgl2'|'webgpu'} backend
 * @param {{ checkInt32?: boolean }} [options]
 */
export function validateDefineEntry(key, value, backend, options = {}) {
    const checkInt32 = Boolean(ownProp(options, 'checkInt32'))
    if (typeof key !== 'string' || !DEFINE_NAME_RE.test(key)) {
        throw new ShaderDiagnostic({
            code: DIAGNOSTIC_CODES.COMPILE,
            backend,
            stage: 'compile',
            detail: `Invalid shader define name '${safeToString(key)}'.`
        })
    }
    if (typeof value === 'boolean') return
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) {
            throw new ShaderDiagnostic({
                code: DIAGNOSTIC_CODES.COMPILE,
                backend,
                stage: 'compile',
                detail: `Invalid shader define '${key}': numeric value must be finite (got ${safeToString(value)}).`
            })
        }
        if (checkInt32 && Number.isInteger(value) && (value < WGSL_I32_MIN || value > WGSL_I32_MAX)) {
            throw new ShaderDiagnostic({
                code: DIAGNOSTIC_CODES.COMPILE,
                backend,
                stage: 'compile',
                detail: `Invalid shader define '${key}': integer value ${value} is outside signed 32-bit i32 range.`
            })
        }
        return
    }
    if (typeof value === 'string') {
        if (/[\r\n]/.test(value)) {
            throw new ShaderDiagnostic({
                code: DIAGNOSTIC_CODES.COMPILE,
                backend,
                stage: 'compile',
                detail: `Invalid shader define '${key}': string value must not contain line breaks.`
            })
        }
        return
    }
    throw new ShaderDiagnostic({
        code: DIAGNOSTIC_CODES.COMPILE,
        backend,
        stage: 'compile',
        detail: `Invalid shader define '${key}': value must be a boolean, finite number, or single-line string (got ${safeToString(value)}).`
    })
}

/**
 * Normalize any thrown value into a `ShaderDiagnostic`. `ShaderDiagnostic`
 * instances pass through unchanged; plain objects and `Error`s from the
 * browser are wrapped with their message/detail parsed as a
 * browser/compiler string.
 * @param {unknown} err
 * @param {{ backend: string, stage: string, program?: string }} context
 * @returns {ShaderDiagnostic}
 */
export function toDiagnostic(err, context) {
    if (err instanceof ShaderDiagnostic) return err

    const ctx = isRecord(context) ? context : {}
    let detail
    if (err && typeof err === 'object') {
        try {
            const message = err.message
            if (typeof message === 'string') detail = message
        } catch {
            // Try the legacy detail field below.
        }
        if (!detail) {
            try {
                const legacy = ownProp(err, 'detail')
                if (typeof legacy === 'string' && legacy) detail = legacy
            } catch {
                // Fall through to safeToString(err).
            }
        }
    }
    if (detail === undefined) detail = safeToString(err)
    const parsed = parseDiagnosticText(detail)

    return new ShaderDiagnostic({
        code: undefined,
        backend: ownProp(ctx, 'backend'),
        stage: ownProp(ctx, 'stage'),
        detail,
        messages: parsed.messages,
        program: ownProp(ctx, 'program'),
        bindingIndex: parsed.bindingIndex
    })
}
