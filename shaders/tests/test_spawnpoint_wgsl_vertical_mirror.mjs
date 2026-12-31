#!/usr/bin/env node
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'

// An interrupted run must not leave the browser process tree behind:
// Playwright's own SIGTERM handler closes its browsers but never exits, and
// its SIGINT handler races this test's teardown. These close what this test
// owns and then exit. The 'exit' listener is the last-resort fallback for the
// process.exit() paths below, where only synchronous work still runs.
let activeBrowser = null
let activeServer = null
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
    const server = activeServer
    activeServer = null
    try {
        server?.close()
    } catch {
        // Server already closed.
    }
    process.exit(code)
}

process.on('SIGINT', () => { shutdownAndExit(130) })
process.on('SIGTERM', () => { shutdownAndExit(143) })
process.on('exit', () => {
    try { activeBrowser?.close() } catch { /* already closed */ }
    try { activeServer?.close() } catch { /* already closed */ }
})

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const repoRoot = path.resolve(__dirname, '../..')
const outDir = path.join(repoRoot, 'shaders/tests/.artifacts/spawnpoint-wgsl-vertical-mirror')
const referenceDir = path.join(repoRoot, 'shaders/tests/fixtures/spawnpoint')

// Particle effects pass on visual match, not pixel identity. Two runs of this
// stateful simulation that differ at all are decorrelated long before the last
// frame, so a per-pixel comparison against one recorded run cannot tell a
// regression from another run. The match compares placement-insensitive
// statistics with the backend's reference: coarse block luminance, channel
// spread, and orientation (the frame is nearer the reference than its own
// vertical flip is). The limits cover the measured run-to-run and cross-backend
// variance of this program and reject the other particle effects measured.
export const VISUAL_MATCH_LIMITS = Object.freeze({
    blockGrid: 8,
    maxBlockLuminanceRmse: 10,
    maxChannelStdDelta: 5.5
})

export function defaultReferencePath(backend) {
    const normalized = String(backend || 'WebGPU').toLowerCase()
    if (normalized !== 'webgpu' && normalized !== 'webgl2') {
        throw new Error(`Unsupported spawnpoint reference backend: ${backend}`)
    }
    return path.join(referenceDir, `spawnpoint-${normalized}-3600f.png`)
}

// The orientation references predate emitter fades and use full coverage.
// Use an angled birth region with the reference's top-left to bottom-right
// bias. A symmetric disc lets simulation drift decide the flip comparison.
// The particle texture tests exercise the time-varying fade envelope.
const BASE_DSL = `search filter, mixer, points, render, synth

camera(pos: [0, 0, 2], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2)
solid()
  .subchain(name: "life", id: "zxnr") {
    .pointsEmit(
      stateSize: x256,
      layout: bars,
      layoutCount: 1,
      layoutRotation: -35,
      layoutSpread: 0.5,
      layoutOffsetX: -0.018,
      layoutOffsetY: 0.012,
      layoutScale: 0.07,
      seed: 11,
      attrition: 2.26,
      fadeIn: 0,
      fadeOut: 0
    )
    .life(
      typeCount: 8,
      attractionScale: 1.9,
      repulsionScale: 3.2,
      minRadius: 0.021,
      friction: 0.25,
      matrixSeed: 78.425
    )
    .lenia(
      muK: 9,
      sigmaK: 3.4,
      repulsion: 0.6,
      dt: 0.08,
      searchRadius: 19,
      depositAmount: 1.4
    )
    .pointsRender(
      density: 100,
      intensity: 94.45,
      inputIntensity: 0,
      rotation: [241.845485, 37.013074, 75.401246],
      translation: [-0.62665, -0.48595, 0],
      zoom: 1.546,
      matteOpacity: 0.839
    )
  }
  .write(o0)

render(o0)`

function withMotionBlurAccumulator(dsl) {
    return dsl.replace('\n  }\n  .write(o0)', '\n    .motionBlur(amount: 80)\n  }\n  .write(o0)')
}

