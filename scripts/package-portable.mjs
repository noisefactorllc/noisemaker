#!/usr/bin/env node
/**
 * Package a Portable effect directory as a ZIP archive.
 *
 *   node scripts/package-portable.mjs [effectDir] [outputFile]
 *
 * With no arguments it packages the starter example,
 * shaders/portable/examples/gradient-sweep/, into effect.zip in the current
 * directory. The archive holds the directory's files at its root, deflated,
 * with UTF-8 names, as docs/shaders/effects.rst Section 8.1 reads a ZIP
 * package. A .DS_Store file and a __MACOSX directory are left out, as the
 * engine leaves them out of a package.
 *
 * The archive is written with node:zlib alone. It replaces Portable's two
 * packagers (https://github.com/noisefactorllc/portable at 6f211e44): its
 * package-portable.mjs, which used a ZIP package, and package-portable.sh.
 */

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { deflateRawSync } from 'node:zlib'
import { sha256Hex } from '../shaders/src/portable/includes.js'
import { loadPortablePackage } from '../shaders/src/portable/package.js'
import { lex } from '../shaders/src/lang/lexer.js'
import { packWorkspace } from '../shaders/src/portable/workspace.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const DEFAULT_EFFECT = path.join(REPO_ROOT, 'shaders/portable/examples/gradient-sweep')
export const DEFAULT_OUTPUT = 'effect.zip'

// macOS resource junk is not part of a package.
const JUNK_PATTERN = /(^|\/)[^/]*\.DS_Store$|(^|\/)__MACOSX(\/|$)/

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

const collections = new Map([
    ['abstract', { pass: 'scene' }],
    ['clouds', { pass: 'scene' }],
    ['flows', { pass: 'advect' }],
    ['fractals', { pass: 'scene' }],
    ['materials', { pass: 'scene' }],
    ['retro', { pass: 'scene' }],
    ['scenery', {}],
    ['wacky', {}],
    ['nano', { prefix: 'nano', pass: 'specimen' }],
    ['tiles', { prefix: 'tile', pass: 'render' }],
    ['vj', { prefix: 'vj', pass: 'render' }],
])

const isPlainObject = (value) => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const ownProp = (obj, key) => (isPlainObject(obj) && Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined)
const UNSAFE_ZIP_SEGMENTS = new Set(['.', '..', '', '__proto__', 'prototype', 'constructor'])
const STRICT_UTF8_BOM = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

function assertAttachedUint8Array(value, label) {
    if (!(value instanceof Uint8Array) || value.buffer.detached) {
        throw new TypeError(`${label} must be an attached Uint8Array`)
    }
    return value
}

function defineOwn(target, key, value) {
    Object.defineProperty(target, key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
    })
}

/**
 * Parse a composition workspace from a directory/archive file map (`Map<path, Uint8Array>`).
 * In an unpacked v2 directory, `length` and `sha256` may be omitted in `workspace.json`;
 * when present they are checked against the file bytes.
 */
