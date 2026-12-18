import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import * as framingCorpus from '../scripts/framing-corpus.mjs'
import {
    DEFAULT_PACKAGE,
    parseValidatePortableArgs,
    validatePortable,
} from '../../scripts/validate-portable.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '..', '..')
const VERIFY_SCRIPT = path.join(REPO_ROOT, 'scripts/verify-shader-parity-attestations.mjs')

test('verify-shader-parity-attestations guards direct entry and rejects missing --files values, empty entries, and unknown flags', async () => {
    const importCheck = spawnSync(
        process.execPath,
        ['--input-type=module', '-e', `const m = await import(${JSON.stringify(pathToFileURL(VERIFY_SCRIPT).href)}); console.log('IMPORTED:' + typeof m.parseVerifierArgs)`],
        { cwd: REPO_ROOT, encoding: 'utf8', timeout: 15000 },
    )
    assert.equal(importCheck.status, 0, importCheck.stderr)
    assert.match(importCheck.stdout, /IMPORTED:function/, `import must not exit early; stdout=${importCheck.stdout}`)

    const mod = await import('../../scripts/verify-shader-parity-attestations.mjs')
    assert.equal(typeof mod.parseVerifierArgs, 'function')

    assert.deepEqual(mod.parseVerifierArgs([]), { help: false, files: null })
    assert.deepEqual(mod.parseVerifierArgs(['--help']), { help: true, files: null })
    assert.deepEqual(mod.parseVerifierArgs(['-h']), { help: true, files: null })
    assert.deepEqual(
        mod.parseVerifierArgs(['--files', 'a.wgsl, b.wgsl']),
        { help: false, files: ['a.wgsl', 'b.wgsl'] },
    )
    assert.deepEqual(
        mod.parseVerifierArgs(['--files=a.wgsl,b.wgsl']),
        { help: false, files: ['a.wgsl', 'b.wgsl'] },
    )

    assert.throws(() => mod.parseVerifierArgs(null), TypeError)
    assert.throws(() => mod.parseVerifierArgs('--files'), TypeError)
    assert.throws(() => mod.parseVerifierArgs([123]), TypeError)
    assert.throws(() => mod.parseVerifierArgs(['--help', 123]), TypeError)
    assert.throws(() => mod.parseVerifierArgs(['--files', 123]), TypeError)

    assert.throws(() => mod.parseVerifierArgs(['--bogus']), /Unknown|--bogus/i)
    assert.throws(() => mod.parseVerifierArgs(['extra.wgsl']), /Unknown|Unexpected/i)
    assert.throws(() => mod.parseVerifierArgs(['--files']), /--files/)
    assert.throws(() => mod.parseVerifierArgs(['--files', '--other']), /--files/)
    assert.throws(() => mod.parseVerifierArgs(['--files', '-x']), /--files/)
    assert.throws(() => mod.parseVerifierArgs(['--files', '   ']), /--files/)
    assert.throws(() => mod.parseVerifierArgs(['--files=']), /--files/)
    assert.throws(() => mod.parseVerifierArgs(['--files', 'a.wgsl,,b.wgsl']), /--files/)
    assert.throws(() => mod.parseVerifierArgs(['--files', 'a.wgsl', '--files', 'b.wgsl']), /Duplicate|--files/i)

    const cliHelp = spawnSync(process.execPath, [VERIFY_SCRIPT, '--help'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        timeout: 15000,
    })
    assert.equal(cliHelp.status, 0, cliHelp.stderr)
    assert.match(cliHelp.stdout, /Usage:/i)

    const cliMissingVal = spawnSync(process.execPath, [VERIFY_SCRIPT, '--files'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        timeout: 15000,
    })
    assert.equal(cliMissingVal.status, 2)
    assert.match(cliMissingVal.stderr, /--files/)

    const cliUnknown = spawnSync(process.execPath, [VERIFY_SCRIPT, '--bogus'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        timeout: 15000,
    })
    assert.equal(cliUnknown.status, 2)
    assert.match(cliUnknown.stderr, /Unknown|--bogus/i)
})

