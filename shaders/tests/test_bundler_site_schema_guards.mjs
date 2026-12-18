import assert from 'node:assert/strict'
import test from 'node:test'

import { parseBundleArgs } from '../../scripts/bundle.js'
import { parseBuildCliArgs } from '../../scripts/build-cli.js'
import { copyShaderManifest, parseBundleSiteArgs } from '../../scripts/bundle-site.js'
import { parseGeneratePortableSchemaArgs } from '../scripts/generate-portable-schema.mjs'

test('bundle.js and build-cli.js CLI parsers require argument arrays', () => {
    assert.throws(() => parseBundleArgs('--check'), TypeError)
    assert.throws(() => parseBundleArgs(null), TypeError)
    assert.throws(() => parseBundleArgs(123), TypeError)
    assert.deepEqual(parseBundleArgs([]), {})

    assert.throws(() => parseBuildCliArgs('--check'), TypeError)
    assert.throws(() => parseBuildCliArgs(null), TypeError)
    assert.throws(() => parseBuildCliArgs(123), TypeError)
    assert.deepEqual(parseBuildCliArgs([]), {})
})

test('bundle-site validates array CLI args, non-array options, and non-empty string manifest paths', () => {
    assert.throws(() => parseBundleSiteArgs('--dry-run'), TypeError)
    assert.throws(() => parseBundleSiteArgs(null), TypeError)
    assert.throws(() => parseBundleSiteArgs(123), TypeError)
    assert.deepEqual(parseBundleSiteArgs([]), {})

    assert.throws(() => copyShaderManifest([]), TypeError)
    assert.throws(() => copyShaderManifest('bad'), TypeError)
    assert.throws(() => copyShaderManifest({ manifestSrc: '' }), TypeError)
    assert.throws(() => copyShaderManifest({ manifestSrc: '   ' }), TypeError)
    assert.throws(() => copyShaderManifest({ manifestSrc: null }), TypeError)
    assert.throws(() => copyShaderManifest({ manifestDest: '' }), TypeError)
    assert.throws(() => copyShaderManifest({ manifestDest: '   ' }), TypeError)
    assert.throws(() => copyShaderManifest({ manifestDest: 42 }), TypeError)
})

test('generate-portable-schema CLI parser requires an argument array', () => {
    assert.throws(() => parseGeneratePortableSchemaArgs('--check'), TypeError)
    assert.throws(() => parseGeneratePortableSchemaArgs(null), TypeError)
    assert.throws(() => parseGeneratePortableSchemaArgs(123), TypeError)
    assert.deepEqual(parseGeneratePortableSchemaArgs([]), { check: false })
    assert.deepEqual(parseGeneratePortableSchemaArgs(['--check']), { check: true })
})
