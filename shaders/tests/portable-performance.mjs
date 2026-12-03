import assert from 'node:assert/strict'
import { hardwareAdapterInfo } from './portable-performance-browser.js'

// Supplemental performance policy; existing per-frame budgets remain frozen.
export const PERFORMANCE_POLICY = Object.freeze({ runs: 5, fraction: 0.1, deviations: 3 })

function median(values) {
    return [...values].sort((a, b) => a - b)[2]
}

export function summarizeFive(values) {
    assert.ok(Array.isArray(values) && values.length === PERFORMANCE_POLICY.runs &&
        values.every(value => Number.isFinite(value) && value >= 0), 'Expected five finite nonnegative measurements')
    const center = median(values)
    return { median: center, mad: median(values.map(value => Math.abs(value - center))) }
}

export function compareMetric(reference, candidate, { higherIsBetter = false } = {}) {
    const before = summarizeFive(reference), after = summarizeFive(candidate)
    const worse = (after.median - before.median) * (higherIsBetter ? -1 : 1)
    return { reference: before, candidate: after, worse,
        regression: worse > before.median * PERFORMANCE_POLICY.fraction && worse > before.mad * PERFORMANCE_POLICY.deviations }
}

export function compareTransfer(reference, candidate) {
    const names = ['coreBytes', 'effectsBytes', 'totalBytes']
    for (const transfer of [reference, candidate]) {
        assert.ok(transfer && names.every(name => Number.isSafeInteger(transfer[name]) && transfer[name] > 0),
            'Transfer sizes must be positive integer byte counts')
        assert.equal(transfer.totalBytes, transfer.coreBytes + transfer.effectsBytes, 'Transfer total differs from core plus effects')
    }
    const components = Object.fromEntries(names.map(name => {
        const growthBytes = candidate[name] - reference[name]
        return [name, { growthBytes, growth: growthBytes > 0, regression: growthBytes > reference[name] * PERFORMANCE_POLICY.fraction }]
    }))
    return { ...components, growth: names.some(name => components[name].growth), regression: names.some(name => components[name].regression) }
}

/** Validate raw evidence before it may become a frozen case reference. */
export function collectPerformanceCase(observations, { effectId, caseSha256, gpu, measuredFrames }) {
    assert.ok(observations.every(item => item.effectId === effectId && ['webgl2', 'webgpu'].includes(item.backend)), 'Unexpected performance case/backend')
    return Object.fromEntries(['webgl2', 'webgpu'].map(backend => {
        const runs = observations.filter(item => item.backend === backend).sort((a, b) => a.run - b.run)
        assert.ok(runs.length === 5 && runs.every((item, i) => item.run === i), 'Expected five distinct observations per backend')
        for (const item of runs) {
            assert.equal(item.caseSha256, caseSha256, 'Render case changed')
            assert.equal(item.metadata.gpu, gpu, 'GPU changed')
            assert.equal(item.metadata.backend, backend, 'Backend changed')
            if (backend === 'webgpu') {
                hardwareAdapterInfo(item.metadata.webgpuAdapter)
                assert.deepEqual(item.metadata.webgpuAdapter, runs[0].metadata.webgpuAdapter, 'WebGPU adapter changed between runs')
            }
            assert.equal(item.timing.cpuTimeDomain, 'threadTicks', 'CPU timing must use thread time')
            assert.equal(item.timing.measuredFrames, measuredFrames, 'Frame count changed')
            assert.ok(item.execution.targetPasses > 0 && item.execution.presentations > 0, 'Target output was not observed')
            assert.ok(item.metadata.loadRegisterMs > 0, 'Legacy loading/registration cannot be a zero-cost reference')
        }
        const metric = read => {
            const values = runs.map(read)
            summarizeFive(values)
            return values
        }
        const values = {
            startupMs: metric(item => item.metadata.startupMs),
            loadRegisterMs: metric(item => item.metadata.loadRegisterMs),
            ...Object.fromEntries(['frameCpuMs', 'frameGpuMs', 'frameWallMs', 'framesPerSecond'].map(name => [name, metric(item => item.timing[name])])),
            ...Object.fromEntries(['textureBytes', 'bufferBytes', 'renderbufferBytes'].map(name => [name, metric(item => item.timing.resources[name])])),
            ...Object.fromEntries(['textureAllocations', 'bufferAllocations', 'renderbufferAllocations', 'jsAllocationBytesSampled'].map(name => [name, metric(item => item.allocation[name])])),
        }
        if (runs.every(item => item.metadata.overlayInitCalls === 0 && item.metadata.overlayInitMs === null)) values.overlayInitMs = null
        else {
            assert.ok(runs.every(item => item.metadata.overlayInitCalls > 0 && item.metadata.overlayInitMs >= 0), 'Overlay initialization coverage changed')
            values.overlayInitMs = metric(item => item.metadata.overlayInitMs)
        }
        return [backend, values]
    }))
}

