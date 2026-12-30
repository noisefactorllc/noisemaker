/**
 * Shared shader `#include "shared/..."` validator, recursive expander, and
 * deterministic SHA-256 framing (`nm-include-v1\0`).
 *
 * Zero Node imports: runs identically in browser source loading, bundle builds,
 * Portable package loading, and registration verification.
 */

export const SHARED_DIRECTORY = 'shared/'
export const INCLUDE_DIGEST_DOMAIN = 'nm-include-v1\0'

const MAX_INCLUDE_DEPTH = 128
const INCLUDE_LINE_RE = /^[ \t]*#include[ \t]+"(shared\/[^"]+)"[ \t]*$/
const ANY_INCLUDE_START_RE = /^[ \t]*#[ \t]*include(?:\b|[^A-Za-z0-9_]|$)/
const GLSL_VERSION_RE = /^[ \t]*#[ \t]*version(?:\b|$)/
const WGSL_LEADING_DIRECTIVE_RE = /^[ \t]*(?:enable|requires)\b/

const ENCODER = new TextEncoder()
const DECODER = new TextDecoder('utf-8', { fatal: true })

// Windows reserved device names (kept aligned with package.js normalizePackagePath).
const DEVICE_NAME = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *(\.|$)/i

const MAX_SAFE_ARRAY_LENGTH = 0xffffffff

const TYPED_ARRAY_SORT = Object.getPrototypeOf(Uint32Array.prototype).sort
const MAP_SET = Map.prototype.set
const MAP_FOR_EACH = Map.prototype.forEach
const MAP_GET = Map.prototype.get
const MAP_HAS = Map.prototype.has
const SET_ADD = Set.prototype.add
const SET_FOR_EACH = Set.prototype.forEach
const SET_HAS = Set.prototype.has

function safeArrayLength(value) {
    if (!Array.isArray(value)) return -1
    const length = value.length
    return Number.isSafeInteger(length) && length >= 0 && length <= MAX_SAFE_ARRAY_LENGTH ? length : -1
}

function appendOwnArrayItem(target, value) {
    Object.defineProperty(target, target.length, {
        __proto__: null,
        value, writable: true, enumerable: true, configurable: true
    })
}

export function* ownArrayItems(values) {
    const count = safeArrayLength(values)
    for (let i = 0; i < count; i++) {
        if (Object.hasOwn(values, i)) yield values[i]
    }
}

export function arrayIncludes(values, target) {
    for (const value of ownArrayItems(values)) {
        if (value === target) return true
    }
    return false
}

export function joinOwnStrings(values, separator, format = String) {
    let text = ''
    const count = safeArrayLength(values)
    for (let i = 0; i < count; i++) {
        if (i > 0) text += separator
        if (Object.hasOwn(values, i)) text += format(values[i])
    }
    return text
}

// Keep a stable ordering without calling array methods on the input.
export function sortOwnArray(values, compare) {
    const items = []
    for (const value of ownArrayItems(values)) appendOwnArrayItem(items, value)
    const order = new Uint32Array(items.length)
    for (let i = 0; i < order.length; i++) order[i] = i
    TYPED_ARRAY_SORT.call(order, (a, b) => compare(items[a], items[b]))
    const result = []
    for (let i = 0; i < order.length; i++) appendOwnArrayItem(result, items[order[i]])
    return result
}

function concatOwnWithItem(items, extra) {
    const out = []
    for (const item of ownArrayItems(items)) appendOwnArrayItem(out, item)
    appendOwnArrayItem(out, extra)
    return out
}

function appendOwnArrayItems(target, items) {
    for (const item of ownArrayItems(items)) appendOwnArrayItem(target, item)
}

function diagnostic(code, path, message) {
    return { code, path, message }
}

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value)
}

