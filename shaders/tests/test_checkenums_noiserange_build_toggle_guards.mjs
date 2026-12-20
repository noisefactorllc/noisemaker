import test from 'node:test'
import assert from 'node:assert/strict'

import { compare, compareMasks, parseCheckEnumsArgs } from '../../scripts/checkEnums.js'
import { parseNoiseRangeArgs } from '../../scripts/check-w25-noise-range.mjs'
import { captureCanvas } from '../../scripts/lib/portable-viewer-server.mjs'
import { parseBuildCliArgs } from '../../scripts/build-cli.js'
import { parseBuildStandaloneCliArgs } from '../../scripts/build-standalone-cli.js'
import { parseBundleArgs } from '../../scripts/bundle.js'
import { parseBuildArgs } from '../../scripts/build.js'
import { ToggleSwitch } from '../../demo/shaders/lib/toggle-switch.js'

function sparseWithProto(len, entries) {
    const arr = new Array(len)
    Object.setPrototypeOf(arr, Object.assign(Object.create(Array.prototype), entries))
    return arr
}

test('checkEnums formats Symbol values safely, compares non-JSON mask shapes, and rejects sparse CLI arrays', () => {
    const enumDiffs = compare({ Mode: { A: Symbol('py') } }, { Mode: { A: 1 } })
    assert.equal(enumDiffs.length, 1)
    assert.match(enumDiffs[0], /Symbol\(py\)/)

    const symMaskDiffs = compareMasks({ M: Symbol('a') }, { M: Symbol('b') })
    assert.equal(symMaskDiffs.length, 1)
    assert.match(symMaskDiffs[0], /Symbol\(a\).*Symbol\(b\)/)

    const bigIntMaskDiffs = compareMasks({ M: [1n, 2n] }, { M: [1n, 3n] })
    assert.equal(bigIntMaskDiffs.length, 1)

    const sparseUpdate = sparseWithProto(1, { 0: '--update' })
    assert.throws(() => parseCheckEnumsArgs(sparseUpdate), TypeError)

    const nullProto = Object.create(null)
    const throwingVal = { toString() { throw new Error('boom') } }
    for (const bad of [nullProto, throwingVal]) {
        const enumNullDiffs = compare({ Mode: { A: bad } }, { Mode: { A: 1 } })
        assert.equal(enumNullDiffs.length, 1)
        assert.match(enumNullDiffs[0], /Enum Mode differs for A:/)

        const maskNullDiffs = compareMasks({ M: bad }, { M: [1, 1, 1] })
        assert.equal(maskNullDiffs.length, 1)
        assert.match(maskNullDiffs[0], /Mask M shape differs:/)
    }
})

test('check-w25-noise-range rejects sparse argv entries and sparse flag values', () => {
    const sparseFlag = sparseWithProto(1, { 0: '--all' })
    assert.throws(() => parseNoiseRangeArgs(sparseFlag), TypeError)

    const sparseVal = sparseWithProto(2, { 1: 'synth/noise' })
    sparseVal[0] = '--effect'
    assert.throws(() => parseNoiseRangeArgs(sparseVal), /--effect requires a value/)
})

test('portable-viewer-server captureCanvas rejects array frames and non-screenshot locators', () => {
    const arrayFrame = Object.assign([], {
        locator: () => ({ screenshot: () => 'ok' }),
    })
    assert.throws(() => captureCanvas(arrayFrame), TypeError)

    assert.throws(() => captureCanvas({ locator: () => null }), /screenshot\(\) method/)
    assert.throws(() => captureCanvas({ locator: () => ({ screenshot: 'nope' }) }), /screenshot\(\) method/)
})

test('build CLI arg parsers reject sparse arrays with inherited entries as TypeError', () => {
    const sparseArg = sparseWithProto(1, { 0: '--unknown' })
    assert.throws(() => parseBuildCliArgs(sparseArg), TypeError)
    assert.throws(() => parseBuildStandaloneCliArgs(sparseArg), TypeError)
    assert.throws(() => parseBundleArgs(sparseArg), TypeError)
    assert.throws(() => parseBuildArgs(sparseArg), TypeError)
})

test('ToggleSwitch guards non-function DOM/event members and retries style injection after appendChild failure', () => {
    const ts = new ToggleSwitch()
    ts._track = {
        contains: 123,
        classList: { toggle: 123 },
        setAttribute: 123,
    }
    ts._handleHostClick({ target: {}, preventDefault: 123 })
    assert.equal(ts.checked, true)

    const prevDocument = globalThis.document
    let attempts = 0
    const appended = []
    globalThis.document = {
        head: {
            appendChild(el) {
                attempts += 1
                if (attempts === 1) throw new Error('transient DOM error')
                appended.push(el)
            },
        },
        createElement(tag) {
            return { tagName: tag, id: '', textContent: '' }
        },
        getElementById() {
            return null
        },
    }
    try {
        const host = new ToggleSwitch()
        assert.throws(() => host.connectedCallback(), /transient DOM error/)
        host.connectedCallback()
        assert.equal(appended.length, 1)
        assert.equal(appended[0].id, 'toggle-switch-styles')
    } finally {
        if (prevDocument === undefined) delete globalThis.document
        else globalThis.document = prevDocument
    }
})
