#!/usr/bin/env node
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const effects = process.env.SHADE_EFFECTS_DIR
if (!effects) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')
process.env.SHADE_PROJECT_ROOT = root
const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')
const base = await acquireServer(undefined, root, effects)
const browser = await launchShaderTestBrowser()
const captures = []
try {
    for (const gpu of [false, true]) {
        const page = await browser.newPage()
        await page.goto(`${base}/effects/manifest.json`)
        await page.setContent(String.raw`<canvas id="canvas" width="16" height="16"></canvas>
<script type="module">
import { CanvasRenderer } from '${base}/shaders/src/index.js';
const renderer = new CanvasRenderer({canvas:document.getElementById('canvas'),width:16,height:16,basePath:'${base}',useBundles:true,bundlePath:'${base}/effects',preferWebGPU:${gpu}});
await renderer.loadManifest(); await renderer.loadEffects(['synth/media','synth/solid','mixer/blendMode']);
window.capture = async (edge, blend) => {
    await renderer.compile(blend ? 'search synth, mixer\nsolid(color: #000000, alpha: 0).write(o0)\nmedia(imageSize: [16,16], bgAlpha: 0).write(o1)\nread(o0).blendMode(tex:read(o1), mode:mix, mix:0).write(o2)\nrender(o2)' : 'search synth\nmedia(imageSize: [16,16], bgAlpha: 0).write(o0)\nrender(o0)');
    const source = document.createElement('canvas'); source.width = 8; source.height = 8;
    const context = source.getContext('2d');
    const pixels = new ImageData(8,8);
    for (let y=0; y<8; y++) for(let x=0; x<8; x++) pixels.data.set(edge ? (x<4 ? [255,0,0,255] : [0,0,255,0]) : [128,64,32,128],(y*8+x)*4);
    context.putImageData(pixels,0,0);
    const pass = renderer.pipeline.graph.passes.find(p=>p.effectFunc==='media');
    renderer.updateTextureFromSource('imageTex_step_'+pass.stepIndex, source, {flipY:false});
    await renderer.render(0); await renderer.render(0);
    await renderer.pipeline.backend.device?.queue?.onSubmittedWorkDone();
    return {backend:renderer.pipeline.backend.getName(), png:renderer.canvas.toDataURL()};
};
window.captureScaled = async (extra) => {
    renderer.canvas.width=256;renderer.canvas.height=256;
    renderer.resize(256,256);
    await renderer.compile('search synth\nmedia(bgAlpha:0, scaleAmt:400'+extra+').write(o0)\nrender(o0)');
    renderer.stop();
    const source=document.createElement('canvas');source.width=64;source.height=64;
    window.mediaSource=source;
    const context=source.getContext('2d');
    context.fillStyle='rgba(255,0,0,.8)';context.fillRect(6,10,10,18);
    context.fillStyle='rgba(0,255,0,.6)';context.fillRect(26,32,12,12);
    context.fillStyle='blue';context.fillRect(46,12,10,20);
    const pass=renderer.pipeline.graph.passes.find(p=>p.effectFunc==='media');
    renderer.updateTextureFromSource('imageTex_step_'+pass.stepIndex,source,{flipY:false});
    renderer.applyStepParameterValues({['step_'+pass.stepIndex]:{imageSize:[64,64]}});
    await renderer.render(0);
    await renderer.pipeline.backend.device?.queue?.onSubmittedWorkDone();
};
window.captureScaledTile = async (offset, extra) => {
    renderer.canvas.width=128;renderer.canvas.height=128;
    renderer.resize(128,128);
    await renderer.compile('search synth\nmedia(bgAlpha:0, scaleAmt:400'+extra+').write(o0)\nrender(o0)');
    renderer.stop();
    const pass=renderer.pipeline.graph.passes.find(p=>p.effectFunc==='media');
    renderer.updateTextureFromSource('imageTex_step_'+pass.stepIndex,window.mediaSource,{flipY:false});
    renderer.applyStepParameterValues({['step_'+pass.stepIndex]:{imageSize:[64,64]}});
    renderer.setTileRegion({offset,fullResolution:[256,256]});
    await renderer.render(0);await renderer.render(0);
    await renderer.pipeline.backend.device?.queue?.onSubmittedWorkDone();
};
</script>`)
        await page.waitForFunction(() => typeof window.capture === 'function')
        const results = []
        for (const [edge, blend] of [[false, false], [false, true], [true, false]]) {
            const result = await page.evaluate(([edge, blend]) => window.capture(edge, blend), [edge, blend])
            assert.equal(result.backend, gpu ? 'WebGPU' : 'WebGL2')
            const png = PNG.sync.read(Buffer.from(result.png.split(',')[1], 'base64'))
            const at = x => [...png.data.subarray((8*16+x)*4, (8*16+x)*4+4)]
            const close = (actual, expected) => expected.forEach((value, i) => assert.ok(Math.abs(actual[i]-value)<=1, `${actual} != ${expected}`))
            if (edge) { close(at(7), [255,0,0,191]); close(at(8), [255,0,0,64]) }
            else close(at(8), [128,64,32,blend ? 64 : 128])
            results.push(png.data)
        }
        // A vertically asymmetric sprite exposes applying the WebGPU Y
        // conversion after anchor/offset transforms instead of before them.
        for (const extra of ['', ', position: 0, offsetY: 13', ', rotation: 90', ', flip: 3']) {
            await page.evaluate(extra => window.captureScaled(extra), extra)
            const png = PNG.sync.read(await page.locator('canvas').screenshot({ omitBackground: true }))
            if (!extra) {
                const at = (x, y) => [...png.data.subarray((y * 256 + x) * 4, (y * 256 + x) * 4 + 4)]
                assert.deepEqual(at(30, 50), [255, 0, 0, 204])
                assert.deepEqual(at(120, 150), [0, 255, 0, 153])
                assert.deepEqual(at(200, 80), [0, 0, 255, 255])
                assert.deepEqual(at(20, 20), [0, 0, 0, 0])
            }
            results.push(png.data)
        }
        for (const [offset, extra, fullIndex] of [
            [[0, 0], '', 3],
            [[64, 64], '', 3],
            [[64, 64], ', position: 0, offsetY: 13', 4]
        ]) {
            await page.evaluate(({ offset, extra }) => window.captureScaledTile(offset, extra), { offset, extra })
            const tile = PNG.sync.read(await page.locator('canvas').screenshot({ omitBackground: true }))
            const full = new PNG({ width: 256, height: 256 })
            full.data = results[fullIndex]
            const expected = new PNG({ width: 128, height: 128 })
            PNG.bitblt(full, expected, offset[0], 256 - offset[1] - 128, 128, 128, 0, 0)
            assert.ok(tile.data.equals(expected.data), `${gpu ? 'WebGPU' : 'WebGL2'} media tile differs at ${offset}`)
        }
        captures.push(results)
        await page.close()
    }
    captures[0].forEach((bytes, i) => assert.ok(bytes.equals(captures[1][i]), `GLSL/WGSL pixels differ in media case ${i}`))
    console.log('Media alpha and transformed sprites: 7 exact backend parity cases and 3 exact tile crops per backend')
} finally {
    await browser.close()
    await releaseServer()
}
