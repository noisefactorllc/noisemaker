// shaders/src/rendering/mesh-instancing.js
//
// Instanced mesh batching, transform/budget validation, negative-determinant
// cull flipping, and RGBA32F instance-stream packing shared across backends.

import { mat4, quat } from '../scene/linalg.js'

export function isInstanceContainer(type) {
  return type === 'replicate' || type === 'iterate' || type === 'scatter' || type === 'echo'
}

export const MAX_INSTANCES_PER_SCENE = 65535
export const MAX_INSTANCE_NESTING_DEPTH = 4
export const MAX_INSTANCED_BATCH_KEYS = 256
export const MAX_INSTANCES_PER_DRAW = 16384
export const PREVIOUS_SURFACE_PREFIX = 'scene_prev_'

/**
 * Resolve the symbolic surface key bound through `frameState.surfaces`
 * (`global_<key>`). Keeps the caller's original `oN` surface name intact while
 * isolating explicit previous-frame reads from current-frame reads.
 * @param {string|null|undefined} surface
 * @param {boolean} [previousFrame=false]
 * @returns {string|null}
 */
export function surfaceBindingKey(surface, previousFrame = false) {
  if (typeof surface !== 'string' || surface.length === 0) return null
  return previousFrame === true ? `${PREVIOUS_SURFACE_PREFIX}${surface}` : surface
}

// Twelve RGBA32F texels (48 floats, 192 bytes) per instance:
//   0..3  worldMatrix columns 0..3
//   4..7  normalMatrix (inverse-transpose of worldMatrix) columns 0..3
//   8     baseColor.rgb, emission
//   9     metallic, roughness, 0, 0
//   10    uvScale.xy, uvOffset.xy
//   11    custom scalar slots s0..s3
export const INSTANCE_TEXELS_PER_RECORD = 12
export const INSTANCE_FLOATS_PER_RECORD = INSTANCE_TEXELS_PER_RECORD * 4
export const INSTANCE_BYTES_PER_RECORD = INSTANCE_FLOATS_PER_RECORD * 4
export const INSTANCE_ROW_GRANULARITY = 16
export const MAX_INSTANCES_PER_ROW = 128

// Default per-frame submitted vertex ceiling across active views before
// expansion/upload refuses unsafe workloads. Callers may supply a tighter cap.
export const DEFAULT_MAX_SUBMITTED_VERTICES = 268435456

export const INSTANCED_MESH_PROGRAM = 'scene_mesh_instanced_gbuf'
export const DEFAULT_INSTANCE_TEXTURE_ID = 'scene_mesh_instances'
export const DEFAULT_COLOR = Object.freeze([1, 1, 1])
export const DEFAULT_UV_SCALE = Object.freeze([1, 1])
export const DEFAULT_UV_OFFSET = Object.freeze([0, 0])

const VALID_CULL_MODES = new Set(['back', 'front', 'none'])
const DEFAULT_POSITION = Object.freeze([0, 0, 0])
const DEFAULT_ROTATION = Object.freeze([0, 0, 0])
const DEFAULT_SCALE = Object.freeze([1, 1, 1])

const _trsQuat = quat.create()
const _trsLocal = mat4.create()
const _scratchWorld = mat4.create()
const _scratchNormal = mat4.create()

// Camera views are rigid. Apply their inverse rotation to the linear part
// only, leaving the authored world position and the source matrix intact.
export function faceBillboard(out, model, view) {
  if (out !== model) mat4.copy(out, model)
  for (let i = 0; i < 12; i += 4) {
    const x = model[i], y = model[i + 1], z = model[i + 2]
    out[i] = view[0] * x + view[1] * y + view[2] * z
    out[i + 1] = view[4] * x + view[5] * y + view[6] * z
    out[i + 2] = view[8] * x + view[9] * y + view[10] * z
  }
  return out
}

function formatIndexPath(indexPath) {
  if (!Array.isArray(indexPath) || indexPath.length === 0) return ''
  return `[${indexPath.join(',')}]`
}

function formatNodeId(nodeId) {
  if (nodeId === undefined || nodeId === null) return 'unnamed'
  if (typeof nodeId === 'string') return nodeId
  return formatValue(nodeId)
}

function formatValue(value) {
  if (typeof value === 'symbol') return value.toString()
  try {
    return String(value)
  } catch {
    return Object.prototype.toString.call(value)
  }
}

function ownProp(obj, key) {
  return obj && typeof obj === 'object' && !Array.isArray(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function isNumericVectorLike(value) {
  return Array.isArray(value) || (
    ArrayBuffer.isView(value) &&
    !(value instanceof DataView) &&
    !(value instanceof BigInt64Array) &&
    !(value instanceof BigUint64Array)
  )
}

function assertBudgetInteger(value, field, minValue) {
  if (!Number.isSafeInteger(value) || value < minValue) {
    throw new SceneInstancingError(
      'ERR_SCENE_INSTANCE_BUDGET',
      `${field} must be a safe integer >= ${minValue}, got ${formatValue(value)}`,
      { field, actual: value }
    )
  }
  return value
}

export class SceneInstancingError extends Error {
  constructor(code, message, details = {}) {
    super(message)
    this.name = 'SceneInstancingError'
    this.code = code
    const info = details && typeof details === 'object' && !Array.isArray(details) ? details : {}
    const field = ownProp(info, 'field')
    const nodeId = ownProp(info, 'nodeId')
    const indexPath = ownProp(info, 'indexPath')
    const limit = ownProp(info, 'limit')
    const actual = ownProp(info, 'actual')
    const location = ownProp(info, 'location')
    if (field !== undefined) this.field = field
    if (nodeId !== undefined) this.nodeId = nodeId
    if (indexPath !== undefined) this.indexPath = indexPath
    if (limit !== undefined) this.limit = limit
    if (actual !== undefined) this.actual = actual
    if (location !== undefined) this.location = location
  }
}

export function checkedAdd(a, b, label = 'count') {
  const safeLabel = formatValue(label)
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a < 0 || b < 0) {
    throw new SceneInstancingError(
      'ERR_SCENE_INSTANCE_BUDGET',
      `Invalid non-negative integer operand for ${safeLabel}: ${formatValue(a)} + ${formatValue(b)}`,
      { field: label }
    )
  }
  if (a > Number.MAX_SAFE_INTEGER - b) {
    throw new SceneInstancingError(
      'ERR_SCENE_INSTANCE_BUDGET',
      `Integer overflow while summing ${safeLabel}`,
      { field: label }
    )
  }
  return a + b
}

export function checkedMultiply(a, b, label = 'count') {
  const safeLabel = formatValue(label)
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a < 0 || b < 0) {
    throw new SceneInstancingError(
      'ERR_SCENE_INSTANCE_BUDGET',
      `Invalid non-negative integer operand for ${safeLabel}: ${formatValue(a)} * ${formatValue(b)}`,
      { field: label }
    )
  }
  if (a === 0 || b === 0) return 0
  if (a > Math.floor(Number.MAX_SAFE_INTEGER / b)) {
    throw new SceneInstancingError(
      'ERR_SCENE_INSTANCE_BUDGET',
      `Integer overflow while multiplying ${safeLabel}`,
      { field: label }
    )
  }
  return a * b
}

