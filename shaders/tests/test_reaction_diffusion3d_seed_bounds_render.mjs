#!/usr/bin/env node
/**
 * Regression test: synth3d/reactionDiffusion3d must match WebGL2 on WebGPU
 * when seeded from a smaller input volume (32^3 seed driving a 128^3
 * simulation) while preserving in-range reads on an equal-size control (32^3
 * seed driving a 32^3 simulation).
 */
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { createAgreementPage } from '../../scripts/lib/agreement-browser.mjs'
import { compareFrames } from './agreement-cases.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
process.env.SHADE_PROJECT_ROOT = root
process.env.SHADE_EFFECTS_DIR = path.join(root, 'shaders/effects')
const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')

const effect = 'synth3d/reactionDiffusion3d'
const cases = [
    {
        name: 'smaller-seed-32-to-128',
        dsl: [
            'search synth3d, filter3d, render',
            'migration 10',
            'noise3d(volumeSize: x32).write3d(vol0, geo0)',
            'reactionDiffusion3d(seedVol: read3d(vol0), seedGeo: read3d(geo0), volumeSize: 128).render3d().write(o0)',
            'render(o0)',
        ].join('\n'),
    },
    {
        name: 'smaller-seed-32-to-128-weight-50',
        dsl: [
            'search synth3d, filter3d, render',
            'migration 10',
            'noise3d(volumeSize: x32).write3d(vol0, geo0)',
            'reactionDiffusion3d(seedVol: read3d(vol0), seedGeo: read3d(geo0), volumeSize: 128, weight: 50).render3d().write(o0)',
            'render(o0)',
        ].join('\n'),
    },
    {
        name: 'equal-size-control-32-to-32',
        dsl: [
            'search synth3d, filter3d, render',
            'migration 10',
            'noise3d(volumeSize: x32).write3d(vol0, geo0)',
            'reactionDiffusion3d(seedVol: read3d(vol0), seedGeo: read3d(geo0), volumeSize: 32).render3d().write(o0)',
            'render(o0)',
        ].join('\n'),
    },
]

let browser
try {
    const baseUrl = await acquireServer(0, root, process.env.SHADE_EFFECTS_DIR)
    browser = await launchShaderTestBrowser()
    const gl = await createAgreementPage(browser, baseUrl, 'webgl2')
    const gpu = await createAgreementPage(browser, baseUrl, 'webgpu')
    const failures = []
    for (const testCase of cases) {
        const reference = await gl.render(testCase.dsl, effect)
        const candidate = await gpu.render(testCase.dsl, effect)
        assert.equal(candidate.gpu.isFallbackAdapter, false, 'reactionDiffusion3d requires a hardware WebGPU adapter')
        for (const { frame } of [reference, candidate]) {
            const { data } = frame
            assert.ok(data.some((value, i) => i % 4 === 0 && value !== data[0]), `${testCase.name} gave a flat image`)
        }
        const result = compareFrames(reference.frame, candidate.frame)
        const summary = `${testCase.name}: ${result.differingPixels}/${result.pixelCount} pixels over tolerance, max difference ${result.maxDifference}`
        console.log(summary)
        if (!result.pass) failures.push(summary)
    }
    assert.deepEqual(failures, [], 'reactionDiffusion3d smaller-seed and equal-size controls must match WebGL2')
} finally {
    await browser?.close()
    await releaseServer()
}
