#!/usr/bin/env node
/**
 * Dual-backend GPU verification for:
 *   1. Keyed mesh cooperating group (`meshLoader(_id: "ml").meshRender(_id: "mr")`)
 *      rendering an uploaded OBJ cube on WebGL2 and WebGPU, before and after a
 *      recompile edit that inserts an earlier chain.
 *   2. Across-edit live GPU state survival for an inline starter
 *      (`solid().cellularAutomata(_id: "ca").write(o0)`) and the particle
 *      cooperating group (`noise(seed: 1).pointsEmit(_id: "em").flow(_id: "fl").pointsRender(_id: "pr").write(o0)`),
 *      verified via backend.readPixels before and after recompile edits with no
 *      frame drawn in between.
 *
 * Usage:
 *   node shaders/tests/test_w25_starters_render.mjs [--backend webgl2|webgpu]
 */
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '../..')
const effectsDir = process.env.SHADE_EFFECTS_DIR
if (!effectsDir) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')
process.env.SHADE_PROJECT_ROOT = repoRoot

const { acquireServer, releaseServer } = await import(pathToFileURL(path.join(repoRoot, 'vendor/shade-mcp/harness/index.js')).href)

const args = process.argv.slice(2)
assert.ok(args.length === 0 || (args.length === 2 && args[0] === '--backend' && ['webgl2', 'webgpu'].includes(args[1])),
    'usage: test_w25_starters_render.mjs [--backend webgl2|webgpu]')
const requestedBackends = args.length ? [args[1]] : ['webgl2', 'webgpu']

const SIZE = 64
const EFFECTS = [
    'synth/solid', 'synth/noise', 'synth/cellularAutomata',
    'filter/invert',
    'render/meshLoader', 'render/meshRender',
    'render/pointsEmit', 'points/flow', 'render/pointsRender',
]

async function installHarness(page, baseUrl, preferWebGPU) {
    await page.setContent(`<!doctype html>
<meta charset="utf-8">
<canvas id="canvas" width="${SIZE}" height="${SIZE}"></canvas>
<script type="module">
import { CanvasRenderer } from '${baseUrl}/shaders/src/index.js';

window.renderErrors = [];
const renderer = new CanvasRenderer({
    canvas: document.getElementById('canvas'),
    width: ${SIZE},
    height: ${SIZE},
    basePath: '${baseUrl}', useBundles: true, bundlePath: '${baseUrl}/effects',
    preferWebGPU: ${preferWebGPU ? 'true' : 'false'},
    onError: (error) => window.renderErrors.push(error?.code ?? String(error)),
});
await renderer.loadManifest();
await renderer.loadEffects(${JSON.stringify(EFFECTS)});
renderer.stop();

const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
window.backendName = () => renderer.pipeline?.backend?.getName?.() || 'unknown';
window.compileDsl = async (dsl) => {
    try {
        await renderer.compile(dsl);
        return { ok: true, backend: window.backendName() };
    } catch (error) {
        return { ok: false, code: error?.code ?? String(error) };
    }
};
window.loadCube = async () => renderer.loadOBJFromURL('${baseUrl}/share/meshes/cube.obj', 'mesh0');
window.renderFrames = async (count) => {
    for (let i = 0; i < count; i++) {
        await renderer.render(i / 60);
        await frame();
    }
};
window.keyOf = (id, name) => renderer.keyOf(id, name);
window.readTextureStats = async (textureId) => {
    const pipeline = renderer.pipeline;
    await pipeline.backend.waitForIdle?.();
    const pixels = await pipeline.backend.readPixels(textureId);
    if (!pixels?.data) return null;
    const data = pixels.data;
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    let hash = 2166136261 >>> 0;
    let nonzero = 0;
    const distinct = new Set();
    for (let i = 0; i < bytes.length; i++) {
        hash = Math.imul(hash ^ bytes[i], 16777619) >>> 0;
        if (bytes[i] !== 0) nonzero++;
    }
    if (pixels.data instanceof Uint8Array || pixels.data instanceof Uint8ClampedArray) {
        for (let i = 0; i < pixels.data.length; i += 4) {
            distinct.add((pixels.data[i] << 24) | (pixels.data[i + 1] << 16) | (pixels.data[i + 2] << 8) | pixels.data[i + 3]);
            if (distinct.size > 8) break;
        }
    }
    return { width: pixels.width, height: pixels.height, bytes: bytes.length, hash, nonzero, distinctColors: distinct.size };
};
window.readSurfaceStats = async (surfaceId) => {
    const pipeline = renderer.pipeline;
    const targetId = surfaceId.startsWith('global_')
        ? (pipeline.surfaces.get(surfaceId.slice('global_'.length))?.read ?? surfaceId)
        : surfaceId;
    return window.readTextureStats(targetId);
};
window.readState = async (key) => {
    const pipeline = renderer.pipeline;
    const ids = key.startsWith('global_')
        ? (() => {
            const surface = pipeline.surfaces.get(key.slice('global_'.length));
            return surface ? [surface.read, surface.write] : [key];
        })()
        : [key];
    const digests = [];
    for (const id of ids) {
        const stats = await window.readTextureStats(id);
        if (!stats) return null;
        digests.push(stats);
    }
    return digests;
};
</script>`, { waitUntil: 'load' })
    await page.waitForFunction(() => typeof window.compileDsl === 'function', null, { timeout: 30000 })
}

