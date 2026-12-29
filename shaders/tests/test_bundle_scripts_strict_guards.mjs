import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { buildBundle, isDirectEntry, parseBundleArgs } from '../../scripts/bundle.js'
import { generateCoreModule, parseBundleShadersArgs } from '../../scripts/bundle-shaders.js'
import * as bundleSite from '../../scripts/bundle-site.js'

const { copyShaderManifest, parseBundleSiteArgs } = bundleSite
const BUNDLE_SITE_SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../scripts/bundle-site.js')

test('bundle.js rejects non-string CLI entries with TypeError', () => {
    assert.throws(() => parseBundleArgs([123]), TypeError)
    assert.throws(() => parseBundleArgs([null]), TypeError)
    assert.throws(() => parseBundleArgs(['--check', null]), TypeError)
    const trailingSparse = ['--check']
    trailingSparse.length = 2
    assert.throws(() => parseBundleArgs(trailingSparse), TypeError)
})

test('bundle.js rejects NUL bytes before reporting the first unknown argument', () => {
    assert.throws(() => parseBundleArgs(['--check', 'bad\0flag']), /NUL/)
    assert.throws(() => parseBundleArgs(['--check', 'valid']), /Unknown argument: --check/)
    assert.deepEqual(parseBundleArgs([]), {})
})

