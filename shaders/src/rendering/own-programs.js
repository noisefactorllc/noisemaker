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
    const programs = this._backend.programs
    return typeof programs?.get !== 'function' ||
      (compiled.program !== undefined && compiled.program === programs.get(id))
  }

  plan(batch, id, spec, version = 0) {
    batch.specs.set(id, spec)
    batch.accept.push(() => {
      this._compiled.set(id, { version, program: this._backend.programs?.get?.(id) })
    })
  }

  /** @param {(id: string) => void} releaseProgram */
  release(releaseProgram) {
    for (const id of this._compiled.keys()) releaseProgram(id)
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
    this._variants = new Map()
    this._shadowed = false
  }

  /** Stage a new layout without replacing a live program until acceptance. */
  plan(batch, count, shadowed, source, targets) {
    const cache = this._variants
    const programs = this._backend.programs
    const entry = cache.get(count)
    if (entry && this._shadowed === shadowed && (typeof programs?.get !== 'function' ||
        (entry.program !== undefined && entry.program === programs.get(entry.id)))) return false

    const id = cache.size ? `${this._name}@${GiLightingPrograms.nextGeneration()}` : this.id
    batch.specs.set(id, { fragment: source(), perBindingUniforms: true, targets })
    batch.accept.push(() => {
      // Retire every incompatible layout, or just the least recently used one at capacity.
      const limit = this._shadowed === shadowed ? MAX_GI_LIGHTING_PROGRAMS : 1
      if (this._shadowed === shadowed) cache.delete(count)
      while (cache.size >= limit) {
        const oldest = cache.keys().next().value
        const retired = cache.get(oldest)
        cache.delete(oldest)
        if (retired.program && this._backend.programs.get(retired.id) === retired.program) {
          this._backend.programs.delete(retired.id)
          this._backend.releaseProgram?.(retired.program)
        }
      }
      cache.set(count, { id, program: this._backend.programs?.get?.(id) })
      this._shadowed = shadowed
      this.id = id
    })
    return true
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
    for (const { id, program } of this._variants.values()) {
      const live = this._backend.programs?.get?.(id)
      if (!live || program === live) releaseProgram(id)
    }
    this._variants.clear()
  }
}
