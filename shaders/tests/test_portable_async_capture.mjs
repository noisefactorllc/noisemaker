import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { before, after, test } from 'node:test'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { baselineExportShapes, generateWrapper, readDefinitionJson } from '../../scripts/lib/portable-catalog.mjs'
import { renderCatalogCase } from './portable-catalog-render.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const cases = JSON.parse(fs.readFileSync(path.join(root, 'shaders/tests/fixtures/portable/render-cases.json'), 'utf8')).cases
const providerDir = path.join(root, 'shaders/tests/fixtures/portable/providers/filter-fibers')
const providerRead = readDefinitionJson(providerDir, { catalog: true })
assert.deepEqual(providerRead.diagnostics, [])
const providerSource = generateWrapper({
    definition: { ...providerRead.definition, namespace: 'filter' },
    ...baselineExportShapes().shapes.get('filter/fibers'),
})
const providerGlsl = fs.readFileSync(path.join(providerDir, 'glsl/fibersBlend.glsl'), 'utf8')
const providerWgsl = fs.readFileSync(path.join(providerDir, 'wgsl/fibersBlend.wgsl'), 'utf8')
const manifestWithProvider = (() => {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'shaders/effects/manifest.json'), 'utf8'))
    manifest['filter/fibers'] = {
        ...manifest['filter/fibers'],
        glsl: { fibersBlend: 'combined' },
        wgsl: { fibersBlend: 1 },
    }
    return JSON.stringify(manifest)
})()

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

function routedBrowser(definitionBody, onBeforeClose) {
    return { async newPage(options) {
        const page = await browser.newPage(options)
        await page.route(`${baseUrl}/shaders/effects/manifest.json`, route => route.fulfill({ contentType: 'application/json', body: manifestWithProvider }))
        await page.route(`${baseUrl}/shaders/effects/filter/fibers/definition.js`, route => route.fulfill({ contentType: 'text/javascript', body: definitionBody }))
        await page.route(`${baseUrl}/shaders/effects/filter/fibers/glsl/fibersBlend.glsl`, route => route.fulfill({ contentType: 'text/plain', body: providerGlsl }))
        await page.route(`${baseUrl}/shaders/effects/filter/fibers/wgsl/fibersBlend.wgsl`, route => route.fulfill({ contentType: 'text/plain', body: providerWgsl }))
        if (onBeforeClose) {
            const close = page.close.bind(page)
            page.close = async (...args) => {
                if (!page.isClosed()) await onBeforeClose(page)
                return close(...args)
            }
        }
        return page
    } }
}

for (const backend of ['webgl2', 'webgpu']) test(`${backend}: a delayed overlay must finish before the catalog captures its first frame`, { timeout: 60000 }, async () => {
    const original = 'return capabilities.hooks.asyncInit.apply(this, args)'
    assert.ok(providerSource.includes(original), 'the fixture must wrap the real overlay initializer')
    const delayed = providerSource.replace('asyncInit(...args) {', 'async asyncInit(...args) {').replace(original,
        'await new Promise(resolve => setTimeout(resolve, 1000));\n        await capabilities.hooks.asyncInit.apply(this, args);\n        window.catalogOverlayCompleted = true')
    let completedBeforeClose = false
    const args = { baseUrl, repoRoot: root, mode: 'modules', backend, effectId: 'filter/fibers', renderCase: cases['filter/fibers'] }
    const control = await renderCatalogCase({ ...args, browser: routedBrowser(providerSource) })
    const actual = await renderCatalogCase({ ...args, browser: routedBrowser(delayed, async page => {
        completedBeforeClose = await page.evaluate(() => window.catalogOverlayCompleted === true)
    }) })
    assert.equal(completedBeforeClose, true, 'two identical fallback frames must not count as initialized output')
    assert.equal(actual.gpu, control.gpu)
    assert.deepEqual(actual.captures.map(frame => frame.sha256), control.captures.map(frame => frame.sha256),
        'asynchronous scheduling must not change the captured overlay')
})
