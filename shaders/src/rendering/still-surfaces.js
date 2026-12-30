/**
 * Which surfaces of a program show the same as in an earlier frame.
 *
 * gi() takes the mean colour of each texture that lights the scene, and most textures never
 * change. With this it takes a mean again only when the texture may have changed. The passes that
 * draw the texture still run in every frame, so a mistake here could only make the colour of
 * bounced light late, never freeze a picture. In doubt a surface counts as changed.
 *
 * With a simulation in the program some passes run with its steps and not with the frames. A
 * new value can then wait for its pass, so there every surface may change.
 *
 * A pass is still when nothing that its program reads can change by itself: its own plain values,
 * the size of the picture and its tile, and textures that other still passes drew before it in
 * the same frame. The values are compared in every frame.
 */

import { stripShaderComments } from '../runtime/preflight.js'
import { isVectorLike } from '../scene/node.js'

/** What every program can read about the picture. Compared for each surface, read or not. */
const PICTURE = Object.freeze(['resolution', 'fullResolution', 'tileOffset', 'renderScale'])
/** What follows from those. */
const FROM_PICTURE = new Set([...PICTURE, 'aspect', 'aspectRatio', 'aspectInv', 'invFullResolution'])

/**
 * The fields of a pass that draws one full picture from its inputs. With a value in any other
 * field, such as blend or repeat, it may do something else.
 */
const PLAIN_FIELDS = new Set([
  'id', 'name', 'type', 'program', 'entryPoint', 'inputs', 'outputs', 'uniforms', 'uniformSpecs', 'uniformAliases',
  'samplerTypes', 'drawBuffers', 'clear', 'effectKey', 'effectFunc', 'effectNamespace', 'nodeId', 'stateId', 'stepIndex'
])

