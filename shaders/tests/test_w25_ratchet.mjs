#!/usr/bin/env node
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { compareCatalog, pins } from '../../scripts/audit-portable-migration.mjs'
import {
    BASELINE_RELATIVE,
    D23_OUTCOMES,
    REPO_ROOT,
    W25_WAVES_RELATIVE,
    WAVE_A_IDS,
    WAVE_E_IDS,
    computeW25ScopeAndWaves,
    effectSharedShaderFiles,
    evaluateCheckResults,
    findLastBoundaryCommit,
    readW25Waves,
    validateW25Ratchet,
    verifyAwaitingReplacement,
} from '../../scripts/lib/w25-waves.mjs'
import { checkW25WavesFile } from '../scripts/generate-w25-waves.mjs'

const MUTATIONS_DIR = path.join(REPO_ROOT, 'shaders/tests/fixtures/w25/mutations')

function readMutation(name) {
    return JSON.parse(fs.readFileSync(path.join(MUTATIONS_DIR, name), 'utf8'))
}

function git(cwd, args) {
    return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim()
}

function initTempGitRepo(prefix) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
    git(dir, ['init', '-b', '2.x'])
    git(dir, ['config', 'user.name', 'Test Author'])
    git(dir, ['config', 'user.email', 'test@example.com'])
    return dir
}

