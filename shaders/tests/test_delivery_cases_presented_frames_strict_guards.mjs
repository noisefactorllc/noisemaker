import test from 'node:test'
import assert from 'node:assert/strict'

import { pairMovedIds, prepareDeliveryCases } from './portable-delivery-cases.mjs'
import {
    buildParticleDepositControl,
    validateParticleDepositControl,
    validatePresentedObservation,
    validatePresentedCoverage,
    validateDeliveryCoverage,
    validateExecutionRefusal,
} from './portable-presented-frames.mjs'

test('portable-delivery-cases validates root path, cases object, and namespace/name IDs', () => {
    assert.throws(() => prepareDeliveryCases('', {}), TypeError)
    assert.throws(() => prepareDeliveryCases('/tmp/bad\0root', {}), TypeError)
    assert.throws(() => prepareDeliveryCases('/tmp/valid', null), TypeError)
    assert.throws(() => prepareDeliveryCases('/tmp/valid', []), TypeError)

    assert.throws(() => pairMovedIds([123], ['synth/noise']), TypeError)
    assert.throws(() => pairMovedIds(['malformed'], ['synth/noise']), RangeError)
    assert.throws(() => pairMovedIds(['synth/noise'], ['bad-ref']), RangeError)
    assert.throws(() => pairMovedIds(['synth/noise'], ['synth/noise'], ['bad-retired']), RangeError)
    assert.deepEqual(pairMovedIds(['vj/foo'], ['synth/foo']), { 'vj/foo': 'synth/foo' })
})

test('portable-presented-frames validates plain-object inputs across builders and validators', () => {
    assert.throws(() => buildParticleDepositControl(null), TypeError)
    assert.throws(() => buildParticleDepositControl([]), TypeError)
    assert.throws(() => validateParticleDepositControl(null), TypeError)
    assert.throws(() => validateParticleDepositControl([]), TypeError)
    assert.throws(() => validatePresentedObservation(null), TypeError)
    assert.throws(() => validatePresentedObservation({}, null), TypeError)
    assert.throws(() => validatePresentedObservation({}, []), TypeError)
    assert.throws(() => validatePresentedCoverage(null, ['synth/noise']), TypeError)
    assert.throws(() => validatePresentedCoverage([], ['synth/noise']), TypeError)
    assert.throws(() => validateDeliveryCoverage(null, ['synth/noise']), TypeError)
    assert.throws(() => validateDeliveryCoverage({}, ['synth/noise'], null), TypeError)
    assert.throws(() => validateDeliveryCoverage({}, ['synth/noise'], {}, []), TypeError)
    assert.throws(() => validateExecutionRefusal(null, { capability: 'x', version: 1 }), TypeError)
    assert.throws(() => validateExecutionRefusal({}, null), TypeError)
})
