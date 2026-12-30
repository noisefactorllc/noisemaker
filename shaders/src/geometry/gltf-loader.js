/**
 * glTF 2.0 / GLB reader, narrowed to the geometry a mesh surface can hold.
 *
 * Every primitive in the file becomes one entry with positions, normals, uvs
 * and indices; toGeometries() turns each into a Geometry, which is the same
 * shape the OBJ parser returns and the same input Geometry.toPackedTextures()
 * expects. Canvas.loadGLTFFromURL / loadGLTFFromString are the production
 * callers.
 *
 * SUPPORTED: GLB and JSON glTF, separate or embedded buffers, tightly packed
 * and byteStride-interleaved bufferViews, normalized integer accessors, and
 * accessors with no bufferView (read as zeros, per spec).
 *
 * NOT SUPPORTED — each is silently ignored, not worked around:
 *   - primitive.mode. Everything is treated as TRIANGLES (mode 4). A file
 *     using strips, fans, lines or points loads with its indices interpreted
 *     as independent triangles, which is wrong geometry, not an error.
 *   - Sparse accessors (accessor.sparse). The dense base is read; the sparse
 *     substitution that would overwrite parts of it is not applied.
 *   - Node transforms. Primitives are read straight out of meshes[], so a
 *     scene graph that positions its meshes by node matrix / TRS loads with
 *     every part at the origin, overlapping.
 *   - Materials, textures, skins, morph targets, animations, cameras.
 *   - Compression extensions (KHR_draco_mesh_compression, EXT_meshopt_-
 *     compression). A file using one parses to empty or garbled attributes.
 *   - Data URIs in buffer.uri. parseGLTF's caller must fetch and pass the
 *     bytes itself.
 */
import { Geometry } from './geometry.js'

// glTF component type to TypedArray mapping
const COMPONENT_TYPES = {
  5120: Int8Array,
  5121: Uint8Array,
  5122: Int16Array,
  5123: Uint16Array,
  5125: Uint32Array,
  5126: Float32Array,
}

// Number of components per accessor type
const TYPE_SIZES = {
  SCALAR: 1,
  VEC2: 2,
  VEC3: 3,
  VEC4: 4,
  MAT2: 4,
  MAT3: 9,
  MAT4: 16,
}

// Divisor that maps a normalized integer component onto its float range.
// Unsigned types span [0, 1]; signed types span [-1, 1] and, per the spec,
// clamp at the low end so the two negative-most codes both mean exactly -1.
const NORMALIZE_DIVISOR = {
  5120: 127,    // Int8
  5121: 255,    // Uint8
  5122: 32767,  // Int16
  5123: 65535,  // Uint16
}
const NORMALIZE_SIGNED = { 5120: true, 5122: true }

const MAX_ARRAY_LENGTH = 0xffffffff
const arrayBufferLength = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength').get
const arrayBufferDetached = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'detached')?.get ?? null
const sharedArrayBufferLength = typeof SharedArrayBuffer === 'function'
  ? Object.getOwnPropertyDescriptor(SharedArrayBuffer.prototype, 'byteLength').get
  : null
const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype)
const typedArrayTag = Object.getOwnPropertyDescriptor(typedArrayPrototype, Symbol.toStringTag).get
const typedArrayBuffer = Object.getOwnPropertyDescriptor(typedArrayPrototype, 'buffer').get
const typedArrayByteOffset = Object.getOwnPropertyDescriptor(typedArrayPrototype, 'byteOffset').get
const typedArrayByteLength = Object.getOwnPropertyDescriptor(typedArrayPrototype, 'byteLength').get
const typedArraySlice = typedArrayPrototype.slice
const typedArraySet = typedArrayPrototype.set
const dataViewBuffer = Object.getOwnPropertyDescriptor(DataView.prototype, 'buffer').get
const dataViewByteOffset = Object.getOwnPropertyDescriptor(DataView.prototype, 'byteOffset').get
const dataViewByteLength = Object.getOwnPropertyDescriptor(DataView.prototype, 'byteLength').get

function isDetachedBuffer(buffer) {
  if (!arrayBufferDetached) return false
  try {
    return arrayBufferDetached.call(buffer) === true
  } catch {
    return false
  }
}

