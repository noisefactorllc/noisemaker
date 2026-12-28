import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
    parseGeneratePortableSchemaArgs,
    renderPortableSchema,
} from '../scripts/generate-portable-schema.mjs'
import {
    describeSchemaNode,
    parseGeneratePortableTablesArgs,
    renderPortableTables,
} from '../scripts/generate-portable-tables.mjs'
import {
    buildCatalog,
    parseGenerateEffectStringsArgs,
} from '../scripts/generate-effect-strings.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const SCHEMA_SCRIPT = path.join(REPO_ROOT, 'shaders/scripts/generate-portable-schema.mjs')
const TABLES_SCRIPT = path.join(REPO_ROOT, 'shaders/scripts/generate-portable-tables.mjs')
const STRINGS_SCRIPT = path.join(REPO_ROOT, 'shaders/scripts/generate-effect-strings.mjs')

test('portable schema constrains payload paths, shared paths and top-level metadata', () => {
    const schema = JSON.parse(renderPortableSchema())
    const asset = new RegExp(schema.$defs.pointAttributeEntry.properties.asset.pattern)
    const include = new RegExp(schema.properties.includes.items.pattern)
    for (const [pattern, base, leaf] of [[asset, 'assets', 'points.bin'], [include, 'shared', 'color.wgsl']]) {
        assert.ok(pattern.test(`${base}/nested/${leaf}`))
        for (const segment of ['.', '..', '', 'a\\b']) assert.ok(!pattern.test(`${base}/${segment}/${leaf}`))
    }
    for (const [key, rule] of Object.entries(schema.properties)) {
        assert.ok(Object.keys(rule).length, key)
    }
    assert.equal(schema.properties.openCategories.items.type, 'string')
    assert.equal(schema.properties.externalMesh.type, 'string')
})

test('generate-portable-schema rejects unknown CLI flags instead of overwriting schema', () => {
    assert.deepEqual(parseGeneratePortableSchemaArgs([]), { check: false })
    assert.deepEqual(parseGeneratePortableSchemaArgs(['--check']), { check: true })
    assert.throws(() => parseGeneratePortableSchemaArgs(['--chek']), /Unknown argument/)

    const cliUnknown = spawnSync(process.execPath, [SCHEMA_SCRIPT, '--chek'], {
        encoding: 'utf8',
        timeout: 15000,
    })
    assert.equal(cliUnknown.status, 2)
    assert.match(cliUnknown.stderr, /Unknown argument: --chek/)

    const cliCheck = spawnSync(process.execPath, [SCHEMA_SCRIPT, '--check'], {
        encoding: 'utf8',
        timeout: 15000,
    })
    assert.equal(cliCheck.status, 0, cliCheck.stderr)
    assert.match(cliCheck.stdout, /is current/)
    assert.ok(renderPortableSchema().includes('"$schema"'))
})

test('generate-portable-tables rejects unknown CLI flags and guards describeSchemaNode refs and cycles', () => {
    assert.deepEqual(parseGeneratePortableTablesArgs([]), { check: false })
    assert.deepEqual(parseGeneratePortableTablesArgs(['--check']), { check: true })
    assert.throws(() => parseGeneratePortableTablesArgs(['--chek']), /Unknown argument/)

    assert.throws(() => describeSchemaNode(null, {}), TypeError)
    assert.throws(() => describeSchemaNode([], {}), TypeError)
    assert.throws(() => describeSchemaNode({ $ref: '#/$defs/missing' }, {}), /Unknown schema \$ref/)
    assert.throws(() => describeSchemaNode({ $ref: '#/$defs/toString' }, {}), /Unknown schema \$ref/)
    assert.throws(
        () => describeSchemaNode({ $ref: '#/$defs/a' }, { a: { $ref: '#/$defs/b' }, b: { $ref: '#/$defs/a' } }),
        /Cyclic schema \$ref/
    )

    const cliUnknown = spawnSync(process.execPath, [TABLES_SCRIPT, '--chek'], {
        encoding: 'utf8',
        timeout: 15000,
    })
    assert.equal(cliUnknown.status, 2)
    assert.match(cliUnknown.stderr, /Unknown argument: --chek/)

    const cliCheck = spawnSync(process.execPath, [TABLES_SCRIPT, '--check'], {
        encoding: 'utf8',
        timeout: 15000,
    })
    assert.equal(cliCheck.status, 0, cliCheck.stderr)
    assert.match(cliCheck.stdout, /is current/)
    assert.ok(renderPortableTables().includes('Pass properties'))
})

test('generate-portable-tables handles unbounded arrays, inverted array bounds, and falsy $ref values', () => {
    assert.equal(
        describeSchemaNode({ type: 'array', items: { type: 'string' } }),
        'array of 0 to any number of items, each: string'
    )
    assert.equal(
        describeSchemaNode({ type: 'array' }),
        'array of 0 to any number of items, each: any value'
    )
    assert.equal(
        describeSchemaNode({ type: 'array', minItems: 2, maxItems: 2, items: { type: 'number' } }),
        'array of 2 items, each: number'
    )
    assert.equal(
        describeSchemaNode({ type: 'array', minItems: 1, items: { type: 'integer' } }),
        'array of 1 to any number of items, each: integer'
    )
    assert.equal(
        describeSchemaNode({ type: 'array', maxItems: 4, items: { type: 'boolean' } }),
        'array of 0 to 4 items, each: boolean'
    )
    assert.throws(
        () => describeSchemaNode({ type: 'array', minItems: 3, maxItems: 1 }),
        RangeError
    )
    for (const badRef of ['', null, 0, false]) {
        assert.throws(() => describeSchemaNode({ $ref: badRef }, {}), /Unknown schema \$ref/)
    }
})

test('generate-effect-strings rejects unknown CLI flags and reads JSON-only effect packages cleanly', async () => {
    assert.deepEqual(parseGenerateEffectStringsArgs([]), {})
    assert.throws(() => parseGenerateEffectStringsArgs(['--check']), /Unknown argument/)

    const cliUnknown = spawnSync(process.execPath, [STRINGS_SCRIPT, '--check'], {
        encoding: 'utf8',
        timeout: 15000,
    })
    assert.equal(cliUnknown.status, 2)
    assert.match(cliUnknown.stderr, /Unknown argument: --check/)

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'effect-strings-guards-'))
    try {
        const jsonFileName = ['definition', 'json'].join('.')
        const effectDir = path.join(tmp, 'synth', 'jsonOnly')
        fs.mkdirSync(effectDir, { recursive: true })
        fs.writeFileSync(
            path.join(effectDir, jsonFileName),
            JSON.stringify({
                name: 'JSON Only',
                description: 'Loaded without a JS wrapper',
                globals: {
                    mode: {
                        type: 'int',
                        ui: { label: 'mode', control: 'dropdown' },
                        choices: { header: null, alphaBeta: 1 },
                    },
                    hiddenParam: {
                        type: 'float',
                        ui: { control: false },
                    },
                },
            })
        )
        const catalog = await buildCatalog(tmp)
        assert.equal(catalog['@ns/synth'], 'synth')
        assert.equal(catalog['synth/jsonOnly'], 'JSON Only')
        assert.equal(catalog['synth/jsonOnly#desc'], 'Loaded without a JS wrapper')
        assert.equal(catalog['synth/jsonOnly.mode'], 'mode')
        assert.equal(catalog['synth/jsonOnly.mode.alphaBeta'], 'alpha beta')
        assert.equal('synth/jsonOnly.mode.header' in catalog, false)
        assert.equal('synth/jsonOnly.hiddenParam' in catalog, false)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})
