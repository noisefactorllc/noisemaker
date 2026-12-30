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

const TYPED_ARRAY_PROTO = Object.getPrototypeOf(Uint8Array.prototype)
const TYPED_ARRAY_TO_STRING_TAG = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, Symbol.toStringTag)?.get
const TYPED_ARRAY_LENGTH = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'length')?.get
const TYPED_ARRAY_AT = TYPED_ARRAY_PROTO.at

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
  return isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function readObjectProperty(obj, key) {
  if (obj === null || (typeof obj !== 'object' && typeof obj !== 'function')) return undefined
  let current = obj
  while (current !== null && current !== Object.prototype) {
    if (Object.hasOwn(current, key)) return obj[key]
    current = Object.getPrototypeOf(current)
  }
  return undefined
}

function readTypedArrayLength(value) {
  if (!ArrayBuffer.isView(value) || typeof TYPED_ARRAY_TO_STRING_TAG !== 'function' || typeof TYPED_ARRAY_LENGTH !== 'function') {
    return -1
  }
  let tag
  try {
    tag = TYPED_ARRAY_TO_STRING_TAG.call(value)
  } catch {
    return -1
  }
  if (!tag || tag === 'BigInt64Array' || tag === 'BigUint64Array') return -1
  try {
    // Reject detached or shrunk-RAB views without reading user-defined .length getters.
    TYPED_ARRAY_AT.call(value, 0)
    return TYPED_ARRAY_LENGTH.call(value)
  } catch {
    return -1
  }
}

function component(vec, index) {
  if (Array.isArray(vec)) {
    return Object.hasOwn(vec, index) ? vec[index] : undefined
  }
  const len = readTypedArrayLength(vec)
  if (len < 0 || index < 0 || index >= len) return undefined
  return Object.hasOwn(vec, index) ? vec[index] : undefined
}

function readWGSLUniformLayoutNames(layout) {
  if (!layout) return { hasLayout: false, names: null }
  if (Array.isArray(layout)) {
    const count = layout.length
    if (count === 0) return { hasLayout: false, names: null }
    const names = []
    for (let i = 0; i < count; i++) {
      if (!Object.hasOwn(layout, i)) return { hasLayout: true, names: null }
      const field = ownProp(layout[i], 'name')
      if (typeof field !== 'string' || !field) return { hasLayout: true, names: null }
      names.push(field)
    }
    return { hasLayout: true, names }
  }
  if (typeof layout !== 'object') {
    return Object.keys(layout).length > 0 ? { hasLayout: true, names: null } : { hasLayout: false, names: null }
  }
  const keys = Object.keys(layout)
  if (keys.length === 0) return { hasLayout: false, names: null }
  const layoutType = Object.hasOwn(layout, 'type') ? layout.type : undefined
  if (layoutType === 'byte') {
    const entries = Object.hasOwn(layout, 'layout') ? layout.layout : undefined
    if (!Array.isArray(entries)) return { hasLayout: true, names: null }
    const count = entries.length
    const names = []
    for (let i = 0; i < count; i++) {
      if (!Object.hasOwn(entries, i)) return { hasLayout: true, names: null }
      const field = ownProp(entries[i], 'name')
      if (typeof field !== 'string' || !field) return { hasLayout: true, names: null }
      names.push(field)
    }
    return { hasLayout: true, names }
  }
  return { hasLayout: true, names: keys }
}

