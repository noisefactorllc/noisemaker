import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
    checkW25WavesFile,
    parseGenerateW25WavesArgs,
} from '../scripts/generate-w25-waves.mjs'
import {
    buildTilingCheckDsl,
    parseTilingArgs,
} from '../../scripts/check-w25-tiling.mjs'
import {
    checkDownstreamParticleStateSize,
    checkPointsEmitDefinition,
    parseParticleArgs,
} from '../../scripts/check-w25-particles.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const WAVES_SCRIPT = path.join(REPO_ROOT, 'shaders/scripts/generate-w25-waves.mjs')
const TILING_SCRIPT = path.join(REPO_ROOT, 'scripts/check-w25-tiling.mjs')
const PARTICLES_SCRIPT = path.join(REPO_ROOT, 'scripts/check-w25-particles.mjs')

test('generate-w25-waves validates CLI flags and tolerates non-existent argv[1] on import', () => {
    assert.deepEqual(parseGenerateW25WavesArgs([]), { write: false, check: true })
    assert.deepEqual(parseGenerateW25WavesArgs(['--check']), { write: false, check: true })
    assert.deepEqual(parseGenerateW25WavesArgs(['--write']), { write: true, check: false })
    assert.throws(() => parseGenerateW25WavesArgs(['--wirte']), /Unknown argument/)
    assert.throws(() => parseGenerateW25WavesArgs(['--write', '--check']), /cannot be combined/)

    const cliUnknown = spawnSync(process.execPath, [WAVES_SCRIPT, '--wirte'], {
        encoding: 'utf8',
        timeout: 15000,
    })
    assert.equal(cliUnknown.status, 2)
    assert.match(cliUnknown.stderr, /Unknown argument: --wirte/)

    const cliBoth = spawnSync(process.execPath, [WAVES_SCRIPT, '--write', '--check'], {
        encoding: 'utf8',
        timeout: 15000,
    })
    assert.equal(cliBoth.status, 2)
    assert.match(cliBoth.stderr, /cannot be combined/)

    const importWithFakeArgv1 = spawnSync(
        process.execPath,
        [
            '--input-type=module',
            '-e',
            `process.argv[1] = '/nonexistent/path/w25-waves.mjs'; await import(${JSON.stringify(pathToFileURL(WAVES_SCRIPT).href)}); console.log('IMPORT_OK')`,
        ],
        { encoding: 'utf8', timeout: 15000 }
    )
    assert.equal(importWithFakeArgv1.status, 0, importWithFakeArgv1.stderr)
    assert.match(importWithFakeArgv1.stdout, /IMPORT_OK/)
})

