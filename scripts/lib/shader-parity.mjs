import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { validateDeclaredIncludes } from '../../shaders/src/portable/includes.js'
import fs from 'node:fs'
import path from 'node:path'
import { normalizePortableDefinition } from '../../shaders/src/portable/definition.js'
import {
    affectedParityEffectIds as affectedSources, registeredParityEffectIds, normalizeParityPath,
    canonicalSourceKey, effectDirectory, effectSourceFiles as collectEffectSources,
    paritySourceFiles as collectParitySources, PARITY_ATTESTATION_SCHEMA_VERSION,
} from './shader-parity-attestation.mjs'

// The legacy module is fingerprinted by the frozen performance collector.
// Current attestation callers use this entry point; its ordered hash exports
// replace the legacy copies while shared collection and validation stay frozen.
export * from './shader-parity-attestation.mjs'

const renderCasesPath = 'shaders/tests/fixtures/portable/render-cases.json'

function isPlainRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function defineOwn(target, key, value) {
    Object.defineProperty(target, key, {
        value,
        writable: true,
        enumerable: true,
        configurable: true,
    })
}

const OPTION_KEYS = ['effectsRoot', 'effectsTreeId']
const PARITY_CASE_OWN_KEYS = ['effects', 'meshInputs']

function snapshotOptions(options) {
    if (options === undefined || options === null) return {}
    if (!isPlainRecord(options)) {
        throw new TypeError('options must be a plain object')
    }
    const out = {}
    for (const key of OPTION_KEYS) {
        if (Object.hasOwn(options, key)) {
            defineOwn(out, key, options[key])
        }
    }
    return out
}

function copyArrayPreservingSparsity(list) {
    const out = new Array(list.length)
    for (let i = 0; i < list.length; i++) {
        if (Object.hasOwn(list, i)) out[i] = list[i]
    }
    return out
}

function snapshotParityCase(parityCase) {
    if (!isPlainRecord(parityCase)) return parityCase
    const out = {}
    const seen = new Set()
    for (const key of Object.keys(parityCase)) {
        seen.add(key)
        const value = parityCase[key]
        defineOwn(out, key, key === 'effects' && Array.isArray(value) ? copyArrayPreservingSparsity(value) : value)
    }
    for (const key of PARITY_CASE_OWN_KEYS) {
        if (!seen.has(key) && Object.hasOwn(parityCase, key)) {
            const value = parityCase[key]
            Object.defineProperty(out, key, {
                value: key === 'effects' && Array.isArray(value) ? copyArrayPreservingSparsity(value) : value,
                writable: true,
                enumerable: false,
                configurable: true,
            })
        }
    }
    return out
}

function denseOwnElements(list) {
    if (!Array.isArray(list)) return []
    const out = []
    for (let i = 0; i < list.length; i++) {
        if (Object.hasOwn(list, i)) out.push(list[i])
    }
    return out
}

// The collectors verify the supplied tree before we use its paths.
function sourceKey(repoRoot, options) {
    const root = ownProp(options, 'effectsRoot')
    const effects = root ? { explicit: true, effectsRoot: fs.realpathSync(root) } : null
    return file => canonicalSourceKey(repoRoot, file, effects)
}

function sortSourceFiles(repoRoot, files, options) {
    const key = sourceKey(repoRoot, options)
    return [...files]
        .map(file => [key(file), file])
        .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
        .map(([, file]) => file)
}

function sharedSources(repoRoot, effectId, options) {
    const file = path.join(effectDirectory(repoRoot, effectId, options), 'definition.json')
    if (!fs.existsSync(file)) return []
    const definition = JSON.parse(fs.readFileSync(file, 'utf8'))
    const diagnostics = []
    const includes = validateDeclaredIncludes(ownProp(definition, 'includes'), diagnostics)
    if (diagnostics.length) throw new Error(effectId + ': invalid includes: ' + diagnostics.map(d => d.message).join('; '))
    return includes.map(name => 'shaders/' + name)
}

function withSharedSources(repoRoot, files, effects, options) {
    const shared = [...new Set(effects.flatMap(id => sharedSources(repoRoot, id, options)))]
    if (shared.length && fs.existsSync(path.join(repoRoot, '.git'))) {
        execFileSync('git', ['ls-files', '--error-unmatch', '--', ...shared], { cwd: repoRoot, stdio: 'pipe' })
    }
    const sources = new Set(files)
    for (const name of shared) {
        const file = path.join(repoRoot, name)
        if (fs.realpathSync(file) !== file || !fs.statSync(file).isFile()) throw new Error('Invalid shared shader: ' + name)
        sources.add(file)
    }
    return sortSourceFiles(repoRoot, sources, options)
}

