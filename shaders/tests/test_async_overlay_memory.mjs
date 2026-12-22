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
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright'
import { PNG } from 'pngjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '../..')
const effectsDir = process.env.SHADE_EFFECTS_DIR
if (!effectsDir) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')
process.env.SHADE_PROJECT_ROOT = repoRoot

const { acquireServer, releaseServer } = await import(
    pathToFileURL(path.join(repoRoot, 'vendor/shade-mcp/harness/index.js')).href
)

const MAX_GPU_RSS_MB = 512
const HARD_TREE_CAP_MB = 2048

function readLinuxGpuRssComponents(gpuPids) {
    if (process.platform !== 'linux' || gpuPids.length === 0) return null
    let vmRssKb = 0
    let anonKb = 0
    let fileKb = 0
    let shmemKb = 0
    for (const pid of gpuPids) {
        let status
        try {
            status = fs.readFileSync(`/proc/${pid}/status`, 'utf8')
        } catch {
            return null
        }
        const readKb = (field) => {
            const match = status.match(new RegExp(`^${field}:\\s+(\\d+)\\s+kB$`, 'm'))
            return match ? Number(match[1]) : NaN
        }
        const vm = readKb('VmRSS')
        const anon = readKb('RssAnon')
        const file = readKb('RssFile')
        const shmem = readKb('RssShmem')
        if (!Number.isFinite(vm) || !Number.isFinite(anon) || !Number.isFinite(file) || !Number.isFinite(shmem)) {
            return null
        }
        vmRssKb += vm
        anonKb += anon
        fileKb += file
        shmemKb += shmem
    }
    const toMb = (kb) => Math.round((kb / 1024) * 100) / 100
    return {
        vmRssMb: toMb(vmRssKb),
        anonMb: toMb(anonKb),
        fileMb: toMb(fileKb),
        shmemMb: toMb(shmemKb)
    }
}

function snapshotBrowserTree(rootPid = process.pid, { includeComponents = false } = {}) {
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
    const gpuPids = []
    for (const row of rows) {
        if (!descendants.has(row.pid)) continue
        if (!/chrom|headless/i.test(row.cmd)) continue
        pids.push(row.pid)
        treeMb += row.rssMb
        if (/--type=gpu-process\b/.test(row.cmd)) {
            gpuMb += row.rssMb
            gpuPids.push(row.pid)
        }
    }
    return {
        treeMb: Math.round(treeMb * 100) / 100,
        gpuMb: Math.round(gpuMb * 100) / 100,
        gpuComponents: includeComponents ? readLinuxGpuRssComponents(gpuPids) : null,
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
    basePath: '${baseUrl}', useBundles: true, bundlePath: '${baseUrl}/effects',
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

    await renderer.render(0)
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

    const sample = (includeComponents = false) => {
        if (stopped) return null
        const snap = snapshotBrowserTree(process.pid, { includeComponents })
        if (snap.gpuMb > peakGpuMb) peakGpuMb = snap.gpuMb
        if (snap.treeMb > peakTreeMb) peakTreeMb = snap.treeMb
        if (snap.treeMb >= HARD_TREE_CAP_MB) {
            capHit = true
            killPids(snap.pids)
        }
        return snap
    }

    const timer = setInterval(() => sample(false), 1000)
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
    basePath: '${baseUrl}', useBundles: true, bundlePath: '${baseUrl}/effects',
    preferWebGPU: false
})
await renderer.loadManifest()
await renderer.loadEffects(['synth/solid', 'filter/fibers', 'filter/scratches', 'filter/strayHair'])

