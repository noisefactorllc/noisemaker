import test from 'node:test'
import assert from 'node:assert/strict'

import { parseBundleArgs } from '../../scripts/bundle.js'
import { generateCoreModule, parseBundleShadersArgs } from '../../scripts/bundle-shaders.js'
import { copyShaderManifest, parseBundleSiteArgs } from '../../scripts/bundle-site.js'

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
