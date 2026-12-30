/**
 * Portable effect packages as files.
 *
 * A package is a file map: a package-relative path to the file's bytes (a
 * Uint8Array) or text (a string). A host reads one from a directory, or from a
 * ZIP archive with fileMapFromZip(). loadPortablePackage() reads the map and
 * nothing else: it fetches nothing and runs no code from the package.
 *
 * The layout:
 *   definition.json       the declaration (./definition.js reads it)
 *   glsl/<program>.glsl   a GLSL program as one fragment stage, or
 *   glsl/<program>.vert   a GLSL vertex stage, with
 *   glsl/<program>.frag   its GLSL fragment stage
 *   wgsl/<program>.wgsl   a WGSL program
 *   help.md               optional help text
 *   any other path        an asset, kept as bytes
 *
 * The loaded shaders use the keys the built-in loader uses: glsl, vertex,
 * fragment and wgsl. A GLSL program is complete with a .glsl file or a .frag
 * file; a .vert file without a .frag file is incomplete, and a .glsl file
 * beside split stages is refused. A package needs one complete language for
 * every program. With a backend, it needs that backend's language.
 *
 * The loader keeps every file's bytes, so packageFiles() gives back the same
 * file map. Assets are data the package carries: a host uploads them, for
 * example a mesh through loadOBJFromString(). No pass binds an asset by
 * declaration.
 */

import { normalizePortableDefinition } from './definition.js'
import { checkCapabilityDeclarations, normalizeCapabilityDescriptor } from './descriptor.js'
import { RESERVED_KEYS } from './grammar.js'
import {
    SHARED_DIRECTORY, arrayIncludes, computeStageIncludeDigest, joinOwnStrings,
    ownArrayItems, resolvePackageIncludes, sortOwnArray
} from './includes.js'
import {
    checkPointAttributeLayoutCompatibility,
    normalizePointAttributeLayout,
    validatePackagePointAttributePayloads,
} from './point-attribute-layout.js'

const DEFINITION = 'definition.json'
const HELP = 'help.md'
// A capability descriptor the package carries, named by its ID and version.
const DESCRIPTOR_DIRECTORY = 'capabilities/'
const DESCRIPTOR_FILE = /^capabilities\/([a-z][a-z0-9-]*)\/([a-z][a-z0-9-]*)\/v([1-9][0-9]*)\.json$/
const BACKEND_LANGUAGE = Object.freeze({ webgl2: 'glsl', webgpu: 'wgsl' })
const STAGE_FILES = Object.freeze({
    glsl: { directory: 'glsl', extensions: { '.glsl': 'glsl', '.vert': 'vertex', '.frag': 'fragment' } },
    wgsl: { directory: 'wgsl', extensions: { '.wgsl': 'wgsl' } },
})
// Files an archiver adds that belong to no package: Portable's packager leaves
// out the same ones.
const JUNK = /(^|\/)\.DS_Store$|(^|\/)__MACOSX(\/|$)/

const MAX_SAFE_ARRAY_LENGTH = 0xffffffff
const MAP_FOR_EACH = Map.prototype.forEach
const MAP_GET = Map.prototype.get
const MAP_HAS = Map.prototype.has
const MAP_SET = Map.prototype.set
const MAP_SIZE = Object.getOwnPropertyDescriptor(Map.prototype, 'size').get
const SET_ADD = Set.prototype.add
const SET_FOR_EACH = Set.prototype.forEach
const SET_SIZE = Object.getOwnPropertyDescriptor(Set.prototype, 'size').get

function isNativeMap(value) {
    if (value === null || typeof value !== 'object') return false
    try {
        MAP_SIZE.call(value)
        return true
    } catch {
        return false
    }
}

function isNativeSet(value) {
    if (value === null || typeof value !== 'object') return false
    try {
        SET_SIZE.call(value)
        return true
    } catch {
        return false
    }
}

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

function concatOwnArrays(...sources) {
    const out = []
    for (let i = 0; i < sources.length; i++) {
        const src = sources[i]
        const len = safeArrayLength(src)
        for (let j = 0; j < len; j++) {
            if (Object.hasOwn(src, j)) appendOwnArrayItem(out, src[j])
        }
    }
    return out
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

// Names a Windows disk cannot hold as a file: reserved devices, with or
// without an extension.
const DEVICE_NAME = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *(\.|$)/i

/**
 * The normal form of a package path, or null when the path cannot be a file of
 * the package. A backslash counts as a separator, "." segments are dropped and
 * the name is in Unicode NFC. An absolute path, a drive letter, an empty
 * segment, a ".." segment or a control character is refused. So is a segment
 * that a Windows disk would change or cannot hold: one that ends with a dot or
 * a space, holds one of < > : " | ? *, or names a reserved device (with or
 * without an extension, and with spaces before it).
 * @param {string} path
 * @returns {string|null}
 */
export function normalizePackagePath(path) {
    if (typeof path !== 'string' || path.length === 0) return null
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(path)) return null
    const unified = path.normalize('NFC').replace(/\\/g, '/')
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

// The form two names share when a case-insensitive disk holds them as one
// file: each character in its simple upper case, as such a disk compares
// names. A character whose upper case is several characters stays as it is,
// so ß and ss stay distinct, while the long s folds to S.
export function foldCase(name) {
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

// A copy, so that the loaded package does not change when the caller's bytes do.
const TYPED_ARRAY_PROTO = Object.getPrototypeOf(Uint8Array.prototype)
const TYPED_ARRAY_TAG = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, Symbol.toStringTag)?.get
const TYPED_ARRAY_BUFFER = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'buffer')?.get
const TYPED_ARRAY_BYTE_OFFSET = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'byteOffset')?.get
const TYPED_ARRAY_BYTE_LENGTH = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'byteLength')?.get
const TYPED_ARRAY_AT = TYPED_ARRAY_PROTO.at
const ARRAY_BUFFER_BYTE_LENGTH = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength')?.get
const ARRAY_BUFFER_DETACHED = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'detached')?.get

