#!/usr/bin/env node
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { launchShaderTestBrowser } from './lib/shader-test-browser.mjs'
import { withPageDeadline } from './lib/agreement-browser.mjs'
import { matchesTargetEffectPass } from './lib/shader-parity-attestation.mjs'
import { acquireServer, releaseServer } from '../vendor/shade-mcp/harness/index.js'
import { measureRendererCpu } from '../shaders/tests/portable-performance-cpu.mjs'
import { collectPerformanceCase, PERFORMANCE_POLICY } from '../shaders/tests/portable-performance.mjs'
import { verifyPerformanceArtifacts, performanceTransfer } from '../shaders/tests/portable-performance-artifacts.mjs'
import { extractTarArchive } from './audit-portable-migration.mjs'

const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex')
const helpers = ['shaders/tests/blank.html', 'shaders/tests/portable-performance-case.js',
    'shaders/tests/portable-performance-browser.js', 'shaders/tests/portable-presented-canvas.js']
const dependencies = [...helpers, 'scripts/record-portable-performance-reference.mjs', 'scripts/lib/shader-test-browser.mjs',
    'scripts/lib/agreement-browser.mjs', 'scripts/lib/shader-parity-attestation.mjs',
    'shaders/tests/portable-performance-cpu.mjs', 'shaders/tests/portable-performance.mjs',
    'shaders/tests/portable-performance-artifacts.mjs', 'shaders/tests/fixtures/portable/render-cases.json',
    'shaders/tests/fixtures/portable/catalog-baseline.json']

export const REFERENCE_METHOD = Object.freeze({
    warmupFrames: 10, measuredFrames: 30, heapSamplingInterval: 4096,
    startupMs: 'Source module import through compilation, awaited asynchronous initialization, fixture input upload, declared timeline priming and GPU completion fence. Stops before pixel readbacks, stability sleeps/checks, verification presentation and subsequent warmup.',
    loadRegisterMs: 'CanvasRenderer.loadEffects for the case dependencies: definition import, shader loading, runtime registration, parameter metadata checks, enums and starter registration. This is the legacy equivalent of package loading/validation, never an assumed zero.',
    frameCpuMs: 'Renderer-main-thread CDP Performance TaskDuration in threadTicks over 30 completed frames; excludes GPU query/readback and heap-profiler passes. Does not measure GPU-process or worker CPU.',
    frameGpuMs: 'Separate 30-frame GPU pass: WebGL2 elapsed queries; WebGPU summed render/compute pass timestamps. WebGPU copies and queue idle time are excluded. Compare within one backend only.',
    framesPerSecond: 'Completed-frame throughput with a completion fence per frame, after 10 warmup frames; not display refresh rate.',
    jsAllocationBytesSampled: 'V8 sampled allocation bytes during a separate 30-frame pass, including collected objects; statistical estimate at 4096-byte sampling interval.',
    resourceStorage: 'Live logical texture/buffer/renderbuffer storage after the frame pass, including mip levels/layers/samples; excludes driver/compositor overhead and instrumentation query resources.',
    resourceAllocations: 'Counts of API texture/buffer/renderbuffer object creation during the separate 30-frame allocation pass.',
    overlayInitMs: 'Total target custom onInit and asyncInit hook duration before measurement, including overlay initialization. Inherited no-op hooks are excluded; null means no custom hook, zero may be timer quantization.',
    transfer: 'Exact decoded shipped minified ESM coreBytes, required effect bundles effectsBytes (each once), and their sum totalBytes. Each component is compared independently. Includes per-file hashes and full release checksum-manifest hash; no hypothetical compression estimate.',
    isolation: 'One browser per ordered batch, one fresh page/context per observation; every production request served from the exact archived reference commit. Only measurement helpers and frozen input fixtures are supplied by the collector checkout.',
})

