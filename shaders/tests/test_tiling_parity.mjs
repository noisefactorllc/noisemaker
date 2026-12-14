#!/usr/bin/env node
// Tile-parity gate: every effect whose GLSL is tile-aware must render a tiled
// region (offset != 0, fullResolution = full image) whose interior matches the
// same region cropped from a full-frame render -- on BOTH backends. A WGSL port
// that seeds its procedural pattern from raw pos.xy instead of pos.xy+tileOffset
// shifts the entire pattern, so the interior comparison fails decisively.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright'
import { PNG } from 'pngjs'
import { readDefinitionJson } from '../../scripts/lib/portable-catalog.mjs'

// An interrupted run must not leave the browser process tree behind:
// Playwright's own SIGTERM handler closes its browsers but never exits, and
// its SIGINT handler races this test's teardown. These close what this test
// owns and then exit. The 'exit' listener is the last-resort fallback for the
// process.exit() paths below, where only synchronous work still runs.
let activeBrowser = null
let shuttingDown = false

async function shutdownAndExit(code) {
    if (shuttingDown) return
    shuttingDown = true
    const browser = activeBrowser
    activeBrowser = null
    try {
        await browser?.close()
    } catch {
        // Already closed.
    }
    try {
        releaseServer()
    } catch {
        // Server already released.
    }
    process.exit(code)
}

process.on('SIGINT', () => { shutdownAndExit(130) })
process.on('SIGTERM', () => { shutdownAndExit(143) })
process.on('exit', () => {
    try { activeBrowser?.close() } catch { /* already closed */ }
    try { releaseServer() } catch { /* already released */ }
})

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '../..')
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
activeBrowser = browser

const FULL = 128
const TILE = 64
const OFFSET = [32, 32]
const MARGIN = 18   // ignore the neighbor-sampling border; a correct interior must match
const TOL = 2       // per-channel LSB tolerance for a correct tile interior

// Effect DSL fragments chosen so each effect's tile-aware procedural pattern is
// active (strong enough that a per-tile restart would be visible).
const EFFECTS = [
    'scatter(mode: clumped, radius: 12)',
    'relief()',
    'spinBlur(amount: 60)',
    'craquelure()',
    'extrude()',
    'hatch()',
    'lensFlare()',
    'oilPaint()',
    'patchwork()',
    'pondRipples(amount: 60)',
    'stamp()',
    'stipple(mode: mezzoStrokes)',
    'strokes()',
    'watercolor()',
    'emboss()',
]

const dslFor = call => `search synth, filter

testPattern(pattern: uvMap)
  .${call}
  .write(o0)

render(o0)`

const REMAP_DSL = `search synth

testPattern(pattern: uvMap).write(o1)
remap(zoneCount: 1, zone0_count: 4,
  zone0_v0: [0.08, 0.12, 0.85, 0.12], zone0_v1: [0.85, 0.72, 0.08, 0.72],
  zone0_alpha: 1, zone0_tex: read(o1), smoothEdge: 0,
  bgColor: #102030, bgAlpha: 1).write(o0)
render(o0)`

const TEXT_DSL = `search synth, filter

testPattern(pattern: uvMap)
  .text(matteOpacity: 0)
  .write(o0)

render(o0)`

