import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'

import { comparePerformanceReference } from './portable-performance-comparison.mjs'
import { captureCanvas, fileFor, startPortableViewerServer } from '../../scripts/lib/portable-viewer-server.mjs'

function rawRequest(port, method, rawPath) {
    return new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, method, path: rawPath }, (res) => {
            const chunks = []
            res.on('data', (chunk) => chunks.push(chunk))
            res.on('end', () => resolve({
                statusCode: res.statusCode,
                headers: res.headers,
                body: Buffer.concat(chunks).toString('utf8'),
            }))
        })
        req.on('error', reject)
        req.end()
    })
}

test('portable-performance-comparison.mjs rejects malformed reference, candidate, and options inputs', () => {
    assert.throws(() => comparePerformanceReference(null, {}, { effectIds: ['synth/noise'] }), TypeError)
    assert.throws(() => comparePerformanceReference({}, null, { effectIds: ['synth/noise'] }), TypeError)
    assert.throws(() => comparePerformanceReference([], {}, { effectIds: ['synth/noise'] }), TypeError)
    assert.throws(() => comparePerformanceReference({}, {}, null), TypeError)
    assert.throws(() => comparePerformanceReference({}, {}, { effectIds: 'synth/noise' }), TypeError)
    assert.throws(() => comparePerformanceReference({}, {}, { effectIds: 123 }), TypeError)
})

test('portable-viewer-server.mjs rejects backslash pathnames and invalid captureCanvas frames', () => {
    assert.equal(fileFor('/effect\\..\\package.json'), null)
    assert.equal(fileFor('/effect/%5c..%5cpackage.json'), null)
    assert.throws(() => captureCanvas(null), TypeError)
    assert.throws(() => captureCanvas({}), TypeError)
    const arrayLocator = Object.assign([], { screenshot() {} })
    assert.throws(() => captureCanvas({ locator: () => arrayLocator }), TypeError)
})

test('startPortableViewerServer rejects non-origin-form URLs with 400 and serves valid aliased files', async () => {
    const { server, port } = await startPortableViewerServer()
    try {
        const protoRel = await rawRequest(port, 'GET', '//effect/README.md')
        assert.equal(protoRel.statusCode, 400)
        assert.equal(protoRel.headers['content-type'], 'text/plain')

        const absUri = await rawRequest(port, 'GET', 'http://example.invalid/effect/README.md')
        assert.equal(absUri.statusCode, 400)
        assert.equal(absUri.headers['content-type'], 'text/plain')

        const missing = await rawRequest(port, 'GET', '/definitely-missing-portable-viewer-file')
        assert.equal(missing.statusCode, 404)
        assert.equal(missing.headers['content-type'], 'text/plain')

        const ok = await rawRequest(port, 'GET', '/effect/help.md')
        assert.equal(ok.statusCode, 200)
        assert.equal(ok.headers['content-type'], 'text/plain')
        assert.ok(ok.body.length > 0)

        const headOk = await rawRequest(port, 'HEAD', '/effect/help.md')
        assert.equal(headOk.statusCode, 200)
        assert.equal(headOk.body, '')
    } finally {
        await new Promise((resolve) => server.close(resolve))
    }
})