test('framing-corpus rejects non-string, single-dash, and blank CLI args and malformed checkFixture fields', () => {
    assert.throws(() => framingCorpus.parseCliArgs([123]), TypeError)
    assert.throws(() => framingCorpus.parseCliArgs(['--help', 123]), TypeError)
    assert.throws(() => framingCorpus.parseCliArgs(['cases', '--ports', 123, '--noisedeck', '/nd']), TypeError)
    assert.throws(() => framingCorpus.parseCliArgs(['cases', '--ports', '-x', '--noisedeck', '/nd']), /--ports/)
    assert.throws(() => framingCorpus.parseCliArgs(['cases', '--ports', '   ', '--noisedeck', '/nd']), /--ports/)
    assert.throws(() => framingCorpus.parseCliArgs(['verify', '--ports', '/p', '--noisedeck', '   ']), /--noisedeck/)

    const dsl = 'search synth, render\nnoise().pointsEmit().pointsRender().write(o0)\nrender(o0)\n'
    const digest = framingCorpus.sha256(dsl)

    const badRenderers = framingCorpus.checkFixture(
        {
            inventory: { ids: { 'src/a': digest } },
            cases: [{
                file: 'shaders/tests/fixtures/camera/framing-corpus/a.dsl',
                sha256: digest,
                renderers: null,
                ids: [{ id: 'src/a' }],
            }],
        },
        () => dsl,
        () => ['a.dsl'],
    )
    assert.ok(badRenderers.some((p) => /renderers/i.test(p)), `expected renderers problem, got: ${badRenderers.join('; ')}`)

    const badIds = framingCorpus.checkFixture(
        {
            inventory: { ids: { 'src/a': digest } },
            cases: [{
                file: 'shaders/tests/fixtures/camera/framing-corpus/a.dsl',
                sha256: digest,
                renderers: ['pointsRender'],
                ids: [null, { id: '' }, 42],
            }],
        },
        () => dsl,
        () => ['a.dsl'],
    )
    assert.ok(badIds.some((p) => /invalid ID|no ID/i.test(p)), `expected invalid ID problem, got: ${badIds.join('; ')}`)

    const nonArrayIds = framingCorpus.checkFixture(
        {
            inventory: { ids: [digest] },
            cases: [{
                file: 'shaders/tests/fixtures/camera/framing-corpus/a.dsl',
                sha256: digest,
                renderers: ['pointsRender'],
                ids: { id: '0' },
            }],
        },
        () => dsl,
        () => ['a.dsl'],
    )
    assert.ok(nonArrayIds.some((p) => /ID/i.test(p)), `expected non-array ids problem, got: ${nonArrayIds.join('; ')}`)

    assert.throws(
        () => framingCorpus.checkFixture({ inventory: { ids: {} }, cases: [] }, () => null, () => null),
        TypeError,
    )
})

test('validate-portable rejects blank positional paths, non-plain options, invalid backends, and blank locations', async () => {
    assert.throws(() => parseValidatePortableArgs(['   ']), /package|non-empty|path/i)

    const blankLoc = await validatePortable('   ')
    assert.equal(blankLoc.length, 1)
    assert.equal(blankLoc[0].code, 'missing-package')

    await assert.rejects(() => validatePortable(DEFAULT_PACKAGE, []), TypeError)
    await assert.rejects(() => validatePortable(DEFAULT_PACKAGE, 'webgl2'), TypeError)
    await assert.rejects(() => validatePortable(DEFAULT_PACKAGE, 42), TypeError)
    await assert.rejects(() => validatePortable(DEFAULT_PACKAGE, { backend: 'metal' }), /backend/i)
    await assert.rejects(() => validatePortable(DEFAULT_PACKAGE, { backend: '' }), /backend/i)
    await assert.rejects(() => validatePortable(DEFAULT_PACKAGE, { backend: 123 }), /backend/i)

    assert.deepEqual(await validatePortable(DEFAULT_PACKAGE, null), [])
    assert.deepEqual(await validatePortable(DEFAULT_PACKAGE, { backend: 'webgl2' }), [])
})
