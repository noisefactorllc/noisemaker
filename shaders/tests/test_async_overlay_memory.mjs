#!/usr/bin/env node
// GAP-126 regression: WebGL2 worm-overlay asyncInit uploads (filter/fibers,
// filter/scratches, filter/strayHair) and direct off-frame
// updateTextureFromSource() calls must stay memory-bounded when no animation
// loop presents frames.
//
// Samples the exact descendant Chromium process tree RSS every second under a
// hard memory cap, asserts GPU-process RSS stays below 512 MB, and confirms
// the paused fibers overlay renders visible strands at 1920x1080.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright'
import { PNG } from 'pngjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '../..')
const effectsDir = path.join(repoRoot, 'shaders', 'effects')

process.env.SHADE_EFFECTS_DIR = effectsDir
process.env.SHADE_PROJECT_ROOT = repoRoot

const { acquireServer, releaseServer } = await import(
    pathToFileURL(path.join(repoRoot, 'vendor/shade-mcp/harness/index.js')).href
)

const MAX_GPU_RSS_MB = 512
const HARD_TREE_CAP_MB = 2048

function snapshotBrowserTree(rootPid = process.pid) {
    const out = execFileSync('ps', ['-axo', 'pid=,ppid=,rss=,command='], {
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024
    })
    const rows = []
    const children = new Map()
    for (const line of out.split('\n')) {
        const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/)
        if (!m) continue
        const pid = Number(m[1])
        const ppid = Number(m[2])
        const rssMb = Number(m[3]) / 1024
        const cmd = m[4]
        rows.push({ pid, ppid, rssMb, cmd })
        if (!children.has(ppid)) children.set(ppid, [])
        children.get(ppid).push(pid)
    }
    const descendants = new Set()
    const stack = [...(children.get(rootPid) || [])]
    while (stack.length > 0) {
        const pid = stack.pop()
        if (descendants.has(pid)) continue
        descendants.add(pid)
        for (const child of children.get(pid) || []) stack.push(child)
    }
    let treeMb = 0
    let gpuMb = 0
    const pids = []
    for (const row of rows) {
        if (!descendants.has(row.pid)) continue
        if (!/chrom|headless/i.test(row.cmd)) continue
        pids.push(row.pid)
        treeMb += row.rssMb
        if (/--type=gpu-process\b/.test(row.cmd)) gpuMb += row.rssMb
    }
    return {
        treeMb: Math.round(treeMb * 100) / 100,
        gpuMb: Math.round(gpuMb * 100) / 100,
        pids
    }
}

function killPids(pids) {
    for (const pid of pids) {
        try { process.kill(pid, 'SIGKILL') } catch { /* already gone */ }
    }
}

function launchArgs() {
    const args = ['--disable-gpu-sandbox']
    if (process.platform === 'darwin') args.push('--use-angle=metal')
    else if (process.platform === 'linux') args.push('--use-angle=egl')
    return args
}

function deviatingFraction(png, baseHex = 0x20) {
    let deviating = 0
    const pixels = png.width * png.height
    for (let i = 0; i < png.data.length; i += 4) {
        const d = Math.max(
            Math.abs(png.data[i] - baseHex),
            Math.abs(png.data[i + 1] - baseHex),
            Math.abs(png.data[i + 2] - baseHex)
        )
        if (d > 16) deviating++
    }
    return deviating / pixels
}

