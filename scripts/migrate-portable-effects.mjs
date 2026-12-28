#!/usr/bin/env node
/**
 * Generate each effect's definition.js from its definition.json, check that
 * the generated modules are current, and convert a legacy definition.js to
 * JSON.
 *
 *   node scripts/migrate-portable-effects.mjs [--effects-root <dir>]
 *       Write the definition.js of every effect that has a definition.json.
 *   node scripts/migrate-portable-effects.mjs --check [--effects-root <dir>]
 *       Fail, writing nothing, if regenerating would change a definition.js.
 *   node scripts/migrate-portable-effects.mjs --convert <namespace/effect>... [--effects-root <dir>]
 *       Write a definition.json for each effect from its own definition.js,
 *       then its generated definition.js. A conversion is refused unless the
 *       JSON reads back to the same complete metadata as the module it
 *       replaces: a computed value or a method has no JSON form.
 *
 * The export kind and class name of each effect come from the catalog
 * baseline (shaders/tests/fixtures/portable/catalog-baseline.json).
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import {
    EFFECTS_ROOT, baselineExportShapes, definedMethods, generateWrapper, instantiateCatalogDefinition, readDefinitionJson,
} from './lib/portable-catalog.mjs'
import { INERT_DIM_SPEC_KEYS } from '../shaders/src/portable/grammar.js'
import { toPortablePackage } from '../shaders/src/portable/definition.js'
import { definitionSchema } from '../shaders/tests/definition-schema.js'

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

function jsonEffects(effectsRoot) {
    if (!isDirectory(effectsRoot)) {
        throw new Error(`effectsRoot is not a directory: ${effectsRoot}`)
    }
    const found = []
    for (const namespace of fs.readdirSync(effectsRoot, { withFileTypes: true })) {
        if (!namespace.isDirectory()) continue
        for (const effect of fs.readdirSync(path.join(effectsRoot, namespace.name), { withFileTypes: true })) {
            const directory = path.join(effectsRoot, namespace.name, effect.name)
            const defJsonPath = path.join(directory, 'definition.json')
            if (effect.isDirectory() && isRegularFile(defJsonPath)) {
                found.push({ effectId: `${namespace.name}/${effect.name}`, directory })
            }
        }
    }
    return found.sort((a, b) => (a.effectId < b.effectId ? -1 : a.effectId > b.effectId ? 1 : 0))
}

export const EFFECT_ID_PATTERN = /^[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/

function isPlainRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function ownOr(obj, key, fallback) {
    const value = ownProp(obj, key)
    return value === undefined ? fallback : value
}

function formatValue(value) {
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

function resolveEffectDirectory(effectsRoot, effectId) {
    if (typeof effectId !== 'string' || !EFFECT_ID_PATTERN.test(effectId)) {
        throw new Error(`${formatValue(effectId)}: invalid effect ID (expected <namespace>/<effect>)`)
    }
    const root = path.resolve(effectsRoot)
    const directory = path.resolve(root, ...effectId.split('/'))
    const relative = path.relative(root, directory)
    if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
        throw new Error(`${effectId}: effect path escapes effects root`)
    }
    return directory
}

/** The generated module of the effect at `directory`. */
export function wrapperFor(effectId, directory, shapes) {
    if (typeof effectId !== 'string' || !effectId.trim() || effectId.includes('\0')) {
        throw new TypeError('wrapperFor requires a non-empty effectId string without NUL bytes')
    }
    if (typeof directory !== 'string' || !directory.trim() || directory.includes('\0')) {
        throw new TypeError('wrapperFor requires a non-empty directory string without NUL bytes')
    }
    if (!shapes || typeof shapes.get !== 'function') {
        throw new Error(`${effectId}: shapes map is required`)
    }
    const shape = shapes.get(effectId)
    if (!isPlainRecord(shape)) throw new Error(`${effectId}: no export kind is recorded for it`)
    if (!isDirectory(directory)) {
        throw new Error(`${effectId}: effect directory not found: ${directory}`)
    }
    const read = readDefinitionJson(directory, { catalog: true })
    if (read.diagnostics.length) throw Object.assign(new Error(`${effectId}: definition.json does not load`), { diagnostics: read.diagnostics })
    return generateWrapper({ ...shape, definition: read.definition })
}

