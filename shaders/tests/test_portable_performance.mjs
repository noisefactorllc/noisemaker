import assert from 'node:assert/strict'
import { test } from 'node:test'

test('performance comparison uses the median and median absolute deviation of exactly five runs', async () => {
    const { summarizeFive } = await import('./portable-performance.mjs')
    assert.deepEqual(summarizeFive([12, 8, 10, 11, 9]), { median: 10, mad: 1 })
    assert.deepEqual(summarizeFive([0, 0, 0, 0, 0]), { median: 0, mad: 0 })
    for (const values of [[1, 2, 3, 4], [1, 2, 3, 4, 5, 6], [1, 2, NaN, 4, 5], [1, 2, Infinity, 4, 5], [1, 2, -1, 4, 5]]) {
        assert.throws(() => summarizeFive(values), /five finite nonnegative/)
    }
})

test('a timing regression must exceed both ten percent and three reference MADs', async () => {
    const { compareMetric } = await import('./portable-performance.mjs')
    const reference = [8, 9, 10, 11, 12]
    assert.equal(compareMetric(reference, [14, 14, 14, 14, 14]).regression, true)
    assert.equal(compareMetric(reference, [11.2, 11.2, 11.2, 11.2, 11.2]).regression, false)
    assert.equal(compareMetric(reference, [13, 13, 13, 13, 13]).regression, false)
    assert.equal(compareMetric([100, 101, 102, 103, 104], [107, 107, 107, 107, 107]).regression, false)
    assert.equal(compareMetric(reference, [5, 5, 5, 5, 5]).regression, false)
})

test('frame rate uses the opposite direction and zero reference allocations remain measurable', async () => {
    const { compareMetric } = await import('./portable-performance.mjs')
    assert.equal(compareMetric([98, 99, 100, 101, 102], [80, 80, 80, 80, 80], { higherIsBetter: true }).regression, true)
    assert.equal(compareMetric([98, 99, 100, 101, 102], [120, 120, 120, 120, 120], { higherIsBetter: true }).regression, false)
    assert.equal(compareMetric([0, 0, 0, 0, 0], [1, 1, 1, 1, 1]).regression, true)
})

test('bundle transfer compares core, effects and total independently so core size cannot hide effect growth', async () => {
    const { compareTransfer } = await import('./portable-performance.mjs')
    const reference = { coreBytes: 1000, effectsBytes: 100, totalBytes: 1100 }
    const compare = (coreBytes, effectsBytes) => compareTransfer(reference, { coreBytes, effectsBytes, totalBytes: coreBytes + effectsBytes })
    assert.deepEqual(compare(1000, 101).effectsBytes, { growthBytes: 1, growth: true, regression: false })
    assert.equal(compare(1000, 110).regression, false)
    assert.equal(compare(1000, 111).effectsBytes.regression, true)
    assert.equal(compare(1000, 111).totalBytes.regression, false)
    assert.equal(compare(1000, 111).regression, true)
    assert.equal(compare(1101, 90).coreBytes.regression, true)
    assert.equal(compare(1101, 90).regression, true)
    assert.equal(compare(900, 90).growth, false)
    assert.throws(() => compare(0, 100), /positive integer/)
    assert.throws(() => compareTransfer(reference, { coreBytes: 1000, effectsBytes: 100, totalBytes: 100 }), /total/)
})

test('texture storage counts all mip levels, array layers and samples without confusing 3D depth', async () => {
    const { textureStorageBytes } = await import('./portable-performance-browser.js')
    assert.equal(textureStorageBytes({ width: 4, height: 4, format: 'rgba16float' }), 128)
    assert.equal(textureStorageBytes({ width: 4, height: 4, depth: 6, format: 'rgba8unorm', mipLevels: 3 }), 504)
    assert.equal(textureStorageBytes({ width: 4, height: 4, depth: 4, dimension: '3d', format: 'r32float', mipLevels: 3 }), 292)
    assert.equal(textureStorageBytes({ width: 4, height: 4, format: 'rgba8unorm', samples: 4 }), 256)
    assert.throws(() => textureStorageBytes({ width: 4, height: 4, format: 'unknown' }), /Unknown texture storage format/)
})