function isArrayBuffer(value) {
    if (value === null || typeof value !== 'object') return false
    if (value instanceof ArrayBuffer) return true
    if (!ARRAY_BUFFER_BYTE_LENGTH) return false
    try {
        ARRAY_BUFFER_BYTE_LENGTH.call(value)
        return true
    } catch {
        return false
    }
}

function isBufferDetached(buffer) {
    if (!buffer || typeof buffer !== 'object') return false
    if (ARRAY_BUFFER_DETACHED) {
        try {
            return Boolean(ARRAY_BUFFER_DETACHED.call(buffer))
        } catch {
            return false
        }
    }
    return Boolean(buffer.detached)
}

function readUint8ArraySlice(value) {
    if (value === null || typeof value !== 'object' || !TYPED_ARRAY_TAG || !TYPED_ARRAY_AT) return null
    try {
        if (TYPED_ARRAY_TAG.call(value) !== 'Uint8Array') return null
        TYPED_ARRAY_AT.call(value, 0)
        const buffer = TYPED_ARRAY_BUFFER.call(value)
        if (isBufferDetached(buffer)) return null
        return {
            buffer,
            byteOffset: TYPED_ARRAY_BYTE_OFFSET.call(value),
            byteLength: TYPED_ARRAY_BYTE_LENGTH.call(value),
        }
    } catch {
        return null
    }
}

function hasSpoofedViewGetters(value) {
    return Object.hasOwn(value, 'buffer') ||
        Object.hasOwn(value, 'byteOffset') ||
        Object.hasOwn(value, 'byteLength') ||
        Object.hasOwn(value, 'length')
}

function readMapEntries(value) {
    if (value === null || typeof value !== 'object') return null
    try {
        const out = []
        MAP_FOR_EACH.call(value, (entryValue, entryKey) => {
            appendOwnArrayItem(out, [entryKey, entryValue])
        })
        return out
    } catch {
        return null
    }
}

function toBytes(content, copy = true) {
    const slice = readUint8ArraySlice(content)
    if (slice) {
        const view = new Uint8Array(slice.buffer, slice.byteOffset, slice.byteLength)
        if (copy) return new Uint8Array(view)
        return Object.getPrototypeOf(content) === Uint8Array.prototype && !hasSpoofedViewGetters(content) ? content : view
    }
    if (typeof content === 'string') return new TextEncoder().encode(content)
    return null
}

function decodeText(bytes) {
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } catch {
        return null
    }
}

function safeString(value) {
    if (typeof value === 'string') return value
    if (typeof value === 'symbol') return value.toString()
    if (typeof value === 'bigint') return `${value}n`
    try {
        return String(value)
    } catch {
        try {
            return Object.prototype.toString.call(value)
        } catch {
            return typeof value
        }
    }
}

function formatPath(value) {
    if (typeof value === 'string') return JSON.stringify(value)
    try {
        const json = JSON.stringify(value)
        if (json !== undefined) return json
    } catch {
        // Fall back to safeString for BigInt, cyclic objects, or throwing toJSON.
    }
    return safeString(value)
}

/**
 * Read a file map into normal paths and bytes. Two paths that normalize to one,
 * or that differ only in case, are refused: one of them would overwrite the
 * other when the package is written to a disk.
 * @param {Map<string, Uint8Array|string>|Object<string, Uint8Array|string>} files
 * @param {object} [options]
 * @param {boolean} [options.copy=true] - Copy the bytes it is given; false only for
 *   bytes that nothing else holds
 * @returns {{files: Map<string, Uint8Array>|null, diagnostics: Array}}
 */
export function readFileMap(files, options = {}) {
    const rawCopy = ownProp(options, 'copy')
    const copy = rawCopy === undefined ? true : rawCopy
    const mapEntries = readMapEntries(files)
    const entries = mapEntries
        ?? (files && typeof files === 'object' && !Array.isArray(files) ? Object.entries(files) : null)
    if (!entries) return { files: null, diagnostics: [diagnostic('not-a-file-map', '', 'a package is a map of paths to file contents')] }
    const diagnostics = []
    const normal = new Map()
    const folded = new Map()
    for (const { 0: path, 1: content } of ownArrayItems(entries)) {
        const name = normalizePackagePath(path)
        if (name === null) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-path', safeString(path), `${formatPath(path)} is not a relative path inside the package`))
            continue
        }
        if (JUNK.test(name)) continue
        const bytes = toBytes(content, copy)
        if (!bytes) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-file', name, `${name} must be bytes (a Uint8Array) or text`))
            continue
        }
        const key = foldCase(name)
        if (MAP_HAS.call(folded, key)) {
            appendOwnArrayItem(diagnostics, diagnostic('duplicate-path', name, `${JSON.stringify(path)} and ${JSON.stringify(MAP_GET.call(folded, key))} name the same file`))
            continue
        }
        MAP_SET.call(folded, key, path)
        MAP_SET.call(normal, name, bytes)
    }
    return diagnostics.length > 0 ? { files: null, diagnostics } : { files: normal, diagnostics }
}