function writeJson(file, value) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`)
}

test('W25 wave file matches regenerated 2.x scope sets, D23 outcomes, and wave membership', async () => {
    const check = await checkW25WavesFile(REPO_ROOT, W25_WAVES_RELATIVE)
    assert.equal(check.ok, true, check.reason)

    const cli = spawnSync(process.execPath, [path.join(REPO_ROOT, 'shaders/scripts/generate-w25-waves.mjs'), '--check'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
    })
    assert.equal(cli.status, 0, cli.stderr || cli.stdout)

    const doc = readW25Waves(REPO_ROOT)
    assert.equal(doc.through, null)
    assert.deepEqual(doc.awaiting, [])
    assert.deepEqual(doc.expectedFailures, {})
    assert.deepEqual(doc.waves.A, [...WAVE_A_IDS].sort())
    assert.deepEqual(doc.waves.D, [...D23_OUTCOMES.portToCore].sort())
    assert.deepEqual(doc.waves.E, [...WAVE_E_IDS].sort())

    // D23 excluded effects appear in no wave.
    const excluded = new Set([
        ...Object.keys(D23_OUTCOMES.merge),
        ...D23_OUTCOMES.offload,
        ...D23_OUTCOMES.retire,
    ])
    const allWaveMembers = Object.values(doc.waves).flat()
    const waveSet = new Set(allWaveMembers)
    assert.equal(waveSet.size, allWaveMembers.length, 'each wave member appears at most once')
    for (const id of excluded) {
        assert.equal(waveSet.has(id), false, `D23 excluded effect ${id} must not be in any wave`)
    }
    assert.equal(
        waveSet.size + excluded.size,
        doc.scopeSets.coordinatesAndTiling.length,
        'waves plus D23 exclusions cover the entire catalog',
    )

    // Live ratchet check passes on committed tree.
    const problems = await validateW25Ratchet(REPO_ROOT)
    assert.deepEqual(problems, [])

    // Mutating a scope set causes validateW25Ratchet to fail.
    const mutated = structuredClone(doc)
    mutated.scopeSets.camera = mutated.scopeSets.camera.slice(1)
    const driftProblems = await validateW25Ratchet(REPO_ROOT, { waveFile: mutated })
    assert.ok(driftProblems.some((p) => /scopeSets differs/.test(p)), `expected scope drift failure, got: ${driftProblems}`)

    // Recomputing scope sets directly agrees with file.
    const recomputed = await computeW25ScopeAndWaves(REPO_ROOT)
    assert.deepEqual(doc.scopeSets, recomputed.scopeSets)
    assert.deepEqual(doc.d23, recomputed.d23)
    assert.deepEqual(doc.waves, recomputed.waves)
})

test('mutation fixture 1: fails when a check fails on an ID outside its expected-failure set', async () => {
    const fixture = readMutation('unexpected-failure.json')
    const problems = evaluateCheckResults(fixture.waveFile, fixture.checkFailures)
    assert.ok(
        problems.some((p) => new RegExp(fixture.expectedErrorMatch).test(p)),
        `expected failure matching ${fixture.expectedErrorMatch}, got: ${problems.join('; ')}`,
    )

    // Expected failure alone passes.
    const allowedProblems = evaluateCheckResults(fixture.waveFile, { noiseRange: ['synth/noise'] })
    assert.deepEqual(allowedProblems, [])
})

test('mutation fixture 2: fails when expectedFailures grows since last boundary, with new-set and main-merge exemptions', async () => {
    const fixture = readMutation('ratchet-growth.json')
    const dir = initTempGitRepo('w25-ratchet-growth-')
    try {
        writeJson(path.join(dir, W25_WAVES_RELATIVE), fixture.boundaryWaveFile)
        writeJson(path.join(dir, BASELINE_RELATIVE), { explainedDifferences: [] })
        git(dir, ['add', '.'])
        git(dir, ['commit', '-m', 'Initial W25 boundary'])
        const boundarySha = git(dir, ['rev-parse', 'HEAD'])
        assert.equal(findLastBoundaryCommit(dir), boundarySha)

        // Mutate existing set by adding filter/edge -> must fail.
        writeJson(path.join(dir, W25_WAVES_RELATIVE), fixture.mutatedWaveFile)
        git(dir, ['add', W25_WAVES_RELATIVE])
        git(dir, ['commit', '-m', 'Grow existing expectedFailures set'])

        const growthProblems = await validateW25Ratchet(dir, { skipScopeCheck: true, mainRef: 'main' })
        assert.ok(
            growthProblems.some((p) => new RegExp(fixture.expectedErrorMatch).test(p)),
            `expected ratchet growth failure, got: ${growthProblems.join('; ')}`,
        )

        // Adding a brand-new check set that did not exist at boundary -> exempt (passes).
        writeJson(path.join(dir, W25_WAVES_RELATIVE), fixture.newCheckSetWaveFile)
        git(dir, ['add', W25_WAVES_RELATIVE])
        git(dir, ['commit', '-m', 'Add new check set'])
        const newSetProblems = await validateW25Ratchet(dir, { skipScopeCheck: true, mainRef: 'main' })
        assert.deepEqual(newSetProblems, [])

        // Create a main branch with an added effect commit and merge it into 2.x.
        git(dir, ['checkout', '-b', 'main', boundarySha])
        fs.mkdirSync(path.join(dir, 'shaders/effects/filter/fromMain'), { recursive: true })
        fs.writeFileSync(path.join(dir, 'shaders/effects/filter/fromMain/definition.json'), '{"name":"fromMain"}\n')
        git(dir, ['add', 'shaders/effects/filter/fromMain/definition.json'])
        git(dir, ['commit', '-m', 'Add filter/fromMain on main'])
        const mainCommit = git(dir, ['rev-parse', 'HEAD'])

        git(dir, ['checkout', '2.x'])
        git(dir, ['merge', '--no-ff', '--no-commit', 'main'])
        const mergedWave = structuredClone(fixture.newCheckSetWaveFile)
        mergedWave.expectedFailures.tiling = ['filter/blur', 'filter/fromMain']
        writeJson(path.join(dir, W25_WAVES_RELATIVE), mergedWave)
        writeJson(path.join(dir, BASELINE_RELATIVE), {
            explainedDifferences: [
                { effectId: 'filter/fromMain', change: 'added', commit: mainCommit },
            ],
        })
        git(dir, ['add', '.'])
        git(dir, ['commit', '-m', 'Merge main with explained addition'])

        const explainedProblems = await validateW25Ratchet(dir, { skipScopeCheck: true, mainRef: 'main' })
        assert.deepEqual(explainedProblems, [])

        // Without explainedDifferences entry, the same main addition fails.
        writeJson(path.join(dir, BASELINE_RELATIVE), { explainedDifferences: [] })
        const unexplainedProblems = await validateW25Ratchet(dir, { skipScopeCheck: true, mainRef: 'main' })
        assert.ok(
            unexplainedProblems.some((p) => /expectedFailures\.tiling added filter\/fromMain/.test(p)),
            `expected unexplained addition failure, got: ${unexplainedProblems.join('; ')}`,
        )
    } finally {
        fs.rmSync(dir, { recursive: true, force: true })
    }
})

test('mutation fixture 3: fails when an awaiting ID has no changed effect or included shared shader files since last boundary', async () => {
    const fixture = readMutation('awaiting-unchanged.json')
    const dir = initTempGitRepo('w25-ratchet-awaiting-')
    try {
        const shaderPath = path.join(dir, `shaders/effects/${fixture.effectId}/glsl/blur.glsl`)
        const sharedPath = path.join(dir, fixture.sharedShaderPath)
        fs.mkdirSync(path.dirname(shaderPath), { recursive: true })
        fs.mkdirSync(path.dirname(sharedPath), { recursive: true })
        fs.writeFileSync(sharedPath, 'float sharedHelper(float x) { return x; }\n')
        fs.writeFileSync(shaderPath, '#include "../../_shared/blur_common.glsl"\nvoid main() {}\n')
        writeJson(path.join(dir, W25_WAVES_RELATIVE), fixture.boundaryWaveFile)
        git(dir, ['add', '.'])
        git(dir, ['commit', '-m', 'Boundary commit with unchanged effect'])

        // Confirm shared shader include discovery resolves the shared file.
        assert.deepEqual(effectSharedShaderFiles(dir, fixture.effectId), [fixture.sharedShaderPath])

        // Adding filter/blur to awaiting without changing its files or shared include -> must fail.
        writeJson(path.join(dir, W25_WAVES_RELATIVE), fixture.mutatedWaveFile)
        git(dir, ['add', W25_WAVES_RELATIVE])
        git(dir, ['commit', '-m', 'Add unchanged effect to awaiting'])

        const unchangedProblems = await validateW25Ratchet(dir, { skipScopeCheck: true })
        assert.ok(
            unchangedProblems.some((p) => new RegExp(fixture.expectedErrorMatch).test(p)),
            `expected unchanged awaiting failure, got: ${unchangedProblems.join('; ')}`,
        )

        // Changing the effect's own shader file -> passes.
        fs.writeFileSync(shaderPath, '#include "../../_shared/blur_common.glsl"\nvoid main() { /* changed */ }\n')
        const ownChangeProblems = await validateW25Ratchet(dir, { skipScopeCheck: true })
        assert.deepEqual(ownChangeProblems, [])

        // Restoring the effect file and instead changing its included shared shader -> passes.
        fs.writeFileSync(shaderPath, '#include "../../_shared/blur_common.glsl"\nvoid main() {}\n')
        fs.writeFileSync(sharedPath, 'float sharedHelper(float x) { return x * 2.0; }\n')
        const sharedChangeProblems = await validateW25Ratchet(dir, { skipScopeCheck: true })
        assert.deepEqual(sharedChangeProblems, [])
    } finally {
        fs.rmSync(dir, { recursive: true, force: true })
    }
})

test('mutation fixture 4: fails when a finished wave ID remains in expectedFailures or awaiting', async () => {
    const fixture = readMutation('finished-wave.json')

    const efProblems = await validateW25Ratchet(REPO_ROOT, {
        waveFile: fixture.finishedExpectedFailure,
        skipScopeCheck: true,
    })
    assert.ok(
        efProblems.some((p) => new RegExp(fixture.expectedFailureErrorMatch).test(p)),
        `expected finished-wave expectedFailures error, got: ${efProblems.join('; ')}`,
    )

    const awProblems = await validateW25Ratchet(REPO_ROOT, {
        waveFile: fixture.finishedAwaiting,
        skipScopeCheck: true,
    })
    assert.ok(
        awProblems.some((p) => new RegExp(fixture.expectedAwaitingErrorMatch).test(p)),
        `expected finished-wave awaiting error, got: ${awProblems.join('; ')}`,
    )
})

test('awaiting replacement check runs attestation and ratchet checks and reports explicit pass or fail', async () => {
    // Valid attestation on repo effect passes replacement check.
    const valid = await verifyAwaitingReplacement(REPO_ROOT, 'synth/noise')
    assert.equal(valid.ok, true, valid.errors.join('; '))

    // Unexpected Section 5 check failure for awaiting effect fails replacement check.
    const failedCheck = await verifyAwaitingReplacement(REPO_ROOT, 'synth/noise', {
        checkFailures: { noiseRange: ['synth/noise'] },
    })
    assert.equal(failedCheck.ok, false)
    assert.ok(failedCheck.errors.some((e) => /synth\/noise failed and is not in expectedFailures\.noiseRange/.test(e)))

    // Stale attestation (modified shader without re-attestation) fails replacement check.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'w25-awaiting-stale-'))
    try {
        const srcDir = path.join(REPO_ROOT, 'shaders/effects/synth/noise')
        const dstDir = path.join(dir, 'shaders/effects/synth/noise')
        fs.cpSync(srcDir, dstDir, { recursive: true })
        fs.cpSync(path.join(REPO_ROOT, 'shaders/src'), path.join(dir, 'shaders/src'), { recursive: true })
        const glslFile = path.join(dstDir, 'glsl/noise.glsl')
        fs.appendFileSync(glslFile, '\n// tampered shader\n')
        const stale = await verifyAwaitingReplacement(dir, 'synth/noise', { waveFile: readW25Waves(REPO_ROOT) })
        assert.equal(stale.ok, false, 'stale attestation must fail awaiting replacement check')
        assert.ok(stale.errors.length > 0)

        // pins() in check mode partitions awaiting IDs into replacement checks (explicit pass or fail, never skipped).
        writeJson(path.join(dir, BASELINE_RELATIVE), { effectIds: ['synth/noise'] })
        writeJson(path.join(dir, 'shaders/tests/fixtures/portable/render-cases.json'), { cases: { 'synth/noise': {} } })
        const awaitingWaves = structuredClone(readW25Waves(REPO_ROOT))
        awaitingWaves.awaiting = ['synth/noise']
        writeJson(path.join(dir, W25_WAVES_RELATIVE), awaitingWaves)

        const logs = []
        const pinFail = await pins(dir, { mode: 'check', listed: ['synth/noise'], log: (line) => logs.push(line) })
        assert.deepEqual(pinFail.rendered, [])
        assert.ok(pinFail.problems.some((p) => /synth\/noise: awaiting replacement failed/.test(p)))
        assert.ok(logs.includes('FAILED synth/noise'))
    } finally {
        fs.rmSync(dir, { recursive: true, force: true })
    }

    // compareCatalog applies awaiting replacement instead of metadata equality, and never skips.
    const base = {
        sourceSha: 'a'.repeat(40),
        reference: { version: '1.0.0' },
        referenceEffectIds: ['synth/noise'],
        effectIds: ['synth/noise'],
        explainedDifferences: [],
        exportKinds: [['synth/noise', 'instance']],
        metadata: { 'synth/noise': { description: 'old' } },
    }
    const observed = {
        treeIds: ['synth/noise'],
        manifestIds: ['synth/noise'],
        exportKinds: [['synth/noise', 'instance']],
        metadata: { 'synth/noise': { description: 'changed' } },
    }
    const contextBase = {
        mergeBaseIds: ['synth/noise'],
        closed: true,
        commitOn: () => ({ main: true, published: true, line: true }),
    }
    const passCompare = compareCatalog(base, observed, {
        ...contextBase,
        awaiting: new Set(['synth/noise']),
        awaitingChecks: { 'synth/noise': { ok: true, errors: [] } },
    })
    assert.deepEqual(passCompare, [])

    const failCompare = compareCatalog(base, observed, {
        ...contextBase,
        awaiting: new Set(['synth/noise']),
        awaitingChecks: { 'synth/noise': { ok: false, errors: ['attestation mismatch'] } },
    })
    assert.ok(failCompare.some((p) => /synth\/noise: awaiting replacement failed: attestation mismatch/.test(p)))
})
