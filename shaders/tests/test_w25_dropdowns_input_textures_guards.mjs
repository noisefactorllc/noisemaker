import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'
import * as dropdownsMod from '../../scripts/check-w25-dropdowns.mjs'
import {
    checkDefinitionInputTextures,
    checkInputTextureName,
} from '../../scripts/check-w25-input-textures.mjs'
import { REPO_ROOT } from '../../scripts/lib/w25-waves.mjs'

const {
    checkCatalogDropdowns,
    checkDefinitionDropdowns,
    checkDropdownSpec,
    compareChoiceName,
    firstOutOfOrderPair,
    isAlphabeticalOrder,
    resolveDropdownChoices,
    sortChoiceNames,
} = dropdownsMod

test('check-w25-dropdowns handles non-string comparisons, __proto__ choice keys, and prototype baseline lookups', () => {
    assert.equal(compareChoiceName(null, 'a'), -1)
    assert.equal(compareChoiceName('a', undefined), 1)

    const choices = Object.create(null)
    choices['__proto__'] = 0
    choices.alpha = 1
    const resolved = resolveDropdownChoices({ choices })
    assert.ok(resolved)
    assert.equal(Object.hasOwn(resolved.valueMap, '__proto__'), true)
    assert.equal(resolved.valueMap['__proto__'], 0)

    const longChoices = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`opt${i}`, i]))
    const res = checkDefinitionDropdowns(
        'synth/test',
        { globals: { toString: { choices: longChoices, displayOrder: Object.keys(longChoices) } } },
        { baselineDefinition: { globals: {} } }
    )
    assert.equal(res.checkedParams, 1)
    assert.deepEqual(res.problems, [])
})

test('check-w25-input-textures rejects empty/non-string names, prototype type keys, and prototype alias matches', () => {
    assert.match(checkInputTextureName(null, 'surface') || '', /non-empty string/)
    assert.match(checkInputTextureName('', 'surface') || '', /non-empty string/)
    assert.equal(checkInputTextureName('anything', 'toString'), null)

    const res = checkDefinitionInputTextures(
        'synth/test',
        { globals: { maskTex: { type: 'surface', unset: 'black', ui: { category: 'input', control: 'surface' } } }, paramAliases: {} },
        { migrationEntries: [null, { kind: 'renameParam', op: 'synth.test', from: 'toString', to: 'maskTex' }] }
    )
    assert.ok(res.problems.some(p => p.includes("missing matching paramAliases entry")), res.problems.join('\n'))
})

test('check-w25-dropdowns formats null-proto/throwing choice names and labels, guards sparse arrays, and requires own baseline metadata', async () => {
    const nullProto = Object.create(null)
    const throwingToStr = {
        toString() { throw new Error('boom') },
    }
    assert.equal(typeof compareChoiceName(nullProto, 'a'), 'number')
    assert.equal(typeof compareChoiceName(throwingToStr, 1n), 'number')
    assert.equal(compareChoiceName(nullProto, nullProto), 0)

    const longChoices = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`opt${i}`, i]))
    const symSpecRes = checkDropdownSpec(Symbol('fx'), nullProto, { choices: longChoices })
    assert.equal(symSpecRes.checked, true)
    assert.ok(symSpecRes.problems.some(p => p.includes('Symbol(fx).[object Object]') && p.includes('missing displayOrder')))

    // Sparse arrays must not inherit Array.prototype indices in sort/order helpers
    const sparseLeading = new Array(2)
    sparseLeading[1] = 'alpha'
    const sparseTail = ['none', undefined, 'alpha']
    delete sparseTail[1]
    Object.defineProperty(Array.prototype, 0, { value: 'none', configurable: true, writable: true })
    Object.defineProperty(Array.prototype, 1, { value: 'zeta', configurable: true, writable: true })
    try {
        assert.deepEqual(sortChoiceNames(sparseLeading), ['alpha', undefined])
        assert.equal(isAlphabeticalOrder(sparseLeading), true)
        assert.equal(firstOutOfOrderPair(sparseLeading), null)
        assert.deepEqual(sortChoiceNames(sparseTail), ['none', 'alpha', undefined])
        assert.equal(isAlphabeticalOrder(sparseTail), true)
        assert.equal(firstOutOfOrderPair(sparseTail), null)
    } finally {
        delete Array.prototype[0]
        delete Array.prototype[1]
    }

    // Inherited baseline.metadata and metadata[id].definition must be ignored in checkCatalogDropdowns
    const mutatedDef = {
        globals: {
            type: { choices: Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`bogus${i}`, i])) },
        },
    }
    const cleanReport = await checkCatalogDropdowns(REPO_ROOT, { baseline: { metadata: {} } })
    const inheritedMetaReport = await checkCatalogDropdowns(REPO_ROOT, {
        baseline: Object.create({ metadata: { 'synth/noise': { definition: mutatedDef } } }),
    })
    assert.deepEqual(inheritedMetaReport.failingEffects, cleanReport.failingEffects)

    const inheritedDefReport = await checkCatalogDropdowns(REPO_ROOT, {
        baseline: { metadata: { 'synth/noise': Object.create({ definition: mutatedDef }) } },
    })
    assert.deepEqual(inheritedDefReport.failingEffects, cleanReport.failingEffects)
})

test('check-w25-dropdowns rejects whitespace-only displayOrder entries and guards non-string isDirectEntry argv1', () => {
    const longChoices = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`opt${i}`, i]))
    const wsRes = checkDropdownSpec('synth/test', 'mode', {
        choices: longChoices,
        displayOrder: ['   ', ...Object.keys(longChoices).slice(1)],
    })
    assert.equal(wsRes.checked, true)
    assert.ok(
        wsRes.problems.some((p) => p.includes('displayOrder entries must be non-empty strings without NUL bytes')),
        wsRes.problems.join('\n'),
    )
    assert.equal(
        wsRes.problems.some((p) => p.includes("unknown choice '   '")),
        false,
        wsRes.problems.join('\n'),
    )

    const wsHeaderRes = checkDropdownSpec('synth/test', 'mode', {
        choices: longChoices,
        displayOrder: ['   :', ...Object.keys(longChoices)],
    })
    assert.ok(
        wsHeaderRes.problems.some((p) => p.includes("displayOrder header '   :' must have a non-empty label")),
        wsHeaderRes.problems.join('\n'),
    )

    assert.equal(typeof dropdownsMod.isDirectEntry, 'function')
    assert.equal(dropdownsMod.isDirectEntry(path.join(REPO_ROOT, 'scripts', 'check-w25-dropdowns.mjs')), true)
    assert.equal(dropdownsMod.isDirectEntry(path.join(REPO_ROOT, 'scripts', 'check-w25-input-textures.mjs')), false)
    assert.equal(dropdownsMod.isDirectEntry(''), false)
    assert.equal(dropdownsMod.isDirectEntry(null), false)
    assert.equal(dropdownsMod.isDirectEntry({}), false)
    assert.equal(dropdownsMod.isDirectEntry(123), false)
})