// The stage a path holds, as [language, program, key], or null for an asset.
function stageOf(path) {
    const slash = path.indexOf('/')
    if (slash < 0 || path.indexOf('/', slash + 1) >= 0) return null
    const directory = path.slice(0, slash)
    const file = path.slice(slash + 1)
    for (const { 0: language, 1: { directory: expected, extensions } } of ownArrayItems(Object.entries(STAGE_FILES))) {
        if (directory !== expected) continue
        const dot = file.lastIndexOf('.')
        const ext = dot > 0 ? file.slice(dot) : ''
        const key = dot > 0 && Object.hasOwn(extensions, ext) ? extensions[ext] : undefined
        if (key) return [language, file.slice(0, dot), key]
    }
    return null
}

// The stages of a program, read only from the package's own entries.
function stagesOf(shaders, program) {
    return Object.hasOwn(shaders, program) ? shaders[program] : undefined
}

function emptyStage(path) {
    return diagnostic('empty-stage', path, `${path} holds no shader source`)
}

function complete(language, stages) {
    if (!stages) return false
    return language === 'glsl'
        ? Boolean(ownProp(stages, 'glsl') || ownProp(stages, 'fragment'))
        : Boolean(ownProp(stages, 'wgsl'))
}

/**
 * Load a Portable package from its files.
 * @param {Map<string, Uint8Array|string>|Object<string, Uint8Array|string>} files
 * @param {object} [options]
 * @param {'webgl2'|'webgpu'} [options.backend] - The backend that will run the
 *   package: its language must cover every program
 * @returns {{profile: 'legacy'|'v2'|null, definition: object|null, shaders: object|null,
 *   assets: Map<string, Uint8Array>|null, help: string|null, files: Map<string, Uint8Array>|null,
 *   diagnostics: Array<{code: string, path: string, message: string}>}}
 */
