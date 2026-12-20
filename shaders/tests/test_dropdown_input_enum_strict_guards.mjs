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

test('check-w25-input-textures requires own properties, guards sparse arrays, and safely formats BigInt/circular/null-proto values', () => {
    // BigInt, circular, and null-prototype values in spec/effectId/aliases/migrations must not crash
    const circular = {}
    circular.self = circular
    const throwingToJson = {
        toJSON() { throw new Error('boom') },
    }
    const nullProto = Object.create(null)
    const symId = Symbol('fx')

    const formatted = checkDefinitionInputTextures(
        symId,
        {
            globals: {
                maskTex: {
                    type: 'surface',
                    unset: 'black',
                    default: 1n,
                    ui: {
                        category: circular,
                        control: 2n,
                        enabledBy: { param: nullProto },
                    },
                },
                badUnsetTex: {
                    type: 'surface',
                    unset: 3n,
                    ui: { category: throwingToJson, control: 'surface' },
                },
                arraySpecTex: [],
            },
            paramAliases: {
                oldTex: nullProto,
                symAlias: Symbol('target'),
            },
        },
        {
            migrationEntries: [
                { kind: 'renameParam', op: '', from: nullProto, to: Symbol('missing') },
            ],
        },
    )
    assert.equal(formatted.checkedParams, 2)
    assert.ok(formatted.problems.some(p => p.includes('Symbol(fx).maskTex') && p.includes('ui.enabledBy.param')))
    assert.ok(formatted.problems.some(p => p.includes('ui.category must be "input"') && p.includes('[object Object]')))
    assert.ok(formatted.problems.some(p => p.includes('ui.control must be "surface"') && p.includes('2n')))
    assert.ok(formatted.problems.some(p => p.includes('requires default "none"') && p.includes('1n')))
    assert.ok(formatted.problems.some(p => p.includes('unset must be one of') && p.includes('3n')))
    assert.ok(formatted.problems.some(p => p.includes("paramAliases['oldTex']") && p.includes('[object Object]')))
    assert.ok(formatted.problems.some(p => p.includes("paramAliases['symAlias']") && p.includes('Symbol(target)')))
    assert.ok(formatted.problems.some(p => p.includes('migration renameParam') && p.includes('Symbol(missing)')))

    // Inherited globals, paramAliases, spec fields, ui fields, and options.migrationEntries must be ignored
    const inheritedDef = Object.create({
        globals: {
            tex: { type: 'surface', unset: 'black', ui: { category: 'input', control: 'surface' } },
        },
        paramAliases: { old: 'missing' },
    })
    const inheritedOpts = Object.create({
        migrationEntries: [{ kind: 'renameParam', op: 'synth.test', from: 'old', to: 'missing' }],
    })
    const resInheritedDef = checkDefinitionInputTextures('synth/test', inheritedDef, inheritedOpts)
    assert.equal(resInheritedDef.checkedParams, 0)
    assert.deepEqual(resInheritedDef.problems, [])

    const inheritedSpec = Object.create({
        type: 'surface',
        unset: 'black',
        default: 'inputTex',
        colorModeUniform: 'hasTex',
        ui: { category: 'input', control: 'surface', enabledBy: { param: 'missing' } },
    })
    const resInheritedSpec = checkDefinitionInputTextures('synth/test', { globals: { tex: inheritedSpec } }, { migrationEntries: [] })
    assert.equal(resInheritedSpec.checkedParams, 0)
    assert.deepEqual(resInheritedSpec.problems, [])

    const inheritedUi = Object.create({ category: 'input', control: 'surface', enabledBy: { param: 'missing' } })
    const specWithInheritedUi = { type: 'surface', unset: 'black', ui: inheritedUi }
    const resInheritedUi = checkDefinitionInputTextures('synth/test', { globals: { maskTex: specWithInheritedUi } }, { migrationEntries: [] })
    assert.equal(resInheritedUi.checkedParams, 1)
    assert.ok(resInheritedUi.problems.some(p => p.includes('ui.category must be "input"')))
    assert.ok(resInheritedUi.problems.some(p => p.includes('ui.control must be "surface"')))
    assert.ok(!resInheritedUi.problems.some(p => p.includes('ui.enabledBy.param')))

    const inheritedMigration = Object.create({ kind: 'renameParam', op: 'synth.test', from: 'old', to: 'missing' })
    const resInheritedMig = checkDefinitionInputTextures(
        'synth/test',
        { globals: {} },
        { migrationEntries: [inheritedMigration] },
    )
    assert.deepEqual(resInheritedMig.problems, [])

    // Sparse arrays in migrationEntries and parseInputTextureArgs must not read inherited Array.prototype elements
    const sparseMigrations = new Array(1)
    const sparseArgv = new Array(1)
    Object.defineProperty(Array.prototype, 0, {
        value: { kind: 'renameParam', op: 'synth.test', from: 'old', to: 'missing' },
        configurable: true,
        writable: true,
    })
    try {
        const resSparseMig = checkDefinitionInputTextures('synth/test', { globals: {} }, { migrationEntries: sparseMigrations })
        assert.deepEqual(resSparseMig.problems, [])
    } finally {
        delete Array.prototype[0]
    }

    Object.defineProperty(Array.prototype, 0, {
        value: '--write-expected',
        configurable: true,
        writable: true,
    })
    try {
        assert.throws(() => parseInputTextureArgs(sparseArgv), TypeError)
    } finally {
        delete Array.prototype[0]
    }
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