export function readWorkspaceFromFileMap(fileMap) {
    if (!(fileMap instanceof Map) || !fileMap.has('workspace.json')) {
        throw new Error('Workspace is missing workspace.json')
    }
    if (fileMap.has('definition.json')) {
        const error = new Error('Ambiguous package: contains both workspace.json and definition.json')
        error.code = 'ambiguous-package'
        throw error
    }
    const manifestBytes = assertAttachedUint8Array(fileMap.get('workspace.json'), 'workspace.json entry')
    let manifest
    try {
        manifest = JSON.parse(STRICT_UTF8_BOM.decode(manifestBytes))
    } catch (error) {
        throw new Error(`Invalid workspace.json: ${extractErrorMessage(error)}`)
    }
    const version = ownProp(manifest, 'version')
    if (!isPlainObject(manifest) || (version !== 1 && version !== 2)) {
        throw new Error('workspace.json must declare version 1 or 2')
    }
    const isV2 = version === 2
    const seen = new Set(['workspace.json'])
    const readEntry = (archivePath, meta) => {
        if (!isPlainObject(meta)) throw new Error(`Invalid manifest entry for ${archivePath}`)
        const encoding = ownProp(meta, 'encoding')
        if (encoding !== 'utf8' && encoding !== 'binary') {
            throw new Error(`Unsupported encoding for ${archivePath}: ${formatDiagnostic(encoding)}`)
        }
        if (!fileMap.has(archivePath)) {
            throw new Error(`Missing workspace file: ${archivePath}`)
        }
        if (seen.has(archivePath)) {
            throw new Error(`Duplicate workspace file reference: ${archivePath}`)
        }
        seen.add(archivePath)
        const raw = assertAttachedUint8Array(fileMap.get(archivePath), `Workspace file ${archivePath}`)
        if (isV2) {
            if (Object.hasOwn(meta, 'length')) {
                if (typeof meta.length !== 'number' || meta.length !== raw.byteLength) {
                    throw new Error(`Byte length mismatch for ${archivePath}: expected ${formatDiagnostic(meta.length)}, got ${raw.byteLength}`)
                }
            }
            if (Object.hasOwn(meta, 'sha256')) {
                const actual = sha256Hex([raw])
                if (meta.sha256 !== actual) {
                    throw new Error(`SHA-256 mismatch for ${archivePath}: expected ${formatDiagnostic(meta.sha256)}, got ${actual}`)
                }
            }
        }
        if (encoding === 'utf8') {
            return { encoding: 'utf8', data: STRICT_UTF8_BOM.decode(raw) }
        }
        const copy = new Uint8Array(raw.byteLength)
        copy.set(raw)
        return { encoding: 'binary', data: copy }
    }
    const rawEffects = ownProp(manifest, 'effects')
    if (!Array.isArray(rawEffects)) {
        throw new Error('workspace.json effects must be an array')
    }
    const effects = rawEffects.map(effect => {
        const effectId = ownProp(effect, 'id')
        const effectFiles = ownProp(effect, 'files')
        if (!isPlainObject(effect) || typeof effectId !== 'string' || !isPlainObject(effectFiles)) {
            throw new Error('workspace.json effect entry must have string id and files object')
        }
        const files = {}
        for (const [relPath, meta] of Object.entries(effectFiles)) {
            defineOwn(files, relPath, readEntry(`effects/${effectId}/${relPath}`, meta))
        }
        return { id: effectId, files }
    })
    const rawAssets = ownProp(manifest, 'assets')
    if (!isPlainObject(rawAssets)) {
        throw new Error('workspace.json assets must be an object')
    }
    const assets = {}
    for (const [relPath, meta] of Object.entries(rawAssets)) {
        defineOwn(assets, relPath, readEntry(`assets/${relPath}`, meta))
    }
    for (const key of fileMap.keys()) {
        if (!seen.has(key)) {
            throw new Error(`Unexpected file in workspace directory: ${key}`)
        }
    }
    const workspace = isV2
        ? {
            format: ownProp(manifest, 'format'),
            version,
            id: ownProp(manifest, 'id'),
            revision: ownProp(manifest, 'revision'),
            engine: ownProp(manifest, 'engine'),
            effects,
            assets,
            composition: ownProp(manifest, 'composition'),
        }
        : {
            format: ownProp(manifest, 'format'),
            version,
            id: ownProp(manifest, 'id'),
            revision: ownProp(manifest, 'revision'),
            effects,
            assets,
            composition: ownProp(manifest, 'composition'),
        }
    return workspace
}

function readWorkspaceDirectory(dir, previous) {
    const entries = packageEntries(dir)
    const fileMap = new Map()
    for (const [name, fullPath] of entries) {
        if (name === previous) continue
        fileMap.set(name, new Uint8Array(fs.readFileSync(fullPath)))
    }
    return readWorkspaceFromFileMap(fileMap)
}

function statOrNull(targetPath) {
    try {
        return fs.statSync(targetPath)
    } catch {
        return null
    }
}

function isDirectory(targetPath) {
    return Boolean(statOrNull(targetPath)?.isDirectory())
}

function isRegularFile(targetPath) {
    return Boolean(statOrNull(targetPath)?.isFile())
}