function getBackingBufferByteLength(buffer) {
  try {
    if (isDetachedBuffer(buffer)) return -1
    return arrayBufferLength.call(buffer)
  } catch {
    if (sharedArrayBufferLength) {
      try {
        return sharedArrayBufferLength.call(buffer)
      } catch {
        return -1
      }
    }
    return -1
  }
}

function isObjectPrototype(proto) {
  if (!proto || typeof proto !== 'object') return false
  if (proto === Object.prototype) return true
  let parent
  try {
    parent = Object.getPrototypeOf(proto)
  } catch {
    return false
  }
  if (parent !== null) return false
  try {
    const hasOwnDesc = Object.getOwnPropertyDescriptor(proto, 'hasOwnProperty')
    const toStringDesc = Object.getOwnPropertyDescriptor(proto, 'toString')
    return typeof hasOwnDesc?.value === 'function' && typeof toStringDesc?.value === 'function'
  } catch {
    return false
  }
}

function safeArrayLength(arr) {
  if (!Array.isArray(arr)) return 0
  const len = arr.length
  return Number.isSafeInteger(len) && len >= 0 && len <= MAX_ARRAY_LENGTH ? len : 0
}

function appendOwnArrayItem(arr, value) {
  Object.defineProperty(arr, arr.length, {
    __proto__: null,
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  })
}

/**
 * Normalize a binary buffer entry into `{ buffer, byteOffset, byteLength }`,
 * or `null` when absent. Rejects non-buffer objects, Proxy views, and detached
 * buffers so callers cannot pass invalid views or objects into typed-array
 * constructors by accident.
 */
function normalizeBuffer(chunk, index) {
  if (chunk === null || chunk === undefined) {
    return null
  }
  const label = index === undefined ? 'GLB data' : `glTF buffer ${index}`
  if (ArrayBuffer.isView(chunk)) {
    try {
      const isTypedArray = typedArrayTag.call(chunk) !== undefined
      const buffer = isTypedArray ? typedArrayBuffer.call(chunk) : dataViewBuffer.call(chunk)
      const byteOffset = isTypedArray ? typedArrayByteOffset.call(chunk) : dataViewByteOffset.call(chunk)
      const byteLength = isTypedArray ? typedArrayByteLength.call(chunk) : dataViewByteLength.call(chunk)
      const backingLength = getBackingBufferByteLength(buffer)
      if (backingLength < 0 || !Number.isSafeInteger(byteOffset) || byteOffset < 0 ||
          !Number.isSafeInteger(byteLength) || byteLength < 0 || byteOffset + byteLength > backingLength) {
        throw new TypeError(`${label} must be an ArrayBuffer or ArrayBufferView`)
      }
      return { buffer, byteOffset, byteLength }
    } catch {
      throw new TypeError(`${label} must be an ArrayBuffer or ArrayBufferView`)
    }
  }
  const byteLength = getBackingBufferByteLength(chunk)
  if (byteLength >= 0) {
    return { buffer: chunk, byteOffset: 0, byteLength }
  }
  throw new TypeError(`${label} must be an ArrayBuffer or ArrayBufferView`)
}

/**
 * Parse a JSON glTF file with separate binary buffer(s).
 * @param {object} json - The parsed glTF JSON
 * @param {ArrayBuffer|ArrayBufferView|Array<ArrayBuffer|ArrayBufferView>} buffers - Binary buffer(s) referenced by the glTF
 * @returns {{ meshes: Array, toGeometries: function }}
 */
export function parseGLTF(json, buffers) {
  const bufferArray = buffers === undefined || buffers === null
    ? []
    : (Array.isArray(buffers) ? buffers : [buffers])
  return parseGLTFInternal(json, bufferArray)
}

/**
 * Parse a GLB (binary glTF) file.
 * @param {Uint8Array} data - The raw GLB bytes
 * @returns {{ meshes: Array, toGeometries: function }}
 */