/**
 * The effects whose definition.js differs from the module generated from
 * their definition.json, as { effectId, file, expected }.
 */
export function wrapperDrift(options = {}) {
    if (options != null && (typeof options !== 'object' || Array.isArray(options))) {
        throw new TypeError('wrapperDrift options must be an object')
    }
    const opts = isPlainRecord(options) ? options : {}
    const effectsRoot = ownOr(opts, 'effectsRoot', EFFECTS_ROOT)
    const rawShapes = ownProp(opts, 'shapes')
    const shapes = rawShapes === undefined ? baselineExportShapes().shapes : rawShapes
    if (typeof effectsRoot !== 'string' || !effectsRoot.trim() || effectsRoot.includes('\0')) {
        throw new TypeError('effectsRoot must be a non-empty string without NUL bytes')
    }
    if (!shapes || typeof shapes.get !== 'function') {
        throw new Error('shapes map is required')
    }
    const drift = []
    for (const { effectId, directory } of jsonEffects(effectsRoot)) {
        const expected = wrapperFor(effectId, directory, shapes)
        const file = path.join(directory, 'definition.js')
        const fileStat = statOrNull(file)
        if (fileStat && !fileStat.isFile()) {
            throw new Error(`${effectId}: definition.js must be a regular file`)
        }
        const actual = fileStat ? fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n') : null
        if (actual !== expected) drift.push({ effectId, file, expected })
    }
    return drift
}

/** Write the generated definition.js of every effect that has a definition.json. */
export function writeWrappers(options = {}) {
    const drift = wrapperDrift(options ?? {})
    for (const { file, expected } of drift) fs.writeFileSync(file, expected)
    return drift.map(entry => entry.effectId)
}

const CONSTRUCTOR = '    constructor(config = {}) {\n'
const RECORD = 'noisemaker:effectConfigKeys'

/**
 * The keys of the config that each effect's module gives the Effect
 * constructor, by effect ID. A key the Effect does not keep is not in its
 * metadata, so a conversion that compared metadata alone would drop it. The
 * modules run in a copy of the tree whose Effect records each config.
 */
async function effectConfigKeys(effectsRoot, ids) {
    const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'portable-convert-'))
    try {
        fs.cpSync(path.resolve(effectsRoot, '..', 'src'), path.join(sandbox, 'shaders/src'), { recursive: true })
        fs.cpSync(effectsRoot, path.join(sandbox, 'shaders/effects'), { recursive: true })
        const share = path.resolve(effectsRoot, '..', '..', 'share')
        if (fs.existsSync(share)) fs.cpSync(share, path.join(sandbox, 'share'), { recursive: true })
        const effectJs = path.join(sandbox, 'shaders/src/runtime/effect.js')
        const source = fs.readFileSync(effectJs, 'utf8').replace(/\r\n/g, '\n')
        if (!source.includes(CONSTRUCTOR)) throw new Error('shaders/src/runtime/effect.js: the Effect constructor is not where --convert records its config')
        fs.writeFileSync(effectJs, source.replace(CONSTRUCTOR, `${CONSTRUCTOR}        globalThis[${JSON.stringify(RECORD)}]?.push([this, Object.keys(config)])\n`))
        const found = new Map()
        for (const effectId of ids) {
            const records = []
            globalThis[RECORD] = records
            const exported = (await import(pathToFileURL(path.join(sandbox, 'shaders/effects', ...effectId.split('/'), 'definition.js')).href)).default
            const instance = typeof exported === 'function' ? new exported() : exported
            const keys = records.find(([made]) => made === instance)?.[1] ?? []
            const kept = new Set(Object.getOwnPropertyNames(instance))
            found.set(effectId, keys.filter(key => !kept.has(key)))
        }
        return found
    } finally {
        delete globalThis[RECORD]
        fs.rmSync(sandbox, { recursive: true, force: true })
    }
}

/**
 * What a module holds that its metadata does not, so that a definition.json
 * cannot: named exports beside the default one, static members of an exported
 * class, accessors on the effect's class, and own properties of the effect
 * that are not enumerable, other than its declared starter.
 */
