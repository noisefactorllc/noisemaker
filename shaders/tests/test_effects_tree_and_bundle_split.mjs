import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
    computeDirectoryGitTreeId,
    verifyEffectsTree,
    resolveEffectsRootOptions,
} from '../../scripts/lib/effects-tree.mjs'
import {
    effectSourceFiles,
    computeEffectSourceHash,
    computeParitySourceHash,
    paritySourceFiles,
    registeredParityEffectIds,
} from '../../scripts/lib/shader-parity-attestation.mjs'
import { agreementFingerprint } from '../../scripts/lib/agreement-source.mjs'
import {
    computeW25ScopeAndWaves,
    effectSharedShaderFiles,
    validateW25Ratchet,
    verifyAwaitingReplacement,
    verifyDependentAwaitingReplacement,
} from '../../scripts/lib/w25-waves.mjs'
import {
    check as auditCheck,
    parseArgs as auditParseArgs,
    pins as auditPins,
    treeEffectIds,
} from '../../scripts/audit-portable-migration.mjs'
import {
    copyEffectCatalogAssets,
    parseBundleEffectsArgs,
} from '../../scripts/bundle-effects.js'
import { bundleSources } from '../scripts/pin-effect-pixels.mjs'
import { isCatalogMetadataResponse, resolveEffectsBundleBasePath } from './portable-catalog-render.mjs'
import { CanvasRenderer } from '../src/renderer/canvas.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const EFFECTS_DIR = path.join(REPO_ROOT, 'shaders/effects')

async function withTempCopy(fn) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-effects-tree-'))
    try {
        return await fn(tmp)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
}

function makeMiniEffectsDir(dir) {
    const effectDir = path.join(dir, 'synth/sample')
    fs.mkdirSync(path.join(effectDir, 'glsl'), { recursive: true })
    fs.mkdirSync(path.join(effectDir, 'wgsl'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
        'synth/sample': {
            description: 'Sample effect',
            includes: ['shared/hash.glsl'],
            glsl: { sample: 'combined' },
            wgsl: { sample: 1 },
        },
    }))
    fs.writeFileSync(path.join(dir, 'strings.en.json'), JSON.stringify({ 'synth/sample.label': 'Sample' }))
    fs.writeFileSync(path.join(effectDir, 'definition.js'), 'export default { namespace: "synth", func: "sample" }\n')
    fs.writeFileSync(path.join(effectDir, 'definition.json'), JSON.stringify({ namespace: 'synth', func: 'sample' }))
    fs.writeFileSync(path.join(effectDir, 'glsl/sample.glsl'), '// glsl\n')
    fs.writeFileSync(path.join(effectDir, 'wgsl/sample.wgsl'), '// wgsl\n')
    fs.writeFileSync(path.join(effectDir, 'parity-case.json'), JSON.stringify({
        schemaVersion: 1,
        effects: ['synth/sample'],
        dsl: 'sample()',
        surface: 'o0',
        resolution: [64, 64],
        epsilon: 0,
    }))
    const { treeId } = computeDirectoryGitTreeId(dir)
    return { dir, treeId }
}

test('effects-tree computes the exact Git tree ID of HEAD:shaders/effects and rejects mutations', async () => {
    const expected = execFileSync('git', ['rev-parse', 'HEAD:shaders/effects'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
    }).trim()
    const verified = verifyEffectsTree(EFFECTS_DIR, expected, { gitCwd: REPO_ROOT })
    assert.equal(verified.effectsTreeId, expected)
    assert.ok(verified.files.has('manifest.json'))
    assert.ok(verified.files.has('synth/noise/definition.json'))

    assert.throws(
        () => resolveEffectsRootOptions({ effectsRoot: EFFECTS_DIR }, EFFECTS_DIR),
        /must be provided together/,
    )
    assert.throws(
        () => resolveEffectsRootOptions({ effectsTreeId: expected }, EFFECTS_DIR),
        /must be provided together/,
    )
    assert.throws(
        () => verifyEffectsTree(EFFECTS_DIR, 'not-a-sha'),
        /40-character hexadecimal/,
    )

    await withTempCopy((tmp) => {
        const { dir, treeId } = makeMiniEffectsDir(tmp)
        assert.equal(verifyEffectsTree(dir, treeId).effectsTreeId, treeId)

        const extraFile = path.join(dir, 'extra.txt')
        fs.writeFileSync(extraFile, 'unexpected\n')
        assert.throws(() => verifyEffectsTree(dir, treeId), /does not match Git tree/)
        fs.unlinkSync(extraFile)

        fs.writeFileSync(path.join(dir, 'synth/sample/glsl/sample.glsl'), '// changed\n')
        assert.throws(() => verifyEffectsTree(dir, treeId), /does not match Git tree/)
    })
})