function assertPathString(value, label) {
    if (typeof value !== 'string') {
        throw new TypeError(`${label} must be a string`)
    }
    if (!value.trim()) {
        throw new Error(`${label} must be a non-empty path`)
    }
    if (value.includes('\0')) {
        throw new Error(`${label} must not contain NUL bytes`)
    }
    return value
}

function assertEffectsArray(effects) {
    if (effects === undefined) return undefined
    if (!Array.isArray(effects)) {
        throw new TypeError('effects must be an array of effect IDs')
    }
    for (let i = 0; i < effects.length; i++) {
        if (!Object.hasOwn(effects, i) || typeof effects[i] !== 'string') {
            throw new TypeError('effect IDs must be strings')
        }
        const id = effects[i]
        if (!id.trim()) {
            throw new Error('effect IDs must be non-empty strings')
        }
        if (id.includes('\0')) {
            throw new Error('effect IDs must not contain NUL bytes')
        }
    }
    return effects
}

export function isDirectEntry(argv1 = process.argv[1]) {
    if (typeof argv1 !== 'string' || !argv1) return false
    try {
        return fs.realpathSync(argv1) === fs.realpathSync(fileURLToPath(import.meta.url))
    } catch {
        return path.resolve(argv1) === fileURLToPath(import.meta.url)
    }
}

export function parseReferenceCliArgs(argv = process.argv.slice(2)) {
    if (!Array.isArray(argv)) {
        throw new TypeError('parseReferenceCliArgs requires an argument array')
    }
    for (let i = 0; i < argv.length; i++) {
        if (!Object.hasOwn(argv, i) || typeof argv[i] !== 'string') {
            throw new TypeError('CLI arguments must be strings')
        }
    }
    const { values, tokens } = parseArgs({
        args: argv,
        options: {
            out: { type: 'string' },
            bundles: { type: 'string' },
            effects: { type: 'string' },
        },
        strict: true,
        allowPositionals: false,
        tokens: true,
    })
    const seen = new Set()
    for (const token of tokens) {
        if (token.kind !== 'option') continue
        if (seen.has(token.name)) {
            throw new Error(`Duplicate flag: --${token.name}`)
        }
        seen.add(token.name)
    }
    const output = assertPathString(values.out ?? '', '--out')
    const bundles = assertPathString(values.bundles ?? '', '--bundles')
    let effects
    if (values.effects !== undefined) {
        if (!values.effects.trim()) {
            throw new Error('--effects must be a non-empty comma-separated list of effect IDs')
        }
        if (values.effects.includes('\0')) {
            throw new Error('--effects must not contain NUL bytes')
        }
        effects = values.effects.split(',')
        if (effects.some((id) => !id.trim())) {
            throw new Error('--effects must not contain empty entries')
        }
    }
    return { output, bundles, effects }
}

function isPlainRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