function argValue(name, fallback) {
    const index = process.argv.indexOf(name)
    if (index === -1) return fallback
    return process.argv[index + 1] ?? fallback
}

function hasArg(name) {
    return process.argv.includes(name)
}

function expectedEffects(useAccumulation) {
    const effects = [
        'synth/solid',
        'render/pointsEmit',
        'points/life',
        'points/lenia',
        'render/pointsRender'
    ]
    if (useAccumulation) effects.push('filter/motionBlur')
    return effects
}

function contentType(file) {
    if (file.endsWith('.js') || file.endsWith('.mjs')) return 'text/javascript'
    if (file.endsWith('.json')) return 'application/json'
    if (file.endsWith('.wasm')) return 'application/wasm'
    if (file.endsWith('.css')) return 'text/css'
    if (file.endsWith('.html')) return 'text/html'
    if (file.endsWith('.glsl') || file.endsWith('.wgsl')) return 'text/plain'
    return 'application/octet-stream'
}

function html() {
    return `<!doctype html>
<meta charset="utf-8">
<style>
body { margin: 0; background: #000; }
canvas { display: block; width: 1024px; height: 1024px; }
</style>
<canvas id="canvas" width="1024" height="1024"></canvas>
<script type="module">
import { CanvasRenderer } from '/shaders/src/index.js';
import { extractEffectNamesFromDsl } from '/demo/shaders/lib/demo-ui.js';

window.initSpawnpointWgsl = async function initSpawnpointWgsl(dsl, preferWebGPU) {
    try {
        const oldCanvas = document.getElementById('canvas');
        const canvas = oldCanvas.cloneNode(false);
        canvas.id = 'canvas';
        canvas.width = 1024;
        canvas.height = 1024;
        oldCanvas.replaceWith(canvas);

        const renderer = new CanvasRenderer({
            canvas,
            width: 1024,
            height: 1024,
            basePath: '/dist', useBundles: true, bundlePath: '/dist/effects',
            preferWebGPU
        });
        const manifest = await renderer.loadManifest();
        const effects = extractEffectNamesFromDsl(dsl, manifest).map((entry) => entry.effectId);
        const loaded = await renderer.loadEffects(effects);
        if (loaded.some((effect) => !effect)) throw new Error('failed to load effect in spawnpoint DSL');

        const pipeline = await renderer.compile(dsl);
        window.spawnpointWgslRenderer = renderer;
        window.spawnpointWgslPipeline = pipeline;
        window.spawnpointWgslFrame = 0;

        return {
            ok: true,
            backend: pipeline.backend?.getName?.() || 'unknown',
            frame: pipeline.frameIndex,
            passes: pipeline.graph?.passes?.length || 0,
            blits: pipeline.graph?.passes?.filter((pass) => pass.program === 'blit').length || 0,
            effects
        };
    } catch (err) {
        return {
            ok: false,
            name: err?.name,
            message: err?.message,
            stack: err?.stack,
            json: JSON.stringify(err),
            keys: Object.keys(err || {})
        };
    }
};

window.renderSpawnpointWgslChunk = async function renderSpawnpointWgslChunk(frames) {
    try {
        const renderer = window.spawnpointWgslRenderer;
        const pipeline = window.spawnpointWgslPipeline;
        if (!renderer || !pipeline) throw new Error('spawnpoint WGSL pipeline is not initialized');

        for (let i = 0; i < frames; i++) {
            const frame = window.spawnpointWgslFrame++;
            const seconds = frame / 60;
            await renderer.render((seconds % 10) / 10);
            await pipeline.backend?.waitForIdle?.();
        }
        await new Promise((resolve) => requestAnimationFrame(resolve));
        return {
            ok: true,
            frame: pipeline.frameIndex,
            renderedFrames: window.spawnpointWgslFrame
        };
    } catch (err) {
        return {
            ok: false,
            name: err?.name,
            message: err?.message,
            stack: err?.stack,
            json: JSON.stringify(err),
            keys: Object.keys(err || {})
        };
    }
};

function mirrorRatioPixels(px, axis) {
    const { width, height, data } = px;
    let mirroredSum = 0;
    let directSum = 0;
    let n = 0;

    if (axis === 'horizontal') {
        const h = Math.floor(height / 2);
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < width; x++) {
                const top = (y * width + x) * 4;
                const bottomDirect = ((height - h + y) * width + x) * 4;
                const bottomMirrored = ((height - 1 - y) * width + x) * 4;
                for (let c = 0; c < 3; c++) {
                    const mirroredDiff = data[top + c] - data[bottomMirrored + c];
                    const directDiff = data[top + c] - data[bottomDirect + c];
                    mirroredSum += mirroredDiff * mirroredDiff;
                    directSum += directDiff * directDiff;
                    n++;
                }
            }
        }
    } else {
        const w = Math.floor(width / 2);
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < w; x++) {
                const left = (y * width + x) * 4;
                const rightDirect = (y * width + (width - w + x)) * 4;
                const rightMirrored = (y * width + (width - 1 - x)) * 4;
                for (let c = 0; c < 3; c++) {
                    const mirroredDiff = data[left + c] - data[rightMirrored + c];
                    const directDiff = data[left + c] - data[rightDirect + c];
                    mirroredSum += mirroredDiff * mirroredDiff;
                    directSum += directDiff * directDiff;
                    n++;
                }
            }
        }
    }

    return (mirroredSum / n) / (directSum / n);
}

function mirrorStatsPixels(px) {
    const horizontalRatio = mirrorRatioPixels(px, 'horizontal');
    const verticalRatio = mirrorRatioPixels(px, 'vertical');
    return {
        width: px.width,
        height: px.height,
        horizontalRatio,
        verticalRatio,
        mirrored: horizontalRatio < 0.49 && (verticalRatio - horizontalRatio) > 0.05
    };
}

window.dumpSpawnpointWgslTextureStats = async function dumpSpawnpointWgslTextureStats() {
    const pipeline = window.spawnpointWgslPipeline;
    if (!pipeline) throw new Error('spawnpoint WGSL pipeline is not initialized');

    const backend = pipeline.backend;
    const candidates = new Map();
    const add = (label, id) => {
        if (!id || typeof id !== 'string') return;
        if (!backend.textures?.has?.(id)) return;
        candidates.set(label, id);
    };

    for (const [name, surface] of pipeline.surfaces || []) {
        add('surface:' + name + ':read', pipeline.frameReadTextures?.get(name) || surface.read);
        add('surface:' + name + ':write', pipeline.frameWriteTextures?.get(name) || surface.write);
    }
    for (const pass of pipeline.graph?.passes || []) {
        for (const [slot, id] of Object.entries(pass.inputs || {})) add(pass.id + ':input:' + slot, id);
        for (const [slot, id] of Object.entries(pass.outputs || {})) add(pass.id + ':output:' + slot, id);
    }
    for (const id of backend.textures?.keys?.() || []) {
        if (/points_trail|global_o0|node_\\d+_out|_selfTex/.test(id)) {
            add('texture:' + id, id);
        }
    }

    const textures = [];
    const seen = new Set();
    for (const [label, id] of candidates) {
        if (seen.has(label)) continue;
        seen.add(label);
        try {
            const px = await backend.readPixels(id);
            if (px.width < 128 || px.height < 128) continue;
            textures.push({ label, id, ...mirrorStatsPixels(px) });
        } catch (err) {
            textures.push({ label, id, error: err?.message || String(err) });
        }
    }

    return {
        frame: pipeline.frameIndex,
        renderedFrames: window.spawnpointWgslFrame,
        passes: (pipeline.graph?.passes || []).map((pass) => ({
            id: pass.id,
            program: pass.program,
            inputs: pass.inputs,
            outputs: pass.outputs
        })),
        textures
    };
};
</script>`
}

