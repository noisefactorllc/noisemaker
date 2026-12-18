import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createAgreementPage } from '../../scripts/lib/agreement-browser.mjs'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import degauss from '../effects/filter/degauss/definition.js'
import { agreementProgram, compareFrames } from './agreement-cases.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
process.env.SHADE_PROJECT_ROOT = root
process.env.SHADE_EFFECTS_DIR = path.join(root, 'shaders/effects')
const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')

const effect = { namespace: 'filter', instance: degauss }
const { min, max } = degauss.globals.seed
assert.ok(Number.isInteger(min) && Number.isInteger(max) && max > min)

let browser
try {
    const baseUrl = await acquireServer(0, root, process.env.SHADE_EFFECTS_DIR)
    browser = await launchShaderTestBrowser()
    const gl = await createAgreementPage(browser, baseUrl, 'webgl2')
    const gpu = await createAgreementPage(browser, baseUrl, 'webgpu')
    const failures = []
    const references = new Set()
    const check = async (params) => {
        const dsl = agreementProgram(effect, params)
        const reference = await gl.render(dsl, 'filter/degauss')
        const candidate = await gpu.render(dsl, 'filter/degauss')
        assert.equal(candidate.gpu.isFallbackAdapter, false, 'Degauss requires a hardware WebGPU adapter')
        if (params.seed !== undefined) {
            references.add(createHash('sha256').update(reference.frame.data).digest('hex'))
        }
        const result = compareFrames(reference.frame, candidate.frame)
        if (!result.pass) failures.push({ seed: params.seed ?? 'default', ...result })
    }
    await check({})
    for (let seed = min; seed <= max; seed++) await check({ seed })
    assert.equal(references.size, max - min + 1, 'Each seed must produce a distinct reference displacement')
    console.log('Degauss seed range', { min, max, failures: failures.length })
    assert.deepEqual(failures, [], 'Degauss displacements must match WebGL2')
} finally {
    try { await browser?.close() } finally { await releaseServer() }
}
