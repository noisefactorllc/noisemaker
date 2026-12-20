import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
    buildEffectBundle,
    loadEffectShaders,
    parseBundleEffectsArgs,
} from '../../scripts/bundle-effects.js'
import {
    auditEffectDiscreteInts,
    checkW25DiscreteInts,
    parseDiscreteIntArgs,
} from '../../scripts/check-w25-discrete-ints.mjs'
import {
    checkCatalogStarters,
    isStatefulStarter,
} from '../../scripts/check-w25-starters.mjs'

test('bundle-effects validates single-dash/blank/traversal CLI flags, safe identifiers, and options objects', async () => {
    assert.throws(() => parseBundleEffectsArgs(['--namespace', '-x']), /--namespace requires a value/)
    assert.throws(() => parseBundleEffectsArgs(['--namespace', '   ']), /--namespace requires a value/)
    assert.throws(() => parseBundleEffectsArgs(['--namespace', '../evil']), /invalid --namespace/i)
    assert.throws(() => parseBundleEffectsArgs(['--effect', '-x']), /--effect requires a value/)
    assert.throws(() => parseBundleEffectsArgs(['--effect', '   ']), /--effect requires a value/)
    assert.throws(() => parseBundleEffectsArgs(['--effect', 'a/b']), /invalid --effect/i)

    // Null options should normalize instead of crashing destructuring; array/blank paths reject with TypeError.
    assert.deepEqual(loadEffectShaders('synth', 'noise', {}, false, null), {})
    assert.throws(() => loadEffectShaders('synth', 'noise', {}, false, []), TypeError)
    assert.throws(() => loadEffectShaders('../evil', 'noise', {}, false), TypeError)
    assert.throws(() => loadEffectShaders('synth', 'a/b', {}, false), TypeError)
    assert.throws(() => loadEffectShaders('synth', 'noise', {}, false, { effectsRoot: '' }), TypeError)

    await assert.rejects(() => buildEffectBundle('../evil', 'noise', {}, false), TypeError)
    await assert.rejects(() => buildEffectBundle('synth', 'a/b', {}, false), TypeError)
    await assert.rejects(() => buildEffectBundle('synth', 'noise', {}, false, []), TypeError)
    await assert.rejects(() => buildEffectBundle('synth', 'noise', {}, false, { outRoot: '   ' }), TypeError)
})

test('check-w25-discrete-ints guards single-dash/duplicate --fixture, null/array options, array globals, and repoRoot', async () => {
    assert.throws(() => parseDiscreteIntArgs(['--fixture', '-x']), /--fixture requires a path/)
    assert.throws(() => parseDiscreteIntArgs(['--fixture', '   ']), /--fixture requires a path/)
    assert.throws(() => parseDiscreteIntArgs(['--fixture', 'a.json', '--fixture', 'b.json']), /only be passed once/)

    assert.doesNotThrow(() => auditEffectDiscreteInts('synth/test', { globals: {} }, null))
    assert.throws(() => auditEffectDiscreteInts('synth/test', { globals: {} }, []), TypeError)
    assert.throws(() => auditEffectDiscreteInts('', { globals: {} }), TypeError)
    const arrayGlobalsAudit = auditEffectDiscreteInts('synth/test', { globals: [{ type: 'int', default: 1 }] })
    assert.deepEqual(arrayGlobalsAudit.intParams, [])

    await assert.rejects(() => checkW25DiscreteInts(''), TypeError)
    await assert.rejects(() => checkW25DiscreteInts('/example/repo', []), TypeError)
    await assert.rejects(() => checkW25DiscreteInts('/example/repo', { approvedParams: 'bad' }), TypeError)
})

test('check-w25-starters guards array definitions/textures/non-object outputs and invalid repoRoot', async () => {
    assert.equal(isStatefulStarter([]), false)
    assert.equal(isStatefulStarter({ textures: ['state0'] }), false)
    assert.equal(isStatefulStarter({ textures3d: ['vol0'] }), false)
    assert.equal(isStatefulStarter({ passes: [{ outputs: 'global_state' }] }), false)

    await assert.rejects(() => checkCatalogStarters(''), TypeError)
    await assert.rejects(() => checkCatalogStarters('   '), TypeError)
    await assert.rejects(() => checkCatalogStarters(null), TypeError)

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'w25-starters-dir-guards-'))
    const fileRoot = path.join(tmpRoot, 'not-a-dir')
    const missingRoot = path.join(tmpRoot, 'missing-root')
    const repoRoot = path.join(tmpRoot, 'repo')
    const wavesDir = path.join(repoRoot, 'shaders', 'tests', 'fixtures', 'w25')
    try {
        fs.writeFileSync(fileRoot, 'not a directory\n')
        await assert.rejects(() => checkCatalogStarters(fileRoot), /requires an existing repoRoot directory/)
        await assert.rejects(() => checkCatalogStarters(missingRoot), /requires an existing repoRoot directory/)

        fs.mkdirSync(wavesDir, { recursive: true })
        fs.writeFileSync(
            path.join(wavesDir, 'waves.json'),
            JSON.stringify({ scopeSets: { starters: ['synth/noise\0bad'] } }),
        )
        await assert.rejects(() => checkCatalogStarters(repoRoot), TypeError)
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
})

test('check-w25-discrete-ints validates all CLI entries upfront including trailing non-strings and sparse fixture holes', () => {
    assert.throws(() => parseDiscreteIntArgs(['--unknown', 123]), TypeError)
    assert.throws(() => parseDiscreteIntArgs(['--fixture', 'a.json', '--fixture', 'b.json', 123]), TypeError)
    const sparseFixture = ['--fixture', undefined]
    delete sparseFixture[1]
    Object.defineProperty(Array.prototype, 1, { value: 'inherited.json', configurable: true, writable: true })
    try {
        assert.throws(() => parseDiscreteIntArgs(sparseFixture), TypeError)
    } finally {
        delete Array.prototype[1]
    }
})