async function runScenario(baseUrl, {
    label,
    width,
    height,
    dsl,
    effects,
    liveRaf = false,
    directUploadBurst = 0,
    verifyPixels = false
}) {
    const browser = await chromium.launch({ headless: true, args: launchArgs() })
    let peakGpuMb = 0
    let peakTreeMb = 0
    let capHit = false
    let stopped = false

    const sample = () => {
        if (stopped) return
        const snap = snapshotBrowserTree()
        if (snap.gpuMb > peakGpuMb) peakGpuMb = snap.gpuMb
        if (snap.treeMb > peakTreeMb) peakTreeMb = snap.treeMb
        if (snap.treeMb >= HARD_TREE_CAP_MB) {
            capHit = true
            killPids(snap.pids)
        }
    }

    const timer = setInterval(sample, 1000)
    const started = Date.now()
    try {
        const page = await browser.newPage({ viewport: { width, height } })
        page.setDefaultTimeout(120000)
        await page.setContent(`<!doctype html>
<meta charset="utf-8">
<style>html, body { margin: 0; overflow: hidden; background: black; }</style>
<canvas id="canvas" width="${width}" height="${height}"></canvas>
<script type="module">
import { CanvasRenderer } from '${baseUrl}/shaders/src/index.js'

const canvas = document.getElementById('canvas')
const renderer = new CanvasRenderer({
    canvas,
    width: ${width},
    height: ${height},
    basePath: '${baseUrl}/shaders',
    preferWebGPU: false
})
await renderer.loadManifest()
await renderer.loadEffects(${JSON.stringify(effects)})

window.runCase = async () => {
    await renderer.compile(${JSON.stringify(dsl)})
    const backendName = renderer.pipeline?.backend?.getName?.() || 'unknown'
    let rafFrames = 0
    if (${liveRaf ? 'true' : 'false'}) {
        renderer.start()
        const tick = () => { rafFrames++; if (!window.__done) requestAnimationFrame(tick) }
        requestAnimationFrame(tick)
    } else {
        renderer.stop()
    }
    await renderer.pipeline.whenAsyncInitsSettled()
    window.__done = true
    renderer.stop()

    if (${directUploadBurst} > 0) {
        const off = document.createElement('canvas')
        off.width = ${width}
        off.height = ${height}
        const ctx = off.getContext('2d', { willReadFrequently: true })
        ctx.fillStyle = '#4488cc'
        ctx.fillRect(0, 0, off.width, off.height)
        for (let i = 0; i < ${directUploadBurst}; i++) {
            renderer.updateTextureFromSource('directStressTex', off)
        }
    }

    renderer.render(0)
    await new Promise(resolve => requestAnimationFrame(resolve))
    return { backendName, rafFrames }
}
</script>`, { waitUntil: 'load' })
        await page.waitForFunction(() => typeof window.runCase === 'function')
        sample()
        const info = await page.evaluate(() => window.runCase())
        sample()

        let devFrac = null
        if (verifyPixels) {
            const handle = await page.$('canvas')
            const png = PNG.sync.read(await handle.screenshot({ type: 'png' }))
            devFrac = deviatingFraction(png)
            assert.ok(devFrac > 0.01,
                `${label}: expected visible fibers overlay pixels, got deviating=${(devFrac * 100).toFixed(3)}%`)
        }

        assert.equal(capHit, false, `${label}: hit hard ${HARD_TREE_CAP_MB} MB tree cap`)
        assert.equal(info.backendName, 'WebGL2', `${label}: expected WebGL2 backend`)
        assert.ok(peakGpuMb < MAX_GPU_RSS_MB,
            `${label}: GPU-process RSS peaked at ${peakGpuMb.toFixed(1)} MB (limit ${MAX_GPU_RSS_MB} MB)`)

        const elapsedSec = ((Date.now() - started) / 1000).toFixed(2)
        console.log(
            `PASS ${label}: backend=${info.backendName} elapsed=${elapsedSec}s ` +
            `peakGpu=${peakGpuMb.toFixed(1)}MB peakTree=${peakTreeMb.toFixed(1)}MB` +
            (devFrac === null ? '' : ` deviating=${(devFrac * 100).toFixed(2)}%`)
        )
    } finally {
        stopped = true
        clearInterval(timer)
        try { await browser.close() } catch { /* killed on cap */ }
        const leftover = snapshotBrowserTree().pids
        if (leftover.length > 0) killPids(leftover)
    }
}

