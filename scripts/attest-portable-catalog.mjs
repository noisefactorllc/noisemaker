#!/usr/bin/env node
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
    computeFileHash,
    computeParitySourceHash,
    effectDirectory,
    registeredParityEffectIds,
    validateParityCase,
} from './lib/shader-parity.mjs'
import { readNearParityPolicy, validateRecordedParityAttestation } from './lib/shader-parity-near.mjs'

const baselineRelative = 'shaders/tests/fixtures/portable/catalog-baseline.json'
const USAGE = 'Usage: node scripts/attest-portable-catalog.mjs --write [--help]'

function isPlainRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function isDirectory(targetPath) {
    try {
        return fs.statSync(targetPath).isDirectory()
    } catch {
        return false
    }
}

function isRegularFile(targetPath) {
    try {
        return fs.statSync(targetPath).isFile()
    } catch {
        return false
    }
}

export function parseCliArgs(argv = process.argv.slice(2)) {
    if (!Array.isArray(argv)) {
        throw new TypeError('argv must be an array')
    }
    for (let i = 0; i < argv.length; i++) {
        if (!Object.hasOwn(argv, i) || typeof argv[i] !== 'string') {
            throw new TypeError('CLI arguments must be strings')
        }
    }
    let help = false
    let write = false
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]
        if (arg === '--help' || arg === '-h') {
            help = true
        } else if (arg === '--write') {
            if (write) throw new Error('Duplicate flag: --write')
            write = true
        } else {
            throw new Error(`Unknown argument: ${arg}`)
        }
    }
    if (!help && !write) {
        throw new Error(USAGE)
    }
    return { help, write }
}

function catalogIds(repoRoot) {
    const root = path.join(repoRoot, 'shaders/effects')
    assert.ok(isDirectory(root), `effects directory is missing: ${root}`)
    const ids = []
    for (const namespace of fs.readdirSync(root, { withFileTypes: true })) {
        if (!namespace.isDirectory()) continue
        for (const effect of fs.readdirSync(path.join(root, namespace.name), { withFileTypes: true })) {
            if (!effect.isDirectory()) continue
            const id = `${namespace.name}/${effect.name}`
            const dir = effectDirectory(repoRoot, id)
            if (['definition.js', 'definition.json'].some(file => isRegularFile(path.join(dir, file)))) ids.push(id)
        }
    }
    return ids.sort()
}

function prepareCatalog(repoRoot) {
    if (typeof repoRoot !== 'string' || !repoRoot.trim() || repoRoot.includes('\0')) {
        throw new TypeError('repoRoot must be a non-empty string without NUL bytes')
    }
    const baselinePath = path.join(repoRoot, baselineRelative)
    assert.ok(isRegularFile(baselinePath), `catalog baseline is missing: ${baselinePath}`)
    const baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8'))
    assert.ok(isPlainRecord(baseline), 'catalog baseline must be a JSON object')
    const ids = ownProp(baseline, 'effectIds')
    assert.ok(Array.isArray(ids) && ids.length > 0, 'baseline effectIds must be non-empty')
    for (let i = 0; i < ids.length; i++) {
        assert.ok(Object.hasOwn(ids, i) && typeof ids[i] === 'string', 'baseline effectIds entries must be strings')
    }
    assert.equal(new Set(ids).size, ids.length, 'baseline effectIds must not contain duplicates')
    for (const id of ids) effectDirectory(repoRoot, id)
    assert.deepEqual(catalogIds(repoRoot), [...ids].sort(), 'catalog ID set differs from the migration baseline')
    assert.deepEqual(registeredParityEffectIds(repoRoot), [...ids].sort(), 'parity case ID set differs from the migration baseline')
    const entries = [...ids].sort().map(effectId => {
        const dir = effectDirectory(repoRoot, effectId)
        assert.ok(isRegularFile(path.join(dir, 'definition.json')), `${effectId}: native catalog definition.json is missing`)
        const casePath = path.join(dir, 'parity-case.json')
        assert.ok(isRegularFile(casePath), `${effectId}: parity case is missing: ${casePath}`)
        const parityCase = JSON.parse(fs.readFileSync(casePath, 'utf8'))
        assert.ok(isPlainRecord(parityCase), `${effectId}: parity case must be a JSON object`)
        const errors = validateParityCase(parityCase, effectId)
        assert.equal(errors.length, 0, `${effectId}: ${errors.join('; ')}`)
        const caseEffects = ownProp(parityCase, 'effects')
        if (Array.isArray(caseEffects)) {
            for (let i = 0; i < caseEffects.length; i++) {
                const dependency = Object.hasOwn(caseEffects, i) ? caseEffects[i] : undefined
                assert.ok(ids.includes(dependency), `${effectId}: case dependency ${String(dependency)} is outside the baseline`)
            }
        }
        return {
            effectId, parityCase, casePath,
            sourceHash: computeParitySourceHash(repoRoot, parityCase),
            caseHash: computeFileHash(casePath),
        }
    })
    return { baselinePath, baselineHash: computeFileHash(baselinePath), entries }
}

