import { mat4, quat } from './linalg.js'
import { createMeshGeometry } from '../geometry/primitives.js'
import {
  MAX_INSTANCED_BATCH_KEYS, SceneInstancingError,
  determinant3x3, validateInstanceTransform, validateSceneInstancingBudget
} from '../rendering/mesh-instancing.js'

export const REPLICATE_VECTORS = Object.freeze(['origin', 'translation', 'rotation', 'orientation', 'scale'])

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

function collectLeaves(ir, nodes) {
  const leaves = []
  const empty = new Set()
  ir.nodes.forEach((desc, index) => {
    if (desc.type === 'replicate') empty.add(index)
    if (desc.type !== 'mesh') return
    const chain = []
    const multipliers = []
    for (let i = index; i != null; i = ir.nodes[i].parent) {
      const part = ir.nodes[i]
      if (part.type === 'replicate') {
        empty.delete(i)
        multipliers.unshift(part.copies)
        chain.unshift({ repeat: nodes ? nodes[i].replication : { ...part } })
      } else {
        chain.unshift({ transform: nodes ? nodes[i] : part.transform })
      }
    }
    if (!multipliers.length) return
    const mesh = nodes?.[index]
    const params = mesh?.meshParams ?? desc.meshParams
    const geometry = desc.meshType === 'loaded' ? [params.meshId ?? desc.meshRef, params.generation] : params
    const surface = ir.materials?.[desc.material]?.albedoSurface
    leaves.push({
      nodeId: desc.id, chain, mesh, multipliers,
      meshType: desc.meshType, params, geometryKey: JSON.stringify([desc.meshType, geometry]),
      batchKey: JSON.stringify([desc.meshType, geometry, surface, Boolean(desc.planarReflection)])
    })
  })
  if (empty.size) throw new Error('replicate() requires a mesh descendant')
  return leaves
}

function invalid(context, field, reason) {
  const { nodeId, indexPath } = context
  throw new SceneInstancingError('ERR_SCENE_INSTANCE_TRANSFORM',
    `replicate() '${nodeId ?? 'unnamed'}'[${indexPath.join(',')}] ${field} ${reason}`,
    { nodeId, field, indexPath: [...indexPath] })
}

function checkVector(context, field, values, compiling) {
  let result = values
  for (let i = 0; i < 3; i++) {
    const v = values[i]
    if (compiling && v && typeof v === 'object') {
      // Rotations and translations cannot change winding. Use the neutral
      // component only to classify static cull keys, never for rendering.
      context.bound = true
      if (field === 'scale') context.boundScale = true
      if (result === values) result = [...values]
      result[i] = field === 'scale' ? 1 : 0
      continue
    }
    if (!Number.isFinite(v) || !Number.isFinite(Math.fround(v))) {
      invalid(context, field, `component ${i} is not finite in float32`)
    }
    if (field === 'scale' && Math.fround(v) === 0) invalid(context, field, `component ${i} is zero`)
  }
  return result
}

function composeCopy(out, repeat, k, scratch, context) {
  const { copies, curve, mode, origin, translation, rotation, orientation, scale } = repeat
  const { q, local, offset, factors } = scratch
  const step = mode === 'step'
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
    if (part.repeat) {
      for (const field of REPLICATE_VECTORS) {
        const value = checkVector(context, field, part.repeat[field], compiling)
        if (compiling) part.repeat[field] = value
      }
    } else {
      const position = checkVector(context, 'position', part.transform.position ?? ZERO, compiling)
      const rotation = checkVector(context, 'rotation', part.transform.rotation ?? ZERO, compiling)
      const scale = checkVector(context, 'scale', part.transform.scale ?? ONE, compiling)
      quat.fromEuler(q, rotation[0], rotation[1], rotation[2])
      mat4.fromRotationTranslationScale(part.matrix, q, position, scale)
    }
  }
}

function expandLeaf(leaf, scratch, keys, records) {
  const { nodeId, chain, multipliers, batchKey } = leaf
  const indexPath = multipliers.map(() => 0)
  const context = { nodeId, indexPath, bound: false, boundScale: false }
  prepareChain(leaf, context, !records, scratch.q)
  const count = multipliers.reduce((a, b) => a * b, 1)
  let positive = false
  let negative = false
  for (let slot = 0; slot < count; slot++) {
    // Mixed-radix paths keep the inner index contiguous within a template.
    let remainder = slot
    for (let i = multipliers.length - 1; i >= 0; i--) {
      indexPath[i] = remainder % multipliers[i]
      remainder = Math.floor(remainder / multipliers[i])
    }
    const world = mat4.identity(scratch.world)
    let depth = 0
    for (const part of chain) {
      if (part.repeat) composeCopy(part.matrix, part.repeat, indexPath[depth++], scratch, context)
      mat4.multiply(world, world, part.matrix)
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

export function createReplicationPlan(ir, nodes = null) {
  const leaves = collectLeaves(ir, nodes)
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
    for (const part of leaf.chain) part.matrix = mat4.create()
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
    expand() {
      const buffer = buffers[next]
      keys.clear()
      for (const leaf of leaves) expandLeaf(leaf, scratch, keys, buffer.get(leaf.mesh))
      for (const [mesh, records] of buffer) mesh.instances = records
      next = 1 - next
      return buffer
    }
  }
}