test('bundle.js guards isDirectEntry argv1 and preflights input/output paths before building', async () => {
    assert.equal(isDirectEntry(123), false)
    assert.equal(isDirectEntry(null), false)
    assert.equal(isDirectEntry(''), false)
    assert.equal(isDirectEntry('/tmp/bundle\0.js'), false)

    await assert.rejects(() => buildBundle(null), TypeError)
    await assert.rejects(() => buildBundle([]), TypeError)
    await assert.rejects(() => buildBundle({ entryPoint: '/tmp/a\0.js' }), TypeError)
    await assert.rejects(() => buildBundle({ presetsDslPath: '   ' }), TypeError)
    await assert.rejects(() => buildBundle({ distDir: 42 }), TypeError)

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-bundle-js-guards-'))
    try {
        const entryFile = path.join(tmp, 'entry.js')
        const presetsFile = path.join(tmp, 'presets.dsl')
        const entryDir = path.join(tmp, 'entry-dir')
        const presetsDir = path.join(tmp, 'presets-dir')
        const fileDist = path.join(tmp, 'file-dist')
        fs.writeFileSync(entryFile, 'export const ok = 1\n')
        fs.writeFileSync(presetsFile, '')
        fs.mkdirSync(entryDir)
        fs.mkdirSync(presetsDir)
        fs.writeFileSync(fileDist, 'not a dir\n')

        await assert.rejects(
            () => buildBundle({ entryPoint: entryDir, presetsDslPath: presetsFile, distDir: path.join(tmp, 'out-1') }),
            /entry point must be a regular file/i,
        )
        assert.equal(fs.existsSync(path.join(tmp, 'out-1')), false)

        await assert.rejects(
            () => buildBundle({ entryPoint: entryFile, presetsDslPath: presetsDir, distDir: path.join(tmp, 'out-2') }),
            /Preset DSL source must be a regular file/i,
        )
        assert.equal(fs.existsSync(path.join(tmp, 'out-2')), false)

        await assert.rejects(
            () => buildBundle({ entryPoint: entryFile, presetsDslPath: presetsFile, distDir: fileDist }),
            /distDir exists and is not a directory/,
        )

        const blockedDist = path.join(tmp, 'blocked-dist')
        fs.mkdirSync(path.join(blockedDist, 'noisemaker.cjs'), { recursive: true })
        await assert.rejects(
            () => buildBundle({ entryPoint: entryFile, presetsDslPath: presetsFile, distDir: blockedDist }),
            /output path must not be a directory/,
        )
        assert.equal(fs.existsSync(path.join(blockedDist, 'noisemaker.bundle.js')), false)

        const collisionDist = path.join(tmp, 'collision-dist')
        fs.mkdirSync(collisionDist)
        const collidingEntry = path.join(collisionDist, 'noisemaker.min.js')
        fs.writeFileSync(collidingEntry, 'export const x = 1\n')
        await assert.rejects(
            () => buildBundle({ entryPoint: collidingEntry, presetsDslPath: presetsFile, distDir: collisionDist }),
            /output path must not match input path/,
        )
        assert.equal(fs.existsSync(path.join(collisionDist, 'noisemaker.bundle.js')), false)

        const okDist = path.join(tmp, 'ok-dist')
        await buildBundle({ entryPoint: entryFile, presetsDslPath: presetsFile, distDir: okDist })
        for (const name of ['noisemaker.bundle.js', 'noisemaker.min.js', 'noisemaker.esm.js', 'noisemaker.cjs']) {
            assert.equal(fs.statSync(path.join(okDist, name)).isFile(), true)
        }
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('bundle-shaders.js rejects non-string CLI entries, duplicate --minify-shaders, and control/NUL chars in pathOf output', () => {
    assert.throws(() => parseBundleShadersArgs([123]), TypeError)
    assert.throws(() => parseBundleShadersArgs(['--minify-shaders', null]), TypeError)
    assert.throws(() => parseBundleShadersArgs(['--minify-shaders', '--minify-shaders']), /Duplicate|--minify-shaders/i)

    assert.throws(() => generateCoreModule(() => './index.js\0bad'), TypeError)
    assert.throws(() => generateCoreModule(() => './index.js\nconsole.log(1)'), TypeError)
    assert.throws(() => generateCoreModule(() => './index.js\rbad'), TypeError)
})

test('bundle-site.js rejects non-string CLI entries and NUL bytes in copyShaderManifest paths', () => {
    assert.throws(() => parseBundleSiteArgs([123]), TypeError)
    assert.throws(() => parseBundleSiteArgs([null]), TypeError)

    assert.throws(() => copyShaderManifest({ manifestSrc: '/tmp/m\0.json' }), TypeError)
    assert.throws(() => copyShaderManifest({ manifestDest: '/tmp/m\0.json' }), TypeError)
})

test('bundle-site.js rejects overwriting manifestSrc in place, validates trailing non-string CLI entries, and guards isDirectEntry argv1', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-bundle-site-inplace-'))
    try {
        const src = path.join(tmp, 'manifest.json')
        const raw = JSON.stringify({ 'synth/noise': { name: 'noise', includes: ['shared/hash.glsl'] } }, null, 2)
        fs.writeFileSync(src, raw)
        assert.throws(
            () => copyShaderManifest({ manifestSrc: src, manifestDest: src }),
            /must not overwrite manifestSrc/,
        )
        assert.equal(fs.readFileSync(src, 'utf8'), raw)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }

    assert.throws(() => parseBundleSiteArgs(['--dry-run', 123]), TypeError)
    assert.throws(() => parseBundleSiteArgs(['--dry-run', null]), TypeError)
    const trailingSparse = ['--dry-run']
    trailingSparse.length = 2
    assert.throws(() => parseBundleSiteArgs(trailingSparse), TypeError)
    assert.throws(() => parseBundleSiteArgs(['--unknown\0flag']), /without NUL bytes|NUL/i)

    assert.equal(typeof bundleSite.isDirectEntry, 'function')
    assert.equal(bundleSite.isDirectEntry(BUNDLE_SITE_SCRIPT), true)
    assert.equal(bundleSite.isDirectEntry(Buffer.from(BUNDLE_SITE_SCRIPT)), false)
    assert.equal(bundleSite.isDirectEntry(pathToFileURL(BUNDLE_SITE_SCRIPT)), false)
    assert.equal(bundleSite.isDirectEntry(123), false)
    assert.equal(bundleSite.isDirectEntry(null), false)
    assert.equal(bundleSite.isDirectEntry(''), false)
    assert.equal(bundleSite.isDirectEntry(`${BUNDLE_SITE_SCRIPT}\0`), false)
})