test('effects-tree rejects symbolic links', async (t) => {
    await withTempCopy((tmp) => {
        const { dir, treeId } = makeMiniEffectsDir(tmp)
        const fakeLink = fs.realpathSync(path.join(dir, 'manifest.json'))
        const realLstatSync = fs.lstatSync.bind(fs)
        t.mock.method(fs, 'lstatSync', (targetPath, options) => {
            const stat = realLstatSync(targetPath, options)
            if (path.resolve(String(targetPath)) === fakeLink) {
                return Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, {
                    isSymbolicLink: () => true,
                    isDirectory: () => false,
                    isFile: () => false,
                })
            }
            return stat
        })
        assert.throws(() => verifyEffectsTree(dir, treeId), /symbolic links/)
    })
})

test('all four Git-bound tools accept exact explicit effects tree and reject one extra file', async () => {
    await withTempCopy(async (tmp) => {
        const { dir, treeId } = makeMiniEffectsDir(tmp)
        const extra = path.join(dir, 'extra.txt')
        fs.writeFileSync(extra, 'untracked extra\n')

        const parityCase = {
            schemaVersion: 1,
            effects: ['synth/sample'],
            dsl: 'sample()',
            surface: 'o0',
            resolution: [64, 64],
            epsilon: 0,
        }

        // 1. shader-parity-attestation.mjs
        assert.throws(
            () => effectSourceFiles(REPO_ROOT, 'synth/sample', { effectsRoot: dir, effectsTreeId: treeId }),
            /does not match Git tree/,
        )
        assert.throws(
            () => computeEffectSourceHash(REPO_ROOT, 'synth/sample', { effectsRoot: dir, effectsTreeId: treeId }),
            /does not match Git tree/,
        )
        assert.throws(
            () => paritySourceFiles(REPO_ROOT, parityCase, { effectsRoot: dir, effectsTreeId: treeId }),
            /does not match Git tree/,
        )
        assert.throws(
            () => computeParitySourceHash(REPO_ROOT, parityCase, { effectsRoot: dir, effectsTreeId: treeId }),
            /does not match Git tree/,
        )
        assert.throws(
            () => registeredParityEffectIds(REPO_ROOT, { effectsRoot: dir, effectsTreeId: treeId }),
            /does not match Git tree/,
        )

        // 2. agreement-source.mjs
        await assert.rejects(
            () => agreementFingerprint(REPO_ROOT, { effectsRoot: dir, effectsTreeId: treeId }),
            /does not match Git tree/,
        )

        // 3. w25-waves.mjs
        await assert.rejects(
            () => computeW25ScopeAndWaves(REPO_ROOT, { effectsRoot: dir, effectsTreeId: treeId }),
            /does not match Git tree/,
        )
        assert.throws(
            () => effectSharedShaderFiles(REPO_ROOT, 'synth/sample', { effectsRoot: dir, effectsTreeId: treeId }),
            /does not match Git tree/,
        )
        await assert.rejects(
            () => validateW25Ratchet(REPO_ROOT, { effectsRoot: dir, effectsTreeId: treeId, skipScopeCheck: true, skipGitCheck: true }),
            /does not match Git tree/,
        )

        // 4. audit-portable-migration.mjs
        assert.throws(
            () => treeEffectIds(REPO_ROOT, 'HEAD', { effectsRoot: dir, effectsTreeId: treeId }),
            /does not match Git tree/,
        )
        await assert.rejects(
            () => auditCheck(REPO_ROOT, { effectsRoot: dir, effectsTreeId: treeId }),
            /does not match Git tree/,
        )

        // Remove the extra file and verify positive paths match cleanly.
        fs.unlinkSync(extra)
        assert.deepEqual(
            registeredParityEffectIds(REPO_ROOT, { effectsRoot: dir, effectsTreeId: treeId }),
            ['synth/sample'],
        )
        assert.deepEqual(
            treeEffectIds(REPO_ROOT, 'HEAD', { effectsRoot: dir, effectsTreeId: treeId }),
            ['synth/sample'],
        )
        const fp = await agreementFingerprint(REPO_ROOT, { effectsRoot: dir, effectsTreeId: treeId })
        assert.match(fp, /^[0-9a-f]{64}$/)
        const shared = effectSharedShaderFiles(REPO_ROOT, 'synth/sample', { effectsRoot: dir, effectsTreeId: treeId })
        assert.deepEqual(shared, [])
    })
})

