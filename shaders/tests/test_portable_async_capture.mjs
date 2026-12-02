import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { before, after, test } from 'node:test'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { renderCatalogCase } from './portable-catalog-render.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const cases = JSON.parse(fs.readFileSync(path.join(root, 'shaders/tests/fixtures/portable/render-cases.json'), 'utf8')).cases
let browser, baseUrl, releaseServer
before(async () => {
    const harness = await import('../../vendor/shade-mcp/harness/index.js')
    releaseServer = harness.releaseServer
    baseUrl = await harness.acquireServer(0, root, path.join(root, 'shaders/effects'))
    browser = await launchShaderTestBrowser()
})
after(async () => {
    try { await browser?.close() }
    finally { if (releaseServer) await releaseServer() }
})

for (const backend of ['webgl2', 'webgpu']) test(`${backend}: a delayed overlay must finish before the catalog captures its first frame`, { timeout: 60000 }, async () => {
    const file = path.join(root, 'shaders/effects/filter/fibers/definition.js')
    const source = fs.readFileSync(file, 'utf8')
    const original = 'return capabilities.hooks.asyncInit.apply(this, args)'
    assert.ok(source.includes(original), 'the fixture must wrap the real overlay initializer')
    const delayed = source.replace('asyncInit(...args) {', 'async asyncInit(...args) {').replace(original,
        'await new Promise(resolve => setTimeout(resolve, 1000));\n        await capabilities.hooks.asyncInit.apply(this, args);\n        window.catalogOverlayCompleted = true')
    let completedBeforeClose = false
    const delayedBrowser = { async newPage(options) {
        const page = await browser.newPage(options)
        await page.route(`${baseUrl}/shaders/effects/filter/fibers/definition.js`, route => route.fulfill({ contentType: 'text/javascript', body: delayed }))
        const close = page.close.bind(page)
        page.close = async (...args) => {
            if (!page.isClosed()) completedBeforeClose = await page.evaluate(() => window.catalogOverlayCompleted === true)
            return close(...args)
        }
        return page
    } }
    const args = { baseUrl, repoRoot: root, mode: 'modules', backend, effectId: 'filter/fibers', renderCase: cases['filter/fibers'] }
    const control = await renderCatalogCase({ ...args, browser })
    const actual = await renderCatalogCase({ ...args, browser: delayedBrowser })
    assert.equal(completedBeforeClose, true, 'two identical fallback frames must not count as initialized output')
    assert.equal(actual.gpu, control.gpu)
    assert.deepEqual(actual.captures.map(frame => frame.sha256), control.captures.map(frame => frame.sha256),
        'asynchronous scheduling must not change the captured overlay')
})
