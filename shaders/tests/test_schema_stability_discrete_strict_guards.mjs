import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

import * as schemaMod from '../../shaders/scripts/generate-portable-schema.mjs'
const { parseGeneratePortableSchemaArgs } = schemaMod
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

test('generate-portable-schema.mjs preflights schema path and guards isDirectEntry argv1', () => {
    assert.equal(typeof schemaMod.assertSchemaOutputPath, 'function')
    assert.equal(typeof schemaMod.isDirectEntry, 'function')

    assert.throws(() => schemaMod.assertSchemaOutputPath(''), TypeError)
    assert.throws(() => schemaMod.assertSchemaOutputPath('/tmp/schema\0.json'), TypeError)

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-schema-path-guards-'))
    try {
        const schemaDir = path.join(tmp, 'schema-dir')
        const fileParent = path.join(tmp, 'file-parent')
        const okFile = path.join(tmp, 'nested', 'schema.json')
        fs.mkdirSync(schemaDir)
        fs.writeFileSync(fileParent, 'not a dir\n')

        assert.throws(() => schemaMod.assertSchemaOutputPath(schemaDir), /must not be a directory/)
        assert.throws(() => schemaMod.assertSchemaOutputPath(path.join(fileParent, 'schema.json')), /parent exists and is not a directory/)
        assert.equal(schemaMod.assertSchemaOutputPath(okFile), null)

        const existing = path.join(tmp, 'existing.json')
        fs.writeFileSync(existing, '{}\n')
        assert.equal(schemaMod.assertSchemaOutputPath(existing)?.isFile(), true)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }

    assert.equal(schemaMod.isDirectEntry(path.resolve('shaders/scripts/generate-portable-schema.mjs')), true)
    assert.equal(schemaMod.isDirectEntry(path.resolve('scripts/bundle.js')), false)
    assert.equal(schemaMod.isDirectEntry(''), false)
    assert.equal(schemaMod.isDirectEntry(null), false)
    assert.equal(schemaMod.isDirectEntry(123), false)
    assert.equal(schemaMod.isDirectEntry('/tmp/schema\0.mjs'), false)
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
    assert.throws(() => parseDiscreteIntArgs(['--unknown\0flag']), /without NUL bytes|NUL/i)

    assert.throws(() => auditEffectDiscreteInts('filter/blur', {}, { requiredIntParams: 'radiusX' }), TypeError)
    assert.throws(() => auditEffectDiscreteInts('filter/blur', {}, { requiredIntParams: [123] }), TypeError)
    assert.throws(() => auditEffectDiscreteInts('filter/blur', {}, { requiredIntParams: [''] }), TypeError)

    await assert.rejects(() => checkW25DiscreteInts('/tmp/root\0bad'), /without NUL bytes/i)
    await assert.rejects(() => checkW25DiscreteInts('/tmp', { approvedParams: [null] }), TypeError)
    await assert.rejects(() => checkW25DiscreteInts('/tmp', { approvedParams: [{ effectId: '', param: 'x' }] }), TypeError)
})
