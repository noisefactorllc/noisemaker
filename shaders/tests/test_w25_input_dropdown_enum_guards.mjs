import test from 'node:test'
import assert from 'node:assert/strict'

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
