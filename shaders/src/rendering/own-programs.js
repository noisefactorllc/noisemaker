// shaders/src/rendering/own-programs.js

/**
 * The programs that one part of the scene renderer compiles for itself, each with the version
 * of its source.
 *
 * The backend holds programs by name. A program counts only while the backend still holds the very
 * one that was compiled here.
 */
export class OwnPrograms {
  constructor(backend) {
    this._backend = backend
    this._compiled = new Map()
  }

  has(id, version = 0) {
    const compiled = this._compiled.get(id)
    return compiled !== undefined && compiled.version === version &&
      compiled.program !== undefined && compiled.program === this._backend.programs?.get(id)
  }

  async compile(id, spec, version = 0) {
    this._compiled.set(id, { version, program: await this._backend.compileProgram(id, spec) })
  }

  /** @param {(id: string) => void} releaseProgram */
  release(releaseProgram) {
    for (const id of this._compiled.keys()) releaseProgram(id)
    this._compiled.clear()
  }
}
