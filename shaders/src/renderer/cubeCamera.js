// Cube-face camera math for seamless cubemap rendering.
// Pure functions — no GPU, no DOM. Shared by the render driver, export, preview.
//
// Camera sits at the origin looking OUT along each of the 6 axes. A face has an
// orthonormal basis (forward, right, up); a face pixel at (u, v) ∈ [-1,1]^2 maps to
//     dir = normalize(forward + u*right + v*up)        // 90-degree frustum
// Adjacent faces share identical edge directions — the source of cube seamlessness.

export const FACE_PX = 0, FACE_NX = 1, FACE_PY = 2, FACE_NY = 3, FACE_PZ = 4, FACE_NZ = 5

// forward = view direction; up = face "up". Order: +X,-X,+Y,-Y,+Z,-Z (GL cubemap order).
export const CUBE_FACES = [
  { name: 'px', forward: [1, 0, 0], up: [0, -1, 0] },
  { name: 'nx', forward: [-1, 0, 0], up: [0, -1, 0] },
  { name: 'py', forward: [0, 1, 0], up: [0, 0, 1] },
  { name: 'ny', forward: [0, -1, 0], up: [0, 0, -1] },
  { name: 'pz', forward: [0, 0, 1], up: [0, -1, 0] },
  { name: 'nz', forward: [0, 0, -1], up: [0, -1, 0] },
]

const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
]
const dot = (x, y, z, b) => x * b[0] + y * b[1] + z * b[2]
const normalize = (v) => {
  const maxAbs = Math.max(Math.abs(v[0]), Math.abs(v[1]), Math.abs(v[2]))
  if (maxAbs > 1e150) {
    const sx = v[0] / maxAbs
    const sy = v[1] / maxAbs
    const sz = v[2] / maxAbs
    const sl = Math.hypot(sx, sy, sz)
    return [sx / sl, sy / sl, sz / sl]
  }
  const l = Math.hypot(v[0], v[1], v[2])
  return [v[0] / l, v[1] / l, v[2] / l]
}

function formatValue(value) {
  if (typeof value === 'string') return value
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

function assertValidFace(face) {
  if (!Number.isInteger(face) || face < 0 || face >= CUBE_FACES.length) {
    throw new RangeError(`Cube face index must be an integer in 0..5, got ${formatValue(face)}`)
  }
  return CUBE_FACES[face]
}

// right = cross(up, forward) so (right, up, forward) is right-handed.
export function faceRight(face) {
  const f = assertValidFace(face)
  return cross(f.up, f.forward)
}

export function faceDirection(face, u, v) {
  const f = assertValidFace(face)
  if (typeof u !== 'number' || !Number.isFinite(u) || typeof v !== 'number' || !Number.isFinite(v)) {
    throw new RangeError(`faceDirection u and v must be finite numbers, got (${formatValue(u)}, ${formatValue(v)})`)
  }
  const r = faceRight(face)
  return normalize([
    f.forward[0] + u * r[0] + v * f.up[0],
    f.forward[1] + u * r[1] + v * f.up[1],
    f.forward[2] + u * r[2] + v * f.up[2],
  ])
}

const typedArrayToStringTag = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype),
  Symbol.toStringTag,
)?.get

function isNumericVectorLike(value) {
  if (Array.isArray(value)) return true
  if (!ArrayBuffer.isView(value) || !typedArrayToStringTag) return false
  const tag = typedArrayToStringTag.call(value)
  return tag !== undefined
    && tag !== 'BigInt64Array'
    && tag !== 'BigUint64Array'
    && !value.buffer?.detached
}

// Inverse, correct by construction: choose the face whose forward axis is most
// aligned with dir, then recover (u, v) by projecting onto that face's basis.
export function directionToFaceUV(dir) {
  if (!isNumericVectorLike(dir) || dir.length < 3) {
    throw new RangeError('directionToFaceUV requires a 3-element numeric vector')
  }
  if (Array.isArray(dir) && !(Object.hasOwn(dir, 0) && Object.hasOwn(dir, 1) && Object.hasOwn(dir, 2))) {
    throw new RangeError('directionToFaceUV requires a 3-element numeric vector')
  }
  const dx = dir[0], dy = dir[1], dz = dir[2]
  if (
    typeof dx !== 'number' || !Number.isFinite(dx) ||
    typeof dy !== 'number' || !Number.isFinite(dy) ||
    typeof dz !== 'number' || !Number.isFinite(dz)
  ) {
    throw new RangeError('directionToFaceUV requires finite vector components')
  }
  if (!(Math.hypot(dx, dy, dz) > 0)) {
    throw new RangeError('directionToFaceUV requires a non-zero direction vector')
  }
  let best = 0, bestDot = -Infinity
  for (let face = 0; face < 6; face++) {
    const d = dot(dx, dy, dz, CUBE_FACES[face].forward)
    if (d > bestDot) { bestDot = d; best = face }
  }
  const f = CUBE_FACES[best]
  const r = faceRight(best)
  return { face: best, u: dot(dx, dy, dz, r) / bestDot, v: dot(dx, dy, dz, f.up) / bestDot }
}

// Column-major [right | up | forward] for a mat3 uniform. The shader computes
// dir = normalize(basis * vec3(u, v, 1)).
export function faceBasisMat3(face) {
  const f = assertValidFace(face)
  const r = faceRight(face)
  return [r[0], r[1], r[2], f.up[0], f.up[1], f.up[2], f.forward[0], f.forward[1], f.forward[2]]
}

// Precomputed once at import — avoids per-frame allocation in renderCubemap.
export const CUBE_FACE_BASES = [0, 1, 2, 3, 4, 5].map(faceBasisMat3)