test('CLI flags and bundler split enforce paired effects-root/tree and emit V/effects layout', async () => {
    assert.throws(() => auditParseArgs(['--check', '--effects-root', EFFECTS_DIR]), /must be provided together/)
    assert.throws(() => auditParseArgs(['--check', '--effects-tree', 'a'.repeat(40)]), /must be provided together/)
    const parsedAudit = auditParseArgs(['--check', '--effects-root', EFFECTS_DIR, '--effects-tree', 'a'.repeat(40)])
    assert.equal(parsedAudit.effectsRoot, EFFECTS_DIR)
    assert.equal(parsedAudit.effectsTree, 'a'.repeat(40))
    const parsedPins = auditParseArgs([
        '--pins', '--check',
        '--effects', 'filter3d/flow3d',
        '--effects-root', EFFECTS_DIR,
        '--effects-tree', 'a'.repeat(40),
        '--history-repo', REPO_ROOT,
    ])
    assert.equal(parsedPins.effectsRoot, EFFECTS_DIR)
    assert.equal(parsedPins.effectsTree, 'a'.repeat(40))
    assert.equal(parsedPins.historyRepo, REPO_ROOT)
    assert.throws(() => auditParseArgs(['--pins', '--check', '--effects-root', EFFECTS_DIR]), /must be provided together/)
    assert.throws(() => auditParseArgs(['--pins', '--check', '--effects-tree', 'a'.repeat(40)]), /must be provided together/)
    assert.throws(() => auditParseArgs(['--pins', '--record', '--effects-root', EFFECTS_DIR, '--effects-tree', 'a'.repeat(40)]), /only with --check or --pins --check/)
    assert.throws(() => auditParseArgs(['--perf', '--check', '--effects-root', EFFECTS_DIR, '--effects-tree', 'a'.repeat(40)]), /only with --check or --pins --check/)
    assert.throws(() => auditParseArgs(['--pins', '--check', '--providers', '--effects-root', EFFECTS_DIR, '--effects-tree', 'a'.repeat(40)]), /only with --check or --pins --check/)
    assert.throws(() => auditParseArgs(['--pins', '--record', '--history-repo', REPO_ROOT]), /only with --check or --pins --check/)
    assert.throws(() => auditParseArgs(['--perf', '--check', '--history-repo', REPO_ROOT]), /only with --check or --pins --check/)

    assert.throws(() => parseBundleEffectsArgs(['--effects-root', EFFECTS_DIR]), /must be provided together/)
    assert.throws(() => parseBundleEffectsArgs(['--effects-tree', 'a'.repeat(40)]), /must be provided together/)
    const parsedBundle = parseBundleEffectsArgs([
        '--effects-root', EFFECTS_DIR,
        '--effects-tree', 'a'.repeat(40),
        '--out', '/tmp/out-effects',
        '--minify-shaders',
    ])
    assert.equal(parsedBundle.effectsRoot, EFFECTS_DIR)
    assert.equal(parsedBundle.effectsTreeId, 'a'.repeat(40))
    assert.equal(parsedBundle.outRoot, '/tmp/out-effects')
    assert.equal(parsedBundle.minifyShaders, true)

    await withTempCopy((tmp) => {
        const src = path.join(tmp, 'src-effects')
        const out = path.join(tmp, 'out-effects')
        fs.mkdirSync(src, { recursive: true })
        makeMiniEffectsDir(src)
        const { stringCatalogs } = copyEffectCatalogAssets(src, out)
        assert.deepEqual(stringCatalogs, ['strings.en.json'])
        const manifest = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'))
        assert.equal(Object.hasOwn(manifest['synth/sample'], 'includes'), false)
        assert.deepEqual(
            JSON.parse(fs.readFileSync(path.join(out, 'strings.en.json'), 'utf8')),
            { 'synth/sample.label': 'Sample' },
        )
    })
})