function ownProp(obj, key) {
    return isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function normalizePath(value) {
    if (typeof value !== 'string' || value.length === 0) return null
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(value)) return null
    const unified = value.normalize('NFC').replace(/\\/g, '/')
    if (unified.startsWith('/') || /^[A-Za-z]:/.test(unified)) return null
    const segments = []
    for (const segment of ownArrayItems(unified.split('/'))) {
        if (segment === '.') continue
        if (segment === '' || segment === '..') return null
        if (/[. ]$/.test(segment) || /[<>:"|?*]/.test(segment) || DEVICE_NAME.test(segment)) return null
        appendOwnArrayItem(segments, segment)
    }
    return segments.length > 0 ? joinOwnStrings(segments, '/') : null
}

function foldCase(name) {
    let folded = ''
    for (let i = 0; i < name.length;) {
        const cp = name.codePointAt(i)
        const step = cp > 0xffff ? 2 : 1
        const char = name.slice(i, i + step)
        const upper = char.toUpperCase()
        const upperCp = upper.codePointAt(0)
        folded += upperCp !== undefined && upper.length === (upperCp > 0xffff ? 2 : 1) ? upper : char
        i += step
    }
    return folded
}

function safeText(value) {
    if (typeof value === 'string') return value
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

/** Compare two strings by unsigned UTF-8 byte order (lexical byte comparison). */
export function compareUtf8Bytes(a, b) {
    const ba = ENCODER.encode(safeText(a))
    const bb = ENCODER.encode(safeText(b))
    const len = Math.min(ba.length, bb.length)
    for (let i = 0; i < len; i++) {
        if (ba[i] !== bb[i]) return ba[i] - bb[i]
    }
    return ba.length - bb.length
}

export function includeLanguageOf(includePath) {
    if (typeof includePath !== 'string') return null
    if (includePath.endsWith('.glsl')) return 'glsl'
    if (includePath.endsWith('.wgsl')) return 'wgsl'
    return null
}

const typedArrayTag = Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag
).get

function isByteArray(value) {
    return typedArrayTag.call(value) === 'Uint8Array'
}

function includeFiles(options) {
    const files = ownProp(options, 'fileMap')
    if (!files) return new Map()
    try {
        // Check the Map internal slot even when the package came from another realm.
        MAP_HAS.call(files, undefined)
        return files
    } catch {
        return new Map()
    }
}

function decodeUtf8(bytes) {
    if (typeof bytes === 'string') return bytes
    if (!isByteArray(bytes) || bytes.buffer?.detached) return null
    try {
        return DECODER.decode(bytes)
    } catch {
        return null
    }
}

function encodeUtf8(value) {
    if (isByteArray(value)) return value
    return ENCODER.encode(safeText(value))
}

function hasNonEmptyIncludeStem(entry, lang) {
    const basename = entry.slice(entry.lastIndexOf('/') + 1)
    return basename.length > lang.length + 1
}

/**
 * Validate a Portable v2 `includes` declaration array.
 * Must be a unique, normalized-path, UTF-8 lexical-sorted list of `shared/*.glsl`
 * or `shared/*.wgsl` paths.
 */
export function validateDeclaredIncludes(includes, diagnostics) {
    const diag = Array.isArray(diagnostics) ? diagnostics : []
    if (includes === undefined) return []
    const includeCount = safeArrayLength(includes)
    if (includeCount < 0) {
        appendOwnArrayItem(diag, diagnostic('invalid-value', 'includes', 'includes must be an array of normalized shared/ shader paths'))
        return []
    }
    const seen = new Set()
    const foldedSeen = new Map()
    const valid = []
    for (let i = 0; i < includeCount; i++) {
        const entry = Object.hasOwn(includes, i) ? includes[i] : undefined
        const itemPath = `includes.${i}`
        if (typeof entry !== 'string' || entry.length === 0) {
            appendOwnArrayItem(diag, diagnostic('invalid-value', itemPath, `${itemPath} must be a non-empty shared/ shader path`))
            continue
        }
        const normalized = normalizePath(entry)
        if (normalized === null || normalized !== entry || !entry.startsWith(SHARED_DIRECTORY)) {
            appendOwnArrayItem(diag, diagnostic('invalid-include-path', itemPath, `${itemPath}: ${JSON.stringify(entry)} must be a normalized shared/ path`))
            continue
        }
        const lang = includeLanguageOf(entry)
        if (!lang || !hasNonEmptyIncludeStem(entry, lang)) {
            appendOwnArrayItem(diag, diagnostic('invalid-include-path', itemPath, `${itemPath}: ${JSON.stringify(entry)} must end with .glsl or .wgsl under shared/`))
            continue
        }
        if (SET_HAS.call(seen, entry)) {
            appendOwnArrayItem(diag, diagnostic('duplicate-include', itemPath, `${itemPath}: ${entry} is declared more than once`))
            continue
        }
        const folded = foldCase(entry)
        if (MAP_HAS.call(foldedSeen, folded)) {
            appendOwnArrayItem(diag, diagnostic('duplicate-include', itemPath, `${itemPath}: ${entry} collides case-insensitively with ${MAP_GET.call(foldedSeen, folded)}`))
            continue
        }
        if (valid.length > 0 && compareUtf8Bytes(valid[valid.length - 1], entry) >= 0) {
            appendOwnArrayItem(diag, diagnostic('unsorted-includes', itemPath, `${itemPath}: includes must be sorted in UTF-8 lexical order (${valid[valid.length - 1]} before ${entry})`))
        }
        SET_ADD.call(seen, entry)
        MAP_SET.call(foldedSeen, folded, entry)
        appendOwnArrayItem(valid, entry)
    }
    return valid
}

/**
 * Split text into physical lines while preserving exact line terminators
 * (`\r\n`, `\r`, `\n`, or `''`), and compute each line's active (comment-stripped)
 * view with full multi-line block-comment and line-comment tracking.
 */
function scanPhysicalLines(source, options = {}) {
    const rawNested = ownProp(options, 'nestedBlockComments')
    const nestedBlockComments = rawNested === undefined ? false : rawNested
    const lines = []
    let pos = 0
    let blockCommentDepth = 0
    let blockStart = 0
    let lineNumber = 0
    while (pos < source.length) {
        lineNumber += 1
        let end = pos
        while (end < source.length && source[end] !== '\n' && source[end] !== '\r') end += 1
        const body = source.slice(pos, end)
        let eol = ''
        if (end < source.length) {
            if (source[end] === '\r' && source[end + 1] === '\n') {
                eol = '\r\n'
                pos = end + 2
            } else {
                eol = source[end]
                pos = end + 1
            }
        } else {
            pos = end
        }

        // Compute active (non-comment) content on this line.
        let active = ''
        let i = 0
        let inString = false
        while (i < body.length) {
            if (blockCommentDepth > 0) {
                if (nestedBlockComments && body[i] === '/' && body[i + 1] === '*') {
                    blockCommentDepth += 1
                    i += 2
                } else if (body[i] === '*' && body[i + 1] === '/') {
                    blockCommentDepth -= 1
                    if (blockCommentDepth === 0) active += ' '
                    i += 2
                } else {
                    i += 1
                }
                continue
            }
            if (!inString && body[i] === '/' && body[i + 1] === '*') {
                blockStart = lineNumber
                blockCommentDepth = 1
                i += 2
                continue
            }
            if (!inString && body[i] === '/' && body[i + 1] === '/') {
                break
            }
            if (inString && body[i] === '\\' && i + 1 < body.length) {
                active += body[i] + body[i + 1]
                i += 2
                continue
            }
            if (body[i] === '"') {
                inString = !inString
            }
            active += body[i]
            i += 1
        }

        appendOwnArrayItem(lines, { lineNumber, body, eol, active })
    }
    return { lines, unclosedLine: blockCommentDepth ? blockStart : 0 }
}

/**
 * Scan shader source for active `#include` directives (and forbidden
 * `#version`/`enable`/`requires` directives inside included files).
 */
export function scanIncludeDirectives(source, language, stagePath, options = {}) {
    const rawIsIncluded = ownProp(options, 'isIncluded')
    const isIncluded = rawIsIncluded === undefined ? false : rawIsIncluded
    const text = decodeUtf8(source)
    if (text === null) {
        const diagnostics = isByteArray(source)
            ? [diagnostic('invalid-encoding', stagePath, `${safeText(stagePath)} must be valid UTF-8`)]
            : []
        return { lines: [], directives: [], diagnostics }
    }
    // Normalize only the scanned text. Include digests use the original bytes.
    const { lines, unclosedLine } = scanPhysicalLines(text.replace(/^\uFEFF+/, ''), { nestedBlockComments: language === 'wgsl' })
    const directives = []
    const diagnostics = []

    for (const line of ownArrayItems(lines)) {
        const trimmedActive = line.active.trim()
        if (trimmedActive.length === 0) continue

        if (isIncluded) {
            if (language === 'glsl' && GLSL_VERSION_RE.test(line.active)) {
                appendOwnArrayItem(diagnostics, diagnostic(
                    'forbidden-include-directive',
                    stagePath,
                    `${stagePath}:${line.lineNumber}: included GLSL files may not contain an active #version directive`,
                ))
            } else if (language === 'wgsl' && WGSL_LEADING_DIRECTIVE_RE.test(line.active)) {
                appendOwnArrayItem(diagnostics, diagnostic(
                    'forbidden-include-directive',
                    stagePath,
                    `${stagePath}:${line.lineNumber}: included WGSL files may not contain an active enable/requires directive`,
                ))
            }
        }

        if (!ANY_INCLUDE_START_RE.test(line.active)) continue

        // Active line begins with `#include`: must match the exact whole-line form
        // with NO trailing tokens or trailing comments on the physical line.
        const match = INCLUDE_LINE_RE.exec(line.body)
        if (!match) {
            appendOwnArrayItem(diagnostics, diagnostic(
                'invalid-include',
                stagePath,
                `${stagePath}:${line.lineNumber}: malformed #include directive; expected whole-line #include "shared/<name>.${language}"`,
            ))
            continue
        }
        const target = match[1]
        const normalized = normalizePath(target)
        if (normalized === null || normalized !== target || !target.startsWith(SHARED_DIRECTORY)) {
            appendOwnArrayItem(diagnostics, diagnostic(
                'invalid-include-path',
                stagePath,
                `${stagePath}:${line.lineNumber}: invalid include path ${JSON.stringify(target)}`,
            ))
            continue
        }
        const targetLang = includeLanguageOf(target)
        if (targetLang && !hasNonEmptyIncludeStem(target, targetLang)) {
            appendOwnArrayItem(diagnostics, diagnostic(
                'invalid-include-path',
                stagePath,
                `${stagePath}:${line.lineNumber}: invalid include path ${JSON.stringify(target)}`,
            ))
            continue
        }
        if (targetLang !== language) {
            appendOwnArrayItem(diagnostics, diagnostic(
                'include-language-mismatch',
                stagePath,
                `${stagePath}:${line.lineNumber}: ${language} stage cannot include ${target}`,
            ))
            continue
        }
        appendOwnArrayItem(directives, { lineNumber: line.lineNumber, target, eol: line.eol })
    }

    if (unclosedLine) {
        appendOwnArrayItem(diagnostics, diagnostic(
            'unterminated-comment',
            stagePath,
            `${stagePath}:${unclosedLine}: unterminated block comment`,
        ))
    }
    return { lines, directives, diagnostics }
}

/**
 * Recursively expand `#include "shared/..."` directives for one authored stage.
 */
export function resolveStageIncludes(options = {}) {
    const rawStagePath = ownProp(options, 'stagePath')
    const stagePath = rawStagePath === undefined ? '' : rawStagePath
    const rawSource = ownProp(options, 'source')
    const source = rawSource === undefined ? '' : rawSource
    const rawLanguage = ownProp(options, 'language')
    const language = rawLanguage === undefined ? '' : rawLanguage
    const rawDeclaredIncludes = ownProp(options, 'declaredIncludes')
    const declaredIncludes = rawDeclaredIncludes === undefined ? [] : rawDeclaredIncludes
    const declaredList = Array.isArray(declaredIncludes) ? declaredIncludes : []
    const files = includeFiles(options)
    const declaredSet = new Set()
    const declaredCount = safeArrayLength(declaredList)
    if (declaredCount < 0) {
        return { expanded: '', reachable: [], diagnostics: [
            diagnostic('invalid-value', 'includes', 'includes must be an array of normalized shared/ shader paths')
        ] }
    }
    for (let i = 0; i < declaredCount; i++) {
        if (Object.hasOwn(declaredList, i)) SET_ADD.call(declaredSet, declaredList[i])
    }
    const includedInStage = new Set()
    const diagnostics = []

    const expand = (currentPath, currentSource, stack, isIncluded) => {
        const scanned = scanIncludeDirectives(currentSource, language, currentPath, { isIncluded })
        appendOwnArrayItems(diagnostics, scanned.diagnostics)
        const byLine = new Map()
        for (const directive of ownArrayItems(scanned.directives)) MAP_SET.call(byLine, directive.lineNumber, directive)
        let output = ''

        for (const line of ownArrayItems(scanned.lines)) {
            const directive = MAP_GET.call(byLine, line.lineNumber)
            if (!directive) {
                output += line.body + line.eol
                continue
            }
            const target = directive.target
            if (!SET_HAS.call(declaredSet, target)) {
                appendOwnArrayItem(diagnostics, diagnostic(
                    'undeclared-include',
                    currentPath,
                    `${currentPath}:${line.lineNumber}: ${target} is not declared in definition.json includes`,
                ))
                continue
            }
            if (arrayIncludes(stack, target)) {
                appendOwnArrayItem(diagnostics, diagnostic(
                    'include-cycle',
                    currentPath,
                    `${currentPath}:${line.lineNumber}: include cycle detected (${joinOwnStrings(concatOwnWithItem(stack, target), ' -> ')})`,
                ))
                continue
            }
            if (SET_HAS.call(includedInStage, target)) {
                appendOwnArrayItem(diagnostics, diagnostic(
                    'duplicate-include',
                    currentPath,
                    `${currentPath}:${line.lineNumber}: ${target} is included more than once in ${stagePath}`,
                ))
                continue
            }
            // The stack starts with the stage, so its length is the depth of the next include.
            if (stack.length > MAX_INCLUDE_DEPTH) {
                appendOwnArrayItem(diagnostics, diagnostic(
                    'include-depth',
                    currentPath,
                    `${currentPath}:${line.lineNumber}: ${target} exceeds the include depth limit of ${MAX_INCLUDE_DEPTH}`,
                ))
                continue
            }
            const rawBytes = MAP_GET.call(files, target)
            if (rawBytes === undefined) {
                appendOwnArrayItem(diagnostics, diagnostic(
                    'missing-include',
                    currentPath,
                    `${currentPath}:${line.lineNumber}: missing shared shader ${target}`,
                ))
                continue
            }
            const depText = decodeUtf8(rawBytes)
            if (depText === null) {
                appendOwnArrayItem(diagnostics, diagnostic(
                    'invalid-encoding',
                    target,
                    `${target} must be valid UTF-8`,
                ))
                continue
            }
            SET_ADD.call(includedInStage, target)
            const expandedDep = expand(target, depText, concatOwnWithItem(stack, target), true)
            output += expandedDep
            if (expandedDep.endsWith('\r')) {
                // Complete the CRLF here so a following blank line keeps its LF.
                if (line.eol.endsWith('\n')) output += '\n'
            } else if (!expandedDep.endsWith('\n')) {
                output += line.eol
            }
        }
        return output
    }

    const expanded = expand(stagePath, source, [stagePath], false)
    const includedList = []
    SET_FOR_EACH.call(includedInStage, item => appendOwnArrayItem(includedList, item))
    const reachable = sortOwnArray(includedList, compareUtf8Bytes)
    return { expanded, reachable, diagnostics }
}

/**
 * Validate and expand all authored stages of a v2 package against its declared
 * `includes` and complete file map. Checks all stages across all languages
 * before any backend filtering, enforces `shared/` reservation, and checks
 * reachability of every declared dependency.
 */
export function resolvePackageIncludes(options = {}) {
    const rawStageEntries = ownProp(options, 'stageEntries')
    const stageEntries = rawStageEntries === undefined ? [] : rawStageEntries
    const rawDeclaredIncludes = ownProp(options, 'declaredIncludes')
    const declaredIncludes = rawDeclaredIncludes === undefined ? [] : rawDeclaredIncludes
    const entries = Array.isArray(stageEntries) ? stageEntries : []
    const diagnostics = []
    const declaredList = validateDeclaredIncludes(declaredIncludes, diagnostics)
    const files = includeFiles(options)
    const declaredSet = new Set()
    for (const dep of ownArrayItems(declaredList)) SET_ADD.call(declaredSet, dep)
    const reachedAny = new Set()
    const expandedByStagePath = new Map()
    const reachableByStagePath = new Map()

    // 1. Validate every declared include exists and is valid UTF-8.
    for (const dep of ownArrayItems(declaredList)) {
        if (!MAP_HAS.call(files, dep)) {
            appendOwnArrayItem(diagnostics, diagnostic('missing-include', dep, `declared include ${dep} is missing from the package`))
            continue
        }
        if (decodeUtf8(MAP_GET.call(files, dep)) === null) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-encoding', dep, `${dep} must be valid UTF-8`))
        }
    }

    // 2. Enforce `shared/` reservation: no undeclared file under shared/.
    MAP_FOR_EACH.call(files, (_, filePath) => {
        if (typeof filePath === 'string' && filePath.startsWith(SHARED_DIRECTORY) && !SET_HAS.call(declaredSet, filePath)) {
            appendOwnArrayItem(diagnostics, diagnostic(
                'undeclared-shared-file',
                filePath,
                `${filePath}: shared/ is reserved for declared includes; list it in definition.json includes or remove it`,
            ))
        }
    })

    // 3. Expand every authored stage across all languages.
    const entryCount = safeArrayLength(entries)
    if (entryCount < 0) {
        appendOwnArrayItem(diagnostics, diagnostic('invalid-value', 'stageEntries', 'stageEntries must be an array of shader stages'))
    }
    for (let i = 0; i < entryCount; i++) {
        if (!Object.hasOwn(entries, i)) continue
        const entry = entries[i]
        if (!isRecord(entry)) continue
        const stagePath = ownProp(entry, 'stagePath')
        const source = ownProp(entry, 'source')
        const language = ownProp(entry, 'language')
        const res = resolveStageIncludes({
            stagePath,
            source,
            language,
            declaredIncludes: declaredList,
            fileMap: files,
        })
        appendOwnArrayItems(diagnostics, res.diagnostics)
        if (typeof stagePath === 'string') {
            MAP_SET.call(expandedByStagePath, stagePath, res.expanded)
            MAP_SET.call(reachableByStagePath, stagePath, res.reachable)
        }
        for (const dep of ownArrayItems(res.reachable)) SET_ADD.call(reachedAny, dep)
    }

    // 4. Every declared include must be reachable from at least one authored stage.
    for (const dep of ownArrayItems(declaredList)) {
        if (!SET_HAS.call(reachedAny, dep) && MAP_HAS.call(files, dep)) {
            appendOwnArrayItem(diagnostics, diagnostic(
                'unused-include',
                dep,
                `declared include ${dep} is not reachable from any authored shader stage`,
            ))
        }
    }

    return { expandedByStagePath, reachableByStagePath, diagnostics }
}

// Pure-JS synchronous SHA-256 (FIPS 180-4) so stage digests work identically in
// browser and Node without async WebCrypto plumbing.
const SHA256_K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

export function sha256Hex(chunks) {
    const count = safeArrayLength(chunks)
    if (count < 0) {
        throw new TypeError('sha256Hex requires an array of Uint8Array chunks')
    }
    const parts = []
    let totalBytes = 0
    for (let i = 0; i < count; i++) {
        if (!Object.hasOwn(chunks, i)) {
            throw new TypeError(`sha256Hex chunk at index ${i} must be an attached Uint8Array`)
        }
        const c = chunks[i]
        if (!isByteArray(c) || c.buffer?.detached) {
            throw new TypeError(`sha256Hex chunk at index ${i} must be an attached Uint8Array`)
        }
        appendOwnArrayItem(parts, c)
        totalBytes += c.byteLength
    }
    const paddedLen = Math.ceil((totalBytes + 9) / 64) * 64
    const buf = new Uint8Array(paddedLen)
    let offset = 0
    for (let i = 0; i < count; i++) {
        const c = parts[i]
        buf.set(c, offset)
        offset += c.byteLength
    }
    buf[totalBytes] = 0x80
    const view = new DataView(buf.buffer)
    const bitLen = BigInt(totalBytes) * 8n
    view.setBigUint64(paddedLen - 8, bitLen, false)

    let h0 = 0x6a09e667
    let h1 = 0xbb67ae85
    let h2 = 0x3c6ef372
    let h3 = 0xa54ff53a
    let h4 = 0x510e527f
    let h5 = 0x9b05688c
    let h6 = 0x1f83d9ab
    let h7 = 0x5be0cd19

    const w = new Uint32Array(64)
    for (let block = 0; block < paddedLen; block += 64) {
        for (let i = 0; i < 16; i++) w[i] = view.getUint32(block + i * 4, false)
        for (let i = 16; i < 64; i++) {
            const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3)
            const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10)
            w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0
        }
        let a = h0
        let b = h1
        let c = h2
        let d = h3
        let e = h4
        let f = h5
        let g = h6
        let h = h7
        for (let i = 0; i < 64; i++) {
            const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))
            const ch = (e & f) ^ (~e & g)
            const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0
            const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))
            const maj = (a & b) ^ (a & c) ^ (b & c)
            const temp2 = (S0 + maj) >>> 0
            h = g
            g = f
            f = e
            e = (d + temp1) >>> 0
            d = c
            c = b
            b = a
            a = (temp1 + temp2) >>> 0
        }
        h0 = (h0 + a) >>> 0
        h1 = (h1 + b) >>> 0
        h2 = (h2 + c) >>> 0
        h3 = (h3 + d) >>> 0
        h4 = (h4 + e) >>> 0
        h5 = (h5 + f) >>> 0
        h6 = (h6 + g) >>> 0
        h7 = (h7 + h) >>> 0
    }
    return joinOwnStrings([h0, h1, h2, h3, h4, h5, h6, h7], '', v => v.toString(16).padStart(8, '0'))
}