export function normalizeCullMode(cullMode, fallback = 'back') {
  const value = cullMode === undefined || cullMode === null ? fallback : cullMode
  if (!VALID_CULL_MODES.has(value)) {
    throw new SceneInstancingError(
      'ERR_SCENE_INSTANCE_RECORD',
      `Invalid cullMode '${formatValue(value)}'; expected 'back', 'front', or 'none'`,
      { field: 'cullMode' }
    )
  }
  return value
}

/**
 * Swap front and back face culling for a mirrored (negative-determinant)
 * transform while keeping two-sided ('none') unchanged.
 * @param {'back'|'front'|'none'} cullMode
 * @returns {'back'|'front'|'none'}
 */
export function flipCullMode(cullMode) {
  const mode = normalizeCullMode(cullMode)
  if (mode === 'back') return 'front'
  if (mode === 'front') return 'back'
  return 'none'
}

/**
 * Determinant of the upper-left 3x3 linear submatrix of a column-major mat4.
 * @param {ArrayLike<number>} m
 * @returns {number}
 */
export function determinant3x3(m) {
  if (!isNumericVectorLike(m) || m.length < 16) return Number.NaN
  if (Array.isArray(m)) {
    for (const i of [0, 1, 2, 4, 5, 6, 8, 9, 10]) {
      if (!Object.hasOwn(m, i)) return Number.NaN
    }
  }
  return (
    m[0] * (m[5] * m[10] - m[6] * m[9]) -
    m[4] * (m[1] * m[10] - m[2] * m[9]) +
    m[8] * (m[1] * m[6] - m[2] * m[5])
  )
}

/**
 * Effective cull mode after checking the sign of the full composed linear
 * transform's determinant.
 * @param {'back'|'front'|'none'} baseCullMode
 * @param {ArrayLike<number>} worldMatrix
 * @returns {'back'|'front'|'none'}
 */
export function effectiveCullMode(baseCullMode, worldMatrix) {
  const mode = normalizeCullMode(baseCullMode)
  const det = determinant3x3(worldMatrix)
  if (!Number.isFinite(det) || det === 0) {
    throw new SceneInstancingError(
      'ERR_SCENE_INSTANCE_TRANSFORM',
      'Instance transform has a singular or non-finite linear part',
      { field: 'worldMatrix' }
    )
  }
  return det < 0 ? flipCullMode(mode) : mode
}

/**
 * Compute texture dimensions for the single growable RGBA32F instance texture.
 * Width is always a multiple of 16 * 12 = 192 texels (3072 bytes = 12 * 256),
 * so every row satisfies WebGPU's 256-byte alignment without padding copies.
 * @param {number} requiredInstances
 * @param {number} [currentCapacity=0]
 * @returns {{ capacity: number, instancesPerRow: number, width: number, height: number, byteLength: number, floatCount: number }}
 */
export function computeInstanceTextureLayout(requiredInstances, currentCapacity = 0) {
  if (!Number.isInteger(requiredInstances) || requiredInstances < 1) {
    throw new SceneInstancingError(
      'ERR_SCENE_INSTANCE_BUDGET',
      `Instance texture requires a positive integer instance count, got ${formatValue(requiredInstances)}`,
      { field: 'instanceCount', actual: requiredInstances }
    )
  }
  if (requiredInstances > MAX_INSTANCES_PER_SCENE) {
    throw new SceneInstancingError(
      'ERR_SCENE_INSTANCE_LIMIT',
      `Scene instance count ${requiredInstances} exceeds the maximum of ${MAX_INSTANCES_PER_SCENE}`,
      { field: 'instanceCount', limit: MAX_INSTANCES_PER_SCENE, actual: requiredInstances }
    )
  }

  let capacity = Number.isInteger(currentCapacity) && currentCapacity >= requiredInstances
    ? currentCapacity
    : INSTANCE_ROW_GRANULARITY

  while (capacity < requiredInstances) {
    capacity *= 2
  }
  // 512 rows * 128 instances/row = 65536 slots, covering MAX_INSTANCES_PER_SCENE (65535).
  const maxAllocatedSlots = MAX_INSTANCES_PER_ROW * 512
  if (capacity > maxAllocatedSlots) capacity = maxAllocatedSlots

  const instancesPerRow = Math.min(MAX_INSTANCES_PER_ROW, Math.max(INSTANCE_ROW_GRANULARITY, capacity))
  const height = Math.ceil(capacity / instancesPerRow)
  const width = instancesPerRow * INSTANCE_TEXELS_PER_RECORD
  const floatCount = width * height * 4
  const byteLength = floatCount * 4

  return {
    capacity: instancesPerRow * height,
    instancesPerRow,
    width,
    height,
    floatCount,
    byteLength
  }
}

/**
 * Pre-allocation scene instancing budget check with checked arithmetic across
 * sibling leaves, nested scope products, de-indexed vertices, and view count.
 *
 * @param {object} spec
 * @param {Array<{ copies?: number, multipliers?: number[], nestingDepth?: number, vertexCount?: number, batchKey?: string, nodeId?: unknown }>} spec.leaves
 * @param {number} [spec.viewCount=1]
 * @param {number} [spec.maxInstances=MAX_INSTANCES_PER_SCENE]
 * @param {number} [spec.maxNestingDepth=MAX_INSTANCE_NESTING_DEPTH]
 * @param {number} [spec.maxBatchKeys=MAX_INSTANCED_BATCH_KEYS]
 * @param {number} [spec.maxSubmittedVertices=DEFAULT_MAX_SUBMITTED_VERTICES]
 * @param {number} [spec.maxInstanceBytes]
 */
