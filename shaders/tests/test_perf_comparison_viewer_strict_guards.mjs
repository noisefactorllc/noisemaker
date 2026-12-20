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
    assert.throws(() => comparePerformanceReference({}, {}, { effectIds: ['synth/noise\0'] }), TypeError)
    assert.throws(() => comparePerformanceReference({}, {}, { effectIds: new Set(['synth/noise\0']) }), TypeError)

    const five = value => Array(5).fill(value)
    const metrics = {
        startupMs: five(100), loadRegisterMs: five(10), frameCpuMs: five(2), frameGpuMs: five(3),
        frameWallMs: five(5), framesPerSecond: five(200), textureBytes: five(128), bufferBytes: five(64),
        renderbufferBytes: five(0), textureAllocations: five(0), bufferAllocations: five(0),
        renderbufferAllocations: five(0), jsAllocationBytesSampled: five(4096), overlayInitMs: null,
    }
    const baseRecording = () => ({
        schemaVersion: 1,
        source: '15c60822f6c234c994028f668e2b1e4e57909de9',
        gpu: 'hardware',
        browser: 'same-browser',
        webgpuAdapter: { vendor: 'test', architecture: 'hardware', device: 'gpu', description: '', isFallbackAdapter: false },
        instrumentation: Object.fromEntries([
            'shaders/tests/blank.html', 'shaders/tests/portable-performance-case.js',
            'shaders/tests/portable-performance-browser.js', 'shaders/tests/portable-presented-canvas.js',
            'scripts/lib/shader-test-browser.mjs', 'scripts/lib/agreement-browser.mjs', 'scripts/lib/shader-parity-attestation.mjs',
            'shaders/tests/portable-performance-cpu.mjs', 'shaders/tests/portable-performance.mjs',
            'shaders/tests/portable-performance-artifacts.mjs', 'shaders/tests/fixtures/portable/render-cases.json',
            'shaders/tests/fixtures/portable/catalog-baseline.json',
        ].map(file => [file, 'a'.repeat(64)])),
        method: { measuredFrames: 30 },
        policy: { runs: 5, fraction: 0.1, deviations: 3 },
        recordingBatches: [['synth/example']],
        cases: {
            'synth/example': {
                caseSha256: '0'.repeat(64),
                transfer: { coreBytes: 1000, effectsBytes: 100, totalBytes: 1100 },
                webgl2: structuredClone(metrics),
                webgpu: structuredClone(metrics),
            },
        },
    })

    const missingSourceCand = baseRecording()
    delete missingSourceCand.source
    assert.throws(() => comparePerformanceReference(baseRecording(), missingSourceCand, { effectIds: ['synth/example'] }), /Candidate performance source/)

    const nulSourceCand = baseRecording()
    nulSourceCand.source = 'abc\0def'
    assert.throws(() => comparePerformanceReference(baseRecording(), nulSourceCand, { effectIds: ['synth/example'] }), /Candidate performance source/)

    for (const mutateBoth of [
        rec => { delete rec.gpu },
        rec => { rec.gpu = '   ' },
        rec => { rec.gpu = 'hw\0gpu' },
        rec => { delete rec.browser },
        rec => { rec.browser = '' },
        rec => { delete rec.method },
        rec => { rec.method = [] },
        rec => { delete rec.cases['synth/example'].caseSha256 },
        rec => { rec.cases['synth/example'].caseSha256 = 'not-a-sha256' },
    ]) {
        const ref = baseRecording()
        const cand = baseRecording()
        mutateBoth(ref)
        mutateBoth(cand)
        assert.throws(() => comparePerformanceReference(ref, cand, { effectIds: ['synth/example'] }))
    }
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
