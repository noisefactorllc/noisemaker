const legacyEnums = {}
let mutableEnums = legacyEnums
let frozenEnums = null
let activeStore = null

function isPlainRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isUnsafeKey(key) {
  return key === '__proto__' || key === 'constructor' || key === 'prototype'
}

/**
 * Deep merge source into target, recursively merging nested objects
 * Creates new objects as needed to avoid mutating frozen objects
 */
function deepMerge(target, source, seen = new WeakSet()) {
  if (!target || typeof target !== 'object') return target
  if (!source || typeof source !== 'object') return target
  if (seen.has(source)) return target
  seen.add(source)

  try {
    for (const key of Object.keys(source)) {
      // Never walk or assign through the prototype chain
      if (isUnsafeKey(key)) continue
      const sourceVal = source[key]
      const targetVal = Object.hasOwn(target, key) ? target[key] : undefined

      // A string type marks a leaf. A parameter named type holds another choice table.
      if (sourceVal && typeof sourceVal === 'object' && !Array.isArray(sourceVal) &&
          targetVal && typeof targetVal === 'object' && !Array.isArray(targetVal) &&
          !(Object.hasOwn(sourceVal, 'type') && typeof sourceVal.type === 'string') &&
          !(Object.hasOwn(targetVal, 'type') && typeof targetVal.type === 'string')) {
        // Create a new object if target is frozen
        if (Object.isFrozen(targetVal)) {
          target[key] = deepMerge(deepClone(targetVal), sourceVal, seen)
        } else {
          deepMerge(targetVal, sourceVal, seen)
        }
      } else {
        // Clone inserted objects/arrays to strip nested unsafe keys and avoid caller aliasing
        target[key] = deepClone(sourceVal)
      }
    }
  } finally {
    seen.delete(source)
  }
  return target
}

/**
 * Deep clone an object, stripping prototype-polluting keys and preserving cycles safely
 */
function deepClone(obj, seen = new WeakMap()) {
  if (!obj || typeof obj !== 'object') return obj
  if (seen.has(obj)) return seen.get(obj)
  if (Array.isArray(obj)) {
    const arr = []
    seen.set(obj, arr)
    for (let i = 0; i < obj.length; i++) {
      arr.push(Object.hasOwn(obj, i) ? deepClone(obj[i], seen) : undefined)
    }
    return arr
  }

  const clone = {}
  seen.set(obj, clone)
  for (const key of Object.keys(obj)) {
    if (isUnsafeKey(key)) continue
    clone[key] = deepClone(obj[key], seen)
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
  if (!node || typeof node !== 'object' || Object.isFrozen(node)) { return node }
  Object.freeze(node)
  for (const child of Object.values(node)) {
    if (child && typeof child === 'object') {
      deepFreezeEnumTree(child)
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
      for (const key of Object.keys(mutableEnums)) {
          if (!Object.hasOwn(staged, key)) delete mutableEnums[key]
      }
      for (const key of Object.keys(staged)) {
          if (!isUnsafeKey(key)) mutableEnums[key] = staged[key]
      }
      frozenEnums = nextFrozen
      if (activeStore) activeStore.frozen = frozenEnums
      return frozenEnums
  }
  // Use deep merge to properly handle nested namespace paths
  deepMerge(mutableEnums, source)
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
  if (!isPlainRecord(store) || !Object.hasOwn(store, 'mutable') || !isPlainRecord(store.mutable) || Object.isFrozen(store.mutable)) return null
  if (!isPlainRecord(source)) return Object.hasOwn(store, 'frozen') ? store.frozen : null
  deepMerge(store.mutable, source)
  store.frozen = deepFreezeEnumTree(deepClone(store.mutable))
  if (store === activeStore) frozenEnums = store.frozen
  return store.frozen
}

/** Synchronously activate an isolated enum store for the duration of `fn()`. */
export function withEnumsStore(store, fn) {
  if (!isPlainRecord(store) || !Object.hasOwn(store, 'mutable') || !isPlainRecord(store.mutable) ||
      !Object.hasOwn(store, 'frozen') || !isPlainRecord(store.frozen)) {
    throw new TypeError('withEnumsStore requires an enum store with mutable and frozen objects')
  }
  if (typeof fn !== 'function') {
    throw new TypeError('withEnumsStore requires a callback function')
  }
  const prevStore = activeStore
  const prevMutable = mutableEnums
  const prevFrozen = frozenEnums
  activeStore = store
  mutableEnums = store.mutable
  frozenEnums = store.frozen
  try {
    return fn()
  } finally {
    activeStore = prevStore
    mutableEnums = prevMutable
    frozenEnums = prevStore ? prevStore.frozen : prevFrozen
  }
}

// Initialize with empty enums
rebuildFrozenEnums()

export { frozenEnums as default }