const hardwareAdapter = { vendor: 'test', architecture: 'hardware', device: 'gpu-1', description: '', isFallbackAdapter: false }

function measuredObservations() {
    return ['webgl2', 'webgpu'].flatMap(backend => Array.from({ length: 5 }, (_, run) => ({
        effectId: 'synth/noise', backend, run, caseSha256: 'a'.repeat(64),
        metadata: { backend, gpu: 'test hardware', webgpuAdapter: backend === 'webgpu' ? { ...hardwareAdapter } : null, startupMs: 100 + run, loadRegisterMs: 20 + run,
            overlayInitMs: null, overlayInitCalls: 0 },
        timing: { frameCpuMs: 2 + run, cpuTimeDomain: 'threadTicks', frameGpuMs: 1 + run,
            frameWallMs: 4 + run, framesPerSecond: 100 + run, measuredFrames: 30,
            resources: { textureBytes: 128, bufferBytes: 64, renderbufferBytes: 0 } },
        allocation: { textureAllocations: 0, bufferAllocations: 0, renderbufferAllocations: 0,
            jsAllocationBytesSampled: 8192, jsAllocationSamples: 2 },
        execution: { targetPasses: 103, presentations: 103 },
    })))
}

test('performance evidence requires five distinct real observations for each backend and matching case/hardware', async () => {
    const { collectPerformanceCase } = await import('./portable-performance.mjs')
    const expected = { effectId: 'synth/noise', caseSha256: 'a'.repeat(64), gpu: 'test hardware', measuredFrames: 30 }
    const observations = measuredObservations()
    const result = collectPerformanceCase(observations, expected)
    assert.deepEqual(result.webgl2.frameCpuMs, [2, 3, 4, 5, 6])
    assert.deepEqual(result.webgpu.textureBytes, [128, 128, 128, 128, 128])
    assert.equal(result.webgl2.overlayInitMs, null)
    assert.throws(() => collectPerformanceCase(observations.slice(1), expected), /five distinct/)
    const duplicate = structuredClone(observations)
    duplicate[1].run = 0
    assert.throws(() => collectPerformanceCase(duplicate, expected), /five distinct/)
    for (const mutate of [
        item => { item.metadata.gpu = 'other GPU' },
        item => { item.caseSha256 = 'b'.repeat(64) },
        item => { item.timing.cpuTimeDomain = 'timeTicks' },
        item => { item.timing.measuredFrames = 29 },
        item => { item.execution.targetPasses = 0 },
        item => { item.timing.frameGpuMs = NaN },
        item => { item.metadata.loadRegisterMs = 0 },
        item => { item.metadata.overlayInitMs = 0; item.metadata.overlayInitCalls = 1 },
    ]) {
        const broken = structuredClone(observations)
        mutate(broken[0])
        assert.throws(() => collectPerformanceCase(broken, expected))
    }
})

test('initialization measurement preserves synchronous hooks and captures configured hooks behind the base Effect methods', async () => {
    const { observeEffectInitialization } = await import('./portable-performance-browser.js')
    const { Effect } = await import('../src/runtime/effect.js')
    const plain = new Effect({ name: 'plain', namespace: 'test' })
    const idle = observeEffectInitialization(plain, Effect.prototype)
    plain.onInit()
    await plain.asyncInit({})
    assert.deepEqual(idle, [])
    let initialized = false
    const configured = new Effect({ name: 'configured', namespace: 'test', onInit() { initialized = true }, asyncInit: async () => 17 })
    const records = observeEffectInitialization(configured, Effect.prototype)
    assert.equal(configured.onInit(), undefined)
    assert.equal(initialized, true)
    assert.equal(await configured.asyncInit({}), 17)
    assert.deepEqual(records.map(item => item.hook), ['onInit', 'asyncInit'])
    assert.ok(records.every(item => Number.isFinite(item.ms) && item.ms >= 0))
})