export function parseGLB(data) {
  const range = normalizeBuffer(data)
  if (!range) throw new TypeError('GLB data must be an ArrayBuffer or ArrayBufferView')
  const { buffer, byteOffset, byteLength } = range
  if (byteLength < 12) {
    throw new Error(`GLB header truncated: expected at least 12 bytes, got ${byteLength}`)
  }

  const headerView = new DataView(buffer, byteOffset, byteLength)

  // 12-byte header
  const magic = headerView.getUint32(0, true)
  if (magic !== 0x46546C67) {
    throw new Error('Not a valid GLB file (bad magic)')
  }
  const version = headerView.getUint32(4, true)
  if (version !== 2) {
    throw new Error(`Unsupported glTF version: ${version}`)
  }
  // A view may include trailing bytes beyond the last GLB chunk.
  const end = Math.min(headerView.getUint32(8, true), byteLength)

  // Parse chunks
  let offset = 12
  let jsonChunk = null
  let binChunk = null

  while (offset < end) {
    if (offset + 8 > end) {
      throw new Error(`GLB chunk header truncated at offset ${offset} (${end} bytes)`)
    }
    const chunkLength = headerView.getUint32(offset, true)
    const chunkType = headerView.getUint32(offset + 4, true)
    const chunkDataOffset = offset + 8
    if (chunkDataOffset + chunkLength > end) {
      throw new Error(
        `GLB chunk at offset ${offset} exceeds buffer bounds (${chunkDataOffset + chunkLength} > ${end})`
      )
    }

    if (chunkType === 0x4E4F534A) {
      if (offset !== 12) throw new Error('GLB JSON chunk must be first and unique')
      const jsonBytes = new Uint8Array(buffer, byteOffset + chunkDataOffset, chunkLength)
      jsonChunk = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(jsonBytes))
    } else if (chunkType === 0x004E4942) {
      if (binChunk !== null) throw new Error('GLB duplicate BIN chunk')
      binChunk = typedArraySlice.call(new Uint8Array(buffer, byteOffset + chunkDataOffset, chunkLength))
    }

    offset = chunkDataOffset + chunkLength
  }

  if (!jsonChunk) {
    throw new Error('GLB missing JSON chunk')
  }

  return parseGLTFInternal(jsonChunk, binChunk ? [binChunk] : [])
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
  return isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function formatGltfValue(value) {
  if (typeof value === 'symbol') return value.toString()
  try {
    return String(value)
  } catch {
    try {
      return Object.prototype.toString.call(value)
    } catch {
      return '[unformattable value]'
    }
  }
}

function getArrayElement(list, index) {
  const len = safeArrayLength(list)
  if (!Number.isSafeInteger(index) || index < 0 || index >= len || !Object.hasOwn(list, index)) {
    return undefined
  }
  return list[index]
}

/**
 * Internal shared implementation for both parseGLB and parseGLTF.
 */
