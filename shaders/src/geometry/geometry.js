/**
 * Canonical in-memory mesh representation.
 *
 * Everything that produces mesh data — primitives, procedural generators, the
 * glTF loader, the OBJ parser — returns a Geometry, and everything that uploads
 * mesh data to the GPU goes through deindex()/toPackedTextures(). One shape,
 * one packing entry point.
 */

import { numericViewLength } from '../scene/linalg.js'

const typedArrayTag = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag).get

/**
 * Texel grid dimensions for a de-indexed vertex count.
 * Mesh textures store one vertex per texel in a square-ish 2D grid.
 * @param {number} vertexCount - De-indexed vertex count
 * @returns {{ texWidth: number, texHeight: number }}
 */
export function meshTextureSize(vertexCount) {
  // An empty or non-finite mesh count would produce NaN/Infinity grid dimensions.
  // A 1x1 grid is the harmless empty upload: its single texel is zeroed, so its
  // position w is 0 and the shader reads it as an invalid vertex.
  if (typeof vertexCount !== 'number' || !Number.isFinite(vertexCount) || vertexCount <= 0) {
    return { texWidth: 1, texHeight: 1 }
  }
  const count = Math.ceil(vertexCount)
  const texWidth = Math.ceil(Math.sqrt(count))
  const texHeight = Math.ceil(count / texWidth)
  return { texWidth, texHeight }
}

function assertTextureSize(texWidth, texHeight) {
  if (!Number.isSafeInteger(texWidth) || texWidth <= 0 ||
      !Number.isSafeInteger(texHeight) || texHeight <= 0 ||
      !Number.isSafeInteger(texWidth * texHeight * 4)) {
    throw new RangeError('Mesh texture dimensions must be positive finite integers')
  }
}

function attributeLength(values) {
  if (!Array.isArray(values)) return numericViewLength(values)
  const length = values.length
  if (!Number.isInteger(length) || length < 0 || length > 0xffffffff) {
    throw new RangeError('Expected a finite array length')
  }
  return length
}

function completeAttribute(values, length) {
  if (attributeLength(values) !== length) return false
  if (Array.isArray(values)) {
    for (let i = 0; i < length; i++) {
      if (!Object.hasOwn(values, i)) return false
    }
  }
  return true
}

// A loaded generation must be drawn in full, including when rebuilding its wireframe.
export function packLoadedMesh(geometry, count, width, height) {
  assertTextureSize(width, height)
  if (!Number.isSafeInteger(count) || count < 1 || count % 3) throw new RangeError('Mesh must contain complete triangles')
  if (count > width * height) throw new RangeError('Mesh exceeds the loaded mesh slot capacity')
  const packed = geometry.toPackedTextures(width, height)
  // The backend uploads the full RGBA grid, including padding after the final triangle.
  const length = width * height * 4
  const vertexCount = ownProp(packed, 'vertexCount')
  const positionData = ownProp(packed, 'positionData')
  const normalData = ownProp(packed, 'normalData')
  const uvData = ownProp(packed, 'uvData')
  if (vertexCount !== count || !completeAttribute(positionData, length) ||
      !completeAttribute(normalData, length) || !completeAttribute(uvData, length)) {
    throw new Error('Incomplete mesh packing')
  }
  return { vertexCount, positionData, normalData, uvData }
}

export function isNumericArray(value) {
  if (Array.isArray(value)) return true
  const tag = typedArrayTag.call(value)
  return tag !== undefined && tag !== 'BigInt64Array' && tag !== 'BigUint64Array'
}

function copyFloat32FromArray(input) {
  const out = new Float32Array(attributeLength(input))
  for (let i = 0; i < out.length; i++) {
    out[i] = Object.hasOwn(input, i) ? input[i] : Number.NaN
  }
  return out
}

function copyIndices(input) {
  const out = new Uint32Array(attributeLength(input))
  for (let i = 0; i < out.length; i++) {
    const index = Object.hasOwn(input, i) ? input[i] : undefined
    // Keep invalid references out of bounds instead of wrapping to a real vertex.
    out[i] = Number.isInteger(index) && index >= 0 && index <= 0xffffffff ? index : 0xffffffff
  }
  return out
}