/** Record only the historical reference, in bounded batches selected by --effects. */
export async function recordPerformanceReference(repo, options) {
    assertPathString(repo, 'repo')
    if (!isPlainRecord(options)) {
        throw new TypeError('recordPerformanceReference requires a plain options object')
    }
    const output = ownProp(options, 'output')
    const bundles = ownProp(options, 'bundles')
    const effects = ownProp(options, 'effects')
    assertPathString(output, 'output (--out)')
    assertPathString(bundles, 'bundles (--bundles)')
    assertEffectsArray(effects)
    assert.ok(output && bundles, '--out and --bundles are required')
    const catalog = JSON.parse(fs.readFileSync(path.join(repo, 'shaders/tests/fixtures/portable/catalog-baseline.json')))
    assert.ok(isPlainRecord(catalog), 'catalog-baseline.json must be a JSON object')
    const catalogEffectIds = ownProp(catalog, 'effectIds')
    assert.ok(Array.isArray(catalogEffectIds), 'catalog-baseline.json effectIds must be an array')
    assertEffectsArray(catalogEffectIds)
    const rawCasesFile = JSON.parse(fs.readFileSync(path.join(repo, 'shaders/tests/fixtures/portable/render-cases.json')))
    const cases = isPlainRecord(rawCasesFile) ? ownProp(rawCasesFile, 'cases') : null
    assert.ok(isPlainRecord(cases), 'render-cases.json cases must be a JSON object')
    const ids = effects ?? catalogEffectIds
    assert.ok(ids.length && new Set(ids).size === ids.length && ids.every(id => catalogEffectIds.includes(id) && Object.hasOwn(cases, id) && cases[id]), 'Unknown, duplicate or empty reference effect selection')
    const source = ownProp(catalog, 'sourceSha')
    assert.ok(typeof source === 'string')
    assert.match(source, /^[0-9a-f]{40}$/)
    const artifacts = verifyPerformanceArtifacts(bundles, source, catalogEffectIds)
    const fingerprints = () => Object.fromEntries(dependencies.map(file => [file, digest(fs.readFileSync(path.join(repo, file)))]))
    const instrumentation = fingerprints()
    const unchanged = () => assert.deepEqual(fingerprints(), instrumentation, 'Measurement code or frozen cases changed during collection')
    const report = { schemaVersion: 1, source, kind: 'historical-performance-reference', started: new Date().toISOString(),
        caseOrder: ids, policy: PERFORMANCE_POLICY, method: REFERENCE_METHOD, instrumentation,
        artifacts, observations: [], cases: Object.create(null), failures: [], complete: false }
    const productionFiles = new Map()
    const save = () => {
        report.productionFiles = [...productionFiles.values()].sort((a, b) => a.path.localeCompare(b.path))
        fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n')
    }
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'portable-performance-reference-'))
    const reference = path.join(temporary, 'source')
    let browser, baseUrl, aborted = false
    const abort = () => { aborted = true; void browser?.close().catch(() => {}) }
    for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, abort)
    try {
        fs.mkdirSync(reference)
        const archive = execFileSync('git', ['archive', '--format=tar', source], { cwd: repo, maxBuffer: 1024 * 1024 * 1024 })
        extractTarArchive(archive, reference)
        baseUrl = await acquireServer(0, repo, path.join(repo, 'shaders/effects'))
        browser = await launchShaderTestBrowser()
        report.browser = browser.version()
        console.log(JSON.stringify({ source, browser: report.browser, effectIds: ids }))
        for (const effectId of ids) {
            const caseSha256 = digest(JSON.stringify(cases[effectId]))
            for (const backend of ['webgl2', 'webgpu']) for (let run = 0; run < PERFORMANCE_POLICY.runs; run++) {
                assert.ok(!aborted, 'Reference recording interrupted')
                unchanged()
                const page = await browser.newPage()
                const errors = []
                page.on('pageerror', error => errors.push(error.message))
                page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
                let client, sampling = false
                try {
                    await page.route('**/*', async route => {
                        const url = new URL(route.request().url()), relative = decodeURIComponent(url.pathname).slice(1)
                        if (url.origin !== new URL(baseUrl).origin) { errors.push('Unexpected external request: ' + url.origin); return route.abort() }
                        if (helpers.includes(relative) || relative.startsWith('shaders/tests/fixtures/')) return route.continue()
                        const file = path.resolve(reference, relative)
                        if (!file.startsWith(reference + path.sep) || !fs.existsSync(file)) {
                            errors.push('Missing historical production file: ' + relative)
                            return route.abort()
                        }
                        const body = fs.readFileSync(file)
                        productionFiles.set(relative, { path: relative, bytes: body.length, sha256: digest(body) })
                        await route.fulfill({ status: 200, contentType: file.endsWith('.js') ? 'application/javascript' : file.endsWith('.json') ? 'application/json' : 'text/plain', body })
                    })
                    await page.goto(baseUrl + '/shaders/tests/blank.html')
                    await page.addScriptTag({ content: 'globalThis.matchesPerformanceTarget = ' + matchesTargetEffectPass.toString() })
                    const metadata = await withPageDeadline(page, () => page.evaluate(async args => {
                        const { startPerformanceCase } = await import('./portable-performance-case.js')
                        globalThis.measuredCase = await startPerformanceCase(args)
                        return globalThis.measuredCase.metadata
                    }, { baseUrl, effectId, backendName: backend, renderCase: cases[effectId],
                        warmupFrames: REFERENCE_METHOD.warmupFrames, measuredFrames: REFERENCE_METHOD.measuredFrames }))
                    assert.equal(metadata.gpu, cases[effectId].performance.gpu, 'GPU differs from the frozen case recording machine')
                    if (backend === 'webgpu') {
                        report.webgpuAdapter ??= metadata.webgpuAdapter
                        assert.deepEqual(metadata.webgpuAdapter, report.webgpuAdapter, 'WebGPU adapter changed during collection')
                    }
                    client = await page.context().newCDPSession(page)
                    const cpu = await measureRendererCpu(client, REFERENCE_METHOD.measuredFrames,
                        () => withPageDeadline(page, () => page.evaluate(() => globalThis.measuredCase.measureFrameTiming())))
                    const gpu = await withPageDeadline(page, () => page.evaluate(() => globalThis.measuredCase.measureGpuTiming()))
                    const timing = { ...cpu.result, frameCpuMs: cpu.frameCpuMs, cpuTimeDomain: cpu.cpuTimeDomain, ...gpu }
                    await client.send('HeapProfiler.startSampling', { samplingInterval: REFERENCE_METHOD.heapSamplingInterval,
                        includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true })
                    sampling = true
                    const allocation = await withPageDeadline(page, () => page.evaluate(() => globalThis.measuredCase.measureAllocations()))
                    const { profile } = await client.send('HeapProfiler.stopSampling')
                    sampling = false
                    allocation.jsAllocationBytesSampled = profile.samples.reduce((total, sample) => total + sample.size, 0)
                    allocation.jsAllocationSamples = profile.samples.length
                    const execution = await withPageDeadline(page, () => page.evaluate(() => globalThis.measuredCase.finish()))
                    assert.deepEqual(errors, [], 'Reference browser errors')
                    unchanged()
                    report.observations.push({ effectId, backend, run, caseSha256, metadata, timing, allocation, execution })
                    console.log(JSON.stringify({ effectId, backend, run, gpu: metadata.gpu, frameCpuMs: timing.frameCpuMs, frameGpuMs: timing.frameGpuMs }))
                } catch (error) {
                    report.failures.push({ effectId, backend, run, error: error.stack })
                    throw error
                } finally {
                    if (sampling) await client?.send('HeapProfiler.stopSampling').catch(() => {})
                    await client?.detach().catch(() => {})
                    if (!page.isClosed()) await page.evaluate(() => globalThis.measuredCase?.dispose()).catch(() => {})
                    await page.close()
                    save()
                }
            }
            const observations = report.observations.filter(item => item.effectId === effectId)
            report.cases[effectId] = { caseSha256, transfer: performanceTransfer(artifacts, cases[effectId].effects),
                ...collectPerformanceCase(observations, { effectId, caseSha256, gpu: cases[effectId].performance.gpu, measuredFrames: REFERENCE_METHOD.measuredFrames }) }
            save()
        }
        unchanged()
        assert.deepEqual(Object.keys(report.cases), ids)
        report.complete = true
        return report
    } finally {
        try { await browser?.close() }
        finally {
            if (baseUrl) await releaseServer()
            for (const signal of ['SIGTERM', 'SIGINT']) process.removeListener(signal, abort)
            fs.rmSync(temporary, { recursive: true, force: true })
            report.finished = new Date().toISOString()
            save()
        }
    }
}

if (isDirectEntry()) {
    const parsed = parseReferenceCliArgs()
    await recordPerformanceReference(fileURLToPath(new URL('../', import.meta.url)), parsed)
}
