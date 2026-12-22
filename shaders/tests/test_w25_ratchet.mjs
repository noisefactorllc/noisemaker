#!/usr/bin/env node
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'

import { compareCatalog, pins } from '../../scripts/audit-portable-migration.mjs'
import { computeDirectoryGitTreeId } from '../../scripts/lib/effects-tree.mjs'
import { prepareHubEffects } from '../../scripts/prepare-hub-effects.mjs'
import { computeFileHash, computeParitySourceHash, paritySourceFiles } from '../../scripts/lib/shader-parity.mjs'
import {
    BASELINE_RELATIVE,
    CLASSIC_NOISEDECK_COURSES,
    REPO_ROOT,
    W25_WAVES_RELATIVE,
    WAVE_A_IDS,
    WAVE_E_IDS,
    computeW25ScopeAndWaves,
    effectSharedShaderFiles,
    evaluateCheckResults,
    findLastBoundaryCommit,
    hasFloatHash,
    readW25Waves,
    readsTimeUniform,
    validateW25Ratchet,
    verifyAwaitingReplacement,
    verifyDependentAwaitingReplacement,
} from '../../scripts/lib/w25-waves.mjs'
import { checkW25WavesFile } from '../scripts/generate-w25-waves.mjs'

const W25_FIXTURES_DIR = path.join(REPO_ROOT, 'shaders/tests/fixtures/w25')
const MUTATIONS_DIR = path.join(W25_FIXTURES_DIR, 'mutations')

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

test('W25 wave file matches regenerated 2.x scope sets, classicNoisedeck courses, and wave membership', async () => {
    const check = await checkW25WavesFile(REPO_ROOT, W25_WAVES_RELATIVE)
    assert.equal(check.ok, true, check.reason)

    const cli = spawnSync(process.execPath, [path.join(REPO_ROOT, 'shaders/scripts/generate-w25-waves.mjs'), '--check'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
    })
    assert.equal(cli.status, 0, cli.stderr || cli.stdout)

    const doc = readW25Waves(REPO_ROOT)
    assert.deepEqual(doc.waves.A, [...WAVE_A_IDS].sort())
    assert.deepEqual(doc.waves.D, [...CLASSIC_NOISEDECK_COURSES.portToCore].sort())
    assert.deepEqual(doc.waves.E, [...WAVE_E_IDS].sort())

    // Excluded classicNoisedeck effects appear in no wave.
    const excluded = new Set([
        ...Object.keys(CLASSIC_NOISEDECK_COURSES.merge),
        ...CLASSIC_NOISEDECK_COURSES.offload,
        ...CLASSIC_NOISEDECK_COURSES.retire,
    ])
    const allWaveMembers = Object.values(doc.waves).flat()
    const waveSet = new Set(allWaveMembers)
    assert.equal(waveSet.size, allWaveMembers.length, 'each wave member appears at most once')
    for (const id of excluded) {
        assert.equal(waveSet.has(id), false, `excluded classicNoisedeck effect ${id} must not be in any wave`)
    }
    const catalogSet = new Set(doc.scopeSets.coordinatesAndTiling)
    const excludedInCatalog = [...excluded].filter((id) => catalogSet.has(id))
    assert.equal(
        waveSet.size + excludedInCatalog.length,
        doc.scopeSets.coordinatesAndTiling.length,
        'waves plus remaining classicNoisedeck exclusions cover the entire catalog',
    )

    // Mutating a scope set causes validateW25Ratchet to fail (git-independent scope check).
    const mutated = structuredClone(doc)
    mutated.scopeSets.camera = mutated.scopeSets.camera.slice(1)
    const driftProblems = await validateW25Ratchet(REPO_ROOT, { waveFile: mutated, skipGitCheck: true })
    assert.ok(driftProblems.some((p) => /scopeSets differs/.test(p)), `expected scope drift failure, got: ${driftProblems}`)

    // Recomputing scope sets directly agrees with file.
    const recomputed = await computeW25ScopeAndWaves(REPO_ROOT)
    assert.deepEqual(doc.scopeSets, recomputed.scopeSets)
    assert.deepEqual(doc.classicNoisedeckCourses, recomputed.classicNoisedeckCourses)
    assert.deepEqual(doc.waves, recomputed.waves)
})

