import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import * as standaloneMod from '../../scripts/build-standalone-cli.js'
import * as bundleShadersMod from '../../scripts/bundle-shaders.js'
const { generateCoreModule, parseBundleShadersArgs } = bundleShadersMod
import { buildModuleBundles, parseBuildArgs } from '../../scripts/build.js'

test('build-standalone-cli validates CLI flags and createSEAConfig string paths', async () => {
    assert.equal(typeof standaloneMod.parseBuildStandaloneCliArgs, 'function')
    assert.throws(() => standaloneMod.parseBuildStandaloneCliArgs('bad'), TypeError)
    assert.throws(() => standaloneMod.parseBuildStandaloneCliArgs(['--unknown']), /Unknown argument/)
    assert.deepEqual(standaloneMod.parseBuildStandaloneCliArgs([]), {})

    await assert.rejects(() => standaloneMod.createSEAConfig('', '/example/a.blob', '/example/c.json'), TypeError)
    await assert.rejects(() => standaloneMod.createSEAConfig('/example/e.cjs', '', '/example/c.json'), TypeError)
    await assert.rejects(() => standaloneMod.createSEAConfig('/example/e.cjs', '/example/a.blob', ''), TypeError)

    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sea-cfg-guard-'))
    try {
        const entry = path.join(tmp, 'bundle.cjs')
        const nestedCfg = path.join(tmp, 'nested', 'dir', 'sea-config.json')
        await fs.writeFile(entry, '#!/usr/bin/env node\nconsole.log(1)\n')
        const written = await standaloneMod.createSEAConfig(entry, path.join(tmp, 'sea.blob'), nestedCfg)
        assert.equal(written, nestedCfg)
        const cfg = JSON.parse(await fs.readFile(nestedCfg, 'utf8'))
        assert.equal(cfg.main, entry)
        assert.equal(await fs.readFile(entry, 'utf8'), 'console.log(1)\n')

        // Directory paths for entryPath, blobPath, or configPath must fail with clear regular-file errors
        const entryDir = path.join(tmp, 'entry-dir')
        const blobDir = path.join(tmp, 'blob-dir')
        const cfgDir = path.join(tmp, 'cfg-dir')
        await fs.mkdir(entryDir)
        await fs.mkdir(blobDir)
        await fs.mkdir(cfgDir)
        await assert.rejects(
            () => standaloneMod.createSEAConfig(entryDir, path.join(tmp, 'out.blob'), path.join(tmp, 'out.json')),
            /entryPath.*regular file/i,
        )
        await assert.rejects(
            () => standaloneMod.createSEAConfig(entry, blobDir, path.join(tmp, 'out.json')),
            /blobPath.*regular file/i,
        )
        await assert.rejects(
            () => standaloneMod.createSEAConfig(entry, path.join(tmp, 'out.blob'), cfgDir),
            /configPath.*regular file/i,
        )
    } finally {
        await fs.rm(tmp, { recursive: true, force: true })
    }
})

test('bundle-shaders validates array CLI args and pathOf callback in generateCoreModule', () => {
    assert.throws(() => parseBundleShadersArgs('--minify-shaders'), TypeError)
    assert.throws(() => parseBundleShadersArgs(null), TypeError)
    assert.deepEqual(parseBundleShadersArgs(['--minify-shaders']), { minifyShaders: true })

    assert.throws(() => generateCoreModule('not-a-fn'), TypeError)
    assert.throws(() => generateCoreModule(() => ''), TypeError)
    assert.throws(() => generateCoreModule(() => 123), TypeError)
    const modSrc = generateCoreModule((p) => `./${path.basename(p)}`)
    assert.match(modSrc, /export \* from "\.\/index\.js"/)
})

test('build.js validates array CLI args and non-empty string distDir in buildModuleBundles', () => {
    assert.throws(() => parseBuildArgs('bad'), TypeError)
    assert.throws(() => parseBuildArgs(null), TypeError)
    assert.deepEqual(parseBuildArgs([]), {})

    assert.throws(() => buildModuleBundles(''), TypeError)
    assert.throws(() => buildModuleBundles('   '), TypeError)
    assert.throws(() => buildModuleBundles(null), TypeError)
})

