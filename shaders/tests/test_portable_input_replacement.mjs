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

function inputs(effectId) {
    if (effectId === 'synth/media') {
        return { key: 'imageInputs', first: { effect: effectId, uniform: 'imageTex', path: 'shaders/tests/fixtures/wide-gamut/display-p3-photo.png' },
            second: { effect: effectId, uniform: 'imageTex', path: 'shaders/tests/fixtures/spawnpoint/spawnpoint-webgpu-3600f.png' } }
    }
    if (effectId === 'render/meshRender') {
        return { key: 'meshInputs', first: { mesh: 'mesh0', path: 'share/meshes/cube.obj' },
            second: { mesh: 'mesh0', path: 'share/meshes/cone.obj' } }
    }
    const first = structuredClone(cases[effectId].textureInputs[0])
    const second = { ...first, data: first.data.map((value, index) => index % 4 === 3 ? 255 - value : value) }
    return { key: 'textureInputs', first, second }
}

for (const backend of ['webgl2', 'webgpu']) for (const effectId of ['synth/media', 'filter/text', 'render/meshRender']) {
    test(`${backend}: ${effectId} replaces and restores its real input without stale pixels`, { timeout: 120000 }, async () => {
        const { key, first, second } = inputs(effectId)
        const baseline = { ...structuredClone(cases[effectId]), textureInputs: [], meshInputs: [], imageInputs: [],
            [key]: [{ ...first, afterFrame: 0 }] }
        const replacement = { ...structuredClone(baseline), [key]: [
            { ...first, afterFrame: 0 }, { ...second, afterFrame: 2 }, { ...first, afterFrame: 12 },
        ] }
        const results = []
        for (const mode of ['native', 'modules']) {
            const original = await renderCatalogCase({ browser, baseUrl, repoRoot: root, mode, backend, effectId, renderCase: baseline })
            const changed = await renderCatalogCase({ browser, baseUrl, repoRoot: root, mode, backend, effectId, renderCase: replacement })
            assert.equal(changed.gpu, original.gpu)
            assert.deepEqual(changed.frames, [0, 1, 2, 12])
            for (const index of [0, 1, 3]) assert.equal(changed.captures[index].sha256, original.captures[index].sha256,
                `${mode}: the original input must be present before replacement and after restoration`)
            assert.notEqual(changed.captures[2].sha256, original.captures[2].sha256, `${mode}: the replacement must affect actual presented pixels`)
            results.push(changed)
        }
        assert.deepEqual(results[0].captures.map(frame => frame.sha256), results[1].captures.map(frame => frame.sha256),
            'Native and generated loading must preserve each input transition')
    })
}