test('scope-set filters exclude integer-only hashes and declaration-only time uniforms', async () => {
    const fixture = JSON.parse(fs.readFileSync(path.join(W25_FIXTURES_DIR, 'scope-filters.json'), 'utf8'))

    for (const sample of fixture.floatHash.integerOnly) {
        assert.equal(hasFloatHash(sample.code), false, `integer-only hash must not match: ${sample.label}`)
    }
    for (const sample of fixture.floatHash.floatArgs) {
        assert.equal(hasFloatHash(sample.code), true, `float hash must match: ${sample.label}`)
    }

    for (const sample of fixture.timeReads.declaredOnly) {
        assert.equal(readsTimeUniform(sample.code), false, `declared-only time must not match: ${sample.label}`)
    }
    for (const sample of fixture.timeReads.read) {
        assert.equal(readsTimeUniform(sample.code), true, `time read must match: ${sample.label}`)
    }

    const doc = readW25Waves(REPO_ROOT)
    const intOnlyHashIds = [
        'filter/craquelure',
        'filter/grain',
        'filter/scatter',
        'filter/spatter',
        'filter/stipple',
        'filter/texture',
    ]
    for (const id of intOnlyHashIds) {
        assert.equal(
            doc.scopeSets.integerMath.floatHashEffects.includes(id),
            false,
            `${id} hashes take only integer arguments and must not be in floatHashEffects`,
        )
    }
    assert.equal(
        doc.scopeSets.integerMath.effects.includes('filter/grain'),
        false,
        'filter/grain has neither float hashes nor int params',
    )

    const declaredOnlyTimeIds = [
        'filter/chromaticAberration',
        'filter/pixelSort',
        'filter/refract',
        'filter/simpleAberration',
        'filter/spatter',
        'mixer/coalesce',
        'mixer/composite',
    ]
    for (const id of declaredOnlyTimeIds) {
        assert.equal(
            doc.scopeSets.looping.includes(id),
            false,
            `${id} is stateless and only declares time without reading it`,
        )
    }
})

