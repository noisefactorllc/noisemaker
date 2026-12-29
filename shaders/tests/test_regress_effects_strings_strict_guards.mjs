import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { compareSimplexValues, runRegression } from '../../scripts/regress.js'
import { buildEffectBundle, loadEffectShaders, parseBundleEffectsArgs } from '../../scripts/bundle-effects.js'
import * as effectStringsMod from '../../shaders/scripts/generate-effect-strings.mjs'
const { buildCatalog, parseGenerateEffectStringsArgs } = effectStringsMod

test('simplex comparisons retain finite means across intermediate overflow', () => {
    const expected = { meanAbsDiff: 1e308, count: 2 }
    assert.deepEqual(compareSimplexValues([1e308, 1e308], [0, 0], 1e308), expected)
    assert.deepEqual(compareSimplexValues([1e308, 0], [-1e308, 0], 1e308), expected)
    assert.throws(() => compareSimplexValues([1e308, 1e308], [0, 0], 9e307), /Regression mismatch/)
    assert.throws(() => compareSimplexValues([1e308], [-1e308], Number.MAX_VALUE), /Regression mismatch/)
})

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

test('generate-effect-strings.mjs handles throwing error message getters, validates all CLI entries upfront, and guards isDirectEntry argv1', async () => {
    // Trailing non-string or sparse hole after an unknown flag must still throw TypeError
    assert.throws(() => parseGenerateEffectStringsArgs(['--unknown', 123]), TypeError)
    const trailingHole = ['--unknown', undefined]
    delete trailingHole[1]
    Object.defineProperty(Array.prototype, 1, { value: '--extra', configurable: true, writable: true })
    try {
        assert.throws(() => parseGenerateEffectStringsArgs(trailingHole), TypeError)
    } finally {
        delete Array.prototype[1]
    }
    assert.throws(() => parseGenerateEffectStringsArgs(['--unknown']), /Unknown argument: --unknown/)

    // Throwing .message getter on thrown Error or plain object must be skipped cleanly instead of aborting buildCatalog
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'effect-strings-getter-guards-'))
    const defJsName = ['definition', 'js'].join('.')
    const defJsonName = ['definition', 'json'].join('.')
    const origError = console.error
    const logged = []
    console.error = (...args) => logged.push(args.join(' '))
    try {
        const errGetterDir = path.join(tmpRoot, 'synth', 'badErrGetter')
        fs.mkdirSync(errGetterDir, { recursive: true })
        fs.writeFileSync(
            path.join(errGetterDir, defJsName),
            'const err = new Error("hidden"); Object.defineProperty(err, "message", { get() { throw new Error("getter boom"); } }); throw err;\n',
        )

        const objGetterDir = path.join(tmpRoot, 'synth', 'badObjGetter')
        fs.mkdirSync(objGetterDir, { recursive: true })
        fs.writeFileSync(
            path.join(objGetterDir, defJsName),
            'const err = {}; Object.defineProperty(err, "message", { get() { throw new Error("obj getter boom"); } }); throw err;\n',
        )

        const goodDir = path.join(tmpRoot, 'synth', 'goodEffect')
        fs.mkdirSync(goodDir, { recursive: true })
        fs.writeFileSync(path.join(goodDir, defJsonName), JSON.stringify({ name: 'Good Effect' }))

        const catalog = await buildCatalog(tmpRoot)
        assert.equal(catalog['synth/goodEffect'], 'Good Effect')
        assert.equal(Object.hasOwn(catalog, 'synth/badErrGetter'), false)
        assert.equal(Object.hasOwn(catalog, 'synth/badObjGetter'), false)
        assert.ok(logged.some((line) => line.includes('skipped synth/badErrGetter')))
        assert.ok(logged.some((line) => line.includes('skipped synth/badObjGetter')))
    } finally {
        console.error = origError
        fs.rmSync(tmpRoot, { recursive: true, force: true })
    }

    // Exported isDirectEntry rejects non-string argv1 including Buffer and URL
    assert.equal(typeof effectStringsMod.isDirectEntry, 'function')
    const scriptPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../shaders/scripts/generate-effect-strings.mjs')
    assert.equal(effectStringsMod.isDirectEntry(scriptPath), true)
    assert.equal(effectStringsMod.isDirectEntry(''), false)
    assert.equal(effectStringsMod.isDirectEntry(null), false)
    assert.equal(effectStringsMod.isDirectEntry(123), false)
    assert.equal(effectStringsMod.isDirectEntry(Buffer.from(scriptPath)), false)
    assert.equal(effectStringsMod.isDirectEntry(pathToFileURL(scriptPath)), false)
    assert.equal(effectStringsMod.isDirectEntry(path.join(path.dirname(scriptPath), 'does-not-exist.mjs')), false)
})
