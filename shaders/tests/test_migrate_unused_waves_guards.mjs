import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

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
import * as generateW25WavesMod from '../scripts/generate-w25-waves.mjs'
const {
    buildW25WaveDocument,
    checkW25WavesFile,
    parseGenerateW25WavesArgs,
} = generateW25WavesMod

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

test('generate-w25-waves rejects sparse awaiting arrays and non-regular wave file paths cleanly', async () => {
    const sparseAwaiting = new Array(2)
    sparseAwaiting[1] = 'synth/noise'
    const prevDesc = Object.getOwnPropertyDescriptor(Array.prototype, 0)
    Object.defineProperty(Array.prototype, 0, {
        value: 'forged/effect',
        writable: true,
        configurable: true,
        enumerable: false,
    })
    try {
        await assert.rejects(
            () => buildW25WaveDocument(undefined, { awaiting: sparseAwaiting }),
            { name: 'TypeError', message: /sparse holes/i },
        )
    } finally {
        if (prevDesc === undefined) delete Array.prototype[0]
        else Object.defineProperty(Array.prototype, 0, prevDesc)
    }

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'w25-waves-dir-guard-'))
    try {
        fs.mkdirSync(path.join(tmp, 'waves-dir'))
        const dirResult = await checkW25WavesFile(tmp, 'waves-dir')
        assert.equal(dirResult.ok, false)
        assert.match(dirResult.reason, /not a regular file/)

        const missingResult = await checkW25WavesFile(tmp, 'missing-waves.json')
        assert.equal(missingResult.ok, false)
        assert.match(missingResult.reason, /missing missing-waves\.json/)

        const fileRoot = path.join(tmp, 'not-a-dir')
        const missingRoot = path.join(tmp, 'missing-root')
        fs.writeFileSync(fileRoot, 'not a dir\n')
        await assert.rejects(() => buildW25WaveDocument(fileRoot), /requires an existing repoRoot directory/)
        await assert.rejects(() => buildW25WaveDocument(missingRoot), /requires an existing repoRoot directory/)
        await assert.rejects(() => checkW25WavesFile(fileRoot, 'waves.json'), /requires an existing repoRoot directory/)
        await assert.rejects(() => checkW25WavesFile(missingRoot, 'waves.json'), /requires an existing repoRoot directory/)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('generate-w25-waves validates existing through values, trailing CLI entries, and isDirectEntry argv1', async () => {
    for (const badThrough of ['Z', '', '   ', 123, {}, []]) {
        await assert.rejects(
            () => buildW25WaveDocument('/example/root', { through: badThrough }),
            (err) => err instanceof TypeError && /through must be null or one of/.test(err.message),
        )
    }

    assert.throws(() => parseGenerateW25WavesArgs(['--unknown', 123]), TypeError)
    assert.throws(() => parseGenerateW25WavesArgs(['--write', '--write', 123]), TypeError)
    assert.throws(() => parseGenerateW25WavesArgs(['--check', '--check', 123]), TypeError)
    const trailingHole = ['--unknown', undefined]
    delete trailingHole[1]
    Object.defineProperty(Array.prototype, 1, { value: '--check', configurable: true, writable: true })
    try {
        assert.throws(() => parseGenerateW25WavesArgs(trailingHole), TypeError)
    } finally {
        delete Array.prototype[1]
    }

    assert.equal(typeof generateW25WavesMod.isDirectEntry, 'function')
    const scriptPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../scripts/generate-w25-waves.mjs')
    assert.equal(generateW25WavesMod.isDirectEntry(scriptPath), true)
    assert.equal(generateW25WavesMod.isDirectEntry(''), false)
    assert.equal(generateW25WavesMod.isDirectEntry(null), false)
    assert.equal(generateW25WavesMod.isDirectEntry(123), false)
    assert.equal(generateW25WavesMod.isDirectEntry(Buffer.from(scriptPath)), false)
    assert.equal(generateW25WavesMod.isDirectEntry(pathToFileURL(scriptPath)), false)
    assert.equal(generateW25WavesMod.isDirectEntry(path.join(path.dirname(scriptPath), 'does-not-exist.mjs')), false)
})