function toFloat32Attribute(input, label) {
  if (input === undefined || input === null) return new Float32Array(0)
  if (!isNumericArray(input)) {
    throw new TypeError(`Geometry ${label} must be a numeric Array or TypedArray`)
  }
  if (typedArrayTag.call(input) === 'Float32Array') return input
  return Array.isArray(input) ? copyFloat32FromArray(input) : new Float32Array(input)
}

function toUint32Attribute(input, label) {
  if (input === undefined || input === null) return new Uint32Array(0)
  if (!isNumericArray(input)) {
    throw new TypeError(`Geometry ${label} must be a numeric Array or TypedArray`)
  }
  const tag = typedArrayTag.call(input)
  if (tag === 'Uint32Array') return input
  if (tag === 'Uint16Array' || tag === 'Uint8Array') return new Uint32Array(input)
  return copyIndices(input)
}

function padFloat32Attribute(input, expectedLength, label) {
  if (input === undefined || input === null) return new Float32Array(expectedLength)
  if (ArrayBuffer.isView(input) && isNumericArray(input) && numericViewLength(input) === 0) {
    return new Float32Array(expectedLength)
  }
  const src = toFloat32Attribute(input, label)
  if (numericViewLength(src) >= expectedLength) return src
  const padded = new Float32Array(expectedLength)
  padded.set(src)
  return padded
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value)
}

