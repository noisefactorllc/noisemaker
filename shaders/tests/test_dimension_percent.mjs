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

test('dimension percentages accept decimal fractions and reject malformed or overflowing numbers', () => {
    assert.equal(parseDimensionPercent('125.25%'), 125.25)
    for (const invalid of ['%', '.%', '5.%', '5.0', '9'.repeat(309) + '%']) {
        assert.equal(parseDimensionPercent(invalid, { allowZero: true }), null, invalid)
    }
})
