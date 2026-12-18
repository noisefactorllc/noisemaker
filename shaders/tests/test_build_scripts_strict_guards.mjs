import test from 'node:test'
import assert from 'node:assert/strict'

import { buildModuleBundles, parseBuildArgs } from '../../scripts/build.js'
import { parseBuildCliArgs } from '../../scripts/build-cli.js'
import { createSEAConfig, parseBuildStandaloneCliArgs } from '../../scripts/build-standalone-cli.js'

test('build.js rejects non-string CLI entries and NUL-byte distDir paths', () => {
    assert.throws(() => parseBuildArgs([123]), TypeError)
    assert.throws(() => parseBuildArgs([null]), TypeError)
    assert.throws(() => buildModuleBundles('/tmp/dist\0bad'), TypeError)
})

test('build-cli.js rejects non-string CLI entries with TypeError', () => {
    assert.throws(() => parseBuildCliArgs([123]), TypeError)
    assert.throws(() => parseBuildCliArgs([null]), TypeError)
})

test('build-standalone-cli.js rejects non-string CLI entries and NUL-byte SEA config paths', async () => {
    assert.throws(() => parseBuildStandaloneCliArgs([123]), TypeError)
    assert.throws(() => parseBuildStandaloneCliArgs([null]), TypeError)

    await assert.rejects(() => createSEAConfig('/tmp/a\0.cjs', '/tmp/a.blob', '/tmp/a.json'), TypeError)
    await assert.rejects(() => createSEAConfig('/tmp/a.cjs', '/tmp/a\0.blob', '/tmp/a.json'), TypeError)
    await assert.rejects(() => createSEAConfig('/tmp/a.cjs', '/tmp/a.blob', '/tmp/a\0.json'), TypeError)
})
