#!/usr/bin/env node
/**
 * Generate the English base string catalog for effect-facing copy.
 *
 * Emits shaders/effects/strings.en.json — the canonical list of every
 * human-facing effect string (display name, description, parameter labels,
 * enum option labels, namespace labels), keyed by stable IDs derived from the
 * same identifiers the manifest uses. Translators copy this to
 * strings.<locale>.json and translate the values; partial files are fine
 * (missing keys fall back to English at runtime).
 *
 * This is additive: manifest.json and the definitions are untouched. The
 * catalog is loaded only when a consumer opts in via renderer.setLocale(...),
 * so no-locale behavior is unchanged.
 *
 * ID scheme (mirrors the manifest's `<namespace>/<dir>` keys):
 *   <ns>/<effect>                       -> effect display name
 *   <ns>/<effect>#desc                  -> description
 *   <ns>/<effect>.<paramId>             -> parameter label
 *   <ns>/<effect>.<paramId>.<choiceKey> -> enum option label
 *   @ns/<namespace>                     -> namespace label
 */

import { childPath } from './script-files.mjs'
import { readdirSync, readFileSync, realpathSync, writeFileSync, lstatSync } from 'fs'
import { resolve, dirname, join } from 'path'
import { fileURLToPath, pathToFileURL } from 'url'

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const PROJECT_ROOT = resolve(SCRIPT_DIR, '..', '..')
const EFFECTS_ROOT = join(PROJECT_ROOT, 'shaders', 'effects')
const OUTPUT_FILE = join(EFFECTS_ROOT, 'strings.en.json')

const NAMESPACES = [
    'abstract', 'classicNoisedeck', 'clouds', 'filter', 'filter3d', 'flows', 'fractals', 'materials',
    'mixer', 'nano', 'points', 'render', 'retro', 'scenery', 'synth', 'synth3d', 'tiles', 'vj', 'wacky',
]

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function safeString(value) {
    if (typeof value === 'string') return value
    if (typeof value === 'symbol') return value.toString()
    if (value === null || value === undefined) return ''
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

function extractErrorMessage(err) {
    if (err && (typeof err === 'object' || typeof err === 'function')) {
        try {
            const rawMsg = err instanceof Error ? err.message : ownProp(err, 'message')
            if (rawMsg !== undefined && rawMsg !== null) return safeString(rawMsg)
        } catch {
            // Fall through to safe formatting of err itself.
        }
    }
    return safeString(err)
}

function isRegularFile(targetPath) {
    try {
        return lstatSync(targetPath).isFile()
    } catch {
        return false
    }
}

function isDirectory(targetPath) {
    try {
        return lstatSync(targetPath).isDirectory()
    } catch {
        return false
    }
}

function defineOwn(target, key, value) {
    Object.defineProperty(target, key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
    })
}

// Derive a readable English default from an identifier when an effect provides
// no explicit label. This is the canonical English base — intentionally a touch
// nicer than any single consumer's ad-hoc rendering (e.g. it spaces "3d"), so
// the base is the source of truth rather than a mirror of one consumer.
function camelToSpaceCase(str) {
    const text = safeString(str)
    return text
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
        .replace(/3d/g, ' 3d')
        .toLowerCase()
}


function sortKeys(obj) {
    const sorted = {}
    for (const key of Object.keys(obj).sort()) {
        Object.defineProperty(sorted, key, {
            value: obj[key],
            enumerable: true,
            writable: true,
            configurable: true,
        })
    }
    return sorted
}

async function loadEffect(defFile, jsonFile) {
    if (isRegularFile(defFile)) {
        const mod = await import(pathToFileURL(defFile).href)
        const exported = mod.default
        if (!exported) return null
        return (typeof exported === 'function') ? new exported() : exported
    }
    if (isRegularFile(jsonFile)) {
        const parsed = JSON.parse(readFileSync(jsonFile, 'utf8'))
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
    }
    return null
}