function startServer() {
    const server = http.createServer((req, res) => {
        const url = new URL(req.url, 'http://127.0.0.1')
        if (url.pathname === '/spawnpoint.html') {
            res.writeHead(200, {
                'content-type': 'text/html',
                'cache-control': 'no-store'
            })
            res.end(html())
            return
        }

        const file = path.normalize(path.join(repoRoot, decodeURIComponent(url.pathname)))
        if (!file.startsWith(repoRoot)) {
            res.writeHead(403)
            res.end('forbidden')
            return
        }

        fs.stat(file, (err, stat) => {
            if (err || !stat.isFile()) {
                res.writeHead(404)
                res.end('not found')
                return
            }
            res.writeHead(200, {
                'content-type': contentType(file),
                'cache-control': 'no-store'
            })
            fs.createReadStream(file).pipe(res)
        })
    })

    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => resolve(server))
    })
}

export function meanSquaredError(a, b) {
    assert.equal(a.width, b.width)
    assert.equal(a.height, b.height)
    let sum = 0
    let n = 0
    for (let y = 0; y < a.height; y++) {
        for (let x = 0; x < a.width; x++) {
            const i = (y * a.width + x) * 4
            for (let channel = 0; channel < 3; channel++) {
                const diff = a.data[i + channel] - b.data[i + channel]
                sum += diff * diff
                n++
            }
        }
    }
    return sum / n
}