function parseGLTFInternal(jsonChunk, bufferChunks) {
  if (!isRecord(jsonChunk)) {
    throw new TypeError('glTF JSON must be a non-null plain object')
  }
  let prototype
  try {
    prototype = Object.getPrototypeOf(jsonChunk)
  } catch {
    throw new TypeError('glTF JSON must be a non-null plain object')
  }
  if (prototype !== null && !isObjectPrototype(prototype)) {
    throw new TypeError('glTF JSON must be a non-null plain object')
  }
  const normalizedBuffers = []
  const bufferCount = safeArrayLength(bufferChunks)
  for (let i = 0; i < bufferCount; i++) {
    appendOwnArrayItem(normalizedBuffers, Object.hasOwn(bufferChunks, i) ? normalizeBuffer(bufferChunks[i], i) : null)
  }
  const declaredBuffers = ownProp(jsonChunk, 'buffers')
  const accessors = ownProp(jsonChunk, 'accessors')
  const bufferViews = ownProp(jsonChunk, 'bufferViews')

  // Helper: read an accessor's data as a typed array
  function readAccessor(accessorIndex, attribute, expectedType) {
    const accessor = getArrayElement(accessors, accessorIndex)
    if (!isRecord(accessor)) {
      throw new Error(`glTF accessor ${formatGltfValue(accessorIndex)} not found`)
    }
    const componentType = ownProp(accessor, 'componentType')
    const TypedArrayCtor = typeof componentType === 'number' && Object.hasOwn(COMPONENT_TYPES, componentType)
      ? COMPONENT_TYPES[componentType]
      : undefined
    if (!TypedArrayCtor) {
      throw new Error(`Unknown component type: ${formatGltfValue(componentType)}`)
    }
    const accessorType = ownProp(accessor, 'type')
    const numComponents = typeof accessorType === 'string' && Object.hasOwn(TYPE_SIZES, accessorType)
      ? TYPE_SIZES[accessorType]
      : undefined
    if (!numComponents) {
      throw new Error(`Unknown accessor type: ${formatGltfValue(accessorType)}`)
    }
    if (expectedType && accessorType !== expectedType) {
      throw new Error(`glTF ${attribute} must use a ${expectedType} accessor`)
    }
    const accessorCount = ownProp(accessor, 'count')
    if (!Number.isSafeInteger(accessorCount) || accessorCount < 0 || accessorCount > Math.floor(Number.MAX_SAFE_INTEGER / numComponents)) {
      throw new Error(`glTF accessor ${formatGltfValue(accessorIndex)} has invalid count: ${formatGltfValue(accessorCount)}`)
    }

    // "When bufferView is undefined, the accessor MUST be initialized with
    // zeros" (glTF 2.0 5.1.1). Sparse accessors then substitute into that
    // base; we do not read sparse, so the zeros stand.
    const decoded = raw => ({ raw, componentType, accessorType, normalized: ownProp(accessor, 'normalized') })
    const bufferViewIdx = ownProp(accessor, 'bufferView')
    if (bufferViewIdx === undefined) {
      return decoded(new TypedArrayCtor(accessorCount * numComponents))
    }

    const bufferView = getArrayElement(bufferViews, bufferViewIdx)
    if (!isRecord(bufferView)) {
      throw new Error(`glTF bufferView ${formatGltfValue(bufferViewIdx)} not found`)
    }
    const bufferIndex = ownProp(bufferView, 'buffer') ?? 0
    const binChunk = getArrayElement(normalizedBuffers, bufferIndex)
    if (!binChunk) {
      throw new Error(`glTF buffer ${formatGltfValue(bufferIndex)} is missing`)
    }

    // GLB padding is outside the logical buffer, even when the backing view includes it.
    const declaration = getArrayElement(declaredBuffers, bufferIndex)
    const declaredLength = ownProp(declaration, 'byteLength')
    const bufferLength = declaredLength === undefined ? binChunk.byteLength : declaredLength
    if (!Number.isSafeInteger(bufferLength) || bufferLength < 0) {
      throw new Error(`glTF buffer ${formatGltfValue(bufferIndex)} has invalid byteLength: ${formatGltfValue(bufferLength)}`)
    }
    if (bufferLength > binChunk.byteLength) {
      throw new Error(`glTF buffer ${formatGltfValue(bufferIndex)} byteLength exceeds buffer bounds (${bufferLength} > ${binChunk.byteLength})`)
    }
    const viewOffset = ownProp(bufferView, 'byteOffset') ?? 0
    const viewLength = ownProp(bufferView, 'byteLength')
    if (!Number.isSafeInteger(viewOffset) || viewOffset < 0) {
      throw new Error(`glTF bufferView ${formatGltfValue(bufferViewIdx)} has invalid byteOffset: ${formatGltfValue(viewOffset)}`)
    }
    if (!Number.isSafeInteger(viewLength) || viewLength < 0) {
      throw new Error(`glTF bufferView ${formatGltfValue(bufferViewIdx)} has invalid byteLength: ${formatGltfValue(viewLength)}`)
    }
    if (viewOffset > bufferLength || viewLength > bufferLength - viewOffset) {
      throw new Error(
        `glTF bufferView ${formatGltfValue(bufferViewIdx)} exceeds buffer ${formatGltfValue(bufferIndex)} bounds ` +
        `(${viewOffset + viewLength} > ${bufferLength})`
      )
    }

    const accOffset = ownProp(accessor, 'byteOffset') ?? 0
    if (!Number.isSafeInteger(accOffset) || accOffset < 0) {
      throw new Error(`glTF accessor ${formatGltfValue(accessorIndex)} has invalid byteOffset: ${formatGltfValue(accOffset)}`)
    }

    const count = accessorCount * numComponents
    const byteStride = ownProp(bufferView, 'byteStride') ?? 0
    const elementSize = TypedArrayCtor.BYTES_PER_ELEMENT * numComponents
    if (byteStride !== 0 && (!Number.isSafeInteger(byteStride) || byteStride < elementSize)) {
      throw new Error(`glTF bufferView ${formatGltfValue(bufferViewIdx)} has invalid byteStride: ${formatGltfValue(byteStride)}`)
    }

    const isStrided = byteStride !== 0 && byteStride !== elementSize
    const requiredBytes = accessorCount === 0
      ? 0
      : (isStrided ? (accessorCount - 1) * byteStride + elementSize : accessorCount * elementSize)
    if (accOffset + requiredBytes > viewLength) {
      throw new Error(
        `glTF accessor ${formatGltfValue(accessorIndex)} exceeds bufferView ${formatGltfValue(bufferViewIdx)} bounds ` +
        `(${accOffset + requiredBytes} > ${viewLength})`
      )
    }

    const liveBackingLength = getBackingBufferByteLength(binChunk.buffer)
    const liveAvailable = liveBackingLength >= binChunk.byteOffset
      ? Math.min(binChunk.byteLength, liveBackingLength - binChunk.byteOffset)
      : 0
    if (liveBackingLength < binChunk.byteOffset || bufferLength > liveAvailable) {
      throw new Error(
        `glTF buffer ${formatGltfValue(bufferIndex)} byteLength exceeds buffer bounds (${bufferLength} > ${liveAvailable})`
      )
    }

    const baseByteOffset = binChunk.byteOffset + viewOffset + accOffset
    const readSlice = (absOffset, length) => {
      if (absOffset % TypedArrayCtor.BYTES_PER_ELEMENT === 0) {
        return new TypedArrayCtor(binChunk.buffer, absOffset, length)
      }
      const byteLen = length * TypedArrayCtor.BYTES_PER_ELEMENT
      return new TypedArrayCtor(typedArraySlice.call(new Uint8Array(binChunk.buffer, absOffset, byteLen)).buffer)
    }

    if (isStrided) {
      // Strided access: copy element by element
      const result = new TypedArrayCtor(count)
      for (let i = 0; i < accessorCount; i++) {
        const srcOffset = baseByteOffset + i * byteStride
        const src = readSlice(srcOffset, numComponents)
        typedArraySet.call(result, src, i * numComponents)
      }
      return decoded(result)
    }

    return decoded(readSlice(baseByteOffset, count))
  }

  /**
   * Read a vertex attribute as floats, honouring accessor.normalized.
   *
   * A normalized accessor stores its values as integers spanning the type's
   * full range: exporters commonly write TEXCOORD_0 as normalized unsigned
   * shorts, where 65535 means 1.0. Widening those verbatim into a
   * Float32Array yields UVs in the tens of thousands and every texture
   * lookup wraps to noise, so the rescale happens here, once, for every
   * attribute rather than only for uvs.
   */
  function readAttributeAsFloat(accessorIndex, attribute, expectedType) {
    const { raw, componentType, normalized } = readAccessor(accessorIndex, attribute, expectedType)
    const divisor = normalized && Object.hasOwn(NORMALIZE_DIVISOR, componentType)
      ? NORMALIZE_DIVISOR[componentType]
      : 0
    if (!divisor) return new Float32Array(raw)

    const out = new Float32Array(raw.length)
    const signed = Object.hasOwn(NORMALIZE_SIGNED, componentType) &&
      NORMALIZE_SIGNED[componentType] === true
    for (let i = 0; i < raw.length; i++) {
      const value = raw[i] / divisor
      out[i] = signed && value < -1 ? -1 : value
    }
    return out
  }

  // Extract meshes from all primitives
  const meshes = []
  const rawMeshes = ownProp(jsonChunk, 'meshes')
  const meshCount = safeArrayLength(rawMeshes)

  for (let m = 0; m < meshCount; m++) {
    if (!Object.hasOwn(rawMeshes, m)) continue
    const mesh = rawMeshes[m]
    const primitives = ownProp(mesh, 'primitives')
    const primCount = safeArrayLength(primitives)
    for (let p = 0; p < primCount; p++) {
      if (!Object.hasOwn(primitives, p)) continue
      const primitive = primitives[p]
      if (!isRecord(primitive)) continue
      const entry = {
        positions: null,
        normals: null,
        uvs: null,
        indices: null,
      }

      const rawAttrs = ownProp(primitive, 'attributes')
      const attributes = isRecord(rawAttrs) ? rawAttrs : {}

      // Positions (required)
      const positionIdx = ownProp(attributes, 'POSITION')
      if (positionIdx !== undefined) {
        entry.positions = readAttributeAsFloat(positionIdx, 'POSITION', 'VEC3')
      }

      // Normals (optional)
      const normalIdx = ownProp(attributes, 'NORMAL')
      if (normalIdx !== undefined) {
        entry.normals = readAttributeAsFloat(normalIdx, 'NORMAL', 'VEC3')
      }

      // UVs (optional)
      const uvIdx = ownProp(attributes, 'TEXCOORD_0')
      if (uvIdx !== undefined) {
        entry.uvs = readAttributeAsFloat(uvIdx, 'TEXCOORD_0', 'VEC2')
      }

      // Indices (optional but common)
      const indicesIdx = ownProp(primitive, 'indices')
      if (indicesIdx !== undefined) {
        const { raw: rawIndices, accessorType, normalized } = readAccessor(indicesIdx)
        if (accessorType !== 'SCALAR' || normalized ||
            !(rawIndices instanceof Uint8Array || rawIndices instanceof Uint16Array || rawIndices instanceof Uint32Array)) {
          throw new Error('glTF indices must use an unnormalized unsigned SCALAR accessor')
        }
        entry.indices = rawIndices instanceof Uint8Array ? new Uint32Array(rawIndices) : rawIndices
      }

      appendOwnArrayItem(meshes, entry)
    }
  }

  return {
    meshes,
    toGeometries() {
      const geometries = []
      const count = safeArrayLength(meshes)
      for (let index = 0; index < count; index++) {
        if (!Object.hasOwn(meshes, index)) continue
        const mesh = meshes[index]
        const positions = ownProp(mesh, 'positions')
        if (!positions) {
          throw new Error(`glTF mesh primitive ${index} is missing required POSITION attribute`)
        }
        const rawIndices = ownProp(mesh, 'indices')
        const indices = rawIndices || generateIndices(Math.floor(positions.length / 3))
        const rawNormals = ownProp(mesh, 'normals')
        const normals = rawNormals || generateNormals(positions, indices)
        // glTF puts the image origin at the upper left. Surface textures
        // and generated UVs use the lower left. Keep the parsed mesh intact.
        const sourceUVs = ownProp(mesh, 'uvs')
        const uvs = sourceUVs ? new Float32Array(sourceUVs) : generateUVs(positions)
        if (sourceUVs) {
          for (let i = 1; i < uvs.length; i += 2) uvs[i] = 1 - uvs[i]
        }

        appendOwnArrayItem(geometries, new Geometry({
          positions,
          normals,
          uvs,
          indices: new Uint32Array(indices),
        }))
      }
      return geometries
    },
  }
}