function ownProp(obj, key) {
  return isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

export class Geometry {
  /**
   * @param {object} attrs
   * @param {ArrayLike<number>} attrs.positions - xyz per vertex
   * @param {ArrayLike<number>} attrs.normals - xyz per vertex
   * @param {ArrayLike<number>} [attrs.uvs] - uv per vertex; omitted means a
   *   zeroed uv per vertex, because deindex() reading past a missing uv array
   *   would write undefined (NaN) into the packed uv texture.
   * @param {ArrayLike<number>} attrs.indices
   */
  constructor(attrs = {}) {
    const positions = ownProp(attrs, 'positions')
    const normals = ownProp(attrs, 'normals')
    const uvs = ownProp(attrs, 'uvs')
    const indices = ownProp(attrs, 'indices')
    this.positions = toFloat32Attribute(positions, 'positions')
    const vertexCount = Math.floor(numericViewLength(this.positions) / 3)
    this.normals = padFloat32Attribute(normals, vertexCount * 3, 'normals')
    this.uvs = padFloat32Attribute(uvs, vertexCount * 2, 'uvs')
    this.indices = toUint32Attribute(indices, 'indices')
  }

  get vertexCount() {
    return Math.floor(numericViewLength(ownProp(this, 'positions')) / 3)
  }

  get triangleCount() {
    return Math.floor(numericViewLength(ownProp(this, 'indices')) / 3)
  }

  /**
   * Expand indexed attributes into flat triangle-soup arrays.
   * The backends draw meshes with drawArrays, so the GPU-side data is always
   * de-indexed.
   * @returns {{
   *   positions: Float32Array,  // xyz per vertex
   *   normals: Float32Array,    // xyz per vertex
   *   uvs: Float32Array,        // uv per vertex
   *   vertexCount: number
   * }}
   */
  deindex() {
    const positions = ownProp(this, 'positions')
    const normals = ownProp(this, 'normals')
    const uvs = ownProp(this, 'uvs')
    const indices = ownProp(this, 'indices')
    const vertexCount = numericViewLength(indices)
    const sourceVertexCount = Math.floor(numericViewLength(positions) / 3)
    const normalLength = numericViewLength(normals)
    const uvLength = numericViewLength(uvs)
    const expandedPos = new Float32Array(vertexCount * 3)
    const expandedNorm = new Float32Array(vertexCount * 3)
    const expandedUv = new Float32Array(vertexCount * 2)

    for (let i = 0; i < vertexCount; i++) {
      const idx = indices[i]
      if (idx >= sourceVertexCount) continue
      const p3 = idx * 3
      const p2 = idx * 2
      expandedPos[i * 3] = positions[p3]
      expandedPos[i * 3 + 1] = positions[p3 + 1]
      expandedPos[i * 3 + 2] = positions[p3 + 2]
      if (p3 + 2 < normalLength) {
        expandedNorm[i * 3] = normals[p3]
        expandedNorm[i * 3 + 1] = normals[p3 + 1]
        expandedNorm[i * 3 + 2] = normals[p3 + 2]
      }
      if (p2 + 1 < uvLength) {
        expandedUv[i * 2] = uvs[p2]
        expandedUv[i * 2 + 1] = uvs[p2 + 1]
      }
    }

    return {
      positions: expandedPos,
      normals: expandedNorm,
      uvs: expandedUv,
      vertexCount
    }
  }

  /**
   * Pack this geometry into texture-sized arrays for GPU upload.
   * Mesh textures store vertex data in a 2D grid where each texel is one
   * vertex; texels past the vertex count are left zeroed and their position w
   * marks them invalid.
   *
   * @param {number} texWidth - Mesh texture width (e.g., 256)
   * @param {number} texHeight - Mesh texture height (e.g., 256)
   * @returns {{
   *   positionData: Float32Array,  // RGBA32F: xyz, w=1 for valid vertex
   *   normalData: Float32Array,    // RGBA16F: xyz, w=0
   *   uvData: Float32Array,        // RGBA16F: uv, zw=0
   *   vertexCount: number
   * }}
   */
  toPackedTextures(texWidth, texHeight) {
    assertTextureSize(texWidth, texHeight)
    // Expand and validate the same source attributes, even when they are getters.
    const expand = this.deindex
    const source = expand === Geometry.prototype.deindex ? {
      positions: ownProp(this, 'positions'),
      normals: ownProp(this, 'normals'),
      uvs: ownProp(this, 'uvs'),
      indices: ownProp(this, 'indices')
    } : this
    const { positions, normals, uvs, vertexCount } = Reflect.apply(expand, source, [])
    const pixelCount = texWidth * texHeight

    if (vertexCount > pixelCount) {
      console.warn(`[Geometry] Mesh has ${vertexCount} vertices, but texture can only hold ${pixelCount}. Truncating.`)
    }

    const usedVertices = Math.min(vertexCount, pixelCount)

    // RGBA textures: 4 components per pixel
    const positionData = new Float32Array(pixelCount * 4)
    const normalData = new Float32Array(pixelCount * 4)
    const uvData = new Float32Array(pixelCount * 4)

    const sourceVertexCount = source === this ? this.vertexCount : Math.floor(numericViewLength(source.positions) / 3)
    const indices = ownProp(source, 'indices')
    for (let i = 0; i < usedVertices; i++) {
      // Keep the texel invalid when deindex skipped a missing source vertex.
      if (indices[i] >= sourceVertexCount) continue
      const pi = i * 4
      const vi3 = i * 3
      const vi2 = i * 2

      // Float32 conversion can overflow even when the source values were finite.
      if (!Number.isFinite(positions[vi3]) || !Number.isFinite(positions[vi3 + 1]) || !Number.isFinite(positions[vi3 + 2]) ||
          !Number.isFinite(normals[vi3]) || !Number.isFinite(normals[vi3 + 1]) || !Number.isFinite(normals[vi3 + 2]) ||
          !Number.isFinite(uvs[vi2]) || !Number.isFinite(uvs[vi2 + 1])) continue

      // Position: xyz, w=1 (valid vertex flag)
      positionData[pi] = positions[vi3]
      positionData[pi + 1] = positions[vi3 + 1]
      positionData[pi + 2] = positions[vi3 + 2]
      positionData[pi + 3] = 1.0  // Valid vertex

      // Normal: xyz, w=0
      normalData[pi] = normals[vi3]
      normalData[pi + 1] = normals[vi3 + 1]
      normalData[pi + 2] = normals[vi3 + 2]

      // UV: uv, zw=0
      uvData[pi] = uvs[vi2]
      uvData[pi + 1] = uvs[vi2 + 1]
    }

    // Texels past usedVertices stay zeroed: position w=0 marks them invalid.

    return {
      positionData,
      normalData,
      uvData,
      vertexCount: usedVertices
    }
  }
}