async function runRepeatedCompileScenario(baseUrl) {
    const width = 1920
    const height = 1080
    const browser = await chromium.launch({ headless: true, args: launchArgs() })
    let peakGpuMb = 0
    let peakTreeMb = 0
    let capHit = false
    let stopped = false

    const sample = () => {
        if (stopped) return null
        const snap = snapshotBrowserTree()
        if (snap.gpuMb > peakGpuMb) peakGpuMb = snap.gpuMb
        if (snap.treeMb > peakTreeMb) peakTreeMb = snap.treeMb
        if (snap.treeMb >= HARD_TREE_CAP_MB) {
            capHit = true
            killPids(snap.pids)
        }
        return snap
    }

    const timer = setInterval(sample, 1000)
    const started = Date.now()
    try {
        const page = await browser.newPage({ viewport: { width, height } })
        page.setDefaultTimeout(120000)
        await page.setContent(`<!doctype html>
<meta charset="utf-8">
<style>html, body { margin: 0; overflow: hidden; background: black; }</style>
<canvas id="canvas" width="${width}" height="${height}"></canvas>
<script type="module">
import { CanvasRenderer } from '${baseUrl}/shaders/src/index.js'

const canvas = document.getElementById('canvas')
const renderer = new CanvasRenderer({
    canvas,
    width: ${width},
    height: ${height},
    basePath: '${baseUrl}/shaders',
    preferWebGPU: false
})
await renderer.loadManifest()
await renderer.loadEffects(['synth/solid', 'filter/fibers', 'filter/scratches', 'filter/strayHair'])

const px = new Uint8Array(4)
window.compileAndRender = async (dsl) => {
    await renderer.compile(dsl)
    renderer.stop()
    renderer.render(0)
    const gl = renderer.pipeline.backend.gl
    if (gl) {
        gl.finish()
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px)
    }
    await new Promise(resolve => requestAnimationFrame(resolve))
    const backend = renderer.pipeline?.backend
    return {
        backendName: backend?.getName?.() || 'unknown',
        resources: {
            programs: backend?.programs?.size ?? -1,
            cachedPrograms: backend?._programCache?.size ?? -1,
            textures: backend?.textures?.size ?? -1,
            fbos: backend?.fbos?.size ?? -1,
            depthBuffers: backend?.depthBuffers?.size ?? -1,
            surfaces: renderer.pipeline?.surfaces?.size ?? -1
        }
    }
}
</script>`, { waitUntil: 'load' })
        await page.waitForFunction(() => typeof window.compileAndRender === 'function')

        const programs = [
            { name: 'fibers', dsl: 'search synth, filter\nsolid(color: #202020).fibers(density: 1, alpha: 1, seed: 1).write(o0)\nrender(o0)' },
            { name: 'scratches', dsl: 'search synth, filter\nsolid(color: #202020).scratches(density: 1, alpha: 1, seed: 2).write(o0)\nrender(o0)' },
            { name: 'strayHair', dsl: 'search synth, filter\nsolid(color: #d0d0d0).strayHair(density: 1, alpha: 1, seed: 3).write(o0)\nrender(o0)' },
        ]
        // Warm up across 12 full overlay cycles (36 compiles) so driver shader
        // caches and ANGLE Metal allocator slabs stabilize before measuring.
        const warmupCompiles = programs.length * 12
        const measuredCompiles = programs.length * 8
        for (let i = 0; i < warmupCompiles; i++) {
            const step = await page.evaluate(d => window.compileAndRender(d), programs[i % programs.length].dsl)
            assert.equal(step.backendName, 'WebGL2')
            sample()
        }

        const cycles = []
        let baselineResources = null
        for (let i = 0; i < measuredCompiles; i++) {
            const prog = programs[i % programs.length]
            const step = await page.evaluate(d => window.compileAndRender(d), prog.dsl)
            assert.equal(step.backendName, 'WebGL2')
            if (!baselineResources) {
                baselineResources = step.resources
            } else {
                assert.deepEqual(
                    step.resources,
                    baselineResources,
                    `repeated-compiles cycle ${i + 1} (${prog.name}): retained WebGL2 resources drifted ` +
                    `from ${JSON.stringify(baselineResources)} to ${JSON.stringify(step.resources)}`
                )
            }
            const snap = sample()
            assert.ok(snap, `repeated-compiles cycle ${i + 1}: missing RSS sample`)
            cycles.push({
                compile: warmupCompiles + i + 1,
                effect: prog.name,
                gpuMb: snap.gpuMb,
                treeMb: snap.treeMb,
                resources: step.resources
            })
        }

        await new Promise(resolve => setTimeout(resolve, 1000))
        const quiescenceSnap = sample()
        assert.ok(quiescenceSnap, 'repeated-compiles quiescence: missing RSS sample')

        const median = (values) => {
            const sorted = [...values].sort((a, b) => a - b)
            const mid = Math.floor(sorted.length / 2)
            return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
        }
        const gpuValues = cycles.map(c => c.gpuMb)
        const minGpuMb = Math.min(...gpuValues)
        const maxGpuMb = Math.max(...gpuValues)
        const spanMb = maxGpuMb - minGpuMb
        const half = Math.floor(gpuValues.length / 2)
        const earlyMedianMb = median(gpuValues.slice(0, half))
        const lateMedianMb = median(gpuValues.slice(half))
        const medianDeltaMb = lateMedianMb - earlyMedianMb
        const quiescenceDeltaMb = quiescenceSnap.gpuMb - lateMedianMb
        const n = gpuValues.length
        const meanX = (n - 1) / 2
        const meanY = gpuValues.reduce((sum, v) => sum + v, 0) / n
        let covXY = 0
        let varX = 0
        for (let i = 0; i < n; i++) {
            const dx = i - meanX
            covXY += dx * (gpuValues[i] - meanY)
            varX += dx * dx
        }
        const slopeMbPerCompile = covXY / varX

        const elapsedSec = ((Date.now() - started) / 1000).toFixed(2)
        const perCycleLog = cycles
            .map(c => `#${c.compile}(${c.effect}):gpu=${c.gpuMb.toFixed(2)}MB,tree=${c.treeMb.toFixed(2)}MB`)
            .join(' ')
        console.log(`  retained resources (invariant across ${measuredCompiles} compiles): ${JSON.stringify(baselineResources)}`)
        console.log(`  stabilized compiles (${warmupCompiles + 1}..${warmupCompiles + measuredCompiles}): ${perCycleLog}`)
        console.log(`  quiescence (+1.0s): gpu=${quiescenceSnap.gpuMb.toFixed(2)}MB tree=${quiescenceSnap.treeMb.toFixed(2)}MB deltaVsLateMed=${quiescenceDeltaMb.toFixed(2)}MB`)
        assert.equal(capHit, false, `repeated-compiles hit hard ${HARD_TREE_CAP_MB} MB tree cap`)
        assert.ok(peakGpuMb < MAX_GPU_RSS_MB, `repeated-compiles GPU RSS peaked at ${peakGpuMb.toFixed(2)} MB (limit ${MAX_GPU_RSS_MB} MB)`)
        assert.ok(spanMb <= 4, `repeated-compiles GPU RSS span ${spanMb.toFixed(2)} MB exceeded 4.0 MB stabilized bound`)
        assert.ok(medianDeltaMb <= 1.5, `repeated-compiles GPU RSS late-vs-early median delta ${medianDeltaMb.toFixed(2)} MB exceeded 1.5 MB stabilized bound`)
        assert.ok(slopeMbPerCompile <= 0.05, `repeated-compiles GPU RSS slope ${slopeMbPerCompile.toFixed(4)} MB/compile exceeded 0.05 MB/compile sustained-growth limit`)
        assert.ok(quiescenceDeltaMb <= 2, `repeated-compiles post-quiescence GPU RSS rose ${quiescenceDeltaMb.toFixed(2)} MB above late median`)
        console.log(
            `PASS webgl2-1920x1080-repeated-compiles: elapsed=${elapsedSec}s warmup=${warmupCompiles} measured=${measuredCompiles} ` +
            `minGpu=${minGpuMb.toFixed(2)}MB maxGpu=${maxGpuMb.toFixed(2)}MB span=${spanMb.toFixed(2)}MB ` +
            `earlyMed=${earlyMedianMb.toFixed(2)}MB lateMed=${lateMedianMb.toFixed(2)}MB ` +
            `medDelta=${medianDeltaMb.toFixed(2)}MB slope=${slopeMbPerCompile.toFixed(4)}MB/compile ` +
            `peakGpu=${peakGpuMb.toFixed(2)}MB peakTree=${peakTreeMb.toFixed(2)}MB`
        )
    } finally {
        stopped = true
        clearInterval(timer)
        try { await browser.close() } catch { /* killed on cap */ }
        const leftover = snapshotBrowserTree().pids
        if (leftover.length > 0) killPids(leftover)
    }
}