export function validateSceneInstancingBudget(spec) {
  const leaves = ownProp(spec, 'leaves')
  if (!Array.isArray(leaves)) {
    throw new SceneInstancingError(
      'ERR_SCENE_INSTANCE_BUDGET',
      'validateSceneInstancingBudget requires a { leaves } array',
      { field: 'leaves' }
    )
  }

  const maxInstances = assertBudgetInteger(ownProp(spec, 'maxInstances') ?? MAX_INSTANCES_PER_SCENE, 'maxInstances', 0)
  const maxNestingDepth = assertBudgetInteger(ownProp(spec, 'maxNestingDepth') ?? MAX_INSTANCE_NESTING_DEPTH, 'maxNestingDepth', 0)
  const maxBatchKeys = assertBudgetInteger(ownProp(spec, 'maxBatchKeys') ?? MAX_INSTANCED_BATCH_KEYS, 'maxBatchKeys', 1)
  const maxSubmittedVertices = assertBudgetInteger(ownProp(spec, 'maxSubmittedVertices') ?? DEFAULT_MAX_SUBMITTED_VERTICES, 'maxSubmittedVertices', 0)
  const maxInstanceBytes = ownProp(spec, 'maxInstanceBytes')
  if (maxInstanceBytes !== undefined) {
    assertBudgetInteger(maxInstanceBytes, 'maxInstanceBytes', 0)
  }
  const viewCount = ownProp(spec, 'viewCount') ?? 1

  if (!Number.isInteger(viewCount) || viewCount < 1) {
    throw new SceneInstancingError(
      'ERR_SCENE_INSTANCE_BUDGET',
      `viewCount must be a positive integer, got ${formatValue(viewCount)}`,
      { field: 'viewCount', actual: viewCount }
    )
  }

  let totalInstances = 0
  let totalVerticesPerView = 0
  const batchKeys = new Set()

  for (let i = 0; i < leaves.length; i++) {
    const leaf = Object.hasOwn(leaves, i) ? leaves[i] : undefined
    if (!leaf || typeof leaf !== 'object' || Array.isArray(leaf)) {
      throw new SceneInstancingError(
        'ERR_SCENE_INSTANCE_BUDGET',
        `Instancing budget leaf at index ${i} must be an object`,
        { field: 'leaves', indexPath: [i] }
      )
    }

    const rawMultipliers = ownProp(leaf, 'multipliers')
    const multipliers = Array.isArray(rawMultipliers) ? rawMultipliers : null
    const leafNodeId = ownProp(leaf, 'nodeId')
    const nestingDepth = ownProp(leaf, 'nestingDepth') ?? (multipliers ? multipliers.length : 1)
    if (!Number.isInteger(nestingDepth) || nestingDepth < 0) {
      throw new SceneInstancingError(
        'ERR_SCENE_INSTANCE_DEPTH',
        `Invalid instance nesting depth ${formatValue(nestingDepth)} on node '${formatNodeId(leafNodeId)}'`,
        { field: 'nestingDepth', nodeId: leafNodeId, actual: nestingDepth, limit: maxNestingDepth }
      )
    }
    if (nestingDepth > maxNestingDepth) {
      throw new SceneInstancingError(
        'ERR_SCENE_INSTANCE_DEPTH',
        `Instancing nesting depth ${nestingDepth} on node '${formatNodeId(leafNodeId)}' exceeds the maximum of ${maxNestingDepth}`,
        { field: 'nestingDepth', nodeId: leafNodeId, actual: nestingDepth, limit: maxNestingDepth }
      )
    }

    let leafCopies = 1
    if (multipliers) {
      for (let d = 0; d < multipliers.length; d++) {
        const count = Object.hasOwn(multipliers, d) ? multipliers[d] : undefined
        if (!Number.isInteger(count) || count < 0) {
          throw new SceneInstancingError(
            'ERR_SCENE_INSTANCE_BUDGET',
            `Invalid copy count ${formatValue(count)} at nesting depth ${d + 1} on node '${formatNodeId(leafNodeId)}'`,
            { field: 'copies', nodeId: leafNodeId, actual: count }
          )
        }
        leafCopies = checkedMultiply(leafCopies, count, 'nested instance count')
        if (leafCopies > maxInstances) {
          throw new SceneInstancingError(
            'ERR_SCENE_INSTANCE_LIMIT',
            `Expanded instance count ${leafCopies} on node '${formatNodeId(leafNodeId)}' exceeds the scene limit of ${maxInstances}`,
            { field: 'instanceCount', nodeId: leafNodeId, limit: maxInstances, actual: leafCopies }
          )
        }
      }
    } else {
      const copies = ownProp(leaf, 'copies') ?? 0
      if (!Number.isInteger(copies) || copies < 0) {
        throw new SceneInstancingError(
          'ERR_SCENE_INSTANCE_BUDGET',
          `Invalid copy count ${formatValue(copies)} on node '${formatNodeId(leafNodeId)}'`,
          { field: 'copies', nodeId: leafNodeId, actual: copies }
        )
      }
      leafCopies = copies
    }

    totalInstances = checkedAdd(totalInstances, leafCopies, 'scene instance count')
    if (totalInstances > maxInstances) {
      throw new SceneInstancingError(
        'ERR_SCENE_INSTANCE_LIMIT',
        `Scene instance count ${totalInstances} exceeds the maximum of ${maxInstances}`,
        { field: 'instanceCount', nodeId: leafNodeId, limit: maxInstances, actual: totalInstances }
      )
    }

    const leafBatchKey = ownProp(leaf, 'batchKey')
    if (leafCopies > 0 && leafBatchKey !== undefined) {
      batchKeys.add(formatValue(leafBatchKey))
      if (batchKeys.size > maxBatchKeys) {
        throw new SceneInstancingError(
          'ERR_SCENE_INSTANCE_BATCH_KEYS',
          `Scene instanced batch key count ${batchKeys.size} exceeds the maximum of ${maxBatchKeys}`,
          { field: 'batchKeys', nodeId: leafNodeId, limit: maxBatchKeys, actual: batchKeys.size }
        )
      }
    }

    const vertexCount = ownProp(leaf, 'vertexCount') ?? 0
    if (!Number.isInteger(vertexCount) || vertexCount < 0) {
      throw new SceneInstancingError(
        'ERR_SCENE_INSTANCE_BUDGET',
        `Invalid de-indexed vertex count ${formatValue(vertexCount)} on node '${formatNodeId(leafNodeId)}'`,
        { field: 'vertexCount', nodeId: leafNodeId, actual: vertexCount }
      )
    }
    const leafVertices = checkedMultiply(leafCopies, vertexCount, 'submitted vertex count')
    totalVerticesPerView = checkedAdd(totalVerticesPerView, leafVertices, 'submitted vertex count')
  }

  const totalSubmittedVertices = checkedMultiply(totalVerticesPerView, viewCount, 'multi-view submitted vertex count')
  if (totalSubmittedVertices > maxSubmittedVertices) {
    throw new SceneInstancingError(
      'ERR_SCENE_INSTANCE_BUDGET',
      `Submitted instanced vertex workload ${totalSubmittedVertices} (${totalVerticesPerView} vertices/view x ${viewCount} views) exceeds budget ${maxSubmittedVertices}`,
      { field: 'submittedVertices', limit: maxSubmittedVertices, actual: totalSubmittedVertices }
    )
  }

  const requiredBytes = totalInstances > 0
    ? computeInstanceTextureLayout(totalInstances).byteLength
    : 0

  if (maxInstanceBytes !== undefined && requiredBytes > maxInstanceBytes) {
    throw new SceneInstancingError(
      'ERR_SCENE_INSTANCE_BUDGET',
      `Instance texture size ${requiredBytes} bytes exceeds budget ${maxInstanceBytes} bytes`,
      { field: 'instanceBytes', limit: maxInstanceBytes, actual: requiredBytes }
    )
  }

  return {
    totalInstances,
    batchKeyCount: batchKeys.size,
    totalVerticesPerView,
    totalSubmittedVertices,
    requiredBytes
  }
}

