import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import * as inputTexMod from '../../scripts/check-w25-input-textures.mjs'
import * as dropdownMod from '../../scripts/check-w25-dropdowns.mjs'
import * as enumsMod from '../../scripts/checkEnums.js'

test('check-w25-input-textures validates CLI flags, null options, Symbol effectIds, and array globals/aliases', () => {
    assert.equal(typeof inputTexMod.parseInputTextureArgs, 'function')
    assert.throws(() => inputTexMod.parseInputTextureArgs('bad'), TypeError)
    assert.throws(() => inputTexMod.parseInputTextureArgs(['--unknown']), /Unknown argument/)
    assert.throws(() => inputTexMod.parseInputTextureArgs(['--fixture']), /--fixture requires/)
    assert.throws(() => inputTexMod.parseInputTextureArgs(['--fixture', '--skip-git-check']), /--fixture requires/)
    assert.throws(() => inputTexMod.parseInputTextureArgs(['--fixture', 'a.json', '--fixture', 'b.json']), /once/)
    assert.throws(() => inputTexMod.parseInputTextureArgs(['--fixture', 'a.json', '--write-expected']), /cannot be combined/i)
    assert.deepEqual(inputTexMod.parseInputTextureArgs(['--write-expected', '--skip-git-check']), {
        writeExpected: true,
        skipGitCheck: true,
        fixture: null,
    })

    // Null options, Symbol effectId, and array globals/paramAliases must not crash.
    const resNullOpts = inputTexMod.checkDefinitionInputTextures('filter/demo', { globals: {} }, null)
    assert.equal(resNullOpts.checkedParams, 0)
    assert.deepEqual(resNullOpts.problems, [])

    const resSym = inputTexMod.checkDefinitionInputTextures(Symbol('fx'), { globals: [], paramAliases: [] })
    assert.equal(resSym.checkedParams, 0)
    assert.deepEqual(resSym.problems, [])
})

test('check-w25-dropdowns validates CLI flags, null options, Symbol choice names, and array specs/globals', () => {
    assert.equal(typeof dropdownMod.parseDropdownArgs, 'function')
    assert.throws(() => dropdownMod.parseDropdownArgs('bad'), TypeError)
    assert.throws(() => dropdownMod.parseDropdownArgs(['--unknown']), /Unknown argument/)
    assert.throws(() => dropdownMod.parseDropdownArgs(['--fixture']), /--fixture requires/)
    assert.throws(() => dropdownMod.parseDropdownArgs(['--fixture', '--write-expected']), /--fixture requires/)
    assert.throws(() => dropdownMod.parseDropdownArgs(['--fixture', 'a.json', '--fixture', 'b.json']), /once/)
    assert.throws(() => dropdownMod.parseDropdownArgs(['--fixture', 'a.json', '--write-expected']), /cannot be combined/i)

    assert.equal(typeof dropdownMod.compareChoiceName(Symbol('a'), Symbol('b')), 'number')
    assert.equal(dropdownMod.resolveDropdownChoices([]), null)

    const specRes = dropdownMod.checkDropdownSpec('filter/demo', 'mode', { choices: { a: 0, b: 1 } }, null)
    assert.equal(specRes.checked, false)

    const defRes = dropdownMod.checkDefinitionDropdowns('filter/demo', { globals: [] }, null)
    assert.equal(defRes.checkedParams, 0)
    assert.deepEqual(defRes.problems, [])
})

test('checkEnums validates CLI flags, rejects array maps, and validates enum identifiers/values in generateEnums', () => {
    assert.equal(typeof enumsMod.parseCheckEnumsArgs, 'function')
    assert.throws(() => enumsMod.parseCheckEnumsArgs('bad'), TypeError)
    assert.throws(() => enumsMod.parseCheckEnumsArgs(['--bogus']), /Unknown argument/)
    assert.deepEqual(enumsMod.parseCheckEnumsArgs(['--update']), { update: true })

    // Arrays must not be treated as enum/mask maps.
    assert.deepEqual(enumsMod.compare([], []), [])
    assert.deepEqual(enumsMod.compare({ Mode: [] }, { Mode: { a: 0 } }), ['Extra member Mode.a in JS'])
    assert.deepEqual(enumsMod.compareMasks([], []), [])

    // generateEnums must reject null/array inputs, non-object enum entries, invalid identifiers, and non-finite values.
    assert.throws(() => enumsMod.generateEnums(null), TypeError)
    assert.throws(() => enumsMod.generateEnums([]), TypeError)
    assert.throws(() => enumsMod.generateEnums({ Good: null }), TypeError)
    assert.throws(() => enumsMod.generateEnums({ 'Bad Name': { a: 1 } }), /Invalid enum name/)
    assert.throws(() => enumsMod.generateEnums({ Good: { 'bad-key': 1 } }), /Invalid enum member/)
    assert.throws(() => enumsMod.generateEnums({ Good: { a: Number.NaN } }), /finite number/)
    const valid = enumsMod.generateEnums({ DemoEnum: { zero: 0, one: 1 } })
    assert.match(valid, /export const DemoEnum = Object\.freeze/)
})

