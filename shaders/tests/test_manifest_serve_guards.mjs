import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import * as manifestMod from '../scripts/generate-shader-manifest.mjs'
const {
    buildManifest,
    isStarterEffect,
    parseGenerateShaderManifestArgs,
} = manifestMod
import {
    createStaticServer,
    isPathInsideRoot,
    parseServerPort,
    safeJoin,
} from '../scripts/serve.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const MANIFEST_SCRIPT = path.join(REPO_ROOT, 'shaders/scripts/generate-shader-manifest.mjs')
const SERVE_SCRIPT = path.join(REPO_ROOT, 'shaders/scripts/serve.js')

test('generate-shader-manifest classifies keyed passes accurately and rejects unknown CLI flags', () => {
    // Version 2 keyed passes reading inputTex must NOT be classified as a starter
    assert.equal(
        isStarterEffect({
            passes: {
                main: {
                    program: 'blur',
                    inputs: { inputTex: 'inputTex' },
                    outputs: { fragColor: 'outputTex' },
                },
            },
        }),
        false
    )
    // Keyed passes reading agent state without defining it must NOT be a starter
    assert.equal(
        isStarterEffect({
            passes: {
                step: {
                    program: 'agent',
                    inputs: { xyzTex: 'global_xyz0' },
                    outputs: { fragColor: 'outputTex' },
                },
            },
        }),
        false
    )
    // Keyed passes with no pipeline inputs stay a starter
    assert.equal(
        isStarterEffect({
            passes: {
                main: {
                    program: 'noise',
                    inputs: {},
                    outputs: { fragColor: 'outputTex' },
                },
            },
        }),
        true
    )
    // Explicit boolean starter overrides pass inspection
    assert.equal(isStarterEffect({ starter: false, passes: {} }), false)
    assert.equal(isStarterEffect({ starter: true, passes: { main: { inputs: { inputTex: 'inputTex' } } } }), true)
    assert.equal(isStarterEffect(null), true)

    assert.deepEqual(parseGenerateShaderManifestArgs([]), {})
    assert.throws(() => parseGenerateShaderManifestArgs(['--check']), /Unknown argument/)

    const cliUnknown = spawnSync(process.execPath, [MANIFEST_SCRIPT, '--check'], {
        encoding: 'utf8',
        timeout: 15000,
    })
    assert.equal(cliUnknown.status, 2)
    assert.match(cliUnknown.stderr, /Unknown argument: --check/)
})

test('serve.js confines resolved paths inside rootDir, rejects directory index.html, and validates PORT', async () => {
    assert.equal(parseServerPort(undefined, 4173), 4173)
    assert.equal(parseServerPort('', 4173), 4173)
    assert.equal(parseServerPort('8080', 4173), 8080)
    assert.equal(parseServerPort('0', 4173), 0)
    assert.throws(() => parseServerPort('abc'), RangeError)
    assert.throws(() => parseServerPort('-1'), RangeError)
    assert.throws(() => parseServerPort('70000'), RangeError)
    assert.throws(() => parseServerPort('80.5'), RangeError)

    // Root confinement check rejects sibling prefix collisions and parent escapes
    const sampleRoot = path.resolve('public')
    assert.equal(isPathInsideRoot(sampleRoot, sampleRoot), true)
    assert.equal(isPathInsideRoot(sampleRoot, path.join(sampleRoot, 'ok.txt')), true)
    assert.equal(isPathInsideRoot(sampleRoot, `${sampleRoot}-sibling/secret.txt`), false)
    assert.equal(isPathInsideRoot(sampleRoot, path.resolve(sampleRoot, '..', 'secret.txt')), false)
    assert.equal(isPathInsideRoot(null, sampleRoot), false)

    const badPortCli = spawnSync(process.execPath, [SERVE_SCRIPT], {
        env: { ...process.env, PORT: 'not-a-port' },
        encoding: 'utf8',
        timeout: 15000,
    })
    assert.equal(badPortCli.status, 2)
    assert.match(badPortCli.stderr, /Invalid PORT/)

    const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'serve-confinement-'))
    try {
        const rootDir = path.join(outer, 'public')
        fs.mkdirSync(rootDir, { recursive: true })
        fs.writeFileSync(path.join(rootDir, 'ok.txt'), 'INSIDE_ROOT')
        // Directory whose index.html is itself a directory
        fs.mkdirSync(path.join(rootDir, 'dir-with-dir-index', 'index.html'), { recursive: true })

        const server = createStaticServer(rootDir)
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
        try {
            const { port } = server.address()

            const okRes = await fetch(`http://127.0.0.1:${port}/ok.txt`)
            assert.equal(okRes.status, 200)
            assert.equal(await okRes.text(), 'INSIDE_ROOT')

            // Directory with a nested directory named index.html must return 404, not 500
            const dirIndexRes = await fetch(`http://127.0.0.1:${port}/dir-with-dir-index`)
            assert.equal(dirIndexRes.status, 404)

            // Malformed Host header must not break valid request path handling
            const handler = server.listeners('request')[0]
            let status = 0
            let body = ''
            await handler(
                { url: '/ok.txt', headers: { host: 'bad host :///' } },
                {
                    writeHead(code) { status = code },
                    end(chunk) { body = String(chunk ?? '') },
                }
            )
            assert.equal(status, 200)
            assert.equal(body, 'INSIDE_ROOT')

            // Protocol-relative and non-origin-form request targets must return 400
            for (const badUrl of ['//evil.com/ok.txt', '//ok.txt', 'http://evil.com/ok.txt', 123]) {
                let badStatus = 0
                await handler(
                    { url: badUrl, headers: {} },
                    {
                        writeHead(code) { badStatus = code },
                        end() {},
                    }
                )
                assert.equal(badStatus, 400)
            }

            // Percent-encoded backslash targets must return 403
            let bsStatus = 0
            await handler(
                { url: '/%5c..%5cok.txt', headers: {} },
                {
                    writeHead(code) { bsStatus = code },
                    end() {},
                }
            )
            assert.equal(bsStatus, 403)
        } finally {
            await new Promise((resolve) => server.close(resolve))
        }
    } finally {
        fs.rmSync(outer, { recursive: true, force: true })
    }
})

