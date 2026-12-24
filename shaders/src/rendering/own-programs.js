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
