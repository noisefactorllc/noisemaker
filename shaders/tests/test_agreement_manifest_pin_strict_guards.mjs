import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
    parseCliArgs as parseAgreementCliArgs,
    parseCommaList,
} from '../../scripts/cross-backend-agreement.mjs'
import {
    buildManifest,
    parseGenerateShaderManifestArgs,
} from '../scripts/generate-shader-manifest.mjs'
import * as runPinChecksMod from '../scripts/run-pin-checks.mjs'

const {
    collectPinCases,
    parseRunPinChecksArgs,
    runPinChecks,
} = runPinChecksMod

test('cross-backend-agreement rejects invalid flagName and leading-dash comma-list entries', () => {
    assert.throws(() => parseCommaList('synth/noise', ''), TypeError)
    assert.throws(() => parseCommaList('synth/noise', null), TypeError)
    assert.throws(() => parseCommaList('-x', '--effects'), /--effects|flag/i)
    assert.throws(() => parseCommaList('synth/noise, -bad', '--effects'), /--effects|flag/i)
    assert.throws(() => parseAgreementCliArgs(['--effects', '-']), /--effects|flag/i)
    assert.throws(() => parseAgreementCliArgs(['--cases', '-']), /--cases|flag/i)
})

test('generate-shader-manifest rejects non-string CLI entries, NUL-byte roots, and malformed options', async () => {
    assert.throws(() => parseGenerateShaderManifestArgs([123]), TypeError)
    assert.throws(() => parseGenerateShaderManifestArgs([null]), TypeError)

    await assert.rejects(() => buildManifest('/repo\0bad'), TypeError)
    await assert.rejects(() => buildManifest('/repo', { exportShapes: 'bad' }), TypeError)
    await assert.rejects(() => buildManifest('/repo', { exportShapes: {} }), TypeError)
    await assert.rejects(() => buildManifest('/repo', { allowLegacyCatalog: 'yes' }), TypeError)
})

test('generate-shader-manifest skips non-directory namespaces/shader paths, directory definitions, and empty-stem shader dotfiles', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-manifest-file-guards-'))
    const defJsonName = ['definition', 'json'].join('.')
    try {
        // Non-directory namespace entry must be skipped instead of throwing ENOTDIR
        fs.writeFileSync(path.join(tmpRoot, 'filter'), 'not a directory')

        // Effect directory whose only definition entry is a directory must be skipped
        const dirOnlyDef = path.join(tmpRoot, 'synth', 'dirOnlyDef')
        fs.mkdirSync(path.join(dirOnlyDef, defJsonName), { recursive: true })

        // Effect directory where glsl and wgsl are regular files must not throw ENOTDIR
        const fileShaders = path.join(tmpRoot, 'synth', 'fileShaders')
        fs.mkdirSync(fileShaders, { recursive: true })
        fs.writeFileSync(path.join(fileShaders, 'glsl'), 'not a directory')
        fs.writeFileSync(path.join(fileShaders, 'wgsl'), 'not a directory')
        fs.writeFileSync(path.join(fileShaders, 'definition.js'), [
            'export default class FileShaders {',
            '  name = "FileShaders";',
            '  func = "fileShaders";',
            '  namespace = "synth";',
            '  description = "File shader dir guard fixture";',
            '  passes = [{ name: "main", program: "main", inputs: {}, outputs: { fragColor: "outputTex" } }];',
            '}',
        ].join('\n'))

        // Empty-stem dotfiles (.glsl, .vert, .frag, .wgsl) must not register empty keys
        const dotfileShaders = path.join(tmpRoot, 'synth', 'dotfileShaders')
        fs.mkdirSync(path.join(dotfileShaders, 'glsl'), { recursive: true })
        fs.mkdirSync(path.join(dotfileShaders, 'wgsl'), { recursive: true })
        fs.writeFileSync(path.join(dotfileShaders, 'glsl', '.glsl'), 'void main() {}')
        fs.writeFileSync(path.join(dotfileShaders, 'glsl', '.vert'), 'void main() {}')
        fs.writeFileSync(path.join(dotfileShaders, 'glsl', '.frag'), 'void main() {}')
        fs.writeFileSync(path.join(dotfileShaders, 'glsl', 'main.glsl'), 'void main() {}')
        fs.writeFileSync(path.join(dotfileShaders, 'wgsl', '.wgsl'), '@fragment fn main() {}')
        fs.writeFileSync(path.join(dotfileShaders, 'wgsl', 'main.wgsl'), '@fragment fn main() {}')
        fs.writeFileSync(path.join(dotfileShaders, 'definition.js'), [
            'export default class DotfileShaders {',
            '  name = "DotfileShaders";',
            '  func = "dotfileShaders";',
            '  namespace = "synth";',
            '  description = "Empty-stem shader dotfile guard fixture";',
            '  passes = [{ name: "main", program: "main", inputs: {}, outputs: { fragColor: "outputTex" } }];',
            '}',
        ].join('\n'))

        const manifest = await buildManifest(tmpRoot, { allowLegacyCatalog: true })
        assert.equal(Object.hasOwn(manifest, 'synth/dirOnlyDef'), false)
        assert.ok(manifest['synth/fileShaders'])
        assert.equal(manifest['synth/fileShaders'].glsl, undefined)
        assert.equal(manifest['synth/fileShaders'].wgsl, undefined)
        assert.deepEqual(manifest['synth/dotfileShaders'].glsl, { main: 'combined' })
        assert.deepEqual(manifest['synth/dotfileShaders'].wgsl, { main: 1 })
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
})

