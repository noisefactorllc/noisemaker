import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { before, after, test } from 'node:test'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { renderCatalogCase } from './portable-catalog-render.mjs'
import { validatePresentedObservation } from './portable-presented-frames.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const cases = JSON.parse(fs.readFileSync(path.join(root, 'shaders/tests/fixtures/portable/render-cases.json'), 'utf8')).cases
let browser, baseUrl, releaseServer, candidate, reference
const coreHash = directory => crypto.createHash('sha256').update(fs.readFileSync(path.join(directory, 'shaders/noisemaker-shaders-core.esm.js'))).digest('hex')
before(async () => {
    assert.ok(process.env.NOISEMAKER_BUNDLES && process.env.NOISEMAKER_REFERENCE_BUNDLES, 'Both externally built deliveries are required')
    candidate = path.resolve(process.env.NOISEMAKER_BUNDLES)
    reference = path.resolve(process.env.NOISEMAKER_REFERENCE_BUNDLES)
    assert.notEqual(candidate, reference, 'The candidate cannot be its own delivery reference')
    coreHash(candidate); coreHash(reference)
    const harness = await import('../../vendor/shade-mcp/harness/index.js')
    releaseServer = harness.releaseServer
    baseUrl = await harness.acquireServer(0, root, path.join(root, 'shaders/effects'))
    browser = await launchShaderTestBrowser()
})
after(async () => {
    try { await browser?.close() }
    finally { if (releaseServer) await releaseServer() }
})

for (const backend of ['webgl2', 'webgpu']) for (const effectId of ['synth/noise', 'synth/newton', 'synth/cellularAutomata', 'filter/temporalAberration', 'render/meshRender']) {
    test(`${backend}: ${effectId} uses the exact requested core in all four delivery pairings`, { timeout: 120000 }, async () => {
        for (const bundles of [reference, candidate]) {
            let gpu
            for (const coreBundles of [reference, candidate]) {
                const result = await renderCatalogCase({ browser, baseUrl, repoRoot: root, mode: 'bundles', backend, effectId,
                    renderCase: cases[effectId], bundles, coreBundles })
                assert.equal(result.coreSha256, coreHash(coreBundles), 'the loaded core must be the requested delivery, including mixed pairings')
                for (const id of cases[effectId].effects) {
                    const expected = crypto.createHash('sha256').update(fs.readFileSync(path.join(bundles, 'effects', `${id}.js`))).digest('hex')
                    assert.equal(result.effectSha256?.[id], expected, `${id}: the actual loaded effect bytes must match the requested delivery`)
                }
                validatePresentedObservation(result)
                if (coreBundles === reference) gpu = result.gpu
                else assert.equal(result.gpu, gpu)
            }
        }
    })
}