function assertSameDimensions(actualPng, referencePng) {
    assert.equal(
        actualPng.width,
        referencePng.width,
        `dimension mismatch: actual width ${actualPng.width} != reference width ${referencePng.width}`
    )
    assert.equal(
        actualPng.height,
        referencePng.height,
        `dimension mismatch: actual height ${actualPng.height} != reference height ${referencePng.height}`
    )
}

// Per-pixel difference statistics. Diagnostic only: the reference check is the
// visual match below.
export function compareAgainstReference(actualPng, referencePng, { channelThreshold = 16 } = {}) {
    assertSameDimensions(actualPng, referencePng)
    const pixels = actualPng.width * actualPng.height
    let sumSq = 0
    let sumAbs = 0
    let maxChannelDiff = 0
    let mismatchedPixels = 0

    for (let i = 0; i < actualPng.data.length; i += 4) {
        let pixelMaxDiff = 0
        for (let c = 0; c < 3; c++) {
            const diff = Math.abs(actualPng.data[i + c] - referencePng.data[i + c])
            sumSq += diff * diff
            sumAbs += diff
            if (diff > pixelMaxDiff) pixelMaxDiff = diff
        }
        if (pixelMaxDiff > maxChannelDiff) maxChannelDiff = pixelMaxDiff
        if (pixelMaxDiff > channelThreshold) mismatchedPixels++
    }

    const channels = pixels * 3
    return {
        width: actualPng.width,
        height: actualPng.height,
        pixels,
        rmse: channels > 0 ? Math.sqrt(sumSq / channels) : 0,
        meanAbsError: channels > 0 ? sumAbs / channels : 0,
        maxChannelDiff,
        channelThreshold,
        mismatchedPixels,
        mismatchFraction: pixels > 0 ? mismatchedPixels / pixels : 0
    }
}

function luminanceGrid(png, cells, flipped = false) {
    const grid = new Float64Array(cells * cells)
    for (let y = 0; y < png.height; y++) {
        const sourceY = flipped ? png.height - 1 - y : y
        const row = Math.floor(y * cells / png.height) * cells
        for (let x = 0; x < png.width; x++) {
            const i = (sourceY * png.width + x) * 4
            grid[row + Math.floor(x * cells / png.width)] +=
                0.2126 * png.data[i] + 0.7152 * png.data[i + 1] + 0.0722 * png.data[i + 2]
        }
    }
    const perCell = (png.width * png.height) / grid.length
    return grid.map(sum => sum / perCell)
}