function formatDiagnostic(value) {
    if (typeof value === 'symbol') return Symbol.prototype.toString.call(value)
    if (typeof value === 'bigint') return `${value}n`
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

function extractErrorMessage(error) {
    if (error && (typeof error === 'object' || typeof error === 'function')) {
        try {
            if (typeof error.message === 'string' && error.message) return error.message
        } catch {
            // Fall through to safe formatting.
        }
    }
    return formatDiagnostic(error)
}
function hasControlChar(text) {
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i)
        if (code <= 0x1f || code === 0x7f) return true
    }
    return false
}

/**
 * Export a collection member with its original user identity. Keep the
 * catalog as the sole source of its controls, program and shader passes.
 */
export function collectionPackage(dir, output) {
    if (typeof dir !== 'string' || !dir.trim() || dir.includes('\0')) {
        throw new TypeError('collectionPackage requires a non-empty dir string without NUL bytes')
    }
    if (typeof output !== 'string' || !output.trim() || output.includes('\0')) {
        throw new TypeError('collectionPackage requires a non-empty output string without NUL bytes')
    }
    if (!isDirectory(dir)) {
        throw new Error(`Effect directory not found: ${dir}`)
    }
    const outputStat = statOrNull(output)
    if (outputStat && !outputStat.isDirectory()) {
        throw new Error(`Collection output path must be a directory: ${output}`)
    }
    const defPath = path.join(dir, 'definition.json')
    if (!isRegularFile(defPath)) {
        throw new Error(`Catalog definition.json must be a regular file: ${defPath}`)
    }
    const def = JSON.parse(fs.readFileSync(defPath, 'utf8'))
    const namespace = ownProp(def, 'namespace')
    const func = ownProp(def, 'func')
    const collection = collections.get(namespace)
    if (!collection) throw new Error('Expected a collection catalog definition')
    if (typeof func !== 'string' || !/^[A-Za-z0-9_-]+$/.test(func)) {
        throw new Error('Catalog definition is missing a valid func name')
    }
    const { prefix, pass } = collection
    const portableFunc = prefix ? prefix + func[0].toUpperCase() + func.slice(1) : func
    if (pass) {
        const program = prefix ? portableFunc : namespace === 'flows' ? 'advect' : 'synth' + func[0].toUpperCase() + func.slice(1)
        const passes = ownProp(def, 'passes')
        const passSpec = isPlainObject(passes) ? ownProp(passes, pass) : undefined
        if (!isPlainObject(passSpec) || ownProp(passSpec, 'program') !== program) {
            throw new Error('Unexpected ' + pass + ' program for ' + namespace + '/' + func)
        }
    }
    const defaultProgram = ownProp(def, 'defaultProgram')
    if (typeof defaultProgram !== 'string' || !defaultProgram.trim() || defaultProgram.includes('\0')) {
        throw new Error('Catalog definition is missing a valid defaultProgram')
    }
    const slug = func.replace(/[A-Z]/g, c => '-' + c.toLowerCase())
    const outputRoot = path.resolve(output)
    const folder = path.resolve(outputRoot, slug)
    if (!folder.startsWith(`${outputRoot}${path.sep}`)) {
        throw new Error('Catalog definition is missing a valid func name')
    }
    const folderStat = statOrNull(folder)
    if (folderStat && !folderStat.isDirectory()) {
        throw new Error(`Collection target path must be a directory: ${folder}`)
    }
    for (const language of ['glsl', 'wgsl']) {
        const shaderDir = path.join(dir, language)
        if (!isDirectory(shaderDir)) {
            throw new Error(`Missing required shader directory: ${shaderDir}`)
        }
    }
    // Replace only the namespace in search and complete call names. Token
    // offsets leave comments, string arguments and other identifiers intact.
    const tokens = lex(defaultProgram).filter(token => token.type !== 'COMMENT')
    let searching = false
    let cursor = 0
    let rewritten = ''
    for (const [i, token] of tokens.entries()) {
        if (token.type === 'SEARCH') {
            searching = true
            continue
        }
        if (searching && token.type === 'COMMA') continue
        const inSearch = searching
        searching = searching && tokens[i + 1]?.type === 'COMMA'
        if (token.type !== 'IDENT') continue
        const replaceNamespace = inSearch && token.lexeme === namespace
        const replaceCall = token.lexeme === func && tokens[i + 1]?.type === 'LPAREN'
        if (!replaceNamespace && !replaceCall) continue
        rewritten += defaultProgram.slice(cursor, token.position.start) + (replaceNamespace ? 'user' : portableFunc)
        cursor = token.position.end
    }
    def.defaultProgram = rewritten + defaultProgram.slice(cursor)
    if (ownProp(def, 'feature') === 'effects.spatialCamera') delete def.feature
    delete def.paramAliases
    def.namespace = 'user'
    def.func = portableFunc
    const definition = JSON.stringify(def, null, 4) + '\n'
    const includes = ownProp(def, 'includes')
    const sources = packageEntries(dir).filter(([name]) => name.startsWith('glsl/') || name.startsWith('wgsl/') ||
        (name.startsWith('shared/') && Array.isArray(includes) && includes.includes(name)))
    if (!pass) {
        // The definition names its own passes. Check the exported shader
        // stages against those programs before writing any files.
        const files = new Map([['definition.json', new TextEncoder().encode(definition)]])
        for (const [name, file] of sources) files.set(name, fs.readFileSync(file))
        for (const backend of ['webgl2', 'webgpu']) {
            const { diagnostics } = loadPortablePackage(files, { backend })
            if (diagnostics.length) throw new Error(`Invalid ${namespace}/${func} for ${backend}: ${diagnostics[0].message}`)
        }
        for (const [name, bytes] of files) {
            const target = path.join(folder, name)
            fs.mkdirSync(path.dirname(target), { recursive: true })
            fs.writeFileSync(target, bytes)
        }
        return folder
    }
    fs.mkdirSync(folder, { recursive: true })
    fs.writeFileSync(path.join(folder, 'definition.json'), definition)
    for (const [name, file] of sources) {
        const target = path.join(folder, name)
        fs.mkdirSync(path.dirname(target), { recursive: true })
        fs.copyFileSync(file, target)
    }
    return folder
}

