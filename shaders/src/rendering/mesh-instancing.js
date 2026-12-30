// shaders/src/rendering/mesh-instancing.js
//
// Instanced mesh batching, transform/budget validation, negative-determinant
// cull flipping, and RGBA32F instance-stream packing shared across backends.

import { mat4, quat } from '../scene/linalg.js'
import { isVectorLike } from '../scene/node.js'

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

const MAP_GET = Map.prototype.get
const MAP_SET = Map.prototype.set
const SET_ADD = Set.prototype.add
const SET_SIZE = Object.getOwnPropertyDescriptor(Set.prototype, 'size').get
const VALID_CULL_MODES = new Set()
SET_ADD.call(VALID_CULL_MODES, 'back')
SET_ADD.call(VALID_CULL_MODES, 'front')
SET_ADD.call(VALID_CULL_MODES, 'none')
const DEFAULT_POSITION = Object.freeze([0, 0, 0])
const DEFAULT_ROTATION = Object.freeze([0, 0, 0])
const DEFAULT_SCALE = Object.freeze([1, 1, 1])

const _trsQuat = new Float32Array(4)
_trsQuat[3] = 1
const _trsLocal = new Float32Array(16)
const MAP_VALUES = Map.prototype.values
const SET_HAS = Set.prototype.has

function safeArrayLength(value) {
  if (!Array.isArray(value)) return -1
  const length = value.length
  return Number.isSafeInteger(length) && length >= 0 && length <= 0xffffffff ? length : -1
}

function appendOwnArrayItem(list, item) {
  Object.defineProperty(list, list.length, {
    __proto__: null,
    value: item,
    writable: true,
    enumerable: true,
    configurable: true
  })
}

function readMatrixSlot(matrix, isArr, typedLen, index) {
  if (isArr) return Object.hasOwn(matrix, index) ? matrix[index] : undefined
  if (typedLen >= 0) return index < typedLen ? TYPED_ARRAY_AT.call(matrix, index) : undefined
  return matrix[index]
}

// Camera views are rigid. Apply their inverse rotation to the linear part
// only, leaving the authored world position and the source matrix intact.
export function faceBillboard(out, model, view) {
  const viewIsArr = Array.isArray(view)
  const viewTyped = !viewIsArr ? inspectTypedArray(view) : null
  const viewTypedLen = viewTyped && viewTyped.match && viewTyped.valid ? viewTyped.length : -1
  const v0 = readMatrixSlot(view, viewIsArr, viewTypedLen, 0)
  const v1 = readMatrixSlot(view, viewIsArr, viewTypedLen, 1)
  const v2 = readMatrixSlot(view, viewIsArr, viewTypedLen, 2)
  const v4 = readMatrixSlot(view, viewIsArr, viewTypedLen, 4)
  const v5 = readMatrixSlot(view, viewIsArr, viewTypedLen, 5)
  const v6 = readMatrixSlot(view, viewIsArr, viewTypedLen, 6)
  const v8 = readMatrixSlot(view, viewIsArr, viewTypedLen, 8)
  const v9 = readMatrixSlot(view, viewIsArr, viewTypedLen, 9)
  const v10 = readMatrixSlot(view, viewIsArr, viewTypedLen, 10)

  const modelIsArr = Array.isArray(model)
  const modelTyped = !modelIsArr ? inspectTypedArray(model) : null
  const modelTypedLen = modelTyped && modelTyped.match && modelTyped.valid ? modelTyped.length : -1

  for (let i = 0; i < 12; i += 4) {
    const x = readMatrixSlot(model, modelIsArr, modelTypedLen, i)
    const y = readMatrixSlot(model, modelIsArr, modelTypedLen, i + 1)
    const z = readMatrixSlot(model, modelIsArr, modelTypedLen, i + 2)
    out[i] = v0 * x + v1 * y + v2 * z
    out[i + 1] = v4 * x + v5 * y + v6 * z
    out[i + 2] = v8 * x + v9 * y + v10 * z
    if (out !== model) {
      out[i + 3] = readMatrixSlot(model, modelIsArr, modelTypedLen, i + 3)
    }
  }
  if (out !== model) {
    for (let i = 12; i < 16; i++) {
      out[i] = readMatrixSlot(model, modelIsArr, modelTypedLen, i)
    }
  }
  return out
}

function formatIndexPath(indexPath) {
  const length = Array.isArray(indexPath) ? indexPath.length : 0
  if (!Number.isSafeInteger(length) || length <= 0) return ''
  let path = ''
  for (let i = 0; i < length && i < MAX_INSTANCE_NESTING_DEPTH; i++) {
    if (i) path += ','
    const value = Object.hasOwn(indexPath, i) ? indexPath[i] : undefined
    if (value != null) path += formatValue(value)
  }
  return length > MAX_INSTANCE_NESTING_DEPTH ? `[${path},...]` : `[${path}]`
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

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value)
}

