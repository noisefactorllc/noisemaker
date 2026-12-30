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

const MAP_CLEAR = Map.prototype.clear
const MAP_VALUES = Map.prototype.values
const SET_VALUES = Set.prototype.values
const MAP_HAS = Map.prototype.has
const MAP_GET = Map.prototype.get
const MAP_SET = Map.prototype.set
const SET_HAS = Set.prototype.has
const SET_ADD = Set.prototype.add
const WEAK_SET_HAS = WeakSet.prototype.has
const WEAK_SET_ADD = WeakSet.prototype.add
const WEAK_SET_DELETE = WeakSet.prototype.delete

function stringSet(names) {
  const set = new Set()
  for (let i = 0, count = names.length; i < count; i++) {
    if (Object.hasOwn(names, i)) SET_ADD.call(set, names[i])
  }
  return set
}

/** What every program can read about the picture. Compared for each surface, read or not. */
const PICTURE = Object.freeze(['resolution', 'fullResolution', 'tileOffset', 'renderScale'])
/** What follows from those. */
const FROM_PICTURE = stringSet(PICTURE)
SET_ADD.call(FROM_PICTURE, 'aspect')
SET_ADD.call(FROM_PICTURE, 'aspectRatio')
SET_ADD.call(FROM_PICTURE, 'aspectInv')
SET_ADD.call(FROM_PICTURE, 'invFullResolution')

/**
 * The fields of a pass that draws one full picture from its inputs. With a value in any other
 * field, such as blend or repeat, it may do something else.
 */
const PLAIN_FIELDS = stringSet([
  'id', 'name', 'type', 'program', 'entryPoint', 'inputs', 'outputs', 'uniforms', 'uniformSpecs', 'uniformAliases',
  'samplerTypes', 'drawBuffers', 'clear', 'effectKey', 'effectFunc', 'effectNamespace', 'nodeId', 'stateId', 'stepIndex'
])

/** The names of what a GLSL program takes in, or null when they cannot be read. */
function namesInGLSL(source) {
  if (/\buniform\s+\w+\s*\{/.test(source)) return null
  const names = []
  const re = /\buniform\s+([^;{]+);/g
  let match
  while ((match = re.exec(source)) !== null) {
    const parts = match[1].split(',')
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]
      const name = i === 0 ? /(\w+)\s*(?:\[[^\]]*\])?\s*$/.exec(part) : /^\s*(\w+)/.exec(part)
      appendOwnArrayItem(names, name ? name[1] : undefined)
    }
  }
  return names
}

const MAX_SAFE_ARRAY_LENGTH = 0xffffffff
const MAX_PROTO_DEPTH = 64
const TYPED_ARRAY_PROTO = Object.getPrototypeOf(Uint8Array.prototype)
const TYPED_ARRAY_TO_STRING_TAG = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, Symbol.toStringTag)?.get
const TYPED_ARRAY_LENGTH = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'length')?.get
const TYPED_ARRAY_AT = TYPED_ARRAY_PROTO.at

function isObjectPrototype(proto) {
  return proto !== null &&
    Object.getPrototypeOf(proto) === null &&
    Object.hasOwn(proto, 'constructor') &&
    Object.hasOwn(proto, 'hasOwnProperty') &&
    Object.hasOwn(proto, 'isPrototypeOf') &&
    Object.hasOwn(proto, 'toString')
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value)
}

