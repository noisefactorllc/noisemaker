import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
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

test('build.js rejects file-backed distDir and directory-blocked bundle outputs without partial writes', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-build-js-guards-'))
    try {
        const fileDist = path.join(tmp, 'file-dist')
        fs.writeFileSync(fileDist, 'not a dir\n')
        assert.throws(() => buildModuleBundles(fileDist), /distDir exists and is not a directory/)

        const esmDirBlocked = path.join(tmp, 'esm-blocked')
        fs.mkdirSync(path.join(esmDirBlocked, 'noisemaker.mjs'), { recursive: true })
        assert.throws(() => buildModuleBundles(esmDirBlocked), /output path must not be a directory/)
        assert.equal(fs.existsSync(path.join(esmDirBlocked, 'noisemaker.umd.js')), false)

        const umdDirBlocked = path.join(tmp, 'umd-blocked')
        fs.mkdirSync(path.join(umdDirBlocked, 'noisemaker.umd.js'), { recursive: true })
        assert.throws(() => buildModuleBundles(umdDirBlocked), /output path must not be a directory/)
        assert.equal(fs.existsSync(path.join(umdDirBlocked, 'noisemaker.mjs')), false)

        const okDist = path.join(tmp, 'ok-dist')
        buildModuleBundles(okDist)
        assert.equal(fs.statSync(path.join(okDist, 'noisemaker.mjs')).isFile(), true)
        assert.equal(fs.statSync(path.join(okDist, 'noisemaker.umd.js')).isFile(), true)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})
