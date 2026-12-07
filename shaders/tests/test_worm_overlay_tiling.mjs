#!/usr/bin/env node
// filter/strayHair, filter/fibers and filter/scratches blend a worm overlay
// traced from full-image coordinates. Four 64x64 tiles with no overlap must
// be byte-identical to one 128x128 pass, on WebGL2 and WebGPU.
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright'
import { PNG } from 'pngjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const effectsDir = path.join(repoRoot, 'shaders/effects')
process.env.SHADE_EFFECTS_DIR = effectsDir
process.env.SHADE_PROJECT_ROOT = repoRoot

const { acquireServer, releaseServer } = await import(pathToFileURL(path.join(repoRoot, 'vendor/shade-mcp/harness/index.js')).href)
const baseUrl = await acquireServer(undefined, repoRoot, effectsDir)
const browser = await chromium.launch({
    headless: true,
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan',
        process.platform === 'darwin' ? '--use-angle=metal' : '--use-angle=vulkan'],
})

const FULL = 128
const TILE = 64
const EFFECTS = ['strayHair', 'fibers', 'scratches']
const LOAD = ['synth/testPattern', 'filter/strayHair', 'filter/fibers', 'filter/scratches']

const dslFor = name => `search synth, filter\n\ntestPattern(pattern: uvMap)\n  .${name}()\n  .write(o0)\n\nrender(o0)`

async function install(preferWebGPU, width, height) {
    const page = await browser.newPage({ viewport: { width, height } })
    if (preferWebGPU) await page.goto(`${baseUrl}/shaders/effects/manifest.json`, { waitUntil: 'load' })
    const errors = []
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
    page.on('pageerror', e => errors.push(e.message))
    await page.setContent(`<!doctype html><canvas id=c width=${width} height=${height}></canvas><script type=module>
import { CanvasRenderer } from '${baseUrl}/shaders/src/index.js';
const r = new CanvasRenderer({canvas:document.getElementById('c'),width:${width},height:${height},basePath:'${baseUrl}/shaders',preferWebGPU:${preferWebGPU}});
await r.loadManifest(); await r.loadEffects(${JSON.stringify(LOAD)});
window.setup = async (d) => { await r.compile(d); await r.pipeline.whenAsyncInitsSettled(); return r.pipeline.backend.getName(); };
window.renderRegion = async (d, region) => {
  if (region) r.setTileRegion(region); else r.clearTileRegion();
  await r.render(0);
  const q = r.pipeline?.backend?.device?.queue; if (q?.onSubmittedWorkDone) await q.onSubmittedWorkDone();
  return document.getElementById('c').toDataURL('image/png');
};
</script>`, { waitUntil: 'load' })
    await page.waitForFunction(() => typeof window.setup === 'function')
    return { page, errors }
}

const readPng = dataUrl => PNG.sync.read(Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64'))

// A tile at bottom-origin offset (ox,oy) is this top-left crop of the frame.
function cropTopLeft(src, ox, oy, w, h) {
    const out = new PNG({ width: w, height: h })
    PNG.bitblt(src, out, ox, src.height - oy - h, w, h, 0, 0)
    return out
}

function changedBytes(a, b) {
    let count = 0
    for (let i = 0; i < a.data.length; i++) if (a.data[i] !== b.data[i]) count++
    return count
}

const failures = []
try {
    for (const [preferWebGPU, label] of [[false, 'WebGL2'], [true, 'WebGPU']]) {
        for (const name of EFFECTS) {
            const dsl = dslFor(name)
            const full = await install(preferWebGPU, FULL, FULL)
            let fullImg
            try {
                assert.equal(await full.page.evaluate(d => window.setup(d), dsl), label)
                fullImg = readPng(await full.page.evaluate(d => window.renderRegion(d, null), dsl))
                assert.deepEqual(full.errors, [], `${label}/${name}: full render errors`)
            } finally { await full.page.close() }

            const tile = await install(preferWebGPU, TILE, TILE)
            try {
                assert.equal(await tile.page.evaluate(d => window.setup(d), dsl), label)
                let changed = 0
                for (const [ox, oy] of [[0, 0], [64, 0], [0, 64], [64, 64]]) {
                    const img = readPng(await tile.page.evaluate(({ d, o, full }) => window.renderRegion(d, {
                        offset: o, fullResolution: full, renderScale: 1,
                    }), { d: dsl, o: [ox, oy], full: [FULL, FULL] }))
                    changed += changedBytes(img, cropTopLeft(fullImg, ox, oy, TILE, TILE))
                }
                assert.deepEqual(tile.errors, [], `${label}/${name}: tile render errors`)
                console.log(`${changed === 0 ? 'PASS' : 'FAIL'} ${label.padEnd(7)} ${name.padEnd(10)} changedBytes=${changed}`)
                if (changed !== 0) failures.push(`${label}/${name}=${changed}`)
            } finally { await tile.page.close() }
        }
    }
    assert.deepEqual(failures, [], `tiled and one-pass outputs differ: ${failures.join(', ')}`)
    console.log('\nWorm-overlay tiling OK: 6 effect/backend checks passed')
} finally {
    await browser.close()
    await releaseServer()
}