test('shallow clone fails closed while full clone passes git-backed ratchet checks', async () => {
    const fixture = readMutation('ratchet-growth.json')
    const origin = initTempGitRepo('w25-ratchet-origin-')
    const shallow = fs.mkdtempSync(path.join(os.tmpdir(), 'w25-ratchet-shallow-'))
    const full = fs.mkdtempSync(path.join(os.tmpdir(), 'w25-ratchet-full-'))
    try {
        writeJson(path.join(origin, W25_WAVES_RELATIVE), fixture.boundaryWaveFile)
        writeJson(path.join(origin, BASELINE_RELATIVE), { explainedDifferences: [] })
        git(origin, ['add', '.'])
        git(origin, ['commit', '-m', 'Initial W25 boundary'])

        fs.writeFileSync(path.join(origin, 'note.txt'), 'follow-up commit\n')
        git(origin, ['add', 'note.txt'])
        git(origin, ['commit', '-m', 'Follow-up commit'])

        const originUrl = `file://${origin}`
        execFileSync('git', ['clone', '--depth', '1', originUrl, shallow], { encoding: 'utf8' })
        execFileSync('git', ['clone', originUrl, full], { encoding: 'utf8' })

        assert.equal(git(shallow, ['rev-parse', '--is-shallow-repository']), 'true')
        assert.equal(git(full, ['rev-parse', '--is-shallow-repository']), 'false')

        const shallowProblems = await validateW25Ratchet(shallow, { skipScopeCheck: true })
        assert.ok(
            shallowProblems.some((p) => /shallow clone/i.test(p)),
            `expected shallow clone failure, got: ${shallowProblems.join('; ')}`,
        )

        const fullProblems = await validateW25Ratchet(full, { skipScopeCheck: true })
        assert.deepEqual(fullProblems, [])
    } finally {
        fs.rmSync(origin, { recursive: true, force: true })
        fs.rmSync(shallow, { recursive: true, force: true })
        fs.rmSync(full, { recursive: true, force: true })
    }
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

test('mutation fixture 2: fails when expectedFailures grows since last boundary, with persistent merge exemption', async () => {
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
        const addedId = fixture.mergeAddedEffectId
        git(dir, ['checkout', '-b', 'main', boundarySha])
        fs.mkdirSync(path.join(dir, `shaders/effects/${addedId}`), { recursive: true })
        fs.writeFileSync(path.join(dir, `shaders/effects/${addedId}/definition.json`), '{"name":"fromMain"}\n')
        git(dir, ['add', `shaders/effects/${addedId}/definition.json`])
        git(dir, ['commit', '-m', `Add ${addedId} on main`])
        const mainCommit = git(dir, ['rev-parse', 'HEAD'])

        git(dir, ['checkout', '2.x'])
        git(dir, ['merge', '--no-ff', '--no-commit', 'main'])
        const mergedWave = structuredClone(fixture.newCheckSetWaveFile)
        mergedWave.expectedFailures.tiling = ['filter/blur', addedId]
        writeJson(path.join(dir, W25_WAVES_RELATIVE), mergedWave)
        writeJson(path.join(dir, BASELINE_RELATIVE), {
            explainedDifferences: [
                { effectId: addedId, change: 'added', commit: mainCommit },
            ],
        })
        git(dir, ['add', '.'])
        git(dir, ['commit', '-m', 'Merge main with explained addition'])

        const atMergeProblems = await validateW25Ratchet(dir, { skipScopeCheck: true, mainRef: 'main' })
        assert.deepEqual(atMergeProblems, [])

        // Ordinary follow-up commit after the merge: merge-admitted ID remains admitted.
        fs.writeFileSync(path.join(dir, fixture.ordinaryNextCommitFile), fixture.ordinaryNextCommitContent)
        git(dir, ['add', fixture.ordinaryNextCommitFile])
        git(dir, ['commit', '-m', 'Ordinary follow-up commit after merge'])

        const atNextCommitProblems = await validateW25Ratchet(dir, { skipScopeCheck: true, mainRef: 'main' })
        assert.deepEqual(atNextCommitProblems, [])

        // Ordinary commit adding another ID (even with explainedDifferences) must fail.
        const ordinaryAddWave = structuredClone(mergedWave)
        ordinaryAddWave.expectedFailures.tiling = ['filter/blur', addedId, 'filter/edge']
        writeJson(path.join(dir, W25_WAVES_RELATIVE), ordinaryAddWave)
        writeJson(path.join(dir, BASELINE_RELATIVE), {
            explainedDifferences: [
                { effectId: addedId, change: 'added', commit: mainCommit },
                { effectId: 'filter/edge', change: 'added', commit: mainCommit },
            ],
        })
        const ordinaryAddProblems = await validateW25Ratchet(dir, { skipScopeCheck: true, mainRef: 'main' })
        assert.ok(
            ordinaryAddProblems.some((p) => /expectedFailures\.tiling added filter\/edge/.test(p)),
            `expected ordinary-commit addition failure, got: ${ordinaryAddProblems.join('; ')}`,
        )

        // Restoring waves and dropping the explainedDifferences entry fails on the merged ID.
        writeJson(path.join(dir, W25_WAVES_RELATIVE), mergedWave)
        writeJson(path.join(dir, BASELINE_RELATIVE), { explainedDifferences: [] })
        const unexplainedProblems = await validateW25Ratchet(dir, { skipScopeCheck: true, mainRef: 'main' })
        assert.ok(
            unexplainedProblems.some((p) => new RegExp(`expectedFailures\\.tiling added ${addedId}`).test(p)),
            `expected unexplained addition failure, got: ${unexplainedProblems.join('; ')}`,
        )

        // Removing the merge-admitted ID and re-adding it in an ordinary commit must fail.
        writeJson(path.join(dir, BASELINE_RELATIVE), {
            explainedDifferences: [
                { effectId: addedId, change: 'added', commit: mainCommit },
            ],
        })
        const removedWave = structuredClone(mergedWave)
        removedWave.expectedFailures.tiling = ['filter/blur']
        writeJson(path.join(dir, W25_WAVES_RELATIVE), removedWave)
        git(dir, ['add', W25_WAVES_RELATIVE, BASELINE_RELATIVE])
        git(dir, ['commit', '-m', 'Remove merged expectedFailure after fix'])

        writeJson(path.join(dir, W25_WAVES_RELATIVE), mergedWave)
        git(dir, ['add', W25_WAVES_RELATIVE])
        git(dir, ['commit', '-m', 'Re-add removed expectedFailure in ordinary commit'])

        const reAddProblems = await validateW25Ratchet(dir, { skipScopeCheck: true, mainRef: 'main' })
        assert.ok(
            reAddProblems.some((p) => new RegExp(`expectedFailures\\.tiling added ${addedId}`).test(p)),
            `expected ordinary re-addition failure, got: ${reAddProblems.join('; ')}`,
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
        skipGitCheck: true,
    })
    assert.ok(
        efProblems.some((p) => new RegExp(fixture.expectedFailureErrorMatch).test(p)),
        `expected finished-wave expectedFailures error, got: ${efProblems.join('; ')}`,
    )

    const awProblems = await validateW25Ratchet(REPO_ROOT, {
        waveFile: fixture.finishedAwaiting,
        skipScopeCheck: true,
        skipGitCheck: true,
    })
    assert.ok(
        awProblems.some((p) => new RegExp(fixture.expectedAwaitingErrorMatch).test(p)),
        `expected finished-wave awaiting error, got: ${awProblems.join('; ')}`,
    )
})

let parityDirectory
let preparedCatalog
after(() => {
    if (parityDirectory) fs.rmSync(parityDirectory, { recursive: true, force: true })
})

async function copyCatalogEffects(dir, ids) {
    if (!preparedCatalog) {
        parityDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'w25-catalog-'))
        preparedCatalog = prepareHubEffects(null, [], { parityDirectory })
    }
    const env = await preparedCatalog
    const realRoot = fs.realpathSync(REPO_ROOT)
    // Only source discovery uses the verified Hub index. Fixture mutations
    // and attestation checks must use the fixture's own Git history.
    const previous = process.env.GIT_INDEX_FILE
    try {
        process.env.GIT_INDEX_FILE = env.GIT_INDEX_FILE
        for (const id of ids) {
            const srcDir = path.join(realRoot, 'shaders/effects', id)
            const dstDir = path.join(dir, 'shaders/effects', id)
            fs.cpSync(srcDir, dstDir, { recursive: true })
            const parityCase = JSON.parse(fs.readFileSync(path.join(srcDir, 'parity-case.json'), 'utf8'))
            for (const absFile of paritySourceFiles(realRoot, parityCase)) {
                const rel = path.relative(realRoot, absFile)
                const dst = path.join(dir, rel)
                if (!fs.existsSync(dst)) {
                    fs.mkdirSync(path.dirname(dst), { recursive: true })
                    fs.copyFileSync(absFile, dst)
                }
            }
        }
    } finally {
        if (previous === undefined) delete process.env.GIT_INDEX_FILE
        else process.env.GIT_INDEX_FILE = previous
    }
}

