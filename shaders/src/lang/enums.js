const legacyEnums = {}
let mutableEnums = legacyEnums
let frozenEnums = null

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

      // If both are plain objects (not arrays, not enum entries with 'type'), recurse
      if (sourceVal && typeof sourceVal === 'object' && !Array.isArray(sourceVal) &&
          targetVal && typeof targetVal === 'object' && !Array.isArray(targetVal) &&
          !Object.hasOwn(sourceVal, 'type')) {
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
      arr.push(deepClone(obj[i], seen))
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
}

export async function mergeIntoEnums(source, mergeEnumsFn) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) { return frozenEnums }
  if (mergeEnumsFn !== undefined && mergeEnumsFn !== null && typeof mergeEnumsFn !== 'function') {
    throw new TypeError('mergeIntoEnums requires a function for mergeEnumsFn')
  }
  const merger = typeof mergeEnumsFn === 'function' ? mergeEnumsFn : null
  if (merger) {
      merger(mutableEnums, source)
  } else {
      // Use deep merge to properly handle nested namespace paths
      deepMerge(mutableEnums, source)
  }
  rebuildFrozenEnums(merger)
  return frozenEnums
}

/** Create an isolated mutable/frozen enum store initialized from a base tree. */
export function createIsolatedEnumStore(baseTree = null) {
  const mutable = baseTree && typeof baseTree === 'object' && !Array.isArray(baseTree)
    ? deepClone(baseTree)
    : {}
  const frozen = deepFreezeEnumTree(deepClone(mutable))
  return { mutable, frozen }
}

/** Merge choices into an isolated enum store without mutating global stdEnums. */
export function mergeIntoIsolatedEnumStore(store, source) {
  if (!store || typeof store !== 'object' || !store.mutable || typeof store.mutable !== 'object' || Array.isArray(store.mutable) || Object.isFrozen(store.mutable)) return null
  if (!source || typeof source !== 'object' || Array.isArray(source)) return store.frozen
  deepMerge(store.mutable, source)
  store.frozen = deepFreezeEnumTree(deepClone(store.mutable))
  return store.frozen
}

/** Synchronously activate an isolated enum store for the duration of `fn()`. */
export function withEnumsStore(store, fn) {
  if (!store || typeof store !== 'object' || !store.mutable || typeof store.mutable !== 'object' || !store.frozen || typeof store.frozen !== 'object') {
    throw new TypeError('withEnumsStore requires an enum store with mutable and frozen objects')
  }
  if (typeof fn !== 'function') {
    throw new TypeError('withEnumsStore requires a callback function')
  }
  const prevMutable = mutableEnums
  const prevFrozen = frozenEnums
  mutableEnums = store.mutable
  frozenEnums = store.frozen
  try {
    return fn()
  } finally {
    mutableEnums = prevMutable
    frozenEnums = prevFrozen
  }
}

// Initialize with empty enums
rebuildFrozenEnums()

export { frozenEnums as default }
