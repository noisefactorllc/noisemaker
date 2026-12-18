import test from 'node:test'
import assert from 'node:assert/strict'

import {
    checkCatalogDropdowns,
    checkDefinitionDropdowns,
    checkDropdownSpec,
    parseDropdownArgs,
} from '../../scripts/check-w25-dropdowns.mjs'
import {
    checkCatalogInputTextures,
    checkDefinitionInputTextures,
    parseInputTextureArgs,
} from '../../scripts/check-w25-input-textures.mjs'
import {
    generateEnums,
    parseCheckEnumsArgs,
} from '../../scripts/checkEnums.js'

test('check-w25-dropdowns rejects non-string CLI entries, non-plain options/baselines, and blank repoRoot', async () => {
    assert.throws(() => parseDropdownArgs([123]), TypeError)
    assert.throws(() => parseDropdownArgs(['--fixture', 123]), TypeError)

    assert.throws(() => checkDropdownSpec('synth/test', 'mode', { choices: { a: 0 } }, []), TypeError)
    assert.throws(() => checkDropdownSpec('synth/test', 'mode', { choices: { a: 0 } }, 'bad'), TypeError)
    assert.throws(() => checkDefinitionDropdowns('synth/test', { globals: {} }, []), TypeError)
    assert.throws(() => checkDefinitionDropdowns('synth/test', { globals: {} }, 'bad'), TypeError)

    await assert.rejects(() => checkCatalogDropdowns(''), TypeError)
    await assert.rejects(() => checkCatalogDropdowns('   '), TypeError)
    await assert.rejects(() => checkCatalogDropdowns(null), TypeError)
    await assert.rejects(() => checkCatalogDropdowns('/repo', []), TypeError)
    await assert.rejects(() => checkCatalogDropdowns('/repo', 'bad'), TypeError)
    await assert.rejects(() => checkCatalogDropdowns('/repo', { baseline: [] }), TypeError)
    await assert.rejects(() => checkCatalogDropdowns('/repo', { baseline: 'bad' }), TypeError)
})

test('check-w25-input-textures rejects non-string CLI entries, non-plain options, non-array migrationEntries, and invalid repoRoot', async () => {
    assert.throws(() => parseInputTextureArgs([123]), TypeError)
    assert.throws(() => parseInputTextureArgs(['--fixture', 123]), TypeError)

    assert.throws(() => checkDefinitionInputTextures('synth/test', { globals: {} }, []), TypeError)
    assert.throws(() => checkDefinitionInputTextures('synth/test', { globals: {} }, 'bad'), TypeError)
    assert.throws(() => checkDefinitionInputTextures('synth/test', { globals: {} }, { migrationEntries: 'bad' }), TypeError)
    assert.throws(() => checkDefinitionInputTextures('synth/test', { globals: {} }, { migrationEntries: {} }), TypeError)

    await assert.rejects(() => checkCatalogInputTextures(''), TypeError)
    await assert.rejects(() => checkCatalogInputTextures('   '), TypeError)
    await assert.rejects(() => checkCatalogInputTextures(null), TypeError)
    await assert.rejects(() => checkCatalogInputTextures('/repo\0bad'), TypeError)
})

test('checkEnums rejects non-string CLI args, duplicate --update, and JS reserved words or __proto__ in generateEnums', () => {
    assert.throws(() => parseCheckEnumsArgs([123]), TypeError)
    assert.throws(() => parseCheckEnumsArgs(['--update', null]), TypeError)
    assert.throws(() => parseCheckEnumsArgs(['--update', '--update']), /Duplicate|--update/i)

    assert.throws(() => generateEnums({ default: { a: 1 } }), /Invalid enum name|reserved/i)
    assert.throws(() => generateEnums({ class: { a: 1 } }), /Invalid enum name|reserved/i)
    assert.throws(() => generateEnums({ return: { a: 1 } }), /Invalid enum name|reserved/i)
    assert.throws(() => generateEnums(JSON.parse('{"__proto__":{"a":1}}')), /Invalid enum name|__proto__/i)
    assert.throws(() => generateEnums({ Good: JSON.parse('{"__proto__":1}') }), /Invalid enum member|__proto__/i)
})