test('check-w25-dropdowns guards trailing --fixture Array.prototype lookahead, effectsRoot wiring, and baseline file shape', async () => {
    Object.defineProperty(Array.prototype, 1, { value: 'def.json', configurable: true, writable: true })
    Object.defineProperty(Array.prototype, 2, { value: '--bogus', configurable: true, writable: true })
    try {
        assert.throws(
            () => dropdownMod.parseDropdownArgs(['--fixture']),
            /--fixture requires a path to a definition JSON file/,
        )
        assert.deepEqual(dropdownMod.parseDropdownArgs(['--fixture', 'def.json']), {
            writeExpected: false,
            skipGitCheck: false,
            fixture: 'def.json',
        })
    } finally {
        delete Array.prototype[1]
        delete Array.prototype[2]
    }

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'w25-dropdowns-guards-'))
    const effectsDir = path.join(tmpRoot, 'shaders', 'effects')
    const baselineDir = path.join(tmpRoot, 'shaders', 'tests', 'fixtures', 'portable')
    const baselinePath = path.join(baselineDir, 'catalog-baseline.json')
    try {
        await assert.rejects(() => dropdownMod.checkCatalogDropdowns(tmpRoot), { code: 'ENOENT' })

        fs.mkdirSync(effectsDir, { recursive: true })
        fs.mkdirSync(baselinePath, { recursive: true })
        const dirRes = await dropdownMod.checkCatalogDropdowns(tmpRoot)
        assert.deepEqual(dirRes, {
            checkedParams: 0,
            checkedEffects: [],
            failingEffects: [],
            failuresByEffect: {},
        })

        fs.rmSync(baselinePath, { recursive: true, force: true })
        fs.writeFileSync(baselinePath, '[]\n')
        await assert.rejects(() => dropdownMod.checkCatalogDropdowns(tmpRoot), TypeError)

        fs.writeFileSync(baselinePath, '{}\n')
        const okRes = await dropdownMod.checkCatalogDropdowns(tmpRoot)
        assert.deepEqual(okRes, {
            checkedParams: 0,
            checkedEffects: [],
            failingEffects: [],
            failuresByEffect: {},
        })
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
})

test('check-w25-input-textures rejects whitespace role prefixes, NUL default/colorModeUniform values, and non-string isDirectEntry', () => {
    assert.match(inputTexMod.checkInputTextureName('   ', 'unknown') ?? '', /non-empty string without NUL bytes/)
    assert.match(inputTexMod.checkInputTextureName('   Tex', 'surface') ?? '', /must be named '<role>Tex'/)
    assert.match(inputTexMod.checkInputTextureName('   Vol', 'volume') ?? '', /must be named '<role>Vol'/)
    assert.match(inputTexMod.checkInputTextureName('   Geo', 'geometry') ?? '', /must be named '<role>Geo'/)
    assert.equal(inputTexMod.checkInputTextureName('maskTex', 'surface'), null)
    assert.equal(inputTexMod.checkInputTextureName('densityVol', 'volume'), null)
    assert.equal(inputTexMod.checkInputTextureName('meshGeo', 'geometry'), null)

    const validNamed = inputTexMod.checkDefinitionInputTextures('filter/demo', {
        globals: {
            maskTex: {
                type: 'surface',
                unset: 'named',
                default: 'global_o1',
                ui: { category: 'input', control: 'surface' },
            },
        },
    }, { migrationEntries: [] })
    assert.deepEqual(validNamed.problems, [])

    const nulNamed = inputTexMod.checkDefinitionInputTextures('filter/demo', {
        globals: {
            maskTex: {
                type: 'surface',
                unset: 'named',
                default: 'global_o1\0bad',
                ui: { category: 'input', control: 'surface' },
            },
        },
    }, { migrationEntries: [] })
    assert.ok(nulNamed.problems.some((p) => p.includes('unset "named" requires a named default resource')))

    const validChain = inputTexMod.checkDefinitionInputTextures('filter/demo', {
        globals: {
            maskTex: {
                type: 'surface',
                unset: 'chain',
                default: 'none',
                colorModeUniform: 'useTex',
                ui: { category: 'input', control: 'surface' },
            },
        },
    }, { migrationEntries: [] })
    assert.deepEqual(validChain.problems, [])

    const nulChainUniform = inputTexMod.checkDefinitionInputTextures('filter/demo', {
        globals: {
            maskTex: {
                type: 'surface',
                unset: 'chain',
                default: 'none',
                colorModeUniform: 'useTex\0bad',
                ui: { category: 'input', control: 'surface' },
            },
        },
    }, { migrationEntries: [] })
    assert.ok(nulChainUniform.problems.some((p) => p.includes('unset "chain" requires default "inputTex" or default "none" with colorModeUniform')))

    assert.equal(typeof inputTexMod.isDirectEntry, 'function')
    assert.equal(inputTexMod.isDirectEntry(123), false)
    assert.equal(inputTexMod.isDirectEntry({}), false)
    assert.equal(inputTexMod.isDirectEntry(Symbol('entry')), false)
    assert.equal(inputTexMod.isDirectEntry(''), false)
    assert.equal(inputTexMod.isDirectEntry(null), false)
    const scriptPath = fileURLToPath(new URL('../../scripts/check-w25-input-textures.mjs', import.meta.url))
    assert.equal(inputTexMod.isDirectEntry(scriptPath), true)
    assert.equal(inputTexMod.isDirectEntry(fileURLToPath(import.meta.url)), false)
})
