import assert from 'node:assert/strict'
import { compareMetric, compareTransfer, summarizeFive, PERFORMANCE_POLICY } from './portable-performance.mjs'
import { hardwareAdapterInfo } from './portable-performance-browser.js'

const metrics = ['startupMs', 'loadRegisterMs', 'frameCpuMs', 'frameGpuMs', 'frameWallMs', 'framesPerSecond',
    'textureBytes', 'bufferBytes', 'renderbufferBytes', 'textureAllocations', 'bufferAllocations',
    'renderbufferAllocations', 'jsAllocationBytesSampled', 'overlayInitMs']

function measurementFingerprints(recording) {
    if (recording.instrumentation !== undefined && (!recording.instrumentation || typeof recording.instrumentation !== 'object' || Array.isArray(recording.instrumentation))) {
        throw new TypeError('recording.instrumentation must be a plain object')
    }
    // A candidate driver may select another source; its shared measurement code
    // and frozen input files must still be exactly the historical method.
    const fingerprints = Object.fromEntries(Object.entries(recording.instrumentation ?? {})
        .filter(([file]) => file !== 'scripts/record-portable-performance-reference.mjs'))
    const required = ['shaders/tests/blank.html', 'shaders/tests/portable-performance-case.js',
        'shaders/tests/portable-performance-browser.js', 'shaders/tests/portable-presented-canvas.js',
        'scripts/lib/shader-test-browser.mjs', 'scripts/lib/agreement-browser.mjs', 'scripts/lib/shader-parity-attestation.mjs',
        'shaders/tests/portable-performance-cpu.mjs', 'shaders/tests/portable-performance.mjs',
        'shaders/tests/portable-performance-artifacts.mjs', 'shaders/tests/fixtures/portable/render-cases.json',
        'shaders/tests/fixtures/portable/catalog-baseline.json']
    for (const file of new Set([...required, ...Object.keys(fingerprints)])) {
        assert.ok(typeof fingerprints[file] === 'string' && /^[0-9a-f]{64}$/.test(fingerprints[file]),
            'Missing or invalid measurement fingerprint: ' + file)
    }
    return fingerprints
}

/** Compare complete validated recordings without hiding flags or changing budgets. */
export function comparePerformanceReference(reference, candidate, options) {
    if (!reference || typeof reference !== 'object' || Array.isArray(reference)) {
        throw new TypeError('comparePerformanceReference requires a plain reference object')
    }
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
        throw new TypeError('comparePerformanceReference requires a plain candidate object')
    }
    if (!options || typeof options !== 'object' || Array.isArray(options)) {
        throw new TypeError('comparePerformanceReference requires a plain options object')
    }
    const { effectIds } = options
    if (typeof effectIds === 'string' || !effectIds || typeof effectIds[Symbol.iterator] !== 'function') {
        throw new TypeError('comparePerformanceReference requires effectIds to be a non-string iterable')
    }
    assert.equal(reference.source, '15c60822f6c234c994028f668e2b1e4e57909de9', 'Historical reference source changed')
    assert.deepEqual(measurementFingerprints(candidate), measurementFingerprints(reference), 'Measurement fingerprints changed')
    const ids = [...effectIds].sort()
    assert.ok(ids.length && new Set(ids).size === ids.length, 'Expected a nonempty unique catalog')
    assert.ok(Array.isArray(reference.recordingBatches) && reference.recordingBatches.length > 0 &&
        reference.recordingBatches.every(batch => Array.isArray(batch) && batch.length > 0), 'Historical recording batches are missing')
    assert.deepEqual(reference.recordingBatches.flat().sort(), ids, 'Historical recording batches must cover the catalog exactly once')
    for (const recording of [reference, candidate]) {
        assert.equal(recording.schemaVersion, 1)
        assert.deepEqual(recording.policy, PERFORMANCE_POLICY, 'Performance policy changed')
        hardwareAdapterInfo(recording.webgpuAdapter)
        assert.deepEqual(Object.keys(recording.cases).sort(), ids, 'Performance catalog coverage changed')
    }
    for (const key of ['gpu', 'webgpuAdapter', 'browser', 'method']) {
        assert.deepEqual(candidate[key], reference[key], 'Performance recording ' + key + ' changed')
    }
    const cases = {}, regressions = [], flags = [], transferGrowth = []
    for (const effectId of ids) {
        const before = reference.cases[effectId], after = candidate.cases[effectId]
        assert.equal(after.caseSha256, before.caseSha256, 'Render case changed: ' + effectId)
        const result = {}
        for (const backend of ['webgl2', 'webgpu']) {
            for (const recording of [before, after]) {
                assert.deepEqual(Object.keys(recording[backend]).sort(), [...metrics].sort(), 'Performance metric coverage changed')
                assert.ok(recording[backend].loadRegisterMs.every(value => value > 0), 'Loading/registration cannot have a zero-cost reference')
            }
            result[backend] = {}
            for (const metric of metrics) {
                const previous = before[backend][metric], current = after[backend][metric]
                let comparison
                if (metric === 'overlayInitMs' && (previous === null || current === null)) {
                    comparison = { reference: previous === null ? null : summarizeFive(previous),
                        candidate: current === null ? null : summarizeFive(current),
                        flag: previous === null && current !== null, regression: false }
                    if (comparison.flag) flags.push({ effectId, backend, metric, candidate: comparison.candidate,
                        reason: 'No equivalent historical custom initialization; absolute candidate cost requires explicit acceptance' })
                } else comparison = compareMetric(previous, current, { higherIsBetter: metric === 'framesPerSecond' })
                result[backend][metric] = comparison
                if (comparison.regression) regressions.push({ effectId, backend, metric, comparison })
            }
        }
        result.transfer = compareTransfer(before.transfer, after.transfer)
        for (const component of ['coreBytes', 'effectsBytes', 'totalBytes']) {
            const comparison = result.transfer[component]
            const finding = { effectId, backend: null, metric: 'transfer.' + component, comparison }
            if (comparison.growth) transferGrowth.push(finding)
            if (comparison.regression) regressions.push(finding)
        }
        cases[effectId] = result
    }
    return { referenceSource: reference.source, candidateSource: candidate.source, effectIds: ids,
        pass: regressions.length === 0 && flags.length === 0, cases, regressions, flags, transferGrowth }
}