export function loadPortablePackage(files, options = {}) {
    const backend = ownProp(options, 'backend')
    const rawCapabilityDescriptors = ownProp(options, 'capabilityDescriptors')
    const capabilityDescriptors = rawCapabilityDescriptors === undefined ? [] : rawCapabilityDescriptors
    const rawExpectedPointLayout = ownProp(options, 'expectedPointLayout')
    const expectedPointLayout = rawExpectedPointLayout === undefined ? null : rawExpectedPointLayout
    const rawRequirePointPayloads = ownProp(options, 'requirePointPayloads')
    const requirePointPayloads = rawRequirePointPayloads === undefined ? false : rawRequirePointPayloads
    const rawRequireMatchingPointDimensions = ownProp(options, 'requireMatchingPointDimensions')
    const requireMatchingPointDimensions = rawRequireMatchingPointDimensions === undefined ? false : rawRequireMatchingPointDimensions
    const failed = (diagnostics, profile = null) => ({
        profile, definition: null, shaders: null, assets: null, help: null, files: null,
        capabilities: null, capabilityDescriptors: null, pointAttributeLayout: null, includeDigests: null, diagnostics,
    })
    if (backend !== undefined && (typeof backend !== 'string' || !Object.hasOwn(BACKEND_LANGUAGE, backend))) {
        return failed([diagnostic('unsupported-backend', '', `backend must be ${joinOwnStrings(Object.keys(BACKEND_LANGUAGE), ' or ')}`)])
    }
    const given = capabilityDescriptors ?? []
    const givenLength = safeArrayLength(given)
    if (givenLength < 0) {
        return failed([diagnostic('invalid-value', 'capabilityDescriptors', 'capabilityDescriptors must be a list of capability descriptors')])
    }
    const read = readFileMap(files)
    if (!read.files) return failed(read.diagnostics)

    const diagnostics = []
    const definitionBytes = MAP_GET.call(read.files, DEFINITION)
    if (!definitionBytes) return failed([diagnostic('missing-file', DEFINITION, `a package holds ${DEFINITION} at its root`)])
    const definitionText = decodeText(definitionBytes)
    let declared = null
    if (definitionText === null) {
        appendOwnArrayItem(diagnostics, diagnostic('invalid-encoding', DEFINITION, `${DEFINITION} must be UTF-8`))
    } else {
        try {
            declared = JSON.parse(definitionText)
        } catch (error) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-json', DEFINITION, `${DEFINITION} is not JSON: ${error.message}`))
        }
    }
    let help = null
    if (MAP_HAS.call(read.files, HELP)) {
        help = decodeText(MAP_GET.call(read.files, HELP))
        if (help === null) appendOwnArrayItem(diagnostics, diagnostic('invalid-encoding', HELP, `${HELP} must be UTF-8`))
    }

    // A version 2 package (one with a format marker) carries its capability
    // descriptors under capabilities/. A legacy package has no capabilities,
    // and keeps every file there as an asset, as before.
    const versioned = ownProp(declared, 'format') !== undefined
    const shaders = {}
    const stageEntries = []
    const assets = new Map()
    const carried = []
    const descriptorDiagnostics = []
    const fileEntries = readMapEntries(read.files) || []
    for (const { 0: path, 1: bytes } of ownArrayItems(fileEntries)) {
        if (path === DEFINITION || path === HELP) continue
        if (versioned && path.startsWith(DESCRIPTOR_DIRECTORY)) {
            const descriptor = readDescriptorFile(path, bytes, descriptorDiagnostics)
            if (descriptor) appendOwnArrayItem(carried, { path, descriptor })
            continue
        }
        if (versioned && path.startsWith(SHARED_DIRECTORY)) {
            // In v2, shared/ is reserved for declared shader includes: kept in
            // loaded.files / packageFiles(), excluded from loaded.assets.
            continue
        }
        const stage = stageOf(path)
        if (!stage) {
            MAP_SET.call(assets, path, bytes)
            continue
        }
        const { 0: language, 1: program, 2: key } = stage
        // A program name is a key of the shader map: one that reaches an
        // object prototype could write a stage into every object of the realm.
        if (arrayIncludes(RESERVED_KEYS, program)) {
            appendOwnArrayItem(diagnostics, diagnostic('reserved-name', path, `${path}: ${program} is a reserved name and cannot name a program`))
            continue
        }
        const text = decodeText(bytes)
        if (text === null) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-encoding', path, `${path} must be UTF-8`))
            continue
        }
        if (text.trim().length === 0) {
            appendOwnArrayItem(diagnostics, emptyStage(path))
            continue
        }
        const bucket = stagesOf(shaders, program) ?? (shaders[program] = {})
        bucket[key] = text
        appendOwnArrayItem(stageEntries, { stagePath: path, language, program, key, source: text, rawBytes: bytes })
    }
    if (diagnostics.length > 0) return failed(diagnostics)

    const normalized = normalizePortableDefinition(declared)
    if (normalized.diagnostics.length > 0) {
        return failed(concatOwnArrays(normalized.diagnostics, descriptorDiagnostics), normalized.profile)
    }
    if (descriptorDiagnostics.length > 0) return failed(descriptorDiagnostics, normalized.profile)
    const rawPasses = ownProp(normalized.definition, 'passes')
    const passes = Array.isArray(rawPasses) ? rawPasses : null
    const passCount = safeArrayLength(passes)
    if (passCount <= 0) {
        return failed([diagnostic('missing-field', 'passes', 'a package declares its passes; each names the program it runs')], normalized.profile)
    }

    // The declarations, against the descriptors the caller gave and those the
    // package carries, which must agree where both describe one capability.
    // A declaration with no descriptor here passes the structural check only,
    // and the result says so. A legacy package declares none, and the
    // descriptors given are still read.
    const descriptorList = []
    for (let i = 0; i < givenLength; i++) {
        appendOwnArrayItem(descriptorList, Object.hasOwn(given, i) ? given[i] : undefined)
    }
    for (const entry of ownArrayItems(carried)) appendOwnArrayItem(descriptorList, entry.descriptor)
    const pathOf = index => (index < givenLength ? `capabilityDescriptors.${index}` : carried[index - givenLength].path)
    const checked = checkCapabilityDeclarations(normalized.profile === 'v2' ? normalized.definition : null, descriptorList, pathOf)
    if (checked.diagnostics.length > 0) return failed(checked.diagnostics, normalized.profile)

    let pointAttributeLayout = null
    const declaredPointLayout = ownProp(declared, 'pointAttributeLayout')
    if (normalized.profile === 'v2' && declaredPointLayout !== undefined) {
        const normalizedLayout = normalizePointAttributeLayout(declaredPointLayout)
        if (normalizedLayout.diagnostics.length > 0) {
            return failed(normalizedLayout.diagnostics, normalized.profile)
        }
        pointAttributeLayout = normalizedLayout.layout
        if (expectedPointLayout !== null && expectedPointLayout !== undefined) {
            const compat = checkPointAttributeLayoutCompatibility(expectedPointLayout, pointAttributeLayout, {
                requireMatchingDimensions: requireMatchingPointDimensions === true,
            })
            if (!compat.ok) return failed(compat.diagnostics, normalized.profile)
        }
        const payloadDiagnostics = validatePackagePointAttributePayloads(pointAttributeLayout, assets, {
            requireAllPayloads: requirePointPayloads === true,
        })
        if (payloadDiagnostics.length > 0) return failed(payloadDiagnostics, normalized.profile)
    } else if (expectedPointLayout !== null && expectedPointLayout !== undefined) {
        return failed([
            diagnostic('missing-point-attribute-layout', 'pointAttributeLayout',
                'package does not declare a pointAttributeLayout'),
        ], normalized.profile)
    }

    // In v2, validate and expand #include "shared/..." across ALL authored stages
    // before any backend filter so unused/missing checks see every language.
    const includeDigests = {}
    if (normalized.profile === 'v2') {
        const rawDeclaredIncludes = ownProp(declared, 'includes')
        const declaredIncludes = Array.isArray(rawDeclaredIncludes) ? rawDeclaredIncludes : []
        const resolved = resolvePackageIncludes({
            stageEntries,
            declaredIncludes,
            fileMap: read.files,
        })
        if (resolved.diagnostics.length > 0) return failed(resolved.diagnostics, normalized.profile)
        for (const entry of ownArrayItems(stageEntries)) {
            const expanded = MAP_GET.call(resolved.expandedByStagePath, entry.stagePath)
            if (expanded.trim().length === 0) {
                appendOwnArrayItem(diagnostics, emptyStage(entry.stagePath))
                continue
            }
            shaders[entry.program][entry.key] = expanded
            includeDigests[entry.stagePath] = computeStageIncludeDigest({
                stagePath: entry.stagePath,
                sourceBytes: entry.rawBytes,
                reachableIncludes: MAP_GET.call(resolved.reachableByStagePath, entry.stagePath) || [],
                fileMap: read.files,
            })
        }
        if (diagnostics.length > 0) return failed(diagnostics, normalized.profile)
    }

    for (const { 0: program, 1: stages } of ownArrayItems(Object.entries(shaders))) {
        const hasGlsl = Boolean(ownProp(stages, 'glsl'))
        const hasVertex = Boolean(ownProp(stages, 'vertex'))
        const hasFragment = Boolean(ownProp(stages, 'fragment'))
        if (hasGlsl && (hasVertex || hasFragment)) {
            appendOwnArrayItem(diagnostics, diagnostic('duplicate-stage', `shaders/${program}`,
                `glsl/${program}.glsl is one fragment stage; it cannot stand beside glsl/${program}.vert or glsl/${program}.frag`))
        }
        if (hasVertex && !hasFragment) {
            appendOwnArrayItem(diagnostics, diagnostic('missing-stage', `shaders/${program}`, `glsl/${program}.vert needs glsl/${program}.frag`))
        }
    }
    const programSet = new Set()
    for (let index = 0; index < passCount; index++) {
        const pass = Object.hasOwn(passes, index) ? passes[index] : undefined
        if (!pass || typeof pass !== 'object' || Array.isArray(pass)) {
            appendOwnArrayItem(diagnostics, diagnostic('invalid-value', `passes.${index}`, `passes.${index} must be a pass object`))
            continue
        }
        const passProgram = ownProp(pass, 'program')
        if (typeof passProgram !== 'string' || passProgram.trim().length === 0) {
            appendOwnArrayItem(diagnostics, diagnostic('missing-field', `passes.${index}.program`, `passes.${index}.program must name a shader program`))
            continue
        }
        SET_ADD.call(programSet, passProgram)
    }
    const programs = []
    SET_FOR_EACH.call(programSet, program => appendOwnArrayItem(programs, program))
    for (const program of ownArrayItems(programs)) {
        if (!stagesOf(shaders, program)) {
            appendOwnArrayItem(diagnostics, diagnostic('missing-shader', `shaders/${program}`,
                `no shader file for program ${program}: add glsl/${program}.glsl (or .vert and .frag) or wgsl/${program}.wgsl`))
        }
    }
    if (diagnostics.length > 0) return failed(diagnostics, normalized.profile)

    const languages = backend ? [BACKEND_LANGUAGE[backend]] : Object.keys(STAGE_FILES)
    const covering = []
    for (const language of ownArrayItems(languages)) {
        let covered = true
        for (const program of ownArrayItems(programs)) {
            if (!complete(language, stagesOf(shaders, program))) {
                covered = false
                break
            }
        }
        if (covered) appendOwnArrayItem(covering, language)
    }
    if (covering.length === 0) {
        for (const language of ownArrayItems(languages)) {
            for (const program of ownArrayItems(programs)) {
                if (complete(language, stagesOf(shaders, program))) continue
                appendOwnArrayItem(diagnostics, backend
                    ? diagnostic('missing-backend', `shaders/${program}`, `${backend} runs ${language}, and program ${program} has no complete ${language} source`)
                    : diagnostic('incomplete-language', `shaders/${program}`, `program ${program} has no complete ${language} source, so ${language} does not cover every program`))
            }
        }
        return failed(diagnostics, normalized.profile)
    }
    // A language that covers only some programs runs nowhere: name each gap,
    // as registerPortableEffect refuses such a package.
    for (const language of ownArrayItems(Object.keys(STAGE_FILES))) {
        if (arrayIncludes(covering, language)) continue
        let present = false
        for (const program of ownArrayItems(programs)) {
            const stages = stagesOf(shaders, program)
            present = language === 'glsl'
                ? Boolean(ownProp(stages, 'glsl') || ownProp(stages, 'vertex') || ownProp(stages, 'fragment'))
                : Boolean(ownProp(stages, 'wgsl'))
            if (present) break
        }
        if (!present) continue
        for (const program of ownArrayItems(programs)) {
            if (complete(language, stagesOf(shaders, program))) continue
            appendOwnArrayItem(diagnostics, diagnostic('incomplete-language', `shaders/${program}`,
                `the package gives ${language} for some programs but not for ${program}; give it for every program or for none`))
        }
    }
    if (diagnostics.length > 0) return failed(diagnostics, normalized.profile)

    return {
        profile: normalized.profile, definition: declared, shaders, assets, help, files: read.files,
        capabilities: { complete: checked.complete, unresolved: checked.unresolved },
        capabilityDescriptors: checked.descriptors,
        pointAttributeLayout,
        includeDigests,
        diagnostics: [],
    }
}