test('checkW25WavesFile normalizes CRLF line endings and rejects invalid JSON roots cleanly', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'w25-waves-guards-'))
    try {
        const canonical = fs.readFileSync(path.join(REPO_ROOT, 'shaders/tests/fixtures/w25/waves.json'), 'utf8')
        const crlfPath = path.join(tmp, 'waves-crlf.json')
        fs.writeFileSync(crlfPath, canonical.replace(/\n/g, '\r\n'))
        const relCrlf = path.relative(REPO_ROOT, crlfPath)
        const crlfResult = await checkW25WavesFile(REPO_ROOT, relCrlf)
        assert.equal(crlfResult.ok, true, crlfResult.reason)

        const arrPath = path.join(tmp, 'waves-arr.json')
        fs.writeFileSync(arrPath, '[]\n')
        const arrResult = await checkW25WavesFile(REPO_ROOT, path.relative(REPO_ROOT, arrPath))
        assert.equal(arrResult.ok, false)
        assert.match(arrResult.reason, /JSON object/)

        const badPath = path.join(tmp, 'waves-bad.json')
        fs.writeFileSync(badPath, '{not json')
        const badResult = await checkW25WavesFile(REPO_ROOT, path.relative(REPO_ROOT, badPath))
        assert.equal(badResult.ok, false)
        assert.match(badResult.reason, /invalid JSON/)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('check-w25-tiling validates CLI flags before browser launch and handles keyed passes in buildTilingCheckDsl', () => {
    assert.deepEqual(parseTilingArgs([]), {
        staticOnly: false,
        writeExpected: false,
        skipGitCheck: false,
        effects: null,
    })
    assert.deepEqual(parseTilingArgs(['--effects', 'synth/noise, filter/blur']), {
        staticOnly: false,
        writeExpected: false,
        skipGitCheck: false,
        effects: ['synth/noise', 'filter/blur'],
    })
    assert.deepEqual(parseTilingArgs(['--effects=synth/noise']), {
        staticOnly: false,
        writeExpected: false,
        skipGitCheck: false,
        effects: ['synth/noise'],
    })
    assert.throws(() => parseTilingArgs(['--staticonly']), /Unknown argument/)
    assert.throws(() => parseTilingArgs(['--effects']), /--effects requires/)
    assert.throws(() => parseTilingArgs(['--effects', '--static-only']), /--effects requires/)
    assert.throws(() => parseTilingArgs(['--effects', ' , ']), /--effects requires/)
    assert.throws(() => parseTilingArgs(['--write-expected', '--effects', 'synth/noise']), /cannot be combined/)
    assert.throws(() => parseTilingArgs(['--static-only', '--effects', 'synth/noise']), /cannot be combined/)

    // Version 2 keyed passes object must not throw TypeError in is3dConsumerDef
    const keyed3dDsl = buildTilingCheckDsl('filter3d/example3d', {
        func: 'example3d',
        passes: {
            main: {
                program: 'main',
                inputs: { vol: 'inputTex3d' },
                outputs: { fragColor: 'outputTex' },
            },
        },
    })
    assert.match(keyed3dDsl, /noise3d\(volumeSize: x32\)\.example3d\(\)\.renderLit3d\(\)/)
    assert.throws(() => buildTilingCheckDsl('', { func: 'a' }), TypeError)
    assert.throws(() => buildTilingCheckDsl('filter/a', null), TypeError)
    assert.throws(() => buildTilingCheckDsl('filter/a', []), TypeError)

    // CLI rejects conflicting --write-expected --effects immediately with exit code 2 without launching Chromium
    const cliConflict = spawnSync(
        process.execPath,
        [TILING_SCRIPT, '--write-expected', '--effects', 'synth/noise'],
        { encoding: 'utf8', timeout: 15000 }
    )
    assert.equal(cliConflict.status, 2)
    assert.match(cliConflict.stderr, /cannot be combined/)

    const cliUnknown = spawnSync(process.execPath, [TILING_SCRIPT, '--staticonly'], {
        encoding: 'utf8',
        timeout: 15000,
    })
    assert.equal(cliUnknown.status, 2)
    assert.match(cliUnknown.stderr, /Unknown argument: --staticonly/)
})

test('check-w25-particles validates CLI flags, symlink entry, and non-object definitions cleanly', () => {
    assert.deepEqual(parseParticleArgs([]), { fixture: null })
    assert.deepEqual(parseParticleArgs(['--fixture', 'foo.json']), { fixture: 'foo.json' })
    assert.deepEqual(parseParticleArgs(['--fixture=foo.json']), { fixture: 'foo.json' })
    assert.throws(() => parseParticleArgs(['--fixture']), /requires a path/)
    assert.throws(() => parseParticleArgs(['--fixture', '--other']), /requires a path/)
    assert.throws(() => parseParticleArgs(['--fixture', 'a.json', '--fixture', 'b.json']), /only be passed once/)
    assert.throws(() => parseParticleArgs(['--unknown']), /Unknown argument/)

    assert.deepEqual(checkPointsEmitDefinition(null), ['render/pointsEmit: definition must be a plain object'])
    assert.deepEqual(checkPointsEmitDefinition([]), ['render/pointsEmit: definition must be a plain object'])
    assert.ok(
        checkPointsEmitDefinition({ globals: 'not-an-object', passes: 'not-an-object' }).some(
            (msg) => /missing surface global 'heightTex'/.test(msg)
        )
    )
    assert.deepEqual(checkDownstreamParticleStateSize('points/flow', null), ['points/flow: definition must be a plain object'])
    assert.ok(
        checkDownstreamParticleStateSize('points/flow', { globals: 'bad', textures: 'bad' }).some(
            (msg) => /missing hidden global 'stateSize'/.test(msg)
        )
    )

    // Invoking through a symlink still runs main() and fails cleanly on invalid flag
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'w25-particles-symlink-'))
    try {
        const linkPath = path.join(tmp, 'particles-link.mjs')
        fs.symlinkSync(PARTICLES_SCRIPT, linkPath)
        const res = spawnSync(process.execPath, [linkPath, '--fixture', '--bad'], {
            encoding: 'utf8',
            timeout: 15000,
        })
        assert.equal(res.status, 2)
        assert.match(res.stderr, /--fixture requires a path/)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})