function ownProp(obj, key) {
  return isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function readObjectProperty(target, key) {
  if (target === null || (typeof target !== 'object' && typeof target !== 'function')) {
    return undefined
  }
  let current = target
  while (current !== null && current !== Object.prototype) {
    if (Object.hasOwn(current, key)) return target[key]
    current = Object.getPrototypeOf(current)
  }
  return undefined
}

const TYPED_ARRAY_PROTO = Object.getPrototypeOf(Uint8Array.prototype)
const TYPED_ARRAY_TAG = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, Symbol.toStringTag)?.get
const TYPED_ARRAY_BUFFER = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'buffer')?.get
const TYPED_ARRAY_BYTE_OFFSET = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'byteOffset')?.get
const TYPED_ARRAY_BYTE_LENGTH = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'byteLength')?.get
const TYPED_ARRAY_LENGTH = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'length')?.get
const TYPED_ARRAY_AT = TYPED_ARRAY_PROTO.at
const ARRAY_BUFFER_DETACHED = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'detached')?.get

function isBufferDetached(buffer) {
  if (!buffer || typeof buffer !== 'object') return false
  if (ARRAY_BUFFER_DETACHED) {
    try {
      return Boolean(ARRAY_BUFFER_DETACHED.call(buffer))
    } catch {
      return false
    }
  }
  return Boolean(buffer.detached)
}

function inspectTypedArray(value, allowedTags = null) {
  if (value === null || typeof value !== 'object' || !TYPED_ARRAY_TAG || !TYPED_ARRAY_AT) return { match: false }
  let tag
  try {
    tag = TYPED_ARRAY_TAG.call(value)
  } catch {
    return { match: false }
  }
  if (!tag || tag === 'BigInt64Array' || tag === 'BigUint64Array') return { match: false }
  if (allowedTags && !SET_HAS.call(allowedTags, tag)) return { match: false }
  try {
    TYPED_ARRAY_AT.call(value, 0)
    const buffer = TYPED_ARRAY_BUFFER.call(value)
    if (isBufferDetached(buffer)) return { match: true, valid: false }
    return {
      match: true,
      valid: true,
      tag,
      buffer,
      byteOffset: TYPED_ARRAY_BYTE_OFFSET.call(value),
      byteLength: TYPED_ARRAY_BYTE_LENGTH.call(value),
      length: TYPED_ARRAY_LENGTH.call(value),
    }
  } catch {
    return { match: true, valid: false }
  }
}

