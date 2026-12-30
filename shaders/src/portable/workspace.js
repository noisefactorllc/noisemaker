// Versioned workspace and composition package envelope (versions 1 and 2).
// Relocated from shaders/portable/workspace.mjs (originating in
// https://github.com/noisefactorllc/portable at
// 6f211e44a0f2eb4baff1b9ae68893fa3b3554085), MIT License,
// Copyright (c) 2026 Noise Factor.
//
// A valid envelope does not prove that a composition compiles or renders on a
// host engine; call validateComposition or checkComposition for those checks.

import { compareUtf8Bytes, sha256Hex, SHARED_DIRECTORY } from './includes.js'
import {
    archiveLimits, fileMapFromZip, foldCase, isZipLink, loadPortablePackage,
    normalizePackagePath, overlappingZipEntry, packageFiles,
} from './package.js'

const FORMAT = 'noisefactor-workspace'
const MANIFEST = 'workspace.json'
const EFFECT_MANIFEST = 'definition.json'
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/
const SHA256_HEX = /^[0-9a-f]{64}$/
const SEMVER_PART = '(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)'
const SEMVER = new RegExp(`^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-(${SEMVER_PART}(?:\\.${SEMVER_PART})*))?$`)
const ENCODER = new TextEncoder()
const BOM_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

const V1_WORKSPACE_FIELDS = ['format', 'version', 'id', 'revision', 'effects', 'assets', 'composition']
const V2_WORKSPACE_FIELDS = ['format', 'version', 'id', 'revision', 'engine', 'effects', 'assets', 'composition']
const V2_ENGINE_FIELDS = ['noisemaker']
const V1_COMPOSITION_FIELDS = ['dsl', 'effectIds']
const V2_COMPOSITION_REQUIRED_FIELDS = ['dsl', 'effectIds']
const V2_COMPOSITION_ALLOWED_FIELDS = ['dsl', 'effectIds', 'media']
const V2_MEDIA_FIELDS = ['id', 'asset']
const V1_MANIFEST_FILE_FIELDS = ['encoding']
const V2_MANIFEST_FILE_FIELDS = ['encoding', 'length', 'sha256']

const isRecord = value => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const ownProp = (obj, key) => (isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined)
const TYPED_ARRAY_PROTO = Object.getPrototypeOf(Uint8Array.prototype)
const TYPED_ARRAY_TAG = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, Symbol.toStringTag)?.get
const TYPED_ARRAY_BUFFER = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'buffer')?.get
const TYPED_ARRAY_BYTE_OFFSET = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'byteOffset')?.get
const TYPED_ARRAY_BYTE_LENGTH = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'byteLength')?.get
const TYPED_ARRAY_AT = TYPED_ARRAY_PROTO.at
const DATAVIEW_BUFFER = Object.getOwnPropertyDescriptor(DataView.prototype, 'buffer')?.get
const DATAVIEW_BYTE_OFFSET = Object.getOwnPropertyDescriptor(DataView.prototype, 'byteOffset')?.get
const DATAVIEW_BYTE_LENGTH = Object.getOwnPropertyDescriptor(DataView.prototype, 'byteLength')?.get
const ARRAY_BUFFER_BYTE_LENGTH = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength')?.get
const ARRAY_BUFFER_DETACHED = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'detached')?.get
const SHARED_ARRAY_BUFFER_BYTE_LENGTH = typeof SharedArrayBuffer === 'function'
    ? Object.getOwnPropertyDescriptor(SharedArrayBuffer.prototype, 'byteLength')?.get
    : undefined

function isCrossRealmObjectPrototype(proto) {
    if (proto === null || Object.getPrototypeOf(proto) !== null) return false
    const ctorDesc = Object.getOwnPropertyDescriptor(proto, 'constructor')
    return Boolean(
        ctorDesc &&
        Object.hasOwn(ctorDesc, 'value') &&
        typeof ctorDesc.value === 'function' &&
        ctorDesc.value.prototype === proto
    )
}

function isPlainObject(value) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
    const proto = Object.getPrototypeOf(value)
    return proto === Object.prototype || proto === null || isCrossRealmObjectPrototype(proto)
}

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

function isSharedBuffer(buffer) {
    if (buffer === null || typeof buffer !== 'object') return false
    if (typeof SharedArrayBuffer === 'function' && buffer instanceof SharedArrayBuffer) return true
    if (!SHARED_ARRAY_BUFFER_BYTE_LENGTH) return false
    try {
        SHARED_ARRAY_BUFFER_BYTE_LENGTH.call(buffer)
        return true
    } catch {
        return false
    }
}

function inspectUint8Array(value) {
    if (value === null || typeof value !== 'object' || !TYPED_ARRAY_TAG || !TYPED_ARRAY_AT) return { match: false }
    let tag
    try {
        tag = TYPED_ARRAY_TAG.call(value)
    } catch {
        return { match: false }
    }
    if (tag !== 'Uint8Array') return { match: false }
    try {
        TYPED_ARRAY_AT.call(value, 0)
        const buffer = TYPED_ARRAY_BUFFER.call(value)
        if (isBufferDetached(buffer)) return { match: true, detached: true }
        return {
            match: true,
            detached: false,
            buffer,
            byteOffset: TYPED_ARRAY_BYTE_OFFSET.call(value),
            byteLength: TYPED_ARRAY_BYTE_LENGTH.call(value),
        }
    } catch {
        return { match: true, detached: true }
    }
}