/** Refresh the exact migration catalog through the existing per-effect GPU recorder. */
export function attestPortableCatalog(repoRoot) {
    const catalog = prepareCatalog(repoRoot)
    const recorder = path.join(repoRoot, 'scripts/attest-shader-parity.mjs')
    assert.ok(isRegularFile(recorder), `parity recorder is missing: ${recorder}`)
    const recorderHash = computeFileHash(recorder)
    const assertUnchanged = () => {
        assert.equal(computeFileHash(catalog.baselinePath), catalog.baselineHash, 'catalog changed during collection')
        assert.equal(computeFileHash(recorder), recorderHash, 'recorder changed during collection')
        assert.deepEqual(catalogIds(repoRoot), catalog.entries.map(entry => entry.effectId), 'catalog ID set changed during collection')
        assert.deepEqual(registeredParityEffectIds(repoRoot), catalog.entries.map(entry => entry.effectId), 'case ID set changed during collection')
        for (const entry of catalog.entries) {
            assert.equal(computeFileHash(entry.casePath), entry.caseHash, `${entry.effectId}: case changed during collection`)
            assert.equal(computeParitySourceHash(repoRoot, entry.parityCase), entry.sourceHash, `${entry.effectId}: sources changed during collection`)
        }
    }
    const completed = []
    const nearEffectIds = []
    const artifacts = []
    for (const entry of catalog.entries) {
        assertUnchanged()
        const result = spawnSync(process.execPath, [recorder, entry.effectId, '--write'], {
            cwd: repoRoot, encoding: 'utf8', timeout: 180_000, maxBuffer: 16 * 1024 * 1024,
        })
        assert.equal(result.status, 0,
            `${entry.effectId}: recorder failed (${result.error?.message ?? result.signal ?? result.status})\n${result.stdout ?? ''}${result.stderr ?? ''}`)
        const relative = `shaders/effects/${entry.effectId}/parity-attestation.json`
        const writtenPaths = (result.stdout ?? '').split(/\r?\n/).filter(line => line.startsWith('Wrote '))
            .map(line => line.slice(6).replaceAll('\\', '/'))
        assert.ok(writtenPaths.includes(relative), `${entry.effectId}: recorder did not write fresh evidence`)
        assertUnchanged()
        const attestationPath = path.join(repoRoot, relative)
        assert.ok(isRegularFile(attestationPath), `${entry.effectId}: parity attestation is missing: ${attestationPath}`)
        const attestation = JSON.parse(fs.readFileSync(attestationPath, 'utf8'))
        assert.ok(isPlainRecord(attestation), `${entry.effectId}: parity attestation must be a JSON object`)
        const c = entry.parityCase
        const nearPolicy = readNearParityPolicy(repoRoot, entry.effectId, c)
        const errors = validateRecordedParityAttestation(attestation, {
            effectId: entry.effectId, sourceHash: entry.sourceHash, caseHash: entry.caseHash,
            resolution: ownProp(c, 'resolution'), epsilon: ownProp(c, 'epsilon'),
            requireColorVariation: ownProp(c, 'requireColorVariation'), timeline: ownProp(c, 'timeline'), control: ownProp(c, 'control'),
            parityCase: c,
        }, nearPolicy)
        assert.equal(errors.length, 0, `${entry.effectId}: ${errors.join('; ')}`)
        if (ownProp(attestation, 'near')) nearEffectIds.push(entry.effectId)
        completed.push(entry.effectId)
        artifacts.push({ effectId: entry.effectId, sourceHash: entry.sourceHash, caseHash: entry.caseHash,
            path: relative, sha256: computeFileHash(attestationPath) })
    }
    assertUnchanged()
    return {
        completedEffectIds: completed,
        nearEffectIds,
        backendResults: { webgl2: { effectIds: [...completed] }, webgpu: { effectIds: [...completed] } },
        skipped: [], failed: [], artifacts,
    }
}

export function isDirectEntry(argv1 = process.argv[1]) {
    if (typeof argv1 !== 'string' || !argv1 || argv1.includes('\0')) return false
    const selfPath = fileURLToPath(import.meta.url)
    const entryPath = path.resolve(argv1)
    if (entryPath === selfPath) return true
    try {
        return fs.realpathSync(entryPath) === fs.realpathSync(selfPath)
    } catch {
        return false
    }
}

if (isDirectEntry()) {
    let options
    try {
        options = parseCliArgs(process.argv.slice(2))
    } catch (error) {
        console.error(error.message)
        if (!error.message.includes('Usage:')) console.error(USAGE)
        process.exit(2)
    }
    if (options.help) {
        console.log(USAGE)
        process.exit(0)
    }
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
    console.log(JSON.stringify(attestPortableCatalog(repoRoot), null, 2))
}