export function unheldMembers(module, exported, instance) {
    const held = []
    if (module && (typeof module === 'object' || typeof module === 'function')) {
        held.push(...Object.keys(module).filter(name => name !== 'default').map(name => `the named export ${name}`))
    }
    if (typeof exported === 'function') {
        held.push(...Reflect.ownKeys(exported).filter(name => !['length', 'name', 'prototype'].includes(name)).map(name => `the static member ${String(name)}`))
    }
    if (!instance || (typeof instance !== 'object' && typeof instance !== 'function')) {
        return held
    }
    const chain = []
    for (let proto = Object.getPrototypeOf(instance); proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) chain.push(proto)
    for (const proto of chain.slice(0, -1)) {
        for (const name of Reflect.ownKeys(proto)) {
            const descriptor = Object.getOwnPropertyDescriptor(proto, name)
            if (descriptor?.get || descriptor?.set) held.push(`the accessor ${String(name)}`)
        }
    }
    const enumerable = new Set(Object.keys(instance))
    for (const name of Reflect.ownKeys(instance)) {
        const descriptor = Object.getOwnPropertyDescriptor(instance, name)
        if (descriptor?.get || descriptor?.set) held.push(`the accessor ${String(name)}`)
        else if (!enumerable.has(name) && name !== 'starter') held.push(`the hidden property ${String(name)}`)
    }
    return held
}

/**
 * Convert the legacy definition.js of each effect to a definition.json and
 * its generated definition.js. Refuses, writing nothing for that effect,
 * unless the JSON reads back to the same complete metadata and the same
 * declared starter, unless the Effect keeps every key of its config, and
 * unless the module holds nothing that its metadata does not (unheldMembers).
 */
export function stripInertDimKeys(declaration) {
    const copy = JSON.parse(JSON.stringify(declaration))
    const scrub = (spec, dimensions) => {
        if (!isPlainRecord(spec)) return
        for (const dimension of dimensions) {
            const dim = ownProp(spec, dimension)
            if (!isPlainRecord(dim)) continue
            for (const key of INERT_DIM_SPEC_KEYS) delete dim[key]
        }
    }
    const textures = ownProp(copy, 'textures')
    if (isPlainRecord(textures)) {
        for (const tex of Object.values(textures)) scrub(tex, ['width', 'height', 'depth'])
    }
    const textures3d = ownProp(copy, 'textures3d')
    if (isPlainRecord(textures3d)) {
        for (const tex of Object.values(textures3d)) scrub(tex, ['width', 'height', 'depth'])
    }
    const passes = ownProp(copy, 'passes')
    if (Array.isArray(passes) || isPlainRecord(passes)) {
        for (const pass of Object.values(passes)) {
            scrub(ownProp(pass, 'viewport'), ['width', 'height'])
        }
    }
    return copy
}