export function readFiniteVec(value, length, fallback, field, nodeId, indexPath) {
  if (value === undefined || value === null) return fallback
  if (!Array.isArray(value) && !(value instanceof Float32Array) && !(value instanceof Float64Array)) {
    throw new SceneInstancingError(
      'ERR_SCENE_INSTANCE_RECORD',
      `Instance '${formatNodeId(nodeId)}'${formatIndexPath(indexPath)} field '${field}' must be a length-${length} numeric vector`,
      { field, nodeId, indexPath }
    )
  }
  if (value.length !== length) {
    throw new SceneInstancingError(
      'ERR_SCENE_INSTANCE_RECORD',
      `Instance '${formatNodeId(nodeId)}'${formatIndexPath(indexPath)} field '${field}' expects ${length} components, got ${value.length}`,
      { field, nodeId, indexPath }
    )
  }
  const isArr = Array.isArray(value)
  for (let i = 0; i < length; i++) {
    const n = isArr && !Object.hasOwn(value, i) ? undefined : value[i]
    if (typeof n !== 'number' || !Number.isFinite(n) || !Number.isFinite(Math.fround(n))) {
      throw new SceneInstancingError(
        'ERR_SCENE_INSTANCE_RECORD',
        `Instance '${formatNodeId(nodeId)}'${formatIndexPath(indexPath)} field '${field}[${i}]' must be a finite float32 number`,
        { field: `${field}[${i}]`, nodeId, indexPath }
      )
    }
  }
  return value
}

export function readBoundedScalar(value, fallback, min, max, field, nodeId, indexPath) {
  if (value === undefined || value === null) return fallback
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isFinite(Math.fround(value))) {
    throw new SceneInstancingError(
      'ERR_SCENE_INSTANCE_RECORD',
      `Instance '${formatNodeId(nodeId)}'${formatIndexPath(indexPath)} field '${field}' must be a finite float32 number`,
      { field, nodeId, indexPath }
    )
  }
  return Math.min(max, Math.max(min, value))
}

function readScalars(value, nodeId, indexPath) {
  if (value === undefined || value === null) return [0, 0, 0, 0]
  if (!Array.isArray(value) && !(value instanceof Float32Array) && !(value instanceof Float64Array)) {
    throw new SceneInstancingError(
      'ERR_SCENE_INSTANCE_RECORD',
      `Instance '${formatNodeId(nodeId)}'${formatIndexPath(indexPath)} field 'scalars' must be a numeric array of length 0..4`,
      { field: 'scalars', nodeId, indexPath }
    )
  }
  if (value.length > 4) {
    throw new SceneInstancingError(
      'ERR_SCENE_INSTANCE_RECORD',
      `Instance '${formatNodeId(nodeId)}'${formatIndexPath(indexPath)} field 'scalars' accepts at most 4 values, got ${value.length}`,
      { field: 'scalars', nodeId, indexPath, limit: 4, actual: value.length }
    )
  }
  const out = [0, 0, 0, 0]
  const isArr = Array.isArray(value)
  for (let i = 0; i < value.length; i++) {
    const n = isArr && !Object.hasOwn(value, i) ? undefined : value[i]
    if (typeof n !== 'number' || !Number.isFinite(n) || !Number.isFinite(Math.fround(n))) {
      throw new SceneInstancingError(
        'ERR_SCENE_INSTANCE_RECORD',
        `Instance '${formatNodeId(nodeId)}'${formatIndexPath(indexPath)} field 'scalars[${i}]' must be finite`,
        { field: `scalars[${i}]`, nodeId, indexPath }
      )
    }
    out[i] = n
  }
  return out
}

export function instanceRecordAt(instances, k, nodeId) {
  const record = Object.hasOwn(instances, k) ? instances[k] : undefined
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    const indexPath = [k]
    throw new SceneInstancingError(
      'ERR_SCENE_INSTANCE_RECORD',
      `Instance record '${formatNodeId(nodeId)}'${formatIndexPath(indexPath)} must be an object`,
      { field: 'instances', nodeId, indexPath }
    )
  }
  return record
}