async function main() {
    const baseUrl = await acquireServer(undefined, repoRoot, effectsDir)
    try {
        await runScenario(baseUrl, {
            label: 'webgl2-1920x1080-fibers-density-1-stopped',
            width: 1920,
            height: 1080,
            effects: ['synth/solid', 'filter/fibers'],
            dsl: 'search synth, filter\nsolid(color: #202020).fibers(density: 1, alpha: 1, seed: 1).write(o0)\nrender(o0)',
            liveRaf: false,
            verifyPixels: true
        })

        await runScenario(baseUrl, {
            label: 'webgl2-1920x1080-fibers-density-0.13-stopped',
            width: 1920,
            height: 1080,
            effects: ['synth/solid', 'filter/fibers'],
            dsl: 'search synth, filter\nsolid(color: #202020).fibers(density: 0.13, alpha: 1, seed: 7).write(o0)\nrender(o0)',
            liveRaf: false,
            verifyPixels: true
        })

        await runScenario(baseUrl, {
            label: 'webgl2-1024x1024-fibers-density-1-stopped',
            width: 1024,
            height: 1024,
            effects: ['synth/solid', 'filter/fibers'],
            dsl: 'search synth, filter\nsolid(color: #202020).fibers(density: 1, alpha: 1, seed: 1).write(o0)\nrender(o0)',
            liveRaf: false,
            verifyPixels: true
        })

        await runScenario(baseUrl, {
            label: 'webgl2-1920x1080-fibers-density-1-live-raf',
            width: 1920,
            height: 1080,
            effects: ['synth/solid', 'filter/fibers'],
            dsl: 'search synth, filter\nsolid(color: #202020).fibers(density: 1, alpha: 1, seed: 1).write(o0)\nrender(o0)',
            liveRaf: true,
            verifyPixels: true
        })

        await runScenario(baseUrl, {
            label: 'webgl2-1920x1080-scratches-density-1-stopped',
            width: 1920,
            height: 1080,
            effects: ['synth/solid', 'filter/scratches'],
            dsl: 'search synth, filter\nsolid(color: #202020).scratches(density: 1, alpha: 1, seed: 1).write(o0)\nrender(o0)',
            liveRaf: false,
            verifyPixels: false
        })

        await runScenario(baseUrl, {
            label: 'webgl2-1920x1080-strayHair-density-1-stopped',
            width: 1920,
            height: 1080,
            effects: ['synth/solid', 'filter/strayHair'],
            dsl: 'search synth, filter\nsolid(color: #d0d0d0).strayHair(density: 1, alpha: 1, seed: 1).write(o0)\nrender(o0)',
            liveRaf: false,
            verifyPixels: false
        })

        await runScenario(baseUrl, {
            label: 'webgl2-1920x1080-direct-off-frame-upload-burst',
            width: 1920,
            height: 1080,
            effects: ['synth/solid'],
            dsl: 'search synth\nsolid(color: #202020).write(o0)\nrender(o0)',
            liveRaf: false,
            directUploadBurst: 200,
            verifyPixels: false
        })

        // Repeated compiles across all three GPU shader overlays at 1920x1080 must
        // keep GPU-process RSS bounded with no memory growth across compiles.
        await runRepeatedCompileScenario(baseUrl)

        console.log('PASS test_async_overlay_memory')
    } finally {
        await releaseServer()
    }
}

await main()
