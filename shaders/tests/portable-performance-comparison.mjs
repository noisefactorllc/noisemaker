import assert from 'node:assert/strict'
import { compareMetric, compareTransfer, summarizeFive, PERFORMANCE_POLICY } from './portable-performance.mjs'
import { hardwareAdapterInfo } from './portable-performance-browser.js'

const metrics = ['startupMs', 'loadRegisterMs', 'frameCpuMs', 'frameGpuMs', 'frameWallMs', 'framesPerSecond',
    'textureBytes', 'bufferBytes', 'renderbufferBytes', 'textureAllocations', 'bufferAllocations',
    'renderbufferAllocations', 'jsAllocationBytesSampled', 'overlayInitMs']

function isPlainRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function isDenseArray(value) {
    if (!Array.isArray(value)) return false
    for (let i = 0; i < value.length; i++) {
        if (!Object.hasOwn(value, i)) return false
    }
    return true
}

function collectEffectIds(effectIds) {
    if (typeof effectIds === 'string' || !effectIds || typeof effectIds[Symbol.iterator] !== 'function') {
        throw new TypeError('comparePerformanceReference requires effectIds to be a non-string iterable')
    }
    const collected = []
    if (Array.isArray(effectIds)) {
        for (let i = 0; i < effectIds.length; i++) {
            if (!Object.hasOwn(effectIds, i) || typeof effectIds[i] !== 'string' || !effectIds[i].trim() || effectIds[i].includes('\0')) {
                throw new TypeError('comparePerformanceReference requires effectIds entries to be non-empty strings without NUL bytes')
            }
            collected.push(effectIds[i])
        }
    } else {
        for (const id of effectIds) {
            if (typeof id !== 'string' || !id.trim() || id.includes('\0')) {
                throw new TypeError('comparePerformanceReference requires effectIds entries to be non-empty strings without NUL bytes')
            }
            collected.push(id)
        }
    }
    return collected.sort()
}

function measurementFingerprints(recording) {
    const rawInstrumentation = ownProp(recording, 'instrumentation')
    if (rawInstrumentation !== undefined && !isPlainRecord(rawInstrumentation)) {
        throw new TypeError('recording.instrumentation must be a plain object')
    }
    // A candidate driver may select another source; its shared measurement code
    // and frozen input files must still be exactly the historical method.
    const fingerprints = Object.create(null)
    for (const [file, value] of Object.entries(rawInstrumentation ?? {})) {
        if (file !== 'scripts/record-portable-performance-reference.mjs') fingerprints[file] = value
    }
    const required = ['shaders/tests/blank.html', 'shaders/tests/portable-performance-case.js',
        'shaders/tests/portable-performance-browser.js', 'shaders/tests/portable-presented-canvas.js',
        'scripts/lib/shader-test-browser.mjs', 'scripts/lib/agreement-browser.mjs', 'scripts/lib/shader-parity-attestation.mjs',
        'shaders/tests/portable-performance-cpu.mjs', 'shaders/tests/portable-performance.mjs',
        'shaders/tests/portable-performance-artifacts.mjs', 'shaders/tests/fixtures/portable/render-cases.json',
        'shaders/tests/fixtures/portable/catalog-baseline.json']
    for (const file of new Set([...required, ...Object.keys(fingerprints)])) {
        assert.ok(Object.hasOwn(fingerprints, file) && typeof fingerprints[file] === 'string' && /^[0-9a-f]{64}$/.test(fingerprints[file]),
            'Missing or invalid measurement fingerprint: ' + file)
    }
    return { ...fingerprints }
}