function gridRmse(a, b) {
    let sum = 0
    for (let i = 0; i < a.length; i++) sum += (a[i] - b[i]) ** 2
    return Math.sqrt(sum / a.length)
}

function channelStdDev(png) {
    const sum = [0, 0, 0]
    const sumSq = [0, 0, 0]
    const pixels = png.width * png.height
    for (let i = 0; i < png.data.length; i += 4) {
        for (let c = 0; c < 3; c++) {
            sum[c] += png.data[i + c]
            sumSq[c] += png.data[i + c] ** 2
        }
    }
    return sum.map((s, c) => Math.sqrt(Math.max(0, sumSq[c] / pixels - (s / pixels) ** 2)))
}

export function visualMatchStats(actualPng, referencePng, { blockGrid = VISUAL_MATCH_LIMITS.blockGrid } = {}) {
    assertSameDimensions(actualPng, referencePng)
    const referenceGrid = luminanceGrid(referencePng, blockGrid)
    const actualStd = channelStdDev(actualPng)
    const referenceStd = channelStdDev(referencePng)
    return {
        blockLuminanceRmse: gridRmse(luminanceGrid(actualPng, blockGrid), referenceGrid),
        flippedBlockLuminanceRmse: gridRmse(luminanceGrid(actualPng, blockGrid, true), referenceGrid),
        channelStdDelta: Math.max(...actualStd.map((s, c) => Math.abs(s - referenceStd[c])))
    }
}

export function assertMatchesReference(actualPng, referencePng, {
    source = '<buffer>',
    referencePath = '<reference>',
    limits = VISUAL_MATCH_LIMITS
} = {}) {
    const merged = { ...VISUAL_MATCH_LIMITS, ...limits }
    const stats = visualMatchStats(actualPng, referencePng, merged)
    const failures = []
    if (stats.blockLuminanceRmse > merged.maxBlockLuminanceRmse) {
        failures.push(`blockLuminanceRmse=${stats.blockLuminanceRmse.toFixed(3)} > ${merged.maxBlockLuminanceRmse}`)
    }
    if (stats.channelStdDelta > merged.maxChannelStdDelta) {
        failures.push(`channelStdDelta=${stats.channelStdDelta.toFixed(3)} > ${merged.maxChannelStdDelta}`)
    }
    if (!(stats.blockLuminanceRmse < stats.flippedBlockLuminanceRmse)) {
        failures.push(
            `orientation: the vertically flipped frame is nearer the reference ` +
            `(${stats.flippedBlockLuminanceRmse.toFixed(3)} <= ${stats.blockLuminanceRmse.toFixed(3)})`
        )
    }
    assert.equal(
        failures.length,
        0,
        `Spawnpoint reference mismatch (${failures.join(', ')}).\n` +
        `actual=${source}\n` +
        `reference=${referencePath}`
    )
    return stats
}

function visualMatchSummary(stats) {
    return `blockLuminanceRmse=${stats.blockLuminanceRmse.toFixed(3)}, ` +
        `flippedBlockLuminanceRmse=${stats.flippedBlockLuminanceRmse.toFixed(3)}, ` +
        `channelStdDelta=${stats.channelStdDelta.toFixed(3)}`
}

function loadReferencePng(referencePath) {
    assert.ok(
        fs.existsSync(referencePath),
        `Missing spawnpoint reference capture: ${referencePath}`
    )
    return PNG.sync.read(fs.readFileSync(referencePath))
}

