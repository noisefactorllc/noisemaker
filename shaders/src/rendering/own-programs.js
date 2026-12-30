// shaders/src/rendering/own-programs.js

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
    const programs = this._backend?.programs
    return typeof programs?.get !== 'function' ||
      (compiled.program !== undefined && compiled.program === programs.get(id))
  }

  plan(batch, id, spec, version = 0) {
    batch.specs.set(id, spec)
    batch.accept.push(() => {
      this._compiled.set(id, { version, program: this._backend?.programs?.get?.(id) })
    })
  }

  /** @param {(id: string) => void} releaseProgram */
  release(releaseProgram) {
    if (typeof releaseProgram === 'function') {
      for (const [id, { version }] of this._compiled) {
        if (this.has(id, version)) releaseProgram(id)
      }
    }
    this._compiled.clear()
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
    const programs = this._backend?.programs
    const entry = cache.get(count)
    if (entry && this._shadowed === shadowed && (typeof programs?.get !== 'function' ||
        (entry.program !== undefined && entry.program === programs.get(entry.id)))) {
      plan.cached.add(count)
      return false
    }

    // A retry can reuse the initial ID, but a different in-flight layout cannot.
    const first = this._initialVariant ??= { count, shadowed, id: this.id }
    const id = !cache.size && first.count === count && first.shadowed === shadowed
      ? first.id : `${this._name}@${GiLightingPrograms.nextGeneration()}`
    batch.specs.set(id, { fragment: source(), perBindingUniforms: true, targets })
    plan.pending.set(count, id)
    if (plan.pending.size === 1) batch.accept.push(() => this._install(plan))
    return true
  }

  _install({ shadowed, cached, pending }) {
    const cache = this._variants
    const programs = this._backend?.programs
    // A later tree may need the oldest live variant. Protect hits only on install.
    for (const count of cached) this.select(count)
    const compatible = this._shadowed === shadowed
    if (compatible) {
      for (const count of pending.keys()) cache.delete(count)
    }
    const keep = compatible ? MAX_GI_LIGHTING_PROGRAMS - pending.size : 0
    while (cache.size > keep) {
      const oldest = cache.keys().next().value
      const retired = cache.get(oldest)
      cache.delete(oldest)
      if (retired.program && typeof programs?.get === 'function' && programs.get(retired.id) === retired.program) {
        programs.delete?.(retired.id)
        this._backend?.releaseProgram?.(retired.program)
      }
    }
    for (const [count, id] of pending) {
      cache.set(count, { id, program: programs?.get?.(id) })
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
    if (typeof releaseProgram === 'function') {
      for (const { id, program } of this._variants.values()) {
        const live = this._backend?.programs?.get?.(id)
        if (!live || program === live) releaseProgram(id)
      }
    }
    this._variants.clear()
  }
}
