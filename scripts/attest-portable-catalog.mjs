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
} from './lib/shader-parity-attestation.mjs'
import { readNearParityPolicy, validateRecordedParityAttestation } from './lib/shader-parity-near.mjs'

const baselineRelative = 'shaders/tests/fixtures/portable/catalog-baseline.json'

function catalogIds(repoRoot) {
    const root = path.join(repoRoot, 'shaders/effects')
    const ids = []
    for (const namespace of fs.readdirSync(root, { withFileTypes: true })) {
        if (!namespace.isDirectory()) continue
        for (const effect of fs.readdirSync(path.join(root, namespace.name), { withFileTypes: true })) {
            if (!effect.isDirectory()) continue
            const id = `${namespace.name}/${effect.name}`
            const dir = effectDirectory(repoRoot, id)
            if (['definition.js', 'definition.json'].some(file => fs.existsSync(path.join(dir, file)))) ids.push(id)
        }
    }
    return ids.sort()
}

function prepareCatalog(repoRoot) {
    const baselinePath = path.join(repoRoot, baselineRelative)
    const baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8'))
    const ids = baseline.effectIds
    assert.ok(Array.isArray(ids) && ids.length > 0, 'baseline effectIds must be non-empty')
    assert.equal(new Set(ids).size, ids.length, 'baseline effectIds must not contain duplicates')
    for (const id of ids) effectDirectory(repoRoot, id)
    assert.deepEqual(catalogIds(repoRoot), [...ids].sort(), 'catalog ID set differs from the migration baseline')
    assert.deepEqual(registeredParityEffectIds(repoRoot), [...ids].sort(), 'parity case ID set differs from the migration baseline')
    const entries = [...ids].sort().map(effectId => {
        const dir = effectDirectory(repoRoot, effectId)
        assert.ok(fs.existsSync(path.join(dir, 'definition.json')), `${effectId}: native catalog definition.json is missing`)
        const casePath = path.join(dir, 'parity-case.json')
        const parityCase = JSON.parse(fs.readFileSync(casePath, 'utf8'))
        const errors = validateParityCase(parityCase, effectId)
        assert.equal(errors.length, 0, `${effectId}: ${errors.join('; ')}`)
        for (const dependency of parityCase.effects) {
            assert.ok(ids.includes(dependency), `${effectId}: case dependency ${dependency} is outside the baseline`)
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
        const writtenPaths = result.stdout.split(/\r?\n/).filter(line => line.startsWith('Wrote '))
            .map(line => line.slice(6).replaceAll('\\', '/'))
        assert.ok(writtenPaths.includes(relative), `${entry.effectId}: recorder did not write fresh evidence`)
        assertUnchanged()
        const attestationPath = path.join(repoRoot, relative)
        const attestation = JSON.parse(fs.readFileSync(attestationPath, 'utf8'))
        const c = entry.parityCase
        const nearPolicy = readNearParityPolicy(repoRoot, entry.effectId, c)
        const errors = validateRecordedParityAttestation(attestation, {
            effectId: entry.effectId, sourceHash: entry.sourceHash, caseHash: entry.caseHash,
            resolution: c.resolution, epsilon: c.epsilon,
            requireColorVariation: c.requireColorVariation, timeline: c.timeline, control: c.control,
            parityCase: c,
        }, nearPolicy)
        assert.equal(errors.length, 0, `${entry.effectId}: ${errors.join('; ')}`)
        if (attestation.near) nearEffectIds.push(entry.effectId)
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

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    if (process.argv.length !== 3 || process.argv[2] !== '--write') {
        throw new Error('Usage: node scripts/attest-portable-catalog.mjs --write')
    }
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
    console.log(JSON.stringify(attestPortableCatalog(repoRoot), null, 2))
}