function mirrorRatio(png, axis) {
    let width
    let height
    let first
    let mirrored
    let direct

    if (axis === 'horizontal') {
        width = png.width
        height = Math.floor(png.height / 2)
        first = new PNG({ width, height })
        mirrored = new PNG({ width, height })
        direct = new PNG({ width, height })
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const dst = (y * width + x) * 4
                const top = (y * png.width + x) * 4
                const bottomDirect = ((png.height - height + y) * png.width + x) * 4
                const bottomMirrored = ((png.height - 1 - y) * png.width + x) * 4
                first.data.set(png.data.subarray(top, top + 4), dst)
                direct.data.set(png.data.subarray(bottomDirect, bottomDirect + 4), dst)
                mirrored.data.set(png.data.subarray(bottomMirrored, bottomMirrored + 4), dst)
            }
        }
    } else {
        width = Math.floor(png.width / 2)
        height = png.height
        first = new PNG({ width, height })
        mirrored = new PNG({ width, height })
        direct = new PNG({ width, height })
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const dst = (y * width + x) * 4
                const left = (y * png.width + x) * 4
                const rightDirect = (y * png.width + (png.width - width + x)) * 4
                const rightMirrored = (y * png.width + (png.width - 1 - x)) * 4
                first.data.set(png.data.subarray(left, left + 4), dst)
                direct.data.set(png.data.subarray(rightDirect, rightDirect + 4), dst)
                mirrored.data.set(png.data.subarray(rightMirrored, rightMirrored + 4), dst)
            }
        }
    }

    return meanSquaredError(first, mirrored) / meanSquaredError(first, direct)
}

// A blank frame makes both mean-squared-error terms zero, so every ratio comes
// out NaN and every `< 0.49` comparison is false -- i.e. a dead render would
// report "not mirrored" and pass. Carry the variance so the caller can reject
// that case explicitly.
export function frameVariance(png) {
    let sum = 0
    let sumSq = 0
    let n = 0
    for (let i = 0; i < png.data.length; i += 4) {
        for (let c = 0; c < 3; c++) {
            const v = png.data[i + c]
            sum += v
            sumSq += v * v
            n++
        }
    }
    if (n === 0) return 0
    const mean = sum / n
    return sumSq / n - mean * mean
}

export function mirrorStats(png) {
    const horizontalRatio = mirrorRatio(png, 'horizontal')
    const verticalRatio = mirrorRatio(png, 'vertical')
    const mirrored = horizontalRatio < 0.49 && (verticalRatio - horizontalRatio) > 0.05
    return { horizontalRatio, verticalRatio, mirrored, variance: frameVariance(png) }
}

function mirrorMessage(stats, source) {
    return `WGSL vertical mirroring detected for provided spawnpoint program.
horizontalRatio=${stats.horizontalRatio.toFixed(3)}
verticalRatio=${stats.verticalRatio.toFixed(3)}
screenshot=${source}`
}

function analyzeImageFile(file) {
    const png = PNG.sync.read(fs.readFileSync(file))
    return mirrorStats(png)
}

function runImageMode(mode, file) {
    assert.ok(file, `${mode} requires a PNG path`)
    const source = path.resolve(file)
    const stats = analyzeImageFile(source)

    if (mode === '--expect-mirrored') {
        assert.equal(stats.mirrored, true, `expected detector to catch vertical mirroring.
horizontalRatio=${stats.horizontalRatio.toFixed(3)}
verticalRatio=${stats.verticalRatio.toFixed(3)}
screenshot=${source}`)
        console.log(`PASS: detector caught vertical mirroring in ${source}`)
        console.log(`horizontalRatio=${stats.horizontalRatio.toFixed(3)}`)
        console.log(`verticalRatio=${stats.verticalRatio.toFixed(3)}`)
        return
    }

    assert.equal(stats.mirrored, false, mirrorMessage(stats, source))
    console.log(`PASS: no vertical mirroring detected in ${source}`)
    console.log(`horizontalRatio=${stats.horizontalRatio.toFixed(3)}`)
    console.log(`verticalRatio=${stats.verticalRatio.toFixed(3)}`)
}

