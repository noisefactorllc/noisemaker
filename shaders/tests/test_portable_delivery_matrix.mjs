#!/usr/bin/env node
// CI only: candidate bundles come from this source's external bundle job.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { assertPresentedSource, preparePresentedCatalog } from './portable-presented-catalog.mjs'
import { fetchDeliveryReference, verifyMergedDeliveryReference } from './portable-delivery-reference.mjs'
import {
    CATALOG_BACKENDS, DELIVERY_LINES, buildParticleDepositControl, particleDepositCaseIds,
    validateDeliveryCoverage, validatePresentedObservation, zeroDensityParticleDsl,
} from './portable-presented-frames.mjs'
import { renderCatalogCase } from './portable-catalog-render.mjs'
import { prepareDeliveryCases } from './portable-delivery-cases.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const fileHash = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')

test('each delivered catalog renders with both cores on both backends', { timeout: 45 * 60 * 1000 }, async t => {
    const pinned = JSON.parse(fs.readFileSync(path.join(root, 'shaders/tests/fixtures/portable/delivery-reference.json'), 'utf8'))
    assert.match(pinned.version, /^2\./, 'A 2.x delivery reference is required before loading comparison effects')
    const { ids, cases } = preparePresentedCatalog(root)
    const { optionsFor, targetFor, movedIds, retiredIds, referenceIds, introducedIds, caseIds, requiredRefusals, policy } = prepareDeliveryCases(root, cases)
    const depositIds = particleDepositCaseIds(cases)
    assert.ok(process.env.NOISEMAKER_BUNDLES, 'NOISEMAKER_BUNDLES must name the candidate CI artifact')
    assert.ok(process.env.NOISEMAKER_PORTABLE_REPORT_DIR, 'NOISEMAKER_PORTABLE_REPORT_DIR must name the evidence directory')
    const candidate = fs.realpathSync(process.env.NOISEMAKER_BUNDLES)
    const output = path.resolve(process.env.NOISEMAKER_PORTABLE_REPORT_DIR)
    const source = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
    assertPresentedSource(source)
    const report = { source, casePolicy: { ...policy, particleDepositCaseIds: depositIds, movedEffectIds: movedIds, retiredReferenceIds: retiredIds, introducedEffectIds: introducedIds }, expectedEffectIds: ids, deliveries: {}, observations: [], skipped: [], failed: [], started: new Date().toISOString() }
    fs.mkdirSync(output, { recursive: true })
    const save = () => fs.writeFileSync(path.join(output, 'delivery-matrix.json'), `${JSON.stringify(report, null, 2)}\n`)
    const referenceDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'portable-delivery-reference-'))
    let browser, releaseServer
    const abort = () => { void browser?.close().catch(() => {}) }
    t.signal.addEventListener('abort', abort, { once: true })
    try {
        verifyMergedDeliveryReference(root, pinned, source, process.env.NOISEMAKER_RUN_CREATED_AT)
        const reference = await fetchDeliveryReference(referenceDirectory, { expectedIds: referenceIds, ...pinned })
        execFileSync('git', ['merge-base', '--is-ancestor', reference.source, 'origin/main'], { cwd: root, stdio: 'pipe' })
        const directories = { '1.x': referenceDirectory, '2.x': candidate }
        const lineIds = { '1.x': referenceIds, '2.x': ids }
        for (const line of DELIVERY_LINES) {
            const directory = directories[line]
            const manifestRel = line === '2.x' ? 'effects/manifest.json' : 'shaders/effects/manifest.json'
            const unexpectedRel = line === '2.x' ? 'shaders/effects/manifest.json' : 'effects/manifest.json'
            assert.ok(!fs.existsSync(path.join(directory, unexpectedRel)), `${line}: unexpected duplicate manifest at ${unexpectedRel}`)
            const manifest = JSON.parse(fs.readFileSync(path.join(directory, manifestRel), 'utf8'))
            assert.deepEqual(Object.keys(manifest).sort(), [...lineIds[line]].sort(), `${line}: delivered manifest ID set differs from the catalog`)
            report.deliveries[line] = {
                ...(line === '1.x' ? reference : { source }),
                coreSha256: fileHash(path.join(directory, 'shaders/noisemaker-shaders-core.esm.js')),
                effectSha256: Object.fromEntries(lineIds[line].map(id => [id, fileHash(path.join(directory, 'effects', `${id}.js`))])),
            }
        }
        save()
        const harness = await import('../../vendor/shade-mcp/harness/index.js')
        releaseServer = harness.releaseServer
        const baseUrl = await harness.acquireServer(0, root, path.join(root, 'shaders/effects'))
        browser = await launchShaderTestBrowser()
        report.browser = browser.version()
        for (const backend of CATALOG_BACKENDS) for (const effectLine of DELIVERY_LINES) for (const effectId of caseIds[effectLine]) {
            for (const coreLine of DELIVERY_LINES) {
                t.signal.throwIfAborted()
                await t.test(`${coreLine}/${effectLine}/${backend}/${effectId}`, { timeout: 90000 }, async () => {
                    try {
                        const selected = optionsFor(coreLine, effectLine, effectId)
                        const target = targetFor(effectLine, effectId)
                        const needsDepositControl = !selected.expectedRefusal && depositIds.includes(effectId)
                        const { rawCaptures, ...rendered } = await renderCatalogCase({ browser, baseUrl, repoRoot: root,
                            mode: 'bundles', backend, effectId: target, ...selected,
                            coreBundles: directories[coreLine], bundles: directories[effectLine],
                            artifactDir: path.join(output, 'delivery-frames', `core-${coreLine}-effects-${effectLine}`),
                            returnPixels: needsDepositControl })
                        let particleDepositControl
                        if (needsDepositControl) {
                            const controlDsl = zeroDensityParticleDsl(selected.renderCase.dsl)
                            const { rawCaptures: controlPixels, ...control } = await renderCatalogCase({ browser, baseUrl, repoRoot: root,
                                mode: 'bundles', backend, effectId: target,
                                renderCase: { ...selected.renderCase, dsl: controlDsl },
                                coreBundles: directories[coreLine], bundles: directories[effectLine],
                                allowEmpty: true, returnPixels: true })
                            assert.equal(control.coreSha256, report.deliveries[coreLine].coreSha256, 'The loaded control core differs from the selected delivery')
                            for (const id of selected.renderCase.effects) {
                                assert.equal(control.effectSha256[id], report.deliveries[effectLine].effectSha256[id], `${id}: wrong control effect delivery`)
                            }
                            particleDepositControl = buildParticleDepositControl({ dsl: controlDsl, control, rawCaptures, controlPixels })
                        }
                        const frozen = effectLine === '1.x' && (policy.historicalCaseIds.includes(effectId) || Object.hasOwn(movedIds, effectId))
                        const observation = { ...rendered, effectId, coreLine, effectLine,
                            caseSource: frozen ? policy.historicalSource.commit : source,
                            inputDsl: selected.renderCase.dsl, refusalProbe: Boolean(selected.expectedRefusal),
                            ...(particleDepositControl ? { particleDepositControl } : {}) }
                        assert.equal(observation.coreSha256, report.deliveries[coreLine].coreSha256, 'The loaded core differs from the selected delivery')
                        for (const id of selected.renderCase.effects) {
                            assert.equal(observation.effectSha256[id], report.deliveries[effectLine].effectSha256[id], `${id}: wrong effect delivery`)
                        }
                        if (needsDepositControl) validatePresentedObservation(observation, { requireParticleDepositControl: true })
                        report.observations.push(observation)
                    } catch (error) {
                        report.failed.push({ coreLine, effectLine, backend, effectId, error: error.message })
                        throw error
                    } finally { save() }
                })
            }
        }
        validateDeliveryCoverage(report, ids, requiredRefusals, { particleDepositIds: depositIds, movedEffectIds: movedIds, retiredReferenceIds: retiredIds, introducedEffectIds: introducedIds })
        for (const coreLine of DELIVERY_LINES) for (const effectLine of DELIVERY_LINES) for (const backend of CATALOG_BACKENDS) {
            console.log(JSON.stringify({ coreLine, effectLine, backend,
                effectIds: report.observations.filter(item => item.coreLine === coreLine && item.effectLine === effectLine && item.backend === backend).map(item => item.effectId) }))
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
                fs.rmSync(referenceDirectory, { recursive: true, force: true })
                report.finished = new Date().toISOString()
                save()
            }
        }
    }
})
