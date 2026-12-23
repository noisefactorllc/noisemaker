// shaders/src/rendering/own-programs.js

/**
 * The programs that one part of the scene renderer compiles for itself, each with the version
 * of its source.
 *
 * A program graph can compile while a scene runs. When it is refused, the backend gets back the
 * programs from before: one that was compiled since is gone, or an older version is back under its
 * name. So a program counts only while the backend still holds the very one that was compiled here.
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
    // The backend can have taken it back by the time that this goes on.
    this._compiled.set(id, { version, program: await this._backend.compileProgram(id, spec) })
  }

  /** @param {(id: string) => void} releaseProgram */
  release(releaseProgram) {
    for (const id of this._compiled.keys()) releaseProgram(id)
    this._compiled.clear()
  }
}