function runCompareReferenceMode(file) {
    assert.ok(file && !file.startsWith('-'), '--compare-reference requires a PNG path')
    const source = path.resolve(file)
    const explicitReference = argValue('--reference', null)
    if (hasArg('--reference')) {
        assert.ok(explicitReference && !explicitReference.startsWith('-'), '--reference requires a PNG path')
    }
    const backend = hasArg('--webgl') ? 'WebGL2' : 'WebGPU'
    const referencePath = explicitReference ? path.resolve(explicitReference) : defaultReferencePath(backend)
    const actualPng = PNG.sync.read(fs.readFileSync(source))
    const stats = mirrorStats(actualPng)
    assert.ok(
        stats.variance > 1,
        `render produced a blank frame (variance ${stats.variance.toFixed(4)}); ${source}`
    )
    assert.equal(stats.mirrored, false, mirrorMessage(stats, source))
    const referencePng = loadReferencePng(referencePath)
    const refStats = assertMatchesReference(actualPng, referencePng, { source, referencePath })
    console.log(`PASS: spawnpoint output matches reference capture (${backend})`)
    console.log(visualMatchSummary(refStats))
    console.log(`reference=${referencePath}`)
}

export function spawnpointBrowserOptions(platform = process.platform) {
    const args = ['--enable-unsafe-webgpu', '--enable-webgpu-developer-features']
    if (platform === 'win32') {
        // Bundled headless Chromium can expose only a software adapter on Windows.
        // Installed Chrome supports hardware WebGPU and ANGLE D3D11 for WebGL2.
        return { headless: true, channel: 'chrome', args: [...args, '--use-angle=d3d11'] }
    }
    // Keep the headed adapter where headless attachment limits can be too low.
    return { headless: false, args }
}

