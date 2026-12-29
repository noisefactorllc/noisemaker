export class UnusedKeys extends Error {}

function toCamel(str) {
  return str.replace(/_([a-z])/g, (_, c) => c.toUpperCase())
}

function normalizeKey(prop) {
  return typeof prop === 'string' ? toCamel(prop) : prop
}

const API_KEYS = new Set(['__data', '__accessed', 'wasAccessed', 'raiseIfUnaccessed'])

function formatSettingValue(value) {
  if (typeof value === 'symbol') return value.toString()
  try {
    return String(value)
  } catch {
    try {
      return Object.prototype.toString.call(value)
    } catch {
      return '[unformattable value]'
    }
  }
}

export class SettingsDict {
  constructor(obj = {}) {
    this.__data = Object.create(null)
    this.__accessed = Object.create(null)
    if (obj != null && typeof obj === 'object' && !Array.isArray(obj)) {
      for (const [rawKey, value] of Object.entries(obj)) {
        this.__data[toCamel(rawKey)] = value
      }
    }
    const handler = {
      get: (target, prop, receiver) => {
        if (typeof prop === 'symbol' || API_KEYS.has(prop)) {
          return Reflect.get(target, prop, receiver)
        }
        const key = normalizeKey(prop)
        target.__accessed[key] = true
        return target.__data[key]
      },
      set: (target, prop, value, receiver) => {
        if (typeof prop === 'symbol') {
          return Reflect.set(target, prop, value, receiver)
        }
        if (prop === '__data' || prop === '__accessed') {
          target[prop] = value
        } else {
          const key = normalizeKey(prop)
          target.__data[key] = value
        }
        return true
      },
      has: (target, prop) => {
        if (typeof prop === 'symbol') {
          return Reflect.has(target, prop)
        }
        if (API_KEYS.has(prop)) {
          return true
        }
        const key = normalizeKey(prop)
        return Object.hasOwn(target.__data, key)
      },
      deleteProperty: (target, prop) => {
        if (typeof prop === 'symbol') {
          return Reflect.deleteProperty(target, prop)
        }
        const key = normalizeKey(prop)
        delete target.__data[key]
        delete target.__accessed[key]
        return true
      },
      ownKeys: (target) => {
        return Reflect.ownKeys(target.__data)
      },
      getOwnPropertyDescriptor: (target, prop) => {
        if (typeof prop === 'symbol') {
          return Reflect.getOwnPropertyDescriptor(target, prop)
        }
        const key = normalizeKey(prop)
        if (Object.hasOwn(target.__data, key)) {
          return Object.getOwnPropertyDescriptor(target.__data, key)
        }
        return undefined
      },
    }
    return new Proxy(this, handler)
  }

  wasAccessed(key) {
    if (typeof key !== 'string') {
      return false
    }
    const normalized = normalizeKey(key)
    return Object.hasOwn(this.__accessed, normalized)
  }

  raiseIfUnaccessed(unusedOkay = []) {
    const allowedList = Array.isArray(unusedOkay) ? unusedOkay : []
    const allowed = new Set()
    for (let i = 0; i < allowedList.length; i += 1) {
      if (!Object.hasOwn(allowedList, i)) continue
      const key = allowedList[i]
      if (typeof key === 'string') allowed.add(normalizeKey(key))
    }
    const keys = []
    for (const key of Object.keys(this.__data)) {
      if (!this.wasAccessed(key) && !allowed.has(key)) {
        keys.push(key)
      }
    }
    if (keys.length === 1) {
      const k = keys[0]
      throw new UnusedKeys(`Settings key "${k}" (value: ${formatSettingValue(this.__data[k])}) is unused. This is usually human error.`)
    } else if (keys.length > 1) {
      throw new UnusedKeys(`Settings keys ${keys} are unused. This is usually human error.`)
    }
  }
}
