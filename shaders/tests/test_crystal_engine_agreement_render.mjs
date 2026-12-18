import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createAgreementPage } from '../../scripts/lib/agreement-browser.mjs'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { compareFrames } from './agreement-cases.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
process.env.SHADE_PROJECT_ROOT = root
process.env.SHADE_EFFECTS_DIR = path.join(root, 'shaders/effects')
const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')

let browser
try {
    const baseUrl = await acquireServer(0, root, process.env.SHADE_EFFECTS_DIR)
    browser = await launchShaderTestBrowser()
    const gl = await createAgreementPage(browser, baseUrl, 'webgl2')
    const gpu = await createAgreementPage(browser, baseUrl, 'webgpu')
    const check = async (args) => {
        const dsl = `search vj\nmigration 10\n\ncrystalEngine(${args}).write(o0)\nrender(o0)`
        const reference = await gl.render(dsl, 'vj/crystalEngine')
        const candidate = await gpu.render(dsl, 'vj/crystalEngine')
        assert.equal(candidate.gpu.isFallbackAdapter, false, 'Crystal Engine requires a hardware WebGPU adapter')
        const result = compareFrames(reference.frame, candidate.frame)
        console.log('Crystal Engine', args || 'default', result)
        assert.ok(result.pass, `Crystal Engine surface disagreement at ${args || 'default'}`)
        return reference.frame
    }
    const control = await check('')
    // At half bass a grazing ray passes almost equally close to successive samples.
    const grazing = await check('bass: 0.5')
    assert.ok(compareFrames(control, grazing).differingPixels > 0, 'Bass must move the reference beams')
    await check('bass: 0.499')
    await check('bass: 0.501')
} finally {
    try { await browser?.close() } finally { await releaseServer() }
}
