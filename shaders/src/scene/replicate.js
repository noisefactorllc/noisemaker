import { mat4, quat } from './linalg.js'
import { isVectorLike } from './node.js'
import { bindSignal, evaluateSignal, hasBinderSignal, isSceneSignal } from './signals.js'
import { createMeshGeometry } from '../geometry/primitives.js'
import {
  MAX_INSTANCED_BATCH_KEYS, SceneInstancingError,
  determinant3x3, validateInstanceTransform, validateSceneInstancingBudget
} from '../rendering/mesh-instancing.js'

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

function materialHasBinderSignal(mat) {
  if (!mat || typeof mat !== 'object') return false
  return hasBinderSignal(mat.baseColor) ||
    hasBinderSignal(mat.uvScale) ||
    hasBinderSignal(mat.uvOffset) ||
    hasBinderSignal(mat.pbr?.metallic) ||
    hasBinderSignal(mat.pbr?.roughness) ||
    hasBinderSignal(mat.emission)
}

function formatIndexPath(indexPath) {
  return Array.isArray(indexPath) && indexPath.length > 0 ? `[${indexPath.join(',')}]` : ''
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
      { field, nodeId: context.nodeId, indexPath: [...context.indexPath], location: signal.loc }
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
      { field, nodeId: context.nodeId, indexPath: [...context.indexPath], location: signal.loc }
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

function collectLeaves(ir, nodes, materials = null) {
  if (!ir || typeof ir !== 'object' || Array.isArray(ir)) {
    throw new TypeError('createReplicationPlan requires an IR object')
  }
  if (!Array.isArray(ir.nodes)) {
    throw new TypeError('createReplicationPlan requires an ir.nodes array')
  }
  if (nodes !== null && !Array.isArray(nodes)) {
    throw new TypeError('createReplicationPlan nodes must be an array or null')
  }
  const activeMaterials = materials ?? ir.materials
  const leaves = []
  const empty = new Set()
  ir.nodes.forEach((desc, index) => {
    if (!desc || typeof desc !== 'object') {
      throw new TypeError(`createReplicationPlan ir.nodes[${index}] must be an object`)
    }
    if (desc.type === 'replicate') empty.add(index)
    if (desc.type !== 'mesh') return
    const chain = []
    const multipliers = []
    const seen = new Set()
    for (let i = index; i != null; i = ir.nodes[i].parent) {
      if (!Number.isInteger(i) || i < 0 || i >= ir.nodes.length) {
        throw new RangeError(`createReplicationPlan parent index ${formatValue(i)} out of bounds for ${ir.nodes.length} nodes`)
      }
      if (seen.has(i)) {
        throw new RangeError(`createReplicationPlan detected a parent cycle at node index ${i}`)
      }
      seen.add(i)
      const part = ir.nodes[i]
      if (!part || typeof part !== 'object') {
        throw new TypeError(`createReplicationPlan ir.nodes[${i}] must be an object`)
      }
      if (part.type === 'replicate') {
        empty.delete(i)
        let repeat
        if (nodes) {
          const liveNode = nodes[i]
          if (!liveNode || typeof liveNode !== 'object' || !liveNode.replication || typeof liveNode.replication !== 'object') {
            throw new TypeError(`createReplicationPlan nodes[${i}].replication must be an object`)
          }
          repeat = liveNode.replication
        } else {
          repeat = { ...part }
        }
        if (!Number.isSafeInteger(repeat.copies) || repeat.copies < 1) {
          throw new RangeError(`replicate() copies must be a positive safe integer, got ${formatValue(repeat.copies)}`)
        }
        if (!REPLICATE_MODES.includes(repeat.mode)) {
          throw new RangeError(`replicate() mode must be "lerp" or "step", got ${formatValue(repeat.mode)}`)
        }
        if (typeof repeat.curve !== 'string' || !Object.hasOwn(REPLICATE_CURVES, repeat.curve)) {
          throw new RangeError(`replicate() unknown curve '${formatValue(repeat.curve)}'`)
        }
        multipliers.unshift(repeat.copies)
        chain.unshift({
          repeat,
          hasBinder: REPLICATE_VECTORS.some(field => hasBinderSignal(repeat[field]))
        })
      } else if (part.type === 'iterate') {
        let iter
        if (nodes) {
          const liveNode = nodes[i]
          if (!liveNode || typeof liveNode !== 'object' || !liveNode.iteration || typeof liveNode.iteration !== 'object') {
            throw new TypeError(`createReplicationPlan nodes[${i}].iteration must be an object`)
          }
          iter = liveNode.iteration
        } else {
          iter = part
        }
        if (typeof iter.binder !== 'string' || iter.binder.length === 0) {
          throw new TypeError(`iterate() binder must be a non-empty string, got ${formatValue(iter.binder)}`)
        }
        if (!Number.isSafeInteger(iter.count) || iter.count < 1) {
          throw new RangeError(`iterate() count must be a positive safe integer, got ${formatValue(iter.count)}`)
        }
        multipliers.unshift(iter.count)
        chain.unshift({ iterate: { binder: iter.binder, count: iter.count } })
      } else {
        const transform = nodes ? nodes[i] : part.transform
        if (!transform || typeof transform !== 'object') {
          throw new TypeError(`createReplicationPlan transform at node index ${i} must be an object`)
        }
        const hasBinder = hasBinderSignal(transform.position) ||
          hasBinderSignal(transform.rotation) ||
          hasBinderSignal(transform.scale)
        chain.unshift({ transform, hasBinder })
      }
    }
    if (!multipliers.length) return
    const mesh = nodes?.[index]
    const params = mesh?.meshParams ?? desc.meshParams
    const geometry = desc.meshType === 'loaded' ? [params?.meshId ?? desc.meshRef, params?.generation] : params
    const material = activeMaterials && typeof activeMaterials === 'object' && Object.hasOwn(activeMaterials, desc.material)
      ? activeMaterials[desc.material]
      : null
    const irMaterial = ir.materials && typeof ir.materials === 'object' && Object.hasOwn(ir.materials, desc.material)
      ? ir.materials[desc.material]
      : null
    const surface = material?.albedoSurface ?? irMaterial?.albedoSurface
    leaves.push({
      nodeId: desc.id, chain, mesh, multipliers,
      material, hasMaterialExpr: materialHasBinderSignal(material),
      meshType: desc.meshType, params, geometryKey: JSON.stringify([desc.meshType, geometry]),
      batchKey: JSON.stringify([desc.meshType, geometry, surface, Boolean(desc.planarReflection)])
    })
  })
  if (empty.size) throw new Error('replicate() requires a mesh descendant')
  return leaves
}

function invalid(context, field, reason, location = undefined) {
  const { nodeId, indexPath } = context
  throw new SceneInstancingError('ERR_SCENE_INSTANCE_TRANSFORM',
    `replicate() '${formatNodeId(nodeId)}'[${indexPath.join(',')}] ${field} ${reason}`,
    { nodeId, field, indexPath: [...indexPath], ...(location && { location }) })
}

function checkVector(context, field, values, compiling, env = null, length = 3, phase = 0, signalCache = null) {
  if (!isVectorLike(values) || values.length < length) {
    invalid(context, field, `must be a ${length}-component vector`)
  }
  let result = values
  for (let i = 0; i < length; i++) {
    let v = values[i]
    let loc
    if (hasBinderSignal(v)) {
      if (!env) continue
      loc = v.loc
      const resolved = resolveLeafSignal(v, env, context, field, compiling, phase, signalCache)
      if (result === values) result = [...values]
      if (resolved.bound) {
        result[i] = field === 'scale' ? 1 : 0
        continue
      }
      v = resolved.value
      result[i] = v
    } else if (compiling && v && typeof v === 'object') {
      // Rotations and translations cannot change winding. Use the neutral
      // component only to classify static cull keys, never for rendering.
      context.bound = true
      if (field === 'scale') context.boundScale = true
      if (result === values) result = [...values]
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
  } else if (compiling && v && typeof v === 'object') {
    return fallback
  }
  if (typeof v !== 'number' || !Number.isFinite(v)) {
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
  if (!REPLICATE_MODES.includes(mode)) {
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

// During compilation, validate static fields even if a different component
// is bound. A complete live matrix is checked after all bindings have run.
function prepareChain(leaf, context, compiling, q) {
  for (const part of leaf.chain) {
    if (part.iterate) continue
    if (part.repeat) {
      for (const field of REPLICATE_VECTORS) {
        const value = checkVector(context, field, part.repeat[field], compiling)
        if (compiling && !part.hasBinder) part.repeat[field] = value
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

function expandLeaf(leaf, scratch, keys, records, phase = 0) {
  const { nodeId, chain, multipliers, batchKey, material, hasMaterialExpr } = leaf
  const compiling = !records
  const indexPath = multipliers.map(() => 0)
  const context = { nodeId, indexPath, bound: false, boundScale: false }
  prepareChain(leaf, context, compiling, scratch.q)
  const count = multipliers.reduce((a, b) => a * b, 1)
  const env = Object.create(null)
  const signalCache = new Map()
  let positive = false
  let negative = false
  for (let slot = 0; slot < count; slot++) {
    signalCache.clear()
    // Mixed-radix paths keep the inner index contiguous within a template.
    let remainder = slot
    for (let i = multipliers.length - 1; i >= 0; i--) {
      indexPath[i] = remainder % multipliers[i]
      remainder = Math.floor(remainder / multipliers[i])
    }
    const world = mat4.identity(scratch.world)
    let depth = 0
    for (const part of chain) {
      if (part.iterate) {
        const k = indexPath[depth++]
        const n = part.iterate.count
        env[part.iterate.binder] = { index: k, pos: n > 1 ? k / (n - 1) : 0, count: n }
        continue
      }
      if (part.repeat) {
        const k = indexPath[depth++]
        if (part.hasBinder) {
          const resolved = { copies: part.repeat.copies, curve: part.repeat.curve, mode: part.repeat.mode }
          for (const field of REPLICATE_VECTORS) {
            resolved[field] = checkVector(context, field, part.repeat[field], compiling, env, 3, phase, signalCache)
          }
          composeCopy(part.matrix, resolved, k, scratch, context)
        } else {
          composeCopy(part.matrix, part.repeat, k, scratch, context)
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
    let matFields = null
    if (hasMaterialExpr && material) {
      const colorField = material.albedoSurface ? 'surface.tint' : 'solid.color'
      const baseColor = resolveMaterialColor(material.baseColor, env, context, colorField, compiling, phase, signalCache)
      const uvScale = checkVector(context, 'uvScale', material.uvScale ?? UV_ONE, compiling, env, 2, phase, signalCache)
      const uvOffset = checkVector(context, 'uvOffset', material.uvOffset ?? UV_ZERO, compiling, env, 2, phase, signalCache)
      const metallic = resolveMaterialScalar(material.pbr?.metallic, 0, env, context, 'metallic', 0, 1, compiling, phase, signalCache)
      const roughness = resolveMaterialScalar(material.pbr?.roughness, 1, env, context, 'roughness', 0, 1, compiling, phase, signalCache)
      const emission = resolveMaterialScalar(material.emission, 0, env, context, 'emission', 0, undefined, compiling, phase, signalCache)
      matFields = { baseColor, uvScale: [uvScale[0], uvScale[1]], uvOffset: [uvOffset[0], uvOffset[1]], metallic, roughness, emission }
    }
    if (context.boundScale) continue
    const negativeDeterminant = context.bound
      ? determinant3x3(world) < 0
      : validateInstanceTransform(world, scratch.normal, context).negativeDeterminant
    if (negativeDeterminant) negative = true
    else positive = true
    if (records) {
      const record = records[slot] ??= { indexPath: [...indexPath], worldMatrix: mat4.create() }
      record.worldMatrix.set(world)
      if (matFields) {
        record.baseColor = matFields.baseColor
        record.uvScale = matFields.uvScale
        record.uvOffset = matFields.uvOffset
        record.metallic = matFields.metallic
        record.roughness = matFields.roughness
        record.emission = matFields.emission
      }
    }
  }
  if (positive) keys.add(batchKey + ':back')
  if (negative) keys.add(batchKey + ':front')
  if (keys.size > MAX_INSTANCED_BATCH_KEYS) {
    throw new SceneInstancingError('ERR_SCENE_INSTANCE_BATCH_KEYS',
      `Scene instanced batch key count ${keys.size} exceeds the maximum of ${MAX_INSTANCED_BATCH_KEYS}`,
      { field: 'batchKeys', nodeId, actual: keys.size, limit: MAX_INSTANCED_BATCH_KEYS })
  }
}

export function createReplicationPlan(ir, nodes = null, materials = null) {
  const leaves = collectLeaves(ir, nodes, materials)
  // Reject an unsafe product, sibling sum or key count before building
  // any geometry. Count each distinct geometry once, before expansion.
  validateSceneInstancingBudget({ leaves })
  const counts = new Map()
  for (const leaf of leaves) {
    const { meshType, params, geometryKey } = leaf
    if (meshType === 'loaded' && !nodes) continue
    if (!counts.has(geometryKey)) counts.set(geometryKey, createMeshGeometry(meshType, params).vertexCount)
    leaf.vertexCount = counts.get(geometryKey)
  }
  const reflected = ir.settings?.reflections !== 0
  const viewCount = 1 + (reflected && ir.settings?.reflectionProbe ? 6 : 0) +
    (reflected && ir.nodes.some(node => node.planarReflection) ? 1 : 0)
  const budget = validateSceneInstancingBudget({ leaves, viewCount })
  const scratch = {
    q: quat.create(), local: mat4.create(), normal: mat4.create(), world: mat4.create(),
    offset: [0, 0, 0], factors: [1, 1, 1]
  }
  const keys = new Set()
  for (const leaf of leaves) {
    for (const part of leaf.chain) {
      if (!part.iterate) part.matrix = mat4.create()
    }
    if (!nodes) expandLeaf(leaf, scratch, keys, null)
  }
  if (!nodes) return { budget }

  // Only publish a complete frame. Reuse the two sets of records alternately
  // so an invalid late copy cannot change the previously published records.
  const buffers = [new Map(), new Map()]
  for (const { mesh } of leaves) for (const buffer of buffers) buffer.set(mesh, [])
  let next = 0
  return {
    budget,
    expand(phase = 0) {
      const buffer = buffers[next]
      keys.clear()
      for (const leaf of leaves) expandLeaf(leaf, scratch, keys, buffer.get(leaf.mesh), phase)
      for (const [mesh, records] of buffer) mesh.instances = records
      next = 1 - next
      return buffer
    }
  }
}