function gitIn(cwd, args) {
    return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim()
}

function initTempFixtureRepo(cwd, branch) {
    gitIn(cwd, ['init', '-b', branch])
    let name = ''
    let email = ''
    try { name = execFileSync('git', ['config', '--global', 'user.name'], { encoding: 'utf8' }).trim() } catch {}
    try { email = execFileSync('git', ['config', '--global', 'user.email'], { encoding: 'utf8' }).trim() } catch {}
    if (!name) gitIn(cwd, ['config', 'user.name', 'Test Author'])
    if (!email) gitIn(cwd, ['config', 'user.email', 'test@example.com'])
}

function makeSignedAttestation(repoRoot, effectId, parityCase) {
    const casePath = path.join(repoRoot, 'shaders/effects', effectId, 'parity-case.json')
    const sourceHash = computeParitySourceHash(repoRoot, parityCase)
    const caseHash = crypto.createHash('sha256').update(fs.readFileSync(casePath)).digest('hex')
    const makeFrame = () => ({
        width: 4,
        height: 4,
        nonzeroRgbPixels: 16,
        nonzeroAlphaPixels: 16,
        uniqueColors: 4,
    })
    return {
        schemaVersion: 2,
        effect: effectId,
        sourceHash,
        caseHash,
        resolution: parityCase.resolution,
        frames: {
            webgl2: makeFrame(),
            webgpu: makeFrame(),
        },
        execution: {
            webgl2TargetPasses: 1,
            webgpuTargetPasses: 1,
        },
        parity: {
            epsilon: 0,
            maxDiff: 0,
            meanDiff: 0,
            mismatchCount: 0,
            mismatchPercent: 0,
        },
    }
}