function inspectArrayBufferView(value) {
    if (!ArrayBuffer.isView(value)) return { match: false }
    if (TYPED_ARRAY_TAG && TYPED_ARRAY_AT) {
        let isTyped = false
        try {
            isTyped = typeof TYPED_ARRAY_TAG.call(value) === 'string'
        } catch {
            isTyped = false
        }
        if (isTyped) {
            try {
                TYPED_ARRAY_AT.call(value, 0)
                const buffer = TYPED_ARRAY_BUFFER.call(value)
                if (isBufferDetached(buffer)) return { match: true, detached: true }
                return {
                    match: true,
                    detached: false,
                    buffer,
                    byteOffset: TYPED_ARRAY_BYTE_OFFSET.call(value),
                    byteLength: TYPED_ARRAY_BYTE_LENGTH.call(value),
                }
            } catch {
                return { match: true, detached: true }
            }
        }
    }
    try {
        const buffer = DATAVIEW_BUFFER.call(value)
        if (isBufferDetached(buffer)) return { match: true, detached: true }
        return {
            match: true,
            detached: false,
            buffer,
            byteOffset: DATAVIEW_BYTE_OFFSET.call(value),
            byteLength: DATAVIEW_BYTE_LENGTH.call(value),
        }
    } catch {
        return { match: true, detached: true }
    }
}

function hostUint8View(value) {
    const inspected = inspectUint8Array(value)
    if (!inspected.match || inspected.detached) return null
    return new Uint8Array(inspected.buffer, inspected.byteOffset, inspected.byteLength)
}

function fail(condition, message, code) {
    if (!condition) {
        const error = new TypeError(message)
        if (code) error.code = code
        throw error
    }
}

function record(value, label) {
    fail(isPlainObject(value), `${label} must be an object`)
}

function shape(value, fields, label) {
    shapeWithOptional(value, fields, fields, label)
}

function shapeWithOptional(value, required, allowed, label) {
    record(value, label)
    const keys = Object.keys(value)
    fail(keys.every(key => allowed.includes(key)), `${label} has an unsupported field`)
    fail(required.every(key => keys.includes(key)), `${label} is missing a required field`)
}

function validId(value, label) {
    fail(typeof value === 'string' && ID.test(value), `${label} must be a stable identifier`)
}

function formatLabel(value) {
    if (typeof value === 'string') return value
    if (typeof value === 'symbol') return value.toString()
    try {
        return String(value)
    } catch {
        try {
            return Object.prototype.toString.call(value)
        } catch {
            return '[unformattable value]'
        }
    }
}

function copyBytes(bytes) {
    const view = hostUint8View(bytes) ?? bytes
    const copy = new Uint8Array(view.byteLength)
    copy.set(view)
    return copy
}

function utf8(text) {
    return ENCODER.encode(text)
}

function decodeUtf8PreserveBom(bytes) {
    return BOM_DECODER.decode(bytes)
}

function stripLeadingBom(text) {
    return typeof text === 'string' && text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

function defineOwn(target, key, value) {
    Object.defineProperty(target, key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
    })
}

function toInputBytes(packed, label = 'packed workspace') {
    let bytes
    if (isArrayBuffer(packed)) {
        fail(!isBufferDetached(packed), `${label} buffer is detached`)
        bytes = new Uint8Array(packed)
    } else {
        const view = inspectArrayBufferView(packed)
        if (!view.match) {
            throw new TypeError(`${label} must be binary data`)
        }
        fail(!view.detached, `${label} buffer is detached`)
        bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength)
    }
    return isSharedBuffer(bytes.buffer) ? copyBytes(bytes) : bytes
}

function parseSemver(version) {
    if (typeof version !== 'string') return null
    const match = SEMVER.exec(version)
    if (!match) return null
    return {
        major: match[1],
        minor: match[2],
        patch: match[3],
        prerelease: match[4] ? match[4].split('.') : null,
    }
}

// Numeric identifiers have no leading zeros. Compare their decimal
// digits directly so a long version never rounds or overflows.
function compareDigits(a, b) {
    return a.length - b.length || (a === b ? 0 : a < b ? -1 : 1)
}

function compareSemverCore(a, b) {
    if (a.major !== b.major) return compareDigits(a.major, b.major)
    if (a.minor !== b.minor) return compareDigits(a.minor, b.minor)
    if (a.patch !== b.patch) return compareDigits(a.patch, b.patch)
    if (!a.prerelease && !b.prerelease) return 0
    if (!a.prerelease) return 1
    if (!b.prerelease) return -1
    const len = Math.max(a.prerelease.length, b.prerelease.length)
    for (let i = 0; i < len; i++) {
        if (i >= a.prerelease.length) return -1
        if (i >= b.prerelease.length) return 1
        const pa = a.prerelease[i]
        const pb = b.prerelease[i]
        if (pa === pb) continue
        const na = /^\d+$/.test(pa)
        const nb = /^\d+$/.test(pb)
        if (na && nb) return compareDigits(pa, pb)
        if (na) return -1
        if (nb) return 1
        return pa < pb ? -1 : 1
    }
    return 0
}

/**
 * Compare a host release version against a workspace engine pin.
 * Returns `{ ok: true }` when same major version and host >= pin.
 */
export function compareEngineVersion(hostVersion, pinVersion) {
    const pin = parseSemver(pinVersion)
    if (!pin) return { ok: false, reason: `invalid engine pin version: ${formatLabel(pinVersion)}` }
    const host = parseSemver(hostVersion)
    if (!host) return { ok: false, reason: `invalid host engine version: ${formatLabel(hostVersion)}` }
    if (host.major !== pin.major) {
        return { ok: false, reason: `host engine ${hostVersion} has incompatible major version for pin ${pinVersion}` }
    }
    if (compareSemverCore(host, pin) < 0) {
        return { ok: false, reason: `host engine ${hostVersion} is older than required pin ${pinVersion}` }
    }
    return { ok: true }
}

function validateEngine(engine, label = 'workspace.engine') {
    shape(engine, V2_ENGINE_FIELDS, label)
    const noisemaker = ownProp(engine, 'noisemaker')
    fail(parseSemver(noisemaker) !== null,
        `${label}.noisemaker must be a release version MAJOR.MINOR.PATCH[-prerelease]`)
    return noisemaker
}

