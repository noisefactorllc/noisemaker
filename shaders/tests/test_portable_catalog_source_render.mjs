#!/usr/bin/env node
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { before, after, test } from 'node:test'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { presentedFramePlan } from './portable-presented-frames.mjs'
import { renderCatalogCase } from './portable-catalog-render.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const cases = JSON.parse(fs.readFileSync(path.join(root, 'shaders/tests/fixtures/portable/render-cases.json'), 'utf8')).cases
let browser, baseUrl, releaseServer
before(async () => {
    const harness = await import('../../vendor/shade-mcp/harness/index.js')
    releaseServer = harness.releaseServer
    baseUrl = await harness.acquireServer(0, root, path.join(root, 'shaders/effects'))
    browser = await launchShaderTestBrowser()
})
after(async () => {
    try { await browser?.close() }
    finally { if (releaseServer) await releaseServer() }
})

for (const backend of ['webgl2', 'webgpu']) {
    for (const effectId of ['synth/noise', 'filter/temporalAberration', 'render/loopEnd', 'synth/media',
        'points/life', 'render/pointsBillboardRender', 'render/meshRender', 'render/render3d']) {
        test(`${backend}: ${effectId} presents the same advancing frames from native and generated modules`, { timeout: 90000 }, async () => {
            const renderCase = cases[effectId]
            const results = []
            for (const mode of ['native', 'modules']) {
                const result = await renderCatalogCase({ browser, baseUrl, repoRoot: root, mode, backend, effectId, renderCase })
                assert.equal(result.status, 'passed')
                assert.deepEqual(result.frames, presentedFramePlan(renderCase).frames)
                assert.equal(result.presentedFrames, result.frames.length)
                assert.ok(result.targetPasses >= result.frames.length)
                assert.ok(result.captures.every(frame => frame.nonzeroRgbPixels > 0))
                assert.ok(result.captures.every(frame => frame.finiteSamples >= frame.width * frame.height * 4),
                    'each presentation must validate the raw texture before byte conversion')
                assert.ok(result.gpu)
                results.push(result)
            }
            assert.equal(results[0].gpu, results[1].gpu)
            assert.deepEqual(results[0].captures.map(frame => frame.sha256), results[1].captures.map(frame => frame.sha256),
                'native and generated definitions must present identical frames on the same backend')
        })
    }
}
