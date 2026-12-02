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