function safeFilePath(path, label) {
    const normalized = normalizePackagePath(path)
    fail(normalized !== null && normalized === path
        && path.split('/').every(part => !['__proto__', 'prototype', 'constructor'].includes(part)),
    `${label} has an unsafe path`)
    return normalized
}

function fileMap(files, label, snapshot = false) {
    record(files, label)
    const checked = snapshot ? {} : files
    const seen = new Set()
    for (const [path, file] of Object.entries(files)) {
        const folded = foldCase(safeFilePath(path, label))
        fail(!seen.has(folded), `${label} has a duplicate path: ${path}`)
        seen.add(folded)
        shape(file, ['encoding', 'data'], `${label}/${path}`)
        // Binary files, images included, stay raw bytes.
        const encoding = ownProp(file, 'encoding')
        fail(encoding === 'utf8' || encoding === 'binary', `${label}/${path} encoding must be utf8 or binary`)
        const data = ownProp(file, 'data')
        if (encoding === 'utf8') {
            fail(typeof data === 'string', `${label}/${path} data must be a string`)
        } else {
            const inspected = inspectUint8Array(data)
            fail(inspected.match, `${label}/${path} data must be a Uint8Array`)
            fail(!inspected.detached, `${label}/${path} data buffer is detached`)
        }
        if (snapshot) defineOwn(checked, path, { encoding, data })
    }
    return checked
}

function rawFileBytes(file) {
    if (file.encoding === 'utf8') return utf8(file.data)
    const view = hostUint8View(file.data)
    fail(view !== null, 'binary file data buffer is detached')
    return isSharedBuffer(view.buffer) ? copyBytes(view) : view
}

function stripFileMapDataV1(fileMapValue) {
    const stripped = {}
    for (const [path, file] of Object.entries(fileMapValue)) {
        defineOwn(stripped, path, { encoding: file.encoding })
    }
    return stripped
}

function canonicalFileMapManifestV2(fileMapValue) {
    const stripped = {}
    const sortedPaths = Object.keys(fileMapValue).sort(compareUtf8Bytes)
    for (const path of sortedPaths) {
        const file = fileMapValue[path]
        const raw = rawFileBytes(file)
        defineOwn(stripped, path, {
            encoding: file.encoding,
            length: raw.byteLength,
            sha256: sha256Hex([raw]),
        })
    }
    return stripped
}

function pickInOrder(source, mapped) {
    const out = {}
    for (const key of Object.keys(source)) {
        defineOwn(out, key, mapped[key])
    }
    return out
}

function cloneFileMap(fileMapValue) {
    const cloned = {}
    for (const [path, file] of Object.entries(fileMapValue)) {
        defineOwn(cloned, path, {
            encoding: file.encoding,
            data: file.encoding === 'binary' ? copyBytes(file.data) : file.data,
        })
    }
    return cloned
}

function cloneWorkspace(workspace, effects) {
    const base = {
        format: workspace.format,
        version: workspace.version,
        id: workspace.id,
        revision: workspace.revision,
    }
    if (workspace.version === 2) {
        base.engine = { noisemaker: workspace.engine.noisemaker }
    }
    base.effects = effects.map(effect => ({
        id: effect.id,
        files: cloneFileMap(effect.files),
    }))
    base.assets = cloneFileMap(workspace.assets)
    base.composition = {
        dsl: workspace.composition.dsl,
        effectIds: [...workspace.composition.effectIds],
    }
    if (workspace.version === 2 && Object.hasOwn(workspace.composition, 'media')) {
        base.composition.media = workspace.composition.media.map(entry => ({
            id: entry.id,
            asset: entry.asset,
        }))
    }
    return base
}

/**
 * Turn a workspace effect entry (or its `files` record) into the Map shape
 * accepted by `loadPortablePackage`. Preserves leading UTF-8 BOM bytes.
 */
export function effectFileMap(effect) {
    // In a bare file map, "files" can itself be a file with an encoding.
    const nested = ownProp(effect, 'files')
    const filesObj = isRecord(nested) && !Object.hasOwn(effect, 'encoding') && typeof ownProp(nested, 'encoding') !== 'string'
        ? nested
        : effect
    const checked = fileMap(filesObj, 'effect', true)
    const out = new Map()
    for (const [path, file] of Object.entries(checked)) {
        if (file.encoding === 'utf8') {
            out.set(path, file.data)
        } else {
            out.set(path, copyBytes(file.data))
        }
    }
    return out
}

function functionNameV1(files) {
    const file = Object.hasOwn(files, EFFECT_MANIFEST) ? files[EFFECT_MANIFEST] : undefined
    fail(file?.encoding === 'utf8', 'definition.json must be a UTF-8 file')
    let definition
    try { definition = JSON.parse(stripLeadingBom(file.data)) } catch {
        throw new TypeError('definition.json must contain valid JSON')
    }
    record(definition, 'definition.json')
    const func = ownProp(definition, 'func') ?? ownProp(definition, 'name')
    fail(typeof func === 'string' && IDENTIFIER.test(func), 'definition.json needs a valid function identity')
    const namespace = ownProp(definition, 'namespace')
    fail(namespace === undefined || namespace === 'user', 'portable effects register in the user namespace')
    fail(Object.entries(files).some(([path, entry]) =>
        /^(glsl\/.+\.glsl|wgsl\/.+\.wgsl)$/.test(path) && entry.encoding === 'utf8' && entry.data.trim()),
    'effect needs at least one nonempty UTF-8 shader file')
    return func
}

function functionNameV2(files, label) {
    const loaded = loadPortablePackage(effectFileMap({ files }))
    if (loaded.diagnostics.length > 0) {
        const first = loaded.diagnostics[0]
        const error = new TypeError(`${label}: ${first.message}`)
        error.diagnostics = loaded.diagnostics.map(d => ({
            code: d.code,
            path: d.path ? `${label}/${d.path}` : label,
            message: d.message,
        }))
        throw error
    }
    const func = ownProp(loaded.definition, 'func') ?? ownProp(loaded.definition, 'name')
    fail(typeof func === 'string' && IDENTIFIER.test(func), 'definition.json needs a valid function identity')
    const namespace = ownProp(loaded.definition, 'namespace')
    fail(namespace === undefined || namespace === 'user', 'portable effects register in the user namespace')
    return func
}

