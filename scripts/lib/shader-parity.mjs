import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { validateDeclaredIncludes } from '../../shaders/src/portable/includes.js'
import fs from 'node:fs'
import path from 'node:path'
import { normalizePortableDefinition } from '../../shaders/src/portable/definition.js'
import {
    affectedParityEffectIds as affectedSources, registeredParityEffectIds, normalizeParityPath,
    effectDirectory, effectSourceFiles as collectEffectSources,
    paritySourceFiles as collectParitySources, PARITY_ATTESTATION_SCHEMA_VERSION,
} from './shader-parity-attestation.mjs'

// The legacy module is fingerprinted by the frozen performance collector.
// Current attestation callers use this entry point; its ordered hash exports
// replace the legacy copies while shared collection and validation stay frozen.
export * from './shader-parity-attestation.mjs'

const renderCasesPath = 'shaders/tests/fixtures/portable/render-cases.json'

function sortSourceFiles(repoRoot, files) {
    return [...files]
        .map(file => [path.relative(repoRoot, file).split(path.sep).join('/'), file])
        .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
        .map(([, file]) => file)
}

function sharedSources(repoRoot, effectId, options) {
    const file = path.join(effectDirectory(repoRoot, effectId, options), 'definition.json')
    if (!fs.existsSync(file)) return []
    const definition = JSON.parse(fs.readFileSync(file, 'utf8'))
    const diagnostics = []
    const includes = validateDeclaredIncludes(definition.includes, diagnostics)
    if (diagnostics.length) throw new Error(effectId + ': invalid includes: ' + diagnostics.map(d => d.message).join('; '))
    return includes.map(name => 'shaders/' + name)
}

function withSharedSources(repoRoot, files, effects) {
    const shared = [...new Set(effects.flatMap(id => sharedSources(repoRoot, id)))]
    if (shared.length && fs.existsSync(path.join(repoRoot, '.git'))) {
        execFileSync('git', ['ls-files', '--error-unmatch', '--', ...shared], { cwd: repoRoot, stdio: 'pipe' })
    }
    const sources = new Set(files)
    for (const name of shared) {
        const file = path.join(repoRoot, name)
        if (fs.realpathSync(file) !== file || !fs.statSync(file).isFile()) throw new Error('Invalid shared shader: ' + name)
        sources.add(file)
    }
    return sortSourceFiles(repoRoot, sources)
}

export function paritySourceFiles(repoRoot, parityCase) {
    repoRoot = fs.realpathSync(repoRoot)
    return withSharedSources(repoRoot, collectParitySources(repoRoot, parityCase), parityCase.effects)
}

export function effectSourceFiles(repoRoot, effectId) {
    repoRoot = fs.realpathSync(repoRoot)
    return withSharedSources(repoRoot, collectEffectSources(repoRoot, effectId), [effectId])
}

export function affectedParityEffectIds(repoRoot, files, options = {}) {
    const affected = new Set(affectedSources(repoRoot, files, options))
    const changed = new Set(files.map(normalizeParityPath).filter(file => file.startsWith('shaders/shared/')))
    if (changed.size) {
        for (const id of registeredParityEffectIds(repoRoot, options)) {
            const file = path.join(effectDirectory(repoRoot, id, options), 'parity-case.json')
            const { effects } = JSON.parse(fs.readFileSync(file, 'utf8'))
            if (effects.some(dep => sharedSources(repoRoot, dep, options).some(name => changed.has(name)))) affected.add(id)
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

export function computeEffectSourceHash(repoRoot, effectId) {
    repoRoot = fs.realpathSync(repoRoot)
    const hash = crypto.createHash('sha256')
    hashEntry(hash, 'schema', Buffer.from(String(PARITY_ATTESTATION_SCHEMA_VERSION)))
    for (const file of effectSourceFiles(repoRoot, effectId)) {
        const relative = path.relative(repoRoot, file).split(path.sep).join('/')
        hashEntry(hash, relative, sourceBytes(file))
    }
    return hash.digest('hex')
}

export function computeParitySourceHash(repoRoot, parityCase) {
    repoRoot = fs.realpathSync(repoRoot)
    const hash = crypto.createHash('sha256')
    const files = paritySourceFiles(repoRoot, parityCase)
    hashEntry(hash, 'schema', Buffer.from(String(PARITY_ATTESTATION_SCHEMA_VERSION)))
    for (const file of files) {
        hashEntry(hash, path.relative(repoRoot, file).split(path.sep).join('/'), sourceBytes(file))
    }
    hashEntry(hash, 'parity-case', Buffer.from(JSON.stringify(parityCase)))
    for (const effectId of [...new Set(parityCase.effects)].sort()) {
        const definitionPath = path.join(effectDirectory(repoRoot, effectId), 'definition.json')
        if (fs.existsSync(definitionPath)) {
            const definition = JSON.parse(fs.readFileSync(definitionPath, 'utf8'))
            const normalized = normalizePortableDefinition(definition)
            hashEntry(hash, `normalized:${effectId}`, Buffer.from(JSON.stringify(normalized)))
        }
    }
    const casesFile = path.join(repoRoot, renderCasesPath)
    if (fs.existsSync(casesFile)) {
        const { cases, ...policy } = JSON.parse(fs.readFileSync(casesFile, 'utf8'))
        hashEntry(hash, 'render-policy', Buffer.from(JSON.stringify(policy)))
        for (const effectId of [...new Set(parityCase.effects)].sort()) {
            const renderCase = cases && typeof cases === 'object' && !Array.isArray(cases) && Object.hasOwn(cases, effectId)
                ? cases[effectId]
                : undefined
            if (!renderCase) throw new Error(`${effectId}: render case is missing`)
            hashEntry(hash, `render-case:${effectId}`, Buffer.from(JSON.stringify(renderCase)))
        }
    }
    return hash.digest('hex')
}
