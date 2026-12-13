#!/usr/bin/env node
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createAgreementPage } from '../../scripts/lib/agreement-browser.mjs'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { compareFrames } from './agreement-cases.mjs'

const args = process.argv.slice(2)
assert.ok(args.length === 0 || (args.length === 2 && args[0] === '--backend' && ['webgl2', 'webgpu'].includes(args[1])),
    'usage: test_starter_mid_chain_render.mjs [--backend webgl2|webgpu]')
const backends = args.length ? [args[1]] : ['webgl2', 'webgpu']

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
process.env.SHADE_PROJECT_ROOT = root
process.env.SHADE_EFFECTS_DIR = path.join(root, 'shaders/effects')
const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')

const gradient = 'gradient(seed: 1)'
const sources = `noise(seed: 2).write(o2)
perlin(seed: 3).write(o3)
gradient(seed: 4).write(o4)`

async function checkStarters(view, backend) {
    // Compare the inline result with a separate chain that passes the image
    // by name. With every surface authored, the upstream image is discarded.
    async function check(id, upstream, inline, explicit, setup = '', control = false) {
        const program = chain => `search synth, mixer, filter\n${setup}\n${chain}.write(o0)\nrender(o0)`
        const render = async chain => (await view.render(program(chain), id)).frame
        const actual = await render(`${upstream}.${inline}`)
        const expected = await render(explicit ? `${upstream}.write(o1)\n${explicit}` : inline)
        const label = `${backend} ${upstream}.${inline}`
        const { maxDifference, pixelCount } = compareFrames(actual, expected)
        assert.equal(maxDifference, 0, `${label} differs from its explicit form`)
        console.log(`${label} matched all ${pixelCount} pixels`)
        if (control) {
            const unbound = await render(inline)
            const { differingPixels } = compareFrames(actual, unbound)
            assert.ok(differingPixels > 0, `${label} must visibly use the upstream image`)
            console.log(`${label} changed ${differingPixels} pixels from the unbound control`)
        }
    }

    for (const upstream of [gradient, `${gradient}.blur()`]) {
        const control = upstream === gradient
        await check('synth/noise', upstream, 'noise(seed: 2)')
        await check('synth/subdivide', upstream, 'subdivide(inputMix: 100)',
            'subdivide(inputMix: 100, colorTex: read(o1))', '', control)
        await check('mixer/mashup', upstream, 'mashup()', 'mashup(baseTex: read(o1))', '', control)
        await check('mixer/channelCombine', upstream, 'channelCombine()', 'channelCombine(rTex: read(o1))', '', control)
    }
    await check('synth/subdivide', gradient, 'subdivide(inputMix: 100, colorTex: read(o2))', null, sources)
    await check('mixer/mashup', gradient, 'mashup(baseTex: read(o2))',
        'mashup(baseTex: read(o2), layer0Tex: read(o1))', sources)
    await check('mixer/channelCombine', gradient, 'channelCombine(rTex: read(o2))',
        'channelCombine(rTex: read(o2), gTex: read(o1))', sources, true)
    await check('mixer/channelCombine', gradient,
        'channelCombine(rTex: read(o2), gTex: read(o3), bTex: read(o4))', null, sources)
}

let browser
try {
    const baseUrl = await acquireServer(0, root, process.env.SHADE_EFFECTS_DIR)
    browser = await launchShaderTestBrowser()
    for (const backend of backends) {
        const view = await createAgreementPage(browser, baseUrl, backend)
        try {
            await checkStarters(view, backend)
        } finally {
            await view.close()
        }
    }
} finally {
    await browser?.close()
    await releaseServer()
}
