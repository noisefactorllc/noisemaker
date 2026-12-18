import test from 'node:test'
import assert from 'node:assert/strict'

import {
    convertEffects,
    parseMigratePortableArgs,
    wrapperFor,
} from '../../scripts/migrate-portable-effects.mjs'
import {
    analyzeUnusedShaders,
    findReferencedPrograms,
    parseFindUnusedShadersArgs,
} from '../../scripts/find-unused-shaders.js'
import {
    buildW25WaveDocument,
    checkW25WavesFile,
    parseGenerateW25WavesArgs,
} from '../scripts/generate-w25-waves.mjs'

test('migrate-portable-effects validates wrapperFor strings, convertEffects options/roots, and CLI string/blank args', async () => {
    assert.throws(() => wrapperFor('', '/tmp/dir', new Map()), TypeError)
    assert.throws(() => wrapperFor('   ', '/tmp/dir', new Map()), TypeError)
    assert.throws(() => wrapperFor(null, '/tmp/dir', new Map()), TypeError)
    assert.throws(() => wrapperFor('synth/noise', '', new Map()), TypeError)
    assert.throws(() => wrapperFor('synth/noise', '   ', new Map()), TypeError)
    assert.throws(() => wrapperFor('synth/noise', null, new Map()), TypeError)

    await assert.rejects(() => convertEffects([], []), TypeError)
    await assert.rejects(() => convertEffects([], 'bad'), TypeError)
    await assert.rejects(() => convertEffects([], 42), TypeError)
    await assert.rejects(() => convertEffects([], { effectsRoot: '' }), TypeError)
    await assert.rejects(() => convertEffects([], { effectsRoot: '   ' }), TypeError)
    await assert.rejects(() => convertEffects([], { effectsRoot: null }), TypeError)

    assert.throws(() => parseMigratePortableArgs(['--effects-root', 123]), TypeError)
    assert.throws(() => parseMigratePortableArgs(['--convert', 123]), TypeError)
    assert.throws(() => parseMigratePortableArgs(['--convert', '   ']), /--convert|effect/i)
    assert.throws(() => parseMigratePortableArgs(['--convert', 'synth/noise', '--convert', 'synth/perlin']), /--convert|once|duplicate/i)
})

test('find-unused-shaders rejects non-string CLI entries and NUL bytes in paths', async () => {
    assert.throws(() => parseFindUnusedShadersArgs([123]), TypeError)
    assert.throws(() => parseFindUnusedShadersArgs([null]), TypeError)
    await assert.rejects(() => findReferencedPrograms('shaders/effects/a\0b/def.json'), TypeError)
    await assert.rejects(() => analyzeUnusedShaders('shaders/effects\0bad'), TypeError)
})

test('generate-w25-waves rejects non-plain existing metadata, non-string CLI args, and NUL bytes in paths', async () => {
    assert.throws(() => parseGenerateW25WavesArgs([123]), TypeError)
    assert.throws(() => parseGenerateW25WavesArgs(['--check', null]), TypeError)

    await assert.rejects(() => buildW25WaveDocument('/repo', []), TypeError)
    await assert.rejects(() => buildW25WaveDocument('/repo', 'bad'), TypeError)
    await assert.rejects(() => buildW25WaveDocument('/repo', 42), TypeError)

    await assert.rejects(() => checkW25WavesFile('/repo\0bad', 'waves.json'), TypeError)
    await assert.rejects(() => checkW25WavesFile('/repo', 'waves\0.json'), TypeError)
})
