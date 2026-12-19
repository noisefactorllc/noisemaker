import assert from 'node:assert/strict'
import test from 'node:test'

import { parseDimensionPercent } from '../src/runtime/dimension-percent.js'

test('GAP-805: parseDimensionPercent requires own allowZero option property', () => {
    assert.equal(parseDimensionPercent('0%'), null)
    assert.equal(parseDimensionPercent('0%', {}), null)
    assert.equal(parseDimensionPercent('0%', { allowZero: true }), 0)
    assert.equal(parseDimensionPercent('0%', { allowZero: false }), null)
    assert.equal(parseDimensionPercent('0%', Object.create({ allowZero: true })), null)
    assert.equal(
        parseDimensionPercent('0%', Object.assign(Object.create({ allowZero: true }), { allowZero: undefined })),
        null
    )
    assert.equal(parseDimensionPercent('50%', Object.create({ allowZero: true })), 50)
    assert.equal(parseDimensionPercent('0%', null), null)
})
