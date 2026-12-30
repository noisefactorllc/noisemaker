import { mat4, numericViewLength, quat } from './linalg.js'
import { isFloat32View } from './math.js'
import { bindScatterSources, collectBindings, evaluateBindings, sampleScatter } from './bindings.js'
import { expandEcho } from './echo.js'
import { SCATTER_LAYOUTS } from './scatter.js'
import { GiNode } from './gi.js'
import { isVectorLike, SceneNode, vectorLength } from './node.js'
import { sceneAncestry } from './hierarchy.js'
import { bindSignal, evaluateSignal, hasBinderSignal, isSceneSignal } from './signals.js'
import { createMeshGeometry } from '../geometry/primitives.js'
import {
  MAX_INSTANCED_BATCH_KEYS, SceneInstancingError,
  composeWorldMatrix, determinant3x3, surfaceBindingKey, validateInstanceTransform, validateSceneInstancingBudget
} from '../rendering/mesh-instancing.js'

const MAP_CLEAR = Map.prototype.clear
const MAP_ENTRIES = Map.prototype.entries
const MAP_GET = Map.prototype.get
const MAP_HAS = Map.prototype.has
const MAP_KEYS = Map.prototype.keys
const MAP_SET = Map.prototype.set
const MAP_SIZE = Object.getOwnPropertyDescriptor(Map.prototype, 'size').get
const SET_ADD = Set.prototype.add
const SET_CLEAR = Set.prototype.clear
const SET_DELETE = Set.prototype.delete
const SET_SIZE = Object.getOwnPropertyDescriptor(Set.prototype, 'size').get
const SET_VALUES = Set.prototype.values

export const REPLICATE_VECTORS = Object.freeze(['origin', 'translation', 'rotation', 'orientation', 'scale'])
export const REPLICATE_MODES = Object.freeze(['lerp', 'step'])

const expIn = t => (2 ** (10 * t) - 1) / 1023
export const REPLICATE_CURVES = Object.freeze({
  linear: t => t,
  quadIn: t => t * t,
  quadOut: t => t * (2 - t),
  quadInOut: t => t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) ** 2,
  cubicInOut: t => t < 0.5 ? 4 * t ** 3 : 1 - 4 * (1 - t) ** 3,
  expIn,
  expOut: t => 1 - expIn(1 - t),
  sineInOut: t => (1 - Math.cos(Math.PI * t)) / 2
})

const ZERO = [0, 0, 0]
const ONE = [1, 1, 1]
const UV_ONE = [1, 1]
const UV_ZERO = [0, 0]

