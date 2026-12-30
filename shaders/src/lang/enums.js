const WEAK_MAP_GET = WeakMap.prototype.get
const WEAK_MAP_HAS = WeakMap.prototype.has
const WEAK_MAP_SET = WeakMap.prototype.set
const WEAK_SET_ADD = WeakSet.prototype.add
const WEAK_SET_DELETE = WeakSet.prototype.delete
const WEAK_SET_HAS = WeakSet.prototype.has

const legacyEnums = {}
let mutableEnums = legacyEnums
let frozenEnums = null
let activeStore = null

function isPlainRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value)
}

function setEnumValue(target, key, value) {
  if (Object.hasOwn(target, key)) {
    target[key] = value
  } else {
    Object.defineProperty(target, key, {
        __proto__: null,
      value, enumerable: true, configurable: true, writable: true
    })
  }
}

function isUnsafeKey(key) {
  return key === '__proto__' || key === 'constructor' || key === 'prototype'
}

/**
 * Deep merge source into target, recursively merging nested objects
 * Creates new objects as needed to avoid mutating frozen objects
 */
function deepMerge(target, source, seen = new WeakSet()) {
  if (!isPlainRecord(target) || !isPlainRecord(source)) return target
  if (WEAK_SET_HAS.call(seen, source)) return target
  WEAK_SET_ADD.call(seen, source)

  try {
    const keys = Object.keys(source)
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]
      // Never walk or assign through the prototype chain
      if (isUnsafeKey(key) || !Object.prototype.propertyIsEnumerable.call(source, key)) continue
      const sourceVal = source[key]
      const targetVal = Object.hasOwn(target, key) ? target[key] : undefined

      // A string type marks a leaf. A parameter named type holds another choice table.
      if (isPlainRecord(sourceVal) &&
          isPlainRecord(targetVal) &&
          !(Object.hasOwn(sourceVal, 'type') && typeof sourceVal.type === 'string') &&
          !(Object.hasOwn(targetVal, 'type') && typeof targetVal.type === 'string')) {
        // Create a new object if target is frozen
        if (Object.isFrozen(targetVal)) {
          target[key] = deepMerge(deepClone(targetVal), sourceVal, seen)
        } else {
          deepMerge(targetVal, sourceVal, seen)
        }
      } else {
        // Independently clone each inserted namespace even when the input shares objects.
        setEnumValue(target, key, deepClone(sourceVal))
      }
    }
  } finally {
    WEAK_SET_DELETE.call(seen, source)
  }
  return target
}

/**
 * Deep clone an object, stripping prototype-polluting keys and preserving cycles safely
 */
function deepClone(obj, seen = new WeakMap()) {
  if (!obj || typeof obj !== 'object') return obj
  if (ArrayBuffer.isView(obj)) return undefined
  if (WEAK_MAP_HAS.call(seen, obj)) return WEAK_MAP_GET.call(seen, obj)
  if (Array.isArray(obj)) {
    const arr = []
    WEAK_MAP_SET.call(seen, obj, arr)
    const length = obj.length
    if (!Number.isSafeInteger(length) || length < 0 || length > 0xffffffff) return arr
    for (let i = 0; i < length; i++) {
      Object.defineProperty(arr, i, {
          __proto__: null,
        value: Object.hasOwn(obj, i) ? deepClone(obj[i], seen) : undefined,
        writable: true, enumerable: true, configurable: true
      })
    }
    return arr
  }

  const clone = {}
  WEAK_MAP_SET.call(seen, obj, clone)
  const keys = Object.keys(obj)
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]
    if (isUnsafeKey(key) || !Object.prototype.propertyIsEnumerable.call(obj, key)) continue
    const value = obj[key]
    if (!ArrayBuffer.isView(value)) setEnumValue(clone, key, deepClone(value, seen))
  }
  return clone
}

function cloneEnumTree(source, mergeEnumsFn) {
  if (!mergeEnumsFn) return deepClone(source)
  const clone = {}
  mergeEnumsFn(clone, source)
  return clone
}