const px = new Uint8Array(4)
window.compileAndRender = async (dsl) => {
    await renderer.compile(dsl)
    renderer.stop()
    await renderer.render(0)
    const gl = renderer.pipeline.backend.gl
    if (gl) {
        gl.finish()
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px)
    }
    await new Promise(resolve => requestAnimationFrame(resolve))
    const backend = renderer.pipeline?.backend
    const debugInfo = gl?.getExtension?.('WEBGL_debug_renderer_info')
    return {
        backendName: backend?.getName?.() || 'unknown',
        adapter: gl ? {
            vendor: gl.getParameter(gl.VENDOR),
            renderer: gl.getParameter(gl.RENDERER),
            unmaskedVendor: debugInfo ? gl.getParameter(debugInfo.UNMASKED_VENDOR_WEBGL) : null,
            unmaskedRenderer: debugInfo ? gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) : null
        } : null,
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
        // caches and ANGLE allocator slabs stabilize before measuring.
        const warmupCompiles = programs.length * 12
        const measuredCompiles = programs.length * 8
        let adapterInfo = null
        for (let i = 0; i < warmupCompiles; i++) {
            const step = await page.evaluate(d => window.compileAndRender(d), programs[i % programs.length].dsl)
            assert.equal(step.backendName, 'WebGL2')
            if (!adapterInfo && step.adapter) adapterInfo = step.adapter
            sample(false)
        }

        const useLinuxComponents = process.platform === 'linux'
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
            const snap = sample(useLinuxComponents)
            assert.ok(snap, `repeated-compiles cycle ${i + 1}: missing RSS sample`)
            if (useLinuxComponents) {
                assert.ok(snap.gpuComponents, `repeated-compiles cycle ${i + 1}: missing Linux /proc GPU RSS components`)
            }
            cycles.push({
                compile: warmupCompiles + i + 1,
                effect: prog.name,
                gpuMb: snap.gpuMb,
                gpuAnonMb: snap.gpuComponents?.anonMb ?? null,
                gpuShmemMb: snap.gpuComponents?.shmemMb ?? null,
                gpuFileMb: snap.gpuComponents?.fileMb ?? null,
                treeMb: snap.treeMb,
                resources: step.resources
            })
        }

        await new Promise(resolve => setTimeout(resolve, 1000))
        const quiescenceSnap = sample(useLinuxComponents)
        assert.ok(quiescenceSnap, 'repeated-compiles quiescence: missing RSS sample')
        if (useLinuxComponents) {
            assert.ok(quiescenceSnap.gpuComponents, 'repeated-compiles quiescence: missing Linux /proc GPU RSS components')
        }

        const median = (values) => {
            const sorted = [...values].sort((a, b) => a - b)
            const mid = Math.floor(sorted.length / 2)
            return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
        }
        const plateauMetric = useLinuxComponents ? 'RssAnon' : 'VmRSS'
        const plateauValues = useLinuxComponents ? cycles.map(c => c.gpuAnonMb) : cycles.map(c => c.gpuMb)
        const quiescencePlateauMb = useLinuxComponents ? quiescenceSnap.gpuComponents.anonMb : quiescenceSnap.gpuMb
        const minGpuMb = Math.min(...plateauValues)
        const maxGpuMb = Math.max(...plateauValues)
        const spanMb = maxGpuMb - minGpuMb
        const half = Math.floor(plateauValues.length / 2)
        const earlyMedianMb = median(plateauValues.slice(0, half))
        const lateMedianMb = median(plateauValues.slice(half))
        const medianDeltaMb = lateMedianMb - earlyMedianMb
        const quiescenceDeltaMb = quiescencePlateauMb - lateMedianMb
        const n = plateauValues.length
        const meanX = (n - 1) / 2
        const meanY = plateauValues.reduce((sum, v) => sum + v, 0) / n
        let covXY = 0
        let varX = 0
        for (let i = 0; i < n; i++) {
            const dx = i - meanX
            covXY += dx * (plateauValues[i] - meanY)
            varX += dx * dx
        }
        const slopeMbPerCompile = covXY / varX

        const elapsedSec = ((Date.now() - started) / 1000).toFixed(2)
        const perCycleLog = cycles
            .map(c => useLinuxComponents
                ? `#${c.compile}(${c.effect}):anon=${c.gpuAnonMb.toFixed(2)}MB,shmem=${c.gpuShmemMb.toFixed(2)}MB,file=${c.gpuFileMb.toFixed(2)}MB,gpu=${c.gpuMb.toFixed(2)}MB,tree=${c.treeMb.toFixed(2)}MB`
                : `#${c.compile}(${c.effect}):gpu=${c.gpuMb.toFixed(2)}MB,tree=${c.treeMb.toFixed(2)}MB`)
            .join(' ')
        if (adapterInfo) {
            console.log(`  webgl2 adapter: ${JSON.stringify(adapterInfo)}`)
        }
        console.log(`  retained resources (invariant across ${measuredCompiles} compiles): ${JSON.stringify(baselineResources)}`)
        console.log(`  stabilized compiles (${warmupCompiles + 1}..${warmupCompiles + measuredCompiles}): ${perCycleLog}`)
        if (useLinuxComponents) {
            const qc = quiescenceSnap.gpuComponents
            console.log(
                `  quiescence (+1.0s): anon=${qc.anonMb.toFixed(2)}MB shmem=${qc.shmemMb.toFixed(2)}MB ` +
                `file=${qc.fileMb.toFixed(2)}MB gpu=${quiescenceSnap.gpuMb.toFixed(2)}MB ` +
                `tree=${quiescenceSnap.treeMb.toFixed(2)}MB deltaVsLateMed(${plateauMetric})=${quiescenceDeltaMb.toFixed(2)}MB`
            )
        } else {
            console.log(`  quiescence (+1.0s): gpu=${quiescenceSnap.gpuMb.toFixed(2)}MB tree=${quiescenceSnap.treeMb.toFixed(2)}MB deltaVsLateMed=${quiescenceDeltaMb.toFixed(2)}MB`)
        }
        assert.equal(capHit, false, `repeated-compiles hit hard ${HARD_TREE_CAP_MB} MB tree cap`)
        assert.ok(peakGpuMb < MAX_GPU_RSS_MB, `repeated-compiles GPU RSS peaked at ${peakGpuMb.toFixed(2)} MB (limit ${MAX_GPU_RSS_MB} MB)`)
        assert.ok(spanMb <= 4, `repeated-compiles GPU ${plateauMetric} span ${spanMb.toFixed(2)} MB exceeded 4.0 MB stabilized bound`)
        assert.ok(medianDeltaMb <= 1.5, `repeated-compiles GPU ${plateauMetric} late-vs-early median delta ${medianDeltaMb.toFixed(2)} MB exceeded 1.5 MB stabilized bound`)
        assert.ok(slopeMbPerCompile <= 0.05, `repeated-compiles GPU ${plateauMetric} slope ${slopeMbPerCompile.toFixed(4)} MB/compile exceeded 0.05 MB/compile sustained-growth limit`)
        assert.ok(quiescenceDeltaMb <= 2, `repeated-compiles post-quiescence GPU ${plateauMetric} rose ${quiescenceDeltaMb.toFixed(2)} MB above late median`)

        let shmemSummary = ''
        if (useLinuxComponents) {
            // Bound Chromium's memfd presentation SharedImage pool (4 RGBA8
            // frames + 2 MiB IPC headroom), allow at most one single-frame
            // swapchain step (coalescing contiguous >0.50 MB deltas when one
            // buffer faults across adjacent samples), and cap step-adjusted
            // upward drift at 1 MiB.
            const frameRgba8Mb = (width * height * 4) / (1024 * 1024)
            const shmemPoolMaxMb = 4 * frameRgba8Mb + 2
            const shmemFrameStepMinMb = frameRgba8Mb * 0.9
            const shmemFrameStepMaxMb = frameRgba8Mb + 0.5
            const shmemAdjustedDriftMaxMb = 1
            const shmemSeries = [...cycles.map(c => c.gpuShmemMb), quiescenceSnap.gpuComponents.shmemMb]
            const maxShmemMb = Math.max(...shmemSeries)
            const shmemStepBursts = []
            for (let i = 1; i < shmemSeries.length; i++) {
                const deltaMb = shmemSeries[i] - shmemSeries[i - 1]
                if (deltaMb <= 0.5) continue
                const prev = shmemStepBursts[shmemStepBursts.length - 1]
                if (prev && i === prev.endIndex + 1) {
                    prev.endIndex = i
                    prev.deltaMb += deltaMb
                    prev.parts.push({ index: i, deltaMb })
                } else {
                    shmemStepBursts.push({
                        startIndex: i,
                        endIndex: i,
                        deltaMb,
                        parts: [{ index: i, deltaMb }]
                    })
                }
            }
            const formatBurst = (burst) => burst.parts.length === 1
                ? `+${burst.deltaMb.toFixed(2)}MB@idx${burst.startIndex}`
                : `+${burst.deltaMb.toFixed(2)}MB@idx${burst.startIndex}-${burst.endIndex}(${burst.parts.map(p => `+${p.deltaMb.toFixed(2)}MB@idx${p.index}`).join(',')})`
            assert.ok(
                maxShmemMb <= shmemPoolMaxMb,
                `repeated-compiles GPU RssShmem peaked at ${maxShmemMb.toFixed(2)} MB ` +
                `(limit ${shmemPoolMaxMb.toFixed(2)} MB = 4x${frameRgba8Mb.toFixed(2)} MB presentation buffers + 2.00 MB IPC headroom)`
            )
            assert.ok(
                shmemStepBursts.length <= 1,
                `repeated-compiles GPU RssShmem had ${shmemStepBursts.length} step bursts > 0.50 MB ` +
                `(${shmemStepBursts.map(formatBurst).join(', ')}; at most 1 swapchain step permitted)`
            )
            let adjustedShmem = shmemSeries
            if (shmemStepBursts.length === 1) {
                const burst = shmemStepBursts[0]
                assert.ok(
                    burst.parts.length <= 2,
                    `repeated-compiles GPU RssShmem single step burst ${formatBurst(burst)} spanned ${burst.parts.length} samples ` +
                    `(at most 2 adjacent samples permitted for one split presentation buffer fault)`
                )
                assert.ok(
                    burst.deltaMb >= shmemFrameStepMinMb && burst.deltaMb <= shmemFrameStepMaxMb,
                    `repeated-compiles GPU RssShmem single step burst ${formatBurst(burst)} outside single presentation buffer range ` +
                    `[${shmemFrameStepMinMb.toFixed(2)}, ${shmemFrameStepMaxMb.toFixed(2)}] MB`
                )
                const subtractedByIndex = new Map()
                let cumulative = 0
                for (const part of burst.parts) {
                    cumulative += part.deltaMb
                    subtractedByIndex.set(part.index, cumulative)
                }
                adjustedShmem = shmemSeries.map((v, i) => {
                    if (i < burst.startIndex) return v
                    if (i <= burst.endIndex) return v - subtractedByIndex.get(i)
                    return v - burst.deltaMb
                })
            }
            let minSoFar = adjustedShmem[0]
            let shmemAdjustedDriftMb = 0
            for (const v of adjustedShmem) {
                if (v < minSoFar) minSoFar = v
                else if (v - minSoFar > shmemAdjustedDriftMb) shmemAdjustedDriftMb = v - minSoFar
            }
            assert.ok(
                shmemAdjustedDriftMb <= shmemAdjustedDriftMaxMb,
                `repeated-compiles GPU RssShmem step-adjusted upward drift ${shmemAdjustedDriftMb.toFixed(2)} MB exceeded ${shmemAdjustedDriftMaxMb.toFixed(2)} MB bound`
            )
            shmemSummary = ` maxShmem=${maxShmemMb.toFixed(2)}MB shmemAdjDrift=${shmemAdjustedDriftMb.toFixed(2)}MB shmemSteps=${shmemStepBursts.length}`
        }

        console.log(
            `PASS webgl2-1920x1080-repeated-compiles: elapsed=${elapsedSec}s warmup=${warmupCompiles} measured=${measuredCompiles} ` +
            `metric=${plateauMetric} min=${minGpuMb.toFixed(2)}MB max=${maxGpuMb.toFixed(2)}MB span=${spanMb.toFixed(2)}MB ` +
            `earlyMed=${earlyMedianMb.toFixed(2)}MB lateMed=${lateMedianMb.toFixed(2)}MB ` +
            `medDelta=${medianDeltaMb.toFixed(2)}MB slope=${slopeMbPerCompile.toFixed(4)}MB/compile` +
            `${shmemSummary} peakGpu=${peakGpuMb.toFixed(2)}MB peakTree=${peakTreeMb.toFixed(2)}MB`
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