/** The package's files under `dir`, as [archive name, absolute path], in name order. */
export function packageEntries(dir) {
    if (typeof dir !== 'string' || !dir.trim() || dir.includes('\0')) {
        throw new TypeError('packageEntries requires a non-empty directory path without NUL bytes')
    }
    if (!isDirectory(dir)) {
        throw new Error(`Effect directory not found: ${dir}`)
    }
    const entries = []
    const walk = (folder, prefix) => {
        for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
            const name = prefix + entry.name
            if (JUNK_PATTERN.test(name)) continue
            const full = path.join(folder, entry.name)
            if (entry.isDirectory()) walk(full, `${name}/`)
            else if (entry.isFile()) entries.push([name, full])
        }
    }
    walk(dir, '')

    // For built-in catalog effects under shaders/effects/, materialize declared
    // shared/ includes from shaders/shared/ into the archive. Third-party
    // package directories have no catalog fallback.
    const catalogRoot = path.join(REPO_ROOT, 'shaders', 'effects')
    const resolvedDir = fs.existsSync(dir) ? fs.realpathSync(dir) : path.resolve(dir)
    const resolvedCatalog = fs.existsSync(catalogRoot) ? fs.realpathSync(catalogRoot) : path.resolve(catalogRoot)
    const isCatalogEffect = resolvedDir.startsWith(`${resolvedCatalog}${path.sep}`)
    const defPath = path.join(dir, 'definition.json')
    if (isCatalogEffect && isRegularFile(defPath)) {
        const raw = JSON.parse(fs.readFileSync(defPath, 'utf8'))
        const rawIncludes = ownProp(raw, 'includes')
        if (Array.isArray(rawIncludes) && rawIncludes.length > 0) {
            const entryMap = new Map(entries)
            const sharedRoot = path.join(REPO_ROOT, 'shaders', 'shared')
            const resolvedSharedRoot = fs.existsSync(sharedRoot) ? fs.realpathSync(sharedRoot) : path.resolve(sharedRoot)
            for (let i = 0; i < rawIncludes.length; i++) {
                if (!Object.hasOwn(rawIncludes, i)) {
                    throw new Error('Invalid catalog include path: sparse array entry')
                }
                const inc = rawIncludes[i]
                if (typeof inc !== 'string' || !inc.startsWith('shared/') || inc.includes('\0')) {
                    throw new Error(`Invalid catalog include path: ${formatDiagnostic(inc)}`)
                }
                const sharedFile = path.resolve(resolvedSharedRoot, inc.slice('shared/'.length))
                if (!sharedFile.startsWith(`${resolvedSharedRoot}${path.sep}`)) {
                    throw new Error(`Invalid catalog include path: ${inc}`)
                }
                if (!isRegularFile(sharedFile)) {
                    throw new Error(`Missing catalog shared shader: shaders/${inc}`)
                }
                const realSharedFile = fs.realpathSync(sharedFile)
                if (!realSharedFile.startsWith(`${resolvedSharedRoot}${path.sep}`)) {
                    throw new Error(`Invalid catalog include path: ${inc}`)
                }
                if (entryMap.has(inc)) {
                    const existingBytes = fs.readFileSync(entryMap.get(inc))
                    const catalogBytes = fs.readFileSync(sharedFile)
                    if (!existingBytes.equals(catalogBytes)) {
                        throw new Error(`Mismatched shared shader ${inc} vs shaders/${inc}`)
                    }
                } else {
                    entries.push([inc, sharedFile])
                    entryMap.set(inc, sharedFile)
                }
            }
        }
    }

    return entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
}

