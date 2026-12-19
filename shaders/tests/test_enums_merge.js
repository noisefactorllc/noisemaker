import assert from 'node:assert/strict'
import {
  mergeIntoEnums,
  createIsolatedEnumStore,
  mergeIntoIsolatedEnumStore,
  withEnumsStore,
} from '../src/lang/enums.js'
import {
  normalizeMemberPath,
  stripEnumPrefix,
  parameterChoices,
  bareMemberName,
  enumArguments,
} from '../src/lang/enumPaths.js'
import {
  resolveStdEnumPath,
  resolveDescriptorEnum,
  isBareName,
  enumAlternatives,
} from '../src/lang/descriptorEnums.js'
import { rememberSourceLocation, copySourceLocation, diagnosticLocation } from '../src/lang/diagnostics.js'

// Enum sources can come from parsed JSON, where "__proto__" is an own key.
const hostile = JSON.parse('{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}},"safeNs":{"a":{"type":"Number","value":1}}}')

const result = await mergeIntoEnums(hostile)

assert.equal({}.polluted, undefined, 'Object.prototype must not be polluted')
assert.equal(Object.prototype.polluted, undefined, 'Object.prototype must not be polluted')
assert.deepEqual(result.safeNs.a, { type: 'Number', value: 1 }, 'legitimate keys still merge')
assert.equal(Object.hasOwn(result, 'constructor'), false, 'constructor key is skipped')

// Nested __proto__ / constructor / prototype keys must not hijack prototypes in isolated stores.
const nestedHostile = JSON.parse('{"__proto__":{"injected":42},"constructor":{"bad":1},"prototype":{"bad":2},"ok":7}')
const store1 = createIsolatedEnumStore({ ns: nestedHostile })
assert.equal(Object.getPrototypeOf(store1.mutable.ns), Object.prototype, 'createIsolatedEnumStore mutable prototype must remain Object.prototype')
assert.equal(store1.mutable.ns.injected, undefined, 'createIsolatedEnumStore mutable must not inherit injected property')
assert.equal(Object.hasOwn(store1.mutable.ns, 'constructor'), false, 'createIsolatedEnumStore skips nested constructor')
assert.equal(Object.hasOwn(store1.mutable.ns, 'prototype'), false, 'createIsolatedEnumStore skips nested prototype')
assert.equal(store1.frozen.ns.injected, undefined, 'createIsolatedEnumStore frozen must not inherit injected property')
assert.equal(store1.frozen.ns.ok, 7, 'createIsolatedEnumStore preserves safe sibling keys')

const store2 = createIsolatedEnumStore({})
const frozen2 = mergeIntoIsolatedEnumStore(store2, { ns: nestedHostile })
assert.equal(Object.getPrototypeOf(frozen2.ns), Object.prototype, 'mergeIntoIsolatedEnumStore prototype must remain Object.prototype')
assert.equal(frozen2.ns.injected, undefined, 'mergeIntoIsolatedEnumStore must strip nested __proto__')
assert.equal(Object.hasOwn(frozen2.ns, 'constructor'), false, 'mergeIntoIsolatedEnumStore skips nested constructor')
assert.equal(Object.hasOwn(frozen2.ns, 'prototype'), false, 'mergeIntoIsolatedEnumStore skips nested prototype')
assert.equal(frozen2.ns.ok, 7, 'mergeIntoIsolatedEnumStore preserves safe sibling keys')

// Merging into an existing namespace also strips unsafe keys without aliasing caller objects.
const store3 = createIsolatedEnumStore({})
const callerObj = { nested: { x: 1 }, list: [{ y: 2 }] }
mergeIntoIsolatedEnumStore(store3, callerObj)
callerObj.nested.x = 999
callerObj.list[0].y = 888
const frozen3 = mergeIntoIsolatedEnumStore(store3, { other: 1 })
assert.equal(frozen3.nested.x, 1, 'caller object mutation must not alias into enum store')
assert.equal(frozen3.list[0].y, 2, 'caller array element mutation must not alias into enum store')

// Cyclic inputs in createIsolatedEnumStore and mergeIntoIsolatedEnumStore must not overflow the stack.
const cycBase = { a: 1 }
cycBase.self = cycBase
const cycStore = createIsolatedEnumStore(cycBase)
assert.equal(cycStore.frozen.a, 1, 'cyclic baseTree preserves safe keys without stack overflow')
assert.equal(cycStore.frozen.self, cycStore.frozen, 'cyclic baseTree preserves self-reference safely')

