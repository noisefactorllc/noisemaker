import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'
import { webkit } from 'playwright'
import { withPageDeadline } from '../../scripts/lib/agreement-browser.mjs'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'

const { values: { browser: engine } } = parseArgs({
    options: { browser: { type: 'string', default: 'chromium' } },
})
assert.ok(['webkit', 'chromium'].includes(engine))
const shaders = {}
for (const effect of ['points/lenia', 'filter/wormhole']) {
    shaders[effect] = await readFile(new URL(`../effects/${effect}/wgsl/clear.wgsl`, import.meta.url), 'utf8')
}

async function drawClears(shaders) {
    const { WebGPUBackend } = await import('../src/runtime/backends/webgpu.js')
    const adapter = await navigator.gpu.requestAdapter()
    if (!adapter) throw new Error('WebGPU adapter unavailable')
    const device = await adapter.requestDevice()
    const backend = new WebGPUBackend(device, null)
    const errors = []
    device.addEventListener('uncapturederror', event => errors.push(event.error.message))
    device.lost.then(info => {
        if (info.reason !== 'destroyed') errors.push(info.message)
    })
    const results = {}
    try {
        backend.createTexture('target', { width: 1, height: 1, format: 'rgba8unorm' })
        const texture = backend.textures.get('target').handle
        for (const [effect, source] of Object.entries(shaders)) {
            device.pushErrorScope('validation')
            const program = await backend.compileRenderProgram(effect, source, { outputFormat: 'rgba8unorm' })
            // Load the existing color so a discarded draw cannot look like a successful clear.
            device.queue.writeTexture({ texture }, new Uint8Array([255, 0, 0, 255]), {}, [1, 1])
            const before = await backend.readPixels('target')
            backend.beginFrame()
            backend.executeRenderPass({ program: effect, outputs: { color: 'target' } }, program, {})
            backend.endFrame()
            const after = await backend.readPixels('target')
            const error = await device.popErrorScope()
            if (error) errors.push(`${effect}: ${error.message}`)
            results[effect] = { bindings: program.bindings.length, before: [...before.data], after: [...after.data] }
        }
        await device.queue.onSubmittedWorkDone()
        return { results, errors }
    } finally {
        backend.destroy()
        device.destroy()
    }
}

const root = fileURLToPath(new URL('../../', import.meta.url))
const effects = fileURLToPath(new URL('../effects', import.meta.url))
const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')
const baseUrl = await acquireServer(undefined, root, effects)
try {
    const browser = engine === 'webkit' ? await webkit.launch({ headless: true }) : await launchShaderTestBrowser()
    try {
        const page = await browser.newPage()
        const errors = []
        page.on('pageerror', error => errors.push(error.message))
        page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
        await page.goto(`${baseUrl}/shaders/tests/blank.html`)
        const report = await withPageDeadline(page, () => page.evaluate(drawClears, shaders))
        console.log(engine, browser.version(), JSON.stringify(report))
        assert.deepEqual([...errors, ...report.errors], [])
        for (const effect of Object.keys(shaders)) {
            assert.deepEqual(report.results[effect], {
                bindings: 0, before: [255, 0, 0, 255], after: [0, 0, 0, 0],
            }, effect)
        }
    } finally {
        await browser.close()
    }
} finally {
    releaseServer()
}
