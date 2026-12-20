import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

import { parseGeneratePortableSchemaArgs } from '../../shaders/scripts/generate-portable-schema.mjs'
import {
    documentationFiles,
    featureEntry,
    fillRegions,
    parseGenerateStabilityDocsArgs,
    readDocumentation,
    readProse,
    regionBody,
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

    const validProse = {
        feat: {
            title: 'Feature',
            does: 'Does something.',
            page: { label: 'feat-label', url: 'https://example.invalid/feat' },
        },
    }
    assert.throws(() => featureEntry('README\0.md', 'feat', validProse), TypeError)
    assert.throws(() => featureEntry('README.md', 'feat\0bad', validProse), TypeError)
    assert.throws(() => regionBody('README\0.md', 'experimental-features', validProse, {}), TypeError)
    assert.throws(() => regionBody('README.md', 'scene\0fog', validProse, {}), TypeError)
    assert.throws(() => fillRegions('README\0.md', 'plain text', validProse, {}), TypeError)

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-stability-root-guards-'))
    const fileRoot = path.join(tmpRoot, 'not-a-dir')
    const missingRoot = path.join(tmpRoot, 'missing-dir')
    const emptyRepo = path.join(tmpRoot, 'empty-repo')
    const docsOnlyRepo = path.join(tmpRoot, 'docs-only-repo')
    try {
        fs.writeFileSync(fileRoot, 'not a dir\n')
        fs.mkdirSync(emptyRepo, { recursive: true })
        fs.mkdirSync(path.join(docsOnlyRepo, 'docs', 'shaders'), { recursive: true })

        assert.throws(() => documentationFiles(fileRoot), /requires an existing root directory/)
        assert.throws(() => documentationFiles(missingRoot), /requires an existing root directory/)
        assert.throws(() => documentationFiles(emptyRepo), /requires an existing docs\/shaders directory/)
        assert.throws(() => readDocumentation(fileRoot), /requires an existing root directory/)
        assert.throws(() => readDocumentation(missingRoot), /requires an existing root directory/)
        assert.throws(() => readDocumentation(docsOnlyRepo), /must be a regular file/)
        assert.throws(() => readProse(fileRoot), /requires an existing root directory/)
        assert.throws(() => readProse(missingRoot), /requires an existing root directory/)
        assert.throws(() => readProse(emptyRepo), /must be a regular file/)
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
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