function addParamStrings(catalog, effectId, globals) {
    if (!isRecord(globals)) return
    for (const [paramId, spec] of Object.entries(globals)) {
        if (!paramId.trim() || !isRecord(spec)) continue
        const ui = ownProp(spec, 'ui')
        // Only params with a visible control carry a user-facing label.
        if (!isRecord(ui) || ownProp(ui, 'control') === false || ownProp(ui, 'hidden')) continue
        const label = ownProp(ui, 'label')
        defineOwn(catalog, `${effectId}.${paramId}`, (typeof label === 'string' && label.trim()) ? label : camelToSpaceCase(paramId))

        // Enum options (skip null-valued section headers — cosmetic grouping).
        const choices = ownProp(spec, 'choices')
        if (isRecord(choices)) {
            for (const [choiceKey, value] of Object.entries(choices)) {
                if (value === null || !choiceKey.trim()) continue
                defineOwn(catalog, `${effectId}.${paramId}.${choiceKey}`, camelToSpaceCase(choiceKey))
            }
        }
    }
}

export async function buildCatalog(effectsRoot = EFFECTS_ROOT) {
    if (typeof effectsRoot !== 'string' || !effectsRoot.trim() || effectsRoot.includes('\0')) {
        throw new TypeError('effectsRoot must be a non-empty string without NUL bytes')
    }
    if (!isDirectory(effectsRoot)) {
        throw new Error(`effectsRoot must be an existing directory: ${effectsRoot}`)
    }
    const catalog = {}

    for (const namespace of NAMESPACES) {
        const nsDir = childPath(effectsRoot, namespace)
        if (!isDirectory(nsDir)) continue
        defineOwn(catalog, `@ns/${namespace}`, camelToSpaceCase(namespace))

        for (const entry of readdirSync(nsDir).sort()) {
            const effectDir = childPath(nsDir, entry)
            if (!isDirectory(effectDir)) continue
            const defFile = childPath(effectDir, 'definition.js')
            const jsonFile = childPath(effectDir, 'definition.json')
            if (!isRegularFile(defFile) && !isRegularFile(jsonFile)) continue

            const effectId = `${namespace}/${entry}`
            let eff
            try {
                eff = await loadEffect(defFile, jsonFile)
            } catch (err) {
                const msg = extractErrorMessage(err).split('\n')[0]
                console.error(`[strings] skipped ${effectId}: ${msg}`)
                continue
            }
            if (!isRecord(eff)) continue

            const name = ownProp(eff, 'name')
            const description = ownProp(eff, 'description')
            const globals = ownProp(eff, 'globals')
            defineOwn(catalog, effectId, (typeof name === 'string' && name.trim()) ? name : camelToSpaceCase(entry))
            if (typeof description === 'string' && description.trim()) defineOwn(catalog, `${effectId}#desc`, description)
            addParamStrings(catalog, effectId, globals)
        }
    }

    return sortKeys(catalog)
}

export function parseGenerateEffectStringsArgs(args = []) {
    if (!Array.isArray(args)) {
        throw new TypeError('parseGenerateEffectStringsArgs requires an argument array')
    }
    for (let i = 0; i < args.length; i++) {
        if (!Object.hasOwn(args, i) || typeof args[i] !== 'string') {
            throw new TypeError('parseGenerateEffectStringsArgs entries must be strings')
        }
    }
    if (args.length > 0) {
        throw new Error(`Unknown argument: ${args[0]}`)
    }
    return {}
}

async function main() {
    try {
        parseGenerateEffectStringsArgs(process.argv.slice(2))
    } catch (error) {
        console.error(extractErrorMessage(error))
        process.exit(2)
    }
    const catalog = await buildCatalog()
    writeFileSync(OUTPUT_FILE, JSON.stringify(catalog, null, 2) + '\n')
    console.log(`Generated ${OUTPUT_FILE} (${Object.keys(catalog).length} strings)`)
}

export function isDirectEntry(argv1 = process.argv[1]) {
    if (typeof argv1 !== 'string' || !argv1) return false
    try {
        return realpathSync(argv1) === realpathSync(fileURLToPath(import.meta.url))
    } catch {
        return false
    }
}

// Run only when invoked directly (so tests can import buildCatalog without writing).
if (isDirectEntry()) {
    main().catch((error) => {
        console.error(extractErrorMessage(error))
        process.exit(1)
    })
}