function validateMedia(media, assets) {
    fail(Array.isArray(media), 'composition.media must be an array')
    const seenIds = new Set()
    const count = media.length
    for (let i = 0; i < count; i++) {
        fail(Object.hasOwn(media, i), 'composition.media entry must be an object')
        const entry = media[i]
        shape(entry, V2_MEDIA_FIELDS, `composition.media[${i}]`)
        const id = ownProp(entry, 'id')
        fail(typeof id === 'string' && id.trim().length > 0 && !id.includes('\0'),
            `composition.media[${i}].id must be a nonempty string`)
        fail(!seenIds.has(id), `duplicate composition.media id: ${id}`)
        seenIds.add(id)
        const asset = ownProp(entry, 'asset')
        fail(typeof asset === 'string' && Object.hasOwn(assets, asset),
            `composition.media[${i}].asset references missing asset: ${formatLabel(asset)}`)
        fail(assets[asset].encoding === 'binary',
            `composition.media[${i}].asset must reference a binary asset: ${asset}`)
    }
}

function validate(workspace, checkedEffects = null) {
    record(workspace, 'workspace')
    const version = ownProp(workspace, 'version')
    fail(ownProp(workspace, 'format') === FORMAT && (version === 1 || version === 2),
        'unsupported workspace format or version')
    if (version === 1) {
        shape(workspace, V1_WORKSPACE_FIELDS, 'workspace')
    } else {
        shape(workspace, V2_WORKSPACE_FIELDS, 'workspace')
        validateEngine(workspace.engine, 'workspace.engine')
    }
    validId(workspace.id, 'workspace.id')
    fail(Number.isSafeInteger(workspace.revision) && workspace.revision >= 0,
        'workspace.revision must be a nonnegative safe integer')
    const effects = workspace.effects
    fail(Array.isArray(effects), 'workspace.effects must be an array')
    const ids = new Set()
    const functions = new Set()
    const effectCount = effects.length
    for (let i = 0; i < effectCount; i++) {
        fail(Object.hasOwn(effects, i), 'effect must be an object')
        const effect = effects[i]
        shape(effect, ['id', 'files'], 'effect')
        const effectId = ownProp(effect, 'id')
        const effectFiles = ownProp(effect, 'files')
        validId(effectId, 'effect.id')
        fail(!ids.has(effectId), 'duplicate effect.id')
        ids.add(effectId)
        const files = fileMap(effectFiles, `effect ${effectId}`, checkedEffects !== null)
        const func = version === 1
            ? functionNameV1(files)
            : functionNameV2(files, `effects/${effectId}`)
        fail(!functions.has(func), 'duplicate effect function identity')
        functions.add(func)
        if (checkedEffects) checkedEffects.push({ id: effectId, files, func })
    }
    fileMap(workspace.assets, 'assets')
    if (version === 1) {
        shape(workspace.composition, V1_COMPOSITION_FIELDS, 'composition')
    } else {
        shapeWithOptional(workspace.composition, V2_COMPOSITION_REQUIRED_FIELDS, V2_COMPOSITION_ALLOWED_FIELDS, 'composition')
        if (Object.hasOwn(workspace.composition, 'media')) {
            validateMedia(workspace.composition.media, workspace.assets)
        }
    }
    fail(typeof workspace.composition.dsl === 'string' && workspace.composition.dsl.trim(),
        'composition.dsl must be nonempty')
    const dependencies = workspace.composition.effectIds
    fail(Array.isArray(dependencies), 'composition.effectIds must reference unique existing effects')
    const depCount = dependencies.length
    const seenDeps = new Set()
    for (let i = 0; i < depCount; i++) {
        fail(Object.hasOwn(dependencies, i), 'composition.effectIds must reference unique existing effects')
        const dep = dependencies[i]
        fail(ids.has(dep) && !seenDeps.has(dep), 'composition.effectIds must reference unique existing effects')
        seenDeps.add(dep)
    }
    return workspace
}

export function parseWorkspace(json) {
    fail(typeof json === 'string', 'workspace input must be JSON text')
    return validate(JSON.parse(json))
}

function* workspaceEntries(workspace) {
    for (const effect of workspace.effects) {
        const keys = workspace.version === 2
            ? Object.keys(effect.files).sort(compareUtf8Bytes)
            : Object.keys(effect.files)
        for (const path of keys) yield [`effects/${effect.id}/${path}`, effect.files[path]]
    }
    const assetKeys = workspace.version === 2
        ? Object.keys(workspace.assets).sort(compareUtf8Bytes)
        : Object.keys(workspace.assets)
    for (const path of assetKeys) yield [`assets/${path}`, workspace.assets[path]]
}

function buildManifest(workspace) {
    if (workspace.version === 1) {
        return pickInOrder(workspace, {
            format: workspace.format,
            version: workspace.version,
            id: workspace.id,
            revision: workspace.revision,
            effects: workspace.effects.map(effect => pickInOrder(effect, {
                id: effect.id,
                files: stripFileMapDataV1(effect.files),
            })),
            assets: stripFileMapDataV1(workspace.assets),
            composition: pickInOrder(workspace.composition, {
                dsl: workspace.composition.dsl,
                effectIds: [...workspace.composition.effectIds],
            }),
        })
    }
    const composition = {
        dsl: workspace.composition.dsl,
        effectIds: [...workspace.composition.effectIds],
    }
    if (Object.hasOwn(workspace.composition, 'media')) {
        composition.media = workspace.composition.media.map(entry => ({
            id: entry.id,
            asset: entry.asset,
        }))
    }
    return {
        format: workspace.format,
        version: workspace.version,
        id: workspace.id,
        revision: workspace.revision,
        engine: { noisemaker: workspace.engine.noisemaker },
        effects: workspace.effects.map(effect => ({
            id: effect.id,
            files: canonicalFileMapManifestV2(effect.files),
        })),
        assets: canonicalFileMapManifestV2(workspace.assets),
        composition,
    }
}