async function compile(page, dsl, expectedName) {
    const result = await page.evaluate((source) => window.compileDsl(source), dsl)
    assert.deepEqual(result, { ok: true, backend: expectedName }, `${expectedName}: compile failed for ${dsl}`)
}

async function runBackend(browser, baseUrl, { preferWebGPU, expectedName }) {
    const page = await browser.newPage({ viewport: { width: SIZE, height: SIZE } })
    page.setDefaultTimeout(60000)
    const pageErrors = []
    const consoleErrors = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    page.on('console', (message) => {
        if (message.type() === 'error') consoleErrors.push(message.text())
    })
    try {
        await page.goto(`${baseUrl}/effects/manifest.json`)
        await installHarness(page, baseUrl, preferWebGPU)

        // 1. Keyed mesh cooperating group renders the uploaded cube on both backends,
        //    and continues rendering after an edit inserts an earlier chain.
        const meshBase = 'search render\nmeshLoader(_id: "ml").meshRender(_id: "mr", rotation: vec3(-40, -30, 0)).write(o0)\nrender(o0)'
        const meshEdit = 'search synth, render\nnoise().write(o1)\nmeshLoader(_id: "ml").meshRender(_id: "mr", rotation: vec3(-40, -30, 0)).write(o0)\nrender(o0)'

        await compile(page, meshBase, expectedName)
        const loaded = await page.evaluate(() => window.loadCube())
        assert.equal(loaded.success, true, `${expectedName}: cube OBJ loaded`)
        assert.ok(loaded.vertexCount > 0, `${expectedName}: cube has vertices`)
        await page.evaluate(() => window.renderFrames(3))
        const meshKey = await page.evaluate(() => window.keyOf('ml', 'global_mesh0_positions'))
        assert.equal(meshKey, 'global_mesh0_positions_id_ml@render.meshLoader')
        const meshBefore = await page.evaluate(() => window.readSurfaceStats('global_o0'))
        assert.ok(meshBefore && meshBefore.nonzero > 0 && meshBefore.distinctColors > 1,
            `${expectedName}: keyed mesh group must render non-blank cube (${JSON.stringify(meshBefore)})`)

        await compile(page, meshEdit, expectedName)
        await page.evaluate(() => window.renderFrames(3))
        const meshAfter = await page.evaluate(() => window.readSurfaceStats('global_o0'))
        assert.ok(meshAfter && meshAfter.nonzero > 0 && meshAfter.distinctColors > 1,
            `${expectedName}: keyed mesh group must still render cube after edit (${JSON.stringify(meshAfter)})`)
        console.log(`${expectedName}: keyed mesh group rendered cube before/after edit (${meshKey})`)

        // 2. Inline starter live state survives across an edit inserting an earlier chain.
        const inlineBase = 'search synth\nsolid(color: #336699).cellularAutomata(_id: "ca", zoom: x4).write(o0)\nrender(o0)'
        const inlineEdit = 'search synth\nnoise().write(o1)\nsolid(color: #336699).cellularAutomata(_id: "ca", zoom: x4).write(o0)\nrender(o0)'
        await compile(page, inlineBase, expectedName)
        await page.evaluate(() => window.renderFrames(8))
        const caKey = await page.evaluate(() => window.keyOf('ca', 'global_ca_state'))
        assert.equal(caKey, 'global_ca_state_id_ca@synth.cellularAutomata')
        const caBefore = await page.evaluate((k) => window.readState(k), caKey)
        assert.ok(caBefore && caBefore.every((d) => d.nonzero > 0), `${expectedName}: inline starter holds live state before edit`)
        await compile(page, inlineEdit, expectedName)
        assert.equal(await page.evaluate(() => window.keyOf('ca', 'global_ca_state')), caKey)
        const caAfter = await page.evaluate((k) => window.readState(k), caKey)
        assert.deepEqual(caAfter, caBefore, `${expectedName}: inline starter state survives edit`)
        console.log(`${expectedName}: inline starter state survived edit (${caKey})`)

        // 3. Particle cooperating group live state survives across an edit inserting an earlier chain.
        //    Passing diffuseTex enables flow's private baseColorTex so emitter, behavior, and renderer
        //    private state are all populated and verified across the edit.
        const particleBase = 'search synth, points, render\nsolid(color: #ff2200).write(o2)\nnoise(seed: 1).pointsEmit(_id: "em", stateSize: x64).flow(_id: "fl", diffuseTex: read(o2)).pointsRender(_id: "pr").write(o0)\nrender(o0)'
        const particleEdit = 'search synth, points, render\nnoise(seed: 2).write(o1)\nsolid(color: #ff2200).write(o2)\nnoise(seed: 1).pointsEmit(_id: "em", stateSize: x64).flow(_id: "fl", diffuseTex: read(o2)).pointsRender(_id: "pr").write(o0)\nrender(o0)'
        await compile(page, particleBase, expectedName)
        await page.evaluate(() => window.renderFrames(6))
        const pKeys = await page.evaluate(() => [
            window.keyOf('em', 'global_xyz'),
            window.keyOf('fl', 'global_flow_base_color'),
            window.keyOf('pr', 'global_points_trail'),
        ])
        assert.deepEqual(pKeys, [
            'global_xyz_id_em@render.pointsEmit',
            'global_flow_base_color_id_fl@points.flow',
            'global_points_trail_id_pr@render.pointsRender',
        ])
        const pBefore = await page.evaluate(async (ks) => Promise.all(ks.map((k) => window.readState(k))), pKeys)
        for (const [idx, d] of pBefore.entries()) {
            assert.ok(d && d.every((x) => x.nonzero > 0), `${expectedName}: ${pKeys[idx]} holds live state before edit`)
        }
        await compile(page, particleEdit, expectedName)
        const pAfter = await page.evaluate(async (ks) => Promise.all(ks.map((k) => window.readState(k))), pKeys)
        assert.deepEqual(pAfter, pBefore, `${expectedName}: particle group state survives edit`)
        console.log(`${expectedName}: particle cooperating group state survived edit (${pKeys.join(', ')})`)

        assert.deepEqual(pageErrors, [], `${expectedName}: unexpected page errors`)
        assert.deepEqual(consoleErrors, [], `${expectedName}: unexpected console errors`)
        assert.deepEqual(await page.evaluate(() => window.renderErrors), [], `${expectedName}: unexpected render errors`)
    } finally {
        await page.close()
    }
}

const baseUrl = await acquireServer(0, repoRoot, effectsDir)
let browser
try {
    browser = await launchShaderTestBrowser()
    for (const backend of requestedBackends) {
        await runBackend(browser, baseUrl, {
            preferWebGPU: backend === 'webgpu',
            expectedName: backend === 'webgpu' ? 'WebGPU' : 'WebGL2',
        })
    }
    console.log(`PASS: keyed mesh render and across-edit state survival verified on ${requestedBackends.join(', ')}`)
} finally {
    if (browser) await browser.close()
    await releaseServer()
}