export function composeWorldMatrix(out, nodeWorldMatrix, record, nodeId, indexPath) {
  const wm = ownProp(record, 'worldMatrix')
  if (wm !== undefined && wm !== null) {
    if (!isNumericVectorLike(wm) || wm.length !== 16) {
      throw new SceneInstancingError(
        'ERR_SCENE_INSTANCE_TRANSFORM',
        `Instance '${formatNodeId(nodeId)}'${formatIndexPath(indexPath)} worldMatrix must have 16 elements`,
        { field: 'worldMatrix', nodeId, indexPath }
      )
    }
    const isArr = Array.isArray(wm)
    for (let i = 0; i < 16; i++) {
      const v = isArr && !Object.hasOwn(wm, i) ? undefined : wm[i]
      if (typeof v !== 'number' || !Number.isFinite(v) || !Number.isFinite(Math.fround(v))) {
        throw new SceneInstancingError(
          'ERR_SCENE_INSTANCE_TRANSFORM',
          `Instance '${formatNodeId(nodeId)}'${formatIndexPath(indexPath)} worldMatrix[${i}] is non-finite`,
          { field: 'worldMatrix', nodeId, indexPath }
        )
      }
      out[i] = v
    }
    return out
  }

  // Validate parent node world matrix first.
  if (!isNumericVectorLike(nodeWorldMatrix) || nodeWorldMatrix.length !== 16) {
    throw new SceneInstancingError(
      'ERR_SCENE_INSTANCE_TRANSFORM',
      `Node '${formatNodeId(nodeId)}'${formatIndexPath(indexPath)} returned an invalid world matrix`,
      { field: 'worldMatrix', nodeId, indexPath }
    )
  }
  const isNodeArr = Array.isArray(nodeWorldMatrix)
  for (let i = 0; i < 16; i++) {
    const v = isNodeArr && !Object.hasOwn(nodeWorldMatrix, i) ? undefined : nodeWorldMatrix[i]
    if (typeof v !== 'number' || !Number.isFinite(v) || !Number.isFinite(Math.fround(v))) {
      throw new SceneInstancingError(
        'ERR_SCENE_INSTANCE_TRANSFORM',
        `Node '${formatNodeId(nodeId)}'${formatIndexPath(indexPath)} worldMatrix[${i}] is non-finite`,
        { field: 'worldMatrix', nodeId, indexPath }
      )
    }
  }

  const position = ownProp(record, 'position')
  const rotation = ownProp(record, 'rotation')
  const scaleValue = ownProp(record, 'scale')
  if (position === undefined && rotation === undefined && scaleValue === undefined) {
    return mat4.copy(out, nodeWorldMatrix)
  }

  const pos = readFiniteVec(position, 3, DEFAULT_POSITION, 'position', nodeId, indexPath)
  const rot = readFiniteVec(rotation, 3, DEFAULT_ROTATION, 'rotation', nodeId, indexPath)
  const scaleRaw = typeof scaleValue === 'number' ? [scaleValue, scaleValue, scaleValue] : scaleValue
  const scale = readFiniteVec(scaleRaw, 3, DEFAULT_SCALE, 'scale', nodeId, indexPath)

  quat.fromEuler(_trsQuat, rot[0], rot[1], rot[2])
  mat4.fromRotationTranslationScale(_trsLocal, _trsQuat, pos, scale)
  mat4.multiply(out, nodeWorldMatrix, _trsLocal)
  return out
}

/**
 * Validate a composed world matrix and write its float32 inverse-transpose
 * normal matrix into `normalMatrixOut`.
 * @param {Float32Array} worldMatrix
 * @param {Float32Array} normalMatrixOut
 * @param {{ nodeId?: unknown, indexPath?: number[] }} [context]
 * @returns {{ det3: number, negativeDeterminant: boolean }}
 */
export function validateInstanceTransform(worldMatrix, normalMatrixOut, context = {}) {
  const ctx = context && typeof context === 'object' && !Array.isArray(context) ? context : {}
  const nodeId = ownProp(ctx, 'nodeId')
  const indexPath = ownProp(ctx, 'indexPath')
  if (!isNumericVectorLike(normalMatrixOut) || normalMatrixOut.length < 16) {
    throw new SceneInstancingError(
      'ERR_SCENE_INSTANCE_TRANSFORM',
      `Instance '${formatNodeId(nodeId)}'${formatIndexPath(indexPath)} normalMatrixOut must have at least 16 elements`,
      { field: 'normalMatrix', nodeId, indexPath }
    )
  }
  if (!isNumericVectorLike(worldMatrix) || worldMatrix.length !== 16) {
    throw new SceneInstancingError(
      'ERR_SCENE_INSTANCE_TRANSFORM',
      `Instance '${formatNodeId(nodeId)}'${formatIndexPath(indexPath)} worldMatrix must have 16 elements`,
      { field: 'worldMatrix', nodeId, indexPath }
    )
  }
  const isArr = Array.isArray(worldMatrix)
  for (let i = 0; i < 16; i++) {
    const v = isArr && !Object.hasOwn(worldMatrix, i) ? undefined : worldMatrix[i]
    if (typeof v !== 'number' || !Number.isFinite(v) || !Number.isFinite(Math.fround(v))) {
      throw new SceneInstancingError(
        'ERR_SCENE_INSTANCE_TRANSFORM',
        `Instance '${formatNodeId(nodeId)}'${formatIndexPath(indexPath)} worldMatrix[${i}] is non-finite`,
        { field: 'worldMatrix', nodeId, indexPath }
      )
    }
  }

  const det3 = determinant3x3(worldMatrix)
  if (!Number.isFinite(det3) || det3 === 0) {
    throw new SceneInstancingError(
      'ERR_SCENE_INSTANCE_TRANSFORM',
      `Instance '${formatNodeId(nodeId)}'${formatIndexPath(indexPath)} has a singular world transform (det3=${det3}); zero scale or degenerate axes are refused`,
      { field: 'worldMatrix', nodeId, indexPath }
    )
  }

  if (!mat4.invert(normalMatrixOut, worldMatrix)) {
    throw new SceneInstancingError(
      'ERR_SCENE_INSTANCE_TRANSFORM',
      `Instance '${formatNodeId(nodeId)}'${formatIndexPath(indexPath)} world transform is not invertible in float32`,
      { field: 'worldMatrix', nodeId, indexPath }
    )
  }
  mat4.transpose(normalMatrixOut, normalMatrixOut)
  for (let i = 0; i < 16; i++) {
    if (!Number.isFinite(normalMatrixOut[i])) {
      throw new SceneInstancingError(
        'ERR_SCENE_INSTANCE_TRANSFORM',
        `Instance '${formatNodeId(nodeId)}'${formatIndexPath(indexPath)} inverse-transpose normal matrix overflowed float32`,
        { field: 'normalMatrix', nodeId, indexPath }
      )
    }
  }

  return { det3, negativeDeterminant: det3 < 0 }
}