/**
 * Deterministic SHA-256 content identity of a workspace's canonical manifest
 * (covers every member file's length and SHA-256).
 */
export function compositionDigest(workspace) {
    validate(workspace)
    const manifestBytes = utf8(JSON.stringify(buildManifest(workspace), null, 2) + '\n')
    return sha256Hex([manifestBytes])
}

/**
 * Upgrade a validated version 1 workspace to version 2 with caller-supplied
 * engine pin (`{ noisemaker }`).
 */
export function upgradeWorkspace(v1, options = {}) {
    validate(v1)
    fail(v1.version === 1, 'upgradeWorkspace expects a version 1 workspace')
    record(options, 'upgradeWorkspace options')
    const engine = ownProp(options, 'engine')
    validateEngine(engine, 'engine')
    const upgraded = {
        format: FORMAT,
        version: 2,
        id: v1.id,
        revision: v1.revision,
        engine: { noisemaker: engine.noisemaker },
        effects: v1.effects.map(effect => ({
            id: effect.id,
            files: cloneFileMap(effect.files),
        })),
        assets: cloneFileMap(v1.assets),
        composition: {
            dsl: v1.composition.dsl,
            effectIds: [...v1.composition.effectIds],
        },
    }
    return validate(upgraded)
}

function isUtf8CandidatePath(path) {
    if (path === EFFECT_MANIFEST || path === 'help.md') return true
    if (path.startsWith(SHARED_DIRECTORY) || path.startsWith('capabilities/')) return true
    return /^(glsl\/[^/]+\.(glsl|vert|frag)|wgsl\/[^/]+\.wgsl)$/.test(path)
}

/**
 * Explicitly convert a loaded bare single-effect package into a version 2
 * workspace, preserving exact original bytes (including UTF-8 BOM).
 */
export function workspaceFromEffect(loaded, options = {}) {
    record(options, 'workspaceFromEffect options')
    const id = ownProp(options, 'id')
    const effectId = ownProp(options, 'effectId')
    const engine = ownProp(options, 'engine')
    const explicitDsl = ownProp(options, 'dsl')
    validId(id, 'id')
    validId(effectId, 'effectId')
    const noisemaker = validateEngine(engine, 'engine')
    const filesMap = packageFiles(loaded)
    const definition = ownProp(loaded, 'definition')
    const dsl = explicitDsl !== undefined ? explicitDsl : ownProp(definition, 'defaultProgram')
    fail(typeof dsl === 'string' && dsl.trim().length > 0,
        'workspaceFromEffect requires a nonempty dsl when definition has no defaultProgram')
    const files = {}
    for (const path of [...filesMap.keys()].sort(compareUtf8Bytes)) {
        const bytes = filesMap.get(path)
        if (isUtf8CandidatePath(path)) {
            let text = null
            try { text = decodeUtf8PreserveBom(bytes) } catch { text = null }
            if (text !== null) {
                defineOwn(files, path, { encoding: 'utf8', data: text })
                continue
            }
        }
        defineOwn(files, path, { encoding: 'binary', data: copyBytes(bytes) })
    }
    return validate({
        format: FORMAT,
        version: 2,
        id,
        revision: 0,
        engine: { noisemaker },
        effects: [{ id: effectId, files }],
        assets: {},
        composition: { dsl, effectIds: [effectId] },
    })
}

// JSON text carries UTF-8 files only. A workspace with binary files is saved
// and shared with packWorkspace.
export function serializeWorkspace(workspace) {
    validate(workspace)
    for (const [entry, file] of workspaceEntries(workspace)) {
        fail(file.encoding === 'utf8', `${entry} is binary: save this workspace with packWorkspace`)
    }
    return JSON.stringify(workspace, null, 2) + '\n'
}

// Stored ZIP32 archive writer/reader.
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c >>> 0
})

function crc32(bytes) {
    let c = 0xffffffff
    for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
}

function workspaceBudget(options, count) {
    const { maxBytes, error } = archiveLimits(options, count)
    fail(!error, error, 'damaged-archive')
    let remaining = maxBytes
    return size => {
        remaining -= size
        fail(remaining >= 0, `archive exceeds the uncompressed size limit of ${maxBytes} bytes`, 'damaged-archive')
    }
}