const cycMerge = { b: { leaf: 2 } }
cycMerge.b.loop = cycMerge
const cycMerged = mergeIntoIsolatedEnumStore(createIsolatedEnumStore({ b: { existing: 1 } }), cycMerge)
assert.equal(cycMerged.b.existing, 1, 'cyclic merge preserves existing target keys')
assert.equal(cycMerged.b.leaf, 2, 'cyclic merge copies safe new keys')

// Null / invalid store passed to mergeIntoIsolatedEnumStore must not throw TypeError.
assert.equal(mergeIntoIsolatedEnumStore(null, { a: 1 }), null, 'mergeIntoIsolatedEnumStore(null, obj) returns null')
assert.equal(mergeIntoIsolatedEnumStore(null, null), null, 'mergeIntoIsolatedEnumStore(null, null) returns null')
assert.equal(mergeIntoIsolatedEnumStore({}, { a: 1 }), null, 'mergeIntoIsolatedEnumStore({}, obj) returns null')

// Non-plain-object / primitive / array baseTree inputs normalize to empty object stores.
for (const invalidBase of [123, 'abc', [1, 2], true, Symbol('enum'), null, undefined]) {
  const store = createIsolatedEnumStore(invalidBase)
  assert.deepEqual(store.mutable, {}, `createIsolatedEnumStore(${String(invalidBase)}) mutable must be {}`)
  assert.deepEqual(store.frozen, {}, `createIsolatedEnumStore(${String(invalidBase)}) frozen must be {}`)
  assert.equal(Object.isFrozen(store.frozen), true, `createIsolatedEnumStore(${String(invalidBase)}) frozen must be frozen`)
  const merged = mergeIntoIsolatedEnumStore(store, { ns: { ok: 1 } })
  assert.deepEqual(merged, { ns: { ok: 1 } }, `createIsolatedEnumStore(${String(invalidBase)}) store must remain mergeable`)
}

// normalizeMemberPath preserves numeric 0 and rejects non-finite numbers.
assert.deepEqual(normalizeMemberPath(0), ['0'], 'normalizeMemberPath(0) must return ["0"]')
assert.deepEqual(normalizeMemberPath(1), ['1'], 'normalizeMemberPath(1) must return ["1"]')
assert.equal(normalizeMemberPath(Infinity), null, 'normalizeMemberPath(Infinity) must return null')
assert.equal(normalizeMemberPath(-Infinity), null, 'normalizeMemberPath(-Infinity) must return null')
assert.equal(normalizeMemberPath(NaN), null, 'normalizeMemberPath(NaN) must return null')

// resolveStdEnumPath and resolveDescriptorEnum reject non-string / null-prototype / Symbol path parts safely (GAP-358).
const npEnumKey = Object.create(null)
assert.equal(resolveStdEnumPath([npEnumKey]), undefined, 'resolveStdEnumPath([nullProto]) returns undefined')
assert.equal(resolveStdEnumPath(['audioBand', npEnumKey]), undefined, 'resolveStdEnumPath nested nullProto returns undefined')
assert.equal(resolveStdEnumPath([Symbol('k')]), undefined, 'resolveStdEnumPath([Symbol]) returns undefined')
assert.equal(resolveStdEnumPath(['audioBand', 123]), undefined, 'resolveStdEnumPath non-string segment returns undefined')
assert.equal(resolveDescriptorEnum({ type: 'Ident', name: npEnumKey }, 'audioBand'), undefined, 'resolveDescriptorEnum nullProto Ident returns undefined')
assert.equal(resolveDescriptorEnum({ type: 'Ident', name: Symbol('b') }, 'audioBand'), undefined, 'resolveDescriptorEnum Symbol Ident returns undefined')
assert.equal(resolveDescriptorEnum({ type: 'Ident', name: 'high' }, 'audioBand'), 2, 'resolveDescriptorEnum preserves valid audioBand.high lookup')

// normalizeMemberPath trims array elements and drops whitespace-only entries consistently with dotted strings (GAP-359).
assert.deepEqual(normalizeMemberPath([' a ', '   ', 'b ']), ['a', 'b'], 'normalizeMemberPath must trim array elements and drop blank entries')
assert.equal(normalizeMemberPath(['   ', '\t']), null, 'normalizeMemberPath must return null for whitespace-only array elements')

