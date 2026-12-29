import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const DROPDOWNS_SCRIPT = path.join(REPO_ROOT, 'scripts/check-w25-dropdowns.mjs')
const INPUT_TEXTURES_SCRIPT = path.join(REPO_ROOT, 'scripts/check-w25-input-textures.mjs')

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

    const longChoices = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`c${i}`, i]))
    const nulOrderRes = checkDropdownSpec('synth/test', 'mode', {
        choices: longChoices,
        displayOrder: ['c0\0bad', ...Object.keys(longChoices).slice(1)],
    })
    assert.ok(nulOrderRes.problems.some((p) => p.includes('without NUL bytes')))

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-dropdowns-root-guards-'))
    const fileRoot = path.join(tmpDir, 'not-a-dir')
    const missingRoot = path.join(tmpDir, 'missing-dir')
    try {
        fs.writeFileSync(fileRoot, 'not a dir\n')
        await assert.rejects(() => checkCatalogDropdowns(fileRoot), /requires an existing repoRoot directory/)
        await assert.rejects(() => checkCatalogDropdowns(missingRoot), /requires an existing repoRoot directory/)

        const cliMissing = spawnSync(process.execPath, [DROPDOWNS_SCRIPT, '--fixture', path.join(tmpDir, 'missing.json')], {
            encoding: 'utf8',
            timeout: 15000,
        })
        assert.equal(cliMissing.status, 1)
        assert.match(cliMissing.stderr, /must be a regular file/)
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
    }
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

test('check-w25-input-textures rejects falsy enabledBy.param, blank named default, non-string/blank colorModeUniform, and conflicting --fixture --skip-git-check', () => {
    for (const badParam of ['', null, 0, false]) {
        const res = checkDefinitionInputTextures(
            'synth/test',
            {
                globals: {
                    gain: { type: 'float', ui: { enabledBy: { param: badParam } } },
                },
            },
            { migrationEntries: [] },
        )
        assert.ok(
            res.problems.some((p) => p.includes('synth/test.gain: ui.enabledBy.param references missing global')),
            `expected missing-global problem for enabledBy.param=${String(badParam)}`,
        )
    }

    const resNamedBlank = checkDefinitionInputTextures(
        'synth/test',
        {
            globals: {
                maskTex: {
                    type: 'surface',
                    unset: 'named',
                    default: '   ',
                    ui: { category: 'input', control: 'surface' },
                },
            },
        },
        { migrationEntries: [] },
    )
    assert.ok(resNamedBlank.problems.some((p) => p.includes('unset "named" requires a named default resource')))

    for (const badUniform of ['   ', 1, true, {}]) {
        const resBadUniform = checkDefinitionInputTextures(
            'synth/test',
            {
                globals: {
                    maskTex: {
                        type: 'surface',
                        unset: 'chain',
                        default: 'none',
                        colorModeUniform: badUniform,
                        ui: { category: 'input', control: 'surface' },
                    },
                },
            },
            { migrationEntries: [] },
        )
        assert.ok(
            resBadUniform.problems.some((p) => p.includes('unset "chain" requires default "inputTex" or default "none" with colorModeUniform')),
            `expected chain colorModeUniform problem for ${String(badUniform)}`,
        )
    }

    const resValidChain = checkDefinitionInputTextures(
        'synth/test',
        {
            globals: {
                maskTex: {
                    type: 'surface',
                    unset: 'chain',
                    default: 'none',
                    colorModeUniform: 'diffuseActive',
                    ui: { category: 'input', control: 'surface' },
                },
            },
        },
        { migrationEntries: [] },
    )
    assert.deepEqual(resValidChain.problems, [])

    assert.throws(
        () => parseInputTextureArgs(['--fixture', 'demo.json', '--skip-git-check']),
        /--fixture and --skip-git-check cannot be combined/,
    )

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-input-tex-dir-'))
    try {
        const cliDir = spawnSync(process.execPath, [INPUT_TEXTURES_SCRIPT, '--fixture', tmpDir], {
            encoding: 'utf8',
            timeout: 15000,
        })
        assert.equal(cliDir.status, 1)
        assert.match(cliDir.stderr, /must be a regular file/)
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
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

test('checkEnums rejects invalid module bindings but allows them as member names', () => {
    for (const name of ['eval', 'arguments', 'Object']) {
        assert.throws(() => generateEnums({ [name]: { a: 1 } }), /Invalid enum name/)
        assert.ok(generateEnums({ Good: { [name]: 1 } }).includes(`${name}: 1`))
    }
})

test('checkEnums validates dense string CLI entries upfront before parsing flags', () => {
    assert.throws(() => parseCheckEnumsArgs(['--unknown', 123]), TypeError)
    assert.throws(() => parseCheckEnumsArgs(['--update', '--update', 123]), TypeError)
    const sparse = ['--unknown']
    sparse.length = 2
    assert.throws(() => parseCheckEnumsArgs(sparse), TypeError)
})