test('split-checkout dependent awaiting replacement uses engine historyRepo and validates Hub effectsRoot', async () => {
    await withTempCopy(async (tmp) => {
        const historyRepo = path.join(tmp, 'engine-history')
        const cleanRepo = path.join(tmp, 'clean-hub')
        fs.mkdirSync(historyRepo, { recursive: true })
        fs.mkdirSync(cleanRepo, { recursive: true })

        initTempFixtureRepo(historyRepo, '2.x')
        initTempFixtureRepo(cleanRepo, 'main')

        const waveRel = 'shaders/tests/fixtures/w25/waves.json'
        const waveFile = {
            schemaVersion: 1,
            through: 'A',
            awaiting: ['synth/awaiting'],
            waves: {
                A: ['synth/dep'],
                B: ['synth/awaiting', 'synth/caller'],
                C: [],
                D: [],
                E: [],
            },
        }
        const writeEffect = (base, id, { glsl, wgsl, def, parityCase }) => {
            const dir = path.join(base, 'shaders/effects', id)
            fs.mkdirSync(path.join(dir, 'glsl'), { recursive: true })
            fs.mkdirSync(path.join(dir, 'wgsl'), { recursive: true })
            fs.writeFileSync(path.join(dir, 'definition.js'), `export default ${JSON.stringify(def)}\n`)
            fs.writeFileSync(path.join(dir, 'definition.json'), JSON.stringify(def))
            fs.writeFileSync(path.join(dir, 'glsl/main.glsl'), glsl)
            fs.writeFileSync(path.join(dir, 'wgsl/main.wgsl'), wgsl)
            fs.writeFileSync(path.join(dir, 'parity-case.json'), JSON.stringify(parityCase))
        }
        const mkCase = (id, effects) => ({
            schemaVersion: 1,
            effects,
            dsl: 'search synth\nmain()',
            surface: 'o0',
            resolution: [4, 4],
            epsilon: 0,
            requireColorVariation: true,
        })
        const mkDef = (func, includes = []) => ({
            namespace: 'synth',
            func,
            ...(includes.length ? { includes } : {}),
            passes: [{ name: 'main', program: 'main', inputs: {}, outputs: { color: 'o0' } }],
        })

        fs.mkdirSync(path.dirname(path.join(historyRepo, waveRel)), { recursive: true })
        fs.writeFileSync(path.join(historyRepo, waveRel), JSON.stringify(waveFile, null, 2))
        fs.mkdirSync(path.join(historyRepo, 'shaders/shared'), { recursive: true })
        fs.writeFileSync(path.join(historyRepo, 'shaders/shared/common.glsl'), '// shared v1\n')

        const depCase = mkCase('synth/dep', ['synth/dep'])
        const awaitingCase = mkCase('synth/awaiting', ['synth/awaiting'])
        const callerCase = mkCase('synth/caller', ['synth/caller', 'synth/awaiting', 'synth/dep'])
        writeEffect(historyRepo, 'synth/dep', {
            glsl: '#include "../shared/common.glsl"\n// dep\n',
            wgsl: '// dep wgsl\n',
            def: mkDef('dep', ['shared/common.glsl']),
            parityCase: depCase,
        })
        writeEffect(historyRepo, 'synth/awaiting', {
            glsl: '// awaiting\n',
            wgsl: '// awaiting wgsl\n',
            def: mkDef('awaiting'),
            parityCase: awaitingCase,
        })
        writeEffect(historyRepo, 'synth/caller', {
            glsl: '// caller\n',
            wgsl: '// caller wgsl\n',
            def: mkDef('caller'),
            parityCase: callerCase,
        })
        gitIn(historyRepo, ['add', '.'])
        gitIn(historyRepo, ['commit', '-m', 'boundary through A'])

        // Write attestations after tracking so paritySourceFiles sees tracked files.
        for (const [id, pCase] of [['synth/awaiting', awaitingCase], ['synth/caller', callerCase]]) {
            const att = makeSignedAttestation(historyRepo, id, pCase)
            fs.writeFileSync(path.join(historyRepo, 'shaders/effects', id, 'parity-attestation.json'), JSON.stringify(att, null, 2))
        }
        gitIn(historyRepo, ['add', '.'])
        gitIn(historyRepo, ['commit', '-m', 'record attestations'])

        // Populate cleanRepo with unrelated git history (no "through" boundary commit),
        // matching Hub's assembled .build/engine/ layout where waves.json is unpacked, not committed.
        fs.writeFileSync(path.join(cleanRepo, 'engine.json'), `${JSON.stringify({ commit: '0'.repeat(40) })}\n`)
        gitIn(cleanRepo, ['add', 'engine.json'])
        gitIn(cleanRepo, ['commit', '-m', 'hub initial import'])
        fs.mkdirSync(path.dirname(path.join(cleanRepo, waveRel)), { recursive: true })
        fs.writeFileSync(path.join(cleanRepo, waveRel), JSON.stringify(waveFile, null, 2))
        fs.mkdirSync(path.join(cleanRepo, 'shaders/shared'), { recursive: true })
        fs.writeFileSync(path.join(cleanRepo, 'shaders/shared/common.glsl'), '// shared v1\n')
        fs.cpSync(path.join(historyRepo, 'shaders/effects'), path.join(cleanRepo, 'shaders/effects'), { recursive: true })

        const fxRoot = path.join(cleanRepo, 'shaders/effects')
        const { treeId } = computeDirectoryGitTreeId(fxRoot)

        // Without historyRepo, cleanRepo fails with no boundary commit.
        const noHistory = await verifyDependentAwaitingReplacement(cleanRepo, 'synth/caller', callerCase)
        assert.equal(noHistory.ok, false)
        assert.match(noHistory.errors[0], /found no boundary commit/)

        // With historyRepo + exact effectsRoot/effectsTreeId, split checkout passes.
        const okRes = await verifyDependentAwaitingReplacement(cleanRepo, 'synth/caller', callerCase, {
            historyRepo,
            effectsRoot: fxRoot,
            effectsTreeId: treeId,
        })
        assert.equal(okRes.ok, true, okRes.errors.join('; '))

        // Extra untracked file in effectsRoot is rejected.
        const extra = path.join(fxRoot, 'untracked.txt')
        fs.writeFileSync(extra, 'nope\n')
        assert.throws(
            () => computeDirectoryGitTreeId(fxRoot) && verifyEffectsTree(fxRoot, treeId),
            /does not match Git tree/,
        )
        await assert.rejects(
            () => verifyDependentAwaitingReplacement(cleanRepo, 'synth/caller', callerCase, {
                historyRepo,
                effectsRoot: fxRoot,
                effectsTreeId: treeId,
            }),
            /does not match Git tree/,
        )
        fs.unlinkSync(extra)

        // Changed non-awaiting effect shader (even with updated treeId) is rejected against boundary.
        const depGlsl = path.join(fxRoot, 'synth/dep/glsl/main.glsl')
        const origGlsl = fs.readFileSync(depGlsl, 'utf8')
        fs.writeFileSync(depGlsl, '#include "../shared/common.glsl"\n// changed dep\n')
        const mutatedTree = computeDirectoryGitTreeId(fxRoot).treeId
        const mutatedRes = await verifyDependentAwaitingReplacement(cleanRepo, 'synth/caller', callerCase, {
            historyRepo,
            effectsRoot: fxRoot,
            effectsTreeId: mutatedTree,
        })
        assert.equal(mutatedRes.ok, false)
        assert.ok(mutatedRes.errors.some(err => err.includes('non-awaiting effect synth/dep modified shaders/effects/synth/dep/glsl/main.glsl')))
        fs.writeFileSync(depGlsl, origGlsl)

        // Changed shared shader include in cleanRepo is rejected against boundary.
        const sharedFile = path.join(cleanRepo, 'shaders/shared/common.glsl')
        fs.writeFileSync(sharedFile, '// shared v2\n')
        const sharedRes = await verifyDependentAwaitingReplacement(cleanRepo, 'synth/caller', callerCase, {
            historyRepo,
            effectsRoot: fxRoot,
            effectsTreeId: treeId,
        })
        assert.equal(sharedRes.ok, false)
        assert.ok(sharedRes.errors.some(err => err.includes('changed shared shader include shaders/shared/common.glsl')))
        fs.writeFileSync(sharedFile, '// shared v1\n')

        // Real engine smoke: verify awaiting & dependent checks accept extracted Hub tree
        // in an assembled layout (shaders/effects beside shaders/src) using REPO_ROOT as historyRepo.
        const assembled = path.join(tmp, 'assembled')
        const realFx = path.join(assembled, 'shaders/effects')
        fs.mkdirSync(realFx, { recursive: true })
        const tarPath = path.join(tmp, 'fx.tar')
        execFileSync('git', ['-C', REPO_ROOT, 'archive', '--format=tar', '-o', tarPath, 'HEAD:shaders/effects'])
        execFileSync('tar', ['-xf', tarPath, '-C', realFx])
        fs.unlinkSync(tarPath)
        fs.cpSync(path.join(REPO_ROOT, 'shaders/src'), path.join(assembled, 'shaders/src'), { recursive: true })
        const realTree = execFileSync('git', ['-C', REPO_ROOT, 'rev-parse', 'HEAD:shaders/effects'], { encoding: 'utf8' }).trim()

        // Explicit effectsRoot outside REPO_ROOT still computes the identical canonical parity source hash.
        const render3dCase = JSON.parse(fs.readFileSync(path.join(realFx, 'render/render3d/parity-case.json'), 'utf8'))
        assert.equal(
            computeParitySourceHash(REPO_ROOT, render3dCase, { effectsRoot: realFx, effectsTreeId: realTree }),
            computeParitySourceHash(REPO_ROOT, render3dCase),
        )

        const awaitingReal = await verifyAwaitingReplacement(REPO_ROOT, 'render/render3d', {
            effectsRoot: realFx,
            effectsTreeId: realTree,
            historyRepo: REPO_ROOT,
        })
        assert.equal(awaitingReal.ok, true, awaitingReal.errors.join('; '))

        const pinRes = await auditPins(REPO_ROOT, {
            mode: 'check',
            listed: ['filter3d/flow3d', 'filter3d/palette3d', 'synth3d/fractal3d', 'synth3d/shape3d'],
            effectsRoot: realFx,
            effectsTreeId: realTree,
            historyRepo: REPO_ROOT,
        })
        assert.deepEqual(pinRes.problems, [])
        assert.deepEqual(pinRes.dependentReplaced, ['filter3d/flow3d', 'filter3d/palette3d', 'synth3d/fractal3d', 'synth3d/shape3d'])

        // Exercise mismatched input directly through the --pins --check CLI (ensuring flags are not dropped after parseArgs).
        const cliBadTree = spawnSync(process.execPath, [
            path.join(REPO_ROOT, 'scripts/audit-portable-migration.mjs'),
            '--pins', '--check',
            '--effects', 'filter3d/flow3d',
            '--effects-root', realFx,
            '--effects-tree', '0'.repeat(40),
            '--history-repo', REPO_ROOT,
        ], { cwd: REPO_ROOT, encoding: 'utf8' })
        assert.notEqual(cliBadTree.status, 0)
        assert.match(cliBadTree.stderr, /does not match Git tree/)

        const cliExtra = path.join(realFx, 'extra.txt')
        fs.writeFileSync(cliExtra, 'unexpected\n')
        const cliExtraRun = spawnSync(process.execPath, [
            path.join(REPO_ROOT, 'scripts/audit-portable-migration.mjs'),
            '--pins', '--check',
            '--effects', 'filter3d/flow3d',
            '--effects-root', realFx,
            '--effects-tree', realTree,
            '--history-repo', REPO_ROOT,
        ], { cwd: REPO_ROOT, encoding: 'utf8' })
        fs.unlinkSync(cliExtra)
        assert.notEqual(cliExtraRun.status, 0)
        assert.match(cliExtraRun.stderr, /does not match Git tree/)

        // Non-replaced effect pin with mismatched effectsRoot fails closed instead of rendering engine effects.
        await assert.rejects(
            () => auditPins(REPO_ROOT, {
                mode: 'check',
                listed: ['synth/noise'],
                effectsRoot: realFx,
                effectsTreeId: realTree,
                historyRepo: REPO_ROOT,
            }),
            /requires effectsRoot to match/,
        )
    })
})