/** Compare complete validated recordings without hiding flags or changing budgets. */
export function comparePerformanceReference(reference, candidate, options) {
    if (!isPlainRecord(reference)) {
        throw new TypeError('comparePerformanceReference requires a plain reference object')
    }
    if (!isPlainRecord(candidate)) {
        throw new TypeError('comparePerformanceReference requires a plain candidate object')
    }
    if (!isPlainRecord(options)) {
        throw new TypeError('comparePerformanceReference requires a plain options object')
    }
    const ids = collectEffectIds(ownProp(options, 'effectIds'))
    assert.equal(ownProp(reference, 'source'), '15c60822f6c234c994028f668e2b1e4e57909de9', 'Historical reference source changed')
    const candidateSource = ownProp(candidate, 'source')
    assert.ok(typeof candidateSource === 'string' && candidateSource.trim() && !candidateSource.includes('\0'),
        'Candidate performance source is missing or invalid')
    assert.deepEqual(measurementFingerprints(candidate), measurementFingerprints(reference), 'Measurement fingerprints changed')
    assert.ok(ids.length && new Set(ids).size === ids.length, 'Expected a nonempty unique catalog')
    const recordingBatches = ownProp(reference, 'recordingBatches')
    assert.ok(isDenseArray(recordingBatches) && recordingBatches.length > 0 &&
        recordingBatches.every(batch => isDenseArray(batch) && batch.length > 0 && batch.every(id => typeof id === 'string' && id.length > 0)),
    'Historical recording batches are missing')
    assert.deepEqual(recordingBatches.flat().sort(), ids, 'Historical recording batches must cover the catalog exactly once')
    for (const recording of [reference, candidate]) {
        assert.equal(ownProp(recording, 'schemaVersion'), 1)
        assert.deepEqual(ownProp(recording, 'policy'), PERFORMANCE_POLICY, 'Performance policy changed')
        const gpu = ownProp(recording, 'gpu')
        assert.ok(typeof gpu === 'string' && gpu.trim() && !gpu.includes('\0'), 'Performance recording gpu is missing or invalid')
        const browser = ownProp(recording, 'browser')
        assert.ok(typeof browser === 'string' && browser.trim() && !browser.includes('\0'), 'Performance recording browser is missing or invalid')
        assert.ok(isPlainRecord(ownProp(recording, 'method')), 'Performance recording method must be a plain object')
        hardwareAdapterInfo(ownProp(recording, 'webgpuAdapter'))
        const recordingCases = ownProp(recording, 'cases')
        assert.ok(isPlainRecord(recordingCases), 'Performance recording cases must be a plain object')
        assert.deepEqual(Object.keys(recordingCases).sort(), ids, 'Performance catalog coverage changed')
    }
    for (const key of ['gpu', 'webgpuAdapter', 'browser', 'method']) {
        assert.deepEqual(ownProp(candidate, key), ownProp(reference, key), 'Performance recording ' + key + ' changed')
    }
    const refCases = ownProp(reference, 'cases')
    const candCases = ownProp(candidate, 'cases')
    const cases = {}, regressions = [], flags = [], transferGrowth = []
    for (const effectId of ids) {
        const before = ownProp(refCases, effectId), after = ownProp(candCases, effectId)
        assert.ok(isPlainRecord(before) && isPlainRecord(after), 'Performance case record must be a plain object: ' + effectId)
        const beforeSha = ownProp(before, 'caseSha256')
        assert.ok(typeof beforeSha === 'string' && /^[0-9a-f]{64}$/.test(beforeSha), 'Render case hash is missing or invalid: ' + effectId)
        assert.equal(ownProp(after, 'caseSha256'), beforeSha, 'Render case changed: ' + effectId)
        const result = {}
        for (const backend of ['webgl2', 'webgpu']) {
            const beforeBackend = ownProp(before, backend)
            const afterBackend = ownProp(after, backend)
            for (const recording of [beforeBackend, afterBackend]) {
                assert.ok(isPlainRecord(recording), 'Performance backend record must be a plain object')
                assert.deepEqual(Object.keys(recording).sort(), [...metrics].sort(), 'Performance metric coverage changed')
                const loadReg = ownProp(recording, 'loadRegisterMs')
                assert.ok(isDenseArray(loadReg) && loadReg.length > 0 &&
                    loadReg.every(value => typeof value === 'number' && Number.isFinite(value) && value > 0),
                'Loading/registration cannot have a zero-cost reference')
            }
            result[backend] = {}
            for (const metric of metrics) {
                const previous = ownProp(beforeBackend, metric), current = ownProp(afterBackend, metric)
                let comparison
                if (metric === 'overlayInitMs' && (previous === null || current === null)) {
                    if (previous !== null) assert.ok(isDenseArray(previous), 'Expected five finite nonnegative measurements')
                    if (current !== null) assert.ok(isDenseArray(current), 'Expected five finite nonnegative measurements')
                    comparison = { reference: previous === null ? null : summarizeFive(previous),
                        candidate: current === null ? null : summarizeFive(current),
                        flag: previous === null && current !== null, regression: false }
                    if (comparison.flag) flags.push({ effectId, backend, metric, candidate: comparison.candidate,
                        reason: 'No equivalent historical custom initialization; absolute candidate cost requires explicit acceptance' })
                } else {
                    assert.ok(isDenseArray(previous) && isDenseArray(current), 'Expected five finite nonnegative measurements')
                    comparison = compareMetric(previous, current, { higherIsBetter: metric === 'framesPerSecond' })
                }
                result[backend][metric] = comparison
                if (comparison.regression) regressions.push({ effectId, backend, metric, comparison })
            }
        }
        const beforeTransfer = ownProp(before, 'transfer')
        const afterTransfer = ownProp(after, 'transfer')
        for (const transfer of [beforeTransfer, afterTransfer]) {
            assert.ok(isPlainRecord(transfer) && ['coreBytes', 'effectsBytes', 'totalBytes'].every(name => Object.hasOwn(transfer, name)),
                'Transfer sizes must be positive integer byte counts')
        }
        result.transfer = compareTransfer(beforeTransfer, afterTransfer)
        for (const component of ['coreBytes', 'effectsBytes', 'totalBytes']) {
            const comparison = result.transfer[component]
            const finding = { effectId, backend: null, metric: 'transfer.' + component, comparison }
            if (comparison.growth) transferGrowth.push(finding)
            if (comparison.regression) regressions.push(finding)
        }
        Object.defineProperty(cases, effectId, {
            value: result,
            enumerable: true,
            writable: true,
            configurable: true,
        })
    }
    return { referenceSource: ownProp(reference, 'source'), candidateSource: ownProp(candidate, 'source'), effectIds: ids,
        pass: regressions.length === 0 && flags.length === 0, cases, regressions, flags, transferGrowth }
}
