import test from 'node:test'
import assert from 'node:assert/strict'

import { parseGeneratePortableSchemaArgs } from '../../shaders/scripts/generate-portable-schema.mjs'
import {
    documentationFiles,
    parseGenerateStabilityDocsArgs,
    readDocumentation,
    readProse,
} from '../../shaders/scripts/generate-stability-docs.mjs'
import {
    auditEffectDiscreteInts,
    checkW25DiscreteInts,
    parseDiscreteIntArgs,
} from '../../scripts/check-w25-discrete-ints.mjs'

test('generate-portable-schema.mjs rejects non-string CLI entries and duplicate --check', () => {
    assert.throws(() => parseGeneratePortableSchemaArgs([123]), TypeError)
    assert.throws(() => parseGeneratePortableSchemaArgs(['--check', null]), TypeError)
    assert.throws(() => parseGeneratePortableSchemaArgs(['--check', '--check']), /Duplicate|--check/i)
})

test('generate-stability-docs.mjs rejects non-string CLI entries, duplicate --check, and NUL-byte root paths', () => {
    assert.throws(() => parseGenerateStabilityDocsArgs([123]), TypeError)
    assert.throws(() => parseGenerateStabilityDocsArgs(['--check', null]), TypeError)
    assert.throws(() => parseGenerateStabilityDocsArgs(['--check', '--check']), /Duplicate|--check/i)

    assert.throws(() => documentationFiles('/tmp/root\0bad'), /without NUL bytes/i)
    assert.throws(() => readDocumentation('/tmp/root\0bad'), /without NUL bytes/i)
    assert.throws(() => readProse('/tmp/root\0bad'), /without NUL bytes/i)
})

test('check-w25-discrete-ints.mjs rejects non-string CLI entries, invalid requiredIntParams, and malformed approvedParams', async () => {
    assert.throws(() => parseDiscreteIntArgs([123]), TypeError)
    assert.throws(() => parseDiscreteIntArgs([null]), TypeError)

    assert.throws(() => auditEffectDiscreteInts('filter/blur', {}, { requiredIntParams: 'radiusX' }), TypeError)
    assert.throws(() => auditEffectDiscreteInts('filter/blur', {}, { requiredIntParams: [123] }), TypeError)
    assert.throws(() => auditEffectDiscreteInts('filter/blur', {}, { requiredIntParams: [''] }), TypeError)

    await assert.rejects(() => checkW25DiscreteInts('/tmp/root\0bad'), /without NUL bytes/i)
    await assert.rejects(() => checkW25DiscreteInts('/tmp', { approvedParams: [null] }), TypeError)
    await assert.rejects(() => checkW25DiscreteInts('/tmp', { approvedParams: [{ effectId: '', param: 'x' }] }), TypeError)
})
