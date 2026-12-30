import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

import { argValueKey } from '../src/lang/argValues.js'
import { descriptorEnumFields, enumAlternatives, resolveDescriptorEnum, resolveStdEnumPath } from '../src/lang/descriptorEnums.js'
import diagnostics, { diagnosticLocation, rememberSourceLocation } from '../src/lang/diagnostics.js'
import { coerceDiscreteInt } from '../src/lang/discrete-int.js'
import { checkEffectAlias, registerEffectAlias, withEffectAliasRegistry } from '../src/lang/effectAliases.js'
import { createIsolatedEnumStore, mergeIntoIsolatedEnumStore } from '../src/lang/enums.js'
import {
    applyEnumPrefix,
    bareMemberName,
    choiceValue,
    enumArguments,
    normalizeMemberPath,
    parameterChoices,
    pathStartsWith,
    stripEnumPrefix,
} from '../src/lang/enumPaths.js'
import { formatDslError, isDslSyntaxError } from '../src/lang/error-formatter.js'
import { ops, registerOp, withOpsMap } from '../src/lang/ops.js'
import { getParamAliases, registerParamAliases, resolveParamAliases, withParamAliasRegistry } from '../src/lang/paramAliases.js'
import { stdEnums } from '../src/lang/std_enums.js'

test('formatting skips views used for options or diagnostic locations', () => {
    const view = runInNewContext('new Uint8Array(1)')
    let reads = 0
    Object.defineProperty(view, 'contextLines', { get() { reads++; return 0 } })
    const error = new SyntaxError('unexpected token at line 2 col 1')
    const source = 'a\nb\nc'
    const expected = formatDslError(source, error)
    assert.equal(formatDslError(source, error, view), expected)
    assert.equal(reads, 0)
    Object.assign(view, { line: 1, column: 1 })
    error.diagnostic = { location: view }
    assert.equal(formatDslError(source, error), expected)
    const unlocated = new SyntaxError('unexpected token')
    unlocated.diagnostic = Object.assign(new DataView(new ArrayBuffer(2)), { location: { line: 1, column: 1 } })
    assert.equal(isDslSyntaxError(unlocated), false)
})

test('descriptor enums ignore views as nodes, resolver results and tables', () => {
    const view = runInNewContext('new DataView(new ArrayBuffer(1))')
    Object.defineProperty(view, 'type', { get() { assert.fail('read view type') } })
    assert.equal(resolveDescriptorEnum(view, 'oscKind'), undefined)
    assert.equal(resolveDescriptorEnum({ type: 'Ident', name: 'sine' }, 'oscKind', () => view), undefined)
    Object.defineProperty(view, 'sine', { enumerable: true, get() { assert.fail('read view member') } })
    assert.equal(enumAlternatives(view), '')
})

test('parameter alias registries and maps exclude buffer views', () => {
    const view = runInNewContext('new Uint8Array(1)')
    assert.throws(() => withParamAliasRegistry(view, () => {}), TypeError)
    Object.defineProperty(view, 'oldName', { enumerable: true, get() { assert.fail('read view alias') } })
    withParamAliasRegistry({ foo: view }, () => {
        assert.deepEqual(getParamAliases('foo'), {})
        assert.deepEqual(resolveParamAliases('foo', { oldName: 1 }), [])
        registerParamAliases('bar', view)
        assert.deepEqual(getParamAliases('bar'), {})
        registerParamAliases('foo', { oldName: 'newName' })
        assert.deepEqual(getParamAliases('foo'), { oldName: 'newName' })
        assert.deepEqual(resolveParamAliases('foo', view), [])
        assert.equal(Object.hasOwn(view, 'newName'), false)
    })
})