// A descriptor file: JSON, a valid descriptor, and named by its own ID and version.
function readDescriptorFile(path, bytes, diagnostics) {
    const named = DESCRIPTOR_FILE.exec(path)
    if (!named) {
        appendOwnArrayItem(diagnostics, diagnostic('invalid-descriptor', path, `${path}: a capability descriptor file is capabilities/<owner>/<name>/v<version>.json`))
        return null
    }
    const text = decodeText(bytes)
    let raw
    try {
        raw = text === null ? undefined : JSON.parse(text)
    } catch (error) {
        appendOwnArrayItem(diagnostics, diagnostic('invalid-json', path, `${path} is not JSON: ${error.message}`))
        return null
    }
    if (raw === undefined) {
        appendOwnArrayItem(diagnostics, diagnostic('invalid-encoding', path, `${path} must be UTF-8`))
        return null
    }
    const result = normalizeCapabilityDescriptor(raw)
    for (const entry of ownArrayItems(result.diagnostics)) appendOwnArrayItem(diagnostics, { ...entry, path: entry.path ? `${path}#${entry.path}` : path })
    if (!result.descriptor) return null
    const { 1: owner, 2: name, 3: version } = named
    if (result.descriptor.id !== `${owner}/${name}` || result.descriptor.version !== Number(version)) {
        appendOwnArrayItem(diagnostics, diagnostic('invalid-descriptor', path,
            `${path} describes ${result.descriptor.id} version ${result.descriptor.version}; its file is capabilities/${result.descriptor.id}/v${result.descriptor.version}.json`))
        return null
    }
    return result.descriptor
}

