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

/**
 * Normalize a binary buffer entry into `{ buffer, byteOffset, byteLength }`,
 * or `null` when absent. Rejects non-buffer objects so callers cannot pass a
 * typed array view or plain object into a typed-array copy constructor by accident.
 */
function normalizeBuffer(chunk, index) {
  if (chunk === null || chunk === undefined) {
    return null
  }
  if (chunk instanceof ArrayBuffer) {
    return { buffer: chunk, byteOffset: 0, byteLength: chunk.byteLength }
  }
  if (ArrayBuffer.isView(chunk)) {
    return { buffer: chunk.buffer, byteOffset: chunk.byteOffset, byteLength: chunk.byteLength }
  }
  throw new TypeError(`glTF buffer ${index} must be an ArrayBuffer or ArrayBufferView`)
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
  if (!(data instanceof ArrayBuffer) && !ArrayBuffer.isView(data)) {
    throw new TypeError('GLB data must be an ArrayBuffer or ArrayBufferView')
  }
  const buffer = data instanceof ArrayBuffer
    ? data
    : (data.buffer.byteLength === data.byteLength
      ? data.buffer
      : data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength))

  if (buffer.byteLength < 12) {
    throw new Error(`GLB header truncated: expected at least 12 bytes, got ${buffer.byteLength}`)
  }

  const headerView = new DataView(buffer)

  // 12-byte header
  const magic = headerView.getUint32(0, true)
  if (magic !== 0x46546C67) {
    throw new Error('Not a valid GLB file (bad magic)')
  }
  const version = headerView.getUint32(4, true)
  if (version !== 2) {
    throw new Error(`Unsupported glTF version: ${version}`)
  }
  // const totalLength = headerView.getUint32(8, true)

  // Parse chunks
  let offset = 12
  let jsonChunk = null
  let binChunk = null

  while (offset < buffer.byteLength) {
    if (offset + 8 > buffer.byteLength) {
      throw new Error(`GLB chunk header truncated at offset ${offset} (${buffer.byteLength} bytes)`)
    }
    const chunkLength = headerView.getUint32(offset, true)
    const chunkType = headerView.getUint32(offset + 4, true)
    const chunkDataOffset = offset + 8
    if (chunkDataOffset + chunkLength > buffer.byteLength) {
      throw new Error(
        `GLB chunk at offset ${offset} exceeds buffer bounds (${chunkDataOffset + chunkLength} > ${buffer.byteLength})`
      )
    }

    if (chunkType === 0x4E4F534A) {
      // JSON chunk
      const jsonBytes = new Uint8Array(buffer, chunkDataOffset, chunkLength)
      jsonChunk = JSON.parse(new TextDecoder().decode(jsonBytes))
    } else if (chunkType === 0x004E4942) {
      // BIN chunk
      binChunk = buffer.slice(chunkDataOffset, chunkDataOffset + chunkLength)
    }

    offset = chunkDataOffset + chunkLength
  }

  if (!jsonChunk) {
    throw new Error('GLB missing JSON chunk')
  }

  return parseGLTFInternal(jsonChunk, binChunk ? [binChunk] : [])
}

/**
 * Internal shared implementation for both parseGLB and parseGLTF.
 */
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
  if (!Array.isArray(list) || !Number.isSafeInteger(index) || index < 0 || index >= list.length) {
    return undefined
  }
  return list[index]
}