async function install(preferWebGPU, width, height) {
    const page = await browser.newPage({ viewport: { width, height } })
    if (preferWebGPU) await page.goto(`${baseUrl}/shaders/effects/manifest.json`, { waitUntil: 'load' })
    const errors = []
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
    page.on('pageerror', e => errors.push(e.message))
    await page.setContent(`<!doctype html>
<canvas id="canvas" width="${width}" height="${height}"></canvas>
<script type="module">
import { CanvasRenderer, computeClampedTileLayout, computeProgramOverlap } from '${baseUrl}/shaders/src/index.js';
const r = new CanvasRenderer({canvas:document.getElementById('canvas'),width:${width},height:${height},basePath:'${baseUrl}/shaders',preferWebGPU:${preferWebGPU}});
await r.loadManifest();
await r.loadEffects(['synth/testPattern','synth/noise','filter/blur','mixer/blendMode','filter/scatter','filter/relief','filter/spinBlur','filter/craquelure','filter/extrude','filter/hatch','filter/lensFlare','filter/oilPaint','filter/patchwork','filter/pondRipples','filter/stamp','filter/stipple','filter/strokes','filter/watercolor','filter/emboss','filter/text','synth/remap']);
window.computeProgramOverlap=(dsl,opts)=>computeProgramOverlap(dsl,opts);
window.computeClampedTileLayout=computeClampedTileLayout;
window.renderDsl=async(dsl,region,shaderOverrides)=>{await r.compile(dsl,shaderOverrides?{shaderOverrides}:undefined);if(region)r.setTileRegion(region);else r.clearTileRegion();await r.render(0);await r.render(0);const q=r.pipeline?.backend?.device?.queue;if(q?.onSubmittedWorkDone)await q.onSubmittedWorkDone();return r.pipeline.backend.getName();};
window.renderTextDsl=async(dsl,region)=>{
  await r.compile(dsl);
  const pass=r.pipeline?.graph?.passes?.find(p=>p.effectFunc==='text');
  if(!pass)throw new Error('text pass missing');
  const texId=pass.inputs?.textTex;
  if(!/^textTex_step_\\d+$/.test(texId))throw new Error('invalid text texture id: '+texId);
  if(region)r.setTileRegion(region);else r.clearTileRegion();
  await r.render(0);
  const source=document.createElement('canvas');source.width=${FULL};source.height=${FULL};
  const ctx=source.getContext('2d');
  ctx.fillStyle='#ff0000';ctx.fillRect(0,0,${FULL / 4},source.height);
  ctx.fillStyle='#00ff00';ctx.fillRect(${FULL / 4},0,${FULL / 2},source.height);
  ctx.fillStyle='#0000ff';ctx.fillRect(${FULL * 3 / 4},0,${FULL / 4},source.height);
  const upload=r.updateTextureFromSource(texId,source,{flipY:true});
  if(upload?.width!==source.width||upload?.height!==source.height)throw new Error('text texture upload failed');
  await r.render(0);await r.render(0);
  const q=r.pipeline?.backend?.device?.queue;if(q?.onSubmittedWorkDone)await q.onSubmittedWorkDone();
  return {backend:r.pipeline.backend.getName(),upload,texId};
};
</script>`, { waitUntil: 'load' })
    await page.waitForFunction(() => typeof window.renderDsl === 'function')
    return { page, errors }
}

