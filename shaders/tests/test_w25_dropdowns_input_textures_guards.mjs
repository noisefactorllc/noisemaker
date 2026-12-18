import test from 'node:test'
import assert from 'node:assert/strict'
import {
    checkDefinitionDropdowns,
    compareChoiceName,
    resolveDropdownChoices,
} from '../../scripts/check-w25-dropdowns.mjs'
import {
    checkDefinitionInputTextures,
    checkInputTextureName,
} from '../../scripts/check-w25-input-textures.mjs'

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