// stripEnumPrefix strips the longest matching prefix suffix on repeated-segment prefixes (GAP-359).
assert.deepEqual(
  stripEnumPrefix(['a', 'b', 'a', 'x'], ['std', 'a', 'b', 'a']),
  ['x'],
  'stripEnumPrefix must strip longest suffix [a,b,a] rather than trailing [a]'
)
assert.deepEqual(
  stripEnumPrefix(['a', 'a', 'x'], ['z', 'a', 'a']),
  ['x'],
  'stripEnumPrefix must strip longest suffix [a,a] rather than trailing [a]'
)
assert.deepEqual(
  stripEnumPrefix(['b', 'x'], ['std', 'a', 'b']),
  ['x'],
  'stripEnumPrefix must still strip single-segment trailing suffix when longer suffixes do not match'
)

// enumArguments guards null calls, non-array searchOrder/args, Symbol namespaces, and inherited fallback entries
assert.equal(enumArguments(null).size, 0)
assert.equal(enumArguments({ type: 'Call', name: 'noise' }, 123).size, 0)
assert.equal(enumArguments({ type: 'Call', name: 'noise' }, [Symbol('ns'), null, '']).size, 0)
const inheritedFallback = Object.create({ 'ns.fx': [{ name: 'mode', enum: 'oscKind' }] })
assert.equal(
  enumArguments({ type: 'Call', name: 'fx', kwargs: { mode: { type: 'Ident', name: 'sine' } } }, ['ns'], inheritedFallback).size,
  0
)
assert.equal(
  enumArguments({ type: 'Call', name: 'fx', kwargs: { mode: { type: 'Random', fn: 'pick', args: 123 } } }, ['ns'], {
    'ns.fx': [{ name: 'mode', enum: 'oscKind' }],
  }).size,
  1
)

// resolveDescriptorEnum falls back to resolveStdEnumPath when resolvePath is not a function
assert.equal(resolveDescriptorEnum({ type: 'Ident', name: 'sine' }, 'oscKind', null), 0)
assert.equal(resolveDescriptorEnum({ type: 'Member', path: ['oscKind', 'tri'] }, 'oscKind', 42), 1)

// rememberSourceLocation and copySourceLocation tolerate null/non-object arguments
assert.doesNotThrow(() => rememberSourceLocation(null, { line: 1, column: 1 }))
assert.doesNotThrow(() => rememberSourceLocation({}, null))
const locFrom = { line: 2, col: 3 }
rememberSourceLocation(locFrom, { line: 2, column: 7 })
assert.doesNotThrow(() => copySourceLocation(locFrom, null))
assert.doesNotThrow(() => copySourceLocation(null, {}))
const locTo = { line: 2, col: 3 }
copySourceLocation(locFrom, locTo)
assert.deepEqual(diagnosticLocation(locTo), { line: 2, col: 7 })

// GAP-633: mergeIntoEnums validates mergeEnumsFn and rejects array sources; mergeIntoIsolatedEnumStore rejects array/frozen stores and array sources.
await assert.rejects(
  () => mergeIntoEnums({ gap633Probe: { a: 1 } }, 123),
  (err) => err instanceof TypeError && /mergeEnumsFn/.test(err.message)
)
const beforeArrayMerge = await mergeIntoEnums(null)
const afterArrayMerge = await mergeIntoEnums(['x', 'y'])
assert.equal(afterArrayMerge, beforeArrayMerge, 'mergeIntoEnums ignores array sources')
assert.equal(Object.hasOwn(afterArrayMerge, '0'), false, 'array source must not add numeric keys')

const isoGap633 = createIsolatedEnumStore({ ok: 1 })
assert.equal(mergeIntoIsolatedEnumStore(isoGap633, ['x', 'y']), isoGap633.frozen, 'mergeIntoIsolatedEnumStore ignores array sources')
assert.equal(Object.hasOwn(isoGap633.frozen, '0'), false, 'isolated array source must not add numeric keys')
assert.equal(mergeIntoIsolatedEnumStore({ mutable: [1], frozen: {} }, { a: 1 }), null, 'array mutable store returns null')
assert.equal(mergeIntoIsolatedEnumStore({ mutable: Object.freeze({}), frozen: {} }, { a: 1 }), null, 'frozen mutable store returns null')