/** The names of what a GLSL program takes in, or null when they cannot be read. */
function namesInGLSL(source) {
  if (/\buniform\s+\w+\s*\{/.test(source)) return null
  const names = []
  for (const [, list] of source.matchAll(/\buniform\s+([^;{]+);/g)) {
    list.split(',').forEach((part, i) => {
      const name = i === 0 ? /(\w+)\s*(?:\[[^\]]*\])?\s*$/.exec(part) : /^\s*(\w+)/.exec(part)
      names.push(name?.[1])
    })
  }
  return names
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
  return isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function component(vec, index) {
  return isVectorLike(vec) && Object.hasOwn(vec, index) ? vec[index] : undefined
}

/** The same of a WGSL program. The values of a struct count one by one. */
function namesInWGSL(source, layout) {
  if (/\bvar\s*<\s*storage/.test(source)) return null
  const names = []
  for (const [, uniform, name, type] of source.matchAll(/\bvar\s*(<\s*uniform\s*>)?\s*(\w+)\s*:\s*([\w<>,\s]+?)\s*;/g)) {
    if (!uniform) {
      if (type.startsWith('texture_')) names.push(name)
      else if (!type.startsWith('sampler')) continue
    } else {
      const struct = new RegExp(`\\bstruct\\s+${type}\\s*\\{([^}]*)\\}`).exec(source)
      if (!struct) names.push(name)
      else if (layout && (Array.isArray(layout) ? layout.length > 0 : Object.keys(layout).length > 0)) {
        if (typeof layout !== 'object') return null
        const entries = !Array.isArray(layout) && Object.hasOwn(layout, 'type') && layout.type === 'byte'
          ? (Object.hasOwn(layout, 'layout') ? layout.layout : undefined)
          : layout
        if (Array.isArray(entries)) {
          for (let i = 0; i < entries.length; i++) {
            if (!Object.hasOwn(entries, i)) return null
            const entry = entries[i]
            const field = ownProp(entry, 'name')
            if (typeof field !== 'string' || !field) return null
            names.push(field)
          }
        } else if (entries === layout) names.push(...Object.keys(layout))
        else return null
      } else for (const [, field] of struct[1].matchAll(/(\w+)\s*:/g)) names.push(field)
    }
  }
  return names
}

/**
 * What a program reads in either language, or null when that is not certain.
 *
 * A vertex stage of its own can leave a part of the picture out, and so does `discard`. There the
 * picture shows what was in the texture before. Nobody sets a field that only pads.
 */
export function programReads(program) {
  if (!isRecord(program)) return null
  const glsl = ownProp(program, 'glsl') ?? ownProp(program, 'fragment')
  const wgsl = ownProp(program, 'wgsl')
  if (typeof glsl !== 'string' && typeof wgsl !== 'string') return null
  if (ownProp(program, 'vertex') !== undefined || ownProp(program, 'vertexWGSL') !== undefined || ownProp(program, 'vertexWgsl') !== undefined) return null
  const fragment = typeof glsl === 'string' ? stripShaderComments(glsl, false) : ''
  const shader = typeof wgsl === 'string' ? stripShaderComments(wgsl) : ''
  if (/\bdiscard\b/.test(fragment) || /\bdiscard\b/.test(shader)) return null
  const names = new Set()
  for (const list of [namesInGLSL(fragment), namesInWGSL(shader, ownProp(program, 'uniformLayout'))]) {
    if (!list || list.includes(undefined)) return null
    for (const name of list) if (!name.startsWith('_pad')) names.add(name)
  }
  return names
}

/** Puts a plain value on a list. Returns false for one that can change by itself, such as an oscillator. */
function putPlain(list, value) {
  if (Number.isFinite(value) || typeof value === 'boolean' || typeof value === 'string') {
    list.push(value)
    return true
  }
  if (!isVectorLike(value)) return false
  const length = value.length
  list.push(length)
  for (let i = 0; i < length; i++) {
    if (!Object.hasOwn(value, i) || !putPlain(list, value[i])) return false
  }
  return true
}

let versions = 0

export class StillSurfaces {
  /** @param {object|null} pipeline - The pipeline that draws the surfaces */
  constructor(pipeline) {
    this._pipeline = pipeline
    this._graph = null
    this._found = new Map()
    this._now = []
  }

  /** The number of the pipeline's frame. */
  get frame() {
    return this._pipeline?.frameIndex
  }

  /**
   * A number that stays only as long as a surface cannot have changed.
   *
   * One that may change because of the way it is drawn is not looked at again until the graph is
   * another one. That can cost a gain, never a right color.
   * @param {string} name - `o0` to `o7`
   * @returns {number} 0 for a surface that may change in every frame
   */
  version(name) {
    const graph = this._pipeline?.graph
    if (!Array.isArray(graph?.passes) || this._pipeline.hasSimulation) return 0
    if (graph !== this._graph) {
      this._graph = graph
      this._found.clear()
    }
    let found = this._found.get(name)
    if (!found || this._replaced(found.programs)) {
      const passes = this._makers(`global_${name}`, this._pipeline.sceneStartIndex?.() ?? 0, new Set())
      found = {
        programs: [...passes ?? []].map(pass => ({ pass, program: graph.programs[pass.program], inputs: pass.inputs })),
        still: passes !== null,
        values: [],
        version: 0
      }
      this._found.set(name, found)
    }
    if (!found.still || !this._read(found.programs)) {
      found.values.length = found.version = 0
      return 0
    }
    const { _now: now } = this
    const { values } = found
    let same = now.length === values.length
    for (let i = 0; same && i < now.length; i++) same = Object.is(now[i], values[i])
    if (!same) {
      found.values = now.slice()
      found.version = ++versions
    }
    return found.version
  }

  /** Whether one of the passes has another program or other textures than when it was found. */
  _replaced(programs) {
    for (const { pass, program, inputs } of programs) if (this._graph.programs[pass.program] !== program || pass.inputs !== inputs) return true
    return false
  }

  /** The values that the passes have in this frame. Returns whether all of them are plain. */
  _read(programs) {
    const now = this._now
    now.length = 0
    const { globalUniforms, width, height } = this._pipeline
    now.push(width, height)
    for (const name of PICTURE) if (!putPlain(now, globalUniforms?.[name])) return false
    for (const { pass } of programs) {
      const uniforms = ownProp(pass, 'uniforms')
      const keys = isRecord(uniforms) ? Object.getOwnPropertyNames(uniforms) : []
      now.push(keys.length)
      for (const key of keys) {
        now.push(key)
        if (!putPlain(now, ownProp(uniforms, key))) return false
      }
    }
    return true
  }

  /** The passes that make a texture before pass number `end`, or null when it is not certain that they are still. */
  _makers(texture, end, found) {
    const { passes } = this._graph
    if (!Array.isArray(passes)) return null
    const makers = []
    for (let i = 0; i < passes.length; i++) {
      if (!Object.hasOwn(passes, i)) continue
      const pass = passes[i]
      const outputs = ownProp(pass, 'outputs')
      if (isRecord(outputs) && Object.values(outputs).includes(texture)) {
        makers.push([pass, i])
      }
    }
    if (makers.length !== 1) return null
    const [[pass, index]] = makers
    if (index >= end || (ownProp(pass, 'type') ?? 'render') !== 'render') return null
    if (Object.keys(pass).some(field => !PLAIN_FIELDS.has(field) && pass[field] !== undefined && pass[field] !== null && pass[field] !== false)) return null
    const programs = ownProp(this._graph, 'programs')
    const programName = ownProp(pass, 'program')
    const programObj = typeof programName === 'string' && isRecord(programs) && Object.hasOwn(programs, programName)
      ? programs[programName]
      : undefined
    const reads = programReads(programObj)
    if (!reads) return null
    const passInputs = ownProp(pass, 'inputs')
    const passUniforms = ownProp(pass, 'uniforms')
    const inputsRecord = isRecord(passInputs) ? passInputs : {}
    const uniformsRecord = isRecord(passUniforms) ? passUniforms : {}
    for (const name of reads) {
      if (!Object.hasOwn(inputsRecord, name) && !Object.hasOwn(uniformsRecord, name) && !FROM_PICTURE.has(name)) return null
    }
    for (const input of Object.values(inputsRecord)) {
      // The smaller copies of a texture are made at the end of a frame, for the next one.
      if (this._graph.textures?.get?.(input)?.mipmaps || !this._makers(input, index, found)) return null
    }
    found.add(pass)
    return found
  }
}

/**
 * In so many frames of the pipeline a mean is taken before it is kept. A frame can depend on the
 * one before it in a way that no value shows, and then the first one is not yet right.
 */
const TAKES = 3

/** What the columns of a table of mean colours hold. */
export class KeptMeans {
  /** @param {StillSurfaces|null} still */
  constructor(still) {
    this._still = still
    this._columns = []
  }

  /** The table is new, or a frame that wrote to it has failed. */
  forget() {
    this._columns.length = 0
  }

  /**
   * Whether the mean of a column has to be taken now. Notes that the column then holds it.
   * @param {number} column
   * @param {string} surface - `o0` to `o7`
   * @param {number[]} uvScale
   * @param {number[]} uvOffset
   * @param {object} frameState - The means depend on its color encoding
   */
  due(column, surface, uvScale, uvOffset, frameState) {
    if (!Number.isSafeInteger(column) || column < 0) return true
    const width = component(uvScale, 0), height = component(uvScale, 1)
    const left = component(uvOffset, 0), bottom = component(uvOffset, 1)
    if (!Number.isFinite(width) || !Number.isFinite(height) || !Number.isFinite(left) || !Number.isFinite(bottom)) {
      delete this._columns[column]
      return true
    }
    const version = this._still?.version(surface) ?? 0
    const frame = this._still?.frame
    const extended = frameState?.globalUniforms?.u_extendedColor ?? 0
    const held = Object.hasOwn(this._columns, column) ? this._columns[column] : (this._columns[column] = { takes: 0 })
    if (version === 0 || held.version !== version || held.extended !== extended ||
      held.width !== width || held.height !== height || held.left !== left || held.bottom !== bottom) {
      // Copies, because a signal writes into the same list in every frame.
      held.version = version
      held.extended = extended
      held.width = width
      held.height = height
      held.left = left
      held.bottom = bottom
      held.takes = 0
    }
    if (held.takes >= TAKES) return false
    if (held.takes === 0 || frame !== held.frame) {
      held.frame = frame
      held.takes++
    }
    return true
  }
}