export function packWorkspace(workspace, options = {}) {
    validate(workspace)
    const files = [...workspaceEntries(workspace)]
    const account = workspaceBudget(options, files.length + 1)
    const manifest = utf8(JSON.stringify(buildManifest(workspace), null, 2) + '\n')
    account(manifest.length)
    const entries = [[MANIFEST, manifest]]
    for (const [entry, file] of files) {
        const data = rawFileBytes(file)
        account(data.length)
        entries.push([entry, data])
    }

    const locals = []
    const centrals = []
    let offset = 0
    fail(entries.length <= 0xffff, 'workspace has too many entries for a ZIP32 archive')
    for (const [entry, data] of entries) {
        const name = utf8(entry)
        fail(name.length <= 0xffff, `workspace entry name ${entry} exceeds ZIP32 limit`)
        fail(data.length <= 0xffffffff, `workspace entry ${entry} exceeds ZIP32 size limit`)
        fail(offset <= 0xffffffff, `workspace entry ${entry} exceeds ZIP32 offset limit`)
        const crc = crc32(data)
        const local = new DataView(new ArrayBuffer(30))
        local.setUint32(0, 0x04034b50, true)
        local.setUint16(4, 20, true)
        local.setUint16(6, 0x0800, true) // UTF-8 names
        local.setUint16(12, 0x21, true) // 1980-01-01, deterministic bytes
        local.setUint32(14, crc, true)
        local.setUint32(18, data.length, true)
        local.setUint32(22, data.length, true)
        local.setUint16(26, name.length, true)
        locals.push(new Uint8Array(local.buffer), name, data)
        const central = new DataView(new ArrayBuffer(46))
        central.setUint32(0, 0x02014b50, true)
        central.setUint16(4, 20, true)
        central.setUint16(6, 20, true)
        central.setUint16(8, 0x0800, true)
        central.setUint16(14, 0x21, true)
        central.setUint32(16, crc, true)
        central.setUint32(20, data.length, true)
        central.setUint32(24, data.length, true)
        central.setUint16(28, name.length, true)
        central.setUint32(42, offset, true)
        centrals.push(new Uint8Array(central.buffer), name)
        offset += 30 + name.length + data.length
    }
    const directorySize = centrals.reduce((size, part) => size + part.length, 0)
    fail(offset <= 0xffffffff && directorySize <= 0xffffffff, 'workspace archive exceeds ZIP32 size limit')
    const end = new DataView(new ArrayBuffer(22))
    end.setUint32(0, 0x06054b50, true)
    end.setUint16(8, entries.length, true)
    end.setUint16(10, entries.length, true)
    end.setUint32(12, directorySize, true)
    end.setUint32(16, offset, true)

    const parts = [...locals, ...centrals, new Uint8Array(end.buffer)]
    const packed = new Uint8Array(parts.reduce((size, part) => size + part.length, 0))
    let at = 0
    for (const part of parts) {
        packed.set(part, at)
        at += part.length
    }
    return packed
}

function bytesEqual(a, b) {
    if (a.byteLength !== b.byteLength) return false
    for (let i = 0; i < a.byteLength; i++) {
        if (a[i] !== b[i]) return false
    }
    return true
}

export function unpackWorkspace(packed, options = {}) {
    const bytes = toInputBytes(packed)
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const endAt = bytes.length - 22
    fail(endAt >= 0 && view.getUint32(endAt, true) === 0x06054b50, 'packed workspace must be a ZIP archive without a comment')
    fail(view.getUint16(endAt + 20, true) === 0, 'packed workspace must be a ZIP archive without a comment')
    const diskNumber = view.getUint16(endAt + 4, true)
    const startDisk = view.getUint16(endAt + 6, true)
    fail(diskNumber === 0 && startDisk === 0, 'packed workspace must be a single-disk ZIP archive')
    const diskCount = view.getUint16(endAt + 8, true)
    const count = view.getUint16(endAt + 10, true)
    fail(diskCount === count, 'packed workspace has mismatched directory entry counts')
    const account = workspaceBudget(options, count)
    const directorySize = view.getUint32(endAt + 12, true)
    const directoryStart = view.getUint32(endAt + 16, true)
    fail(directoryStart + directorySize === endAt, 'packed workspace has out-of-bounds directory')
    let at = directoryStart
    const directoryEnd = directoryStart + directorySize
    const entries = new Map()
    for (let n = 0; n < count; n++) {
        fail(at + 46 <= directoryEnd, 'packed workspace has a damaged directory')
        fail(view.getUint32(at, true) === 0x02014b50, 'packed workspace has a damaged directory')
        const centralFlags = view.getUint16(at + 8, true)
        fail((centralFlags & 0x09) === 0, 'packed workspace entries must not be encrypted or use data descriptors')
        fail(view.getUint16(at + 10, true) === 0, 'packed workspace entries must be stored, not compressed')
        const crc = view.getUint32(at + 16, true)
        const size = view.getUint32(at + 20, true)
        const uncompressedSize = view.getUint32(at + 24, true)
        fail(uncompressedSize === size, 'packed workspace entry has mismatched sizes')
        account(size)
        const nameLength = view.getUint16(at + 28, true)
        const extraLength = view.getUint16(at + 30, true)
        const commentLength = view.getUint16(at + 32, true)
        fail(view.getUint16(at + 34, true) === 0, 'packed workspace must be a single-disk ZIP archive')
        const local = view.getUint32(at + 42, true)
        const nextAt = at + 46 + nameLength + extraLength + commentLength
        fail(nextAt <= directoryEnd, 'packed workspace has a damaged directory')
        const entry = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(at + 46, at + 46 + nameLength))
        fail(!isZipLink(view.getUint8(at + 5), view.getUint32(at + 38, true)), `packed workspace entry ${entry} is a link`)
        at = nextAt
        fail(local + 30 <= directoryStart, `packed workspace entry ${entry} is damaged`)
        fail(view.getUint32(local, true) === 0x04034b50, `packed workspace entry ${entry} is damaged`)
        const localFlags = view.getUint16(local + 6, true)
        fail((localFlags & 0x09) === 0, `packed workspace entry ${entry} must not be encrypted or use data descriptors`)
        fail(view.getUint16(local + 8, true) === 0, `packed workspace entry ${entry} must be stored, not compressed`)
        fail(view.getUint32(local + 14, true) === crc, `packed workspace entry ${entry} has mismatched header checksum`)
        fail(view.getUint32(local + 18, true) === size && view.getUint32(local + 22, true) === size,
            `packed workspace entry ${entry} has mismatched header sizes`)
        const localNameLength = view.getUint16(local + 26, true)
        const localExtraLength = view.getUint16(local + 28, true)
        const start = local + 30 + localNameLength + localExtraLength
        fail(start + size <= directoryStart, `packed workspace entry ${entry} is damaged`)
        const localName = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(local + 30, local + 30 + localNameLength))
        fail(localName === entry, `packed workspace entry ${entry} has mismatched local filename`)
        fail(!entries.has(entry), `packed workspace repeats ${entry}`)
        entries.set(entry, { name: entry, localOffset: local, start, compressedSize: size, crc })
    }
    fail(at === directoryEnd, 'packed workspace has a damaged directory')
    fail(entries.has(MANIFEST), `packed workspace has no ${MANIFEST}`)
    // Check the complete directory before copying any stored payload.
    const overlap = overlappingZipEntry(entries.values())
    if (overlap) throw new TypeError(overlap.message)
    for (const [entry, { start, compressedSize: size, crc }] of entries) {
        const data = bytes.slice(start, start + size)
        fail(data.length === size && crc32(data) === crc, `packed workspace entry ${entry} fails its checksum`)
        entries.set(entry, data)
    }
    let workspace
    try {
        workspace = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(entries.get(MANIFEST)))
    } catch {
        throw new TypeError(`${MANIFEST} must contain valid JSON`)
    }
    entries.delete(MANIFEST)
    record(workspace, 'workspace')
    const version = ownProp(workspace, 'version')
    fail(ownProp(workspace, 'format') === FORMAT && (version === 1 || version === 2),
        'unsupported workspace format or version')
    if (version === 1) {
        shape(workspace, V1_WORKSPACE_FIELDS, 'workspace')
    } else {
        shape(workspace, V2_WORKSPACE_FIELDS, 'workspace')
    }
    fail(Array.isArray(workspace.effects), 'workspace.effects must be an array')
    const fill = (fileMapValue, prefix, label) => {
        record(fileMapValue, label)
        for (const [path, file] of Object.entries(fileMapValue)) {
            shape(file, version === 1 ? V1_MANIFEST_FILE_FIELDS : V2_MANIFEST_FILE_FIELDS, `${label}/${path}`)
            const entry = `${prefix}${path}`
            fail(entries.has(entry), `packed workspace is missing ${entry}`)
            const data = entries.get(entry)
            entries.delete(entry)
            if (version === 2) {
                fail(Number.isSafeInteger(file.length) && file.length >= 0, `${label}/${path} length must be a nonnegative safe integer`)
                fail(typeof file.sha256 === 'string' && SHA256_HEX.test(file.sha256), `${label}/${path} sha256 must be 64 lowercase hex characters`)
                fail(data.byteLength === file.length, `${label}/${path} length mismatch`, 'length-mismatch')
                fail(sha256Hex([data]) === file.sha256, `${label}/${path} sha256 mismatch`, 'digest-mismatch')
                delete file.length
                delete file.sha256
            }
            file.data = file.encoding === 'utf8' ? decodeUtf8PreserveBom(data) : data
        }
    }
    const unpackEffects = workspace.effects
    const unpackEffectCount = unpackEffects.length
    for (let i = 0; i < unpackEffectCount; i++) {
        fail(Object.hasOwn(unpackEffects, i), 'effect must be an object')
        const effect = unpackEffects[i]
        shape(effect, ['id', 'files'], 'effect')
        validId(effect.id, 'effect.id')
        fill(effect.files, `effects/${effect.id}/`, `effect ${effect.id}`)
    }
    fill(workspace.assets, 'assets/', 'assets')
    fail(entries.size === 0, `packed workspace has unlisted entries: ${[...entries.keys()].join(', ')}`)
    const validated = validate(workspace)
    if (version === 2) {
        const canonical = packWorkspace(validated)
        fail(bytesEqual(bytes, canonical), 'packed workspace is not canonical', 'non-canonical-archive')
    }
    return validated
}