test('awaiting replacement check runs attestation and ratchet checks and reports explicit pass or fail', async () => {
    // Self-contained fixture dir so awaiting-replacement checks work independently
    // of live shared-runtime attestation refreshes, and verify passing awaiting
    // replacement is reported separately from rendered pins.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'w25-awaiting-stale-'))
    try {
        await copyCatalogEffects(dir, ['synth/noise'])
        const dstDir = path.join(dir, 'shaders/effects/synth/noise')
        const parityCase = JSON.parse(fs.readFileSync(path.join(dstDir, 'parity-case.json'), 'utf8'))
        writeJson(path.join(dir, BASELINE_RELATIVE), { effectIds: ['synth/noise'] })
        writeJson(path.join(dir, 'shaders/tests/fixtures/portable/render-cases.json'), { cases: { 'synth/noise': {} } })
        // synth/noise is in Wave A. The fixture stays at the foundations
        // boundary, where Wave A is not finished and may await replacement.
        const fixtureWaves = { ...readW25Waves(REPO_ROOT), through: 'F' }
        const awaitingWaves = structuredClone(fixtureWaves)
        awaitingWaves.awaiting = ['synth/noise']
        writeJson(path.join(dir, W25_WAVES_RELATIVE), awaitingWaves)
        const tempAttestationPath = path.join(dstDir, 'parity-attestation.json')
        const tempAttestation = JSON.parse(fs.readFileSync(tempAttestationPath, 'utf8'))
        tempAttestation.sourceHash = computeParitySourceHash(dir, parityCase)
        writeJson(tempAttestationPath, tempAttestation)

        // Valid attestation on fixture passes replacement check.
        const valid = await verifyAwaitingReplacement(dir, 'synth/noise', { waveFile: fixtureWaves })
        assert.equal(valid.ok, true, valid.errors.join('; '))

        // Unexpected Section 5 check failure for awaiting effect fails replacement check.
        const failedCheck = await verifyAwaitingReplacement(dir, 'synth/noise', {
            waveFile: { ...fixtureWaves, expectedFailures: {} },
            checkFailures: { noiseRange: ['synth/noise'] },
        })
        assert.equal(failedCheck.ok, false)
        assert.ok(failedCheck.errors.some((e) => /synth\/noise failed and is not in expectedFailures\.noiseRange/.test(e)))

        // Passing awaiting replacement is reported separately from rendered pins.
        const passLogs = []
        const pinPass = await pins(dir, { mode: 'check', listed: ['synth/noise'], log: (line) => passLogs.push(line) })
        assert.deepEqual(pinPass.problems, [])
        assert.deepEqual(pinPass.rendered, [])
        assert.deepEqual(pinPass.awaitingReplaced, ['synth/noise'])
        assert.ok(passLogs.includes('ok synth/noise (awaiting replacement)'))

        const effectsRoot = path.join(dir, 'shaders/alternate')
        fs.cpSync(path.join(dir, 'shaders/effects'), effectsRoot, { recursive: true })
        const external = { waveFile: fixtureWaves, effectsRoot, effectsTreeId: computeDirectoryGitTreeId(effectsRoot).treeId }
        const shared = path.join(dir, 'shaders/shared/hash.glsl')
        const original = fs.readFileSync(shared)
        fs.appendFileSync(shared, '\n// shared shader changed\n')
        for (const options of [{ waveFile: fixtureWaves }, external]) {
            const changed = await verifyAwaitingReplacement(dir, 'synth/noise', options)
            assert.equal(changed.ok, false)
            assert.ok(changed.errors.includes('source hash is stale'))
        }
        fs.writeFileSync(shared, original)

        // Tampering with the shader makes the awaiting replacement check fail explicitly.
        const glslFile = path.join(dstDir, 'glsl/noise.glsl')
        fs.appendFileSync(glslFile, '\n// tampered shader\n')
        const stale = await verifyAwaitingReplacement(dir, 'synth/noise', { waveFile: fixtureWaves })
        assert.equal(stale.ok, false, 'stale attestation must fail awaiting replacement check')
        assert.ok(stale.errors.length > 0)

        // The verified external copy is independent of the modified local shader.
        const intact = await verifyAwaitingReplacement(dir, 'synth/noise', external)
        assert.equal(intact.ok, true, intact.errors.join('; '))
        fs.appendFileSync(path.join(effectsRoot, 'synth/noise/wgsl/noise.wgsl'), '\n// external shader changed\n')
        const modified = await verifyAwaitingReplacement(dir, 'synth/noise', {
            ...external, effectsTreeId: computeDirectoryGitTreeId(effectsRoot).treeId,
        })
        assert.equal(modified.ok, false)
        assert.ok(modified.errors.includes('source hash is stale'))

        const failLogs = []
        const pinFail = await pins(dir, { mode: 'check', listed: ['synth/noise'], log: (line) => failLogs.push(line) })
        assert.deepEqual(pinFail.rendered, [])
        assert.deepEqual(pinFail.awaitingReplaced ?? [], [])
        assert.ok(pinFail.problems.some((p) => /synth\/noise: awaiting replacement failed/.test(p)))
        assert.ok(failLogs.includes('FAILED synth/noise'))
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

test('mutation fixture 5: dependent awaiting replacement grades unchanged producers and fails closed if a dependent producer changes', async () => {
    const dir = initTempGitRepo('w25-dependent-awaiting-')
    try {
        const realRoot = fs.realpathSync(REPO_ROOT)
        const rehashAttestation = (id) => {
            const effectDir = path.join(dir, 'shaders/effects', id)
            const casePath = path.join(effectDir, 'parity-case.json')
            const attPath = path.join(effectDir, 'parity-attestation.json')
            const parityCase = JSON.parse(fs.readFileSync(casePath, 'utf8'))
            const att = JSON.parse(fs.readFileSync(attPath, 'utf8'))
            att.sourceHash = computeParitySourceHash(dir, parityCase)
            att.caseHash = computeFileHash(casePath)
            writeJson(attPath, att)
        }

        await copyCatalogEffects(dir, ['synth3d/flythrough3d', 'synth3d/noise3d', 'render/renderLit3d'])

        const renderCases = JSON.parse(
            fs.readFileSync(path.join(realRoot, 'shaders/tests/fixtures/portable/render-cases.json'), 'utf8'),
        ).cases
        const flyCase = structuredClone(renderCases['synth3d/flythrough3d'])
        const noise3dCase = structuredClone(renderCases['synth3d/noise3d'])
        const litCase = structuredClone(renderCases['render/renderLit3d'])
        assert.ok(flyCase.effects.includes('render/renderLit3d'))

        const realBaseline = JSON.parse(fs.readFileSync(path.join(realRoot, BASELINE_RELATIVE), 'utf8'))
        const fixtureIds = ['render/renderLit3d', 'synth3d/flythrough3d', 'synth3d/noise3d']
        writeJson(path.join(dir, BASELINE_RELATIVE), {
            effectIds: fixtureIds,
            exportKinds: realBaseline.exportKinds.filter(([id]) => fixtureIds.includes(id)),
            metadata: Object.fromEntries(fixtureIds.map((id) => [id, realBaseline.metadata[id]])),
        })
        writeJson(path.join(dir, 'shaders/tests/fixtures/portable/render-cases.json'), {
            cases: {
                'render/renderLit3d': litCase,
                'synth3d/flythrough3d': flyCase,
                'synth3d/noise3d': noise3dCase,
            },
        })

        const boundaryWaves = structuredClone(readW25Waves(REPO_ROOT))
        boundaryWaves.through = null
        boundaryWaves.awaiting = []
        writeJson(path.join(dir, W25_WAVES_RELATIVE), boundaryWaves)
        git(dir, ['add', '.'])
        rehashAttestation('synth3d/flythrough3d')
        rehashAttestation('render/renderLit3d')
        git(dir, ['add', '.'])
        git(dir, ['commit', '-m', 'Boundary commit with unchanged dependent producer'])

        // Modify only the awaiting renderer (render/renderLit3d), refresh parity attestations, and add it to awaiting.
        const litGlsl = path.join(dir, 'shaders/effects/render/renderLit3d/glsl/renderLit3d.glsl')
        fs.appendFileSync(litGlsl, '\n// camera migration change\n')
        rehashAttestation('render/renderLit3d')
        rehashAttestation('synth3d/flythrough3d')
        const postWaves = structuredClone(boundaryWaves)
        postWaves.awaiting = ['render/renderLit3d']
        writeJson(path.join(dir, W25_WAVES_RELATIVE), postWaves)
        git(dir, ['add', '.'])
        git(dir, ['commit', '-m', 'Update awaiting renderer while leaving dependent producer unchanged'])

        // 1. Unchanged dependent producer passes via dependent awaiting replacement (never skipped).
        const directPass = await verifyDependentAwaitingReplacement(dir, 'synth3d/flythrough3d', flyCase)
        assert.equal(directPass.ok, true, directPass.errors.join('; '))
        assert.deepEqual(directPass.awaitingDeps, ['render/renderLit3d'])

        const passLogs = []
        const pinPass = await pins(dir, {
            mode: 'check',
            listed: ['synth3d/flythrough3d'],
            log: (line) => passLogs.push(line),
        })
        assert.deepEqual(pinPass.problems, [])
        assert.deepEqual(pinPass.rendered, [])
        assert.deepEqual(pinPass.awaitingReplaced ?? [], [])
        assert.deepEqual(pinPass.dependentReplaced, ['synth3d/flythrough3d'])
        assert.ok(passLogs.includes('ok synth3d/flythrough3d (dependent awaiting replacement: render/renderLit3d)'))

        // 2. Mutation: modifying the dependent producer's own shader MUST fail closed,
        //    even if its parity attestation is refreshed.
        const flyGlsl = path.join(dir, 'shaders/effects/synth3d/flythrough3d/glsl/precompute.glsl')
        const origFlyGlsl = fs.readFileSync(flyGlsl, 'utf8')
        fs.writeFileSync(flyGlsl, `${origFlyGlsl}\n// unauthorized producer edit\n`)
        rehashAttestation('synth3d/flythrough3d')

        const mutatedShader = await verifyDependentAwaitingReplacement(dir, 'synth3d/flythrough3d', flyCase)
        assert.equal(mutatedShader.ok, false, 'mutating dependent producer shader must fail closed')
        assert.ok(
            mutatedShader.errors.some((e) => /non-awaiting effect synth3d\/flythrough3d modified shaders\/effects\/synth3d\/flythrough3d\/glsl\/precompute\.glsl/.test(e)),
            mutatedShader.errors.join('; '),
        )

        const failLogs = []
        const pinFail = await pins(dir, {
            mode: 'check',
            listed: ['synth3d/flythrough3d'],
            log: (line) => failLogs.push(line),
        })
        assert.deepEqual(pinFail.rendered, [])
        assert.deepEqual(pinFail.dependentReplaced ?? [], [])
        assert.ok(pinFail.problems.some((p) => /synth3d\/flythrough3d: dependent awaiting replacement failed/.test(p)))
        assert.ok(failLogs.includes('FAILED synth3d/flythrough3d'))

        // Restore producer shader and verify non-declarative definition.json mutation fails closed.
        fs.writeFileSync(flyGlsl, origFlyGlsl)
        rehashAttestation('synth3d/flythrough3d')
        const flyDefPath = path.join(dir, 'shaders/effects/synth3d/flythrough3d/definition.json')
        const origFlyDef = fs.readFileSync(flyDefPath, 'utf8')

        // A loop-level declaration is declarative metadata: it changes no rendering.
        const loopLevelDef = JSON.parse(origFlyDef)
        loopLevelDef.loopLevel = loopLevelDef.loopLevel === 'exact' ? 'noise' : 'exact'
        writeJson(flyDefPath, loopLevelDef)
        rehashAttestation('synth3d/flythrough3d')
        const loopLevelResult = await verifyDependentAwaitingReplacement(dir, 'synth3d/flythrough3d', flyCase)
        assert.equal(loopLevelResult.ok, true, loopLevelResult.errors.join('; '))

        const mutatedDef = JSON.parse(origFlyDef)
        mutatedDef.description = 'tampered description'
        writeJson(flyDefPath, mutatedDef)
        rehashAttestation('synth3d/flythrough3d')

        const mutatedDefResult = await verifyDependentAwaitingReplacement(dir, 'synth3d/flythrough3d', flyCase)
        assert.equal(mutatedDefResult.ok, false, 'mutating non-declarative definition.json field must fail closed')
        assert.ok(
            mutatedDefResult.errors.some((e) => /non-awaiting effect synth3d\/flythrough3d modified shaders\/effects\/synth3d\/flythrough3d\/definition\.json beyond declarative metadata/.test(e)),
            mutatedDefResult.errors.join('; '),
        )

        // Restore producer definition.json and verify parity-case.json closed exemption:
        // (a) migration-header-only change with byte-identical program passes;
        // (b) migration-header change plus any other edit to the program fails closed.
        fs.writeFileSync(flyDefPath, origFlyDef)
        rehashAttestation('synth3d/flythrough3d')
        const flyCasePath = path.join(dir, 'shaders/effects/synth3d/flythrough3d/parity-case.json')
        const origFlyCaseText = fs.readFileSync(flyCasePath, 'utf8')
        const stampedBoundaryCase = JSON.parse(origFlyCaseText)
        const [firstLine, ...restLines] = stampedBoundaryCase.dsl.split('\n')
        stampedBoundaryCase.dsl = [firstLine, 'migration 1', ...restLines].join('\n')
        writeJson(flyCasePath, stampedBoundaryCase)
        rehashAttestation('synth3d/flythrough3d')
        const stampBoundaryWaves = structuredClone(boundaryWaves)
        stampBoundaryWaves.through = 'F'
        stampBoundaryWaves.awaiting = ['render/renderLit3d']
        writeJson(path.join(dir, W25_WAVES_RELATIVE), stampBoundaryWaves)
        git(dir, ['add', '.'])
        git(dir, ['commit', '-m', 'Second boundary commit with migration 1 parity-case.json'])

        // (a) Changing only `migration 1` -> `migration 5` passes.
        const headerOnlyCase = structuredClone(stampedBoundaryCase)
        headerOnlyCase.dsl = headerOnlyCase.dsl.replace('migration 1', 'migration 5')
        writeJson(flyCasePath, headerOnlyCase)
        rehashAttestation('synth3d/flythrough3d')
        const headerOnlyResult = await verifyDependentAwaitingReplacement(dir, 'synth3d/flythrough3d', flyCase)
        assert.equal(headerOnlyResult.ok, true, headerOnlyResult.errors.join('; '))

        // (b) Changing `migration 1` -> `migration 5` PLUS any other edit to the program fails closed.
        const headerPlusEditCase = structuredClone(headerOnlyCase)
        headerPlusEditCase.dsl = `${headerPlusEditCase.dsl} `
        writeJson(flyCasePath, headerPlusEditCase)
        rehashAttestation('synth3d/flythrough3d')
        const headerPlusEditResult = await verifyDependentAwaitingReplacement(dir, 'synth3d/flythrough3d', flyCase)
        assert.equal(headerPlusEditResult.ok, false, 'migration header change plus any program edit must fail closed')
        assert.ok(
            headerPlusEditResult.errors.some((e) => /non-awaiting effect synth3d\/flythrough3d modified shaders\/effects\/synth3d\/flythrough3d\/parity-case\.json beyond migration header/.test(e)),
            headerPlusEditResult.errors.join('; '),
        )

        // Restore parity-case.json and verify tampered awaiting dependency fails closed.
        writeJson(flyCasePath, stampedBoundaryCase)
        rehashAttestation('synth3d/flythrough3d')
        // A failing git diff against an unresolvable boundary SHA must fail closed (never treat empty stdout as clean).
        const badDiffResult = await verifyDependentAwaitingReplacement(dir, 'synth3d/flythrough3d', flyCase, {
            cache: { boundaryResult: { ok: true, boundary: '0000000000000000000000000000000000000000' } },
        })
        assert.equal(badDiffResult.ok, false, 'non-zero git diff exit must fail closed')
        assert.ok(
            badDiffResult.errors.some((e) => /git diff 00000000\.\.HEAD failed/.test(e)),
            badDiffResult.errors.join('; '),
        )

        fs.appendFileSync(litGlsl, '\n// unattested renderer edit\n')
        const staleDepResult = await verifyDependentAwaitingReplacement(dir, 'synth3d/flythrough3d', flyCase)
        assert.equal(staleDepResult.ok, false, 'stale awaiting dependency attestation must fail dependent check')
        assert.ok(
            staleDepResult.errors.some((e) => /awaiting dependency render\/renderLit3d/.test(e)),
            staleDepResult.errors.join('; '),
        )
    } finally {
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
