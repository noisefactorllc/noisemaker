import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url))
const VALIDATE_URL = pathToFileURL(path.join(TESTS_DIR, 'validate-webgpu-all.mjs')).href

test('validate-webgpu-all.mjs imports cleanly and fails closed on pageerror, failed readback, and NaN metrics', async () => {
    const probe = spawnSync(
        process.execPath,
        ['--input-type=module', '-e', `import(${JSON.stringify(VALIDATE_URL)}).then((m) => process.stdout.write(typeof m.isDirectEntry + ':' + typeof m.summarizeReadbackData + ':' + typeof m.classifyValidationResult + ':' + typeof m.isIosurfaceRetryable))`],
        { encoding: 'utf8', timeout: 10000 }
    )
    assert.equal(probe.status, 0, `importing validate-webgpu-all.mjs must not launch browser: ${probe.stderr}`)
    assert.equal(probe.stdout.trim(), 'function:function:function:function')

    const validator = await import(VALIDATE_URL)

    assert.throws(() => validator.summarizeReadbackData(null, 2, 2), TypeError)
    assert.throws(() => validator.summarizeReadbackData(new Uint8Array(0), 0, 0), RangeError)
    assert.throws(() => validator.summarizeReadbackData(new Uint8Array(12), 2, 2), RangeError)
    assert.throws(() => validator.summarizeReadbackData([NaN, 0, 0, 255], 1, 1), RangeError)

    const summary = validator.summarizeReadbackData(new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255]), 2, 1)
    assert.equal(summary.ok, true)
    assert.equal(summary.nonZeroFrac, 1)
    assert.equal(summary.nonTransparentFrac, 1)
    assert.equal(summary.distinct, 2)

    assert.equal(validator.classifyValidationResult({
        compileResult: { status: 'ok' },
        readback: { ok: true, nonZeroFrac: 0.5, nonTransparentFrac: 1, distinct: 10 },
        errors: [],
    }).failed, false)

    assert.equal(validator.classifyValidationResult({
        compileResult: { status: 'ok' },
        readback: { ok: true, nonZeroFrac: 0.5, nonTransparentFrac: 1, distinct: 10 },
        errors: [{ type: 'pageerror', text: 'Uncaught ReferenceError: foo is not defined' }],
    }).failed, true)

    assert.equal(validator.classifyValidationResult({
        compileResult: { status: 'ok' },
        readback: { ok: false },
        errors: [],
    }).failed, true)

    assert.equal(validator.classifyValidationResult({
        compileResult: { status: 'ok' },
        readback: { ok: true, nonZeroFrac: NaN, nonTransparentFrac: 1, distinct: 0 },
        errors: [],
    }).failed, true)

    assert.equal(validator.classifyValidationResult({
        compileResult: { status: 'ok' },
        readback: { ok: true, nonZeroFrac: 0, nonTransparentFrac: 0, distinct: 1 },
        errors: [],
    }).failed, true)

    assert.equal(validator.isIosurfaceRetryable({
        failed: true,
        readback: { ok: true },
        errors: [{ type: 'error', text: 'IOSurface device mismatch' }],
    }), true)
    assert.equal(validator.isIosurfaceRetryable({
        failed: true,
        readback: { ok: true },
        errors: [{ type: 'pageerror', text: 'Uncaught TypeError' }],
    }), false)
})

test('validate-webgpu-all.mjs guards null-proto formatVal, detached buffers, non-string isDirectEntry, and malformed errors', async () => {
    const validator = await import(VALIDATE_URL)
    const nullProto = Object.create(null)

    assert.throws(
        () => validator.summarizeReadbackData(new Uint8Array(4), nullProto, 1),
        { name: 'RangeError', message: /\[unprintable\]/ }
    )

    const ab = new ArrayBuffer(4)
    const detached = new Uint8Array(ab)
    structuredClone(ab, { transfer: [ab] })
    assert.throws(() => validator.summarizeReadbackData(detached, 1, 1), TypeError)

    assert.equal(validator.isDirectEntry(123), false)
    assert.equal(validator.isDirectEntry(Symbol('argv1')), false)
    assert.equal(validator.isDirectEntry({}), false)
    assert.equal(validator.isDirectEntry('validate\0.mjs'), false)

    const baseResult = {
        compileResult: { status: 'ok' },
        readback: { ok: true, nonZeroFrac: 0.5, nonTransparentFrac: 1, distinct: 4 },
    }
    assert.throws(() => validator.classifyValidationResult({ ...baseResult, errors: 'bad' }), TypeError)
    assert.throws(() => validator.classifyValidationResult({ ...baseResult, errors: {} }), TypeError)

    const sparseErrors = new Array(1)
    Object.setPrototypeOf(
        sparseErrors,
        Object.assign(Object.create(Array.prototype), { 0: { type: 'pageerror', text: 'boom' } })
    )
    assert.throws(() => validator.classifyValidationResult({ ...baseResult, errors: sparseErrors }), TypeError)
})

test('validate-webgpu-all.mjs rejects out-of-range/fractional RGBA bytes and out-of-unit-interval readback fractions', async () => {
    const validator = await import(VALIDATE_URL)

    assert.throws(
        () => validator.summarizeReadbackData([0.5, 0, 0, 255], 1, 1),
        { name: 'RangeError', message: /Invalid RGBA byte sample at index 0/ },
    )
    assert.throws(
        () => validator.summarizeReadbackData([-1, 0, 0, 255], 1, 1),
        { name: 'RangeError', message: /Invalid RGBA byte sample at index 0/ },
    )
    assert.throws(
        () => validator.summarizeReadbackData([256, 0, 0, 255], 1, 1),
        { name: 'RangeError', message: /Invalid RGBA byte sample at index 0/ },
    )

    for (const [nonZeroFrac, nonTransparentFrac] of [[-0.1, 1], [1.5, 1], [0.5, -0.01], [0.5, 1.01]]) {
        const res = validator.classifyValidationResult({
            compileResult: { status: 'ok' },
            readback: { ok: true, nonZeroFrac, nonTransparentFrac, distinct: 4 },
            errors: [],
        })
        assert.equal(res.readbackNonFinite, true)
        assert.equal(res.failed, true)
    }

    const ok = validator.classifyValidationResult({
        compileResult: { status: 'ok' },
        readback: { ok: true, nonZeroFrac: 1, nonTransparentFrac: 1, distinct: 4 },
        errors: [],
    })
    assert.equal(ok.readbackNonFinite, false)
    assert.equal(ok.failed, false)
})