/**
 * Generate sequential indices for non-indexed geometry.
 */
function generateIndices(vertexCount) {
  const indices = new Uint32Array(vertexCount)
  for (let i = 0; i < vertexCount; i++) {
    indices[i] = i
  }
  return indices
}

/**
 * Generate normals by computing face normals and averaging at shared vertices.
 */
function generateNormals(positions, indices) {
  const vertexCount = Math.floor(positions.length / 3)
  const accum = new Float64Array(vertexCount * 3)
  const normals = new Float32Array(vertexCount * 3)

  for (let i = 0; i + 2 < indices.length; i += 3) {
    const i0 = indices[i]
    const i1 = indices[i + 1]
    const i2 = indices[i + 2]
    if (
      !(i0 >= 0 && i0 < vertexCount &&
        i1 >= 0 && i1 < vertexCount &&
        i2 >= 0 && i2 < vertexCount)
    ) {
      continue
    }

    // Triangle vertices
    const ax = positions[i0 * 3], ay = positions[i0 * 3 + 1], az = positions[i0 * 3 + 2]
    const bx = positions[i1 * 3], by = positions[i1 * 3 + 1], bz = positions[i1 * 3 + 2]
    const cx = positions[i2 * 3], cy = positions[i2 * 3 + 1], cz = positions[i2 * 3 + 2]

    // Edge vectors
    let e1x = bx - ax, e1y = by - ay, e1z = bz - az
    let e2x = cx - ax, e2y = cy - ay, e2z = cz - az
    const maxEdge = Math.max(
      Math.abs(e1x), Math.abs(e1y), Math.abs(e1z),
      Math.abs(e2x), Math.abs(e2y), Math.abs(e2z)
    )
    // A non-finite face must not poison the normals of shared vertices.
    if (!Number.isFinite(maxEdge)) continue
    if (maxEdge > 0 && (maxEdge > 1e150 || maxEdge < 1e-150)) {
      e1x /= maxEdge; e1y /= maxEdge; e1z /= maxEdge
      e2x /= maxEdge; e2y /= maxEdge; e2z /= maxEdge
    }

    // Cross product (face normal, area-weighted in Float64 to avoid Float32 overflow/underflow)
    const nx = e1y * e2z - e1z * e2y
    const ny = e1z * e2x - e1x * e2z
    const nz = e1x * e2y - e1y * e2x

    // Accumulate into each vertex of this face
    accum[i0 * 3] += nx; accum[i0 * 3 + 1] += ny; accum[i0 * 3 + 2] += nz
    accum[i1 * 3] += nx; accum[i1 * 3 + 1] += ny; accum[i1 * 3 + 2] += nz
    accum[i2 * 3] += nx; accum[i2 * 3 + 1] += ny; accum[i2 * 3 + 2] += nz
  }

  // Normalize
  for (let i = 0; i < normals.length; i += 3) {
    const x = accum[i], y = accum[i + 1], z = accum[i + 2]
    const len = Math.hypot(x, y, z)
    if (Number.isFinite(len) && len > 0) {
      normals[i] = x / len
      normals[i + 1] = y / len
      normals[i + 2] = z / len
    } else {
      // Degenerate -- default to +Y
      normals[i] = 0
      normals[i + 1] = 1
      normals[i + 2] = 0
    }
  }

  return normals
}

