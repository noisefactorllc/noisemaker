import test from 'node:test'
import assert from 'node:assert/strict'

import { EffectHarness } from './harness_effect.js'
import { renderCatalogCase } from './portable-catalog-render.mjs'
import { isRenderableFixture, openCleanPage, parseRunnerArgs } from './scene-composition-harness.mjs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseCompileLine, parseGauntletArgs, urlForEffect, writeCsv } from './gauntlet.mjs'
import { buildReproUrl, parseReproArgs, summarizeCompileLines } from './repro-noise-hang.mjs'
import { classifyValidationResult, isIosurfaceRetryable, summarizeReadbackData } from './validate-webgpu-all.mjs'

function sparseWithProto(len, entries) {
    const arr = new Array(len)
    Object.setPrototypeOf(arr, Object.assign(Object.create(Array.prototype), entries))
    return arr
}

test('harness_effect guards inherited globals/defaults, Symbol dt, and non-plain onUpdate return values', () => {
    const inheritedDef = Object.create({ globals: { gain: { default: 5 } } })
    const h1 = new EffectHarness(inheritedDef)
    h1.mount()
    assert.deepEqual(h1.context.uniforms, {})

    const h2 = new EffectHarness({
        globals: {
            inherited: Object.create({ default: 7 }),
            arrSpec: Object.assign([], { default: 9 }),
            real: { default: 3 },
        },
        onUpdate() {
            return 'not-an-object'
        },
    })
    h2.mount()
    assert.deepEqual(h2.context.uniforms, { real: 3 })
    assert.throws(() => h2.update(Symbol('dt')), RangeError)
    assert.deepEqual(h2.update(0.016), { real: 3 })
})

test('portable-catalog-render guards inherited options, Symbol mode/backend, and sparse resolution', async () => {
    const inheritedOpts = Object.create({
        mode: 'modules',
        backend: 'webgl2',
        effectId: 'synth/noise',
        renderCase: { effects: ['synth/noise'], resolution: [16, 16] },
    })
    await assert.rejects(() => renderCatalogCase(inheritedOpts), /unsupported loading mode/)
    await assert.rejects(() => renderCatalogCase({ mode: Symbol('m'), backend: 'webgl2' }), /unsupported loading mode/)
    await assert.rejects(() => renderCatalogCase({ mode: 'modules', backend: Symbol('b') }), /unsupported backend/)

    const sparseRes = new Array(2)
    sparseRes[0] = 16
    await assert.rejects(
        () => renderCatalogCase({
            mode: 'modules',
            backend: 'webgl2',
            effectId: 'synth/noise',
            renderCase: { effects: ['synth/noise'], resolution: sparseRes },
        }),
        RangeError,
    )
})

test('scene-composition-harness guards non-string fixtures, sparse argv, NUL backend, array browser, and Symbol port', async () => {
    assert.equal(isRenderableFixture(null), false)
    assert.equal(isRenderableFixture(123), false)
    assert.equal(isRenderableFixture('ok.dsl'), true)

    assert.throws(() => parseRunnerArgs(sparseWithProto(2, { 0: '--backend', 1: 'webgl2' })), TypeError)
    assert.throws(() => parseRunnerArgs(['--backend', 'webgl2\0bad']), /without NUL bytes|must be webgl2/)

    const arrayBrowser = Object.assign([], { newContext: async () => ({}) })
    await assert.rejects(() => openCleanPage(arrayBrowser, 8080), TypeError)
    await assert.rejects(() => openCleanPage({ newContext: async () => ({}) }, Symbol('p')), RangeError)
})

test('gauntlet and repro-noise-hang guard sparse arrays and Symbol backend formatting', () => {
    assert.throws(() => parseGauntletArgs(sparseWithProto(1, { 0: '--verbose' })), TypeError)
    assert.throws(() => urlForEffect('synth/noise', Symbol('b')), RangeError)

    assert.throws(() => parseReproArgs(sparseWithProto(1, { 0: '--warm' })), TypeError)
    assert.throws(() => buildReproUrl(Symbol('b')), RangeError)
    assert.throws(() => summarizeCompileLines(sparseWithProto(1, { 0: 'total=1ms' })), TypeError)
})

