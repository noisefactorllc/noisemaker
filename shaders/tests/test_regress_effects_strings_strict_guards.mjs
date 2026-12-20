import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

import { runRegression } from '../../scripts/regress.js'
import { buildEffectBundle, loadEffectShaders, parseBundleEffectsArgs } from '../../scripts/bundle-effects.js'
import { buildCatalog, parseGenerateEffectStringsArgs } from '../../shaders/scripts/generate-effect-strings.mjs'

test('regress.js runRegression validates spawn, python, shape, numeric params, and tolerance upfront', () => {
    let called = false
    const fakeSpawn = () => {
        called = true
        return { status: 0, stdout: '[]' }
    }
    assert.throws(() => runRegression({ spawn: null }), TypeError)
    assert.throws(() => runRegression({ spawn: fakeSpawn, python: '' }), TypeError)
    assert.throws(() => runRegression({ spawn: fakeSpawn, python: 'python3\0bad' }), TypeError)
    assert.throws(() => runRegression({ spawn: fakeSpawn, shape: [16] }), TypeError)
    assert.throws(() => runRegression({ spawn: fakeSpawn, shape: [0, 16] }), RangeError)
    assert.throws(() => runRegression({ spawn: fakeSpawn, shape: [16, 1.5] }), RangeError)
    assert.throws(() => runRegression({ spawn: fakeSpawn, time: Number.NaN }), RangeError)
    assert.throws(() => runRegression({ spawn: fakeSpawn, seed: Number.POSITIVE_INFINITY }), RangeError)
    assert.throws(() => runRegression({ spawn: fakeSpawn, speed: '1' }), TypeError)
    assert.throws(() => runRegression({ spawn: fakeSpawn, tolerance: -1 }), RangeError)
    assert.equal(called, false)
})

test('bundle-effects.js rejects NUL-byte roots, non-string CLI entries, and duplicate flags', async () => {
    assert.throws(() => loadEffectShaders('synth', 'noise', {}, false, { effectsRoot: '/tmp/e\0bad' }), TypeError)
    assert.throws(() => loadEffectShaders('synth', 'noise', {}, false, { sharedRoot: '/tmp/s\0bad' }), TypeError)
    await assert.rejects(() => buildEffectBundle('synth', 'noise', {}, false, { effectsRoot: '/tmp/e\0bad' }), TypeError)
    await assert.rejects(() => buildEffectBundle('synth', 'noise', {}, false, { sharedRoot: '/tmp/s\0bad' }), TypeError)
    await assert.rejects(() => buildEffectBundle('synth', 'noise', {}, false, { outRoot: '/tmp/o\0bad' }), TypeError)

    assert.throws(() => parseBundleEffectsArgs([123]), TypeError)
    assert.throws(() => parseBundleEffectsArgs(['--namespace', 'synth', null]), TypeError)
    assert.throws(() => parseBundleEffectsArgs(['--namespace', 'synth', '--namespace', 'filter']), /Duplicate|--namespace/i)
    assert.throws(() => parseBundleEffectsArgs(['--effect', 'noise', '--effect', 'solid']), /Duplicate|--effect/i)
    assert.throws(() => parseBundleEffectsArgs(['--minify-shaders', '--minify-shaders']), /Duplicate|--minify-shaders/i)
})

test('generate-effect-strings.mjs rejects NUL-byte effectsRoot and non-string CLI entries', async () => {
    await assert.rejects(() => buildCatalog('/tmp/effects\0bad'), TypeError)
    assert.throws(() => parseGenerateEffectStringsArgs([123]), TypeError)
    assert.throws(() => parseGenerateEffectStringsArgs([null]), TypeError)

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'effect-strings-root-guards-'))
    const fileRoot = path.join(tmpRoot, 'not-a-dir')
    const missingRoot = path.join(tmpRoot, 'missing-dir')
    try {
        fs.writeFileSync(fileRoot, 'not a dir\n')
        await assert.rejects(() => buildCatalog(fileRoot), /effectsRoot must be an existing directory/)
        await assert.rejects(() => buildCatalog(missingRoot), /effectsRoot must be an existing directory/)
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
})

test('generate-effect-strings.mjs falls back on whitespace name/label and omits blank description, param keys, and choice keys', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'effect-strings-blank-guards-'))
    const defJsonName = ['definition', 'json'].join('.')
    try {
        const effectDir = path.join(tmpRoot, 'synth', 'blankFields')
        fs.mkdirSync(effectDir, { recursive: true })
        fs.writeFileSync(
            path.join(effectDir, defJsonName),
            JSON.stringify({
                name: '   ',
                description: '  \t  ',
                globals: {
                    '   ': {
                        type: 'float',
                        ui: { control: 'slider' },
                    },
                    mixAmount: {
                        type: 'float',
                        ui: { label: '   ', control: 'slider' },
                    },
                    mode: {
                        type: 'int',
                        ui: { label: 'mode', control: 'dropdown' },
                        choices: { '   ': 0, alphaBeta: 1 },
                    },
                },
            }),
        )
        const catalog = await buildCatalog(tmpRoot)
        assert.equal(catalog['synth/blankFields'], 'blank fields')
        assert.equal(Object.hasOwn(catalog, 'synth/blankFields#desc'), false)
        assert.equal(Object.hasOwn(catalog, 'synth/blankFields.   '), false)
        assert.equal(catalog['synth/blankFields.mixAmount'], 'mix amount')
        assert.equal(catalog['synth/blankFields.mode'], 'mode')
        assert.equal(Object.hasOwn(catalog, 'synth/blankFields.mode.   '), false)
        assert.equal(catalog['synth/blankFields.mode.alphaBeta'], 'alpha beta')
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
})
