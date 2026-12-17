import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createAgreementPage } from '../../scripts/lib/agreement-browser.mjs'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import meshRender from '../effects/render/meshRender/definition.js'
import { compareFrames, effectCases } from './agreement-cases.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
process.env.SHADE_PROJECT_ROOT = root
process.env.SHADE_EFFECTS_DIR = path.join(root, 'shaders/effects')
const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')

const cases = effectCases({ namespace: 'render', instance: meshRender })
const filled = cases.find(c => c.params.wireframe === 0)
const wire = cases.find(c => c.params.wireframe === 1)
assert.ok(filled && wire, 'mesh agreement cases must cover both wireframe settings')

let browser
try {
    const baseUrl = await acquireServer(0, root, process.env.SHADE_EFFECTS_DIR)
    browser = await launchShaderTestBrowser()
    const gl = await createAgreementPage(browser, baseUrl, 'webgl2')
    const gpu = await createAgreementPage(browser, baseUrl, 'webgpu')
    const target = 'render/meshRender'
    const reference = await gl.render(wire.dsl, target)
    const solid = await gl.render(filled.dsl, target)
    const candidate = await gpu.render(wire.dsl, target)
    const control = compareFrames(solid.frame, reference.frame)
    assert.ok(control.differingPixels > 0, 'the reference mesh must respond to wireframe')
    const comparison = compareFrames(reference.frame, candidate.frame)
    assert.ok(comparison.pass, `mesh wireframe disagreement: ${JSON.stringify(comparison)}`)
    console.log('PASS mesh wireframe', { control, comparison })
} finally {
    try { await browser?.close() } finally { await releaseServer() }
}