// An MS-DOS date and time, as a ZIP entry records them; 1980 is the earliest.
function dosDateTime(date) {
    const year = Math.min(2107, Math.max(1980, date.getFullYear()))
    return {
        time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
        date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
    }
}

/**
 * A ZIP archive of `entries` ([name, absolute path]), as one buffer. Each file
 * is deflated, records its CRC-32 and sizes in its local header, and has a
 * central directory record. It refuses what needs ZIP64.
 */
export function zipEntries(entries) {
    if (!Array.isArray(entries)) {
        throw new TypeError('zipEntries requires an array of [name, path] entries')
    }
    const UTF8_NAMES = 0x0800
    const DEFLATE = 8
    const VERSION = 20
    const locals = []
    const centrals = []
    let offset = 0
    if (entries.length > 0xffff) throw new Error('too many files for a ZIP archive without ZIP64')
    const seenNames = new Set()
    for (let i = 0; i < entries.length; i++) {
        if (!Object.hasOwn(entries, i)) {
            throw new TypeError('zipEntries requires [name, path] entry pairs')
        }
        const entry = entries[i]
        if (!Array.isArray(entry) || entry.length < 2 || !Object.hasOwn(entry, 0) || !Object.hasOwn(entry, 1)) {
            throw new TypeError('zipEntries requires [name, path] entry pairs')
        }
        const [name, file] = entry
        if (typeof name !== 'string' || !name.trim() || typeof file !== 'string' || !file.trim()) {
            throw new Error('Invalid ZIP entry: name and file path must be non-empty strings')
        }
        if (file.includes('\0')) {
            throw new Error('Unsafe ZIP entry file path: must not contain NUL bytes')
        }
        if (hasControlChar(name) || name.includes('\\') || name.startsWith('/') || name.split('/').some(seg => UNSAFE_ZIP_SEGMENTS.has(seg))) {
            throw new Error(`Unsafe ZIP entry name: ${name}`)
        }
        if (seenNames.has(name)) {
            throw new Error(`Duplicate ZIP entry name: ${name}`)
        }
        seenNames.add(name)
        const fileStat = statOrNull(file)
        if (!fileStat || (typeof fileStat.isFile === 'function' && !fileStat.isFile())) {
            throw new Error(`ZIP entry file must be a regular file: ${file}`)
        }
        let data = fs.readFileSync(file)
        // Catalog definitions may carry catalog-only paramAliases; Portable
        // packages reject paramAliases on load, so strip it when packaging.
        if (name === 'definition.json') {
            try {
                const parsed = JSON.parse(data.toString('utf8'))
                if (isPlainObject(parsed) && Object.hasOwn(parsed, 'paramAliases')) {
                    const { paramAliases: _aliases, ...portable } = parsed
                    data = Buffer.from(`${JSON.stringify(portable, null, 4)}\n`, 'utf8')
                }
            } catch {
                // Keep raw bytes so malformed JSON still surfaces on load.
            }
        }
        const compressed = deflateRawSync(data, { level: 9 })
        const nameBytes = Buffer.from(name, 'utf8')
        if (nameBytes.length > 0xffff) {
            throw new Error(`filename is too long for a ZIP archive: ${name}`)
        }
        const { time, date } = dosDateTime(fileStat.mtime)
        const crc = crc32(data)
        if (data.length > 0xfffffffe || compressed.length > 0xfffffffe || offset > 0xfffffffe) {
            throw new Error(`${name} is too large for a ZIP archive without ZIP64`)
        }
        const local = Buffer.alloc(30)
        local.writeUInt32LE(0x04034b50, 0)
        local.writeUInt16LE(VERSION, 4)
        local.writeUInt16LE(UTF8_NAMES, 6)
        local.writeUInt16LE(DEFLATE, 8)
        local.writeUInt16LE(time, 10)
        local.writeUInt16LE(date, 12)
        local.writeUInt32LE(crc, 14)
        local.writeUInt32LE(compressed.length, 18)
        local.writeUInt32LE(data.length, 22)
        local.writeUInt16LE(nameBytes.length, 26)
        local.writeUInt16LE(0, 28)
        const central = Buffer.alloc(46)
        central.writeUInt32LE(0x02014b50, 0)
        central.writeUInt16LE(VERSION, 4)
        central.writeUInt16LE(VERSION, 6)
        central.writeUInt16LE(UTF8_NAMES, 8)
        central.writeUInt16LE(DEFLATE, 10)
        central.writeUInt16LE(time, 12)
        central.writeUInt16LE(date, 14)
        central.writeUInt32LE(crc, 16)
        central.writeUInt32LE(compressed.length, 20)
        central.writeUInt32LE(data.length, 24)
        central.writeUInt16LE(nameBytes.length, 28)
        central.writeUInt32LE(offset, 42)
        locals.push(local, nameBytes, compressed)
        centrals.push(central, nameBytes)
        offset += local.length + nameBytes.length + compressed.length
    }
    const directory = Buffer.concat(centrals)
    if (offset > 0xfffffffe || directory.length > 0xfffffffe) {
        throw new Error('archive is too large for a ZIP archive without ZIP64')
    }
    const end = Buffer.alloc(22)
    end.writeUInt32LE(0x06054b50, 0)
    end.writeUInt16LE(entries.length, 8)
    end.writeUInt16LE(entries.length, 10)
    end.writeUInt32LE(directory.length, 12)
    end.writeUInt32LE(offset, 16)
    return Buffer.concat([...locals, directory, end])
}