/**
 * The files of a loaded package, in its normal paths, as copies of the bytes it
 * was loaded from.
 * @param {{files: Map<string, Uint8Array>}} loaded - A result of loadPortablePackage()
 * @returns {Map<string, Uint8Array>}
 */
export function packageFiles(loaded) {
    const files = ownProp(loaded, 'files')
    const entries = readMapEntries(files)
    if (!entries) throw new TypeError('packageFiles takes a loaded package')
    const out = new Map()
    for (const { 0: path, 1: bytes } of ownArrayItems(entries)) {
        const slice = readUint8ArraySlice(bytes)
        if (typeof path !== 'string' || !slice) {
            throw new TypeError('packageFiles expects a Map of string paths to Uint8Array bytes')
        }
        MAP_SET.call(out, path, new Uint8Array(new Uint8Array(slice.buffer, slice.byteOffset, slice.byteLength)))
    }
    return out
}

// ZIP reading (APPNOTE.TXT): the end of central directory record, the central
// directory, then each local header and its data.
const EOCD = 0x06054b50
const ZIP64_LOCATOR = 0x07064b50
const CENTRAL = 0x02014b50
const LOCAL = 0x04034b50
const STORED = 0
const DEFLATED = 8
const S_IFMT = 0o170000
const S_IFLNK = 0o120000

export function isZipLink(madeBy, external) {
    return (madeBy === 3 || madeBy === 19) && (external >>> 16 & S_IFMT) === S_IFLNK
}

export function overlappingZipEntry(records) {
    // No two entries share bytes: shared data would let a small archive give
    // many large files. Sorted by offset, each entry must end before the next begins.
    let entries
    if (Array.isArray(records)) {
        entries = records
    } else if (isNativeSet(records)) {
        entries = []
        SET_FOR_EACH.call(records, entry => appendOwnArrayItem(entries, entry))
    } else if (isNativeMap(records)) {
        entries = []
        MAP_FOR_EACH.call(records, (value, key) => appendOwnArrayItem(entries, [key, value]))
    } else {
        entries = []
        for (const entry of records) appendOwnArrayItem(entries, entry)
    }
    const offsets = []
    const count = safeArrayLength(entries)
    if (count < 0) throw new TypeError('Expected an array of archive entries')
    for (let i = 0; i < count; i++) {
        const entry = Object.hasOwn(entries, i) ? entries[i] : null
        const localOffset = ownProp(entry, 'localOffset')
        const start = ownProp(entry, 'start')
        const compressedSize = ownProp(entry, 'compressedSize')
        if (localOffset === undefined || start === undefined || compressedSize === undefined) {
            throw new TypeError('Archive entries require their own offsets and compressed size')
        }
        appendOwnArrayItem(offsets, { entry, localOffset, end: start + compressedSize })
    }
    const byOffset = sortOwnArray(offsets, (a, b) => a.localOffset - b.localOffset)
    for (let index = 1; index < byOffset.length; index++) {
        const previous = byOffset[index - 1]
        if (byOffset[index].localOffset < previous.end) {
            const name = ownProp(byOffset[index].entry, 'name')
            return { name, message: `${name} shares archive bytes with ${ownProp(previous.entry, 'name')}` }
        }
    }
    return null
}