/**
 * Validate, group, and pack instanced mesh entries into one flat RGBA32F
 * texture buffer and a list of draw slices split at MAX_INSTANCES_PER_DRAW.
 *
 * Validation completes before any destination buffer mutation or GPU upload.
 * Within each base batch group (geometry + shader + albedo texture + reflector
 * mode + optional per-instance cull override), positive-determinant records
 * are packed contiguously ahead of negative-determinant records. That allows a
 * two-sided ('none') secondary view (such as planar reflection) to draw the
 * entire group from the exact same uploaded texture without re-packing.
 *
 * @param {Array<{ node: object, handle: object, material: object, instances: object[] }>} entries
 * @param {object} [options]
 */
export function planInstancedBatches(entries, options = {}) {
  if (!Array.isArray(entries)) {
    throw new SceneInstancingError(
      'ERR_SCENE_INSTANCE_RECORD',
      'planInstancedBatches requires an entries array',
      { field: 'entries' }
    )
  }
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new SceneInstancingError(
      'ERR_SCENE_INSTANCE_RECORD',
      'planInstancedBatches options must be a plain object',
      { field: 'options' }
    )
  }
  const baseCullMode = normalizeCullMode(ownProp(options, 'cullMode'), 'back')
  const clipEnabled = ownProp(options, 'clipEnabled') ? 1 : 0
  const viewCount = assertBudgetInteger(ownProp(options, 'viewCount') ?? 1, 'viewCount', 1)
  const maxSubmittedVertices = assertBudgetInteger(ownProp(options, 'maxSubmittedVertices') ?? DEFAULT_MAX_SUBMITTED_VERTICES, 'maxSubmittedVertices', 0)
  const currentCapacity = ownProp(options, 'currentCapacity') ?? 0
  const reusableBuffer = ownProp(options, 'reusableBuffer') ?? null

  const groups = new Map()
  const activeBatchKeys = new Set()
  const strictCullBatchKeys = new Set()

  let totalInstances = 0
  let totalVerticesPerView = 0

  for (let e = 0; e < entries.length; e++) {
    const entry = Object.hasOwn(entries, e) ? entries[e] : undefined
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new SceneInstancingError(
        'ERR_SCENE_INSTANCE_RECORD',
        `Instanced batch entry at index ${e} must be an object`,
        { field: 'entries', indexPath: [e] }
      )
    }
    const node = ownProp(entry, 'node')
    const handle = ownProp(entry, 'handle')
    const material = ownProp(entry, 'material')
    const instances = ownProp(entry, 'instances')
    const areaLights = ownProp(entry, 'areaLights')
    if (!Array.isArray(instances) || instances.length === 0) continue
    if (!node || typeof node !== 'object' || Array.isArray(node) || typeof node.getWorldMatrix !== 'function') {
      throw new SceneInstancingError(
        'ERR_SCENE_INSTANCE_RECORD',
        `Instanced batch entry at index ${e} requires a node with getWorldMatrix()`,
        { field: 'node', indexPath: [e] }
      )
    }
    if (!handle || typeof handle !== 'object' || Array.isArray(handle)) {
      throw new SceneInstancingError(
        'ERR_SCENE_INSTANCE_RECORD',
        `Instanced batch entry at index ${e} requires a mesh handle object`,
        { field: 'handle', nodeId: node.id, indexPath: [e] }
      )
    }
    if (!material || typeof material !== 'object' || Array.isArray(material)) {
      throw new SceneInstancingError(
        'ERR_SCENE_INSTANCE_RECORD',
        `Instanced batch entry at index ${e} requires a material object`,
        { field: 'material', nodeId: node.id, indexPath: [e] }
      )
    }

    const deform = ownProp(node, 'deform')
    const deformationKey = deform ? '\0' + JSON.stringify(deform) : ''
    const nodeWorldMatrix = node.getWorldMatrix()
    const billboardView = ownProp(entry, 'billboardView')
    const twoSided = ownProp(entry, 'twoSided')
    const nodeBaseColor = ownProp(material, 'baseColor') ?? DEFAULT_COLOR
    const nodeUvScale = ownProp(material, 'uvScale') ?? DEFAULT_UV_SCALE
    const nodeUvOffset = ownProp(material, 'uvOffset') ?? DEFAULT_UV_OFFSET
    const nodeMetallic = ownProp(material, 'metallic') ?? 0
    const nodeRoughness = ownProp(material, 'roughness') ?? 1
    const nodeEmission = ownProp(material, 'emission') ?? 0
    const nodeAlbedoSurface = ownProp(material, 'albedoSurface')
    const nodePreviousFrame = ownProp(material, 'previousFrame') === true
    const blend = ownProp(material, 'blend')
    let previousRun = null
    let runStart = 0
    const nodeNestingDepth = ownProp(node, 'instanceNestingDepth')
    const reflectorMode = ownProp(node, 'planarReflection') ? 'reflector' : 'mesh'
    const reflectorClipMode = `${reflectorMode}:${clipEnabled ? 'clipped' : 'unclipped'}`

    if (nodeNestingDepth !== undefined) {
      if (!Number.isInteger(nodeNestingDepth) || nodeNestingDepth < 0 || nodeNestingDepth > MAX_INSTANCE_NESTING_DEPTH) {
        throw new SceneInstancingError(
          'ERR_SCENE_INSTANCE_DEPTH',
          `Instancing nesting depth ${formatValue(nodeNestingDepth)} on node '${formatNodeId(node.id)}' exceeds the maximum of ${MAX_INSTANCE_NESTING_DEPTH}`,
          { field: 'nestingDepth', nodeId: node.id, limit: MAX_INSTANCE_NESTING_DEPTH, actual: nodeNestingDepth }
        )
      }
    }

    const nextTotal = checkedAdd(totalInstances, instances.length, 'scene instance count')
    if (nextTotal > MAX_INSTANCES_PER_SCENE) {
      throw new SceneInstancingError(
        'ERR_SCENE_INSTANCE_LIMIT',
        `Scene instance count ${nextTotal} exceeds the maximum of ${MAX_INSTANCES_PER_SCENE}`,
        { field: 'instanceCount', nodeId: node.id, limit: MAX_INSTANCES_PER_SCENE, actual: nextTotal }
      )
    }

    const entryVertices = checkedMultiply(instances.length, handle.vertexCount, 'submitted vertex count')
    totalVerticesPerView = checkedAdd(totalVerticesPerView, entryVertices, 'submitted vertex count')
    const submittedCheck = checkedMultiply(totalVerticesPerView, viewCount, 'multi-view submitted vertex count')
    if (submittedCheck > maxSubmittedVertices) {
      throw new SceneInstancingError(
        'ERR_SCENE_INSTANCE_BUDGET',
        `Submitted instanced vertex workload ${submittedCheck} exceeds budget ${maxSubmittedVertices}`,
        { field: 'submittedVertices', nodeId: node.id, limit: maxSubmittedVertices, actual: submittedCheck }
      )
    }

    for (let k = 0; k < instances.length; k++) {
      const record = instanceRecordAt(instances, k, node.id)
      const rawIndexPath = ownProp(record, 'indexPath')
      const indexPath = Array.isArray(rawIndexPath) ? rawIndexPath : [k]

      const rawNestingDepth = ownProp(record, 'nestingDepth')
      const depth = rawNestingDepth ?? (Array.isArray(rawIndexPath) ? rawIndexPath.length : (nodeNestingDepth ?? 1))
      if (!Number.isInteger(depth) || depth < 0 || depth > MAX_INSTANCE_NESTING_DEPTH) {
        throw new SceneInstancingError(
          'ERR_SCENE_INSTANCE_DEPTH',
          `Instance '${formatNodeId(node.id)}'${formatIndexPath(indexPath)} nesting depth ${formatValue(depth)} exceeds the maximum of ${MAX_INSTANCE_NESTING_DEPTH}`,
          { field: 'nestingDepth', nodeId: node.id, indexPath, limit: MAX_INSTANCE_NESTING_DEPTH, actual: depth }
        )
      }

      composeWorldMatrix(_scratchWorld, nodeWorldMatrix, record, node.id, indexPath)
      if (billboardView) faceBillboard(_scratchWorld, _scratchWorld, billboardView)
      const { negativeDeterminant } = validateInstanceTransform(_scratchWorld, _scratchNormal, {
        nodeId: node.id,
        indexPath
      })

      const baseColor = readFiniteVec(ownProp(record, 'baseColor'), 3, nodeBaseColor, 'baseColor', node.id, indexPath)
      const uvScale = readFiniteVec(ownProp(record, 'uvScale'), 2, nodeUvScale, 'uvScale', node.id, indexPath)
      const uvOffset = readFiniteVec(ownProp(record, 'uvOffset'), 2, nodeUvOffset, 'uvOffset', node.id, indexPath)
      const metallic = readBoundedScalar(ownProp(record, 'metallic'), nodeMetallic, 0, 1, 'metallic', node.id, indexPath)
      const roughness = readBoundedScalar(ownProp(record, 'roughness'), nodeRoughness, 0.045, 1, 'roughness', node.id, indexPath)
      const emission = readBoundedScalar(ownProp(record, 'emission'), nodeEmission, 0, Number.POSITIVE_INFINITY, 'emission', node.id, indexPath)
      const scalars = readScalars(ownProp(record, 'scalars'), node.id, indexPath)

      const rawMaterialShader = ownProp(record, 'materialShader')
      const materialShader = typeof rawMaterialShader === 'string' && rawMaterialShader.length > 0
        ? rawMaterialShader
        : INSTANCED_MESH_PROGRAM
      const rawAlbedoSurface = ownProp(record, 'albedoSurface')
      const rawPreviousFrame = ownProp(record, 'previousFrame')
      const albedoSurface = rawAlbedoSurface !== undefined
        ? (typeof rawAlbedoSurface === 'string' && rawAlbedoSurface.length > 0 ? rawAlbedoSurface : null)
        : nodeAlbedoSurface
      const albedoPreviousFrame = albedoSurface !== null && (
        rawPreviousFrame !== undefined
          ? rawPreviousFrame === true
          : (rawAlbedoSurface === undefined && nodePreviousFrame)
      )
      const albedoSurfaceKey = surfaceBindingKey(albedoSurface, albedoPreviousFrame)
      const rawCullMode = twoSided ? 'none' : ownProp(record, 'cullMode')
      const recordCullOverride = rawCullMode !== undefined && rawCullMode !== null
        ? normalizeCullMode(rawCullMode)
        : null
      const effectiveBaseCull = baseCullMode === 'none'
        ? 'none'
        : (recordCullOverride ?? baseCullMode)
      const cullForDraw = negativeDeterminant ? flipCullMode(effectiveBaseCull) : effectiveBaseCull

      const strictBaseCull = recordCullOverride ?? 'back'
      const strictEffectiveCull = negativeDeterminant ? flipCullMode(strictBaseCull) : strictBaseCull

      let groupKey = `${handle.meshId}${deformationKey}\0${materialShader}\0${albedoSurfaceKey ?? ''}\0${reflectorMode}\0${recordCullOverride ?? ''}`
      const activeBatchKey = `${handle.meshId}${deformationKey}\0${materialShader}\0${albedoSurfaceKey ?? ''}\0${cullForDraw}\0${reflectorClipMode}`
      const strictBatchKey = `${handle.meshId}${deformationKey}\0${materialShader}\0${albedoSurfaceKey ?? ''}\0${strictEffectiveCull}\0${reflectorClipMode}`

      // Only consecutive copies with identical state can share a forward
      // draw. Grouping by winding or geometry across a gap changes the image.
      let opacity
      if (blend) {
        opacity = readBoundedScalar(ownProp(record, 'opacity'), blend.opacity, 0, 1, 'opacity', node.id, indexPath)
        const run = `${groupKey}:${negativeDeterminant}:${opacity}`
        if (run !== previousRun) runStart = k
        previousRun = run
        groupKey += `\0forward:${e}:${runStart}`
      }
      activeBatchKeys.add(blend ? groupKey : activeBatchKey)
      strictCullBatchKeys.add(strictBatchKey)
      const effectiveKeyCount = Math.max(activeBatchKeys.size, strictCullBatchKeys.size)
      if (effectiveKeyCount > MAX_INSTANCED_BATCH_KEYS) {
        throw new SceneInstancingError(
          'ERR_SCENE_INSTANCE_BATCH_KEYS',
          `Scene instanced batch key count ${effectiveKeyCount} exceeds the maximum of ${MAX_INSTANCED_BATCH_KEYS}`,
          { field: 'batchKeys', nodeId: node.id, indexPath, limit: MAX_INSTANCED_BATCH_KEYS, actual: effectiveKeyCount }
        )
      }

      let group = groups.get(groupKey)
      if (!group) {
        group = {
          groupKey,
          deformationKey,
          ...(deform && { deform }),
          ...(blend && { forward: { node, opacity } }),
          handle,
          materialShader,
          albedoSurface,
          previousFrame: albedoPreviousFrame,
          reflectorMode,
          reflectorClipMode,
          recordCullOverride,
          positive: [],
          negative: []
        }
        groups.set(groupKey, group)
      }

      // Copy validated 48-float record payload so packing needs no second matrix invert.
      const packedRecord = new Float32Array(INSTANCE_FLOATS_PER_RECORD)
      packedRecord.set(_scratchWorld, 0)
      packedRecord.set(_scratchNormal, 16)
      packedRecord[32] = baseColor[0]
      packedRecord[33] = baseColor[1]
      packedRecord[34] = baseColor[2]
      // Emission below 0 marks an area light of gi().
      packedRecord[35] = areaLights && areaLights[k] ? -emission : emission
      packedRecord[36] = metallic
      packedRecord[37] = roughness
      packedRecord[38] = 0
      packedRecord[39] = 0
      packedRecord[40] = uvScale[0]
      packedRecord[41] = uvScale[1]
      packedRecord[42] = uvOffset[0]
      packedRecord[43] = uvOffset[1]
      packedRecord[44] = scalars[0]
      packedRecord[45] = scalars[1]
      packedRecord[46] = scalars[2]
      packedRecord[47] = scalars[3]

      if (negativeDeterminant) group.negative.push(packedRecord)
      else group.positive.push(packedRecord)
    }

    totalInstances = nextTotal
  }

  if (totalInstances === 0) {
    return {
      draws: [],
      totalInstances: 0,
      batchKeyCount: 0,
      layout: null,
      packedData: null,
      submittedVertices: 0
    }
  }

  // All validation succeeded. Allocate or reuse destination buffer and pack.
  const layout = computeInstanceTextureLayout(totalInstances, currentCapacity)
  const reused = reusableBuffer instanceof Float32Array && reusableBuffer.length === layout.floatCount
  const packedData = reused ? reusableBuffer : new Float32Array(layout.floatCount)
  let dirty = !reused || ownProp(options, 'forceUpload') === true || ownProp(options, 'previousCount') !== totalInstances

  let slotCursor = 0
  const { instancesPerRow, width } = layout

  const writeRecordAtSlot = (slot, recordFloats) => {
    const row = Math.floor(slot / instancesPerRow)
    const colBase = (slot % instancesPerRow) * INSTANCE_TEXELS_PER_RECORD
    const offset = (row * width + colBase) * 4
    if (!dirty) {
      for (let j = 0; j < INSTANCE_FLOATS_PER_RECORD; j++) {
        if (packedData[offset + j] !== recordFloats[j]) {
          dirty = true
          break
        }
      }
    }
    packedData.set(recordFloats, offset)
  }

  const packedGroups = []
  for (const group of groups.values()) {
    packedGroups.push({
      ...(group.forward && { forward: group.forward }),
      handle: group.handle,
      deformationKey: group.deformationKey,
      ...(group.deform && { deform: group.deform }),
      materialShader: group.materialShader,
      albedoSurface: group.albedoSurface,
      previousFrame: group.previousFrame,
      reflectorMode: group.reflectorMode,
      recordCullOverride: group.recordCullOverride,
      start: slotCursor,
      positive: group.positive.length,
      negative: group.negative.length
    })
    for (let i = 0; i < group.positive.length; i++) {
      writeRecordAtSlot(slotCursor++, group.positive[i])
    }
    for (let i = 0; i < group.negative.length; i++) {
      writeRecordAtSlot(slotCursor++, group.negative[i])
    }
  }

  return {
    draws: instancedDraws(packedGroups, baseCullMode, clipEnabled),
    groups: packedGroups,
    totalInstances,
    batchKeyCount: activeBatchKeys.size,
    layout,
    packedData,
    dirty,
    submittedVertices: checkedMultiply(totalVerticesPerView, viewCount, 'multi-view submitted vertex count')
  }
}