test('validate-webgpu-all guards Symbol dims, sparse pixel arrays, inherited fields, and sparse error arrays', () => {
    assert.throws(() => summarizeReadbackData(new Uint8Array(4), Symbol('w'), 1), RangeError)
    assert.throws(() => summarizeReadbackData(new Uint8Array(4), 1, Symbol('h')), RangeError)
    const sparseRgba = sparseWithProto(4, { 0: 10, 1: 20, 2: 30, 3: 255 })
    assert.throws(() => summarizeReadbackData(sparseRgba, 1, 1), RangeError)

    const inheritedInput = Object.create({
        compileResult: { status: 'ok' },
        readback: { ok: true, nonZeroFrac: 0.5, nonTransparentFrac: 1 },
        errors: [],
    })
    assert.equal(classifyValidationResult(inheritedInput).failed, true)

    const inheritedReadback = classifyValidationResult({
        compileResult: { status: 'ok' },
        readback: Object.create({ ok: true, nonZeroFrac: 0.5, nonTransparentFrac: 1 }),
        errors: [],
    })
    assert.equal(inheritedReadback.readbackMissing, true)

    const sparseErrors = new Array(2)
    sparseErrors[0] = { type: 'error', text: 'IOSurface error' }
    assert.equal(isIosurfaceRetryable({ failed: true, errors: sparseErrors }), false)
    assert.equal(isIosurfaceRetryable(Object.create({ failed: true, readback: { err: 'x' } })), false)
})

test('gauntlet rejects negative compile durations and malformed or unsafe writeCsv row fields', () => {
    assert.throws(() => parseCompileLine('[compile-glsl node_0] total=-1.5ms'), RangeError)

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-gauntlet-guards-'))
    try {
        const csvPath = path.join(tmpDir, 'out.csv')
        const baseRow = {
            effectId: 'synth/noise',
            status: 'ok',
            pipelineMs: 10,
            worstProgramMs: 5,
            sumProgramMs: 5,
            programCount: 1,
            errorCount: 0,
            compileLines: [],
        }
        assert.throws(() => writeCsv(csvPath, [{ ...baseRow, effectId: 'synth/a,b' }], 'glsl'), TypeError)
        assert.throws(() => writeCsv(csvPath, [{ ...baseRow, status: 'ok\ninjected' }], 'glsl'), TypeError)
        assert.throws(() => writeCsv(csvPath, [{ ...baseRow, pipelineMs: -1 }], 'glsl'), RangeError)
        assert.throws(() => writeCsv(csvPath, [{ ...baseRow, worstProgramMs: -0.5 }], 'glsl'), RangeError)
        assert.throws(() => writeCsv(csvPath, [{ ...baseRow, sumProgramMs: -0.5 }], 'glsl'), RangeError)
        assert.throws(() => writeCsv(csvPath, [{ ...baseRow, programCount: 1.5 }], 'glsl'), RangeError)
        assert.throws(() => writeCsv(csvPath, [{ ...baseRow, programCount: -1 }], 'glsl'), RangeError)
        assert.throws(() => writeCsv(csvPath, [{ ...baseRow, errorCount: -1 }], 'glsl'), RangeError)
        assert.throws(() => writeCsv(csvPath, [{ ...baseRow, errorCount: 1.5 }], 'glsl'), RangeError)
        assert.throws(() => writeCsv(csvPath, [{ ...baseRow, compileLines: 'not-array' }], 'glsl'), TypeError)
        assert.throws(() => writeCsv(csvPath, [{ ...baseRow, compileLines: ['ok\0bad'] }], 'glsl'), TypeError)

        let pipelineReads = 0
        const singleReadRow = {
            ...baseRow,
            compileLines: undefined,
            get pipelineMs() {
                pipelineReads++
                return pipelineReads === 1 ? 10 : 999
            },
        }
        writeCsv(csvPath, [singleReadRow], 'glsl')
        assert.equal(pipelineReads, 1)
        const text = fs.readFileSync(csvPath, 'utf8')
        assert.match(text, /glsl,synth\/noise,ok,10,5\.0,5\.0,1,0,""/)
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
    }
})
