#!/usr/bin/env node
// filter/strayHair, filter/fibers and filter/scratches render entirely in GPU
// shaders from full-image coordinates with zero Canvas2D/texture uploads.
// Verifies on WebGL2 and WebGPU:
//   1. Four 64x64 tiles with no overlap are byte-identical to one 128x128 pass.
//   2. Zero Canvas2D getContext('2d') or updateTextureFromSource() calls occur.
//   3. Time seek (t = 0, 3.7, 12.3) is byte-identical to a straight render.
//   4. Cubemap export (6 faces) is byte-identical to straight per-face renders.
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright'
import { PNG } from 'pngjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const effectsDir = process.env.SHADE_EFFECTS_DIR
if (!effectsDir) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')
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
const CUBE_SIZE = 64
const EFFECTS = ['strayHair', 'fibers', 'scratches']
const LOAD = ['synth/testPattern', 'synth3d/noise3d', 'render/renderCubemapSurface', 'filter/strayHair', 'filter/fibers', 'filter/scratches']

const dslFor = name => `search synth, filter\n\ntestPattern(pattern: uvMap)\n  .${name}()\n  .write(o0)\n\nrender(o0)`
const cubemapDslFor = name => `search synth3d, render, filter\n\nnoise3d(volumeSize: x32)\n  .renderCubemapSurface()\n  .${name}()\n  .write(o0)\n\nrender(o0)`

async function install(preferWebGPU, width, height) {
    const page = await browser.newPage({ viewport: { width, height } })
    if (preferWebGPU) await page.goto(`${baseUrl}/effects/manifest.json`, { waitUntil: 'load' })
    const errors = []
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
    page.on('pageerror', e => errors.push(e.message))
    await page.setContent(`<!doctype html><canvas id=c width=${width} height=${height}></canvas><script type=module>
import { CanvasRenderer } from '${baseUrl}/shaders/src/index.js';
import { CUBE_FACE_BASES } from '${baseUrl}/shaders/src/renderer/cubeCamera.js';

let canvas2dCalls = 0;
let textureUploads = 0;
const origGetContext = HTMLCanvasElement.prototype.getContext;
HTMLCanvasElement.prototype.getContext = function(type, ...args) {
    if (type === '2d') canvas2dCalls++;
    return origGetContext.call(this, type, ...args);
};

const r = new CanvasRenderer({canvas:document.getElementById('c'),width:${width},height:${height},basePath:'${baseUrl}',useBundles:true,bundlePath:'${baseUrl}/effects',preferWebGPU:${preferWebGPU}});
await r.loadManifest(); await r.loadEffects(${JSON.stringify(LOAD)});
window.setup = async (d) => {
    canvas2dCalls = 0;
    textureUploads = 0;
    await r.compile(d);
    r.stop();
    const backend = r.pipeline.backend;
    if (!backend.__wrappedUpload) {
        const origUpload = backend.updateTextureFromSource.bind(backend);
        backend.updateTextureFromSource = (...args) => { textureUploads++; return origUpload(...args); };
        backend.__wrappedUpload = true;
    }
    if (r.pipeline?.whenAsyncInitsSettled) await r.pipeline.whenAsyncInitsSettled();
    return backend.getName();
};
window.counts = () => ({ canvas2dCalls, textureUploads });
window.renderRegion = async (d, region, time = 0) => {
    if (region) r.setTileRegion(region); else r.clearTileRegion();
    await r.render(time);
    const q = r.pipeline?.backend?.device?.queue; if (q?.onSubmittedWorkDone) await q.onSubmittedWorkDone();
    return document.getElementById('c').toDataURL('image/png');
};
window.checkCubemap = async (d, size) => {
    await r.compile(d);
    r.stop();
    const faces = (await r.renderCubemap({ size, outputSurface: 'o0', time: 0 })).map(f => Array.from(f.data));
    // Straight per-face render at the exact same resolution and cubeBasis
    r.resize(size, size);
    const diffs = [];
    for (let face = 0; face < 6; face++) {
        r.pipeline.setUniform('cubeBasis', CUBE_FACE_BASES[face]);
        await r.render(0);
        const q = r.pipeline?.backend?.device?.queue; if (q?.onSubmittedWorkDone) await q.onSubmittedWorkDone();
        const surf = r.pipeline.surfaces.get('o0');
        const straight = await r.pipeline.backend.readPixels(surf.read);
        let changed = 0;
        for (let i = 0; i < faces[face].length; i++) {
            if (faces[face][i] !== straight.data[i]) changed++;
        }
        diffs.push(changed);
    }
    return { diffs, canvas2dCalls, textureUploads };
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
                fullImg = readPng(await full.page.evaluate(d => window.renderRegion(d, null, 0), dsl))

                // Time seek equivalence: t = 3.7 and t = 12.3 match straight render at t = 0
                for (const t of [3.7, 12.3]) {
                    const seekImg = readPng(await full.page.evaluate(({ d, t }) => window.renderRegion(d, null, t), { d: dsl, t }))
                    const seekChanged = changedBytes(seekImg, fullImg)
                    if (seekChanged !== 0) failures.push(`${label}/${name}:timeSeek(${t})=${seekChanged}`)
                }

                // Zero Canvas2D or CPU texture uploads
                const counts = await full.page.evaluate(() => window.counts())
                assert.deepEqual(counts, { canvas2dCalls: 0, textureUploads: 0 }, `${label}/${name}: unexpected CPU overlay activity`)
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
                const counts = await tile.page.evaluate(() => window.counts())
                assert.deepEqual(counts, { canvas2dCalls: 0, textureUploads: 0 }, `${label}/${name}: unexpected CPU overlay activity during tiling`)
                assert.deepEqual(tile.errors, [], `${label}/${name}: tile render errors`)
                console.log(`${changed === 0 ? 'PASS' : 'FAIL'} ${label.padEnd(7)} ${name.padEnd(10)} tileChangedBytes=${changed}`)
                if (changed !== 0) failures.push(`${label}/${name}:tile=${changed}`)
            } finally { await tile.page.close() }

            // Cubemap export equivalence: all 6 faces match straight per-face renders
            const cube = await install(preferWebGPU, CUBE_SIZE, CUBE_SIZE)
            try {
                assert.equal(await cube.page.evaluate(d => window.setup(d), cubemapDslFor(name)), label)
                const res = await cube.page.evaluate(({ d, size }) => window.checkCubemap(d, size), { d: cubemapDslFor(name), size: CUBE_SIZE })
                assert.equal(res.canvas2dCalls, 0, `${label}/${name}: cubemap called Canvas2D`)
                assert.equal(res.textureUploads, 0, `${label}/${name}: cubemap uploaded CPU texture`)
                assert.deepEqual(cube.errors, [], `${label}/${name}: cubemap errors`)
                const cubeChanged = res.diffs.reduce((a, b) => a + b, 0)
                console.log(`${cubeChanged === 0 ? 'PASS' : 'FAIL'} ${label.padEnd(7)} ${name.padEnd(10)} cubemapChangedBytes=${cubeChanged}`)
                if (cubeChanged !== 0) failures.push(`${label}/${name}:cubemap=${cubeChanged}`)
            } finally { await cube.page.close() }
        }
    }
    assert.deepEqual(failures, [], `tiled, time-seek, or cubemap outputs differ: ${failures.join(', ')}`)
    console.log('\nGPU overlay tiling, time-seek, cubemap, and zero-CPU-upload checks OK: 6 effect/backend pairs passed')
} finally {
    await browser.close()
    await releaseServer()
}