test('argument keys distinguish foreign collections and detached buffers from empty records', () => {
    const [map, set, buffer] = runInNewContext("[new Map([['x', 3]]), new Set([1]), new ArrayBuffer(1)]")
    assert.equal(argValueKey(map), argValueKey(new Map([['x', 3]])))
    assert.equal(argValueKey(set), argValueKey(new Set([1])))
    structuredClone(buffer, { transfer: [buffer] })
    assert.equal(argValueKey(buffer), JSON.stringify('\u0000detached'))
    assert.equal(argValueKey({ [Symbol.toStringTag]: 'Map' }), '{}')
    const proxy = new Proxy({ a: 1 }, { has() { throw new Error('unused has') } })
    assert.equal(argValueKey(proxy), '{"a":1}')
})

test('argument keys keep the original length and skip fields deleted during reads', () => {
    const items = [1, 2]
    Object.defineProperty(items, 0, { get() { items.length = 1; return 1 } })
    assert.equal(argValueKey(items), '[1,null]')
    const record = () => ({ __proto__: { beta: 2 }, get alpha() { delete this.beta; return 1 }, beta: 3 })
    assert.equal(argValueKey(record()), '{"alpha":1}')
    assert.equal(enumAlternatives(record()), 'alpha')
})

function appendingList(first, extra) {
    const list = [first]
    Object.defineProperty(list, 0, { get() { list.push(extra); return first } })
    return list
}

test('enum paths ignore appended segments and require every original prefix segment', () => {
    assert.deepEqual(normalizeMemberPath(appendingList('oscKind', 'sine')), ['oscKind'])
    const prefix = ['oscKind', 'tri']
    Object.defineProperty(prefix, 0, { get() { prefix.length = 1; return 'oscKind' } })
    assert.equal(pathStartsWith(['oscKind', 'sine'], prefix), false)
})

test('enum member and prefix copying use the original path length once', () => {
    const path = () => {
        let reads = 0
        return new Proxy(['oscKind', 'sine'], {
            get(target, key) {
                if (key === 'length' && ++reads > 1) throw new Error('reread length')
                return target[key]
            }
        })
    }
    assert.equal(bareMemberName({ type: 'Member', path: path() }, { enum: 'oscKind' }), 'sine')
    assert.deepEqual(applyEnumPrefix(path(), path()), ['oscKind', 'sine'])
    assert.equal(resolveStdEnumPath(path()), resolveStdEnumPath(['oscKind', 'sine']))
    assert.equal(resolveDescriptorEnum({ type: 'Member', path: path() }, 'oscKind'), 0)
})

test('impossible descriptor enum path lengths never reach the resolver', () => {
    for (const length of [-1, 1.5, 2 ** 32, Infinity, NaN]) {
        const path = new Proxy(['oscKind', 'sine'], {
            get(target, key, receiver) {
                return key === 'length' ? length : Reflect.get(target, key, receiver)
            },
        })
        assert.equal(resolveStdEnumPath(path), undefined)
        assert.equal(resolveDescriptorEnum({ type: 'Member', path }, 'oscKind', () => assert.fail('invalid path')), undefined)
    }
})

test('enum argument discovery ignores appended namespaces, signature slots, positionals and picks', () => {
    const spec = { name: 'mode', enum: 'oscKind' }
    const other = { name: 'extra', enum: 'oscKind' }
    const first = { type: 'Ident', name: 'sine' }
    const extra = { type: 'Ident', name: 'tri' }
    const slots = (fields, signature, order = ['test']) => enumArguments(
        { type: 'Call', name: 'fixture', ...fields }, order, { 'test.fixture': signature })
    assert.equal(slots({ args: [first] }, [spec], appendingList('missing', 'test')).size, 0)
    assert.equal(slots({ kwargs: { extra } }, appendingList(spec, other)).size, 0)
    assert.equal(slots({ args: [first, extra] }, appendingList(spec, other)).size, 1)
    assert.equal(slots({ args: appendingList(first, extra) }, [spec, other]).size, 1)
    const pick = { type: 'Random', fn: 'pick', args: appendingList(first, extra) }
    assert.deepEqual([...slots({ args: [pick] }, [spec]).keys()], [pick, first])
})

