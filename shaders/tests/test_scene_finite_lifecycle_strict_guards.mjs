import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

import * as harness from './scene-composition-harness.mjs'
import { checkPresentedTextureFinite } from './portable-presented-finite.js'
import {
    disposeCaseRenderer,
    renderCaseAtFrame,
    runIsolatedCase,
} from './framing-corpus-lifecycle.mjs'

test('scene cubemap waits for work and reports a missing target before uploading', async () => {
    const source = readFileSync(new URL('./helpers/scene-gi-page.mjs', import.meta.url), 'utf8')
    const install = source.match(/function install\(\) \{[\s\S]*?\n\}/)[0]
    const renderers = new Map()
    const window = {}
    runInNewContext(install + '\ninstall()', {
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