/**
 * Generate UVs using planar projection as a fallback.
 * Projects onto the XY plane, normalized to [0, 1] based on bounding box.
 */
function generateUVs(positions) {
  const vertexCount = Math.floor(positions.length / 3)
  const uvs = new Float32Array(vertexCount * 2)

  // Find bounding box in X and Y
  let minX = Infinity, maxX = -Infinity
  let minY = Infinity, maxY = -Infinity

  for (let i = 0; i < vertexCount; i++) {
    const x = positions[i * 3]
    const y = positions[i * 3 + 1]
    if (Number.isFinite(x)) {
      if (x < minX) minX = x
      if (x > maxX) maxX = x
    }
    if (Number.isFinite(y)) {
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
  }

  const originX = Number.isFinite(minX) ? minX : 0
  const originY = Number.isFinite(minY) ? minY : 0
  const rawRangeX = Number.isFinite(maxX) && Number.isFinite(minX) ? maxX - minX : 1
  const rawRangeY = Number.isFinite(maxY) && Number.isFinite(minY) ? maxY - minY : 1
  const rangeX = Number.isFinite(rawRangeX) && rawRangeX > 0 ? rawRangeX : 1
  const rangeY = Number.isFinite(rawRangeY) && rawRangeY > 0 ? rawRangeY : 1

  for (let i = 0; i < vertexCount; i++) {
    const x = positions[i * 3]
    const y = positions[i * 3 + 1]
    const u = Number.isFinite(x) ? (x - originX) / rangeX : 0
    const v = Number.isFinite(y) ? (y - originY) / rangeY : 0
    uvs[i * 2] = Number.isFinite(u) ? u : 0
    uvs[i * 2 + 1] = Number.isFinite(v) ? v : 0
  }

  return uvs
}
