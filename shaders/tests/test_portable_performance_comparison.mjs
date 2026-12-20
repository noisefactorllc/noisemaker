import assert from 'node:assert/strict'
import { test } from 'node:test'

const five = value => Array(5).fill(value)
const effectIds = ['filter/example', 'synth/example']
function reference() {
    const metrics = { startupMs: five(100), loadRegisterMs: five(10), frameCpuMs: five(2), frameGpuMs: five(3),
        frameWallMs: five(5), framesPerSecond: five(200), textureBytes: five(128), bufferBytes: five(64),
        renderbufferBytes: five(0), textureAllocations: five(0), bufferAllocations: five(0),
        renderbufferAllocations: five(0), jsAllocationBytesSampled: five(4096), overlayInitMs: null }
    return { schemaVersion: 1, source: '15c60822f6c234c994028f668e2b1e4e57909de9', gpu: 'hardware', browser: 'same-browser',
        webgpuAdapter: { vendor: 'test', architecture: 'hardware', device: 'gpu', description: '', isFallbackAdapter: false },
        instrumentation: Object.fromEntries([
            'shaders/tests/blank.html', 'shaders/tests/portable-performance-case.js',
            'shaders/tests/portable-performance-browser.js', 'shaders/tests/portable-presented-canvas.js',
            'scripts/record-portable-performance-reference.mjs', 'scripts/lib/shader-test-browser.mjs',
            'scripts/lib/agreement-browser.mjs', 'scripts/lib/shader-parity-attestation.mjs',
            'shaders/tests/portable-performance-cpu.mjs', 'shaders/tests/portable-performance.mjs',
            'shaders/tests/portable-performance-artifacts.mjs', 'shaders/tests/fixtures/portable/render-cases.json',
            'shaders/tests/fixtures/portable/catalog-baseline.json',
        ].map(file => [file, 'a'.repeat(64)])),
        method: { measuredFrames: 30 }, policy: { runs: 5, fraction: 0.1, deviations: 3 },
        recordingBatches: [[...effectIds]],
        cases: Object.fromEntries(effectIds.map((id, index) => [id, { caseSha256: String(index).repeat(64),
            transfer: { coreBytes: 1000, effectsBytes: 100, totalBytes: 1100 },
            webgl2: structuredClone(metrics), webgpu: structuredClone(metrics) }])) }
}

test('comparison reports all metric regressions, small transfer growth and absolute initialization flags by case/backend', async () => {
    const { comparePerformanceReference } = await import('./portable-performance-comparison.mjs')
    const before = reference(), after = structuredClone(before)
    after.source = '2'.repeat(40)
    after.cases['filter/example'].webgl2.startupMs = five(111)
    after.cases['filter/example'].webgpu.framesPerSecond = five(170)
    after.cases['synth/example'].webgl2.overlayInitMs = five(0.5)
    after.cases['synth/example'].webgpu.textureAllocations = five(1)
    after.cases['filter/example'].transfer = { coreBytes: 1000, effectsBytes: 101, totalBytes: 1101 }
    after.cases['synth/example'].transfer = { coreBytes: 1000, effectsBytes: 111, totalBytes: 1111 }
    const result = comparePerformanceReference(before, after, { effectIds })
    assert.equal(result.pass, false)
    assert.deepEqual(result.effectIds, effectIds)
    assert.deepEqual(result.regressions.map(item => [item.effectId, item.backend, item.metric]), [
        ['filter/example', 'webgl2', 'startupMs'], ['filter/example', 'webgpu', 'framesPerSecond'],
        ['synth/example', 'webgpu', 'textureAllocations'], ['synth/example', null, 'transfer.effectsBytes'],
    ])
    assert.equal(result.transferGrowth.length, 4)
    assert.deepEqual(result.flags.map(item => [item.effectId, item.backend, item.metric, item.candidate]),
        [['synth/example', 'webgl2', 'overlayInitMs', { median: 0.5, mad: 0 }]])
    assert.equal(result.cases['synth/example'].webgl2.overlayInitMs.reference, null)
    assert.equal(result.cases['filter/example'].webgl2.overlayInitMs.flag, false)
})

test('comparison refuses changed methods, hardware, case coverage or missing metrics instead of silently passing', async () => {
    const { comparePerformanceReference } = await import('./portable-performance-comparison.mjs')
    const before = reference()
    assert.equal(comparePerformanceReference(before, structuredClone(before), { effectIds }).pass, true)
    for (const mutate of [
        data => { delete data.cases['synth/example'] },
        data => { data.cases.extra = data.cases['synth/example'] },
        data => { data.cases['synth/example'].caseSha256 = 'c'.repeat(64) },
        data => { data.browser = 'different' },
        data => { data.gpu = 'different' },
        data => { data.webgpuAdapter.device = 'different' },
        data => { data.method.measuredFrames = 29 },
        data => { data.policy.fraction = 0.2 },
        data => { delete data.cases['synth/example'].webgpu },
        data => { delete data.cases['synth/example'].webgl2.frameGpuMs },
        data => { data.cases['synth/example'].webgl2.frameCpuMs.pop() },
    ]) {
        const after = structuredClone(before)
        mutate(after)
        assert.throws(() => comparePerformanceReference(before, after, { effectIds }))
    }
})

