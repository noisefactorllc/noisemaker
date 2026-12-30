// shaders/src/rendering/own-programs.js

const MAX_PROTO_DEPTH = 64
const SET_ADD = Set.prototype.add
const SET_HAS = Set.prototype.has
const SET_FOR_EACH = Set.prototype.forEach
const MAP_GET = Map.prototype.get
const MAP_HAS = Map.prototype.has
const MAP_SET = Map.prototype.set
const MAP_DELETE = Map.prototype.delete
const MAP_CLEAR = Map.prototype.clear
const MAP_FOR_EACH = Map.prototype.forEach
const MAP_SIZE = Object.getOwnPropertyDescriptor(Map.prototype, 'size').get
const SET_SIZE = Object.getOwnPropertyDescriptor(Set.prototype, 'size').get
const WEAK_MAP_GET = WeakMap.prototype.get
const WEAK_MAP_SET = WeakMap.prototype.set

function isNativeMap(value) {
  if (value === null || typeof value !== 'object') return false
  try {
    MAP_SIZE.call(value)
    return true
  } catch {
    return false
  }
}

function setSpec(specs, id, spec) {
  if (isNativeMap(specs)) MAP_SET.call(specs, id, spec)
  else specs.set(id, spec)
}

function firstMapKey(map) {
  let found = false
  let first
  MAP_FOR_EACH.call(map, (_value, key) => {
    if (!found) {
      found = true
      first = key
    }
  })
  return first
}

function isObjectPrototype(proto) {
  if (proto === Object.prototype) return true
  if (proto === null || Object.getPrototypeOf(proto) !== null) return false
  const ctorDesc = Object.getOwnPropertyDescriptor(proto, 'constructor')
  if (!ctorDesc || !('value' in ctorDesc) || typeof ctorDesc.value !== 'function' || ctorDesc.value.prototype !== proto) {
    return false
  }
  const hasOwnDesc = Object.getOwnPropertyDescriptor(proto, 'hasOwnProperty')
  const toStrDesc = Object.getOwnPropertyDescriptor(proto, 'toString')
  return Boolean(
    hasOwnDesc && 'value' in hasOwnDesc && typeof hasOwnDesc.value === 'function' &&
    toStrDesc && 'value' in toStrDesc && typeof toStrDesc.value === 'function'
  )
}

function appendOwnArrayItem(list, item) {
  Object.defineProperty(list, list.length, {
    __proto__: null,
    value: item, writable: true, enumerable: true, configurable: true
  })
}

function readObjectProperty(target, key) {
  if (target === null || (typeof target !== 'object' && typeof target !== 'function') || Array.isArray(target) || ArrayBuffer.isView(target)) {
    return undefined
  }
  let current = target
  let seen = null
  for (let depth = 0; current !== null && depth < MAX_PROTO_DEPTH; depth++) {
    if (isObjectPrototype(current)) return undefined
    if (Object.hasOwn(current, key)) return target[key]
    const next = Object.getPrototypeOf(current)
    if (next === null || next === current) return undefined
    if (depth > 0) {
      if (!seen) {
        seen = new Set()
        SET_ADD.call(seen, target)
        SET_ADD.call(seen, current)
      }
      if (SET_HAS.call(seen, next)) return undefined
      SET_ADD.call(seen, next)
    }
    current = next
  }
  return undefined
}

function readProgramTable(backend) {
  const programs = readObjectProperty(backend, 'programs')
  if (isNativeMap(programs)) return { programs, get: MAP_GET }
  const get = readObjectProperty(programs, 'get')
  return typeof get === 'function' ? { programs, get } : null
}

/**
 * The programs that one part of the scene renderer compiles for itself, each with the version
 * of its source.
 *
 * If the backend exposes a program table, check that it still holds
 * the program installed by this owner.
 */
export class OwnPrograms {
  constructor(backend) {
    this._backend = backend
    this._compiled = new Map()
  }

  has(id, version = 0) {
    const compiled = MAP_GET.call(this._compiled, id)
    if (compiled === undefined || compiled.version !== version) return false
    const table = readProgramTable(this._backend)
    return !table ||
      (compiled.program !== undefined && compiled.program === Reflect.apply(table.get, table.programs, [id]))
  }

  plan(batch, id, spec, version = 0) {
    setSpec(batch.specs, id, spec)
    appendOwnArrayItem(batch.accept, () => {
      const table = readProgramTable(this._backend)
      const program = table ? Reflect.apply(table.get, table.programs, [id]) : undefined
      MAP_SET.call(this._compiled, id, { version, program })
    })
  }

  /** @param {(id: string) => void} releaseProgram */
  release(releaseProgram) {
    const entries = []
    MAP_FOR_EACH.call(this._compiled, (value, key) => appendOwnArrayItem(entries, [key, value]))
    MAP_CLEAR.call(this._compiled)
    if (typeof releaseProgram !== 'function' || entries.length === 0) return
    const table = readProgramTable(this._backend)
    for (let i = 0; i < entries.length; i++) {
      const id = entries[i][0]
      const program = entries[i][1].program
      if (!table || (program !== undefined && program === Reflect.apply(table.get, table.programs, [id]))) {
        releaseProgram(id)
      }
    }
  }
}

const MAX_GI_LIGHTING_PROGRAMS = 8
let generations = 0