export async function convertEffects(ids, options = {}) {
    if (!Array.isArray(ids)) throw new Error('ids must be an array of <namespace>/<effect> strings')
    if (options !== undefined && options !== null && (typeof options !== 'object' || Array.isArray(options))) {
        throw new TypeError('convertEffects options must be a plain object')
    }
    const opts = isPlainRecord(options) ? options : {}
    const effectsRoot = ownOr(opts, 'effectsRoot', EFFECTS_ROOT)
    const rawShapes = ownProp(opts, 'shapes')
    const shapes = rawShapes === undefined ? baselineExportShapes().shapes : rawShapes
    if (typeof effectsRoot !== 'string' || !effectsRoot.trim() || effectsRoot.includes('\0')) {
        throw new TypeError('effectsRoot must be a non-empty string without NUL bytes')
    }
    if (!shapes || typeof shapes.get !== 'function') throw new Error('shapes map is required')
    if (!isDirectory(effectsRoot)) {
        throw new Error(`effectsRoot is not a directory: ${effectsRoot}`)
    }
    if (ids.length === 0) return []
    const resolvedDirs = new Map()
    for (let i = 0; i < ids.length; i++) {
        if (!Object.hasOwn(ids, i)) {
            throw new Error(`${formatValue(undefined)}: invalid effect ID (expected <namespace>/<effect>)`)
        }
        const effectId = ids[i]
        const directory = resolveEffectDirectory(effectsRoot, effectId)
        if (resolvedDirs.has(effectId)) {
            throw new Error(`Duplicate effect ID: ${effectId}`)
        }
        resolvedDirs.set(effectId, directory)
    }
    const converted = []
    for (const effectId of ids) {
        const directory = resolvedDirs.get(effectId)
        const jsonFile = path.join(directory, 'definition.json')
        if (fs.existsSync(jsonFile)) throw new Error(`${effectId}: already has a definition.json`)
        const shape = shapes.get(effectId)
        if (!isPlainRecord(shape)) throw new Error(`${effectId}: no export kind is recorded for it`)
        if (!isDirectory(directory)) {
            throw new Error(`${effectId}: effect directory not found`)
        }
        const jsFile = path.join(directory, 'definition.js')
        if (!isRegularFile(jsFile)) {
            throw new Error(`${effectId}: definition.js must be a regular file`)
        }
    }
    const unkept = await effectConfigKeys(
        effectsRoot,
        ids.filter(effectId => !fs.existsSync(path.join(resolvedDirs.get(effectId), 'definition.json')))
    )
    for (const effectId of ids) {
        const directory = resolvedDirs.get(effectId)
        const jsonFile = path.join(directory, 'definition.json')
        if (fs.existsSync(jsonFile)) throw new Error(`${effectId}: already has a definition.json`)
        const shape = shapes.get(effectId)
        if (!isPlainRecord(shape)) throw new Error(`${effectId}: no export kind is recorded for it`)
        const module = await import(pathToFileURL(path.join(directory, 'definition.js')).href)
        const exported = module.default
        const instance = typeof exported === 'function' ? new exported() : exported
        const methods = definedMethods(instance)
        if (methods.length) throw new Error(`${effectId}: its class defines ${methods.join(', ')}, which a definition.json does not hold, so it is not converted`)
        const unheld = unheldMembers(module, exported, instance)
        if (unheld.length) throw new Error(`${effectId}: its module has ${unheld.join(', ')}, which a definition.json does not hold, so it is not converted`)
        const dropped = unkept.get(effectId) ?? []
        if (dropped.length) throw new Error(`${effectId}: its Effect config holds ${dropped.join(', ')}, which the effect does not keep, so it is not converted`)
        const before = stripInertDimKeys(definitionSchema(instance))
        // The version 2 package of the definition, which Shade's reader and
        // the engine's loader both read in full.
        const json = toPortablePackage(JSON.parse(JSON.stringify(before)))
        // Deprecated parameter names, which the catalog context keeps.
        if (before.paramAliases !== undefined) json.paramAliases = before.paramAliases
        // The declared starter, which the Effect keeps out of its schema.
        if (typeof instance.starter === 'boolean') json.starter = instance.starter
        fs.writeFileSync(jsonFile, `${JSON.stringify(json, null, 4)}\n`)
        // Until the module is written, a failure of any kind takes the
        // definition.json back out.
        let wrapper
        try {
            const read = readDefinitionJson(directory, { catalog: true })
            const after = read.diagnostics.length ? null : instantiateCatalogDefinition({ definition: read.definition, ...shape })
            if (!after || !isDeepStrictEqual(definitionSchema(after), before) || after.starter !== instance.starter) {
                throw Object.assign(new Error(`${effectId}: its definition.json does not load as the same effect, so it is not converted`), { diagnostics: read.diagnostics })
            }
            wrapper = generateWrapper({ definition: read.definition, ...shape })
        } catch (error) {
            fs.rmSync(jsonFile, { force: true })
            throw error
        }
        fs.writeFileSync(path.join(directory, 'definition.js'), wrapper)
        converted.push(effectId)
    }
    return converted
}