function formatSize(bytes) {
    if (bytes < 1024) return `${bytes}B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}K`
    return `${(bytes / (1024 * 1024)).toFixed(1)}M`
}

/**
 * Write the package at `effectDir` to `outputPath`. A failure before the
 * output opens leaves any existing file there as it was. A failure after it
 * opens removes the output, so no partial archive is left.
 */
export function packagePortable(effectDir, outputPath) {
    if (typeof effectDir !== 'string' || !effectDir.trim() || effectDir.includes('\0')) {
        throw new TypeError('packagePortable requires a non-empty effectDir string without NUL bytes')
    }
    if (typeof outputPath !== 'string' || !outputPath.trim() || outputPath.includes('\0')) {
        throw new TypeError('packagePortable requires a non-empty outputPath string without NUL bytes')
    }
    if (!isDirectory(effectDir)) {
        throw new Error(`Effect directory not found: ${effectDir}`)
    }
    if (isDirectory(outputPath)) {
        throw new Error(`Output path must not be a directory: ${outputPath}`)
    }
    const outputParent = path.dirname(path.resolve(outputPath))
    if (!isDirectory(outputParent)) {
        throw new Error(`Output parent directory not found: ${outputParent}`)
    }
    let archive
    const hasWorkspace = isRegularFile(path.join(effectDir, 'workspace.json'))
    const hasDefinition = isRegularFile(path.join(effectDir, 'definition.json'))
    if (hasWorkspace && hasDefinition) {
        throw new Error('Ambiguous package directory: contains both workspace.json and definition.json')
    }
    const dir = fs.realpathSync(effectDir)
    const previous = isRegularFile(outputPath)
        ? path.relative(dir, fs.realpathSync(outputPath)).split(path.sep).join('/')
        : null
    if (hasWorkspace) {
        const workspace = readWorkspaceDirectory(effectDir, previous)
        archive = Buffer.from(packWorkspace(workspace))
    } else {
        const parent = path.dirname(dir)
        const effectsRoot = path.join(REPO_ROOT, 'shaders', 'effects')
        const resolvedEffectsRoot = fs.existsSync(effectsRoot) ? fs.realpathSync(effectsRoot) : path.resolve(effectsRoot)
        if (path.dirname(parent) === resolvedEffectsRoot && collections.has(path.basename(parent))) {
            const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'noisemaker-collection-'))
            try {
                archive = zipEntries(packageEntries(collectionPackage(dir, temp)))
            } finally {
                fs.rmSync(temp, { recursive: true, force: true })
            }
        } else {
            archive = zipEntries(packageEntries(effectDir).filter(([name]) => name !== previous))
        }
    }
    const fd = fs.openSync(outputPath, 'w')
    try {
        let written = 0
        while (written < archive.length) written += fs.writeSync(fd, archive, written, archive.length - written)
        fs.closeSync(fd)
    } catch (error) {
        try { fs.closeSync(fd) } catch { /* closed already */ }
        fs.rmSync(outputPath, { force: true })
        throw error
    }
    return archive.length
}