const FLOAT_TYPED_ARRAY_TAGS = new Set()
SET_ADD.call(FLOAT_TYPED_ARRAY_TAGS, 'Float32Array')
SET_ADD.call(FLOAT_TYPED_ARRAY_TAGS, 'Float64Array')
const FLOAT32_TYPED_ARRAY_TAGS = new Set()
SET_ADD.call(FLOAT32_TYPED_ARRAY_TAGS, 'Float32Array')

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
    const info = isRecord(details) ? details : {}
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
  if (!SET_HAS.call(VALID_CULL_MODES, value)) {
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
  if (!isVectorLike(m)) return Number.NaN
  if (Array.isArray(m)) {
    const len = safeArrayLength(m)
    if (len < 16) return Number.NaN
    if (!Object.hasOwn(m, 0)) return Number.NaN
    const a0 = m[0]
    if (typeof a0 !== 'number' || !Object.hasOwn(m, 1)) return Number.NaN
    const a1 = m[1]
    if (typeof a1 !== 'number' || !Object.hasOwn(m, 2)) return Number.NaN
    const a2 = m[2]
    if (typeof a2 !== 'number' || !Object.hasOwn(m, 4)) return Number.NaN
    const a4 = m[4]
    if (typeof a4 !== 'number' || !Object.hasOwn(m, 5)) return Number.NaN
    const a5 = m[5]
    if (typeof a5 !== 'number' || !Object.hasOwn(m, 6)) return Number.NaN
    const a6 = m[6]
    if (typeof a6 !== 'number' || !Object.hasOwn(m, 8)) return Number.NaN
    const a8 = m[8]
    if (typeof a8 !== 'number' || !Object.hasOwn(m, 9)) return Number.NaN
    const a9 = m[9]
    if (typeof a9 !== 'number' || !Object.hasOwn(m, 10)) return Number.NaN
    const a10 = m[10]
    if (typeof a10 !== 'number') return Number.NaN
    return (
      a0 * (a5 * a10 - a6 * a9) -
      a4 * (a1 * a10 - a2 * a9) +
      a8 * (a1 * a6 - a2 * a5)
    )
  }
  const info = inspectTypedArray(m)
  if (!info.match || !info.valid || info.length < 16) return Number.NaN
  const a0 = TYPED_ARRAY_AT.call(m, 0), a1 = TYPED_ARRAY_AT.call(m, 1), a2 = TYPED_ARRAY_AT.call(m, 2)
  const a4 = TYPED_ARRAY_AT.call(m, 4), a5 = TYPED_ARRAY_AT.call(m, 5), a6 = TYPED_ARRAY_AT.call(m, 6)
  const a8 = TYPED_ARRAY_AT.call(m, 8), a9 = TYPED_ARRAY_AT.call(m, 9), a10 = TYPED_ARRAY_AT.call(m, 10)
  return (
    a0 * (a5 * a10 - a6 * a9) -
    a4 * (a1 * a10 - a2 * a9) +
    a8 * (a1 * a6 - a2 * a5)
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
  const leafCount = safeArrayLength(leaves)
  if (leafCount < 0) {
    throw new SceneInstancingError(
      'ERR_SCENE_INSTANCE_BUDGET',
      'validateSceneInstancingBudget leaves array has an invalid length',
      { field: 'leaves' }
    )
  }

  for (let i = 0; i < leafCount; i++) {
    const leaf = Object.hasOwn(leaves, i) ? leaves[i] : undefined
    if (!isRecord(leaf)) {
      throw new SceneInstancingError(
        'ERR_SCENE_INSTANCE_BUDGET',
        `Instancing budget leaf at index ${i} must be an object`,
        { field: 'leaves', indexPath: [i] }
      )
    }

    const rawMultipliers = ownProp(leaf, 'multipliers')
    const multipliers = Array.isArray(rawMultipliers) ? rawMultipliers : null
    const multCount = multipliers ? safeArrayLength(multipliers) : 0
    if (multipliers && multCount < 0) {
      throw new SceneInstancingError(
        'ERR_SCENE_INSTANCE_BUDGET',
        `Instancing budget leaf at index ${i} has an invalid multipliers length`,
        { field: 'multipliers', indexPath: [i] }
      )
    }
    const leafNodeId = ownProp(leaf, 'nodeId')
    const nestingDepth = ownProp(leaf, 'nestingDepth') ?? (multipliers ? multCount : 1)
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
      for (let d = 0; d < multCount; d++) {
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
      SET_ADD.call(batchKeys, formatValue(leafBatchKey))
      if (SET_SIZE.call(batchKeys) > maxBatchKeys) {
        throw new SceneInstancingError(
          'ERR_SCENE_INSTANCE_BATCH_KEYS',
          `Scene instanced batch key count ${SET_SIZE.call(batchKeys)} exceeds the maximum of ${maxBatchKeys}`,
          { field: 'batchKeys', nodeId: leafNodeId, limit: maxBatchKeys, actual: SET_SIZE.call(batchKeys) }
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
    batchKeyCount: SET_SIZE.call(batchKeys),
    totalVerticesPerView,
    totalSubmittedVertices,
    requiredBytes
  }
}

function snapshotFiniteVec(value, length, fallback, field, nodeId, indexPath) {
  if (value === undefined || value === null) return fallback
  const isArr = Array.isArray(value)
  if (isArr) {
    const actualLength = value.length
    if (actualLength !== length) {
      throw new SceneInstancingError(
        'ERR_SCENE_INSTANCE_RECORD',
        `Instance '${formatNodeId(nodeId)}'${formatIndexPath(indexPath)} field '${field}' expects ${length} components, got ${actualLength}`,
        { field, nodeId, indexPath }
      )
    }
    const out = []
    for (let i = 0; i < length; i++) {
      const n = Object.hasOwn(value, i) ? value[i] : undefined
      if (typeof n !== 'number' || !Number.isFinite(n) || !Number.isFinite(Math.fround(n))) {
        throw new SceneInstancingError(
          'ERR_SCENE_INSTANCE_RECORD',
          `Instance '${formatNodeId(nodeId)}'${formatIndexPath(indexPath)} field '${field}[${i}]' must be a finite float32 number`,
          { field: `${field}[${i}]`, nodeId, indexPath }
        )
      }
      appendOwnArrayItem(out, n)
    }
    return out
  }
  const info = inspectTypedArray(value, FLOAT_TYPED_ARRAY_TAGS)
  if (!info.match || !info.valid) {
    throw new SceneInstancingError(
      'ERR_SCENE_INSTANCE_RECORD',
      `Instance '${formatNodeId(nodeId)}'${formatIndexPath(indexPath)} field '${field}' must be a length-${length} numeric vector`,
      { field, nodeId, indexPath }
    )
  }
  if (info.length !== length) {
    throw new SceneInstancingError(
      'ERR_SCENE_INSTANCE_RECORD',
      `Instance '${formatNodeId(nodeId)}'${formatIndexPath(indexPath)} field '${field}' expects ${length} components, got ${info.length}`,
      { field, nodeId, indexPath }
    )
  }
  const out = []
  for (let i = 0; i < length; i++) {
    const n = TYPED_ARRAY_AT.call(value, i)
    if (typeof n !== 'number' || !Number.isFinite(n) || !Number.isFinite(Math.fround(n))) {
      throw new SceneInstancingError(
        'ERR_SCENE_INSTANCE_RECORD',
        `Instance '${formatNodeId(nodeId)}'${formatIndexPath(indexPath)} field '${field}[${i}]' must be a finite float32 number`,
        { field: `${field}[${i}]`, nodeId, indexPath }
      )
    }
    appendOwnArrayItem(out, n)
  }
  return out
}

export function readFiniteVec(value, length, fallback, field, nodeId, indexPath) {
  if (value === undefined || value === null) return fallback
  snapshotFiniteVec(value, length, fallback, field, nodeId, indexPath)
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
  const isArr = Array.isArray(value)
  if (isArr) {
    const len = value.length
    if (!Number.isSafeInteger(len) || len < 0 || len > 4) {
      throw new SceneInstancingError(
        'ERR_SCENE_INSTANCE_RECORD',
        `Instance '${formatNodeId(nodeId)}'${formatIndexPath(indexPath)} field 'scalars' accepts at most 4 values, got ${formatValue(len)}`,
        { field: 'scalars', nodeId, indexPath, limit: 4, actual: len }
      )
    }
    const out = [0, 0, 0, 0]
    for (let i = 0; i < len; i++) {
      const n = Object.hasOwn(value, i) ? value[i] : undefined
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
  const info = inspectTypedArray(value, FLOAT_TYPED_ARRAY_TAGS)
  if (!info.match || !info.valid) {
    throw new SceneInstancingError(
      'ERR_SCENE_INSTANCE_RECORD',
      `Instance '${formatNodeId(nodeId)}'${formatIndexPath(indexPath)} field 'scalars' must be a numeric array of length 0..4`,
      { field: 'scalars', nodeId, indexPath }
    )
  }
  if (info.length > 4) {
    throw new SceneInstancingError(
      'ERR_SCENE_INSTANCE_RECORD',
      `Instance '${formatNodeId(nodeId)}'${formatIndexPath(indexPath)} field 'scalars' accepts at most 4 values, got ${info.length}`,
      { field: 'scalars', nodeId, indexPath, limit: 4, actual: info.length }
    )
  }
  const out = [0, 0, 0, 0]
  for (let i = 0; i < info.length; i++) {
    const n = TYPED_ARRAY_AT.call(value, i)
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
  if (!isRecord(record)) {
    const indexPath = [k]
    throw new SceneInstancingError(
      'ERR_SCENE_INSTANCE_RECORD',
      `Instance record '${formatNodeId(nodeId)}'${formatIndexPath(indexPath)} must be an object`,
      { field: 'instances', nodeId, indexPath }
    )
  }
  return record
}

function readFiniteMat4(out, matrix, label, invalidMessage, nodeId, indexPath) {
  if (Array.isArray(matrix)) {
    if (matrix.length !== 16) {
      throw new SceneInstancingError(
        'ERR_SCENE_INSTANCE_TRANSFORM',
        `${label} '${formatNodeId(nodeId)}'${formatIndexPath(indexPath)} ${invalidMessage}`,
        { field: 'worldMatrix', nodeId, indexPath }
      )
    }
    for (let i = 0; i < 16; i++) {
      const v = Object.hasOwn(matrix, i) ? matrix[i] : undefined
      if (typeof v !== 'number' || !Number.isFinite(v) || !Number.isFinite(Math.fround(v))) {
        throw new SceneInstancingError(
          'ERR_SCENE_INSTANCE_TRANSFORM',
          `${label} '${formatNodeId(nodeId)}'${formatIndexPath(indexPath)} worldMatrix[${i}] is non-finite`,
          { field: 'worldMatrix', nodeId, indexPath }
        )
      }
      out[i] = v
    }
    return out
  }
  const info = inspectTypedArray(matrix)
  if (!info.match || !info.valid || info.length !== 16) {
    throw new SceneInstancingError(
      'ERR_SCENE_INSTANCE_TRANSFORM',
      `${label} '${formatNodeId(nodeId)}'${formatIndexPath(indexPath)} ${invalidMessage}`,
      { field: 'worldMatrix', nodeId, indexPath }
    )
  }
  for (let i = 0; i < 16; i++) {
    const v = TYPED_ARRAY_AT.call(matrix, i)
    if (typeof v !== 'number' || !Number.isFinite(v) || !Number.isFinite(Math.fround(v))) {
      throw new SceneInstancingError(
        'ERR_SCENE_INSTANCE_TRANSFORM',
        `${label} '${formatNodeId(nodeId)}'${formatIndexPath(indexPath)} worldMatrix[${i}] is non-finite`,
        { field: 'worldMatrix', nodeId, indexPath }
      )
    }
    out[i] = v
  }
  return out
}

function composeWorldMatrixInternal(out, nodeWorldMatrix, record, nodeId, indexPath, parentCache) {
  const wm = ownProp(record, 'worldMatrix')
  if (wm !== undefined && wm !== null) {
    return readFiniteMat4(
      out,
      wm,
      'Instance',
      'worldMatrix must have 16 elements',
      nodeId,
      indexPath
    )
  }

  // Validate and snapshot parent node world matrix once per invocation or entry cache.
  let parentMatrix
  if (parentCache && parentCache.matrix) {
    parentMatrix = parentCache.matrix
  } else {
    parentMatrix = readFiniteMat4(
      new Float32Array(16),
      nodeWorldMatrix,
      'Node',
      'returned an invalid world matrix',
      nodeId,
      indexPath
    )
    if (parentCache) parentCache.matrix = parentMatrix
  }

  const position = ownProp(record, 'position')
  const rotation = ownProp(record, 'rotation')
  const scaleValue = ownProp(record, 'scale')
  if (position === undefined && rotation === undefined && scaleValue === undefined) {
    return mat4.copy(out, parentMatrix)
  }

  const pos = snapshotFiniteVec(position, 3, DEFAULT_POSITION, 'position', nodeId, indexPath)
  const rot = snapshotFiniteVec(rotation, 3, DEFAULT_ROTATION, 'rotation', nodeId, indexPath)
  const scaleRaw = typeof scaleValue === 'number' ? [scaleValue, scaleValue, scaleValue] : scaleValue
  const scale = snapshotFiniteVec(scaleRaw, 3, DEFAULT_SCALE, 'scale', nodeId, indexPath)

  quat.fromEuler(_trsQuat, rot[0], rot[1], rot[2])
  mat4.fromRotationTranslationScale(_trsLocal, _trsQuat, pos, scale)
  mat4.multiply(out, parentMatrix, _trsLocal)
  return out
}

export function composeWorldMatrix(out, nodeWorldMatrix, record, nodeId, indexPath) {
  return composeWorldMatrixInternal(out, nodeWorldMatrix, record, nodeId, indexPath, null)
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
  const ctx = isRecord(context) ? context : {}
  const nodeId = ownProp(ctx, 'nodeId')
  const indexPath = ownProp(ctx, 'indexPath')
  const validOut = Array.isArray(normalMatrixOut)
    ? normalMatrixOut.length >= 16
    : (() => {
      const info = inspectTypedArray(normalMatrixOut)
      return info.match && info.valid && info.length >= 16
    })()
  if (!validOut) {
    throw new SceneInstancingError(
      'ERR_SCENE_INSTANCE_TRANSFORM',
      `Instance '${formatNodeId(nodeId)}'${formatIndexPath(indexPath)} normalMatrixOut must have at least 16 elements`,
      { field: 'normalMatrix', nodeId, indexPath }
    )
  }
  const validatedWorld = readFiniteMat4(
    new Float32Array(16),
    worldMatrix,
    'Instance',
    'worldMatrix must have 16 elements',
    nodeId,
    indexPath
  )

  const det3 = determinant3x3(validatedWorld)
  if (!Number.isFinite(det3) || det3 === 0) {
    throw new SceneInstancingError(
      'ERR_SCENE_INSTANCE_TRANSFORM',
      `Instance '${formatNodeId(nodeId)}'${formatIndexPath(indexPath)} has a singular world transform (det3=${det3}); zero scale or degenerate axes are refused`,
      { field: 'worldMatrix', nodeId, indexPath }
    )
  }

  if (!mat4.invert(normalMatrixOut, validatedWorld)) {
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
  if (!isRecord(options)) {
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
  const forceUpload = ownProp(options, 'forceUpload') === true
  const previousCount = ownProp(options, 'previousCount')

  const groups = new Map()
  const activeBatchKeys = new Set()
  const strictCullBatchKeys = new Set()
  const scratchWorld = new Float32Array(16)
  const scratchNormal = new Float32Array(16)

  let totalInstances = 0
  let totalVerticesPerView = 0
  const entryCount = safeArrayLength(entries)
  if (entryCount < 0) {
    throw new SceneInstancingError(
      'ERR_SCENE_INSTANCE_RECORD',
      'planInstancedBatches entries array has an invalid length',
      { field: 'entries' }
    )
  }

  for (let e = 0; e < entryCount; e++) {
    const entry = Object.hasOwn(entries, e) ? entries[e] : undefined
    if (!isRecord(entry)) {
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
    const rawInstanceCount = Array.isArray(instances) ? safeArrayLength(instances) : 0
    if (rawInstanceCount < 0) {
      throw new SceneInstancingError(
        'ERR_SCENE_INSTANCE_RECORD',
        `Instanced batch entry at index ${e} has an invalid instances length`,
        { field: 'instances', indexPath: [e] }
      )
    }
    const instanceCount = rawInstanceCount
    if (instanceCount === 0) continue
    const getWorldMatrix = isRecord(node)
      ? readObjectProperty(node, 'getWorldMatrix')
      : undefined
    if (typeof getWorldMatrix !== 'function') {
      throw new SceneInstancingError(
        'ERR_SCENE_INSTANCE_RECORD',
        `Instanced batch entry at index ${e} requires a node with getWorldMatrix()`,
        { field: 'node', indexPath: [e] }
      )
    }
    const nodeId = ownProp(node, 'id')
    if (!isRecord(handle)) {
      throw new SceneInstancingError(
        'ERR_SCENE_INSTANCE_RECORD',
        `Instanced batch entry at index ${e} requires a mesh handle object`,
        { field: 'handle', nodeId, indexPath: [e] }
      )
    }
    if (!isRecord(material)) {
      throw new SceneInstancingError(
        'ERR_SCENE_INSTANCE_RECORD',
        `Instanced batch entry at index ${e} requires a material object`,
        { field: 'material', nodeId, indexPath: [e] }
      )
    }

    const handleMeshId = ownProp(handle, 'meshId')
    const handleVertexCount = ownProp(handle, 'vertexCount')
    const deform = ownProp(node, 'deform')
    const deformationKey = deform ? '\0' + JSON.stringify(deform) : ''
    const nodeWorldMatrix = Reflect.apply(getWorldMatrix, node, [])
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
    const blendOpacity = isRecord(blend)
      ? ownProp(blend, 'opacity')
      : undefined
    const areaLightsIsArray = Array.isArray(areaLights)
    const areaLightsRawLen = areaLightsIsArray ? safeArrayLength(areaLights) : 0
    const areaLightsArrayLen = areaLightsRawLen > 0 ? areaLightsRawLen : 0
    const areaLightsTyped = !areaLightsIsArray ? inspectTypedArray(areaLights) : null
    const areaLightsTypedLen = areaLightsTyped && areaLightsTyped.match && areaLightsTyped.valid
      ? areaLightsTyped.length
      : 0
    let previousRun = null
    let runStart = 0
    const nodeNestingDepth = ownProp(node, 'instanceNestingDepth')
    const reflectorMode = ownProp(node, 'planarReflection') ? 'reflector' : 'mesh'
    const reflectorClipMode = `${reflectorMode}:${clipEnabled ? 'clipped' : 'unclipped'}`

    if (nodeNestingDepth !== undefined) {
      if (!Number.isInteger(nodeNestingDepth) || nodeNestingDepth < 0 || nodeNestingDepth > MAX_INSTANCE_NESTING_DEPTH) {
        throw new SceneInstancingError(
          'ERR_SCENE_INSTANCE_DEPTH',
          `Instancing nesting depth ${formatValue(nodeNestingDepth)} on node '${formatNodeId(nodeId)}' exceeds the maximum of ${MAX_INSTANCE_NESTING_DEPTH}`,
          { field: 'nestingDepth', nodeId, limit: MAX_INSTANCE_NESTING_DEPTH, actual: nodeNestingDepth }
        )
      }
    }

    const nextTotal = checkedAdd(totalInstances, instanceCount, 'scene instance count')
    if (nextTotal > MAX_INSTANCES_PER_SCENE) {
      throw new SceneInstancingError(
        'ERR_SCENE_INSTANCE_LIMIT',
        `Scene instance count ${nextTotal} exceeds the maximum of ${MAX_INSTANCES_PER_SCENE}`,
        { field: 'instanceCount', nodeId, limit: MAX_INSTANCES_PER_SCENE, actual: nextTotal }
      )
    }

    const entryVertices = checkedMultiply(instanceCount, handleVertexCount, 'submitted vertex count')
    totalVerticesPerView = checkedAdd(totalVerticesPerView, entryVertices, 'submitted vertex count')
    const submittedCheck = checkedMultiply(totalVerticesPerView, viewCount, 'multi-view submitted vertex count')
    if (submittedCheck > maxSubmittedVertices) {
      throw new SceneInstancingError(
        'ERR_SCENE_INSTANCE_BUDGET',
        `Submitted instanced vertex workload ${submittedCheck} exceeds budget ${maxSubmittedVertices}`,
        { field: 'submittedVertices', nodeId, limit: maxSubmittedVertices, actual: submittedCheck }
      )
    }

    const parentMatrixCache = { matrix: null }
    for (let k = 0; k < instanceCount; k++) {
      const record = instanceRecordAt(instances, k, nodeId)
      const rawIndexPath = ownProp(record, 'indexPath')
      const indexPath = Array.isArray(rawIndexPath) ? rawIndexPath : [k]

      const rawNestingDepth = ownProp(record, 'nestingDepth')
      const depth = rawNestingDepth ?? (Array.isArray(rawIndexPath) ? rawIndexPath.length : (nodeNestingDepth ?? 1))
      if (!Number.isInteger(depth) || depth < 0 || depth > MAX_INSTANCE_NESTING_DEPTH) {
        throw new SceneInstancingError(
          'ERR_SCENE_INSTANCE_DEPTH',
          `Instance '${formatNodeId(nodeId)}'${formatIndexPath(indexPath)} nesting depth ${formatValue(depth)} exceeds the maximum of ${MAX_INSTANCE_NESTING_DEPTH}`,
          { field: 'nestingDepth', nodeId, indexPath, limit: MAX_INSTANCE_NESTING_DEPTH, actual: depth }
        )
      }

      composeWorldMatrixInternal(scratchWorld, nodeWorldMatrix, record, nodeId, indexPath, parentMatrixCache)
      if (billboardView) faceBillboard(scratchWorld, scratchWorld, billboardView)
      const { negativeDeterminant } = validateInstanceTransform(scratchWorld, scratchNormal, {
        nodeId,
        indexPath
      })

      const baseColor = snapshotFiniteVec(ownProp(record, 'baseColor'), 3, nodeBaseColor, 'baseColor', nodeId, indexPath)
      const uvScale = snapshotFiniteVec(ownProp(record, 'uvScale'), 2, nodeUvScale, 'uvScale', nodeId, indexPath)
      const uvOffset = snapshotFiniteVec(ownProp(record, 'uvOffset'), 2, nodeUvOffset, 'uvOffset', nodeId, indexPath)
      const metallic = readBoundedScalar(ownProp(record, 'metallic'), nodeMetallic, 0, 1, 'metallic', nodeId, indexPath)
      const roughness = readBoundedScalar(ownProp(record, 'roughness'), nodeRoughness, 0.045, 1, 'roughness', nodeId, indexPath)
      const emission = readBoundedScalar(ownProp(record, 'emission'), nodeEmission, 0, Number.POSITIVE_INFINITY, 'emission', nodeId, indexPath)
      const scalars = readScalars(ownProp(record, 'scalars'), nodeId, indexPath)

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

      let groupKey = `${handleMeshId}${deformationKey}\0${materialShader}\0${albedoSurfaceKey ?? ''}\0${reflectorMode}\0${recordCullOverride ?? ''}`
      const activeBatchKey = `${handleMeshId}${deformationKey}\0${materialShader}\0${albedoSurfaceKey ?? ''}\0${cullForDraw}\0${reflectorClipMode}`
      const strictBatchKey = `${handleMeshId}${deformationKey}\0${materialShader}\0${albedoSurfaceKey ?? ''}\0${strictEffectiveCull}\0${reflectorClipMode}`

      // Only consecutive copies with identical state can share a forward
      // draw. Grouping by winding or geometry across a gap changes the image.
      let opacity
      if (blend) {
        opacity = readBoundedScalar(ownProp(record, 'opacity'), blendOpacity, 0, 1, 'opacity', nodeId, indexPath)
        const run = `${groupKey}:${negativeDeterminant}:${opacity}`
        if (run !== previousRun) runStart = k
        previousRun = run
        groupKey += `\0forward:${e}:${runStart}`
      }
      SET_ADD.call(activeBatchKeys, blend ? groupKey : activeBatchKey)
      SET_ADD.call(strictCullBatchKeys, strictBatchKey)
      const effectiveKeyCount = Math.max(SET_SIZE.call(activeBatchKeys), SET_SIZE.call(strictCullBatchKeys))
      if (effectiveKeyCount > MAX_INSTANCED_BATCH_KEYS) {
        throw new SceneInstancingError(
          'ERR_SCENE_INSTANCE_BATCH_KEYS',
          `Scene instanced batch key count ${effectiveKeyCount} exceeds the maximum of ${MAX_INSTANCED_BATCH_KEYS}`,
          { field: 'batchKeys', nodeId, indexPath, limit: MAX_INSTANCED_BATCH_KEYS, actual: effectiveKeyCount }
        )
      }

      let group = MAP_GET.call(groups, groupKey)
      if (!group) {
        group = {
          groupKey,
          deformationKey,
          ...(deform && { deform }),
          ...(blend && { forward: { node, opacity } }),
          handle,
          meshId: handleMeshId,
          materialShader,
          albedoSurface,
          previousFrame: albedoPreviousFrame,
          reflectorMode,
          reflectorClipMode,
          recordCullOverride,
          positive: [],
          negative: []
        }
        MAP_SET.call(groups, groupKey, group)
      }

      // Copy validated 48-float record payload so packing needs no second matrix invert.
      const packedRecord = new Float32Array(INSTANCE_FLOATS_PER_RECORD)
      packedRecord.set(scratchWorld, 0)
      packedRecord.set(scratchNormal, 16)
      packedRecord[32] = baseColor[0]
      packedRecord[33] = baseColor[1]
      packedRecord[34] = baseColor[2]
      // Emission below 0 marks an area light of gi().
      const isAreaLight = areaLightsIsArray
        ? (k < areaLightsArrayLen && Object.hasOwn(areaLights, k) && Boolean(areaLights[k]))
        : (k < areaLightsTypedLen && Boolean(TYPED_ARRAY_AT.call(areaLights, k)))
      packedRecord[35] = isAreaLight ? -emission : emission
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

      if (negativeDeterminant) appendOwnArrayItem(group.negative, packedRecord)
      else appendOwnArrayItem(group.positive, packedRecord)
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
  const reusableInfo = inspectTypedArray(reusableBuffer, FLOAT32_TYPED_ARRAY_TAGS)
  const reused = reusableInfo.match && reusableInfo.valid && reusableInfo.length === layout.floatCount
  const packedData = reused
    ? (Object.getPrototypeOf(reusableBuffer) === Float32Array.prototype && !Object.hasOwn(reusableBuffer, 'length') && !Object.hasOwn(reusableBuffer, 'buffer')
      ? reusableBuffer
      : new Float32Array(reusableInfo.buffer, reusableInfo.byteOffset, reusableInfo.length))
    : new Float32Array(layout.floatCount)
  let dirty = !reused || forceUpload || previousCount !== totalInstances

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
    Float32Array.prototype.set.call(packedData, recordFloats, offset)
  }

  const packedGroups = []
  const groupIter = MAP_VALUES.call(groups)
  for (let step = groupIter.next(); !step.done; step = groupIter.next()) {
    const group = step.value
    appendOwnArrayItem(packedGroups, {
      ...(Object.hasOwn(group, 'forward') && { forward: group.forward }),
      handle: group.handle,
      meshId: group.meshId,
      deformationKey: group.deformationKey,
      ...(Object.hasOwn(group, 'deform') && { deform: group.deform }),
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
    batchKeyCount: SET_SIZE.call(activeBatchKeys),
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
  const rawCount = Array.isArray(groups) ? safeArrayLength(groups) : 0
  const groupCount = rawCount > 0 ? rawCount : 0
  for (let i = 0; i < groupCount; i++) {
    if (!Object.hasOwn(groups, i)) continue
    const group = groups[i]
    if (!isRecord(group)) continue
    const start = ownProp(group, 'start')
    const positive = ownProp(group, 'positive')
    const negative = ownProp(group, 'negative')
    if (!Number.isSafeInteger(start) || start < 0 ||
        !Number.isSafeInteger(positive) || positive < 0 ||
        !Number.isSafeInteger(negative) || negative < 0 ||
        start + positive + negative > MAX_INSTANCES_PER_SCENE) continue

    const handle = ownProp(group, 'handle')
    const meshId = Object.hasOwn(group, 'meshId') ? group.meshId : ownProp(handle, 'meshId')
    const deformationKey = ownProp(group, 'deformationKey') ?? ''
    const program = ownProp(group, 'materialShader')
    const albedoSurface = ownProp(group, 'albedoSurface')
    const previousFrame = ownProp(group, 'previousFrame') === true
    const albedoKey = surfaceBindingKey(albedoSurface, previousFrame) ?? ''
    const reflectorMode = ownProp(group, 'reflectorMode')
    const forward = ownProp(group, 'forward')
    const deform = ownProp(group, 'deform')
    const cullMode = baseCullMode === 'none' ? 'none' : (ownProp(group, 'recordCullOverride') ?? baseCullMode)

    const push = (offset, count, winding) => {
      const batchKey = `${meshId}${deformationKey}\0${program}\0${albedoKey}\0${winding}\0${reflectorMode}:${clipEnabled ? 'clipped' : 'unclipped'}`
      for (let done = 0; done < count; done += MAX_INSTANCES_PER_DRAW) {
        appendOwnArrayItem(draws, {
          batchKey,
          ...(forward && { forward }),
          handle,
          program,
          ...(deform && { deform }),
          albedoSurface,
          ...(previousFrame && { previousFrame: true }),
          cullMode: winding,
          instanceOffset: offset + done,
          instanceCount: Math.min(count - done, MAX_INSTANCES_PER_DRAW)
        })
      }
    }
    if (cullMode === 'none') {
      push(start, positive + negative, 'none')
    } else {
      push(start, positive, cullMode)
      push(start + positive, negative, flipCullMode(cullMode))
    }
  }
  return draws
}