/** The same of a WGSL program. The values of a struct count one by one. */
function namesInWGSL(source, layout) {
  if (/\bvar\s*<\s*storage/.test(source)) return null
  const names = []
  let parsedLayout = null
  for (const [, uniform, name, type] of source.matchAll(/\bvar\s*(<\s*uniform\s*>)?\s*(\w+)\s*:\s*([\w<>,\s]+?)\s*;/g)) {
    if (!uniform) {
      if (type.startsWith('texture_')) names.push(name)
      else if (!type.startsWith('sampler')) continue
    } else {
      const struct = new RegExp(`\\bstruct\\s+${type}\\s*\\{([^}]*)\\}`).exec(source)
      if (!struct) names.push(name)
      else {
        if (!parsedLayout) parsedLayout = readWGSLUniformLayoutNames(layout)
        if (parsedLayout.hasLayout) {
          if (!parsedLayout.names) return null
          names.push(...parsedLayout.names)
        } else {
          for (const [, field] of struct[1].matchAll(/(\w+)\s*:/g)) names.push(field)
        }
      }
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
function putPlain(list, value, seen = new WeakSet()) {
  if (Number.isFinite(value) || typeof value === 'boolean' || typeof value === 'string') {
    list.push(value)
    return true
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) return false
    const length = value.length
    seen.add(value)
    list.push(length)
    try {
      for (let i = 0; i < length; i++) {
        if (!Object.hasOwn(value, i) || !putPlain(list, value[i], seen)) return false
      }
      return true
    } finally {
      seen.delete(value)
    }
  }
  const length = readTypedArrayLength(value)
  if (length < 0) return false
  list.push(length)
  for (let i = 0; i < length; i++) {
    if (!Object.hasOwn(value, i) || !putPlain(list, value[i], seen)) return false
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
    const pipeline = this._pipeline
    const graph = readObjectProperty(pipeline, 'graph')
    const graphPasses = readObjectProperty(graph, 'passes')
    if (!Array.isArray(graphPasses) || readObjectProperty(pipeline, 'hasSimulation')) return 0
    if (graph !== this._graph) {
      this._graph = graph
      this._found.clear()
    }
    let found = this._found.get(name)
    if (!found || this._replaced(found.programs)) {
      const sceneStart = readObjectProperty(pipeline, 'sceneStartIndex')
      const end = typeof sceneStart === 'function' ? (sceneStart.call(pipeline) ?? 0) : 0
      const graphPrograms = ownProp(graph, 'programs')
      const graphTextures = readObjectProperty(graph, 'textures')
      const graphTexturesGet = readObjectProperty(graphTextures, 'get')
      const textureLookup = typeof graphTexturesGet === 'function'
        ? id => graphTexturesGet.call(graphTextures, id)
        : null
      const passCount = graphPasses.length
      const passEntries = []
      for (let i = 0; i < passCount; i++) {
        if (!Object.hasOwn(graphPasses, i)) continue
        const pass = graphPasses[i]
        const outputs = ownProp(pass, 'outputs')
        passEntries.push({
          pass,
          index: i,
          outputValues: isRecord(outputs) ? Object.values(outputs) : null
        })
      }
      const passes = this._makers(`global_${name}`, end, new Map(), passEntries, graphPrograms, textureLookup)
      found = {
        programs: passes ? [...passes.values()] : [],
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
    const graphPrograms = ownProp(this._graph, 'programs')
    for (const { pass, program, inputs } of programs) {
      const programName = ownProp(pass, 'program')
      const currentProgram = typeof programName === 'string' && isRecord(graphPrograms) && Object.hasOwn(graphPrograms, programName)
        ? graphPrograms[programName]
        : undefined
      if (currentProgram !== program || ownProp(pass, 'inputs') !== inputs) return true
    }
    return false
  }

  /** The values that the passes have in this frame. Returns whether all of them are plain. */
  _read(programs) {
    const now = this._now
    now.length = 0
    const pipeline = this._pipeline
    const globalUniforms = readObjectProperty(pipeline, 'globalUniforms')
    const width = readObjectProperty(pipeline, 'width')
    const height = readObjectProperty(pipeline, 'height')
    now.push(width, height)
    for (const name of PICTURE) if (!putPlain(now, readObjectProperty(globalUniforms, name))) return false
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
  _makers(texture, end, found, passEntries, graphPrograms, textureLookup) {
    const makers = []
    for (let i = 0; i < passEntries.length; i++) {
      const entry = passEntries[i]
      if (entry.outputValues && entry.outputValues.includes(texture)) {
        makers.push([entry.pass, entry.index])
      }
    }
    if (makers.length !== 1) return null
    const [[pass, index]] = makers
    if (index >= end || (ownProp(pass, 'type') ?? 'render') !== 'render') return null
    for (const field of Object.keys(pass)) {
      if (PLAIN_FIELDS.has(field)) continue
      if (!Object.prototype.propertyIsEnumerable.call(pass, field)) continue
      const value = pass[field]
      if (value !== undefined && value !== null && value !== false) return null
    }
    const programName = ownProp(pass, 'program')
    const programObj = typeof programName === 'string' && isRecord(graphPrograms) && Object.hasOwn(graphPrograms, programName)
      ? graphPrograms[programName]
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
      const texInfo = textureLookup ? textureLookup(input) : undefined
      if (readObjectProperty(texInfo, 'mipmaps') || !this._makers(input, index, found, passEntries, graphPrograms, textureLookup)) return null
    }
    if (!found.has(pass)) found.set(pass, { pass, program: programObj, inputs: passInputs })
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
    const frameGlobals = readObjectProperty(frameState, 'globalUniforms')
    const extended = readObjectProperty(frameGlobals, 'u_extendedColor') ?? 0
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
