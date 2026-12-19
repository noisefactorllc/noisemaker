import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { agreementSize, createAgreementPage } from '../../scripts/lib/agreement-browser.mjs'
import { compareFrames } from './agreement-cases.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
process.env.SHADE_PROJECT_ROOT = root
process.env.SHADE_EFFECTS_DIR = path.join(root, 'shaders/effects')
const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')

function ray(frame) {
    // At maximum zoom this ray nearly meets the march's stop threshold.
    const offset = (87 * frame.width + 65) * 4
    return Array.from(frame.data.subarray(offset, offset + 4))
}

let browser
try {
    assert.equal(agreementSize, 96, 'The regression ray depends on the agreement frame size')
    const baseUrl = await acquireServer(0, root, process.env.SHADE_EFFECTS_DIR)
    browser = await launchShaderTestBrowser()
    const gl = await createAgreementPage(browser, baseUrl, 'webgl2')
    const gpu = await createAgreementPage(browser, baseUrl, 'webgpu')
    for (const args of ['', 'zoom: 2.5', 'phase: 0.25']) {
        const dsl = `search vj\nmigration 10\n\nmachinePsalm(${args}).write(o0)\nrender(o0)`
        const ref = await gl.render(dsl, 'vj/machinePsalm')
        const cand = await gpu.render(dsl, 'vj/machinePsalm')
        assert.equal(cand.gpu.isFallbackAdapter, false, 'Machine Psalm requires a hardware WebGPU adapter')
        for (const { frame } of [ref, cand]) {
            assert.ok(frame.data.some((v, i) => v !== frame.data[i % 4]), 'Expected a nonuniform frame')
        }
        const metrics = compareFrames(ref.frame, cand.frame)
        const label = `machinePsalm(${args}) (65,87) WebGL2 [${ray(ref.frame)}] WebGPU [${ray(cand.frame)}]`
        assert.ok(metrics.pass, `${label}, ${metrics.differingPixels} pixels over tolerance, maxDiff=${metrics.maxDifference}`)
        console.log(`PASS ${label}, maxDiff=${metrics.maxDifference}`)
    }
} finally {
    try { await browser?.close() } finally { await releaseServer() }
}
