import assert from 'node:assert/strict'
import test from 'node:test'

import { argValueKey } from '../src/lang/argValues.js'
import { resolveDescriptorEnum, resolveStdEnumPath } from '../src/lang/descriptorEnums.js'
import { diagnosticLocation, rememberSourceLocation } from '../src/lang/diagnostics.js'
import { coerceDiscreteInt } from '../src/lang/discrete-int.js'
import {
    bareMemberName,
    enumArguments,
    normalizeMemberPath,
    parameterChoices,
    pathStartsWith,
} from '../src/lang/enumPaths.js'

function withArrayPrototypePollution(index, value, fn) {
    Object.defineProperty(Array.prototype, index, {
        value,
        configurable: true,
        writable: true,
    })
    try {
        return fn()
    } finally {
        delete Array.prototype[index]
    }
}

test('argValues.js treats sparse array holes as null under Array.prototype pollution', () => {
    withArrayPrototypePollution('1', 999, () => {
        const sparse = [1]
        sparse.length = 2
        assert.equal(argValueKey(sparse), '[1,null]')
    })
})

test('descriptorEnums.js rejects sparse paths and inherited/array AST nodes', () => {
    withArrayPrototypePollution('1', 'sine', () => {
        const sparsePath = ['oscKind']
        sparsePath.length = 2
        assert.equal(resolveStdEnumPath(sparsePath), undefined)
    })

    assert.equal(resolveDescriptorEnum(Object.create({ type: 'Number', value: 2 }), 'oscKind'), undefined)
    assert.equal(resolveDescriptorEnum(Object.assign([], { type: 'Number', value: 2 }), 'oscKind'), undefined)
    assert.equal(
        resolveDescriptorEnum({ type: 'Ident', name: 'sine' }, 'oscKind', () => Object.create({ type: 'Number', value: 3 })),
        undefined
    )
    assert.equal(resolveDescriptorEnum({ type: 'Number', value: 2 }, 'oscKind'), 2)
})

test('diagnostics.js ignores array locations and inherited position fields in rememberSourceLocation', () => {
    const arrayLoc = Object.assign([], { line: 1, col: 1 })
    rememberSourceLocation(arrayLoc, { line: 10, column: 20 })
    assert.equal(diagnosticLocation(arrayLoc), arrayLoc)

    const loc = { line: 1, col: 1 }
    rememberSourceLocation(loc, Object.assign([], { line: 10, column: 20 }))
    assert.equal(diagnosticLocation(loc), loc)

    const loc2 = { line: 2, col: 3 }
    rememberSourceLocation(loc2, Object.create({ line: 10, column: 20 }))
    assert.deepEqual(diagnosticLocation(loc2), { line: undefined, col: undefined })
})

test('discrete-int.js ignores array bounds in coerceDiscreteInt', () => {
    const arrayBounds = Object.assign([], { min: 10, max: 20 })
    const res = coerceDiscreteInt(5, arrayBounds)
    assert.deepEqual(res, { ok: true, rounded: 5, value: 5, outOfRange: false })
})

test('enumPaths.js guards sparse arrays, inherited specs, and array calls', () => {
    withArrayPrototypePollution('0', 'oscKind', () => {
        const sparse = []
        sparse.length = 1
        assert.equal(normalizeMemberPath(sparse), null)

        const sparsePrefix = []
        sparsePrefix.length = 1
        assert.equal(pathStartsWith(['oscKind'], sparsePrefix), false)
        assert.equal(pathStartsWith(sparse, ['oscKind']), false)
    })

    assert.equal(parameterChoices(Object.create({ enum: 'oscKind', choices: { a: 1 } })), undefined)
    assert.equal(parameterChoices(Object.assign([], { enum: 'oscKind' })), undefined)

    assert.equal(
        bareMemberName(Object.create({ type: 'Member', path: ['oscKind', 'sine'] }), { enum: 'oscKind' }),
        undefined
    )
    assert.equal(
        bareMemberName({ type: 'Member', path: ['oscKind', 'sine'] }, Object.create({ enum: 'oscKind' })),
        undefined
    )

    const arrayCall = Object.assign([], { type: 'Oscillator', oscType: { type: 'Ident', name: 'sine' } })
    assert.equal(enumArguments(arrayCall).size, 0)
})