// GAP-649: array enum sources/stores and non-function mergeEnumsFn are rejected/ignored cleanly
{
  const arrStore = createIsolatedEnumStore({})
  const arrMerged = mergeIntoIsolatedEnumStore(arrStore, ['a', 'b'])
  assert.deepEqual(arrMerged, {}, 'mergeIntoIsolatedEnumStore must ignore array sources')
  assert.equal(mergeIntoIsolatedEnumStore([], { a: 1 }), null, 'mergeIntoIsolatedEnumStore rejects array store')
  assert.equal(mergeIntoIsolatedEnumStore({ mutable: [], frozen: {} }, { a: 1 }), null, 'mergeIntoIsolatedEnumStore rejects array store.mutable')

  for (const badStore of [[], { mutable: [], frozen: {} }, { mutable: {}, frozen: [] }]) {
    assert.throws(() => withEnumsStore(badStore, () => {}), TypeError, 'withEnumsStore must reject array store/mutable/frozen')
  }

  const globalBefore = await mergeIntoEnums(['ignored'])
  assert.equal(Object.hasOwn(globalBefore, '0'), false, 'mergeIntoEnums must ignore array sources')
  await assert.rejects(() => mergeIntoEnums({ safeCheck: { v: 1 } }, 'not-a-fn'), TypeError, 'mergeIntoEnums must reject non-function mergeEnumsFn')
}

// GAP-650: isBareName / enumAlternatives / resolveDescriptorEnum / enumPaths guards
{
  assert.equal(isBareName('o8'), false, 'out-of-range surface ref o8 must return false instead of throwing SyntaxError')
  assert.equal(isBareName('o99'), false, 'out-of-range surface ref o99 must return false')
  assert.equal(isBareName('o0'), false, 'surface ref o0 is not a bare identifier name')
  assert.equal(isBareName('normal'), true, 'valid identifier remains bare name')

  assert.equal(enumAlternatives({ o8: 1, ok: 2, empty: null }), 'ok', 'enumAlternatives skips out-of-range surface keys without throwing')
  assert.equal(enumAlternatives('abc'), '', 'enumAlternatives rejects string tables')
  assert.equal(enumAlternatives(['a', 'b']), '', 'enumAlternatives rejects array tables')

  assert.equal(
    resolveDescriptorEnum({ type: 'Ident', name: 'high' }, 'audioBand', null),
    2,
    'resolveDescriptorEnum falls back to resolveStdEnumPath when resolvePath is not a function'
  )

  assert.equal(
    parameterChoices({ enum: 'a.0', choices: { ok: 1 } }, { a: 'xyz' }).ok,
    1,
    'parameterChoices must not traverse string characters as enum tables'
  )
  assert.equal(
    bareMemberName({ type: 'Member', path: ['ns', 'o8'] }, { choices: { o8: 1 } }),
    undefined,
    'bareMemberName must return undefined for out-of-range surface names without throwing'
  )

  assert.equal(enumArguments(null).size, 0, 'enumArguments(null) returns empty Map')
  assert.equal(enumArguments(undefined).size, 0, 'enumArguments(undefined) returns empty Map')
  assert.equal(
    enumArguments({ type: 'Call', name: 'noise', namespace: { searchOrder: 123 } }).size,
    0,
    'enumArguments ignores non-array searchOrder'
  )
  assert.equal(
    enumArguments({
      type: 'Call',
      name: 'customOp',
      namespace: { searchOrder: ['ns'] },
      kwargs: ['bad'],
      args: 'not-array',
    }, null, { 'ns.customOp': [{ name: 'mode', choices: { a: 1 } }] }).size,
    0,
    'enumArguments ignores non-plain kwargs and non-array args'
  )
  assert.equal(
    enumArguments({
      type: 'Call',
      name: 'customOp',
      namespace: { searchOrder: ['ns'] },
      kwargs: { mode: { type: 'Random', fn: 'pick', args: 42 } },
    }, null, { 'ns.customOp': [{ name: 'mode', choices: { a: 1 } }] }).size,
    1,
    'enumArguments guards non-array Random pick args without throwing'
  )
}

console.log('PASS: enum merge ignores prototype-polluting keys, caller aliasing, and cycles')