test('local dist wrappers resolve split and legacy manifest layouts without changing CanvasRenderer basePath contract', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-layout-wrappers-'))
    try {
        // 1. pin-effect-pixels.mjs bundleSources keeps basePath at dist root and core under /shaders
        const splitRoot = path.join(tempRoot, 'split-dist')
        fs.mkdirSync(path.join(splitRoot, 'shaders'), { recursive: true })
        fs.mkdirSync(path.join(splitRoot, 'effects'), { recursive: true })
        fs.writeFileSync(path.join(splitRoot, 'shaders/noisemaker-shaders-core.esm.js'), '')
        fs.writeFileSync(path.join(splitRoot, 'effects/manifest.json'), '{}')
        assert.deepEqual(bundleSources('http://127.0.0.1/__bundles', splitRoot), {
            core: 'http://127.0.0.1/__bundles/shaders/noisemaker-shaders-core.esm.js',
            basePath: 'http://127.0.0.1/__bundles',
            bundlePath: 'http://127.0.0.1/__bundles/effects',
        })
        // CDN URL unchanged
        assert.deepEqual(
            bundleSources('https://shaders.noisedeck.app/2.0.0-pre.27', 'https://shaders.noisedeck.app/2.0.0-pre.27'),
            {
                core: 'https://shaders.noisedeck.app/2.0.0-pre.27/noisemaker-shaders-core.esm.js',
                basePath: 'https://shaders.noisedeck.app/2.0.0-pre.27',
                bundlePath: 'https://shaders.noisedeck.app/2.0.0-pre.27/effects',
            },
        )

        // 2. CanvasRenderer keeps ${basePath}/effects/... contract across split dist, CDN, and source mode
        const requested = []
        const origFetch = globalThis.fetch
        globalThis.fetch = async (url) => {
            requested.push(String(url))
            return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        try {
            const distSrc = bundleSources('http://127.0.0.1/__bundles', splitRoot)
            const distRenderer = new CanvasRenderer({
                basePath: distSrc.basePath,
                useBundles: true,
                bundlePath: distSrc.bundlePath,
            })
            await distRenderer.loadManifest()
            await distRenderer.setLocale('es')
            assert.deepEqual(requested, [
                'http://127.0.0.1/__bundles/effects/manifest.json',
                'http://127.0.0.1/__bundles/effects/strings.en.json',
                'http://127.0.0.1/__bundles/effects/strings.es.json',
            ])

            requested.length = 0
            const cdnSrc = bundleSources('https://shaders.noisedeck.app/2.0.0-pre.27', 'https://shaders.noisedeck.app/2.0.0-pre.27')
            const cdnRenderer = new CanvasRenderer({
                basePath: cdnSrc.basePath,
                useBundles: true,
                bundlePath: cdnSrc.bundlePath,
            })
            await cdnRenderer.loadManifest()
            await cdnRenderer.setLocale('es')
            assert.deepEqual(requested, [
                'https://shaders.noisedeck.app/2.0.0-pre.27/effects/manifest.json',
                'https://shaders.noisedeck.app/2.0.0-pre.27/effects/strings.en.json',
                'https://shaders.noisedeck.app/2.0.0-pre.27/effects/strings.es.json',
            ])

            requested.length = 0
            const srcRenderer = new CanvasRenderer({
                basePath: '/local/shaders',
                useBundles: false,
            })
            await srcRenderer.loadManifest()
            await srcRenderer.setLocale('es')
            assert.deepEqual(requested, [
                '/local/shaders/effects/manifest.json',
                '/local/shaders/effects/strings.en.json',
                '/local/shaders/effects/strings.es.json',
            ])
        } finally {
            globalThis.fetch = origFetch
        }

        // 3. portable-catalog-render.mjs accepts split OR legacy layout and rejects duplicated/missing catalogs
        assert.equal(
            resolveEffectsBundleBasePath(splitRoot, 'http://127.0.0.1/__catalog_bundles__/effects'),
            'http://127.0.0.1/__catalog_bundles__/effects',
        )
        const legacyRoot = path.join(tempRoot, 'legacy-ref')
        fs.mkdirSync(path.join(legacyRoot, 'shaders/effects'), { recursive: true })
        fs.writeFileSync(path.join(legacyRoot, 'shaders/effects/manifest.json'), '{}')
        assert.equal(
            resolveEffectsBundleBasePath(legacyRoot, 'http://127.0.0.1/__catalog_bundles__/effects'),
            'http://127.0.0.1/__catalog_bundles__/effects/shaders',
        )
        const emptyRoot = path.join(tempRoot, 'empty')
        fs.mkdirSync(emptyRoot, { recursive: true })
        assert.throws(() => resolveEffectsBundleBasePath(emptyRoot, 'http://127.0.0.1/__catalog_bundles__/effects'), /exactly one manifest layout/)
        const dupRoot = path.join(tempRoot, 'dup')
        fs.mkdirSync(path.join(dupRoot, 'effects'), { recursive: true })
        fs.mkdirSync(path.join(dupRoot, 'shaders/effects'), { recursive: true })
        fs.writeFileSync(path.join(dupRoot, 'effects/manifest.json'), '{}')
        fs.writeFileSync(path.join(dupRoot, 'shaders/effects/manifest.json'), '{}')
        assert.throws(() => resolveEffectsBundleBasePath(dupRoot, 'http://127.0.0.1/__catalog_bundles__/effects'), /exactly one manifest layout/)

        // 4. portable-catalog-render.mjs excludes only exact catalog JSON, keeping .js?v=2 and other URLs strict
        const bp = 'http://127.0.0.1/__catalog_bundles__/effects/effects'
        assert.equal(isCatalogMetadataResponse(bp, `${bp}/manifest.json`), true)
        assert.equal(isCatalogMetadataResponse(bp, `${bp}/strings.en.json`), true)
        assert.equal(isCatalogMetadataResponse(bp, `${bp}/strings.pt-BR.json`), true)
        assert.equal(isCatalogMetadataResponse(bp, `${bp}/manifest.json?v=2`), false)
        assert.equal(isCatalogMetadataResponse(bp, `${bp}/manifest.json#frag`), false)
        assert.equal(isCatalogMetadataResponse(bp, `${bp}/%6danifest.json`), false)
        assert.equal(isCatalogMetadataResponse(bp, `${bp}/extra.json`), false)
        assert.equal(isCatalogMetadataResponse(bp, `${bp}/synth/noise.js`), false)
        assert.equal(isCatalogMetadataResponse(bp, `${bp}/synth/noise.js?v=2`), false)
        assert.equal(isCatalogMetadataResponse(bp, `${bp}/synth/manifest.json`), false)
        assert.equal(isCatalogMetadataResponse(bp, `${bp}/../manifest.json`), false)
    } finally {
        fs.rmSync(tempRoot, { recursive: true, force: true })
    }
})
