import test from 'node:test'
import assert from 'node:assert/strict'

import {
    baselineForGpu,
    compareFrame,
    rowsInOrder,
    withGpuBaseline,
} from '../scripts/pin-baselines.mjs'
import {
    featureEntry,
    findRegions,
    grammarProduction,
    markGrammar,
    regionBody,
    unmarked,
} from '../scripts/generate-stability-docs.mjs'

test('pin-baselines guards prototype GPU keys, __proto__, unknown readback orders, invalid dimensions, and null inputs', () => {
    assert.throws(() => baselineForGpu({ baselines: {} }, 'toString'), /No pin baseline for this GPU: toString/)
    assert.throws(() => withGpuBaseline(null, null), /GPU could not be identified/)
    assert.throws(
        () => withGpuBaseline(null, { case: 'c', resolution: [1, 1], gpu: '__proto__', webgl2: {}, webgpu: {} }),
        /Refusing reserved GPU key/,
    )
    assert.throws(() => rowsInOrder(new Uint8Array(4), 1, 1, 'top-down', 'bogus'), /Unknown target readback order/)
    assert.throws(() => rowsInOrder(new Uint8Array(4), 1, 1, 'bogus', 'top-down'), /Unknown source readback order/)
    assert.throws(() => rowsInOrder(new Uint8Array(0), 0, 0, 'top-down', 'top-down'), /Invalid frame dimensions/)
    assert.throws(() => rowsInOrder(null, 1, 1, 'top-down', 'top-down'), TypeError)
    assert.throws(() => compareFrame('webgl2', {}, null), TypeError)
})

test('generate-stability-docs handles CRLF regions and guards missing prose entries and null inputs', () => {
    const crlf = 'intro\r\n.. stability:begin scene.fog\r\nold\r\n.. stability:end scene.fog\r\n'
    const regions = findRegions(crlf)
    assert.equal(regions.length, 1)
    assert.equal(regions[0].key, 'scene.fog')

    assert.throws(() => findRegions(null), TypeError)
    assert.throws(() => featureEntry('page.rst', 'toString', {}), /missing experimental prose entry for 'toString'/)
    assert.throws(() => regionBody('page.rst', 'scene.fog', {}, null), TypeError)
    assert.equal(grammarProduction(null), null)
    assert.equal(unmarked(null), '')
    assert.throws(() => markGrammar('   FogCall ::= "fog"', null), TypeError)
})
