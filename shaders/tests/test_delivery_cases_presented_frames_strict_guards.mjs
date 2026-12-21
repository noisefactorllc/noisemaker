import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'

import { collectionAdditions, pairMovedIds, prepareDeliveryCases, renamedCollectionIds } from './portable-delivery-cases.mjs'
import {
    buildParticleDepositControl,
    validateParticleDepositControl,
    validatePresentedObservation,
    validatePresentedCoverage,
    validateDeliveryCoverage,
    validateExecutionRefusal,
} from './portable-presented-frames.mjs'

test('portable-delivery-cases validates root path, cases object, and namespace/name IDs', async () => {
    await assert.rejects(() => prepareDeliveryCases('', {}), TypeError)
    await assert.rejects(() => prepareDeliveryCases('/tmp/bad\0root', {}), TypeError)
    await assert.rejects(() => prepareDeliveryCases('/tmp/valid', null), TypeError)
    await assert.rejects(() => prepareDeliveryCases('/tmp/valid', []), TypeError)

    assert.throws(() => pairMovedIds([123], ['synth/noise']), TypeError)
    assert.throws(() => pairMovedIds(['malformed'], ['synth/noise']), RangeError)
    assert.throws(() => pairMovedIds(['synth/noise'], ['bad-ref']), RangeError)
    assert.throws(() => pairMovedIds(['synth/noise'], ['synth/noise'], ['bad-retired']), RangeError)
    assert.deepEqual(pairMovedIds(['vj/foo'], ['synth/foo']), { 'vj/foo': 'synth/foo' })

    const thisFile = fileURLToPath(import.meta.url)
    assert.throws(() => collectionAdditions('/tmp/does-not-exist-delivery-cases', '0'.repeat(40), []), /root path does not exist/)
    assert.throws(() => collectionAdditions(thisFile, '0'.repeat(40), []), /root path must be a directory/)
    await assert.rejects(() => prepareDeliveryCases('/tmp/does-not-exist-delivery-cases', {}), /root path does not exist/)
    await assert.rejects(() => prepareDeliveryCases(thisFile, {}), /root path must be a directory/)
    await assert.rejects(() => prepareDeliveryCases(thisFile, { 'synth/noise': null }), TypeError)
    await assert.rejects(() => prepareDeliveryCases(thisFile, { 'synth/noise': [] }), TypeError)

    const memberA = { id: 'vj/a', name: 'Alpha', shaders: ['glsl:1'] }
    const memberB = { id: 'vj/b', name: 'Alpha', shaders: ['glsl:1'] }
    assert.throws(() => renamedCollectionIds(['vj/a', 'vj/a'], [memberA], [memberB]), /duplicate introduced collection ID/)
    assert.throws(
        () => renamedCollectionIds(['vj/a'], [{ id: Symbol('bad'), name: 'Alpha', shaders: ['glsl:1'] }], [memberB]),
        err => err.name === 'AssertionError' && /Symbol\(bad\): missing collection ID/.test(err.message),
    )
    assert.throws(
        () => renamedCollectionIds(['vj/a'], [{ id: Object.create(null), name: 'Alpha', shaders: ['glsl:1'] }], [memberB]),
        err => err.name === 'AssertionError' && /missing collection ID/.test(err.message),
    )
    assert.throws(() => renamedCollectionIds(['vj/a'], [{ id: 'vj/a', name: 'Alpha\0', shaders: ['glsl:1'] }], [memberB]), /missing collection title/)
    assert.throws(() => renamedCollectionIds(['vj/a'], [{ id: 'vj/a', name: 'Alpha', shaders: ['glsl:1\0'] }], [memberB]), /missing collection shaders/)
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
