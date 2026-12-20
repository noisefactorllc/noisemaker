import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
    buildW25WaveDocument,
    checkW25WavesFile,
    parseGenerateW25WavesArgs,
} from '../scripts/generate-w25-waves.mjs'
import {
    describeSchemaNode,
    parseGeneratePortableTablesArgs,
} from '../scripts/generate-portable-tables.mjs'
import {
    buildCatalog,
    parseGenerateEffectStringsArgs,
} from '../scripts/generate-effect-strings.mjs'

test('generate-w25-waves validates array CLI args and non-empty string paths', async () => {
    assert.throws(() => parseGenerateW25WavesArgs('--write'), TypeError)
    assert.throws(() => parseGenerateW25WavesArgs(null), TypeError)
    assert.deepEqual(parseGenerateW25WavesArgs(['--check']), { write: false, check: true })

    await assert.rejects(() => buildW25WaveDocument(''), TypeError)
    await assert.rejects(() => buildW25WaveDocument(null), TypeError)
    await assert.rejects(() => checkW25WavesFile('', 'waves.json'), TypeError)
    await assert.rejects(() => checkW25WavesFile('/example/root', ''), TypeError)
})

test('generate-portable-tables validates array CLI args and malformed schema node collections', () => {
    assert.throws(() => parseGeneratePortableTablesArgs('--check'), TypeError)
    assert.throws(() => parseGeneratePortableTablesArgs(null), TypeError)
    assert.deepEqual(parseGeneratePortableTablesArgs(['--check']), { check: true })

    assert.throws(() => describeSchemaNode({ enum: 'not-an-array' }), TypeError)
    assert.throws(() => describeSchemaNode({ anyOf: 'not-an-array' }), TypeError)
    assert.throws(
        () => describeSchemaNode({ type: 'object', properties: 'abc', additionalProperties: false }),
        TypeError,
    )
    assert.throws(
        () => describeSchemaNode({ type: 'object', properties: [], additionalProperties: false }),
        TypeError,
    )
    assert.equal(describeSchemaNode({ type: 'boolean' }), 'boolean')
})

test('generate-effect-strings validates array CLI args, non-empty effectsRoot, and non-string effect/ui labels', async () => {
    assert.throws(() => parseGenerateEffectStringsArgs('bad'), TypeError)
    assert.throws(() => parseGenerateEffectStringsArgs(null), TypeError)
    assert.deepEqual(parseGenerateEffectStringsArgs([]), {})

    await assert.rejects(() => buildCatalog(''), TypeError)
    await assert.rejects(() => buildCatalog(null), TypeError)

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'effect-strings-guard-'))
    try {
        const effectDir = path.join(tmp, 'filter', 'sampleFx')
        fs.mkdirSync(effectDir, { recursive: true })
        const defFile = ['definition', 'json'].join('.')
        fs.writeFileSync(path.join(effectDir, defFile), JSON.stringify({
            name: 12345,
            description: { bad: true },
            globals: {
                amount: {
                    type: 'float',
                    ui: { label: ['not-a-string'], control: 'slider' },
                },
            },
        }))
        const catalog = await buildCatalog(tmp)
        assert.equal(catalog['filter/sampleFx'], 'sample fx')
        assert.equal(Object.hasOwn(catalog, 'filter/sampleFx#desc'), false)
        assert.equal(catalog['filter/sampleFx.amount'], 'amount')
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('generate-w25-waves rejects malformed existing awaiting, expectedFailures, and noiseRangeTolerances fields', async () => {
    for (const badAwaiting of ['not-an-array', null, {}, 123]) {
        await assert.rejects(
            () => buildW25WaveDocument('/example/root', { awaiting: badAwaiting }),
            (err) => err instanceof TypeError && /awaiting must be an array/.test(err.message),
        )
    }
    for (const badExpected of [[], null, 'bad', 123]) {
        await assert.rejects(
            () => buildW25WaveDocument('/example/root', { expectedFailures: badExpected }),
            (err) => err instanceof TypeError && /expectedFailures must be a plain object/.test(err.message),
        )
    }
    for (const badTolerances of [[], null, 'bad', 123]) {
        await assert.rejects(
            () => buildW25WaveDocument('/example/root', { noiseRangeTolerances: badTolerances }),
            (err) => err instanceof TypeError && /noiseRangeTolerances must be a plain object/.test(err.message),
        )
    }
})