function isPlainRecord(value) {
  return value != null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
  return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function defineOwnProperty(target, key, value) {
  Object.defineProperty(target, key, {
    __proto__: null,
    value, writable: true, enumerable: true, configurable: true
  })
}

function appendOwnArrayItem(list, item) {
  defineOwnProperty(list, list.length, item)
}

function* ownItems(list) {
  for (let i = 0, end = list.length; i < end; i++) {
    if (Object.hasOwn(list, i)) yield list[i]
  }
}

function mapOwn(list, project, start = 0, end = list.length) {
  const result = []
  for (let i = start; i < end; i++) {
    const item = Object.hasOwn(list, i) ? list[i] : undefined
    appendOwnArrayItem(result, project ? project(item) : item)
  }
  return result
}

function someOwn(list, predicate) {
  for (const item of ownItems(list)) if (predicate(item)) return true
  return false
}

// Ancestry visits descendants first. Reverse the dense private lists once.
function rootFirst(list) {
  for (let i = 0, j = list.length - 1; i < j; i++, j--) {
    const value = list[i]
    list[i] = list[j]
    list[j] = value
  }
}

function copyRepeatVector(values) {
  const length = vectorLength(values)
  if (!Number.isSafeInteger(length) || length < 0 || length > 0xffffffff) {
    throw new TypeError('Expected a replication vector')
  }
  return mapOwn(values, null, 0, length)
}

function materialHasBinderSignal(mat) {
  if (!isPlainRecord(mat)) return false
  const pbr = ownProp(mat, 'pbr')
  return hasBinderSignal(ownProp(mat, 'baseColor')) ||
    hasBinderSignal(ownProp(mat, 'uvScale')) ||
    hasBinderSignal(ownProp(mat, 'uvOffset')) ||
    hasBinderSignal(ownProp(pbr, 'metallic')) ||
    hasBinderSignal(ownProp(pbr, 'roughness')) ||
    hasBinderSignal(ownProp(ownProp(mat, 'blend'), 'opacity')) ||
    hasBinderSignal(ownProp(mat, 'emission'))
}

function formatIndexPath(indexPath) {
  if (!Array.isArray(indexPath) || !indexPath.length) return ''
  let path = '['
  for (let i = 0, end = indexPath.length; i < end; i++) {
    if (i) path += ','
    if (Object.hasOwn(indexPath, i)) path += indexPath[i] ?? ''
  }
  return path + ']'
}

function resolveLeafSignal(signal, env, context, field, compiling, phase, signalCache) {
  let value
  try {
    value = compiling
      ? bindSignal(signal, env, signalCache)
      : evaluateSignal(signal, phase, signalCache, env)
  } catch (error) {
    throw new SceneInstancingError(
      'ERR_SCENE_INSTANCE_TRANSFORM',
      `Instance '${formatNodeId(context.nodeId)}'${formatIndexPath(context.indexPath)} field '${field}': ${error.message}`,
      { field, nodeId: context.nodeId, indexPath: mapOwn(context.indexPath), location: signal.loc }
    )
  }
  if (isSceneSignal(value)) {
    context.bound = true
    if (field === 'scale') context.boundScale = true
    return { bound: true, value: undefined }
  }
  if (!Number.isFinite(value) || !Number.isFinite(Math.fround(value))) {
    throw new SceneInstancingError(
      'ERR_SCENE_INSTANCE_TRANSFORM',
      `Instance '${formatNodeId(context.nodeId)}'${formatIndexPath(context.indexPath)} field '${field}' evaluated to a non-finite value`,
      { field, nodeId: context.nodeId, indexPath: mapOwn(context.indexPath), location: signal.loc }
    )
  }
  return { bound: false, value }
}

function formatValue(value) {
  if (typeof value === 'string') return value
  if (typeof value === 'symbol') return value.toString()
  try {
    return String(value)
  } catch {
    try {
      return Object.prototype.toString.call(value)
    } catch {
      return '[unformattable]'
    }
  }
}

function formatNodeId(nodeId) {
  if (nodeId === undefined || nodeId === null) return 'unnamed'
  return formatValue(nodeId)
}

// A template can share a material with a mesh outside the echo. Give the
// binding evaluator private targets so neither a seek nor a failed sample
// can overwrite the live pose, replication vectors or material.
function echoTargets(chain, material) {
  const children = []
  for (const part of ownItems(chain)) {
    if (part.transform) {
      const { position, rotation, scale } = part.transform
      part.transform = new SceneNode({ position, rotation, scale })
      appendOwnArrayItem(children, part.transform)
    } else if (part.repeat) {
      part.repeat = { ...part.repeat }
      for (const field of ownItems(REPLICATE_VECTORS)) part.repeat[field] = copyRepeatVector(part.repeat[field])
      appendOwnArrayItem(children, { replication: part.repeat })
    } else continue
    part.hasBinder = true
  }
  return collectBindings({ root: { children }, materials: material ? { echo: material } : {} })
}

function collectLeaves(ir, nodes, materials = null) {
  if (!isPlainRecord(ir)) {
    throw new TypeError('createReplicationPlan requires an IR object')
  }
  const sourceNodes = ownProp(ir, 'nodes')
  if (!Array.isArray(sourceNodes)) {
    throw new TypeError('createReplicationPlan requires an ir.nodes array')
  }
  if (nodes !== null && !Array.isArray(nodes)) {
    throw new TypeError('createReplicationPlan nodes must be an array or null')
  }
  // Ancestry and the budget must refer to the same authored slots.
  // Keep missing slots in place for sceneAncestry's indexed diagnostic.
  const nodeCount = sourceNodes.length
  if (!Number.isSafeInteger(nodeCount) || nodeCount < 0 || nodeCount > 0xffffffff) {
    throw new TypeError('createReplicationPlan requires a valid ir.nodes array length')
  }
  const irNodes = mapOwn(sourceNodes, null, 0, nodeCount)
  const liveNodes = new Map()
  const liveAt = index => {
    if (!MAP_HAS.call(liveNodes, index)) MAP_SET.call(liveNodes, index, Object.hasOwn(nodes, index) ? nodes[index] : undefined)
    return MAP_GET.call(liveNodes, index)
  }
  const irMaterials = ownProp(ir, 'materials')
  const activeMaterials = materials ?? irMaterials
  const leaves = []
  const scatterCounts = new Map()
  const repeatSpecs = new Map()
  const ancestry = sceneAncestry(irNodes, 'createReplicationPlan')
  const types = mapOwn(irNodes, node => ownProp(node, 'type'))
  const reflections = new Map()
  const reflects = node => {
    if (!MAP_HAS.call(reflections, node)) MAP_SET.call(reflections, node, Boolean(ownProp(node, 'planarReflection')))
    return MAP_GET.call(reflections, node)
  }
  const empty = new Set()
  for (let index = 0; index < nodeCount; index++) {
    const type = types[index]
    if (type === 'replicate' || type === 'scatter' || type === 'echo') SET_ADD.call(empty, index)
  }
  for (let index = 0; index < nodeCount; index++) {
    const desc = irNodes[index]
    if (types[index] !== 'mesh') continue
    const chain = []
    const multipliers = []
    for (const i of ancestry(index)) {
      const part = irNodes[i]
      const partType = types[i]
      if (partType === 'replicate') {
        SET_DELETE.call(empty, i)
        let repeat
        if (nodes) {
          const liveReplication = ownProp(liveAt(i), 'replication')
          if (!isPlainRecord(liveReplication)) {
            throw new TypeError(`createReplicationPlan nodes[${i}].replication must be an object`)
          }
          repeat = liveReplication
        } else {
          // Share authored inputs, but give each leaf its own resolved vectors.
          if (!MAP_HAS.call(repeatSpecs, part)) {
            const spec = { copies: ownProp(part, 'copies'), mode: ownProp(part, 'mode'), curve: ownProp(part, 'curve') }
            for (const field of ownItems(REPLICATE_VECTORS)) spec[field] = ownProp(part, field)
            MAP_SET.call(repeatSpecs, part, spec)
          }
          repeat = { ...MAP_GET.call(repeatSpecs, part) }
        }
        const copies = ownProp(repeat, 'copies')
        const mode = ownProp(repeat, 'mode')
        const curve = ownProp(repeat, 'curve')
        if (!Number.isSafeInteger(copies) || copies < 1) {
          throw new RangeError(`replicate() copies must be a positive safe integer, got ${formatValue(copies)}`)
        }
        if (!someOwn(REPLICATE_MODES, value => value === mode)) {
          throw new RangeError(`replicate() mode must be "lerp" or "step", got ${formatValue(mode)}`)
        }
        if (typeof curve !== 'string' || !Object.hasOwn(REPLICATE_CURVES, curve)) {
          throw new RangeError(`replicate() unknown curve '${formatValue(curve)}'`)
        }
        appendOwnArrayItem(multipliers, copies)
        appendOwnArrayItem(chain, {
          repeat,
          hasBinder: someOwn(REPLICATE_VECTORS, field => hasBinderSignal(ownProp(repeat, field)))
        })
      } else if (partType === 'echo') {
        SET_DELETE.call(empty, i)
        if (someOwn(chain, p => p.echo)) throw new RangeError('Nested echo() is not supported')
        appendOwnArrayItem(multipliers, ownProp(part, 'copies'))
        appendOwnArrayItem(chain, { echo: part })
      } else if (partType === 'scatter') {
        SET_DELETE.call(empty, i)
        if (!MAP_HAS.call(scatterCounts, part)) MAP_SET.call(scatterCounts, part, ownProp(part, 'count'))
        const count = MAP_GET.call(scatterCounts, part)
        if (!Number.isSafeInteger(count) || count < 1) throw new RangeError('scatter() requires a positive count')
        appendOwnArrayItem(multipliers, count)
        appendOwnArrayItem(chain, { scatter: part, count })
      } else if (partType === 'iterate') {
        let iter
        if (nodes) {
          const liveIteration = ownProp(liveAt(i), 'iteration')
          if (!isPlainRecord(liveIteration)) {
            throw new TypeError(`createReplicationPlan nodes[${i}].iteration must be an object`)
          }
          iter = liveIteration
        } else {
          iter = part
        }
        const binder = ownProp(iter, 'binder')
        const count = ownProp(iter, 'count')
        if (typeof binder !== 'string' || binder.length === 0) {
          throw new TypeError(`iterate() binder must be a non-empty string, got ${formatValue(binder)}`)
        }
        if (!Number.isSafeInteger(count) || count < 1) {
          throw new RangeError(`iterate() count must be a positive safe integer, got ${formatValue(count)}`)
        }
        appendOwnArrayItem(multipliers, count)
        appendOwnArrayItem(chain, { iterate: { binder, count } })
      } else {
        let transform
        if (nodes) {
          const liveNode = liveAt(i)
          if (!isPlainRecord(liveNode)) {
            throw new TypeError(`createReplicationPlan transform at node index ${i} must be an object`)
          }
          transform = liveNode
        } else {
          const rawTransform = ownProp(part, 'transform')
          if (!isPlainRecord(rawTransform)) {
            throw new TypeError(`createReplicationPlan transform at node index ${i} must be an object`)
          }
          transform = {
            position: ownProp(rawTransform, 'position'),
            rotation: ownProp(rawTransform, 'rotation'),
            scale: ownProp(rawTransform, 'scale')
          }
        }
        const hasBinder = hasBinderSignal(transform.position) ||
          hasBinderSignal(transform.rotation) ||
          hasBinderSignal(transform.scale)
        appendOwnArrayItem(chain, { transform, hasBinder })
      }
    }
    if (!multipliers.length) continue
    rootFirst(chain)
    rootFirst(multipliers)
    const mesh = nodes ? liveAt(index) : undefined
    const meshType = ownProp(desc, 'meshType')
    const meshRef = ownProp(desc, 'meshRef')
    const descParams = ownProp(desc, 'meshParams')
    const params = ownProp(mesh, 'meshParams') ?? descParams
    const geometry = meshType === 'loaded'
      ? [ownProp(params, 'meshId') ?? meshRef, ownProp(params, 'generation'), ownProp(params, 'wireframe')]
      : params
    const descMaterial = ownProp(desc, 'material')
    let material = isPlainRecord(activeMaterials) && typeof descMaterial === 'string' && Object.hasOwn(activeMaterials, descMaterial)
      ? activeMaterials[descMaterial]
      : null
    const irMaterial = activeMaterials !== irMaterials && isPlainRecord(irMaterials) && typeof descMaterial === 'string' && Object.hasOwn(irMaterials, descMaterial)
      ? irMaterials[descMaterial]
      : null
    const fallback = irMaterial === material ? null : irMaterial
    const surface = ownProp(material, 'albedoSurface') ?? ownProp(fallback, 'albedoSurface')
    const previousFrame = (ownProp(material, 'previousFrame') ?? ownProp(fallback, 'previousFrame')) === true
    const surfaceKey = previousFrame ? surfaceBindingKey(surface, true) : surface
    let start = -1
    for (let i = 0; i < chain.length; i++) {
      if (chain[i].echo) {
        start = i
        break
      }
    }
    let bindings = null
    if (nodes && start >= 0) {
      material = structuredClone(material)
      bindings = echoTargets(mapOwn(chain, null, start + 1), material)
    }
    appendOwnArrayItem(leaves, {
      bindings,
      nodeId: ownProp(desc, 'id'), chain, mesh, multipliers,
      material, hasMaterialExpr: bindings !== null || materialHasBinderSignal(material),
      meshType, params, geometryKey: JSON.stringify([meshType, geometry]),
      batchKey: JSON.stringify([meshType, geometry, surfaceKey, ownProp(desc, 'deform'), reflects(desc)])
    })
  }
  if (SET_SIZE.call(empty)) {
    const first = SET_VALUES.call(empty).next().value
    throw new Error(`${types[first]}() requires a mesh descendant`)
  }
  return { leaves, hasPlanarReflection: () => someOwn(irNodes, reflects) }
}

function invalid(context, field, reason, location = undefined) {
  const { nodeId, indexPath } = context
  throw new SceneInstancingError('ERR_SCENE_INSTANCE_TRANSFORM',
    `replicate() '${formatNodeId(nodeId)}'${formatIndexPath(indexPath)} ${field} ${reason}`,
    { nodeId, field, indexPath: mapOwn(indexPath), ...(location && { location }) })
}

function checkVector(context, field, values, compiling, env = null, length = 3, phase = 0, signalCache = null) {
  const isArray = Array.isArray(values)
  if (!isVectorLike(values) || (isArray ? values.length : numericViewLength(values)) < length) {
    invalid(context, field, `must be a ${length}-component vector`)
  }
  // Array slots may be accessors. Consumers must use the checked values.
  const result = isArray ? (length === 2 ? [0, 0] : [0, 0, 0]) : values
  for (let i = 0; i < length; i++) {
    if (isArray && !Object.hasOwn(values, i)) {
      invalid(context, field, `component ${i} is not finite in float32`)
    }
    let v = values[i]
    if (isArray) result[i] = v
    let loc
    if (hasBinderSignal(v)) {
      if (!env) continue
      loc = v.loc
      const resolved = resolveLeafSignal(v, env, context, field, compiling, phase, signalCache)
      if (resolved.bound) {
        result[i] = field === 'scale' ? 1 : 0
        continue
      }
      v = resolved.value
      result[i] = v
    } else if (compiling && isPlainRecord(v)) {
      // Rotations and translations cannot change winding. Use the neutral
      // component only to classify static cull keys, never for rendering.
      context.bound = true
      if (field === 'scale') context.boundScale = true
      result[i] = field === 'scale' ? 1 : 0
      continue
    }
    if (!Number.isFinite(v) || !Number.isFinite(Math.fround(v))) {
      invalid(context, field, `component ${i} is not finite in float32`, loc)
    }
    if (field === 'scale' && Math.fround(v) === 0) invalid(context, field, `component ${i} is zero`, loc)
  }
  return result
}

function resolveMaterialScalar(raw, fallback, env, context, field, min, max, compiling, phase = 0, signalCache = null) {
  if (raw === undefined) return fallback
  let v = raw
  let loc
  if (hasBinderSignal(v)) {
    loc = v.loc
    const resolved = resolveLeafSignal(v, env, context, field, compiling, phase, signalCache)
    if (resolved.bound) return fallback
    v = resolved.value
  } else if (compiling && isPlainRecord(v)) {
    return fallback
  }
  if (typeof v !== 'number' || !Number.isFinite(Math.fround(v))) {
    invalid(context, field, 'must be a finite number', loc)
  }
  if (min !== undefined && v < min) {
    invalid(context, field, `must be ${min === 0 ? 'non-negative' : `>= ${min}`} (got ${v})`, loc)
  }
  if (max !== undefined && v > max) {
    invalid(context, field, `must be <= ${max} (got ${v})`, loc)
  }
  return v
}

function resolveMaterialColor(raw, env, context, field, compiling, phase = 0, signalCache = null) {
  const vec = checkVector(context, field, raw ?? ONE, compiling, env, 3, phase, signalCache)
  for (let i = 0; i < 3; i++) {
    if (vec[i] < 0) {
      const loc = isSceneSignal(raw?.[i]) ? raw[i].loc : undefined
      invalid(context, field, `component ${i} must be non-negative (got ${vec[i]})`, loc)
    }
  }
  return [vec[0], vec[1], vec[2]]
}

function composeCopy(out, repeat, k, scratch, context) {
  const { copies, curve, mode, origin, translation, rotation, orientation, scale } = repeat
  const { q, local, offset, factors } = scratch
  if (!someOwn(REPLICATE_MODES, value => value === mode)) {
    invalid(context, 'mode', 'must be "lerp" or "step"')
  }
  if (!Number.isSafeInteger(copies) || copies < 1) {
    invalid(context, 'copies', 'must be a positive safe integer')
  }
  const step = mode === 'step'
  if (!step && (typeof curve !== 'string' || !Object.hasOwn(REPLICATE_CURVES, curve))) {
    invalid(context, 'curve', `is unknown ('${formatValue(curve)}')`)
  }
  const u = step ? k : k === 0 ? 0 : k === copies - 1 ? 1 : REPLICATE_CURVES[curve](k / (copies - 1))
  for (let i = 0; i < 3; i++) {
    const s = scale[i]
    if (!step && copies > 1 && s < 0 && u >= 1 / (1 - s)) {
      invalid(context, 'scale', `component ${i} crosses zero at u=${1 / (1 - s)}`)
    }
    factors[i] = step ? s ** k : u === 0 ? 1 : u === 1 ? s : (1 - u) + u * s
    offset[i] = translation[i] * u
  }
  checkVector(context, 'scale', factors, false)
  checkVector(context, 'translation', offset, false)
  // Column vectors: the orientation acts about the child's local origin.
  // The orbital rotation also turns the constant origin offset.
  quat.fromEuler(q, u * rotation[0], u * rotation[1], u * rotation[2])
  mat4.fromRotationTranslationScale(out, q, offset, ONE)
  quat.fromEuler(q, u * orientation[0], u * orientation[1], u * orientation[2])
  mat4.fromRotationTranslationScale(local, q, origin, factors)
  mat4.multiply(out, out, local)
}

function scatterMatrices(spec, count, q) {
  const layout = ownProp(spec, 'layout')
  try {
    if (!Object.hasOwn(SCATTER_LAYOUTS, layout)) throw new RangeError('Unknown layout')
    const samples = SCATTER_LAYOUTS[layout].sample({ ...ownProp(spec, 'options'), count })
    if (samples.length !== count) throw new RangeError('Mesh requires positive-area triangles')
    return mapOwn(samples, ({ position, rotation, scale }) => {
      quat.fromEuler(q, rotation[0], rotation[1], rotation[2])
      return mat4.fromRotationTranslationScale(new Float32Array(16), q, position, scale)
    })
  } catch (error) {
    const invalid = new RangeError(`scatter() ${layout}: ${error.message}`)
    invalid.location = ownProp(spec, 'scatterLoc')
    throw invalid
  }
}

// During compilation, validate static fields even if a different component
// is bound. A complete live matrix is checked after all bindings have run.
function prepareChain(leaf, context, compiling, q) {
  for (const part of ownItems(leaf.chain)) {
    if (part.iterate || part.scatter || part.echo || (leaf.bindings && part.hasBinder)) continue
    if (part.repeat) {
      if (!part.hasBinder) {
        part.frameRepeat = {
          copies: ownProp(part.repeat, 'copies'),
          curve: ownProp(part.repeat, 'curve'),
          mode: ownProp(part.repeat, 'mode')
        }
      }
      for (const field of ownItems(REPLICATE_VECTORS)) {
        const value = checkVector(context, field, ownProp(part.repeat, field), compiling)
        if (!part.hasBinder) part.frameRepeat[field] = value
      }
    } else if (part.hasBinder) {
      checkVector(context, 'position', part.transform.position ?? ZERO, compiling)
      checkVector(context, 'rotation', part.transform.rotation ?? ZERO, compiling)
      checkVector(context, 'scale', part.transform.scale ?? ONE, compiling)
    } else {
      const position = checkVector(context, 'position', part.transform.position ?? ZERO, compiling)
      const rotation = checkVector(context, 'rotation', part.transform.rotation ?? ZERO, compiling)
      const scale = checkVector(context, 'scale', part.transform.scale ?? ONE, compiling)
      quat.fromEuler(q, rotation[0], rotation[1], rotation[2])
      mat4.fromRotationTranslationScale(part.matrix, q, position, scale)
    }
  }
}

function expandLeaf(leaf, scratch, keys, records, framePhase = 0) {
  const { nodeId, chain, batchKey, material, hasMaterialExpr } = leaf
  const multipliers = mapOwn(leaf.multipliers)
  let axis = 0
  for (const part of ownItems(chain)) {
    if (part.rows != null) {
      // A live source may omit slots, but cannot grow the validated axis.
      const rowCount = Array.isArray(part.rows) ? part.rows.length : undefined
      if (!Number.isSafeInteger(rowCount) || rowCount < 0 || rowCount > multipliers[axis]) {
        throw new RangeError('scatter() samples exceed the planned count')
      }
      multipliers[axis] = rowCount
    }
    if (part.iterate || part.repeat || part.echo || part.scatter) axis++
  }
  const compiling = !records
  const indexPath = mapOwn(multipliers, () => 0)
  const context = { nodeId, indexPath, bound: false, boundScale: false }
  prepareChain(leaf, context, compiling, scratch.q)
  const { bound: chainBound, boundScale: chainBoundScale } = context
  let count = 1
  for (let i = 0; i < multipliers.length; i++) count *= multipliers[i]
  const env = Object.create(null)
  const signalCache = new Map()
  let positive = false
  let negative = false
  let written = 0
  let previous
  for (let slot = 0; slot < count; slot++) {
    MAP_CLEAR.call(signalCache)
    context.bound = chainBound
    context.boundScale = chainBoundScale
    // Mixed-radix paths keep the inner index contiguous within a template.
    let remainder = slot
    for (let i = multipliers.length - 1; i >= 0; i--) {
      indexPath[i] = remainder % multipliers[i]
      remainder = Math.floor(remainder / multipliers[i])
    }
    let phase = framePhase
    let sample
    const world = mat4.identity(scratch.world)
    let depth = 0
    for (let step = 0; step < chain.length; step++) {
      const part = chain[step]
      if (part.iterate) {
        const k = indexPath[depth++]
        const n = part.iterate.count
        env[part.iterate.binder] = { index: k, pos: n > 1 ? k / (n - 1) : 0, count: n }
        continue
      }
      if (part.echo) {
        sample = part.samples[indexPath[depth]]
        indexPath[depth++] = sample.ordinal
        phase = sample.phase
        if (leaf.bindings?.length && sample !== previous) evaluateBindings(leaf.bindings, phase)
        previous = sample
        continue
      }
      if (part.scatter) {
        const i = indexPath[depth]
        if (part.rows) {
          const row = Object.hasOwn(part.rows, i) ? part.rows[i] : null
          let matrix = ownProp(row, 'worldMatrix')
          // Generated matrices are dense Float32 buffers validated after composition.
          if (!isFloat32View(matrix) || numericViewLength(matrix) !== 16) {
            // Snapshot accessor-backed slots before validation and composition.
            if (Array.isArray(matrix)) {
              matrix = composeWorldMatrix(scratch.local, null, { worldMatrix: matrix }, nodeId, indexPath)
            }
            validateInstanceTransform(matrix, scratch.normal, context)
          }
          indexPath[depth] = ownProp(row, 'ordinal')
          if (part.scatter.layout === 'points' && part.scatter.options.space === 'world') world.set(matrix)
          else mat4.multiply(world, world, matrix)
        } else if (part.matrices) mat4.multiply(world, world, part.matrices[i])
        depth++
        continue
      }
      if (part.repeat) {
        const k = indexPath[depth++]
        if (part.hasBinder) {
          const resolved = {
            copies: ownProp(part.repeat, 'copies'),
            curve: ownProp(part.repeat, 'curve'),
            mode: ownProp(part.repeat, 'mode')
          }
          for (const field of ownItems(REPLICATE_VECTORS)) {
            resolved[field] = checkVector(context, field, ownProp(part.repeat, field), compiling, env, 3, phase, signalCache)
          }
          composeCopy(part.matrix, resolved, k, scratch, context)
        } else {
          composeCopy(part.matrix, part.frameRepeat, k, scratch, context)
        }
        mat4.multiply(world, world, part.matrix)
        continue
      }
      if (part.hasBinder) {
        const position = checkVector(context, 'position', part.transform.position ?? ZERO, compiling, env, 3, phase, signalCache)
        const rotation = checkVector(context, 'rotation', part.transform.rotation ?? ZERO, compiling, env, 3, phase, signalCache)
        const scale = checkVector(context, 'scale', part.transform.scale ?? ONE, compiling, env, 3, phase, signalCache)
        quat.fromEuler(scratch.q, rotation[0], rotation[1], rotation[2])
        mat4.fromRotationTranslationScale(part.matrix, scratch.q, position, scale)
      }
      mat4.multiply(world, world, part.matrix)
    }
    if (sample) {
      // Scale each pose about its local origin, preserving its trajectory.
      if (sample.scale === 0) continue
      for (let i = 0; i < 12; i++) world[i] *= sample.scale
    }
    // Only unresolved transforms can defer matrix validation for this slot.
    const { bound, boundScale } = context
    let matFields = null
    if (hasMaterialExpr && material) {
      const colorField = ownProp(material, 'albedoSurface') ? 'surface.tint' : 'solid.color'
      const pbr = ownProp(material, 'pbr')
      const baseColor = resolveMaterialColor(ownProp(material, 'baseColor'), env, context, colorField, compiling, phase, signalCache)
      const uvScale = checkVector(context, 'uvScale', ownProp(material, 'uvScale') ?? UV_ONE, compiling, env, 2, phase, signalCache)
      const uvOffset = checkVector(context, 'uvOffset', ownProp(material, 'uvOffset') ?? UV_ZERO, compiling, env, 2, phase, signalCache)
      const metallic = resolveMaterialScalar(ownProp(pbr, 'metallic'), 0, env, context, 'metallic', 0, 1, compiling, phase, signalCache)
      const roughness = resolveMaterialScalar(ownProp(pbr, 'roughness'), 1, env, context, 'roughness', 0, 1, compiling, phase, signalCache)
      const emission = resolveMaterialScalar(ownProp(material, 'emission'), 0, env, context, 'emission', 0, undefined, compiling, phase, signalCache)
      matFields = { baseColor, uvScale: [uvScale[0], uvScale[1]], uvOffset: [uvOffset[0], uvOffset[1]], metallic, roughness, emission }
      const blend = ownProp(material, 'blend')
      if (blend) {
        const opacity = resolveMaterialScalar(ownProp(blend, 'opacity'), 1, env, context, 'opacity', 0, 1, compiling, phase, signalCache)
        matFields.opacity = sample ? opacity * sample.opacity : opacity
      }
    }
    if (boundScale) continue
    const negativeDeterminant = bound
      ? determinant3x3(world) < 0
      : validateInstanceTransform(world, scratch.normal, context).negativeDeterminant
    if (negativeDeterminant) negative = true
    else positive = true
    if (records) {
      let record = Object.hasOwn(records, written) ? records[written] : null
      if (!record) {
        record = { indexPath: mapOwn(indexPath), worldMatrix: new Float32Array(16) }
        defineOwnProperty(records, written, record)
      }
      written++
      // A previously dead slot can change the path of a reused record.
      const path = record.indexPath
      for (let i = 0, end = indexPath.length; i < end; i++) {
        if (Object.hasOwn(path, i)) path[i] = indexPath[i]
        else defineOwnProperty(path, i, indexPath[i])
      }
      record.worldMatrix.set(world)
      if (matFields) {
        record.baseColor = matFields.baseColor
        record.uvScale = matFields.uvScale
        record.uvOffset = matFields.uvOffset
        record.metallic = matFields.metallic
        record.roughness = matFields.roughness
        record.emission = matFields.emission
        if (matFields.opacity !== undefined) record.opacity = matFields.opacity
      }
    }
  }
  if (records) records.length = written
  if (positive) SET_ADD.call(keys, batchKey + ':back')
  if (negative) SET_ADD.call(keys, batchKey + ':front')
  if (SET_SIZE.call(keys) > MAX_INSTANCED_BATCH_KEYS) {
    throw new SceneInstancingError('ERR_SCENE_INSTANCE_BATCH_KEYS',
      `Scene instanced batch key count ${SET_SIZE.call(keys)} exceeds the maximum of ${MAX_INSTANCED_BATCH_KEYS}`,
      { field: 'batchKeys', nodeId, actual: SET_SIZE.call(keys), limit: MAX_INSTANCED_BATCH_KEYS })
  }
}

export function createReplicationPlan(ir, nodes = null, materials = null) {
  const { leaves, hasPlanarReflection } = collectLeaves(ir, nodes, materials)
  // Reject an unsafe product, sibling sum or key count before building
  // any geometry. Count each distinct geometry once, before expansion.
  validateSceneInstancingBudget({ leaves })
  const counts = new Map()
  for (const leaf of ownItems(leaves)) {
    const { meshType, params, geometryKey } = leaf
    if (meshType === 'loaded' && !nodes) continue
    if (!MAP_HAS.call(counts, geometryKey)) MAP_SET.call(counts, geometryKey, createMeshGeometry(meshType, params).vertexCount)
    leaf.vertexCount = MAP_GET.call(counts, geometryKey)
  }
  const irSettings = ownProp(ir, 'settings')
  const reflected = ownProp(irSettings, 'reflections') !== 0
  const gi = ownProp(ir, 'gi')
  const giIntensity = gi ? new GiNode(gi).intensity : 0
  const irLights = ownProp(ir, 'lights')
  let shadowMaps = 0
  if (Array.isArray(irLights)) {
    const lightCount = irLights.length
    for (let i = 0; i < lightCount; i++) {
      if (!Object.hasOwn(irLights, i)) continue
      const light = irLights[i]
      if (ownProp(light, 'shadow') === true && ownProp(light, 'intensity') !== 0) shadowMaps++
    }
  }
  const viewCount = 1 + shadowMaps + (giIntensity !== 0 ? 1 : 0) + (reflected && ownProp(irSettings, 'reflectionProbe') ? 6 : 0) +
    (reflected && hasPlanarReflection() ? 1 : 0)
  const budget = validateSceneInstancingBudget({ leaves, viewCount })
  const scratch = {
    q: new Float32Array(4), local: new Float32Array(16), normal: new Float32Array(16), world: new Float32Array(16),
    offset: new Float64Array(3), factors: new Float64Array(3)
  }
  const keys = new Set()
  // Generate after checking the full nested budget, once per scatter node.
  // Every mesh in the template shares these static transforms across frames.
  const placements = new Map()
  const sources = new Map()
  const echoes = new Map()
  function sampleEchoes(phase) {
    for (const { 0: spec, 1: parts } of MAP_ENTRIES.call(echoes)) {
      const samples = expandEcho({ ...spec.options, copies: spec.copies, phase })
      for (const part of ownItems(parts)) part.samples = samples
    }
  }
  for (const leaf of ownItems(leaves)) {
    for (const part of ownItems(leaf.chain)) {
      if (part.scatter) {
        const spec = part.scatter
        if (ownProp(spec, 'source') !== undefined) {
          if (!MAP_HAS.call(sources, spec)) {
            try {
              sampleScatter(spec, undefined, [])
            } catch (error) {
              error.location = ownProp(spec, 'scatterLoc')
              throw error
            }
            MAP_SET.call(sources, spec, [])
          }
          appendOwnArrayItem(MAP_GET.call(sources, spec), part)
        } else {
          if (!MAP_HAS.call(placements, spec)) MAP_SET.call(placements, spec, scatterMatrices(spec, part.count, scratch.q))
          part.matrices = MAP_GET.call(placements, spec)
        }
      } else if (part.echo) {
        if (!MAP_HAS.call(echoes, part.echo)) MAP_SET.call(echoes, part.echo, [])
        appendOwnArrayItem(MAP_GET.call(echoes, part.echo), part)
      } else if (!part.iterate) part.matrix = new Float32Array(16)
    }
  }
  if (!nodes) {
    sampleEchoes(0)
    for (const leaf of ownItems(leaves)) expandLeaf(leaf, scratch, keys, null)
    return { budget }
  }

  // Only publish a complete frame. Reuse the two sets of records alternately
  // so an invalid late copy cannot change the previously published records.
  const buffers = [new Map(), new Map()]
  for (const { mesh } of ownItems(leaves)) for (const buffer of ownItems(buffers)) MAP_SET.call(buffer, mesh, [])
  let next = 0
  return {
    budget,
    readFrame: MAP_SIZE.call(sources) ? pipeline => bindScatterSources(MAP_KEYS.call(sources), pipeline) : null,
    expand(phase = 0, frame, preview = false) {
      // A preview reserves the declared count before the producer runs.
      // A live frame with no data draws nothing.
      for (const { 0: spec, 1: parts } of MAP_ENTRIES.call(sources)) {
        const rows = preview ? null : (frame == null ? [] : MAP_GET.call(frame.samples, spec) ?? [])
        for (const part of ownItems(parts)) part.rows = rows
      }
      const buffer = buffers[next]
      SET_CLEAR.call(keys)
      sampleEchoes(phase)
      for (const leaf of ownItems(leaves)) expandLeaf(leaf, scratch, keys, MAP_GET.call(buffer, leaf.mesh), phase)
      for (const { 0: mesh, 1: records } of MAP_ENTRIES.call(buffer)) mesh.instances = records
      next = 1 - next
      return buffer
    },
    /**
     * Keep the records that the meshes hold now. The next expansion writes the other set and
     * leaves these as they are.
     * @returns {() => void} Publishes them again, after one expansion at most
     */
    keepRecords() {
      const published = mapOwn(leaves, ({ mesh }) => Object.hasOwn(mesh, 'instances')
        ? [mesh, true, mesh.instances] : [mesh, false])
      const buffer = next
      return () => {
        for (const { 0: mesh, 1: present, 2: records } of ownItems(published)) {
          // Before the first expansion a mesh has none.
          if (!present) delete mesh.instances
          else mesh.instances = records
        }
        next = buffer
      }
    }
  }
}