/**
 * The draws of one view from the groups of planInstancedBatches().
 *
 * The rows of the groups do not depend on the view. Its cull mode and its clip
 * plane only decide which draws it needs, so all views of a frame share one plan.
 * @param {object[]} groups
 * @param {'back'|'front'|'none'} baseCullMode
 * @param {number|boolean} clipEnabled
 * @returns {object[]}
 */
export function instancedDraws(groups, baseCullMode, clipEnabled) {
  const draws = []
  const push = (group, start, count, cullMode) => {
    const previousFrame = group.previousFrame === true
    const albedoKey = surfaceBindingKey(group.albedoSurface, previousFrame) ?? ''
    const batchKey = `${group.handle.meshId}${group.deformationKey ?? ''}\0${group.materialShader}\0${albedoKey}\0${cullMode}\0${group.reflectorMode}:${clipEnabled ? 'clipped' : 'unclipped'}`
    for (let done = 0; done < count; done += MAX_INSTANCES_PER_DRAW) {
      draws.push({
        batchKey,
        ...(group.forward && { forward: group.forward }),
        handle: group.handle,
        program: group.materialShader,
        ...(group.deform && { deform: group.deform }),
        albedoSurface: group.albedoSurface,
        ...(previousFrame && { previousFrame: true }),
        cullMode,
        instanceOffset: start + done,
        instanceCount: Math.min(count - done, MAX_INSTANCES_PER_DRAW)
      })
    }
  }
  for (const group of groups) {
    const cullMode = baseCullMode === 'none' ? 'none' : (group.recordCullOverride ?? baseCullMode)
    if (cullMode === 'none') {
      push(group, group.start, group.positive + group.negative, 'none')
    } else {
      push(group, group.start, group.positive, cullMode)
      push(group, group.start + group.positive, group.negative, flipCullMode(cullMode))
    }
  }
  return draws
}
