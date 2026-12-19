import test from 'node:test'
import assert from 'node:assert/strict'

import { agreementProgram, parameterCases, effectCases } from './agreement-cases.mjs'
import { parseRunnerArgs, withSceneBrowser, openCleanPage } from './scene-composition-harness.mjs'

test('agreement-cases validates effect, definition, and params objects', () => {
    assert.throws(() => agreementProgram(null), TypeError)
    assert.throws(() => agreementProgram({ namespace: 'synth' }), TypeError)
    assert.throws(() => agreementProgram({ namespace: 'synth', instance: { func: 'noise' } }, null), TypeError)
    assert.throws(() => agreementProgram({ namespace: 'synth', instance: { func: 'noise' } }, []), TypeError)

    assert.throws(() => parameterCases(null), TypeError)
    assert.throws(() => parameterCases([]), TypeError)
    assert.deepEqual(parameterCases({ globals: {} }), [{ name: 'default', params: {} }])

    assert.throws(() => effectCases(null), TypeError)
    assert.throws(() => effectCases({ namespace: 'synth' }), TypeError)
})

test('scene-composition-harness validates missing/flag values, withSceneBrowser callback, and openCleanPage port', async () => {
    assert.throws(() => parseRunnerArgs(['--backend']), /requires a value/)
    assert.throws(() => parseRunnerArgs(['--backend', '']), /requires a value/)
    assert.throws(() => parseRunnerArgs(['--backend', '--workers']), /requires a value/)
    assert.throws(() => parseRunnerArgs(['--workers']), /requires a value/)
    assert.throws(() => parseRunnerArgs(['--retries']), /requires a value/)
    assert.throws(() => parseRunnerArgs(['--cycles']), /requires a value/)

    await assert.rejects(() => withSceneBrowser(null), TypeError)
    await assert.rejects(() => openCleanPage(null, 8000), TypeError)
    await assert.rejects(() => openCleanPage({ newContext: async () => {} }, 0), RangeError)
    await assert.rejects(() => openCleanPage({ newContext: async () => {} }, 70000), RangeError)
    await assert.rejects(() => openCleanPage({ newContext: async () => {} }, NaN), RangeError)
})