/** Assemble only complete, identically measured batches covering the exact catalog. */
export function assemblePerformanceReference(reports, { source, gpu, artifacts, caseHashes, transfers }) {
    assert.ok(reports.length, 'No reference batches')
    const first = reports[0], cases = {}, recordingBatches = []
    for (const report of reports) {
        assert.equal(report.schemaVersion, 1)
        assert.equal(report.kind, 'historical-performance-reference')
        assert.equal(report.source, source, 'Reference source changed')
        assert.equal(report.complete, true, 'Incomplete reference batch')
        assert.deepEqual(report.failures, [], 'Reference batch has failures')
        assert.deepEqual(report.artifacts, artifacts, 'Reference artifacts changed')
        assert.deepEqual(report.policy, PERFORMANCE_POLICY, 'Comparison policy changed')
        hardwareAdapterInfo(report.webgpuAdapter)
        assert.deepEqual(report.webgpuAdapter, first.webgpuAdapter, 'WebGPU adapter changed between batches')
        for (const item of report.observations.filter(item => item.backend === 'webgpu')) {
            assert.deepEqual(item.metadata.webgpuAdapter, report.webgpuAdapter, 'WebGPU adapter differs from batch identity')
        }
        for (const name of ['browser', 'method', 'instrumentation']) assert.deepEqual(report[name], first[name], name + ' changed between batches')
        assert.deepEqual(Object.keys(report.cases), report.caseOrder, 'Reference batch coverage differs from its declared cases')
        assert.ok(report.observations.every(item => report.caseOrder.includes(item.effectId)), 'Unexpected observation outside batch')
        recordingBatches.push([...report.caseOrder])
        for (const effectId of report.caseOrder) {
            assert.ok(!Object.hasOwn(cases, effectId), 'Duplicate reference case: ' + effectId)
            assert.ok(Object.hasOwn(caseHashes, effectId), 'Unexpected catalog case: ' + effectId)
            assert.equal(report.cases[effectId].caseSha256, caseHashes[effectId], 'Reference case changed')
            assert.deepEqual(report.cases[effectId].transfer, transfers[effectId], 'Reference transfer differs from authenticated artifacts')
            cases[effectId] = { caseSha256: caseHashes[effectId], transfer: transfers[effectId],
                ...collectPerformanceCase(report.observations.filter(item => item.effectId === effectId), {
                    effectId, caseSha256: caseHashes[effectId], gpu, measuredFrames: first.method.measuredFrames,
                }) }
        }
    }
    assert.deepEqual(Object.keys(cases).sort(), Object.keys(caseHashes).sort(), 'Reference must cover the complete catalog')
    return { schemaVersion: 1, source, gpu, webgpuAdapter: first.webgpuAdapter, browser: first.browser, method: first.method, policy: PERFORMANCE_POLICY,
        instrumentation: first.instrumentation, artifacts, recordingBatches,
        cases: Object.fromEntries(Object.entries(cases).sort(([a], [b]) => a.localeCompare(b))) }
}
