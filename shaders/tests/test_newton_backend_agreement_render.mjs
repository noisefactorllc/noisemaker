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

const effect = 'synth/newton'
const cases = ['', 'poi: 6', 'outputMode: 1', 'iterations: 10']
let browser
try {
    const baseUrl = await acquireServer(0, root, process.env.SHADE_EFFECTS_DIR)
    browser = await launchShaderTestBrowser()
    const gl = await createAgreementPage(browser, baseUrl, 'webgl2')
    const gpu = await createAgreementPage(browser, baseUrl, 'webgpu')
    const failures = []
    for (const args of cases) {
        const dsl = `search synth\nmigration 10\n\nnewton(${args}).write(o0)\nrender(o0)`
        const reference = await gl.render(dsl, effect)
        const candidate = await gpu.render(dsl, effect)
        assert.equal(candidate.gpu.isFallbackAdapter, false, 'Newton requires a hardware WebGPU adapter')
        for (const { frame } of [reference, candidate]) {
            const { data } = frame
            assert.ok(data.some((value, i) => i % 4 === 0 && value !== data[0]), `newton(${args}) gave a flat image`)
        }
        const result = compareFrames(reference.frame, candidate.frame)
        const summary = `newton(${args}): ${result.differingPixels}/${result.pixelCount} pixels over tolerance, max difference ${result.maxDifference}`
        console.log(summary)
        if (!result.pass) failures.push(summary)
    }
    assert.deepEqual(failures, [], 'Newton root selection and iteration shading must match WebGL2')
} finally {
    await browser?.close()
    await releaseServer()
}