export function parseMigratePortableArgs(argv = []) {
    if (!Array.isArray(argv)) {
        throw new TypeError('parseMigratePortableArgs requires an argument array')
    }
    for (let i = 0; i < argv.length; i++) {
        if (!Object.hasOwn(argv, i) || typeof argv[i] !== 'string') {
            throw new TypeError('CLI arguments must be strings')
        }
    }
    let effectsRoot = EFFECTS_ROOT
    let seenEffectsRoot = false
    let check = false
    const convert = []
    let converting = false
    for (let index = 0; index < argv.length; index++) {
        const arg = argv[index]
        if (arg === '--check') {
            if (check) throw new Error('--check may only be passed once')
            check = true
        } else if (arg === '--effects-root' || arg.startsWith('--effects-root=')) {
            if (seenEffectsRoot) throw new Error('--effects-root may only be passed once')
            const value = arg === '--effects-root'
                ? (index + 1 < argv.length && Object.hasOwn(argv, index + 1) ? argv[++index] : undefined)
                : arg.slice('--effects-root='.length)
            if (typeof value !== 'string' || !value.trim() || value.startsWith('-')) {
                throw new Error('--effects-root needs a directory')
            }
            if (value.includes('\0')) {
                throw new Error('--effects-root path must not contain NUL bytes')
            }
            seenEffectsRoot = true
            effectsRoot = path.resolve(value)
        } else if (arg === '--convert') {
            if (converting) throw new Error('--convert may only be passed once')
            converting = true
            while (
                index + 1 < argv.length &&
                Object.hasOwn(argv, index + 1) &&
                typeof argv[index + 1] === 'string' &&
                !argv[index + 1].startsWith('-')
            ) {
                const next = argv[++index]
                if (!next.trim()) throw new Error('--convert effect IDs must be non-empty')
                if (next.includes('\0')) throw new Error('--convert effect IDs must not contain NUL bytes')
                if (!EFFECT_ID_PATTERN.test(next)) {
                    throw new Error(`${next}: invalid effect ID (expected <namespace>/<effect>)`)
                }
                if (convert.includes(next)) {
                    throw new Error(`Duplicate effect ID: ${next}`)
                }
                convert.push(next)
            }
        } else throw new Error(`unknown argument ${arg}`)
    }
    // A conversion names its effects, and is not a check.
    if (converting && !convert.length) throw new Error('--convert needs one or more <namespace/effect> IDs')
    if (converting && check) throw new Error('--convert and --check are separate runs')
    return { effectsRoot, check, convert }
}

async function main(argv) {
    const { effectsRoot, check, convert } = parseMigratePortableArgs(argv)
    if (convert.length) {
        const converted = await convertEffects(convert, { effectsRoot })
        console.log(`Converted ${converted.join(', ')}`)
        return 0
    }
    if (check) {
        const drift = wrapperDrift({ effectsRoot })
        for (const { effectId } of drift) console.error(`  FAIL: ${effectId}: definition.js is not the module generated from definition.json`)
        if (drift.length) {
            console.error('Run node scripts/migrate-portable-effects.mjs to regenerate them.')
            return 1
        }
        console.log('Every generated definition.js is current')
        return 0
    }
    const written = writeWrappers({ effectsRoot })
    console.log(written.length ? `Regenerated ${written.join(', ')}` : 'Every generated definition.js is current')
    return 0
}

export function isDirectEntry(argv1 = process.argv[1]) {
    if (typeof argv1 !== 'string' || !argv1 || argv1.includes('\0')) return false
    try {
        return fs.realpathSync(argv1) === fs.realpathSync(fileURLToPath(import.meta.url))
    } catch {
        return path.resolve(argv1) === fileURLToPath(import.meta.url)
    }
}

if (isDirectEntry()) {
    main(process.argv.slice(2)).then(code => process.exit(code), error => {
        const message = error && typeof error === 'object' && typeof error.message === 'string'
            ? error.message
            : formatValue(error)
        console.error('Error:', message)
        const diagnostics = error && typeof error === 'object' && Array.isArray(error.diagnostics)
            ? error.diagnostics
            : []
        for (const entry of diagnostics) {
            if (!isPlainRecord(entry)) continue
            console.error(`  ${formatValue(ownProp(entry, 'path'))}: ${formatValue(ownProp(entry, 'message'))} (${formatValue(ownProp(entry, 'code'))})`)
        }
        process.exit(1)
    })
}
