// Assemble 6 cube faces (+X,-X,+Y,-Y,+Z,-Z) into export layouts. Pure pixel math.
const FACE_NAMES = ['px', 'nx', 'py', 'ny', 'pz', 'nz']

export function faceFileNames() {
  return Array.from({ __proto__: null, length: FACE_NAMES.length }, (_, i) => `${FACE_NAMES[i]}.png`)
}

// Horizontal cross (4 cols × 3 rows), ordered for THESE face bases so adjacent
// cells share cube edges. Equator L→R: +X +Z -X -Z; +Y above +Z, -Y below.
//        [+Y]
//   [+X] [+Z] [-X] [-Z]
//        [-Y]
// Guarantee (proven in test/cubeExport.test.js): ray directions are CONTINUOUS
// across every interior border, under the shader's (u,-v,1) formula and top-down
// readback (webgl2.js readPixels flips gl.readPixels to top-down). Residual per-pixel
// border diffs are sub-texel sampling that scales ~1/size — negligible for volumetric;
// only an isosurface grazing a border shows a thin, resolution-shrinking line. The
// ordering depends on top-down readback: a bottom-up buffer would flip the +Y/-Y caps.
// Grid cell (col, row) per face index (px,nx,py,ny,pz,nz):
export const CROSS_CELL = [
  [0, 1], // +X
  [2, 1], // -X
  [1, 0], // +Y
  [1, 2], // -Y
  [1, 1], // +Z
  [3, 1], // -Z
]

const TYPED_ARRAY_PROTO = Object.getPrototypeOf(Uint8Array.prototype)
const TYPED_ARRAY_TAG = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, Symbol.toStringTag)?.get
const TYPED_ARRAY_BUFFER = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'buffer')?.get
const TYPED_ARRAY_BYTE_OFFSET = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'byteOffset')?.get
const TYPED_ARRAY_BYTE_LENGTH = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'byteLength')?.get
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

function inspectUint8Array(value) {
  if (value === null || typeof value !== 'object' || !TYPED_ARRAY_TAG || !TYPED_ARRAY_AT) return { match: false }
  let tag
  try {
    tag = TYPED_ARRAY_TAG.call(value)
  } catch {
    return { match: false }
  }
  if (tag !== 'Uint8Array') return { match: false }
  try {
    TYPED_ARRAY_AT.call(value, 0)
    const buffer = TYPED_ARRAY_BUFFER.call(value)
    if (isBufferDetached(buffer)) return { match: true, detached: true }
    return {
      match: true,
      detached: false,
      buffer,
      byteOffset: TYPED_ARRAY_BYTE_OFFSET.call(value),
      byteLength: TYPED_ARRAY_BYTE_LENGTH.call(value),
    }
  } catch {
    return { match: true, detached: true }
  }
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

export function crossLayout(faces) {
  if (!Array.isArray(faces)) {
    throw new TypeError('crossLayout requires an array of 6 faces')
  }
  const count = faces.length
  if (count !== 6) {
    throw new RangeError(`crossLayout requires 6 faces, got ${formatValue(count)}`)
  }
  const first = Object.hasOwn(faces, 0) ? faces[0] : undefined
  if (!first || typeof first !== 'object' || Array.isArray(first)) {
    throw new TypeError('crossLayout face 0 must be an object')
  }
  const size = Object.hasOwn(first, 'width') ? first.width : undefined
  if (!Number.isSafeInteger(size) || size <= 0) {
    throw new RangeError(`crossLayout face size must be a positive safe integer, got ${formatValue(size)}`)
  }
  const expectedBytes = size * size * 4
  const totalCrossBytes = size * size * 48
  if (!Number.isSafeInteger(expectedBytes) || !Number.isSafeInteger(totalCrossBytes)) {
    throw new RangeError(`crossLayout output buffer size exceeds safe integer limit for face size ${size}`)
  }
  const faceData = new Array(6)
  for (let f = 0; f < 6; f++) {
    const face = f === 0 ? first : (Object.hasOwn(faces, f) ? faces[f] : undefined)
    if (!face || typeof face !== 'object' || Array.isArray(face)) {
      throw new TypeError(`crossLayout face ${f} must be an object`)
    }
    const faceWidth = f === 0 ? size : (Object.hasOwn(face, 'width') ? face.width : undefined)
    const faceHeight = Object.hasOwn(face, 'height') ? face.height : undefined
    if (faceWidth !== size || faceHeight !== size) {
      throw new RangeError(
        `crossLayout face ${f} dimensions (${formatValue(faceWidth)}x${formatValue(faceHeight)}) must match ${size}x${size}`
      )
    }
    const faceBytes = Object.hasOwn(face, 'data') ? face.data : undefined
    const inspected = inspectUint8Array(faceBytes)
    if (!inspected.match) {
      throw new TypeError(`crossLayout face ${f} data must be a Uint8Array`)
    }
    if (inspected.detached) {
      throw new TypeError(`crossLayout face ${f} data buffer is detached`)
    }
    if (inspected.byteLength < expectedBytes) {
      throw new RangeError(
        `crossLayout face ${f} data is too short (${inspected.byteLength} < ${expectedBytes} bytes)`
      )
    }
    Object.defineProperty(faceData, f, {
      __proto__: null,
      value: faceBytes, enumerable: true, writable: true, configurable: true
    })
  }
  const W = size * 4, H = size * 3
  const data = new Uint8Array(W * H * 4)
  for (let f = 0; f < 6; f++) {
    const cell = Object.hasOwn(CROSS_CELL, f) ? CROSS_CELL[f] : undefined
    if (!Array.isArray(cell) || !Object.hasOwn(cell, 0)) throw new TypeError(`Missing cross column for face ${f}`)
    const cx = cell[0]
    if (!Object.hasOwn(cell, 1)) throw new TypeError(`Missing cross row for face ${f}`)
    const cy = cell[1]
    const live = inspectUint8Array(faceData[f])
    if (!live.match || live.detached) {
      throw new TypeError(`crossLayout face ${f} data buffer is detached`)
    }
    if (live.byteLength < expectedBytes) {
      throw new RangeError(
        `crossLayout face ${f} data is too short (${live.byteLength} < ${expectedBytes} bytes)`
      )
    }
    const src = new Uint8Array(live.buffer, live.byteOffset, expectedBytes)
    const ox = cx * size, oy = cy * size
    for (let y = 0; y < size; y++) {
      const dstRow = ((oy + y) * W + ox) * 4
      const srcRow = (y * size) * 4
      data.set(src.subarray(srcRow, srcRow + size * 4), dstRow)
    }
  }
  return { width: W, height: H, data }
}