test('reference assembly refuses partial catalogs, duplicate batches and changed browser or measurement methods', async () => {
    const { assemblePerformanceReference, PERFORMANCE_POLICY } = await import('./portable-performance.mjs')
    const source = '1'.repeat(40)
    const make = (id, hash) => ({
        schemaVersion: 1, kind: 'historical-performance-reference', source, webgpuAdapter: { ...hardwareAdapter }, browser: '159.0.8154.6',
        policy: PERFORMANCE_POLICY, method: { measuredFrames: 30 }, instrumentation: { recorder: 'c'.repeat(64) },
        artifacts: { source, manifestSha256: 'd'.repeat(64) }, complete: true, failures: [],
        caseOrder: [id], observations: measuredObservations().map(item => ({ ...item, effectId: id, caseSha256: hash })),
        cases: { [id]: { caseSha256: hash, transfer: { bytes: 100 } } },
    })
    const first = make('synth/noise', 'a'.repeat(64)), second = make('filter/demo', 'b'.repeat(64))
    const expected = { source, gpu: 'test hardware', artifacts: first.artifacts,
        caseHashes: { 'synth/noise': 'a'.repeat(64), 'filter/demo': 'b'.repeat(64) },
        transfers: { 'synth/noise': { bytes: 100 }, 'filter/demo': { bytes: 100 } } }
    const baseline = assemblePerformanceReference([first, second], expected)
    assert.deepEqual(Object.keys(baseline.cases), ['filter/demo', 'synth/noise'])
    assert.deepEqual(baseline.cases['synth/noise'].webgl2.frameCpuMs, [2, 3, 4, 5, 6])
    assert.throws(() => assemblePerformanceReference([first], expected), /catalog/)
    assert.throws(() => assemblePerformanceReference([first, first, second], expected), /Duplicate/)
    for (const mutate of [
        report => { report.browser = '160.0.1.0' },
        report => { report.source = '2'.repeat(40) },
        report => { report.complete = false },
        report => { report.failures.push({ error: 'blank output' }) },
        report => { report.method.measuredFrames = 31 },
        report => { report.instrumentation.recorder = 'e'.repeat(64) },
        report => { report.cases['filter/demo'].transfer.bytes = 0 },
        report => { report.observations.pop() },
    ]) {
        const broken = structuredClone(second)
        mutate(broken)
        assert.throws(() => assemblePerformanceReference([first, broken], expected))
    }
})

test('WebGPU observations require one verified hardware adapter across every run and reference batch', async () => {
    const { collectPerformanceCase, assemblePerformanceReference, PERFORMANCE_POLICY } = await import('./portable-performance.mjs')
    const expected = { effectId: 'synth/noise', caseSha256: 'a'.repeat(64), gpu: 'test hardware', measuredFrames: 30 }
    for (const info of [null, { ...hardwareAdapter, isFallbackAdapter: true }, { ...hardwareAdapter, description: 'llvmpipe' },
        { ...hardwareAdapter, device: 'different-device' }]) {
        const observations = measuredObservations()
        observations[5].metadata.webgpuAdapter = info
        assert.throws(() => collectPerformanceCase(observations, expected), /adapter/i)
    }
    const report = { schemaVersion: 1, kind: 'historical-performance-reference', source: '1'.repeat(40),
        webgpuAdapter: { ...hardwareAdapter, device: 'other-device' }, browser: 'browser', policy: PERFORMANCE_POLICY,
        method: { measuredFrames: 30 }, instrumentation: {}, artifacts: {}, complete: true, failures: [],
        caseOrder: ['synth/noise'], observations: measuredObservations(),
        cases: { 'synth/noise': { caseSha256: 'a'.repeat(64), transfer: { bytes: 100 } } } }
    assert.throws(() => assemblePerformanceReference([report], { source: report.source, gpu: expected.gpu, artifacts: {},
        caseHashes: { 'synth/noise': expected.caseSha256 }, transfers: { 'synth/noise': { bytes: 100 } } }), /adapter/i)
})
