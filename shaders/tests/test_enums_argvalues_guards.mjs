import assert from 'node:assert/strict'
import test from 'node:test'

import { argValueKey } from '../src/lang/argValues.js'
import { createIsolatedEnumStore, mergeIntoEnums, mergeIntoIsolatedEnumStore, withEnumsStore } from '../src/lang/enums.js'

test('enums.js guards deepFreezeEnumTree getters, mergeIntoEnums staged enumerability, and withEnumsStore restore', async () => {
  // 1. mergeIntoEnums with custom mergeEnumsFn skips getters in deepFreezeEnumTree without invoking them,
  //    and freezes named data children attached to array nodes.
  const store = createIsolatedEnumStore({})
  let getterCalls = 0
  let frozenResult = null
  await withEnumsStore(store, async () => {
    frozenResult = await mergeIntoEnums({ a: { x: 1 } }, (target) => {
      target.custom = {}
      Object.defineProperty(target.custom, 'lazy', {
        enumerable: true,
        configurable: true,
        get() {
          getterCalls += 1
          return { nested: 1 }
        }
      })
      target.arr = []
      target.arr.right = { value: 1 }
    })
  })
  assert.equal(getterCalls, 0)
  assert.equal(Object.isFrozen(frozenResult.arr.right), true)

  // 2. deepMerge preserves short-circuiting so replacing with a leaf does not read previous targetVal.type getter.
  const replaceStore = createIsolatedEnumStore()
  replaceStore.mutable.x = {
    get type() {
      throw new Error('previous type read')
    }
  }
  const replaced = mergeIntoIsolatedEnumStore(replaceStore, { x: { type: 'Number', value: 3 } })
  assert.deepEqual(replaced.x, { type: 'Number', value: 3 })

  // 3. withEnumsStore restores previous frozen snapshot safely even if outer store.frozen was deleted.
  const outer = createIsolatedEnumStore({ outerEnum: { a: 1 } })
  const inner = createIsolatedEnumStore({ innerEnum: { b: 2 } })
  withEnumsStore(outer, () => {
    delete outer.frozen
    withEnumsStore(inner, () => {
      assert.equal(inner.frozen.innerEnum.b, 2)
    })
  })
})

test('argValues.js guards hostile Proxy array lengths and throwing property traps without throwing', () => {
  for (const badLen of [-1, 1.5, 2 ** 32, Number.NaN]) {
    const proxy = new Proxy([1], {
      get(target, key, receiver) {
        if (key === 'length') return badLen
        return Reflect.get(target, key, receiver)
      }
    })
    assert.equal(argValueKey(proxy), JSON.stringify('\u0000error:length'))
  }

  const throwingLenProxy = new Proxy([1], {
    get(target, key, receiver) {
      if (key === 'length') throw new Error('length trap boom')
      return Reflect.get(target, key, receiver)
    }
  })
  assert.equal(argValueKey(throwingLenProxy), JSON.stringify('\u0000error:length'))

  const throwingOwnDescProxy = new Proxy([1], {
    getOwnPropertyDescriptor(target, prop) {
      if (prop === '0') throw new Error('descriptor trap boom')
      return Reflect.getOwnPropertyDescriptor(target, prop)
    }
  })
  assert.equal(argValueKey(throwingOwnDescProxy), `[${JSON.stringify('\u0000error:getter')}]`)

  const badPairMap = new Map([['a', 1]])
  badPairMap[Symbol.iterator] = function* () {
    yield new Proxy(['a', 1], {
      get(target, key, receiver) {
        if (key === 'length') throw new Error('pair length boom')
        return Reflect.get(target, key, receiver)
      }
    })
  }
  assert.equal(argValueKey(badPairMap), JSON.stringify('\u0000error:iterator'))
})

test('argument keys keep sorted properties and collection snapshots without array join or iteration', () => {
  const value = { z: new Set([1, 2]), a: new Map([['x', [3, , 5]]]) }
  const expected = argValueKey(value)
  const join = Array.prototype.join, iterator = Array.prototype[Symbol.iterator]
  const fail = () => { throw new Error('inherited argument operation') }
  let key
  try {
    Array.prototype.join = fail
    Array.prototype[Symbol.iterator] = fail
    key = argValueKey(value)
  } finally {
    Array.prototype.join = join
    Array.prototype[Symbol.iterator] = iterator
  }
  assert.equal(key, expected)
})