function listZipRootEntries(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    let end = bytes.length
    while (end > 0 && bytes[end - 1] === 0) end--
    let eocd = -1
    for (let offset = bytes.length - 22; offset >= 0 && offset >= end - 22 - 0xffff; offset--) {
        if (view.getUint32(offset, true) !== 0x06054b50) continue
        const recordEnd = offset + 22 + view.getUint16(offset + 20, true)
        if (recordEnd <= bytes.length && recordEnd >= end) {
            eocd = offset
            break
        }
    }
    if (eocd < 0) return { ok: false }
    const count = view.getUint16(eocd + 10, true)
    const centralSize = view.getUint32(eocd + 12, true)
    const centralOffset = view.getUint32(eocd + 16, true)
    const centralEnd = centralOffset + centralSize
    if (centralEnd > eocd) return { ok: false }
    const names = new Set()
    const decoder = new TextDecoder('utf-8', { fatal: true })
    let offset = centralOffset
    for (let i = 0; i < count; i++) {
        if (offset + 46 > centralEnd || view.getUint32(offset, true) !== 0x02014b50) return { ok: false }
        const nameLength = view.getUint16(offset + 28, true)
        const extraLength = view.getUint16(offset + 30, true)
        const commentLength = view.getUint16(offset + 32, true)
        const nextOffset = offset + 46 + nameLength + extraLength + commentLength
        if (nextOffset > centralEnd) return { ok: false }
        try {
            // Keep only the routing markers before the format-specific limit checks.
            const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength))
            // Match fileMapFromZip's root paths, including ./definition.json.
            const path = name.endsWith('/') ? null : normalizePackagePath(name)
            if (path === MANIFEST || path === EFFECT_MANIFEST) names.add(path)
        } catch {
            return { ok: false }
        }
        offset = nextOffset
    }
    return { ok: true, names }
}

/**
 * Read a packed archive as either a workspace (versions 1 or 2) or a bare
 * single-effect package (never wrapping implicitly). Hosts can lower the
 * archive limits for either format.
 */