let crcTable = null
function crc32(bytes) {
    if (!crcTable) {
        crcTable = new Uint32Array(256)
        for (let n = 0; n < 256; n++) {
            let c = n
            for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
            crcTable[n] = c >>> 0
        }
    }
    let crc = 0xffffffff
    for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8)
    return (crc ^ 0xffffffff) >>> 0
}

// Deflate's largest expansion: a run of one repeated byte inflates to at most
// 1032 bytes for each compressed byte (zlib's technical details). A declared
// size beyond that cannot come from the stored data.
const DEFLATE_MAX_RATIO = 1032
const MAX_ZIP_ENTRIES = 4096
const MAX_UNCOMPRESSED_BYTES = 64 * 1024 * 1024

function archiveLimit(options, key, maximum) {
    const value = ownProp(options, key)
    if (value === undefined) return maximum
    return Number.isSafeInteger(value) && value >= 0 ? Math.min(value, maximum) : null
}

export function archiveLimits(options, entries) {
    if (!Number.isSafeInteger(entries) || entries < 0) return { error: 'archive entry count must be a non-negative safe integer' }
    const maxEntries = archiveLimit(options, 'maxEntries', MAX_ZIP_ENTRIES)
    const maxBytes = archiveLimit(options, 'maxUncompressedBytes', MAX_UNCOMPRESSED_BYTES)
    if (maxEntries === null || maxBytes === null) return { error: 'archive limits must be non-negative safe integers' }
    if (entries > maxEntries) return { error: `archive exceeds the entry limit of ${maxEntries}` }
    return { maxBytes }
}

// Inflate raw deflate data, reading no more than `size` bytes of output. A
// damaged stream gives null, as a wrong size does. The output grows as the
// stream yields data, so a declared size alone allocates nothing.
async function inflate(data, size) {
    const chunks = []
    let length = 0
    try {
        const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader()
        for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            if (length + value.length > size) {
                await reader.cancel()
                return null
            }
            appendOwnArrayItem(chunks, value)
            length += value.length
        }
    } catch {
        return null
    }
    if (length !== size) return null
    const out = new Uint8Array(size)
    let at = 0
    for (const chunk of ownArrayItems(chunks)) {
        out.set(chunk, at)
        at += chunk.length
    }
    return out
}

/**
 * Read the files of a ZIP archive into a file map. Stored and deflated entries
 * are read; each entry's size and CRC-32 must match its record, and its local
 * header must name the same file with the same method. An encrypted, ZIP64,
 * multi-disk or link entry, another compression method, a damaged record or
 * stream, two entries that share archive bytes, a size larger than deflate can
 * produce from the entry's bytes, a name that is not UTF-8 or not a relative
 * path inside the package, and two names for one file are refused. So the
 * files read are at most 1032 times the size of the archive, deflate's largest
 * expansion. Directory entries carry no file and are skipped, as are an
 * archiver's .DS_Store and __MACOSX entries. Zero bytes after the end record,
 * which some archivers add as padding, are allowed.
 * @param {Uint8Array|ArrayBuffer} bytes
 * @param {{maxEntries?: number, maxUncompressedBytes?: number}} [options] Hosts can lower either archive limit.
 * @returns {Promise<{files: Map<string, Uint8Array>|null, diagnostics: Array}>}
 */
