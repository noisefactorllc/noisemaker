import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

import { createImageUploads, IMAGE_CHUNK_BYTES } from './helpers/scene-gi-page.mjs'
import * as harness from './scene-composition-harness.mjs'
import { checkPresentedTextureFinite } from './portable-presented-finite.js'
import {
    disposeCaseRenderer,
    renderCaseAtFrame,
    runIsolatedCase,
} from './framing-corpus-lifecycle.mjs'

function uploadTo(fetch) {
    const source = readFileSync(new URL('./helpers/scene-gi-page.mjs', import.meta.url), 'utf8')
    const upload = source.match(/async function upload\([\s\S]*?\n    \}/)[0]
    return runInNewContext('(' + upload + ')', { chunkBytes: IMAGE_CHUNK_BYTES, fetch })
}

function post(uploads, range, length, url = '/image?0') {
    const request = Object.assign(new EventEmitter(), {
        url, headers: { 'content-range': range, 'content-length': String(length) },
    })
    const response = {
        status: 200,
        writeHead(code) { this.status = code; return this },
        end() { this.writableEnded = true },
    }
    uploads.receive(request, response)
    return { request, response }
}

test('scene readback bounds each POST and preserves every float bit across chunks', async () => {
    const words = new Uint32Array(IMAGE_CHUNK_BYTES / 4 + 9)
    words.set([0x80000000, 0x7fc00001, 0x7f800000, 0xff800000, 1, 7], IMAGE_CHUNK_BYTES / 4 - 2)
    const pixels = new Float32Array(words.buffer, 4, words.length - 2)
    const uploads = createImageUploads(3)
    const lengths = []
    const send = uploadTo(async (url, { method, body, headers }) => {
        assert.equal(url, '/image?2')
        assert.equal(method, 'POST')
        assert.ok(body.byteLength <= 2 * 1024 * 1024, 'oversized scene upload')
        const { request, response } = post(uploads, headers['Content-Range'], body.byteLength, url)
        lengths.push(body.byteLength)
        request.emit('data', body.subarray(0, 5))
        await Promise.resolve()
        request.emit('data', body.subarray(5))
        request.emit('end')
        assert.equal(response.status, 200)
        assert.equal(response.writableEnded, true)
        if (lengths.length === 1) assert.throws(() => uploads.pixels(2), /Incomplete/)
        return { ok: true }
    })
    await send(2, pixels)
    assert.deepEqual(lengths, [IMAGE_CHUNK_BYTES, 28])
    assert.deepEqual(new Uint32Array(uploads.pixels(2).buffer), words.subarray(1, -1))
    assert.throws(() => uploads.pixels(0), /Incomplete/)
    assert.equal(post(uploads, 'bytes 0-3/4', 4, '/image?2').response.status, 400)
})

test('scene readback rejects gaps, overlaps, inconsistent lengths and aborted transfers', async () => {
    const uploads = createImageUploads(1)
    assert.equal(post(uploads, 'bytes 0-3/4', 4, '/image?1').response.status, 400)
    assert.equal(post(uploads, 'bytes 0-3/268435460', 4).response.status, 413)
    assert.equal(post(uploads, 'bytes 0-4194303/4194304', 4194304).response.status, 413)
    assert.equal(post(uploads, 'bytes 0-2/4', 3).response.status, 400)
    assert.equal(post(uploads, 'bytes 0-3/4', 2).response.status, 400)
    assert.equal(post(uploads, 'bytes 4-7/8', 4).response.status, 400)
    const first = post(uploads, 'bytes 0-3/8', 4)
    assert.equal(post(uploads, 'bytes 0-3/8', 4).response.status, 400)
    first.request.emit('data', Buffer.alloc(4))
    first.request.emit('end')
    assert.equal(post(uploads, 'bytes 0-3/8', 4).response.status, 400)
    assert.equal(post(uploads, 'bytes 4-7/12', 4).response.status, 400)
    const last = post(uploads, 'bytes 4-7/8', 4)
    last.request.emit('error', new Error('aborted'))
    assert.equal(last.response.status, 400)
    assert.throws(() => uploads.pixels(0), /Incomplete/)
    for (const size of [2, 6]) {
        const target = createImageUploads(1)
        const { request, response } = post(target, 'bytes 0-3/4', 4)
        request.emit('data', Buffer.alloc(size))
        request.emit('end')
        assert.equal(response.status, 400)
        assert.throws(() => target.pixels(0), /Incomplete/)
    }
    const send = uploadTo(async () => ({ ok: false, status: 413 }))
    await assert.rejects(send(0, new Float32Array(1)), /upload failed: HTTP 413/)
})

