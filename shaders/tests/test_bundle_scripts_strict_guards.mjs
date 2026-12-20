import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { parseBundleArgs } from '../../scripts/bundle.js'
import { generateCoreModule, parseBundleShadersArgs } from '../../scripts/bundle-shaders.js'
import * as bundleSite from '../../scripts/bundle-site.js'

const { copyShaderManifest, parseBundleSiteArgs } = bundleSite
const BUNDLE_SITE_SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../scripts/bundle-site.js')

test('bundle.js rejects non-string CLI entries with TypeError', () => {
    assert.throws(() => parseBundleArgs([123]), TypeError)
    assert.throws(() => parseBundleArgs([null]), TypeError)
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

    assert.equal(typeof bundleSite.isDirectEntry, 'function')
    assert.equal(bundleSite.isDirectEntry(BUNDLE_SITE_SCRIPT), true)
    assert.equal(bundleSite.isDirectEntry(Buffer.from(BUNDLE_SITE_SCRIPT)), false)
    assert.equal(bundleSite.isDirectEntry(pathToFileURL(BUNDLE_SITE_SCRIPT)), false)
    assert.equal(bundleSite.isDirectEntry(123), false)
    assert.equal(bundleSite.isDirectEntry(null), false)
    assert.equal(bundleSite.isDirectEntry(''), false)
})