test('a missing equivalent initialization remains a flag even when its measured cost quantizes to zero', async () => {
    const { comparePerformanceReference } = await import('./portable-performance-comparison.mjs')
    const before = reference(), after = structuredClone(before)
    after.cases['filter/example'].webgl2.overlayInitMs = five(0)
    const result = comparePerformanceReference(before, after, { effectIds })
    assert.equal(result.pass, false)
    assert.equal(result.regressions.length, 0)
    assert.equal(result.flags.length, 1)
    assert.equal(result.flags[0].candidate.median, 0)
})

test('comparison rejects changed or absent measurement fingerprints even when the method description is identical', async () => {
    const { comparePerformanceReference } = await import('./portable-performance-comparison.mjs')
    const before = reference()
    for (const file of ['shaders/tests/portable-performance-case.js', 'scripts/lib/shader-parity-attestation.mjs',
        'shaders/tests/fixtures/portable/render-cases.json']) {
        const after = structuredClone(before)
        after.instrumentation[file] = 'b'.repeat(64)
        assert.throws(() => comparePerformanceReference(before, after, { effectIds }), /fingerprint/i)
    }
    const missing = reference()
    delete missing.instrumentation['shaders/tests/portable-performance-cpu.mjs']
    assert.throws(() => comparePerformanceReference(missing, structuredClone(missing), { effectIds }), /fingerprint/i)
    const absent = reference()
    delete absent.instrumentation
    assert.throws(() => comparePerformanceReference(absent, structuredClone(absent), { effectIds }), /fingerprint/i)
    const after = structuredClone(before)
    after.instrumentation['scripts/record-portable-performance-reference.mjs'] = 'b'.repeat(64)
    assert.equal(comparePerformanceReference(before, after, { effectIds }).pass, true, 'Only the named driver may differ')
})

test('comparison refuses a swapped historical source and a zero loading cost on either side', async () => {
    const { comparePerformanceReference } = await import('./portable-performance-comparison.mjs')
    const before = reference(), after = structuredClone(before)
    const wrongSource = structuredClone(before)
    wrongSource.source = '3'.repeat(40)
    assert.throws(() => comparePerformanceReference(wrongSource, after, { effectIds }), /reference source/i)
    for (const side of ['reference', 'candidate']) {
        const pair = { reference: structuredClone(before), candidate: structuredClone(after) }
        pair[side].cases['filter/example'].webgl2.loadRegisterMs = five(0)
        assert.throws(() => comparePerformanceReference(pair.reference, pair.candidate, { effectIds }), /zero-cost/)
    }
})

test('comparison accepts the repository assembler output without an invented reference kind field', async () => {
    const { comparePerformanceReference } = await import('./portable-performance-comparison.mjs')
    const { assemblePerformanceReference } = await import('./portable-performance.mjs')
    const fixture = reference()
    const observations = effectIds.flatMap(effectId => ['webgl2', 'webgpu'].flatMap(backend =>
        Array.from({ length: 5 }, (_, run) => ({ effectId, backend, run, caseSha256: fixture.cases[effectId].caseSha256,
            metadata: { backend, gpu: fixture.gpu, webgpuAdapter: backend === 'webgpu' ? fixture.webgpuAdapter : null,
                startupMs: 100, loadRegisterMs: 10, overlayInitMs: null, overlayInitCalls: 0 },
            timing: { cpuTimeDomain: 'threadTicks', measuredFrames: 30, frameCpuMs: 2, frameGpuMs: 3,
                frameWallMs: 5, framesPerSecond: 200, resources: { textureBytes: 128, bufferBytes: 64, renderbufferBytes: 0 } },
            allocation: { textureAllocations: 0, bufferAllocations: 0, renderbufferAllocations: 0, jsAllocationBytesSampled: 4096 },
            execution: { targetPasses: 1, presentations: 1 },
        }))))
    const batch = { ...fixture, kind: 'historical-performance-reference', complete: true, failures: [],
        caseOrder: [...effectIds], observations, artifacts: {} }
    const assembled = assemblePerformanceReference([batch], { source: fixture.source, gpu: fixture.gpu, artifacts: {},
        caseHashes: Object.fromEntries(effectIds.map(id => [id, fixture.cases[id].caseSha256])),
        transfers: Object.fromEntries(effectIds.map(id => [id, fixture.cases[id].transfer])) })
    const candidate = structuredClone(assembled)
    candidate.source = '2'.repeat(40)
    const result = comparePerformanceReference(assembled, candidate, { effectIds })
    assert.equal(result.pass, true)
    assert.deepEqual(result.effectIds, effectIds)
})

test('comparison requires assembled recording batches to cover the historical catalog exactly once', async () => {
    const { comparePerformanceReference } = await import('./portable-performance-comparison.mjs')
    for (const batches of [undefined, [], [[]], [[effectIds[0]]], [[...effectIds, effectIds[0]]], [['other'], [...effectIds]]]) {
        const before = reference()
        before.recordingBatches = batches
        assert.throws(() => comparePerformanceReference(before, reference(), { effectIds }), /recording batch/i)
    }
})