test('scene cubemap waits for work and reports a missing target before uploading', async () => {
    const source = readFileSync(new URL('./helpers/scene-gi-page.mjs', import.meta.url), 'utf8')
    const install = source.match(/function install\(chunkBytes\) \{[\s\S]*?\n\}/)[0]
    const renderers = new Map()
    const window = {}
    runInNewContext(install + '\ninstall(chunkBytes)', {
        chunkBytes: IMAGE_CHUNK_BYTES,
        window, Map: class { constructor() { return renderers } },
        fetch() { assert.fail('unexpected upload') },
    })
    const actions = []
    const backend = {
        getName: () => 'WebGPU', textures: new Map(),
        device: { queue: { onSubmittedWorkDone: async () => actions.push('ready') } },
    }
    const draw = async () => actions.push('draw')
    const renderer = {
        pipeline: { backend }, sceneRenderer: { renderCubemapFace: draw }, stop() {},
        async renderCubemap() { await this.sceneRenderer.renderCubemapFace() },
        dispose() { throw new Error('dispose') },
    }
    renderers.set('webgpu 8x8', renderer)
    renderers.set('other', { dispose() { actions.push('disposed') } })
    await assert.rejects(window.sceneGi.cubemap({ backend: 'webgpu', size: 8, targets: ['light'] }), /light/)
    assert.deepEqual(actions, ['draw', 'ready'])
    assert.equal(renderer.sceneRenderer.renderCubemapFace, draw)
    await assert.rejects(async () => window.sceneGi.close(), /dispose/)
    assert.deepEqual(actions, ['draw', 'ready', 'disposed'])
    assert.equal(renderers.size, 0)
})

test('scene-composition-harness.mjs validates CLI args strictly and blocks prefix/NUL static path escapes', () => {
    assert.throws(() => harness.parseRunnerArgs('bad'), TypeError)
    assert.throws(() => harness.parseRunnerArgs(['--backend', 'webgl2', '--backend', 'webgpu']), /once|duplicate/i)
    assert.throws(() => harness.parseRunnerArgs(['--backend', 'webgl2', '--workers', 'NaN']), /positive integer|workers/i)
    assert.throws(() => harness.parseRunnerArgs(['--backend', 'webgl2', '--workers', '0']), /positive integer|workers/i)
    assert.throws(() => harness.parseRunnerArgs(['--backend', 'webgl2', '--retries', '-1']), /non-negative integer|retries/i)
    assert.throws(() => harness.parseRunnerArgs(['--backend', 'webgl2', '--cycles', '0']), /positive integer|cycles/i)
    assert.throws(() => harness.parseRunnerArgs(['--backend', 'webgl2', '--workers', '2', '--workers', '4']), /once|duplicate/i)
    assert.equal(typeof harness.resolveStaticFilePath, 'function')
    assert.equal(harness.resolveStaticFilePath('/../noisemaker-2.x-evil/secret.txt', '/tmp/noisemaker-2.x'), null)
    assert.equal(harness.resolveStaticFilePath('/index\0.html', '/tmp/noisemaker-2.x'), null)
    assert.equal(harness.resolveStaticFilePath('/%E0%A4%A', '/tmp/noisemaker-2.x'), null)
})

test('portable-presented-finite.js validates backend, textureId, and safe-integer texture dimensions', async () => {
    await assert.rejects(() => checkPresentedTextureFinite(null, 'o0'), TypeError)
    await assert.rejects(() => checkPresentedTextureFinite({ textures: new Map() }, ''), TypeError)
    const badBackend = {
        textures: new Map([['o0', { handle: {}, width: Number.MAX_SAFE_INTEGER + 1, height: 1 }]]),
        getName: () => 'webgl2',
    }
    await assert.rejects(() => checkPresentedTextureFinite(badBackend, 'o0'), /Invalid presented texture dimensions/i)
})

