import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'

import { agreementProgram, parameterCases, effectCases } from './agreement-cases.mjs'
import { parseRunnerArgs, resolveStaticFilePath, withSceneBrowser, openCleanPage } from './scene-composition-harness.mjs'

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

test('scene-composition-harness strips fragments, handles root prefix, closes context on setup failure, and formats pageerror safely', async () => {
    assert.equal(
        resolveStaticFilePath('/shaders/tests/blank.html#section', '/tmp/nm-root'),
        path.join(path.resolve('/tmp/nm-root'), 'shaders', 'tests', 'blank.html'),
    )
    assert.equal(
        resolveStaticFilePath('/index.html', '/'),
        path.join(path.resolve('/'), 'index.html'),
    )

    let closedOnNewPage = false
    const failingNewPageBrowser = {
        newContext: async () => ({
            newPage: async () => { throw new Error('newPage boom') },
            close: async () => { closedOnNewPage = true },
        }),
    }
    await assert.rejects(() => openCleanPage(failingNewPageBrowser, 8000), /newPage boom/)
    assert.equal(closedOnNewPage, true)

    let closedOnGoto = false
    const failingGotoBrowser = {
        newContext: async () => ({
            newPage: async () => ({
                on: () => {},
                goto: async () => { throw new Error('goto boom') },
            }),
            close: async () => { closedOnGoto = true },
        }),
    }
    await assert.rejects(() => openCleanPage(failingGotoBrowser, 8000), /goto boom/)
    assert.equal(closedOnGoto, true)

    const listeners = new Map()
    const okBrowser = {
        newContext: async () => ({
            newPage: async () => ({
                on: (event, cb) => listeners.set(event, cb),
                goto: async () => {},
            }),
            close: async () => {},
        }),
    }
    const { errors } = await openCleanPage(okBrowser, 8000)
    const onPageError = listeners.get('pageerror')
    assert.equal(typeof onPageError, 'function')
    onPageError(null)
    onPageError(Symbol('err'))
    assert.deepEqual(errors, ['pageerror: null', 'pageerror: Symbol(err)'])
})