export async function readPortable(packed, options = {}) {
    const bytes = toInputBytes(packed)
    const root = listZipRootEntries(bytes)
    if (!root.ok) {
        // Defer to unpackWorkspace so its diagnostic message matches existing behavior.
        unpackWorkspace(bytes, options)
    }
    const hasWorkspace = root.names.has(MANIFEST)
    const hasEffect = root.names.has(EFFECT_MANIFEST)
    if (hasWorkspace && hasEffect) {
        const error = new TypeError('archive contains both workspace.json and definition.json')
        error.code = 'ambiguous-package'
        error.diagnostics = [{
            code: 'ambiguous-package',
            path: '',
            message: 'archive contains both workspace.json and definition.json',
        }]
        throw error
    }
    if (hasWorkspace) {
        return { kind: 'workspace', workspace: unpackWorkspace(bytes, options) }
    }
    if (hasEffect) {
        const zip = await fileMapFromZip(bytes, options)
        if (!zip.files) {
            const first = zip.diagnostics[0]
            const error = new TypeError(first ? first.message : 'failed to read single-effect archive')
            error.code = first?.code
            error.diagnostics = zip.diagnostics
            throw error
        }
        const loaded = loadPortablePackage(zip.files)
        return { kind: 'effect', loaded }
    }
    const error = new TypeError('archive contains neither workspace.json nor definition.json')
    error.code = 'missing-file'
    error.diagnostics = [{
        code: 'missing-file',
        path: '',
        message: 'archive contains neither workspace.json nor definition.json',
    }]
    throw error
}

export function isImageBytes(bytes) {
    const view = hostUint8View(bytes)
    if (!view) return false
    const length = view.length
    // PNG
    if (length >= 8
        && view[0] === 0x89 && view[1] === 0x50 && view[2] === 0x4e && view[3] === 0x47
        && view[4] === 0x0d && view[5] === 0x0a && view[6] === 0x1a && view[7] === 0x0a) {
        return true
    }
    // JPEG
    if (length >= 3 && view[0] === 0xff && view[1] === 0xd8 && view[2] === 0xff) {
        return true
    }
    // GIF87a / GIF89a
    if (length >= 6
        && view[0] === 0x47 && view[1] === 0x49 && view[2] === 0x46 && view[3] === 0x38
        && (view[4] === 0x37 || view[4] === 0x39) && view[5] === 0x61) {
        return true
    }
    // WebP (RIFF....WEBP)
    if (length >= 12
        && view[0] === 0x52 && view[1] === 0x49 && view[2] === 0x46 && view[3] === 0x46
        && view[8] === 0x57 && view[9] === 0x45 && view[10] === 0x42 && view[11] === 0x50) {
        return true
    }
    return false
}

/**
 * Offline composition check (no compiler, renderer, or host release version
 * required). Forwards `backend` to every member's `loadPortablePackage`.
 */
export function checkComposition(workspace, options = {}) {
    const backend = ownProp(options, 'backend')
    const diagnostics = []
    try {
        validate(workspace)
    } catch (error) {
        if (Array.isArray(error?.diagnostics) && error.diagnostics.length > 0) {
            return error.diagnostics
        }
        return [{
            code: error?.code || 'invalid-workspace',
            path: '',
            message: error?.message || String(error),
        }]
    }
    if (backend !== undefined && backend !== 'webgl2' && backend !== 'webgpu') {
        return [{
            code: 'unsupported-backend',
            path: '',
            message: 'backend must be webgl2 or webgpu',
        }]
    }
    for (const effect of workspace.effects) {
        const loaded = loadPortablePackage(effectFileMap(effect), backend !== undefined ? { backend } : {})
        for (const d of loaded.diagnostics) {
            diagnostics.push({
                code: d.code,
                path: d.path ? `effects/${effect.id}/${d.path}` : `effects/${effect.id}`,
                message: d.message,
            })
        }
    }
    if (workspace.version === 2 && Object.hasOwn(workspace.composition, 'media')) {
        for (const entry of workspace.composition.media) {
            const asset = ownProp(workspace.assets, entry.asset)
            if (!asset || asset.encoding !== 'binary' || !isImageBytes(asset.data)) {
                diagnostics.push({
                    code: 'invalid-media-asset',
                    path: `assets/${entry.asset}`,
                    message: `media binding "${entry.id}" asset ${entry.asset} must be a PNG, JPEG, GIF, or WebP binary image`,
                })
            }
        }
    }
    return diagnostics
}

export function importSingleEffect(files, options = {}) {
    const workspaceId = ownProp(options, 'workspaceId')
    const effectId = ownProp(options, 'effectId')
    const dsl = ownProp(options, 'dsl')
    record(files, 'legacy files')
    const encoded = Object.fromEntries(Object.entries(files).map(([path, data]) => {
        fail(typeof data === 'string', 'legacy files must contain UTF-8 strings')
        return [path, { encoding: 'utf8', data }]
    }))
    fileMap(encoded, 'legacy files')
    functionNameV1(encoded)
    const definition = JSON.parse(stripLeadingBom(encoded[EFFECT_MANIFEST].data))
    return validate({
        format: FORMAT, version: 1, id: workspaceId, revision: 0,
        effects: [{ id: effectId, files: encoded }], assets: {},
        composition: { dsl: dsl ?? ownProp(definition, 'defaultProgram'), effectIds: [effectId] },
    })
}

function findEffect(effects, id) {
    const effect = effects.find(effect => effect.id === id)
    fail(effect, `unknown effect: ${formatLabel(id)}`)
    return effect
}

export function exportEffect(workspace, effectId) {
    const effects = []
    validate(workspace, effects)
    return cloneFileMap(findEffect(effects, effectId).files)
}

// Produces a detached candidate. Consumers compile/render it before committing
// it to history, then compare the current revision again after asynchronous work.
export function replaceEffect(workspace, effectId, files, options = {}) {
    const expectedRevision = ownProp(options, 'expectedRevision')
    const effects = []
    validate(workspace, effects)
    fail(workspace.revision === expectedRevision, 'workspace revision conflict')
    const effect = findEffect(effects, effectId)
    const checked = fileMap(files, `effect ${effectId}`, true)
    const nextFunc = workspace.version === 1
        ? functionNameV1(checked)
        : functionNameV2(checked, `effects/${effectId}`)
    fail(effect.func === nextFunc, 'replacement changes function identity')
    effect.files = checked
    const candidate = cloneWorkspace(workspace, effects)
    candidate.revision += 1
    return validate(candidate)
}