test('framing-corpus-lifecycle.mjs validates renderTime, expectedFrame, createRenderer, backend, and dsl', async () => {
    const fakeRenderer = { pipeline: { frameIndex: 0, backend: {} } }
    await assert.rejects(() => renderCaseAtFrame(fakeRenderer, NaN, 0), RangeError)
    await assert.rejects(() => renderCaseAtFrame(fakeRenderer, 0, -1), RangeError)
    await assert.rejects(() => renderCaseAtFrame(fakeRenderer, 0, Number.MAX_SAFE_INTEGER + 1), RangeError)
    await assert.rejects(() => runIsolatedCase(null, { dsl: 'x', backend: 'webgl2' }), TypeError)
    await assert.rejects(() => runIsolatedCase(() => ({}), null), TypeError)
    await assert.rejects(() => runIsolatedCase(() => ({}), { dsl: 'x', backend: 'metal' }), /backend/i)
    await assert.rejects(() => runIsolatedCase(() => ({}), { dsl: '', backend: 'webgl2' }), /dsl/i)
    await assert.rejects(
        () => runIsolatedCase(() => ({}), { dsl: 'render(o0)\0', backend: 'webgl2' }),
        { name: 'TypeError', message: /without NUL bytes/i },
    )
    await assert.rejects(() => runIsolatedCase(() => ({}), { dsl: 'x', backend: 'webgl2', renderTime: Infinity }), RangeError)

    await assert.rejects(() => disposeCaseRenderer(123, 'webgl2'), TypeError)
    await assert.rejects(() => disposeCaseRenderer([], 'webgl2'), TypeError)
    await assert.rejects(() => disposeCaseRenderer({ pipeline: null }, 'metal'), RangeError)
    await assert.rejects(() => disposeCaseRenderer({ pipeline: null }, Symbol('b')), RangeError)
    await assert.rejects(() => disposeCaseRenderer({ pipeline: null }, Object.create(null)), { name: 'RangeError', message: /\[unprintable\]/ })
    await assert.rejects(() => renderCaseAtFrame(null, 0, 0), TypeError)
    await assert.rejects(() => renderCaseAtFrame([], 0, 0), TypeError)

    const makeClockRenderer = (stepsSinceStart) => {
        const backend = { beginFrame() {}, executePass() {} }
        const pipeline = {
            frameIndex: 0,
            backend,
            graph: { passes: [{}] },
            globalUniforms: { frame: 0, time: 0 },
            clock: { stepsSinceStart },
        }
        return {
            pipeline,
            async render() {
                backend.beginFrame({ globalUniforms: { frame: 0, time: 0 } })
                backend.executePass()
                pipeline.frameIndex = 1
            },
        }
    }
    await assert.rejects(() => renderCaseAtFrame(makeClockRenderer(Number.NaN), 0, 0), /stepsSinceStart/)
    await assert.rejects(() => renderCaseAtFrame(makeClockRenderer(-1), 0, 0), /stepsSinceStart/)
    await assert.rejects(() => renderCaseAtFrame(makeClockRenderer(1.5), 0, 0), /stepsSinceStart/)
})

test('portable-presented-finite guards backend.getName, missing gl/device, unprintable gpuFormat, and sample/byte overflow', async () => {
    const tex = { handle: {}, width: 2, height: 2, gpuFormat: 'rgba16float' }
    await assert.rejects(
        () => checkPresentedTextureFinite({ textures: new Map([['o0', tex]]) }, 'o0'),
        /Unsupported presentation backend/,
    )
    await assert.rejects(
        () => checkPresentedTextureFinite({ textures: new Map([['o0', tex]]), getName: () => null }, 'o0'),
        /Unsupported presentation backend/,
    )
    await assert.rejects(
        () => checkPresentedTextureFinite({ textures: new Map([['o0', tex]]), getName: () => 'webgl2', gl: null }, 'o0'),
        /Missing WebGL2 context/,
    )
    await assert.rejects(
        () => checkPresentedTextureFinite({ textures: new Map([['o0', tex]]), getName: () => 'webgpu', device: null }, 'o0'),
        /Missing WebGPU device/,
    )

    const unprintableFormat = Object.create(null)
    await assert.rejects(
        () => checkPresentedTextureFinite({
            textures: new Map([['o0', { handle: {}, width: 2, height: 2, gpuFormat: unprintableFormat }]]),
            getName: () => 'webgpu',
        }, 'o0'),
        /Unsupported presented texture format: \[unprintable\]/,
    )

    const hugeGlBackend = {
        getName: () => 'webgl2',
        gl: { RGBA: 1, RED: 2, UNSIGNED_BYTE: 3 },
        textures: new Map([['o0', { handle: {}, width: 2 ** 30, height: 2 ** 30, glFormat: { format: 1, type: 3 } }]]),
    }
    await assert.rejects(
        () => checkPresentedTextureFinite(hugeGlBackend, 'o0'),
        /Invalid presented texture dimensions/,
    )

    const hugeWebGpu8 = {
        getName: () => 'webgpu',
        textures: new Map([['o0', { handle: {}, width: 2 ** 30, height: 2 ** 30, gpuFormat: 'rgba8unorm' }]]),
    }
    await assert.rejects(
        () => checkPresentedTextureFinite(hugeWebGpu8, 'o0'),
        /Invalid presented texture dimensions/,
    )

    const hugeWebGpuFloat = {
        getName: () => 'webgpu',
        device: { createBuffer: () => { throw new Error('should not allocate') } },
        textures: new Map([['o0', { handle: {}, width: 2 ** 28, height: 2 ** 26, gpuFormat: 'rgba32float' }]]),
    }
    await assert.rejects(
        () => checkPresentedTextureFinite(hugeWebGpuFloat, 'o0'),
        /Invalid presented texture dimensions/,
    )
})