test('run-pin-checks rejects non-string CLI entries and NUL bytes in case, baseline, or tool paths', () => {
    assert.throws(() => parseRunPinChecksArgs([123]), TypeError)
    assert.throws(() => parseRunPinChecksArgs([null]), TypeError)

    assert.throws(() => collectPinCases('/cases\0bad', '/baselines'), TypeError)
    assert.throws(() => collectPinCases('/cases', '/baselines\0bad'), TypeError)
    assert.throws(() => runPinChecks({ toolPath: '/tool\0bad.mjs' }), TypeError)
    assert.throws(() => runPinChecks({ casesRoot: '/cases\0bad' }), TypeError)
    assert.throws(() => runPinChecks({ baselinesRoot: '/baselines\0bad' }), TypeError)
})

test('run-pin-checks skips whitespace-stem case files, validates toolPath upfront before missing baselines, and guards isDirectEntry argv1', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-run-pin-checks-upfront-'))
    try {
        const casesDir = path.join(tmp, 'cases')
        const baseDir = path.join(tmp, 'baselines')
        fs.mkdirSync(casesDir, { recursive: true })
        fs.mkdirSync(baseDir, { recursive: true })

        fs.writeFileSync(path.join(casesDir, '   .json'), '{}')
        fs.writeFileSync(path.join(casesDir, 'valid-case.json'), '{}')
        const collected = collectPinCases(casesDir, baseDir)
        assert.deepEqual(collected.map((c) => c.name), ['valid-case'])

        assert.throws(
            () => runPinChecks({
                casesRoot: casesDir,
                baselinesRoot: baseDir,
                toolPath: path.join(tmp, 'missing-tool.mjs'),
            }),
            /not a regular file/,
        )
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }

    assert.equal(typeof runPinChecksMod.isDirectEntry, 'function')
    const scriptPath = fileURLToPath(new URL('../scripts/run-pin-checks.mjs', import.meta.url))
    assert.equal(runPinChecksMod.isDirectEntry(scriptPath), true)
    assert.equal(runPinChecksMod.isDirectEntry(fileURLToPath(import.meta.url)), false)
    assert.equal(runPinChecksMod.isDirectEntry(Buffer.from(scriptPath)), false)
    assert.equal(runPinChecksMod.isDirectEntry(pathToFileURL(scriptPath)), false)
    assert.equal(runPinChecksMod.isDirectEntry(''), false)
    assert.equal(runPinChecksMod.isDirectEntry(null), false)
    assert.equal(runPinChecksMod.isDirectEntry(123), false)
})
