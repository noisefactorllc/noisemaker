// shaders/src/rendering/own-programs.js

const MAX_PROTO_DEPTH = 64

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
        seen.add(target)
        seen.add(current)
      }
      if (seen.has(next)) return undefined
      seen.add(next)
    }
    current = next
  }
  return undefined
}

function readProgramTable(backend) {
  const programs = readObjectProperty(backend, 'programs')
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
    const compiled = this._compiled.get(id)
    if (compiled === undefined || compiled.version !== version) return false
    const table = readProgramTable(this._backend)
    return !table ||
      (compiled.program !== undefined && compiled.program === Reflect.apply(table.get, table.programs, [id]))
  }

  plan(batch, id, spec, version = 0) {
    batch.specs.set(id, spec)
    appendOwnArrayItem(batch.accept, () => {
      const table = readProgramTable(this._backend)
      const program = table ? Reflect.apply(table.get, table.programs, [id]) : undefined
      this._compiled.set(id, { version, program })
    })
  }

  /** @param {(id: string) => void} releaseProgram */
  release(releaseProgram) {
    const entries = []
    for (const entry of this._compiled) appendOwnArrayItem(entries, entry)
    this._compiled.clear()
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
    let plan = this._plans.get(batch)
    if (!plan) {
      plan = { shadowed, cached: new Set(), pending: new Map() }
      this._plans.set(batch, plan)
    }
    if (plan.shadowed !== shadowed) {
      throw new Error('Joint scene staging cannot mix GI lighting shadow layouts')
    }
    if (plan.cached.has(count) || plan.pending.has(count)) return false
    if (plan.cached.size + plan.pending.size >= MAX_GI_LIGHTING_PROGRAMS) {
      throw new Error('Joint scene staging exceeds the GI lighting shader cache limit')
    }
    const cache = this._variants
    const entry = cache.get(count)
    if (entry && this._shadowed === shadowed) {
      const table = readProgramTable(this._backend)
      if (!table || (entry.program !== undefined && entry.program === Reflect.apply(table.get, table.programs, [entry.id]))) {
        plan.cached.add(count)
        return false
      }
    }

    // A retry can reuse the initial ID, but a different in-flight layout cannot.
    const fragment = source()
    const first = this._initialVariant ??= { count, shadowed, id: this.id }
    const id = !cache.size && first.count === count && first.shadowed === shadowed
      ? first.id : `${this._name}@${GiLightingPrograms.nextGeneration()}`
    batch.specs.set(id, { fragment, perBindingUniforms: true, targets })
    plan.pending.set(count, id)
    if (plan.pending.size === 1) appendOwnArrayItem(batch.accept, () => this._install(plan))
    return true
  }

  _install({ shadowed, cached, pending }) {
    const cache = this._variants
    const backend = this._backend
    const table = readProgramTable(backend)
    // A later tree may need the oldest live variant. Protect hits only on install.
    for (const count of cached) this.select(count)
    const compatible = this._shadowed === shadowed
    if (compatible) {
      for (const count of pending.keys()) cache.delete(count)
    }
    const keep = compatible ? Math.max(0, MAX_GI_LIGHTING_PROGRAMS - pending.size) : 0
    const evictLimit = Math.max(0, cache.size - keep)
    const retiredPrograms = []
    let deleteProgram
    let hasDelete = false
    let checkedDelete = false
    for (let i = 0; i < evictLimit && cache.size > keep; i++) {
      const oldest = cache.keys().next().value
      const retired = cache.get(oldest)
      cache.delete(oldest)
      if (retired?.program && table && Reflect.apply(table.get, table.programs, [retired.id]) === retired.program) {
        if (!checkedDelete) {
          checkedDelete = true
          deleteProgram = readObjectProperty(table.programs, 'delete')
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
    for (const { 0: count, 1: id } of pending) {
      cache.set(count, { id, program: table ? Reflect.apply(table.get, table.programs, [id]) : undefined })
      this.id = id
    }
    this._shadowed = shadowed
  }

  /** Select at draw time. A cache hit needs no install or program revision. */
  select(count) {
    const entry = this._variants.get(count)
    if (!entry || entry.id === this.id) return false
    this._variants.delete(count)
    this._variants.set(count, entry)
    this.id = entry.id
    return true
  }

  release(releaseProgram) {
    const entries = []
    for (const entry of this._variants.values()) appendOwnArrayItem(entries, entry)
    this._variants.clear()
    if (typeof releaseProgram !== 'function' || entries.length === 0) return
    const table = readProgramTable(this._backend)
    for (let i = 0; i < entries.length; i++) {
      const { id, program } = entries[i]
      const live = table ? Reflect.apply(table.get, table.programs, [id]) : undefined
      if (!live || program === live) releaseProgram(id)
    }
  }
}