async function capture(page) {
    const url = await page.locator('canvas').evaluate(c => c.toDataURL('image/png'))
    return PNG.sync.read(Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'))
}

// Canvas/GL present with a bottom-left origin, so a tile at pixel offset (ox,oy)
// corresponds to this crop of the full-frame image.
function cropFromBottomLeft(src, [ox, oy], w, h) {
    const out = new PNG({ width: w, height: h })
    PNG.bitblt(src, out, ox, src.height - oy - h, w, h, 0, 0)
    return out
}

function interiorMaxDiff(tile, cropped, margin) {
    let max = 0, worst = null
    for (let y = margin; y < tile.height - margin; y++) {
        for (let x = margin; x < tile.width - margin; x++) {
            for (let c = 0; c < 3; c++) {
                const i = (y * tile.width + x) * 4 + c
                const d = Math.abs(tile.data[i] - cropped.data[i])
                if (d > max) { max = d; worst = [x, y, c] }
            }
        }
    }
    return { max, worst }
}

function backendParity(a, b, tolerance = 1) {
    assert.equal(a.width, b.width)
    assert.equal(a.height, b.height)
    let mismatch = 0
    let max = 0
    let total = 0
    const channels = a.width * a.height * 3
    for (let i = 0; i < a.data.length; i += 4) {
        for (let c = 0; c < 3; c++) {
            const d = Math.abs(a.data[i + c] - b.data[i + c])
            max = Math.max(max, d)
            total += d
            if (d > tolerance) mismatch++
        }
    }
    return { max, mean: total / channels, mismatchPercent: mismatch / channels * 100 }
}

const results = []
const fullFrames = new Map()
try {
    for (const [preferWebGPU, label] of [[false, 'WebGL2'], [true, 'WebGPU']]) {
        for (const call of EFFECTS) {
            const name = call.split('(')[0]
            try {
                const full = await install(preferWebGPU, FULL, FULL)
                const backend = await full.page.evaluate(d => window.renderDsl(d), dslFor(call))
                assert.equal(backend, label, `${name}: expected ${label}, got ${backend}`)
                const fullImg = await capture(full.page)
                fullFrames.set(`${label}/${name}`, fullImg)
                await full.page.close()

                const tile = await install(preferWebGPU, TILE, TILE)
                await tile.page.evaluate(({ d, region }) => window.renderDsl(d, region),
                    { d: dslFor(call), region: { offset: OFFSET, fullResolution: [FULL, FULL] } })
                const tileImg = await capture(tile.page)
                await tile.page.close()

                const { max, worst } = interiorMaxDiff(tileImg, cropFromBottomLeft(fullImg, OFFSET, TILE, TILE), MARGIN)
                const ok = max <= TOL
                results.push({ name, label, max, ok })
                console.log(`${ok ? 'PASS' : 'FAIL'} ${label.padEnd(7)} ${name.padEnd(12)} interior maxDiff=${max}${worst ? ` @${worst}` : ''}`)
            } catch (err) {
                results.push({ name, label, max: -1, ok: false })
                console.log(`ERR  ${label.padEnd(7)} ${name.padEnd(12)} ${String(err.message || err).slice(0, 90).replace(/\s+/g, ' ')}`)
            }
        }

        // Active polygon routing must sample the current tile's source slice.
        // A default Remap has no zones and cannot expose a sampling seam.
        try {
            const offset = [15, 27]
            const full = await install(preferWebGPU, FULL, FULL)
            assert.equal(await full.page.evaluate(d => window.renderDsl(d), REMAP_DSL), label)
            const fullImg = await capture(full.page)
            assert.deepEqual(full.errors, [], `${label}: full Remap browser errors`)
            await full.page.close()
            const tile = await install(preferWebGPU, TILE, TILE)
            assert.equal(await tile.page.evaluate(({ d, region }) => window.renderDsl(d, region),
                { d: REMAP_DSL, region: { offset, fullResolution: [FULL, FULL] } }), label)
            const tileImg = await capture(tile.page)
            assert.deepEqual(tile.errors, [], `${label}: tile Remap browser errors`)
            await tile.page.close()
            const colors = new Set()
            for (let i = 0; i < tileImg.data.length; i += 4) colors.add(tileImg.data.readUInt32BE(i))
            assert.ok(colors.size > 100, `${label}: active Remap must contain a patterned source`)
            const { max, worst } = interiorMaxDiff(tileImg, cropFromBottomLeft(fullImg, offset, TILE, TILE), 0)
            const ok = max === 0
            results.push({ name: 'remap', label, max, ok })
            console.log(`${ok ? 'PASS' : 'FAIL'} ${label.padEnd(7)} ${'remap'.padEnd(12)} active zone maxDiff=${max}${worst ? ` @${worst}` : ''}`)
        } catch (err) {
            results.push({ name: 'remap', label, max: -1, ok: false })
            console.log(`ERR  ${label.padEnd(7)} ${'remap'.padEnd(12)} ${String(err.message || err).slice(0, 90).replace(/\s+/g, ' ')}`)
        }

        // The regression fixed here is WGSL-specific; the GLSL shader path is
        // unchanged. Prove WebGPU binding and nonzero-offset sampling directly.
        if (!preferWebGPU) continue
        try {
            const full = await install(preferWebGPU, FULL, FULL)
            const fullRender = await full.page.evaluate(d => window.renderTextDsl(d), TEXT_DSL)
            assert.equal(fullRender.backend, label, `text: expected ${label}, got ${fullRender.backend}`)
            assert.deepEqual(fullRender.upload, { width: FULL, height: FULL }, `${label}: full text upload`)
            assert.match(fullRender.texId, /^textTex_step_\d+$/)
            const fullImg = await capture(full.page)
            assert.deepEqual(full.errors, [], `${label}: full text render browser errors`)
            await full.page.close()

            const tile = await install(preferWebGPU, TILE, TILE)
            const tileRender = await tile.page.evaluate(({ d, region }) => window.renderTextDsl(d, region),
                { d: TEXT_DSL, region: { offset: OFFSET, fullResolution: [FULL, FULL] } })
            assert.equal(tileRender.backend, label, `text tile: expected ${label}, got ${tileRender.backend}`)
            assert.deepEqual(tileRender.upload, { width: FULL, height: FULL }, `${label}: tile text upload`)
            const tileImg = await capture(tile.page)
            assert.deepEqual(tile.errors, [], `${label}: tile text render browser errors`)
            await tile.page.close()

            const center = (Math.floor(TILE / 2) * TILE + Math.floor(TILE / 2)) * 4
            const centerPixel = [...tileImg.data.subarray(center, center + 4)]
            assert.ok(centerPixel[0] <= 2 && centerPixel[1] >= 180 && centerPixel[2] <= 2 && centerPixel[3] === 255,
                `${label}: text output must contain the known green external-texture pixel, got ${centerPixel}`)
            const { max, worst } = interiorMaxDiff(tileImg, cropFromBottomLeft(fullImg, OFFSET, TILE, TILE), 0)
            const ok = max <= TOL
            results.push({ name: 'text', label, max, ok })
            console.log(`${ok ? 'PASS' : 'FAIL'} ${label.padEnd(7)} ${'text'.padEnd(12)} external texture maxDiff=${max}${worst ? ` @${worst}` : ''}`)
        } catch (err) {
            results.push({ name: 'text', label, max: -1, ok: false })
            console.log(`ERR  ${label.padEnd(7)} ${'text'.padEnd(12)} ${String(err.message || err).slice(0, 90).replace(/\s+/g, ' ')}`)
        }
    }

    // Declaration-derived overlap, accumulated chain/branch radii, and clamped
    // full-image stitch equality across tile joins and outer edges on both backends.
    const OVERLAP_CASES = [
        {
            name: 'chain_blur_3_5',
            expectedOverlap: 8,
            dsl: 'search synth, filter\nnoise().blur(radiusX: 3, radiusY: 3).blur(radiusX: 5, radiusY: 5).write(o0)\nrender(o0)',
        },
        {
            name: 'branch_blur_3_7_join_2',
            expectedOverlap: 9,
            dsl: 'search synth, filter, mixer\nnoise().blur(radiusX: 3, radiusY: 3).blendMode(blendTex: noise().blur(radiusX: 7, radiusY: 7)).blur(radiusX: 2, radiusY: 2).write(o0)\nrender(o0)',
        },
    ]
    for (const [preferWebGPU, label] of [[false, 'WebGL2'], [true, 'WebGPU']]) {
        for (const c of OVERLAP_CASES) {
            try {
                const full = await install(preferWebGPU, FULL, FULL)
                const ov = await full.page.evaluate(dsl => window.computeProgramOverlap(dsl, { renderScale: 1 }), c.dsl)
                assert.equal(ov.canTile, true, `${label}/${c.name}: expected canTile=true`)
                assert.equal(ov.overlap, c.expectedOverlap, `${label}/${c.name}: expected overlap=${c.expectedOverlap}, got ${ov.overlap}`)
                assert.equal(await full.page.evaluate(d => window.renderDsl(d), c.dsl), label)
                const fullImg = await capture(full.page)
                const layout = await full.page.evaluate(({ f, t, o }) => window.computeClampedTileLayout(f, f, t, t, o),
                    { f: FULL, t: TILE, o: ov.overlap })
                await full.page.close()

                const stitched = new PNG({ width: FULL, height: FULL })
                for (const t of layout) {
                    const tileInst = await install(preferWebGPU, t.renderWidth, t.renderHeight)
                    assert.equal(await tileInst.page.evaluate(({ d, region }) => window.renderDsl(d, region), {
                        d: c.dsl,
                        region: { offset: [t.offsetX, t.offsetY], fullResolution: [FULL, FULL], renderScale: 1 },
                    }), label)
                    const tileImg = await capture(tileInst.page)
                    await tileInst.page.close()
                    // Copy bottom-origin region [cropX..cropX+regionWidth, cropY..cropY+regionHeight)
                    // into top-origin PNG coordinates of the full stitched frame.
                    const srcTopY = t.renderHeight - t.cropY - t.regionHeight
                    const dstTopY = FULL - t.regionY - t.regionHeight
                    PNG.bitblt(tileImg, stitched, t.cropX, srcTopY, t.regionWidth, t.regionHeight, t.regionX, dstTopY)
                }
                const { max, worst } = interiorMaxDiff(stitched, fullImg, 0)
                const ok = max === 0
                results.push({ name: c.name, label, max, ok })
                console.log(`${ok ? 'PASS' : 'FAIL'} ${label.padEnd(7)} ${c.name.padEnd(24)} overlap=${ov.overlap} fullStitch maxDiff=${max}${worst ? ` @${worst}` : ''}`)
            } catch (err) {
                results.push({ name: c.name, label, max: -1, ok: false })
                console.log(`ERR  ${label.padEnd(7)} ${c.name.padEnd(24)} ${String(err.message || err).slice(0, 90).replace(/\s+/g, ' ')}`)
            }
        }
    }

    // scene() tiling: the reporter must match what tiled rendering does. A
    // solid-color scene reads nothing from the 2D pipeline, so its tile
    // matches the full-frame crop bit for bit and stays tileable. A scene
    // whose material or environment samples surface(oN) maps the tile-cropped
    // texture across the whole mesh or skybox, so the tile diverges and
    // computeProgramOverlap() must fail closed.
    const SCENE_CASES = [
        {
            name: 'scene_solid_control',
            dsl: 'search synth\nscene(mesh("sphere").material(solid(color: [0.2, 0.4, 0.8]))).write(o1)\nrender(o1)',
            canTile: true,
        },
        {
            name: 'scene_surface_read',
            dsl: 'search synth\nnoise().write(o0)\nscene(mesh("sphere").material(surface(o0))).write(o1)\nrender(o1)',
            canTile: false,
        },
        {
            name: 'scene_environment_read',
            dsl: 'search synth\nnoise().write(o0)\nscene(environment(o0), mesh("sphere").material(solid(color: [1, 1, 1]).pbr(metallic: 1, roughness: 0))).write(o1)\nrender(o1)',
            canTile: false,
        },
        {
            name: 'scene_group_surface_read',
            dsl: 'search synth\nnoise().write(o0)\nscene(group(mesh("sphere").material(surface(o0)), mesh("box").material(solid(color: [0.5, 0.5, 0.5])))).write(o1)\nrender(o1)',
            canTile: false,
        },
    ]
    for (const [preferWebGPU, label] of [[false, 'WebGL2'], [true, 'WebGPU']]) {
        for (const c of SCENE_CASES) {
            try {
                const full = await install(preferWebGPU, FULL, FULL)
                const ov = await full.page.evaluate(dsl => window.computeProgramOverlap(dsl, { renderScale: 1 }), c.dsl)
                assert.equal(ov.canTile, c.canTile, `${label}/${c.name}: expected canTile=${c.canTile}`)
                assert.equal(await full.page.evaluate(d => window.renderDsl(d), c.dsl), label)
                const fullImg = await capture(full.page)
                assert.deepEqual(full.errors, [], `${label}: full ${c.name} browser errors`)
                await full.page.close()

                const tile = await install(preferWebGPU, TILE, TILE)
                assert.equal(await tile.page.evaluate(({ d, region }) => window.renderDsl(d, region),
                    { d: c.dsl, region: { offset: OFFSET, fullResolution: [FULL, FULL] } }), label)
                const tileImg = await capture(tile.page)
                assert.deepEqual(tile.errors, [], `${label}: tile ${c.name} browser errors`)
                await tile.page.close()

                const { max } = interiorMaxDiff(tileImg, cropFromBottomLeft(fullImg, OFFSET, TILE, TILE), 0)
                const ok = c.canTile ? max <= TOL : max > TOL
                results.push({ name: c.name, label, max, ok })
                console.log(`${ok ? 'PASS' : 'FAIL'} ${label.padEnd(7)} ${c.name.padEnd(24)} canTile=${ov.canTile} tile-vs-crop maxDiff=${max}`)
            } catch (err) {
                results.push({ name: c.name, label, max: -1, ok: false })
                console.log(`ERR  ${label.padEnd(7)} ${c.name.padEnd(24)} ${String(err.message || err).slice(0, 90).replace(/\s+/g, ' ')}`)
            }
        }
    }

    // Required WGSL mutation control: ignoring tileOffset on WGSL must compile cleanly and fail WebGPU comparison.
    {
        const loadedNoise = readDefinitionJson(path.join(repoRoot, 'shaders/effects/synth/noise'), { catalog: true })
        assert.deepEqual(loadedNoise.diagnostics, [], `synth/noise WGSL include expansion failed: ${loadedNoise.diagnostics.map(d => d.message).join('; ')}`)
        const wgslSrc = loadedNoise.shaders.noise.wgsl
        const tileOffsetDecl = /\blet\s+tileOffset\s*=\s*uniforms\.data\[\d+\]\.xy;/
        assert.match(wgslSrc, tileOffsetDecl, 'synth/noise WGSL must bind tileOffset from uniforms')
        const mutatedWgsl = wgslSrc.replace(tileOffsetDecl, 'let tileOffset = vec2<f32>(0.0, 0.0);')
        assert.notEqual(mutatedWgsl, wgslSrc, 'WGSL mutation must alter synth/noise tileOffset value')
        const mutDsl = 'search synth\nnoise().write(o0)\nrender(o0)'
        const shaderOverrides = { 0: { noise: { wgsl: mutatedWgsl } } }

        const full = await install(true, FULL, FULL)
        assert.equal(await full.page.evaluate(({ d, so }) => window.renderDsl(d, null, so), { d: mutDsl, so: shaderOverrides }), 'WebGPU')
        assert.deepEqual(full.errors, [], `WGSL tileOffset mutation must compile cleanly on full render: ${full.errors.join('; ')}`)
        const fullImg = await capture(full.page)
        await full.page.close()

        const tileInst = await install(true, TILE, TILE)
        assert.equal(await tileInst.page.evaluate(({ d, region, so }) => window.renderDsl(d, region, so), {
            d: mutDsl,
            region: { offset: OFFSET, fullResolution: [FULL, FULL], renderScale: 1 },
            so: shaderOverrides,
        }), 'WebGPU')
        assert.deepEqual(tileInst.errors, [], `WGSL tileOffset mutation must compile cleanly on tiled render: ${tileInst.errors.join('; ')}`)
        const tileImg = await capture(tileInst.page)
        await tileInst.page.close()

        const { max } = interiorMaxDiff(tileImg, cropFromBottomLeft(fullImg, OFFSET, TILE, TILE), 0)
        assert.ok(max > 0, `WGSL tileOffset mutation must fail tiled-vs-single check on WebGPU (got maxDiff=${max})`)
        console.log(`PASS WebGPU  wgsl_tileOffset_mutation compiled and rejected (maxDiff=${max})`)
    }
    const failed = results.filter(r => !r.ok)
    assert.equal(failed.length, 0,
        `Tile-parity failures (interior must match full-frame crop): ${failed.map(f => `${f.label}/${f.name}=${f.max}`).join(', ')}`)

    const parityFailures = []
    for (const name of ['hatch', 'pondRipples', 'spinBlur', 'stipple', 'strokes']) {
        const parity = backendParity(fullFrames.get(`WebGL2/${name}`), fullFrames.get(`WebGPU/${name}`))
        console.log(`PARITY ${name.padEnd(12)} maxDiff=${parity.max} meanDiff=${parity.mean.toFixed(3)} mismatch=${parity.mismatchPercent.toFixed(2)}%`)
        if (parity.mismatchPercent >= 1) parityFailures.push(`${name}=${parity.mismatchPercent.toFixed(2)}%`)
    }
    assert.equal(parityFailures.length, 0,
        `WebGL2/WebGPU presented-pixel parity failures: ${parityFailures.join(', ')}`)

    console.log(`\nTile parity OK: ${results.length} effect/backend checks passed`)
} finally {
    await browser.close()
    await releaseServer()
}