function parseGLTFInternal(jsonChunk, bufferChunks) {
  const prototype = jsonChunk && Object.getPrototypeOf(jsonChunk)
  if (!jsonChunk || typeof jsonChunk !== 'object' || Array.isArray(jsonChunk) ||
      (prototype !== null && Object.getPrototypeOf(prototype) !== null)) {
    throw new TypeError('glTF JSON must be a non-null plain object')
  }
  const normalizedBuffers = bufferChunks.map((chunk, i) => normalizeBuffer(chunk, i))

  // Helper: read an accessor's data as a typed array
  function readAccessor(accessorIndex) {
    const accessor = getArrayElement(jsonChunk.accessors, accessorIndex)
    if (!accessor || typeof accessor !== 'object' || Array.isArray(accessor)) {
      throw new Error(`glTF accessor ${formatGltfValue(accessorIndex)} not found`)
    }
    const TypedArrayCtor = typeof accessor.componentType === 'number' && Object.hasOwn(COMPONENT_TYPES, accessor.componentType)
      ? COMPONENT_TYPES[accessor.componentType]
      : undefined
    if (!TypedArrayCtor) {
      throw new Error(`Unknown component type: ${formatGltfValue(accessor.componentType)}`)
    }
    const numComponents = typeof accessor.type === 'string' && Object.hasOwn(TYPE_SIZES, accessor.type)
      ? TYPE_SIZES[accessor.type]
      : undefined
    if (!numComponents) {
      throw new Error(`Unknown accessor type: ${formatGltfValue(accessor.type)}`)
    }
    if (!Number.isSafeInteger(accessor.count) || accessor.count < 0 || accessor.count > Math.floor(Number.MAX_SAFE_INTEGER / numComponents)) {
      throw new Error(`glTF accessor ${formatGltfValue(accessorIndex)} has invalid count: ${formatGltfValue(accessor.count)}`)
    }

    // "When bufferView is undefined, the accessor MUST be initialized with
    // zeros" (glTF 2.0 5.1.1). Sparse accessors then substitute into that
    // base; we do not read sparse, so the zeros stand.
    if (accessor.bufferView === undefined) {
      return new TypedArrayCtor(accessor.count * numComponents)
    }

    const bufferView = getArrayElement(jsonChunk.bufferViews, accessor.bufferView)
    if (!bufferView || typeof bufferView !== 'object' || Array.isArray(bufferView)) {
      throw new Error(`glTF bufferView ${formatGltfValue(accessor.bufferView)} not found`)
    }
    const bufferIndex = bufferView.buffer ?? 0
    const binChunk = getArrayElement(normalizedBuffers, bufferIndex)
    if (!binChunk) {
      throw new Error(`glTF buffer ${formatGltfValue(bufferIndex)} is missing`)
    }

    const viewOffset = bufferView.byteOffset ?? 0
    const viewLength = bufferView.byteLength
    if (!Number.isSafeInteger(viewOffset) || viewOffset < 0) {
      throw new Error(`glTF bufferView ${formatGltfValue(accessor.bufferView)} has invalid byteOffset: ${formatGltfValue(viewOffset)}`)
    }
    if (!Number.isSafeInteger(viewLength) || viewLength < 0) {
      throw new Error(`glTF bufferView ${formatGltfValue(accessor.bufferView)} has invalid byteLength: ${formatGltfValue(viewLength)}`)
    }
    if (viewOffset > binChunk.byteLength || viewLength > binChunk.byteLength - viewOffset) {
      throw new Error(
        `glTF bufferView ${formatGltfValue(accessor.bufferView)} exceeds buffer ${formatGltfValue(bufferIndex)} bounds ` +
        `(${viewOffset + viewLength} > ${binChunk.byteLength})`
      )
    }

    const accOffset = accessor.byteOffset ?? 0
    if (!Number.isSafeInteger(accOffset) || accOffset < 0) {
      throw new Error(`glTF accessor ${formatGltfValue(accessorIndex)} has invalid byteOffset: ${formatGltfValue(accOffset)}`)
    }

    const count = accessor.count * numComponents
    const byteStride = bufferView.byteStride ?? 0
    const elementSize = TypedArrayCtor.BYTES_PER_ELEMENT * numComponents
    if (byteStride !== 0 && (!Number.isSafeInteger(byteStride) || byteStride < elementSize)) {
      throw new Error(`glTF bufferView ${formatGltfValue(accessor.bufferView)} has invalid byteStride: ${formatGltfValue(byteStride)}`)
    }

    const isStrided = byteStride !== 0 && byteStride !== elementSize
    const requiredBytes = accessor.count === 0
      ? 0
      : (isStrided ? (accessor.count - 1) * byteStride + elementSize : accessor.count * elementSize)
    if (accOffset + requiredBytes > viewLength) {
      throw new Error(
        `glTF accessor ${formatGltfValue(accessorIndex)} exceeds bufferView ${formatGltfValue(accessor.bufferView)} bounds ` +
        `(${accOffset + requiredBytes} > ${viewLength})`
      )
    }

    const baseByteOffset = binChunk.byteOffset + viewOffset + accOffset
    const readSlice = (absOffset, length) => {
      if (absOffset % TypedArrayCtor.BYTES_PER_ELEMENT === 0) {
        return new TypedArrayCtor(binChunk.buffer, absOffset, length)
      }
      const byteLen = length * TypedArrayCtor.BYTES_PER_ELEMENT
      return new TypedArrayCtor(binChunk.buffer.slice(absOffset, absOffset + byteLen), 0, length)
    }

    if (isStrided) {
      // Strided access: copy element by element
      const result = new TypedArrayCtor(count)
      for (let i = 0; i < accessor.count; i++) {
        const srcOffset = baseByteOffset + i * byteStride
        const src = readSlice(srcOffset, numComponents)
        result.set(src, i * numComponents)
      }
      return result
    }

    return readSlice(baseByteOffset, count)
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
  function readAttributeAsFloat(accessorIndex) {
    const raw = readAccessor(accessorIndex)
    const accessor = jsonChunk.accessors[accessorIndex]
    const divisor = accessor.normalized && Object.hasOwn(NORMALIZE_DIVISOR, accessor.componentType)
      ? NORMALIZE_DIVISOR[accessor.componentType]
      : 0
    if (!divisor) return new Float32Array(raw)

    const out = new Float32Array(raw.length)
    const signed = Object.hasOwn(NORMALIZE_SIGNED, accessor.componentType) &&
      NORMALIZE_SIGNED[accessor.componentType] === true
    for (let i = 0; i < raw.length; i++) {
      const value = raw[i] / divisor
      out[i] = signed && value < -1 ? -1 : value
    }
    return out
  }

  // Extract meshes from all primitives
  const meshes = []

  if (Array.isArray(jsonChunk.meshes)) {
    for (const mesh of jsonChunk.meshes) {
      if (!mesh || typeof mesh !== 'object' || !Array.isArray(mesh.primitives)) continue
      for (const primitive of mesh.primitives) {
        if (!primitive || typeof primitive !== 'object' || Array.isArray(primitive)) continue
        const entry = {
          positions: null,
          normals: null,
          uvs: null,
          indices: null,
        }

        const attributes = primitive.attributes && typeof primitive.attributes === 'object' ? primitive.attributes : {}

        // Positions (required)
        if (attributes.POSITION !== undefined) {
          entry.positions = readAttributeAsFloat(attributes.POSITION)
        }

        // Normals (optional)
        if (attributes.NORMAL !== undefined) {
          entry.normals = readAttributeAsFloat(attributes.NORMAL)
        }

        // UVs (optional)
        if (attributes.TEXCOORD_0 !== undefined) {
          entry.uvs = readAttributeAsFloat(attributes.TEXCOORD_0)
        }

        // Indices (optional but common)
        if (primitive.indices !== undefined) {
          const rawIndices = readAccessor(primitive.indices)
          // Normalize to Uint16Array or Uint32Array
          if (rawIndices instanceof Uint16Array || rawIndices instanceof Uint32Array) {
            entry.indices = rawIndices
          } else {
            entry.indices = new Uint32Array(rawIndices)
          }
        }

        meshes.push(entry)
      }
    }
  }

  return {
    meshes,
    toGeometries() {
      return meshes.map((mesh, index) => {
        const positions = mesh.positions
        if (!positions) {
          throw new Error(`glTF mesh primitive ${index} is missing required POSITION attribute`)
        }
        const indices = mesh.indices || generateIndices(Math.floor(positions.length / 3))
        const normals = mesh.normals || generateNormals(positions, indices)
        const uvs = mesh.uvs || generateUVs(positions)

        return new Geometry({
          positions,
          normals,
          uvs,
          indices: new Uint32Array(indices),
        })
      })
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
    if (maxEdge > 0 && Number.isFinite(maxEdge) && (maxEdge > 1e150 || maxEdge < 1e-150)) {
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
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }

  const rangeX = maxX - minX || 1
  const rangeY = maxY - minY || 1

  for (let i = 0; i < vertexCount; i++) {
    uvs[i * 2] = (positions[i * 3] - minX) / rangeX
    uvs[i * 2 + 1] = (positions[i * 3 + 1] - minY) / rangeY
  }

  return uvs
}