function u64be(length) {
    const out = new Uint8Array(8)
    new DataView(out.buffer).setBigUint64(0, BigInt(length), false)
    return out
}

/**
 * Compute deterministic import/build identity for one authored stage and its
 * reachable shared dependencies:
 *   SHA-256("nm-include-v1\0" || frame(stagePath) || frame(stageBytes) ||
 *           for dep in sorted(reachable): frame(depPath) || frame(depBytes))
 * where frame(x) = u64be(x.byteLength) || x.
 */
export function computeStageIncludeDigest(options = {}) {
    const rawStagePath = ownProp(options, 'stagePath')
    const stagePath = rawStagePath === undefined ? '' : rawStagePath
    const rawSourceBytes = ownProp(options, 'sourceBytes')
    const sourceBytes = rawSourceBytes === undefined ? new Uint8Array(0) : rawSourceBytes
    const rawReachable = ownProp(options, 'reachableIncludes')
    const reachableIncludes = rawReachable === undefined ? [] : rawReachable
    const files = includeFiles(options)
    const deps = Array.isArray(reachableIncludes) ? reachableIncludes : []
    const chunks = [ENCODER.encode(INCLUDE_DIGEST_DOMAIN)]
    const stagePathBytes = encodeUtf8(typeof stagePath === 'string' ? stagePath : '')
    const stageRaw = encodeUtf8(sourceBytes ?? new Uint8Array(0))
    appendOwnArrayItems(chunks, [u64be(stagePathBytes.byteLength), stagePathBytes])
    appendOwnArrayItems(chunks, [u64be(stageRaw.byteLength), stageRaw])

    const uniqueDeps = new Set()
    const depCount = safeArrayLength(deps)
    if (depCount < 0) throw new TypeError('reachableIncludes must be an array of shader paths')
    for (let i = 0; i < depCount; i++) {
        if (Object.hasOwn(deps, i)) SET_ADD.call(uniqueDeps, deps[i])
    }
    const uniqueDepList = []
    SET_FOR_EACH.call(uniqueDeps, dep => appendOwnArrayItem(uniqueDepList, dep))
    const sortedDeps = sortOwnArray(uniqueDepList, compareUtf8Bytes)
    for (const depPath of ownArrayItems(sortedDeps)) {
        const depPathBytes = encodeUtf8(depPath)
        const depRaw = encodeUtf8(MAP_GET.call(files, depPath) ?? new Uint8Array(0))
        appendOwnArrayItems(chunks, [u64be(depPathBytes.byteLength), depPathBytes])
        appendOwnArrayItems(chunks, [u64be(depRaw.byteLength), depRaw])
    }
    return sha256Hex(chunks)
}