async function main() {
    const { chromium } = await import('playwright')
    const useAccumulation = hasArg('--accumulate')
    const diagnoseTextures = hasArg('--diagnose-textures')
    const useWebGL = hasArg('--webgl')
    const frameCount = Number.parseInt(argValue('--frames', '3600'), 10)
    const chunkSize = Number.parseInt(argValue('--chunk', '300'), 10)
    const dsl = useAccumulation ? withMotionBlurAccumulator(BASE_DSL) : BASE_DSL
    const expectedBackend = useWebGL ? 'WebGL2' : 'WebGPU'

    const server = await startServer()
    activeServer = server
    const port = server.address().port
    const browser = await chromium.launch(spawnpointBrowserOptions())
    activeBrowser = browser

    try {
        const page = await browser.newPage({
            viewport: { width: 1024, height: 1024 },
            deviceScaleFactor: 1
        })
        const errors = []
        page.on('console', (message) => {
            if (message.type() === 'error') errors.push(message.text())
        })
        page.on('pageerror', (error) => errors.push(error.stack || error.message))

        await page.goto(`http://127.0.0.1:${port}/spawnpoint.html`, {
            waitUntil: 'domcontentloaded',
            timeout: 30000
        })
        await page.waitForFunction(() => !!window.initSpawnpointWgsl, null, { timeout: 30000 })

        const result = await page.evaluate(
            ({ dsl, preferWebGPU }) => window.initSpawnpointWgsl(dsl, preferWebGPU),
            { dsl, preferWebGPU: !useWebGL }
        )
        assert.equal(result.ok, true, result.json || result.message || 'WGSL render failed')
        assert.equal(result.backend, expectedBackend, `expected ${expectedBackend} backend, got ${result.backend}`)
        assert.deepEqual(result.effects, expectedEffects(useAccumulation))
        assert.equal(result.blits, 1, 'provided program must contain exactly one write(o0) blit')
        assert.deepEqual(errors, [], `browser errors: ${errors.join('\n')}`)

        for (let rendered = 0; rendered < frameCount; rendered += chunkSize) {
            const framesThisChunk = Math.min(chunkSize, frameCount - rendered)
            const chunk = await page.evaluate((frames) => window.renderSpawnpointWgslChunk(frames), framesThisChunk)
            assert.equal(chunk.ok, true, chunk.json || chunk.message || 'WGSL render chunk failed')
        }

        await page.waitForTimeout(250)
        const screenshot = await page.screenshot({
            type: 'png',
            clip: { x: 0, y: 0, width: 1024, height: 1024 },
            timeout: 60000
        })
        fs.mkdirSync(outDir, { recursive: true })
        const file = path.join(
            outDir,
            useAccumulation
                ? `spawnpoint-${expectedBackend.toLowerCase()}-motionblur-${frameCount}f.png`
                : `spawnpoint-${expectedBackend.toLowerCase()}-${frameCount}f.png`
        )
        fs.writeFileSync(file, screenshot)

        const png = PNG.sync.read(screenshot)
        const stats = mirrorStats(png)

        if (diagnoseTextures) {
            const textureStats = await page.evaluate(() => window.dumpSpawnpointWgslTextureStats())
            console.log(JSON.stringify({
                screenshot: file,
                screenshotStats: stats,
                ...textureStats
            }, null, 2))
            return
        }

        // A device-lost or crashed render during the frame loop would otherwise
        // reach the mirror check as a blank frame and silently pass.
        assert.deepEqual(errors, [], `browser errors during render: ${errors.join('\n')}`)
        assert.ok(
            stats.variance > 1,
            `render produced a blank frame (variance ${stats.variance.toFixed(4)}); ${file}`
        )

        assert.equal(
            stats.mirrored,
            false,
            mirrorMessage(stats, file)
        )

        const explicitReference = argValue('--reference', null)
        const shouldCheckReference = Boolean(explicitReference) || (!useAccumulation && frameCount === 3600)
        if (shouldCheckReference) {
            const referencePath = explicitReference
                ? path.resolve(explicitReference)
                : defaultReferencePath(expectedBackend)
            const referencePng = loadReferencePng(referencePath)
            const refStats = assertMatchesReference(png, referencePng, { source: file, referencePath })
            console.log(
                `PASS: provided spawnpoint ${expectedBackend} output matches reference after ${frameCount} frames ` +
                `(${visualMatchSummary(refStats)}, reference=${path.relative(repoRoot, referencePath)})`
            )
        } else {
            console.log(`PASS: provided spawnpoint WGSL output is not vertically mirrored after ${frameCount} frames`)
        }
    } finally {
        await browser.close()
        await new Promise((resolve) => server.close(resolve))
    }
}

const VALUE_FLAGS = new Set(['--analyze-image', '--expect-mirrored', '--compare-reference', '--reference', '--frames', '--chunk'])
const BOOLEAN_FLAGS = new Set(['--webgl', '--accumulate', '--diagnose-textures'])

function validateCliArgs(argv) {
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]
        if (VALUE_FLAGS.has(arg)) {
            const next = argv[i + 1]
            assert.ok(next && !next.startsWith('-'), `${arg} requires a value`)
            i++
        } else if (!BOOLEAN_FLAGS.has(arg)) {
            throw new Error(`Unknown CLI argument: ${arg}`)
        }
    }
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === __filename
if (isDirectRun) {
    try {
        validateCliArgs(process.argv.slice(2))
    } catch (error) {
        console.error(error)
        process.exit(1)
    }
    if (hasArg('--analyze-image')) {
        try {
            runImageMode('--analyze-image', argValue('--analyze-image', null))
        } catch (error) {
            console.error(error)
            process.exit(1)
        }
    } else if (hasArg('--expect-mirrored')) {
        try {
            runImageMode('--expect-mirrored', argValue('--expect-mirrored', null))
        } catch (error) {
            console.error(error)
            process.exit(1)
        }
    } else if (hasArg('--compare-reference')) {
        try {
            runCompareReferenceMode(argValue('--compare-reference', null))
        } catch (error) {
            console.error(error)
            process.exit(1)
        }
    } else {
        main().catch((error) => {
            console.error(error)
            process.exit(1)
        })
    }
}