test('comparison rejects sparse or non-string effectIds/batches, sparse metrics, inherited transfer fields, and __proto__ mutation', async () => {
    const { comparePerformanceReference } = await import('./portable-performance-comparison.mjs')
    const baseRef = reference()

    const sparseIds = new Array(2)
    sparseIds[1] = effectIds[1]
    assert.throws(() => comparePerformanceReference(baseRef, structuredClone(baseRef), { effectIds: sparseIds }), TypeError)
    assert.throws(() => comparePerformanceReference(baseRef, structuredClone(baseRef), { effectIds: ['', effectIds[1]] }), TypeError)
    assert.throws(() => comparePerformanceReference(baseRef, structuredClone(baseRef), { effectIds: [123] }), TypeError)
    assert.throws(() => comparePerformanceReference(baseRef, structuredClone(baseRef), { effectIds: [Symbol('id')] }), TypeError)
    assert.throws(() => comparePerformanceReference(baseRef, structuredClone(baseRef), { effectIds: new Set([123]) }), TypeError)

    const sparseOuterBatches = new Array(2)
    sparseOuterBatches[1] = [...effectIds]
    const withSparseOuter = reference()
    withSparseOuter.recordingBatches = sparseOuterBatches
    assert.throws(() => comparePerformanceReference(withSparseOuter, reference(), { effectIds }), /recording batch/i)

    const sparseInnerBatch = new Array(3)
    sparseInnerBatch[1] = effectIds[0]
    sparseInnerBatch[2] = effectIds[1]
    const withSparseInner = reference()
    withSparseInner.recordingBatches = [sparseInnerBatch]
    assert.throws(() => comparePerformanceReference(withSparseInner, reference(), { effectIds }), /recording batch/i)

    const withSparseLoad = reference()
    const sparseLoad = [10, 10, 10, 10, 10]
    delete sparseLoad[0]
    withSparseLoad.cases[effectIds[0]].webgl2.loadRegisterMs = sparseLoad
    assert.throws(() => comparePerformanceReference(withSparseLoad, reference(), { effectIds }), /zero-cost/)

    const withStringLoad = reference()
    withStringLoad.cases[effectIds[0]].webgl2.loadRegisterMs = ['10', '10', '10', '10', '10']
    assert.throws(() => comparePerformanceReference(withStringLoad, reference(), { effectIds }), /zero-cost/)

    const withSparseStartup = reference()
    const sparseStartup = [100, 100, 100, 100, 100]
    delete sparseStartup[0]
    withSparseStartup.cases[effectIds[0]].webgl2.startupMs = sparseStartup
    assert.throws(() => comparePerformanceReference(withSparseStartup, reference(), { effectIds }), /five finite nonnegative|sparse/i)
    assert.throws(() => comparePerformanceReference(reference(), withSparseStartup, { effectIds }), /five finite nonnegative|sparse/i)

    const withSparseOverlay = reference()
    const sparseOverlay = [1, 1, 1, 1, 1]
    delete sparseOverlay[0]
    withSparseOverlay.cases[effectIds[0]].webgl2.overlayInitMs = sparseOverlay
    assert.throws(() => comparePerformanceReference(withSparseOverlay, reference(), { effectIds }), /five finite nonnegative|sparse/i)
    assert.throws(() => comparePerformanceReference(reference(), withSparseOverlay, { effectIds }), /five finite nonnegative|sparse/i)

    const withInheritedTransfer = reference()
    withInheritedTransfer.cases[effectIds[0]].transfer = Object.create({ coreBytes: 1000, effectsBytes: 100, totalBytes: 1100 })
    assert.throws(() => comparePerformanceReference(withInheritedTransfer, reference(), { effectIds }), /Transfer sizes/)

    const withArrayTransfer = reference()
    withArrayTransfer.cases[effectIds[0]].transfer = Object.assign([], { coreBytes: 1000, effectsBytes: 100, totalBytes: 1100 })
    assert.throws(() => comparePerformanceReference(withArrayTransfer, reference(), { effectIds }), /Transfer sizes/)

    const protoRef = reference()
    const protoCase = structuredClone(protoRef.cases[effectIds[0]])
    protoRef.recordingBatches = [['__proto__']]
    protoRef.cases = Object.defineProperty({}, '__proto__', { value: protoCase, enumerable: true, writable: true, configurable: true })
    const protoCand = structuredClone(protoRef)
    protoCand.cases = Object.defineProperty({}, '__proto__', { value: structuredClone(protoCase), enumerable: true, writable: true, configurable: true })
    const protoResult = comparePerformanceReference(protoRef, protoCand, { effectIds: ['__proto__'] })
    assert.equal(protoResult.pass, true)
    assert.equal(Object.hasOwn(protoResult.cases, '__proto__'), true)
    assert.equal(Object.getPrototypeOf(protoResult.cases), Object.prototype)
})
