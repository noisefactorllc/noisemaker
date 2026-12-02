#!/usr/bin/env node
// CI uses the candidate's externally built noisemaker-shaders artifact.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { preparePresentedCatalog } from './portable-presented-catalog.mjs'
import { CATALOG_BACKENDS, CATALOG_LOADING_MODES, validatePresentedCoverage } from './portable-presented-frames.mjs'
import { renderCatalogCase } from './portable-catalog-render.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))

test('every catalog identity presents advancing finite frames through every loading mode and backend', { timeout: 45 * 60 * 1000 }, async t => {
    const { ids, cases } = preparePresentedCatalog(root)
    assert.ok(process.env.NOISEMAKER_BUNDLES, 'NOISEMAKER_BUNDLES must name the candidate CI artifact')
    assert.ok(process.env.NOISEMAKER_PORTABLE_REPORT_DIR, 'NOISEMAKER_PORTABLE_REPORT_DIR must name the evidence directory')
    const bundles = path.resolve(process.env.NOISEMAKER_BUNDLES)
    const output = path.resolve(process.env.NOISEMAKER_PORTABLE_REPORT_DIR)
    const source = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
    if (process.env.GITHUB_SHA) assert.equal(source, process.env.GITHUB_SHA, 'The artifact and checkout must belong to the same CI source')
    const report = { source, expectedEffectIds: ids, observations: [], skipped: [], failed: [], started: new Date().toISOString() }
    fs.mkdirSync(output, { recursive: true })
    const save = () => fs.writeFileSync(path.join(output, 'full-catalog.json'), `${JSON.stringify(report, null, 2)}\n`)
    let browser, releaseServer
    const abort = () => { void browser?.close().catch(() => {}) }
    t.signal.addEventListener('abort', abort, { once: true })
    try {
        const harness = await import('../../vendor/shade-mcp/harness/index.js')
        releaseServer = harness.releaseServer
        const baseUrl = await harness.acquireServer(0, root, path.join(root, 'shaders/effects'))
        browser = await launchShaderTestBrowser()
        report.browser = browser.version()
        for (const backend of CATALOG_BACKENDS) for (const effectId of ids) {
            let reference
            for (const mode of CATALOG_LOADING_MODES) {
                t.signal.throwIfAborted()
                await t.test(`${mode}/${backend}/${effectId}`, { timeout: 90000 }, async () => {
                    try {
                        const observation = await renderCatalogCase({ browser, baseUrl, repoRoot: root, mode, backend, effectId,
                            renderCase: cases[effectId], bundles, artifactDir: path.join(output, 'frames') })
                        assert.ok(observation.captures.every(frame => frame.finiteSamples >= frame.width * frame.height * 4), 'Raw presentation samples were not checked')
                        if (mode === 'native') reference = observation
                        else {
                            assert.ok(reference, 'The native reference did not render successfully')
                            assert.equal(observation.gpu, reference.gpu, 'Loading-mode comparisons require the same GPU')
                            assert.deepEqual(observation.captures.map(frame => frame.sha256), reference.captures.map(frame => frame.sha256), 'Loading mode changed the presented frames')
                        }
                        report.observations.push(observation)
                    } catch (error) {
                        report.failed.push({ mode, backend, effectId, error: error.message })
                        throw error
                    } finally { save() }
                })
            }
        }
        validatePresentedCoverage(report, ids)
        for (const mode of CATALOG_LOADING_MODES) for (const backend of CATALOG_BACKENDS) {
            console.log(JSON.stringify({ mode, backend, effectIds: report.observations.filter(item => item.mode === mode && item.backend === backend).map(item => item.effectId) }))
        }
        report.complete = true
    } catch (error) {
        report.error = error.message
        throw error
    } finally {
        t.signal.removeEventListener('abort', abort)
        try { await browser?.close() }
        finally {
            try { if (releaseServer) await releaseServer() }
            finally {
                report.finished = new Date().toISOString()
                save()
            }
        }
    }
})
