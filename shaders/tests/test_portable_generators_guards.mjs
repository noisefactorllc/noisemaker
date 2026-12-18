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

test('generate-portable-schema rejects unknown CLI flags instead of overwriting schema and handles symlinks', () => {
    assert.deepEqual(parseGeneratePortableSchemaArgs([]), { check: false })
    assert.deepEqual(parseGeneratePortableSchemaArgs(['--check']), { check: true })
    assert.throws(() => parseGeneratePortableSchemaArgs(['--chek']), /Unknown argument/)

    const cliUnknown = spawnSync(process.execPath, [SCHEMA_SCRIPT, '--chek'], {
        encoding: 'utf8',
        timeout: 15000,
    })
    assert.equal(cliUnknown.status, 2)
    assert.match(cliUnknown.stderr, /Unknown argument: --chek/)

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'portable-schema-symlink-'))
    try {
        const linkPath = path.join(tmp, 'schema-link.mjs')
        fs.symlinkSync(SCHEMA_SCRIPT, linkPath)
        const res = spawnSync(process.execPath, [linkPath, '--check'], {
            encoding: 'utf8',
            timeout: 15000,
        })
        assert.equal(res.status, 0, res.stderr)
        assert.match(res.stdout, /is current/)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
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

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'portable-tables-symlink-'))
    try {
        const linkPath = path.join(tmp, 'tables-link.mjs')
        fs.symlinkSync(TABLES_SCRIPT, linkPath)
        const res = spawnSync(process.execPath, [linkPath, '--check'], {
            encoding: 'utf8',
            timeout: 15000,
        })
        assert.equal(res.status, 0, res.stderr)
        assert.match(res.stdout, /is current/)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
    assert.ok(renderPortableTables().includes('Pass properties'))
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

        // Symlinked invocation still validates CLI args instead of silently skipping
        const linkPath = path.join(tmp, 'strings-link.mjs')
        fs.symlinkSync(STRINGS_SCRIPT, linkPath)
        const symRes = spawnSync(process.execPath, [linkPath, '--bogus'], {
            encoding: 'utf8',
            timeout: 15000,
        })
        assert.equal(symRes.status, 2)
        assert.match(symRes.stderr, /Unknown argument: --bogus/)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})