test('build-standalone-cli rejects colliding SEA paths before mutating entryPath and guards isDirectEntry argv1', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sea-cfg-collide-'))
    try {
        const entry = path.join(tmp, 'bundle.cjs')
        const blob = path.join(tmp, 'sea.blob')
        const cfg = path.join(tmp, 'sea-config.json')
        const shebangSrc = '#!/usr/bin/env node\nconsole.log(1)\n'
        await fs.writeFile(entry, shebangSrc)

        await assert.rejects(
            () => standaloneMod.createSEAConfig(entry, blob, path.join(tmp, '.', 'bundle.cjs')),
            /configPath must not match entryPath/,
        )
        assert.equal(await fs.readFile(entry, 'utf8'), shebangSrc)

        await assert.rejects(
            () => standaloneMod.createSEAConfig(entry, path.join(tmp, '.', 'bundle.cjs'), cfg),
            /blobPath must not match entryPath/,
        )
        assert.equal(await fs.readFile(entry, 'utf8'), shebangSrc)
        await assert.rejects(() => fs.stat(cfg), { code: 'ENOENT' })

        await assert.rejects(
            () => standaloneMod.createSEAConfig(entry, cfg, path.join(tmp, '.', 'sea-config.json')),
            /blobPath must not match configPath/,
        )
        assert.equal(await fs.readFile(entry, 'utf8'), shebangSrc)
        await assert.rejects(() => fs.stat(cfg), { code: 'ENOENT' })
    } finally {
        await fs.rm(tmp, { recursive: true, force: true })
    }

    assert.equal(typeof standaloneMod.isDirectEntry, 'function')
    const scriptPath = fileURLToPath(new URL('../../scripts/build-standalone-cli.js', import.meta.url))
    assert.equal(standaloneMod.isDirectEntry(scriptPath), true)
    assert.equal(standaloneMod.isDirectEntry(fileURLToPath(import.meta.url)), false)
    assert.equal(standaloneMod.isDirectEntry(''), false)
    assert.equal(standaloneMod.isDirectEntry(null), false)
    assert.equal(standaloneMod.isDirectEntry({}), false)
    assert.equal(standaloneMod.isDirectEntry(123), false)
})

test('bundle-shaders preflights manifest copy paths and guards isDirectEntry argv1', async () => {
    assert.equal(typeof bundleShadersMod.assertManifestCopyPaths, 'function')
    assert.equal(typeof bundleShadersMod.isDirectEntry, 'function')

    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'bundle-shaders-paths-'))
    try {
        const srcFile = path.join(tmp, 'manifest.json')
        const srcDir = path.join(tmp, 'src-dir')
        const destDir = path.join(tmp, 'dest-dir')
        await fs.writeFile(srcFile, '{}\n')
        await fs.mkdir(srcDir)
        await fs.mkdir(destDir)

        assert.throws(() => bundleShadersMod.assertManifestCopyPaths(srcDir, path.join(tmp, 'out.json')), /manifest source must be a regular file/)
        assert.throws(() => bundleShadersMod.assertManifestCopyPaths(srcFile, destDir), /manifest destination must not be a directory/)
        assert.throws(() => bundleShadersMod.assertManifestCopyPaths(srcFile, path.join(tmp, '.', 'manifest.json')), /manifest destination must not match source/)
        assert.doesNotThrow(() => bundleShadersMod.assertManifestCopyPaths(srcFile, path.join(tmp, 'out.json')))
        assert.doesNotThrow(() => bundleShadersMod.assertManifestCopyPaths(path.join(tmp, 'missing.json'), path.join(tmp, 'out.json')))
    } finally {
        await fs.rm(tmp, { recursive: true, force: true })
    }

    const scriptPath = fileURLToPath(new URL('../../scripts/bundle-shaders.js', import.meta.url))
    assert.equal(bundleShadersMod.isDirectEntry(scriptPath), true)
    assert.equal(bundleShadersMod.isDirectEntry(fileURLToPath(import.meta.url)), false)
    assert.equal(bundleShadersMod.isDirectEntry(''), false)
    assert.equal(bundleShadersMod.isDirectEntry(null), false)
    assert.equal(bundleShadersMod.isDirectEntry(123), false)
    assert.equal(bundleShadersMod.isDirectEntry('/tmp/bundle-shaders\0.js'), false)
})