test('enum member and argument matching use the first validated path and signature', () => {
    let pathReads = 0, prefixReads = 0, slotReads = 0
    const member = { type: 'Member', get path() { return ++pathReads === 1 ? ['oscKind', 'sine'] : null } }
    assert.equal(bareMemberName(member, { get enum() { prefixReads++; return 'oscKind' } }), 'sine')
    assert.deepEqual([pathReads, prefixReads], [1, 1])
    const path = ['oscKind', 'sine']
    Object.defineProperty(path, 0, { get() { path.length = 1; return 'oscKind' } })
    assert.equal(bareMemberName({ type: 'Member', path }, { enum: 'oscKind' }), undefined)
    const arg = { type: 'Ident', name: 'sine' }
    const spec = { name: 'mode', enum: 'oscKind' }
    const signature = [spec]
    Object.defineProperty(signature, 0, {
        get() { return ++slotReads === 1 ? spec : { name: 'other', enum: 'different' } }
    })
    const call = { type: 'Call', name: 'fixture', kwargs: { mode: arg } }
    assert.equal(enumArguments(call, ['test'], { 'test.fixture': signature }).get(arg), spec)
    assert.equal(slotReads, 1)
})

test('invalid descriptor and integer inputs skip unused getters and nonfinite choices', () => {
    const ident = { type: 'Ident', name: 'sine' }
    const bad = { type: 'Other', get value() { throw new Error('unused value') } }
    assert.equal(resolveDescriptorEnum(ident, 'oscKind', () => bad), undefined)
    const bounds = { get min() { throw new Error('unused bounds') } }
    assert.deepEqual(coerceDiscreteInt(NaN, bounds), { ok: false, reason: 'non-finite' })
    assert.equal(choiceValue({ bad: Infinity }, 'bad'), undefined)
})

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

test('integer bounds ignore foreign views without reading their properties', () => {
    const bounds = runInNewContext('new Uint8Array(1)')
    Object.defineProperty(bounds, 'max', { get() { assert.fail('read view bound') } })
    assert.deepEqual(coerceDiscreteInt(5, bounds), coerceDiscreteInt(5))
    assert.equal(coerceDiscreteInt(5, { max: 3 }).value, 3)
})

test('enum paths ignore views used as specifications, nodes and choice tables', () => {
    const view = runInNewContext('new DataView(new ArrayBuffer(1))')
    for (const key of ['enum', 'type', 'sine']) {
        Object.defineProperty(view, key, { get() { assert.fail('read view ' + key) } })
    }
    assert.equal(parameterChoices(view), undefined)
    assert.equal(bareMemberName(view, { enum: 'oscKind' }), undefined)
    assert.equal(enumArguments(view, [], {}).size, 0)
    assert.equal(choiceValue(view, 'sine'), undefined)
    const choices = { fallback: 1 }
    assert.equal(parameterChoices({ enum: 'custom', choices }, { custom: view }), choices)
    assert.equal(choiceValue(parameterChoices({ enum: 'oscKind' }), 'sine'), 0)
})

test('isolated enum stores skip view sources without mutating the active choices', () => {
    const view = runInNewContext('new Uint8Array(2)')
    Object.defineProperty(view, 'mode', { enumerable: true, get() { assert.fail('read view mode') } })
    assert.deepEqual(createIsolatedEnumStore(view).frozen, {})
    const store = createIsolatedEnumStore({ mode: { slow: 0 } })
    const before = store.frozen
    assert.equal(mergeIntoIsolatedEnumStore(store, view), before)
    assert.equal(mergeIntoIsolatedEnumStore({ mutable: view }, { mode: {} }), null)
    assert.deepEqual(mergeIntoIsolatedEnumStore(store, { mode: { fast: 1 } }).mode, { slow: 0, fast: 1 })
})

