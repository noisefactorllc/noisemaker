import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const artifacts = process.env.PARTICLE_ACCEPTANCE_ARTIFACTS
if (artifacts) fs.mkdirSync(artifacts, { recursive: true })
const effectsDir = process.env.SHADE_EFFECTS_DIR
if (!effectsDir) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')
process.env.SHADE_PROJECT_ROOT = root
const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')
const baseUrl = await acquireServer(0, root, effectsDir)
const browser = await launchShaderTestBrowser()
const results = []
try {
    for (const [backend, tab] of [['webgl2', 'glsl'], ['webgpu', 'wgsl']]) {
        const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } })
        page.setDefaultTimeout(15000)
        const errors = []
        page.on('pageerror', e => errors.push(e.message))
        page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
        let distEffectsHits = 0
        await page.route('**/dist/effects/**', async route => {
            const rel = new URL(route.request().url()).pathname.slice('/dist/effects/'.length)
            distEffectsHits++
            await route.continue({ url: `${baseUrl}/effects/${rel}` })
        })
        await page.goto(`${baseUrl}/demo/shaders/?effect=points.heightGrid&backend=${tab}&bundles=1`)
        await page.waitForFunction(() => window.__noisemakerCanvasRenderer?.pipeline?.graph?.passes.some(p => p.effectFunc === 'heightGrid') &&
            document.querySelector('[data-param-key="viewMode"]'), null, { timeout: 60000 })
        const viewerSearch = await page.evaluate(() => location.search)
        assert.equal(new URLSearchParams(viewerSearch).get('bundles'), '1', `${backend} demo page sees bundles=1 in location.search`)
        assert.ok(distEffectsHits > 0, `${backend} /dist/effects/** interception exercised`)
        await page.locator('#pause-play-btn').click()
        await page.evaluate(async () => { __noisemakerSetPausedTime(0); __noisemakerCanvasRenderer.resize(256, 256); await __noisemakerCanvasRenderer.render(0) })
        const actualBackend = await page.evaluate(() => __noisemakerCanvasRenderer.pipeline.backend.getName().toLowerCase())
        assert.equal(actualBackend, backend, 'the actual requested backend must be active')
        const picker = page.locator('#effect-select')
        assert.equal(await picker.locator('[data-value="points/heightGrid"]').count(), 1)
        assert.equal(await picker.locator('[data-value="points/heightmap"]').count(), 0)
        const group = key => page.locator(`[data-param-key="${key}"]`).last()
        async function reveal(key) {
            const meta = await group(key).evaluate(el => ({
                step: el.closest('.shader-effect').dataset.stepIndex,
                category: el.closest('.category-group').dataset.category,
                folded: el.closest('.shader-effect').classList.contains('collapsed'),
                categoryFolded: el.closest('.category-group').classList.contains('collapsed')
            }))
            const panel = page.locator(`.shader-effect[data-step-index="${meta.step}"]`)
            if (meta.folded) await panel.locator('.effect-title').click()
            if (meta.categoryFolded) await panel.locator(`.category-tag-bar .hf-tag[data-category="${meta.category}"]`).click()
        }
        async function choose(key, label, expected) {
            await reveal(key)
            const control = group(key)
            await control.locator('.select-trigger').click()
            await control.getByRole('option', { name: label, exact: true }).click()
            await page.waitForFunction(({ key, expected }) => {
                const r = __noisemakerCanvasRenderer
                return r.pipeline.graph.passes.filter(p => ['pointsRender', 'pointsBillboardRender', 'pointsEmit'].includes(p.effectFunc))
                    .some(p => p.uniforms?.[key] === expected)
            }, { key, expected })
        }
        async function slider(key, value) {
            await reveal(key)
            const display = group(key).locator('.value-display')
            await display.fill(String(value))
            await display.press('Enter')
            await page.waitForFunction(({ key, value }) => {
                const r = __noisemakerCanvasRenderer
                return r.pipeline.graph.passes.some(p => ['pointsRender', 'pointsBillboardRender'].includes(p.effectFunc) &&
                    Math.abs(p.uniforms?.[key] - value) < 0.0001)
            }, { key, value })
        }
        // A vec3 parameter is a vector3d-picker: set its value and send the
        // input event a person's drag sends.
        async function vector(key, value) {
            await reveal(key)
            await group(key).locator('vector3d-picker').evaluate((picker, value) => {
                picker.value = { x: value[0], y: value[1], z: value[2] }
                picker.dispatchEvent(new Event('input', { bubbles: true }))
            }, value)
            await page.waitForFunction(({ key, value }) => {
                const r = __noisemakerCanvasRenderer
                return r.pipeline.graph.passes.some(p => ['pointsRender', 'pointsBillboardRender'].includes(p.effectFunc) &&
                    Array.isArray(p.uniforms?.[key]) && value.every((v, i) => Math.abs(p.uniforms[key][i] - v) < 0.0001))
            }, { key, value })
        }
        async function frame(name) {
            const raw = await page.evaluate(async () => {
                const r = __noisemakerCanvasRenderer
                await r.render(0)
                await r.pipeline.backend.device?.queue.onSubmittedWorkDone()
                if (r.pipeline.backend.gl && (r.pipeline.backend.gl.isContextLost() || r.pipeline.backend.gl.getError() !== 0)) throw new Error('WebGL error')
                const output = await r.pipeline.backend.readPixels(r.pipeline.surfaces.get('o0').read)
                return { width: output.width, height: output.height, data: Array.from(output.data) }
            })
            const output = new PNG({ width: raw.width, height: raw.height })
            output.data = Buffer.from(raw.data)
            const png = PNG.sync.write(output)
            if (artifacts) fs.writeFileSync(path.join(artifacts, `${backend}-ui-${name}.png`), png)
            console.log(`${backend} UI frame ${name}`)
            return PNG.sync.read(png).data
        }
        for (const renderer of ['pointsBillboardRender', 'pointsRender']) {
            if (renderer === 'pointsRender') {
                await picker.locator('.es-trigger').click()
                await picker.locator('[data-value="render/pointsRender"]').click()
                await page.waitForFunction(() => __noisemakerCanvasRenderer?.pipeline?.graph?.passes.some(p => p.effectFunc === 'pointsRender') &&
                    !__noisemakerCanvasRenderer.pipeline.graph.passes.some(p => p.effectFunc === 'pointsBillboardRender'), null, { timeout: 60000 })
                // The default pointsRender demo includes stateful physical(), so
                // use the public DSL editor to create a deterministic camera fixture.
                await page.locator('#pipeline-code-btn').click()
                const editor = page.locator('#dsl-editor').locator('textarea, [contenteditable="true"]').first()
                await editor.fill(`search synth, points, render
camera(pos: [0, 0, 2], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2)
perlin(seed: 17).write(o1)
solid(color: #ffffff).pointsEmit(stateSize: x64)
  .heightGrid(heightTex: read(o1), diffuseTex: read(o1), gridScale: 80, heightScale: 18)
  .pointsRender(viewMode: perspective, rotation: [31.512679, 0, 0], intensity: 0, inputIntensity: 0).write(o0)
render(o0)`)
                await page.locator('#dsl-run-btn').click()
                await page.waitForFunction(() => __noisemakerCanvasRenderer.pipeline.graph.passes.some(p => p.effectFunc === 'heightGrid') &&
                    !__noisemakerCanvasRenderer.pipeline.graph.passes.some(p => p.effectFunc === 'physical'))
                await page.evaluate(() => { __noisemakerSetPaused(true); __noisemakerSetPausedTime(0); __noisemakerCanvasRenderer.resize(256, 256) })
            }
            await choose('stateSize', 'x64', 64)
            await slider('intensity', 0); await slider('inputIntensity', 0)
            if (renderer === 'pointsBillboardRender') await slider('aperture', 0)
            await choose('viewMode', 'perspective', 2)
            const initial = await frame(`${renderer}-perspective`)
            if (artifacts) await page.screenshot({ path: path.join(artifacts, `${backend}-${renderer}-actual-demo.png`) })
            assert.ok(initial.some((v, i) => i % 4 < 3 && v > 0), 'demo fixture must be visible')
            for (const [name, key, value] of [['rotation-x', 'rotation', [51.566202, 0, 0]], ['rotation-y', 'rotation', [31.512679, 28.647890, 0]],
                ['rotation-z', 'rotation', [31.512679, 0, 22.918312]], ['translation-x', 'translation', [0.2, 0, 0]],
                ['translation-y', 'translation', [0, 0.1, 0]], ['translation-z', 'translation', [0, 0, -0.5]], ['zoom', 'zoom', 1.4]]) {
                const before = await frame(`${renderer}-${name}-before`)
                const old = await page.evaluate(key => {
                    const value = __noisemakerCanvasRenderer.pipeline.graph.passes.find(p => ['pointsRender', 'pointsBillboardRender'].includes(p.effectFunc)).uniforms[key]
                    return Array.isArray(value) ? [...value] : value
                }, key)
                if (Array.isArray(value)) await vector(key, value)
                else await slider(key, value)
                const after = await frame(`${renderer}-${name}`)
                assert.ok(!after.equals(before), `${backend} ${renderer}: actual ${name} control must change pixels`)
                if (Array.isArray(old)) await vector(key, old)
                else await slider(key, old)
                assert.ok((await frame(`${renderer}-${name}-restored`)).equals(before), `${name}: restored control must restore pixels`)
            }
            for (let cycle = 0; cycle < 2; cycle++) {
                await choose('viewMode', 'flat', 0); await frame(`${renderer}-flat-${cycle}`)
                await choose('viewMode', 'ortho', 1); await frame(`${renderer}-ortho-${cycle}`)
                await choose('viewMode', 'perspective', 2)
                assert.ok((await frame(`${renderer}-perspective-${cycle}`)).equals(initial), 'returning to perspective must restore demo pixels')
            }
            if (renderer === 'pointsBillboardRender') {
                await choose('blendMode', 'alpha', 1); await frame('billboard-alpha')
                await choose('blendMode', 'additive', 0)
                assert.ok((await frame('billboard-additive-restored')).equals(initial), 'additive return pixels')
                await slider('aperture', 12); await slider('focalDistance', 5)
                assert.ok(!(await frame('billboard-focus')).equals(initial), 'focus changes pixels')
                await slider('aperture', 0)
                assert.ok((await frame('billboard-focus-off')).equals(initial), 'focus off restores pixels')
            }
        }
        assert.deepEqual(errors, [], `${backend}: actual demo controls must produce no console/page errors`)
        results.push({ backend, status: 'pass', interface: 'actual dropdown clicks and editable slider inputs' })
        console.log(`PASS ${backend}: actual demo camera/view/blend/focus controls and heightGrid picker name`)
        await page.close()
    }
} finally {
    if (artifacts) fs.writeFileSync(path.join(artifacts, 'ui-results.json'), JSON.stringify(results, null, 2))
    await browser.close(); await releaseServer()
}