function ownProp(obj, key) {
  return isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function safeArrayLength(array) {
  if (!Array.isArray(array)) return -1
  const len = array.length
  return Number.isSafeInteger(len) && len >= 0 && len <= MAX_SAFE_ARRAY_LENGTH ? len : -1
}

function appendOwnArrayItem(target, value) {
  Object.defineProperty(target, target.length, {
    __proto__: null,
    value,
    enumerable: true,
    writable: true,
    configurable: true
  })
}

function readObjectProperty(obj, key) {
  if (obj === null || (typeof obj !== 'object' && typeof obj !== 'function') || Array.isArray(obj) || ArrayBuffer.isView(obj)) {
    return undefined
  }
  let current = obj
  const seen = new Set()
  for (let depth = 0; current !== null && depth < MAX_PROTO_DEPTH; depth++) {
    if (SET_HAS.call(seen, current) || isObjectPrototype(current)) return undefined
    SET_ADD.call(seen, current)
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
    const len = safeArrayLength(vec)
    return len >= 0 && index >= 0 && index < len && Object.hasOwn(vec, index) ? vec[index] : undefined
  }
  const len = readTypedArrayLength(vec)
  if (len < 0 || index < 0 || index >= len) return undefined
  try {
    return TYPED_ARRAY_AT.call(vec, index)
  } catch {
    return undefined
  }
}

function readWGSLUniformLayoutNames(layout) {
  if (!layout) return { hasLayout: false, names: null }
  if (Array.isArray(layout)) {
    const count = safeArrayLength(layout)
    if (count < 0) return { hasLayout: true, names: null }
    if (count === 0) return { hasLayout: false, names: null }
    const names = []
    for (let i = 0; i < count; i++) {
      if (!Object.hasOwn(layout, i)) return { hasLayout: true, names: null }
      const field = ownProp(layout[i], 'name')
      if (typeof field !== 'string' || !field) return { hasLayout: true, names: null }
      appendOwnArrayItem(names, field)
    }
    return { hasLayout: true, names }
  }
  if (ArrayBuffer.isView(layout)) {
    return { hasLayout: true, names: null }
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
    const count = safeArrayLength(entries)
    if (count < 0) return { hasLayout: true, names: null }
    const names = []
    for (let i = 0; i < count; i++) {
      if (!Object.hasOwn(entries, i)) return { hasLayout: true, names: null }
      const field = ownProp(entries[i], 'name')
      if (typeof field !== 'string' || !field) return { hasLayout: true, names: null }
      appendOwnArrayItem(names, field)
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
  const varRe = /\bvar\s*(<\s*uniform\s*>)?\s*(\w+)\s*:\s*([\w<>,\s]+?)\s*;/g
  let varMatch
  while ((varMatch = varRe.exec(source)) !== null) {
    const uniform = varMatch[1]
    const name = varMatch[2]
    const type = varMatch[3]
    if (!uniform) {
      if (type.startsWith('texture_')) appendOwnArrayItem(names, name)
      else if (!type.startsWith('sampler')) continue
    } else {
      const struct = new RegExp(`\\bstruct\\s+${type}\\s*\\{([^}]*)\\}`).exec(source)
      if (!struct) appendOwnArrayItem(names, name)
      else {
        if (!parsedLayout) parsedLayout = readWGSLUniformLayoutNames(layout)
        if (parsedLayout.hasLayout) {
          if (!parsedLayout.names) return null
          for (let i = 0; i < parsedLayout.names.length; i++) {
            appendOwnArrayItem(names, parsedLayout.names[i])
          }
        } else {
          const fieldRe = /(\w+)\s*:/g
          let fieldMatch
          while ((fieldMatch = fieldRe.exec(struct[1])) !== null) {
            appendOwnArrayItem(names, fieldMatch[1])
          }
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
  const glslList = namesInGLSL(fragment)
  const wgslList = namesInWGSL(shader, ownProp(program, 'uniformLayout'))
  for (let l = 0; l < 2; l++) {
    const list = l === 0 ? glslList : wgslList
    if (!list) return null
    for (let i = 0; i < list.length; i++) {
      const name = list[i]
      if (name === undefined) return null
      if (!name.startsWith('_pad')) SET_ADD.call(names, name)
    }
  }
  return names
}

/** Puts a plain value on a list. Returns false for one that can change by itself, such as an oscillator. */
function putPlain(list, value, seen = new WeakSet()) {
  if (Number.isFinite(value) || typeof value === 'boolean' || typeof value === 'string') {
    appendOwnArrayItem(list, value)
    return true
  }
  if (Array.isArray(value)) {
    if (WEAK_SET_HAS.call(seen, value)) return false
    const length = safeArrayLength(value)
    if (length < 0) return false
    WEAK_SET_ADD.call(seen, value)
    appendOwnArrayItem(list, length)
    try {
      for (let i = 0; i < length; i++) {
        if (!Object.hasOwn(value, i) || !putPlain(list, value[i], seen)) return false
      }
      return true
    } finally {
      WEAK_SET_DELETE.call(seen, value)
    }
  }
  const length = readTypedArrayLength(value)
  if (length < 0) return false
  appendOwnArrayItem(list, length)
  for (let i = 0; i < length; i++) {
    let item
    try {
      item = TYPED_ARRAY_AT.call(value, i)
    } catch {
      return false
    }
    if (!putPlain(list, item, seen)) return false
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
    return readObjectProperty(this._pipeline, 'frameIndex')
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
    const passCount = safeArrayLength(graphPasses)
    if (passCount < 0 || readObjectProperty(pipeline, 'hasSimulation')) return 0
    if (graph !== this._graph) {
      this._graph = graph
      MAP_CLEAR.call(this._found)
    }
    let found = MAP_GET.call(this._found, name)
    if (!found || this._replaced(found.programs)) {
      const sceneStart = readObjectProperty(pipeline, 'sceneStartIndex')
      const end = typeof sceneStart === 'function' ? (sceneStart.call(pipeline) ?? 0) : 0
      const graphPrograms = ownProp(graph, 'programs')
      const graphTextures = readObjectProperty(graph, 'textures')
      const graphTexturesGet = readObjectProperty(graphTextures, 'get')
      const textureLookup = typeof graphTexturesGet === 'function'
        ? id => graphTexturesGet.call(graphTextures, id)
        : null
      const passEntries = []
      for (let i = 0; i < passCount; i++) {
        if (!Object.hasOwn(graphPasses, i)) continue
        const pass = graphPasses[i]
        const outputs = ownProp(pass, 'outputs')
        let outputValues = null
        if (isRecord(outputs)) {
          const outKeys = Object.keys(outputs)
          outputValues = []
          for (let k = 0; k < outKeys.length; k++) {
            appendOwnArrayItem(outputValues, outputs[outKeys[k]])
          }
        }
        appendOwnArrayItem(passEntries, {
          pass,
          index: i,
          outputValues
        })
      }
      const passes = this._makers(`global_${name}`, end, new Map(), passEntries, graphPrograms, textureLookup)
      const programs = []
      if (passes) {
        for (const item of MAP_VALUES.call(passes)) {
          appendOwnArrayItem(programs, item)
        }
      }
      found = {
        programs,
        still: passes !== null,
        values: [],
        version: 0
      }
      MAP_SET.call(this._found, name, found)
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
      const copied = []
      for (let i = 0; i < now.length; i++) appendOwnArrayItem(copied, now[i])
      found.values = copied
      found.version = ++versions
    }
    return found.version
  }

  /** Whether one of the passes has another program or other textures than when it was found. */
  _replaced(programs) {
    const graphPrograms = ownProp(this._graph, 'programs')
    for (let i = 0; i < programs.length; i++) {
      const { pass, program, inputs } = programs[i]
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
    appendOwnArrayItem(now, width)
    appendOwnArrayItem(now, height)
    for (let i = 0; i < PICTURE.length; i++) {
      if (!putPlain(now, readObjectProperty(globalUniforms, PICTURE[i]))) return false
    }
    for (let i = 0; i < programs.length; i++) {
      const { pass } = programs[i]
      const uniforms = ownProp(pass, 'uniforms')
      const keys = isRecord(uniforms) ? Object.getOwnPropertyNames(uniforms) : []
      appendOwnArrayItem(now, keys.length)
      for (let k = 0; k < keys.length; k++) {
        const key = keys[k]
        appendOwnArrayItem(now, key)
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
      const outVals = entry.outputValues
      if (outVals) {
        let matched = false
        for (let j = 0; j < outVals.length; j++) {
          if (outVals[j] === texture) {
            matched = true
            break
          }
        }
        if (matched) {
          appendOwnArrayItem(makers, { pass: entry.pass, index: entry.index })
        }
      }
    }
    if (makers.length !== 1) return null
    const { pass, index } = makers[0]
    if (index >= end || (ownProp(pass, 'type') ?? 'render') !== 'render') return null
    const passKeys = Object.keys(pass)
    for (let i = 0; i < passKeys.length; i++) {
      const field = passKeys[i]
      if (SET_HAS.call(PLAIN_FIELDS, field)) continue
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
    for (const name of SET_VALUES.call(reads)) {
      if (!Object.hasOwn(inputsRecord, name) && !Object.hasOwn(uniformsRecord, name) && !SET_HAS.call(FROM_PICTURE, name)) return null
    }
    const inputKeys = Object.keys(inputsRecord)
    for (let i = 0; i < inputKeys.length; i++) {
      const input = inputsRecord[inputKeys[i]]
      // The smaller copies of a texture are made at the end of a frame, for the next one.
      const texInfo = textureLookup ? textureLookup(input) : undefined
      if (readObjectProperty(texInfo, 'mipmaps') || !this._makers(input, index, found, passEntries, graphPrograms, textureLookup)) return null
    }
    if (!MAP_HAS.call(found, pass)) MAP_SET.call(found, pass, { pass, program: programObj, inputs: passInputs })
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
    let held
    if (Object.hasOwn(this._columns, column)) {
      held = this._columns[column]
    } else {
      held = { takes: 0 }
      Object.defineProperty(this._columns, column, {
        __proto__: null,
        value: held,
        enumerable: true,
        writable: true,
        configurable: true
      })
    }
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