test('serve.js handles throwing toStringTag ports, filesystem-root confinement, and backslash targets', () => {
    const throwingTag = {
        [Symbol.toPrimitive]() { throw new Error('boom primitive') },
        get [Symbol.toStringTag]() { throw new Error('boom tag') },
    }
    assert.throws(
        () => parseServerPort(undefined, throwingTag),
        (err) => err instanceof RangeError && /\[unformattable value\]/.test(err.message)
    )

    const fsRoot = path.parse(path.resolve('.')).root
    assert.equal(isPathInsideRoot(fsRoot, path.resolve('ok.txt')), true)
    assert.equal(isPathInsideRoot(fsRoot, fsRoot), true)

    assert.equal(safeJoin('/tmp/root', '\\..\\secret.txt'), null)
    assert.equal(safeJoin('/tmp/root', 'sub\\file.txt'), null)
})

test('generate-shader-manifest buildManifest rejects missing or file-backed effectsRoot upfront', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-manifest-root-guard-'))
    try {
        const missingDir = path.join(tmp, 'does-not-exist')
        const regularFile = path.join(tmp, 'not-a-dir.txt')
        const emptyDir = path.join(tmp, 'empty-effects')
        fs.writeFileSync(regularFile, 'not a dir\n')
        fs.mkdirSync(emptyDir, { recursive: true })

        await assert.rejects(
            () => buildManifest(missingDir),
            /requires an existing effectsRoot directory/,
        )
        await assert.rejects(
            () => buildManifest(regularFile),
            /requires an existing effectsRoot directory/,
        )
        assert.deepEqual(await buildManifest(emptyDir), {})
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('generate-shader-manifest skips whitespace-stem shader files, omits whitespace metadata strings, and guards isDirectEntry argv1', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-manifest-ws-guards-'))
    const defJsName = ['definition', 'js'].join('.')
    try {
        const fxDir = path.join(tmp, 'synth', 'wsFixture')
        fs.mkdirSync(path.join(fxDir, 'glsl'), { recursive: true })
        fs.mkdirSync(path.join(fxDir, 'wgsl'), { recursive: true })
        fs.writeFileSync(path.join(fxDir, 'glsl', '   .glsl'), 'void main() {}')
        fs.writeFileSync(path.join(fxDir, 'glsl', ' .vert'), 'void main() {}')
        fs.writeFileSync(path.join(fxDir, 'glsl', ' .frag'), 'void main() {}')
        fs.writeFileSync(path.join(fxDir, 'glsl', 'main.glsl'), 'void main() {}')
        fs.writeFileSync(path.join(fxDir, 'wgsl', '   .wgsl'), '@fragment fn main() {}')
        fs.writeFileSync(path.join(fxDir, 'wgsl', 'main.wgsl'), '@fragment fn main() {}')
        fs.writeFileSync(
            path.join(fxDir, defJsName),
            [
                'export default class WsFixture {',
                '    name = "WsFixture";',
                '    func = "wsFixture";',
                '    namespace = "synth";',
                '    description = "   ";',
                '    externalTexture = "  \\t ";',
                '    externalMesh = "   ";',
                '    hidden = true;',
                '    deprecatedBy = "   ";',
                '    passes = [{ name: "main", program: "main", inputs: {}, outputs: { fragColor: "outputTex" } }];',
                '}',
            ].join('\n'),
        )

        const manifest = await buildManifest(tmp, { allowLegacyCatalog: true })
        const entry = manifest['synth/wsFixture']
        assert.ok(entry)
        assert.deepEqual(entry.glsl, { main: 'combined' })
        assert.deepEqual(entry.wgsl, { main: 1 })
        assert.equal(Object.hasOwn(entry, 'description'), false)
        assert.equal(Object.hasOwn(entry, 'externalTexture'), false)
        assert.equal(Object.hasOwn(entry, 'externalMesh'), false)
        assert.equal(entry.hidden, true)
        assert.equal(Object.hasOwn(entry, 'deprecatedBy'), false)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }

    assert.equal(typeof manifestMod.isDirectEntry, 'function')
    assert.equal(manifestMod.isDirectEntry(MANIFEST_SCRIPT), true)
    assert.equal(manifestMod.isDirectEntry(''), false)
    assert.equal(manifestMod.isDirectEntry(null), false)
    assert.equal(manifestMod.isDirectEntry(123), false)
    assert.equal(manifestMod.isDirectEntry(Buffer.from(MANIFEST_SCRIPT)), false)
    assert.equal(manifestMod.isDirectEntry(pathToFileURL(MANIFEST_SCRIPT)), false)
    assert.equal(manifestMod.isDirectEntry(path.join(path.dirname(MANIFEST_SCRIPT), 'does-not-exist.mjs')), false)
})
