import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { analyzeUnusedShaders } from '../../scripts/find-unused-shaders.js'

import {
    generateCoreModule,
    parseBundleShadersArgs,
} from '../../scripts/bundle-shaders.js'
import {
    copyShaderManifest,
    parseBundleSiteArgs,
    stripBundledManifest,
} from '../../scripts/bundle-site.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const BUNDLE_SHADERS_SCRIPT = path.join(REPO_ROOT, 'scripts/bundle-shaders.js')
const BUNDLE_SITE_SCRIPT = path.join(REPO_ROOT, 'scripts/bundle-site.js')

test('unused shader analysis rejects missing roots and files instead of reporting an empty catalog', async () => {
    const root = path.join(REPO_ROOT, 'shaders/tests/fixtures/portable/catalog/filter3d/fixtureVolume')
    await assert.rejects(analyzeUnusedShaders(path.join(root, 'absent')), /effectsDir does not exist/)
    await assert.rejects(analyzeUnusedShaders(path.join(root, 'definition.json')), /effectsDir must be an existing directory/)
    const result = await analyzeUnusedShaders(root)
    assert.equal(result.usedWgslFiles.size, 2)
    assert.deepEqual(result.unused, [])
    assert.deepEqual(result.missingPrograms, [])
})

test('the core-only CLI directs shader minification to the effects bundler before writing', () => {
    const result = spawnSync(process.execPath, ['--permission', '--allow-fs-read=*', BUNDLE_SHADERS_SCRIPT, '--minify-shaders'], {
        encoding: 'utf8',
        timeout: 15000,
    })
    assert.equal(result.status, 2, result.stderr)
    assert.match(result.stderr, /bundle-effects\.js --minify-shaders/)
    assert.equal(result.stdout, '')
})

test('bundle-shaders validates CLI flags and quotes import paths safely', () => {
    assert.deepEqual(parseBundleShadersArgs([]), { minifyShaders: false })
    assert.deepEqual(parseBundleShadersArgs(['--minify-shaders']), { minifyShaders: true })
    assert.throws(() => parseBundleShadersArgs(['--minify-shader']), /Unknown argument/)

    // Paths containing single quotes must remain valid JS module specifiers
    const quotedCode = generateCoreModule((p) => `/example/a'b/${path.basename(p)}`)
    assert.match(quotedCode, /export \* from "\/example\/a'b\/index\.js";/)

    const cliUnknown = spawnSync(process.execPath, [BUNDLE_SHADERS_SCRIPT, '--minify-shader'], {
        encoding: 'utf8',
        timeout: 15000,
    })
    assert.equal(cliUnknown.status, 2)
    assert.match(cliUnknown.stderr, /Unknown argument: --minify-shader/)
})

test('bundle-site guards __proto__ keys, null options, invalid manifest roots, and unknown CLI flags', () => {
    assert.deepEqual(parseBundleSiteArgs([]), {})
    assert.throws(() => parseBundleSiteArgs(['--dry-run']), /Unknown argument/)

    // Own __proto__ key in manifest must stay an own property without mutating prototype
    const protoManifest = JSON.parse('{"__proto__":{"name":"p","includes":["shared/a.glsl"]},"synth/noise":{"name":"noise","includes":["shared/b.glsl"]}}')
    const stripped = stripBundledManifest(protoManifest)
    assert.equal(Object.getPrototypeOf(stripped), Object.prototype)
    assert.equal(Object.hasOwn(stripped, '__proto__'), true)
    assert.equal(Object.hasOwn(stripped['__proto__'], 'includes'), false)
    assert.equal(stripped['__proto__'].name, 'p')
    assert.equal(Object.hasOwn(stripped['synth/noise'], 'includes'), false)
    assert.equal(stripBundledManifest(null), null)

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-site-guards-'))
    try {
        const badManifest = path.join(tmp, 'bad-manifest.json')
        fs.writeFileSync(badManifest, '[]')
        assert.throws(
            () => copyShaderManifest({ manifestSrc: badManifest, manifestDest: path.join(tmp, 'out.json') }),
            /JSON object/
        )

        assert.doesNotThrow(() => copyShaderManifest({ manifestSrc: path.join(tmp, 'nonexistent.json'), manifestDest: path.join(tmp, 'out.json') }))

        const cliUnknown = spawnSync(process.execPath, [BUNDLE_SITE_SCRIPT, '--dry-run'], {
            encoding: 'utf8',
            timeout: 15000,
        })
        assert.equal(cliUnknown.status, 2)
        assert.match(cliUnknown.stderr, /Unknown argument: --dry-run/)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})