export function parsePackagePortableArgs(argv = []) {
    if (!Array.isArray(argv)) {
        throw new TypeError('parsePackagePortableArgs requires an argument array')
    }
    for (let i = 0; i < argv.length; i++) {
        if (!Object.hasOwn(argv, i) || typeof argv[i] !== 'string') {
            throw new TypeError('CLI arguments must be strings')
        }
    }
    const positional = []
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]
        if (arg.startsWith('-')) {
            throw new Error(`Unknown option: ${arg}`)
        }
        if (!arg.trim()) {
            throw new Error('Package and output paths must be non-empty')
        }
        if (arg.includes('\0')) {
            throw new Error('Package and output paths must not contain NUL bytes')
        }
        positional.push(arg)
    }
    if (positional.length > 2) {
        throw new Error(`Unexpected extra argument: ${positional[2]}`)
    }
    const [effectArg, outputArg] = positional
    return {
        effectPath: path.resolve(effectArg ?? DEFAULT_EFFECT),
        outputPath: path.resolve(outputArg ?? DEFAULT_OUTPUT),
    }
}

function main(argv) {
    const { effectPath, outputPath } = parsePackagePortableArgs(argv)
    console.log('Packaging effect...')
    console.log('  → Creating ZIP archive...')
    const size = packagePortable(effectPath, outputPath)
    console.log('')
    console.log(`Effect packaged: ${outputPath} (${formatSize(size)})`)
    console.log('')
    console.log(`To import: Open Noisedeck → file → import effect from zip → Select ${outputPath}`)
}

export function isDirectEntry(argv1 = process.argv[1]) {
    if (typeof argv1 !== 'string' || !argv1) return false
    try {
        return fs.realpathSync(argv1) === fs.realpathSync(fileURLToPath(import.meta.url))
    } catch {
        return path.resolve(argv1) === fileURLToPath(import.meta.url)
    }
}

if (isDirectEntry()) {
    try {
        main(process.argv.slice(2))
    } catch (error) {
        console.error('Error:', extractErrorMessage(error))
        process.exit(1)
    }
}
