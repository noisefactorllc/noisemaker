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

const BASE_CHAIN = 'search filter, synth\nmigration 10\n\npattern(type: stripes, scale: 5, rotation: 88, smoothness: 0.001, bgColor: #808080)'

const CASES = [
    { name: 'default', dsl: `${BASE_CHAIN}\n.smooth()\n.write(o0)`, maxAllowedDiff: 2 },
    { name: 'radius:4', dsl: `${BASE_CHAIN}\n.smooth(radius: 4)\n.write(o0)`, maxAllowedDiff: 2 },
    { name: 'samples:2', dsl: `${BASE_CHAIN}\n.smooth(samples: 2)\n.write(o0)`, maxAllowedDiff: 2 },
    { name: 'blur-parity', dsl: `${BASE_CHAIN}\n.smooth(type: blur, radius: 4)\n.write(o0)`, maxAllowedDiff: 0 },
]

function countUniqueColors(frame) {
    const colors = new Set()
    for (let i = 0; i < frame.data.length; i += 4) {
        colors.add(frame.data.readUInt32BE(i))
    }
    return colors.size
}

let browser
try {
    const baseUrl = await acquireServer(0, root, process.env.SHADE_EFFECTS_DIR)
    browser = await launchShaderTestBrowser()
    const gl = await createAgreementPage(browser, baseUrl, 'webgl2')
    const gpu = await createAgreementPage(browser, baseUrl, 'webgpu')
    const summaries = []
    for (const c of CASES) {
        const ref = await gl.render(c.dsl, 'filter/smooth')
        const cand = await gpu.render(c.dsl, 'filter/smooth')
        const refColors = countUniqueColors(ref.frame)
        const candColors = countUniqueColors(cand.frame)
        assert.ok(refColors > 4, `${c.name}: WebGL2 output must be non-trivial (got ${refColors} unique colors)`)
        assert.ok(candColors > 4, `${c.name}: WebGPU output must be non-trivial (got ${candColors} unique colors)`)
        const metrics = compareFrames(ref.frame, cand.frame)
        assert.equal(metrics.pass, true, `${c.name}: WebGPU diverged from WebGL2 (${metrics.differingPixels}/${metrics.pixelCount} pixels > 2, maxDiff=${metrics.maxDifference})`)
        assert.ok(metrics.maxDifference <= c.maxAllowedDiff, `${c.name}: maxDifference ${metrics.maxDifference} exceeded ${c.maxAllowedDiff}`)
        summaries.push(`${c.name}(diff>2=${metrics.differingPixels},max=${metrics.maxDifference})`)
    }
    console.log(`PASS filter/smooth WebGPU/WebGL2 agreement: ${summaries.join(', ')}`)
} finally {
    await browser?.close()
    await releaseServer()
}
