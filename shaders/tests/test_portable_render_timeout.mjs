import assert from 'node:assert/strict'
import { test } from 'node:test'
import { renderCatalogCase } from './portable-catalog-render.mjs'

test('a hung render closes its page before the runner advances to another case', { timeout: 1000 }, async () => {
    let rejectEvaluation, closed = false
    const page = {
        on() {}, async goto() {}, async addScriptTag() {},
        evaluate() { return new Promise((resolve, reject) => { rejectEvaluation = reject }) },
        async close() { closed = true; rejectEvaluation?.(new Error('page closed')) },
    }
    const browser = { async newPage() { return page } }
    await assert.rejects(renderCatalogCase({ browser, baseUrl: 'https://render.invalid', repoRoot: '.',
        mode: 'modules', backend: 'webgl2', effectId: 'synth/example', timeoutMs: 25,
        renderCase: { effects: ['synth/example'], resolution: [2, 2], dsl: 'example().write(o0)' } }), /timed out/)
    assert.equal(closed, true)
})

test('renderCatalogCase guards unprintable mode, sparse/non-string effects, resolution overflow, browser/baseUrl, and Symbol pageerror', async () => {
    await assert.rejects(
        () => renderCatalogCase({ mode: Object.create(null), backend: 'webgl2' }),
        err => err instanceof assert.AssertionError && /unsupported loading mode \[unprintable\]/.test(err.message),
    )

    const sparseEffects = new Array(1)
    Object.setPrototypeOf(sparseEffects, Object.assign(Object.create(Array.prototype), { 0: 'synth/example' }))
    await assert.rejects(
        () => renderCatalogCase({
            mode: 'modules',
            backend: 'webgl2',
            effectId: 'synth/example',
            renderCase: { effects: sparseEffects, resolution: [2, 2] },
        }),
        TypeError,
    )
    await assert.rejects(
        () => renderCatalogCase({
            mode: 'modules',
            backend: 'webgl2',
            effectId: 'synth/example',
            renderCase: { effects: [123, 'synth/example'], resolution: [2, 2] },
        }),
        TypeError,
    )

    await assert.rejects(
        () => renderCatalogCase({
            mode: 'modules',
            backend: 'webgl2',
            effectId: 'synth/example',
            renderCase: { effects: ['synth/example'], resolution: [2 ** 30, 2 ** 30] },
        }),
        RangeError,
    )

    const validCase = { effects: ['synth/example'], resolution: [2, 2], dsl: 'example().write(o0)' }
    await assert.rejects(
        () => renderCatalogCase({ browser: null, baseUrl: 'https://render.invalid', mode: 'modules', backend: 'webgl2', effectId: 'synth/example', renderCase: validCase }),
        err => err instanceof TypeError && /browser with newPage\(\)/.test(err.message),
    )
    await assert.rejects(
        () => renderCatalogCase({ browser: { newPage: async () => ({}) }, baseUrl: '', mode: 'modules', backend: 'webgl2', effectId: 'synth/example', renderCase: validCase }),
        err => err instanceof TypeError && /non-empty baseUrl/.test(err.message),
    )

    let onPageError
    const page = {
        on(event, cb) { if (event === 'pageerror') onPageError = cb },
        async goto() {
            onPageError?.(null)
            onPageError?.(Symbol('boom'))
            throw new Error('stop-after-pageerror')
        },
        async close() {},
    }
    await assert.rejects(
        () => renderCatalogCase({
            browser: { async newPage() { return page } },
            baseUrl: 'https://render.invalid',
            mode: 'modules',
            backend: 'webgl2',
            effectId: 'synth/example',
            renderCase: validCase,
        }),
        /stop-after-pageerror/,
    )
})