export function paritySourceFiles(repoRoot, parityCase, options = {}) {
    repoRoot = fs.realpathSync(repoRoot)
    const opts = snapshotOptions(options)
    const caseCopy = snapshotParityCase(parityCase)
    const collected = collectParitySources(repoRoot, caseCopy, opts)
    const effects = denseOwnElements(ownProp(caseCopy, 'effects'))
    return withSharedSources(repoRoot, collected, effects, opts)
}

export function effectSourceFiles(repoRoot, effectId, options = {}) {
    repoRoot = fs.realpathSync(repoRoot)
    const opts = snapshotOptions(options)
    return withSharedSources(repoRoot, collectEffectSources(repoRoot, effectId, opts), [effectId], opts)
}

export function affectedParityEffectIds(repoRoot, files, options = {}) {
    const opts = snapshotOptions(options)
    const ownFiles = Array.isArray(files) ? denseOwnElements(files) : files
    const affected = new Set(affectedSources(repoRoot, ownFiles, opts))
    const changed = new Set(ownFiles.map(normalizeParityPath).filter(file => file.startsWith('shaders/shared/')))
    if (changed.size) {
        for (const id of registeredParityEffectIds(repoRoot, opts)) {
            const file = path.join(effectDirectory(repoRoot, id, opts), 'parity-case.json')
            const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
            const effects = denseOwnElements(ownProp(parsed, 'effects'))
            if (effects.some(dep => sharedSources(repoRoot, dep, opts).some(name => changed.has(name)))) affected.add(id)
        }
    }
    return [...affected].sort()
}

// JSON formatting is not source behavior. Declaration order is: globals,
// choices and named passes retain insertion order through normalization.
function sourceBytes(file) {
    const bytes = fs.readFileSync(file)
    return file.endsWith('.json') ? Buffer.from(JSON.stringify(JSON.parse(bytes.toString('utf8')))) : bytes
}

function hashEntry(hash, name, bytes) {
    hash.update(name).update('\0').update(String(bytes.length)).update('\0').update(bytes).update('\0')
}

export function computeEffectSourceHash(repoRoot, effectId, options = {}) {
    repoRoot = fs.realpathSync(repoRoot)
    const opts = snapshotOptions(options)
    const hash = crypto.createHash('sha256')
    hashEntry(hash, 'schema', Buffer.from(String(PARITY_ATTESTATION_SCHEMA_VERSION)))
    const files = effectSourceFiles(repoRoot, effectId, opts)
    const key = sourceKey(repoRoot, opts)
    for (const file of files) {
        hashEntry(hash, key(file), sourceBytes(file))
    }
    return hash.digest('hex')
}

export function computeParitySourceHash(repoRoot, parityCase, options = {}) {
    repoRoot = fs.realpathSync(repoRoot)
    const opts = snapshotOptions(options)
    const caseCopy = snapshotParityCase(parityCase)
    const hash = crypto.createHash('sha256')
    const files = paritySourceFiles(repoRoot, caseCopy, opts)
    const effects = denseOwnElements(ownProp(caseCopy, 'effects'))
    const key = sourceKey(repoRoot, opts)
    hashEntry(hash, 'schema', Buffer.from(String(PARITY_ATTESTATION_SCHEMA_VERSION)))
    for (const file of files) {
        hashEntry(hash, key(file), sourceBytes(file))
    }
    hashEntry(hash, 'parity-case', Buffer.from(JSON.stringify(caseCopy)))
    const uniqueEffects = [...new Set(effects)].sort()
    for (const effectId of uniqueEffects) {
        const definitionPath = path.join(effectDirectory(repoRoot, effectId, opts), 'definition.json')
        if (fs.existsSync(definitionPath)) {
            const definition = JSON.parse(fs.readFileSync(definitionPath, 'utf8'))
            const normalized = normalizePortableDefinition(definition)
            hashEntry(hash, `normalized:${effectId}`, Buffer.from(JSON.stringify(normalized)))
        }
    }
    const casesFile = path.join(repoRoot, renderCasesPath)
    if (fs.existsSync(casesFile)) {
        const parsedCases = JSON.parse(fs.readFileSync(casesFile, 'utf8'))
        const cases = ownProp(parsedCases, 'cases')
        const policy = {}
        if (isPlainRecord(parsedCases)) {
            for (const [k, v] of Object.entries(parsedCases)) {
                if (k !== 'cases') defineOwn(policy, k, v)
            }
        }
        hashEntry(hash, 'render-policy', Buffer.from(JSON.stringify(policy)))
        for (const effectId of uniqueEffects) {
            const renderCase = ownProp(cases, effectId)
            if (!renderCase) throw new Error(`${effectId}: render case is missing`)
            hashEntry(hash, `render-case:${effectId}`, Buffer.from(JSON.stringify(renderCase)))
        }
    }
    return hash.digest('hex')
}
