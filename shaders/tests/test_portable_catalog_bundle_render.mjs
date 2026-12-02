#!/usr/bin/env node
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import crypto from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { before, after, test } from 'node:test'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { renderCatalogCase } from './portable-catalog-render.mjs'
import { validatePresentedCoverage } from './portable-presented-frames.mjs'
import { PNG } from 'pngjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const cases = JSON.parse(fs.readFileSync(path.join(root, 'shaders/tests/fixtures/portable/render-cases.json'), 'utf8')).cases
const bundles = path.resolve(process.env.NOISEMAKER_BUNDLES ?? path.join(root, 'dist'))
const ids = ['synth/noise', 'filter/temporalAberration', 'render/meshRender']
const observations = []
let browser, baseUrl, releaseServer, artifactDir
before(async () => {
    assert.ok(fs.existsSync(path.join(bundles, 'shaders/noisemaker-shaders-core.esm.js')), 'Externally built shader bundles are required')
    const harness = await import('../../vendor/shade-mcp/harness/index.js')
    releaseServer = harness.releaseServer
    baseUrl = await harness.acquireServer(0, root, path.join(root, 'shaders/effects'))
    browser = await launchShaderTestBrowser()
    artifactDir = fs.mkdtempSync(path.join(os.tmpdir(), 'presented-bundle-'))
})
after(async () => {
    try { await browser?.close() }
    finally {
        if (releaseServer) await releaseServer()
        if (artifactDir) fs.rmSync(artifactDir, { recursive: true, force: true })
    }
})

for (const backend of ['webgl2', 'webgpu']) for (const effectId of ids) {
    test(`${backend}: ${effectId} presents the same frames from the delivered bundle and native source`, { timeout: 90000 }, async () => {
        const results = []
        for (const mode of ['bundles', 'native', 'modules']) {
            const result = await renderCatalogCase({ browser, baseUrl, repoRoot: root, mode, backend, effectId, renderCase: cases[effectId], bundles, artifactDir })
            assert.equal(result.status, 'passed')
            assert.ok(result.captures.every(frame => frame.finiteSamples >= frame.width * frame.height * 4))
            results.push(result)
            observations.push(result)
            for (const frame of result.captures) {
                const png = PNG.sync.read(fs.readFileSync(path.join(artifactDir, mode, backend, effectId, `${frame.frame}.png`)))
                assert.deepEqual([png.width, png.height], [frame.width, frame.height])
                assert.equal(crypto.createHash('sha256').update(png.data).digest('hex'), frame.sha256, 'PNG evidence must contain the actual captured pixels')
            }
        }
        for (const result of results.slice(1)) {
            assert.equal(results[0].gpu, result.gpu)
            assert.deepEqual(results[0].captures.map(frame => frame.sha256), result.captures.map(frame => frame.sha256))
        }
    })
}

test('the sampled report validates every real capture in each loading mode and backend', () => {
    validatePresentedCoverage({ expectedEffectIds: ids, observations, failed: [], skipped: [] }, ids)
})