function deepFreezeEnumTree(node) {
  if (!node || typeof node !== 'object' || ArrayBuffer.isView(node) || Object.isFrozen(node)) { return node }
  Object.freeze(node)
  const keys = Object.keys(node)
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]
    const desc = Object.getOwnPropertyDescriptor(node, key)
    if (desc && 'value' in desc && desc.value && typeof desc.value === 'object') {
      deepFreezeEnumTree(desc.value)
    }
  }
  return node
}

function rebuildFrozenEnums(mergeEnumsFn) {
  const clone = cloneEnumTree(mutableEnums, mergeEnumsFn)
  frozenEnums = deepFreezeEnumTree(clone)
  if (activeStore) activeStore.frozen = frozenEnums
}

export async function mergeIntoEnums(source, mergeEnumsFn) {
  if (!isPlainRecord(source)) { return frozenEnums }
  if (mergeEnumsFn !== undefined && typeof mergeEnumsFn !== 'function') {
    throw new TypeError('mergeIntoEnums: mergeEnumsFn must be a function')
  }
  if (mergeEnumsFn) {
      const staged = deepClone(mutableEnums)
      mergeEnumsFn(staged, source)
      const nextFrozen = deepFreezeEnumTree(cloneEnumTree(staged, mergeEnumsFn))
      const mutableEnumsKeys = Object.keys(mutableEnums)
      for (let i = 0; i < mutableEnumsKeys.length; i++) {
          const key = mutableEnumsKeys[i]
          if (!Object.hasOwn(staged, key)) delete mutableEnums[key]
      }
      const stagedKeys = Object.keys(staged)
      for (let i = 0; i < stagedKeys.length; i++) {
          const key = stagedKeys[i]
          if (!isUnsafeKey(key) && Object.prototype.propertyIsEnumerable.call(staged, key)) setEnumValue(mutableEnums, key, staged[key])
      }
      frozenEnums = nextFrozen
      if (activeStore) activeStore.frozen = frozenEnums
      return frozenEnums
  }
  // Finish reading the source before changing any live choices.
  deepMerge(mutableEnums, deepClone(source))
  rebuildFrozenEnums()
  return frozenEnums
}

/** Create an isolated mutable/frozen enum store initialized from a base tree. */
export function createIsolatedEnumStore(baseTree = null) {
  const mutable = isPlainRecord(baseTree)
    ? deepClone(baseTree)
    : {}
  const frozen = deepFreezeEnumTree(deepClone(mutable))
  return { mutable, frozen }
}

/** Merge choices into an isolated enum store without mutating global stdEnums. */
export function mergeIntoIsolatedEnumStore(store, source) {
  if (!isPlainRecord(store) || !Object.hasOwn(store, 'mutable')) return null
  const mutable = store.mutable
  if (!isPlainRecord(mutable) || Object.isFrozen(mutable)) return null
  if (!isPlainRecord(source)) return Object.hasOwn(store, 'frozen') ? store.frozen : null
  deepMerge(mutable, deepClone(source))
  const frozen = deepFreezeEnumTree(deepClone(mutable))
  store.frozen = frozen
  if (store === activeStore) frozenEnums = frozen
  return frozen
}

/** Synchronously activate an isolated enum store for the duration of `fn()`. */
export function withEnumsStore(store, fn) {
  const mutable = isPlainRecord(store) && Object.hasOwn(store, 'mutable') ? store.mutable : null
  const frozen = isPlainRecord(mutable) && Object.hasOwn(store, 'frozen') ? store.frozen : null
  if (!isPlainRecord(frozen)) {
    throw new TypeError('withEnumsStore requires an enum store with mutable and frozen objects')
  }
  if (typeof fn !== 'function') {
    throw new TypeError('withEnumsStore requires a callback function')
  }
  const prevStore = activeStore
  const prevMutable = mutableEnums
  const prevFrozen = frozenEnums
  activeStore = store
  mutableEnums = mutable
  frozenEnums = frozen
  try {
    return fn()
  } finally {
    activeStore = prevStore
    mutableEnums = prevMutable
    frozenEnums = prevStore && Object.hasOwn(prevStore, 'frozen') ? prevStore.frozen : prevFrozen
  }
}

// Initialize with empty enums
rebuildFrozenEnums()

export { frozenEnums as default }