export async function fileMapFromZip(bytes, options = {}) {
    let data = null
    const slice = readUint8ArraySlice(bytes)
    if (slice) {
        data = new Uint8Array(slice.buffer, slice.byteOffset, slice.byteLength)
    } else if (isArrayBuffer(bytes) && !isBufferDetached(bytes)) {
        data = new Uint8Array(bytes)
    }
    const refuse = (code, path, message) => ({ files: null, diagnostics: [diagnostic(code, path, message)] })
    if (!data) return refuse('not-an-archive', '', 'a ZIP archive is bytes (a Uint8Array or an ArrayBuffer)')
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
    const u16 = offset => view.getUint16(offset, true)
    const u32 = offset => view.getUint32(offset, true)

    // The end record is the last record of the archive: after it and its
    // comment come only zero bytes, if anything.
    let end = data.length
    while (end > 0 && data[end - 1] === 0) end--
    let eocd = -1
    for (let offset = data.length - 22; offset >= 0 && offset >= end - 22 - 0xffff; offset--) {
        if (u32(offset) !== EOCD) continue
        const recordEnd = offset + 22 + u16(offset + 20)
        if (recordEnd <= data.length && recordEnd >= end) {
            eocd = offset
            break
        }
    }
    if (eocd < 0) return refuse('damaged-archive', '', 'the archive has no end of central directory record')
    if (eocd >= 20 && u32(eocd - 20) === ZIP64_LOCATOR) return refuse('unsupported-archive', '', 'ZIP64 archives are not read')
    const disk = u16(eocd + 4)
    const centralDisk = u16(eocd + 6)
    const diskEntries = u16(eocd + 8)
    const entries = u16(eocd + 10)
    const centralSize = u32(eocd + 12)
    const centralOffset = u32(eocd + 16)
    if (entries === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
        return refuse('unsupported-archive', '', 'ZIP64 archives are not read')
    }
    if (disk !== 0 || centralDisk !== 0 || diskEntries !== entries) {
        return refuse('unsupported-archive', '', 'multi-disk archives are not read')
    }
    const { maxBytes, error } = archiveLimits(options, entries)
    if (error) return refuse('damaged-archive', '', error)
    const tooLarge = name => refuse('damaged-archive', name, `archive exceeds the uncompressed size limit of ${maxBytes} bytes`)
    const centralEnd = centralOffset + centralSize
    if (centralEnd > eocd) return refuse('damaged-archive', '', 'the central directory lies outside the archive')

    // First every record is read and checked, then the data, so that no data
    // is inflated from an archive that a later record refuses.
    const names = new TextDecoder('utf-8', { fatal: true })
    const records = []
    let declaredBytes = 0
    let offset = centralOffset
    for (let index = 0; index < entries; index++) {
        if (offset + 46 > centralEnd || u32(offset) !== CENTRAL) return refuse('damaged-archive', '', `central directory entry ${index} is damaged`)
        const madeBy = u16(offset + 4) >> 8
        const flags = u16(offset + 8)
        const method = u16(offset + 10)
        const crc = u32(offset + 16)
        const compressedSize = u32(offset + 20)
        const size = u32(offset + 24)
        const nameLength = u16(offset + 28)
        const extraLength = u16(offset + 30)
        const commentLength = u16(offset + 32)
        const startDisk = u16(offset + 34)
        const external = u32(offset + 38)
        const localOffset = u32(offset + 42)
        const nextOffset = offset + 46 + nameLength + extraLength + commentLength
        if (nextOffset > centralEnd) return refuse('damaged-archive', '', `central directory entry ${index} extends past the central directory`)
        const centralName = data.subarray(offset + 46, offset + 46 + nameLength)
        let name
        try {
            name = names.decode(centralName)
        } catch {
            return refuse('invalid-path', `entry ${index}`, `the name of entry ${index} is not UTF-8`)
        }
        offset = nextOffset
        if (startDisk === 0xffff || compressedSize === 0xffffffff || size === 0xffffffff || localOffset === 0xffffffff) {
            return refuse('unsupported-archive', name, 'ZIP64 archives are not read')
        }
        if (startDisk !== 0) return refuse('unsupported-archive', name, 'multi-disk archives are not read')
        if (flags & 0x1) return refuse('encrypted-entry', name, `${name} is encrypted`)
        if (isZipLink(madeBy, external)) return refuse('link-entry', name, `${name} is a link, not a file`)
        if (name.endsWith('/')) continue
        declaredBytes += size
        if (declaredBytes > maxBytes) return tooLarge(name)
        if (method !== STORED && method !== DEFLATED) return refuse('unsupported-compression', name, `${name} uses compression method ${method}; only stored and deflated entries are read`)
        if (localOffset + 30 > centralOffset || u32(localOffset) !== LOCAL) return refuse('damaged-archive', name, `the local header of ${name} is damaged`)
        // The local header must name the same file with the same method, so
        // that a streaming reader of the archive sees the files this one does.
        const localNameLength = u16(localOffset + 26)
        const localName = data.subarray(localOffset + 30, localOffset + 30 + localNameLength)
        let nameMismatch = localName.length !== centralName.length
        if (!nameMismatch) {
            for (let at = 0; at < localName.length; at++) {
                if (localName[at] !== centralName[at]) {
                    nameMismatch = true
                    break
                }
            }
        }
        if (u16(localOffset + 8) !== method || nameMismatch) {
            return refuse('damaged-archive', name, `the local header of ${name} names another file or method than its central record`)
        }
        const start = localOffset + 30 + localNameLength + u16(localOffset + 28)
        if (start + compressedSize > centralOffset) return refuse('damaged-archive', name, `the data of ${name} lies outside the archive`)
        if (method === DEFLATED && size > compressedSize * DEFLATE_MAX_RATIO) {
            return refuse('damaged-archive', name, `${name} declares more data than its compressed bytes can hold`)
        }
        appendOwnArrayItem(records, { name, method, crc, compressedSize, size, localOffset, start })
    }
    if (offset !== centralEnd) return refuse('damaged-archive', '', 'the central directory size does not match its entries')
    const overlap = overlappingZipEntry(records)
    if (overlap) return refuse('damaged-archive', overlap.name, overlap.message)

    const files = new Map()
    let extractedBytes = 0
    for (const { name, method, crc, compressedSize, size, start } of ownArrayItems(records)) {
        const raw = data.subarray(start, start + compressedSize)
        const content = method === STORED ? (compressedSize === size ? new Uint8Array(raw) : null) : await inflate(raw, size)
        if (!content || crc32(content) !== crc) return refuse('damaged-archive', name, `${name} does not match its recorded size and CRC-32`)
        extractedBytes += content.byteLength
        if (extractedBytes > maxBytes) return tooLarge(name)
        if (MAP_HAS.call(files, name)) return refuse('duplicate-path', name, `the archive holds ${name} twice`)
        MAP_SET.call(files, name, content)
    }
    // These bytes were just read from the archive, so nothing else holds them.
    return readFileMap(files, { copy: false })
}
