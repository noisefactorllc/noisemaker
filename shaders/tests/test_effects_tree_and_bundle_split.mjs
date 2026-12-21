import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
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
} from '../../scripts/lib/w25-waves.mjs'
import {
    check as auditCheck,
    parseArgs as auditParseArgs,
    treeEffectIds,
} from '../../scripts/audit-portable-migration.mjs'
import {
    copyEffectCatalogAssets,
    parseBundleEffectsArgs,
} from '../../scripts/bundle-effects.js'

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