/** One guide or hit pass owns its light counts for the current depth format. */
export class GiLightingPrograms {
  static nextGeneration() {
    return ++generations
  }

  constructor(backend, name, generation) {
    this._backend = backend
    this._name = name
    this.id = `${name}@${generation}`
    this._initialVariant = null
    this._variants = new Map()
    this._plans = new WeakMap()
    this._shadowed = false
  }

  /** Stage a new layout without replacing a live program until acceptance. */
  plan(batch, count, shadowed, source, targets) {
    let plan = WEAK_MAP_GET.call(this._plans, batch)
    if (!plan) {
      plan = { shadowed, cached: new Set(), pending: new Map() }
      WEAK_MAP_SET.call(this._plans, batch, plan)
    }
    if (plan.shadowed !== shadowed) {
      throw new Error('Joint scene staging cannot mix GI lighting shadow layouts')
    }
    if (SET_HAS.call(plan.cached, count) || MAP_HAS.call(plan.pending, count)) return false
    if (SET_SIZE.call(plan.cached) + MAP_SIZE.call(plan.pending) >= MAX_GI_LIGHTING_PROGRAMS) {
      throw new Error('Joint scene staging exceeds the GI lighting shader cache limit')
    }
    const cache = this._variants
    const entry = MAP_GET.call(cache, count)
    if (entry && this._shadowed === shadowed) {
      const table = readProgramTable(this._backend)
      if (!table || (entry.program !== undefined && entry.program === Reflect.apply(table.get, table.programs, [entry.id]))) {
        SET_ADD.call(plan.cached, count)
        return false
      }
    }

    // A retry can reuse the initial ID, but a different in-flight layout cannot.
    const fragment = source()
    const first = this._initialVariant ??= { count, shadowed, id: this.id }
    const id = !MAP_SIZE.call(cache) && first.count === count && first.shadowed === shadowed
      ? first.id : `${this._name}@${GiLightingPrograms.nextGeneration()}`
    setSpec(batch.specs, id, { fragment, perBindingUniforms: true, targets })
    MAP_SET.call(plan.pending, count, id)
    if (MAP_SIZE.call(plan.pending) === 1) appendOwnArrayItem(batch.accept, () => this._install(plan))
    return true
  }

  _install({ shadowed, cached, pending }) {
    const cache = this._variants
    const backend = this._backend
    const table = readProgramTable(backend)
    // A later tree may need the oldest live variant. Protect hits only on install.
    SET_FOR_EACH.call(cached, count => this.select(count))
    const compatible = this._shadowed === shadowed
    if (compatible) {
      MAP_FOR_EACH.call(pending, (_id, count) => MAP_DELETE.call(cache, count))
    }
    const keep = compatible ? Math.max(0, MAX_GI_LIGHTING_PROGRAMS - MAP_SIZE.call(pending)) : 0
    const evictLimit = Math.max(0, MAP_SIZE.call(cache) - keep)
    const retiredPrograms = []
    let deleteProgram
    let hasDelete = false
    let checkedDelete = false
    for (let i = 0; i < evictLimit && MAP_SIZE.call(cache) > keep; i++) {
      const oldest = firstMapKey(cache)
      const retired = MAP_GET.call(cache, oldest)
      MAP_DELETE.call(cache, oldest)
      if (retired?.program && table && Reflect.apply(table.get, table.programs, [retired.id]) === retired.program) {
        if (!checkedDelete) {
          checkedDelete = true
          deleteProgram = isNativeMap(table.programs) ? MAP_DELETE : readObjectProperty(table.programs, 'delete')
          hasDelete = typeof deleteProgram === 'function'
        }
        if (hasDelete) Reflect.apply(deleteProgram, table.programs, [retired.id])
        appendOwnArrayItem(retiredPrograms, retired.program)
      }
    }
    if (retiredPrograms.length > 0) {
      const releaseProgram = readObjectProperty(backend, 'releaseProgram')
      if (typeof releaseProgram === 'function') {
        for (let i = 0; i < retiredPrograms.length; i++) {
          Reflect.apply(releaseProgram, backend, [retiredPrograms[i]])
        }
      }
    }
    MAP_FOR_EACH.call(pending, (id, count) => {
      MAP_SET.call(cache, count, { id, program: table ? Reflect.apply(table.get, table.programs, [id]) : undefined })
      this.id = id
    })
    this._shadowed = shadowed
  }

  /** Select at draw time. A cache hit needs no install or program revision. */
  select(count) {
    const entry = MAP_GET.call(this._variants, count)
    if (!entry || entry.id === this.id) return false
    MAP_DELETE.call(this._variants, count)
    MAP_SET.call(this._variants, count, entry)
    this.id = entry.id
    return true
  }

  release(releaseProgram) {
    const entries = []
    MAP_FOR_EACH.call(this._variants, entry => appendOwnArrayItem(entries, entry))
    MAP_CLEAR.call(this._variants)
    if (typeof releaseProgram !== 'function' || entries.length === 0) return
    const table = readProgramTable(this._backend)
    for (let i = 0; i < entries.length; i++) {
      const { id, program } = entries[i]
      const live = table ? Reflect.apply(table.get, table.programs, [id]) : undefined
      if (!live || program === live) releaseProgram(id)
    }
  }
}
