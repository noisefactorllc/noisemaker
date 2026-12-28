import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { generateCoreModule } from '../../scripts/bundle-shaders.js'
import { stripBundledManifest, copyShaderManifest, copyShaderDemoLib } from '../../scripts/bundle-site.js'
import * as serveModule from '../scripts/serve.js'

const { createStaticServer, getContentType, safeJoin } = serveModule

test('bundle-site loads every demo UI export with only the core bundle installed', async t => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-ui-'))
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
    const lib = path.join(tmp, 'lib', 'shaders')
    fs.mkdirSync(lib, { recursive: true })
    fs.writeFileSync(path.join(lib, 'noisemaker-shaders-core.esm.min.js'),
        generateCoreModule(file => pathToFileURL(file).href))
    copyShaderDemoLib(tmp)
    const bundled = await import(pathToFileURL(path.join(tmp, 'demo', 'shaders', 'lib', 'demo-ui.js')).href)
    const original = await import('../../demo/shaders/lib/demo-ui.js')
    for (const name of Object.keys(original)) assert.equal(bundled[name], original[name], name)
})

test('bundle-site strips build-time includes when copying manifest and does not execute main on import', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-bundle-site-'))
    try {
        const src = path.join(tmp, 'manifest-src.json')
        const dest = path.join(tmp, 'site/lib/shaders/effects/manifest.json')
        const raw = {
            'synth/noise': {
                name: 'noise',
                namespace: 'synth',
                includes: ['shared/hash.glsl', 'shared/hash.wgsl'],
                programs: ['noise']
            },
            'filter/blur': {
                name: 'blur',
                namespace: 'filter'
            }
        }
        fs.writeFileSync(src, JSON.stringify(raw, null, 2))
        const stripped = stripBundledManifest(raw)
        assert.equal('includes' in stripped['synth/noise'], false)
        assert.deepEqual(raw['synth/noise'].includes, ['shared/hash.glsl', 'shared/hash.wgsl'])

        copyShaderManifest({ manifestSrc: src, manifestDest: dest })
        const written = JSON.parse(fs.readFileSync(dest, 'utf8'))
        assert.equal('includes' in written['synth/noise'], false)
        assert.deepEqual(written['synth/noise'].programs, ['noise'])
        assert.equal(written['filter/blur'].name, 'blur')

        // Directory passed as manifestSrc or manifestDest must fail closed with TypeError
        const srcDir = path.join(tmp, 'manifest-dir')
        fs.mkdirSync(srcDir)
        assert.throws(
            () => copyShaderManifest({ manifestSrc: srcDir, manifestDest: dest }),
            err => err instanceof TypeError && /manifestSrc must be a regular file/.test(err.message)
        )
        const destDir = path.join(tmp, 'dest-dir')
        fs.mkdirSync(destDir)
        assert.throws(
            () => copyShaderManifest({ manifestSrc: src, manifestDest: destDir }),
            err => err instanceof TypeError && /manifestDest must not be a directory/.test(err.message)
        )
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('module and WebAssembly MIME types match browser loaders', () => {
    assert.equal(getContentType('viewer.mjs'), 'text/javascript; charset=utf-8')
    assert.equal(getContentType('renderer.wasm'), 'application/wasm')
})

test('serve.js guards mimeTypes, null bytes, dot-dot-prefixed filenames, missing Host headers, and malformed URIs', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-serve-guard-'))
    try {
        fs.writeFileSync(path.join(tmp, '..notes.txt'), 'ok-dotdot')
        assert.equal(getContentType('file.toString'), 'application/octet-stream')
        assert.equal(getContentType('file.constructor'), 'application/octet-stream')
        assert.equal(getContentType('file.js'), 'text/javascript; charset=utf-8')
        assert.equal(safeJoin(tmp, '/..notes.txt'), path.join(tmp, '..notes.txt'))
        assert.equal(safeJoin(tmp, '/../etc/passwd'), null)
        assert.equal(safeJoin(tmp, '../etc/passwd'), null)
        assert.equal(safeJoin(tmp, '/foo\0bar.txt'), null)

        const server = createStaticServer(tmp)
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
        try {
            const { port } = server.address()
            const dotdotRes = await fetch(`http://127.0.0.1:${port}/..notes.txt`)
            assert.equal(dotdotRes.status, 200)
            assert.equal(await dotdotRes.text(), 'ok-dotdot')

            const badUriRes = await fetch(`http://127.0.0.1:${port}/%E0%A4%A`)
            assert.equal(badUriRes.status, 400)

            const handler = server.listeners('request')[0]
            let status = 0
            let body = ''
            await handler(
                { url: '/..notes.txt', headers: {} },
                {
                    writeHead(code) { status = code },
                    end(chunk) { body = String(chunk ?? '') }
                }
            )
            assert.equal(status, 200)
            assert.equal(body, 'ok-dotdot')
        } finally {
            await new Promise(resolve => server.close(resolve))
        }
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('serve.js exports isDirectEntry and rejects non-string argv1 inputs', () => {
    const scriptPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../scripts/serve.js')
    assert.equal(typeof serveModule.isDirectEntry, 'function')
    assert.equal(serveModule.isDirectEntry(scriptPath), true)
    assert.equal(serveModule.isDirectEntry(''), false)
    assert.equal(serveModule.isDirectEntry(null), false)
    assert.equal(serveModule.isDirectEntry(123), false)
    assert.equal(serveModule.isDirectEntry(Buffer.from(scriptPath)), false)
    assert.equal(serveModule.isDirectEntry(pathToFileURL(scriptPath)), false)
    assert.equal(serveModule.isDirectEntry(path.join(path.dirname(scriptPath), 'missing-serve.js')), false)
})