test('nested buffer views do not replace valid enum choices during cloning or merging', () => {
    const view = runInNewContext('new DataView(new ArrayBuffer(4))')
    Object.defineProperty(view, 'type', { enumerable: true, get() { assert.fail('read view type') } })
    const store = createIsolatedEnumStore({ mode: { slow: 0, invalid: view } })
    assert.deepEqual(store.frozen.mode, { slow: 0 })
    const merged = mergeIntoIsolatedEnumStore(store, { mode: { slow: view, fast: 1 } })
    assert.deepEqual(merged.mode, { slow: 0, fast: 1 })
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

test('enumPaths.js skips sparse args and sparse path/prefix holes under Array.prototype pollution', () => {
    withArrayPrototypePollution('0', { name: 'mode', enum: 'oscKind' }, () => {
        const sparseArgs = new Array(2)
        sparseArgs[1] = { name: 'scale', type: 'float' }
        withOpsMap({ 'synth.foo': { name: 'foo', args: sparseArgs } }, () => {
            const call = {
                type: 'Call',
                name: 'foo',
                args: [{ type: 'Ident', name: 'sine' }],
                kwargs: { mode: { type: 'Ident', name: 'tri' } }
            }
            assert.equal(enumArguments(call, ['synth']).size, 0)
        })
    })

    withArrayPrototypePollution('0', 'polluted', () => {
        const sparsePath = new Array(2)
        sparsePath[1] = 'sine'
        const sparsePrefix = new Array(2)
        sparsePrefix[1] = 'oscKind'
        assert.deepEqual(applyEnumPrefix(sparsePath, ['oscKind']), ['oscKind', 'sine'])
        assert.deepEqual(applyEnumPrefix(['sine'], sparsePrefix), ['oscKind', 'sine'])
    })
})

test('paramAliases.js writes only to the registry entry it checked', () => {
    const aliases = Object.create(null)
    const other = Object.create(null)
    let reads = 0
    const registry = {
        get 'synth.foo'() { return ++reads === 1 ? aliases : other },
    }
    withParamAliasRegistry(registry, () => {
        registerParamAliases('synth.foo', { oldName: 'newName' })
    })
    assert.equal(reads, 1)
    assert.equal(aliases.oldName, 'newName')
    assert.equal(Object.hasOwn(other, 'oldName'), false)
})

test('paramAliases.js getParamAliases filters invalid and self-referential custom registry entries', () => {
    withParamAliasRegistry({
        'synth.foo': { badNum: 123, empty: '', same: 'same', oldName: 'newName' }
    }, () => {
        assert.deepEqual(getParamAliases('synth.foo'), { oldName: 'newName' })
    })
})

test('argValues.js catches throwing Map and Set iterators with error sentinel', () => {
    const badMap = new Map([['a', 1]])
    badMap[Symbol.iterator] = () => { throw new Error('map boom') }
    assert.equal(argValueKey(badMap), JSON.stringify('\u0000error:iterator'))

    const badSet = new Set([1])
    badSet[Symbol.iterator] = () => { throw new Error('set boom') }
    assert.equal(argValueKey(badSet), JSON.stringify('\u0000error:iterator'))
})

test('descriptorEnums.js requires boolean Boolean values, stops at leaf nodes, and validates Ident/Member before resolving', () => {
    assert.equal(
        resolveDescriptorEnum({ type: 'Ident', name: 'flag' }, 'custom', () => ({ type: 'Boolean', value: 'nope' })),
        undefined
    )
    assert.equal(
        resolveDescriptorEnum({ type: 'Ident', name: 'flag' }, 'custom', () => ({ type: 'Boolean', value: 0 })),
        undefined
    )
    assert.equal(
        resolveDescriptorEnum({ type: 'Ident', name: 'flag' }, 'custom', () => ({ type: 'Boolean', value: true })),
        1
    )
    assert.equal(
        resolveDescriptorEnum({ type: 'Ident', name: 'flag' }, 'custom', () => ({ type: 'Boolean', value: false })),
        0
    )

    assert.equal(resolveStdEnumPath(['oscKind', 'sine', 'value']), undefined)
    assert.equal(resolveStdEnumPath(['oscKind', 'sine', 'type']), undefined)

    let resolverCalls = 0
    const spyResolver = () => {
        resolverCalls += 1
        return { type: 'Number', value: 7 }
    }
    assert.equal(resolveDescriptorEnum({ type: 'Ident', name: '' }, 'oscKind', spyResolver), undefined)
    assert.equal(resolveDescriptorEnum({ type: 'Ident', name: 'sine' }, '', spyResolver), undefined)
    assert.equal(resolveDescriptorEnum({ type: 'Ident', name: 'sine' }, null, spyResolver), undefined)
    assert.equal(resolveDescriptorEnum({ type: 'Member', path: [] }, 'oscKind', spyResolver), undefined)
    assert.equal(resolveDescriptorEnum({ type: 'Member', path: 'oscKind.sine' }, 'oscKind', spyResolver), undefined)
    assert.equal(resolverCalls, 0)
})

test('diagnostics.js validates positive safe integer coordinates in rememberSourceLocation', () => {
    const loc = { line: 1, col: 1 }
    rememberSourceLocation(loc, { line: -5, column: NaN })
    assert.deepEqual(diagnosticLocation(loc), { line: undefined, col: undefined })

    const locZero = { line: 2, col: 2 }
    rememberSourceLocation(locZero, { line: 0, column: 1.5 })
    assert.deepEqual(diagnosticLocation(locZero), { line: undefined, col: undefined })

    const locValid = { line: 3, col: 3 }
    rememberSourceLocation(locValid, { line: 4, column: 9 })
    assert.deepEqual(diagnosticLocation(locValid), { line: 4, col: 9 })
})

test('discrete-int.js ignores inverted min/max bounds in coerceDiscreteInt', () => {
    assert.deepEqual(coerceDiscreteInt(5, { min: 10, max: 2 }), {
        ok: true,
        rounded: 5,
        value: 5,
        outOfRange: false,
    })
    assert.deepEqual(coerceDiscreteInt(5, { min: 2, max: 10 }), {
        ok: true,
        rounded: 5,
        value: 5,
        outOfRange: false,
    })
    assert.deepEqual(coerceDiscreteInt(1, { min: 2, max: 10 }), {
        ok: true,
        rounded: 1,
        value: 2,
        outOfRange: true,
    })
})

test('effectAliases.js falls back to full opName when trailing dot leaves empty leaf', () => {
    withEffectAliasRegistry(Object.create(null), () => {
        registerEffectAlias('synth.', 'modern')
        registerEffectAlias('.', 'rootModern')
        registerEffectAlias('synth.legacy', 'modern')
        assert.equal(checkEffectAlias('synth.'), "effect 'synth.' is deprecated, use 'modern' instead.")
        assert.equal(checkEffectAlias('.'), "effect '.' is deprecated, use 'rootModern' instead.")
        assert.equal(checkEffectAlias('synth.legacy'), "effect 'legacy' is deprecated, use 'modern' instead.")
    })
})

test('enums.js replaces leaf nodes cleanly instead of creating hybrids during deepMerge', () => {
    const store = createIsolatedEnumStore({
        mode: { type: 'Number', value: 1 },
    })
    const merged = mergeIntoIsolatedEnumStore(store, {
        mode: { a: { type: 'Number', value: 2 } },
    })
    assert.deepEqual(merged, {
        mode: { a: { type: 'Number', value: 2 } },
    })
    assert.equal(Object.hasOwn(merged.mode, 'type'), false)
    assert.equal(Object.hasOwn(merged.mode, 'value'), false)
})

test('ops.js registerOp ignores invalid names and non-object specs', () => {
    const localOps = Object.create(null)
    withOpsMap(localOps, () => {
        registerOp('', { name: 'empty', args: [] })
        registerOp(123, { name: 'num', args: [] })
        registerOp(null, { name: 'nil', args: [] })
        registerOp('synth.badNull', null)
        registerOp('synth.badArr', [])
        registerOp('synth.badPrim', 'not-a-spec')
        registerOp('synth.good', { name: 'good', args: [] })
        assert.deepEqual(Object.keys(ops), ['synth.good'])
    })
})

test('std_enums.js deeply freezes stdEnums tables and leaf entries', () => {
    assert.equal(Object.isFrozen(stdEnums), true)
    assert.equal(Object.isFrozen(stdEnums.oscKind), true)
    assert.equal(Object.isFrozen(stdEnums.oscKind.sine), true)
    assert.equal(Object.isFrozen(stdEnums.palette), true)
    assert.throws(() => {
        stdEnums.oscKind.sine.value = 99
    }, TypeError)
})

test('paramAliases.js rejects empty alias keys across register, get, and resolve', () => {
    withParamAliasRegistry(Object.create(null), () => {
        registerParamAliases('synth.noise', { '': 'scale', oldScale: 'scale' })
        assert.deepEqual(getParamAliases('synth.noise'), { oldScale: 'scale' })
    })
    withParamAliasRegistry({ 'synth.noise': { '': 'scale' } }, () => {
        assert.deepEqual(getParamAliases('synth.noise'), {})
        const kwargs = { '': 1 }
        assert.deepEqual(resolveParamAliases('synth.noise', kwargs), [])
        assert.deepEqual(kwargs, { '': 1 })
    })
})

test('effectAliases.js rejects self-referential leaf and full-name aliases', () => {
    withEffectAliasRegistry(Object.create(null), () => {
        registerEffectAlias('synth.noise', 'noise')
        registerEffectAlias('synth.noise', 'synth.noise')
        assert.equal(checkEffectAlias('synth.noise'), null)
    })
    withEffectAliasRegistry({ 'synth.noise': 'noise' }, () => {
        assert.equal(checkEffectAlias('synth.noise'), null)
    })
})

test('enumPaths.js stops parameterChoices at leaf nodes, validates choiceValue AST nodes, and guards non-string bareMemberName roots', () => {
    assert.equal(parameterChoices({ enum: 'oscKind.sine.value' }), undefined)
    assert.equal(parameterChoices({ enum: 'oscKind.sine' }), undefined)
    assert.equal(choiceValue({ badNum: { type: 'Number', value: NaN } }, 'badNum'), undefined)
    assert.equal(choiceValue({ badBool: { type: 'Boolean', value: 'yes' } }, 'badBool'), undefined)
    assert.equal(choiceValue({ okBool: { type: 'Boolean', value: true } }, 'okBool'), true)
    assert.equal(
        bareMemberName({ type: 'Member', path: [{ toString() { throw new Error('boom') } }, 'sine'] }, { enum: 'oscKind' }),
        undefined
    )
})

test('descriptorEnums.js deeply freezes descriptorEnumFields nested maps', () => {
    assert.equal(Object.isFrozen(descriptorEnumFields), true)
    assert.equal(Object.isFrozen(descriptorEnumFields.Oscillator), true)
    assert.equal(Object.isFrozen(descriptorEnumFields.Midi), true)
    assert.equal(Object.isFrozen(descriptorEnumFields.Audio), true)
})

test('diagnostics.js deeply freezes diagnostic code metadata', () => {
    assert.equal(Object.isFrozen(diagnostics), true)
    assert.equal(Object.isFrozen(diagnostics.P001), true)
    assert.equal(Object.isFrozen(diagnostics.S001), true)
})

test('argValues.js handles Map iterators that yield non-pair entries without throwing', () => {
    const badMap = new Map()
    badMap[Symbol.iterator] = function* () { yield null }
    assert.equal(argValueKey(badMap), JSON.stringify('\u0000error:iterator'))
})

function withInheritedSetter(fn) {
    const previous = Object.getOwnPropertyDescriptor(Array.prototype, '0')
    try {
        Object.defineProperty(Array.prototype, '0', {
            configurable: true,
            set() { throw new Error('inherited slot') }
        })
        return fn()
    } finally {
        if (previous) Object.defineProperty(Array.prototype, '0', previous)
        else delete Array.prototype[0]
    }
}

test('enum paths and prefixes preserve owned segments with inherited setters', () => {
    assert.deepEqual(withInheritedSetter(() => normalizeMemberPath([' a ', , 'b'])), ['a', 'b'])
    assert.deepEqual(withInheritedSetter(() => applyEnumPrefix(['b', 'c'], ['a', 'b'])), ['a', 'b', 'c'])
})

test('enum prefixes retain overlapping paths with a replaced slice method', () => {
    const original = Array.prototype.slice
    let applied, stripped
    try {
        Array.prototype.slice = () => { throw new Error('shadowed slice') }
        applied = applyEnumPrefix(['b', 'c'], ['a', 'b'])
        stripped = stripEnumPrefix(applied, ['a', 'b'])
    } finally {
        Array.prototype.slice = original
    }
    assert.deepEqual(applied, ['a', 'b', 'c'])
    assert.deepEqual(stripped, ['c'])
})

test('enum stores copy arrays into own slots without expanding buffer views', () => {
    const view = new Uint8Array([9])
    const store = createIsolatedEnumStore({ values: [view, 7] })
    assert.deepEqual(store.frozen.values, [undefined, 7])
    const merged = withInheritedSetter(() => mergeIntoIsolatedEnumStore(store, { other: [1, 2] }))
    assert.deepEqual(merged.other, [1, 2])
    assert.ok(Object.isFrozen(merged.other))
})

test('descriptor enum paths preserve owned segments with inherited setters', () => {
    const node = { type: 'Member', path: ['oscKind', 'saw'] }
    let seen
    const result = withInheritedSetter(() => resolveDescriptorEnum(node, 'oscKind', path => {
        seen = path
        return { type: 'Number', value: 2 }
    }))
    assert.equal(result, 2)
    assert.deepEqual(seen, node.path)
})

test('parameter alias warnings use own slots and keep the new argument', () => {
    const args = { old: 2, current: 7 }
    const warnings = withParamAliasRegistry({ test: { old: 'current' } }, () =>
        withInheritedSetter(() => resolveParamAliases('test', args)))
    assert.deepEqual(args, { current: 7 })
    assert.match(warnings[0], /'old' is deprecated, use 'current'/)
})

test('isolated enum merges avoid inherited key iterators and numeric setters', () => {
    const original = Array.prototype[Symbol.iterator]
    const saved = Object.getOwnPropertyDescriptor(Object.prototype, '7')
    let result
    try {
        Array.prototype[Symbol.iterator] = () => { throw new Error('inherited key iterator') }
        Object.defineProperty(Object.prototype, '7', {
            configurable: true, set() { throw new Error('inherited enum slot') },
        })
        const store = createIsolatedEnumStore({ modes: { base: 1 } })
        result = mergeIntoIsolatedEnumStore(store, { modes: { 7: [2] } })
    } finally {
        Array.prototype[Symbol.iterator] = original
        if (saved) Object.defineProperty(Object.prototype, '7', saved)
        else delete Object.prototype[7]
    }
    assert.deepEqual(result.modes, { base: 1, 7: [2] })
    assert.equal(Object.isFrozen(result.modes[7]), true)
})

test('op maps and specifications reject cross-realm views just like arrays', () => {
    const view = runInNewContext('new Uint8Array(2)')
    assert.throws(() => withOpsMap(view, () => {}), TypeError)
    withOpsMap({}, () => {
        registerOp('synth.invalid', view)
        assert.equal(ops['synth.invalid'], undefined)
    })
})

test('enum alternatives retain valid members in order without inherited array operations', () => {
    const { filter, join, [Symbol.iterator]: iterator } = Array.prototype
    let result
    try {
        Array.prototype.filter = Array.prototype.join = Array.prototype[Symbol.iterator] = () => {
            throw new Error('inherited enum array operation')
        }
        result = enumAlternatives({ alpha: 1, 'not-a-key': 1, none: null, beta: 0 })
    } finally {
        Object.assign(Array.prototype, { filter, join, [Symbol.iterator]: iterator })
    }
    assert.equal(result, 'alpha, beta')
})

test('alias registration, snapshots and migration do not use inherited array iteration', () => {
    const args = { before: 1, old: 2, current: 3 }
    let warnings, aliases
    withParamAliasRegistry(Object.create(null), () => {
        const iterator = Array.prototype[Symbol.iterator]
        try {
            Array.prototype[Symbol.iterator] = () => { throw new Error('inherited alias iterator') }
            registerParamAliases('synth.test', { before: 'after', old: 'current' })
            aliases = getParamAliases('synth.test')
            warnings = resolveParamAliases('synth.test', args)
        } finally {
            Array.prototype[Symbol.iterator] = iterator
        }
    })
    assert.deepEqual(aliases, { before: 'after', old: 'current' })
    assert.deepEqual(args, { after: 1, current: 3 })
    assert.equal(warnings.length, 2)
    assert.match(warnings[0], /'before'/)
    assert.match(warnings[1], /'old'/)
})

test('palette enum initialization preserves order and frozen members without inherited iteration', async () => {
    const { default: palettes } = await import('../src/palettes.js')
    const keys = Object.keys(palettes)
    const { forEach, [Symbol.iterator]: iterator } = Array.prototype
    let loaded
    try {
        Array.prototype.forEach = function (...args) {
            if (this.length === keys.length && this[0] === keys[0]) throw new Error('inherited palette forEach')
            return Reflect.apply(forEach, this, args)
        }
        Array.prototype[Symbol.iterator] = function () {
            if (this.length === keys.length && this[0]?.type === 'Number') throw new Error('inherited enum iterator')
            return Reflect.apply(iterator, this, [])
        }
        loaded = await import('../src/lang/std_enums.js?guarded-order')
    } finally {
        Object.assign(Array.prototype, { forEach, [Symbol.iterator]: iterator })
    }
    assert.deepEqual(loaded.stdEnums.palette, stdEnums.palette)
    assert.ok(Object.isFrozen(loaded.stdEnums.palette[keys[0]]))
})

test('effect aliases use the final name without calling inherited array pop', () => {
    let warning, trailing
    withEffectAliasRegistry(Object.create(null), () => {
        const pop = Array.prototype.pop
        try {
            Array.prototype.pop = () => { throw new Error('inherited alias pop') }
            registerEffectAlias('fx.group.previous', 'current')
            registerEffectAlias('fx.', 'next')
            warning = checkEffectAlias('fx.group.previous')
            trailing = checkEffectAlias('fx.')
        } finally {
            Array.prototype.pop = pop
        }
    })
    assert.equal(warning, "effect 'previous' is deprecated, use 'current' instead.")
    assert.equal(trailing, "effect 'fx.' is deprecated, use 'next' instead.")
})

const descriptorCases = [
    function argumentKey() { return argValueKey([1, 2]) },
    function enumPath() { return normalizeMemberPath([' oscKind ', 'sine']) },
    function descriptorEnum() { return resolveDescriptorEnum({ type: 'Member', path: ['oscKind', 'sine'] }, 'oscKind') },
    function enumSnapshot() { return createIsolatedEnumStore({ modes: [1, 2] }).frozen },
    function effectAlias() {
        return withEffectAliasRegistry(Object.create(null), () => {
            registerEffectAlias('filter.previous', 'current')
            return checkEffectAlias('filter.previous')
        })
    },
]

for (const run of descriptorCases) {
    test(`${run.name} ignores inherited property descriptor fields`, () => {
        const old = Object.getOwnPropertyDescriptor(Object.prototype, 'get')
        const expected = run()
        let actual
        try {
            Object.defineProperty(Object.prototype, 'get', {
                __proto__: null, configurable: true, value() { throw new Error('inherited get') }
            })
            actual = run()
        } finally {
            if (old) Object.defineProperty(Object.prototype, 'get', { __proto__: null, ...old })
            else delete Object.prototype.get
        }
        assert.deepEqual(actual, expected)
    })
}
