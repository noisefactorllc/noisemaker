// shaders/src/scene/math.js
import { vec3, mat4, quat, resolveViewUp } from './linalg.js'

const typedArrayTag = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag
).get

export function isFloat32View(value) {
  return typedArrayTag.call(value) === 'Float32Array'
}

function isNumericArrayLike(v) {
  if (Array.isArray(v)) return true
  const tag = typedArrayTag.call(v)
  return tag !== undefined && tag !== 'BigInt64Array' && tag !== 'BigUint64Array'
}

function assertVec(v, minLen, label) {
  if (!isNumericArrayLike(v) || v.length < minLen) {
    throw new TypeError(`${label} requires a ${minLen}-element vector`)
  }
  if (Array.isArray(v)) {
    for (let i = 0; i < minLen; i++) {
      if (!Object.hasOwn(v, i)) {
        throw new TypeError(`${label} requires a ${minLen}-element vector`)
      }
    }
  }
}

function assertOutBuffer(out, minLen, label) {
  if (Array.isArray(out) && out.length < minLen) out.length = minLen
  if (isNumericArrayLike(out) && out.length >= minLen) return
  throw new TypeError(`${label} requires an output buffer of length >= ${minLen}`)
}

export function degToRad(deg) {
  const product = deg * Math.PI
  return Number.isFinite(product) ? product / 180 : deg / 180 * Math.PI
}

export function radToDeg(rad) {
  const product = rad * 180
  return Number.isFinite(product) ? product / Math.PI : rad / Math.PI * 180
}

export function eulerToQuat(eulerDeg) {
  assertVec(eulerDeg, 3, 'eulerToQuat')
  const q = quat.create()
  quat.fromEuler(q, eulerDeg[0], eulerDeg[1], eulerDeg[2])
  return q
}

const GIMBAL_LOCK_EPS = 1e-6

export function quatToEuler(q) {
  assertVec(q, 4, 'quatToEuler')
  const x = q[0], y = q[1], z = q[2], w = q[3]
  const sinp = 2 * (w * y - z * x)
  if (Math.abs(sinp) >= 1 - GIMBAL_LOCK_EPS) {
    // Gimbal lock: pitch at +/-90 degrees.
    // Convention: set yaw = 0, solve roll consistently for both poles and both q / -q.
    const sign = sinp >= 0 ? 1 : -1
    let roll = 2 * Math.atan2(x - sign * z, w + sign * y)
    if (roll > Math.PI) roll -= 2 * Math.PI
    else if (roll < -Math.PI) roll += 2 * Math.PI
    const pitch = sign * Math.PI / 2
    return [radToDeg(roll), radToDeg(pitch), 0]
  }
  const sinr_cosp = 2 * (w * x + y * z)
  const cosr_cosp = 1 - 2 * (x * x + y * y)
  const roll = Math.atan2(sinr_cosp, cosr_cosp)
  const pitch = Math.asin(Math.max(-1, Math.min(1, sinp)))
  const siny_cosp = 2 * (w * z + x * y)
  const cosy_cosp = 1 - 2 * (y * y + z * z)
  const yaw = Math.atan2(siny_cosp, cosy_cosp)
  return [radToDeg(roll), radToDeg(pitch), radToDeg(yaw)]
}

export function composeTransform(position, rotationDeg, scale) {
  assertVec(position, 3, 'composeTransform position')
  assertVec(rotationDeg, 3, 'composeTransform rotationDeg')
  assertVec(scale, 3, 'composeTransform scale')
  const out = mat4.create()
  const q = eulerToQuat(rotationDeg)
  mat4.fromRotationTranslationScale(out, q,
    vec3.fromValues(position[0], position[1], position[2]),
    vec3.fromValues(scale[0], scale[1], scale[2])
  )
  return out
}

export function decomposeTransform(source) {
  assertVec(source, 16, 'decomposeTransform')
  let matrix = source
  if (Array.isArray(source)) {
    // Read the affine rows once so rotation, scaling and handedness agree.
    matrix = new Array(16)
    for (let i = 0; i < 16; i++) {
      if (i % 4 === 3) continue
      if (!Object.hasOwn(source, i)) throw new TypeError('decomposeTransform requires a 16-element vector')
      matrix[i] = source[i]
    }
  }
  const position = vec3.create()
  const rotation = quat.create()
  const scale = vec3.create()
  mat4.getTranslation(position, matrix)
  mat4.getRotation(rotation, matrix)
  mat4.getScaling(scale, matrix)
  if (scale[0] > 0 && scale[1] > 0 && scale[2] > 0 &&
      Number.isFinite(scale[0]) && Number.isFinite(scale[1]) && Number.isFinite(scale[2])) {
    const a = matrix[0] / scale[0], b = matrix[1] / scale[0], c = matrix[2] / scale[0]
    const d = matrix[4] / scale[1], e = matrix[5] / scale[1], f = matrix[6] / scale[1]
    const g = matrix[8] / scale[2], h = matrix[9] / scale[2], i = matrix[10] / scale[2]
    const det = a * (e * i - f * h) - d * (b * i - c * h) + g * (b * f - c * e)
    if (det < 0) scale[0] = -scale[0]
  }
  return {
    position: Array.from(position),
    rotation: Array.from(quatToEuler(rotation)),
    scale: Array.from(scale)
  }
}

/**
 * Float32 stand-ins for the eye/centre/up a view matrix is built from.
 *
 * The three vectors used to be `vec3.fromValues(...)`, which rounds each
 * component to float32 before matrix arithmetic. Handing
 * `mat4.lookAt` the caller's plain (float64) arrays instead would do the
 * normalisation at double precision and round only the result, moving the
 * matrix by an ulp or two. These buffers keep the original rounding, and
 * keep the call allocation-free: it sits on the per-frame render path, which
 * is single-threaded and never yields between the copy and the call.
 */
const LOOK_EYE = new Float32Array(3)
const LOOK_CENTER = new Float32Array(3)
const LOOK_UP = new Float32Array(3)

/**
 * The up direction a view matrix is built from, written into `out`.
 *
 * It is `up`, unless the view runs exactly along `up`, as it does for an eye
 * straight above or straight below its centre. That pair gives no sideways
 * direction, so the image top is then the one a viewer on the +Z side arrives
 * at by tilting until the view is vertical: -Z looking down, +Z looking up.
 * Where `up` itself lies along Z, the view takes +Y. An `up` of no length
 * stands for +Y.
 *
 * A view the least bit off its up vector has a sideways direction of its own
 * and keeps it.
 *
 * A mirrored camera mirrors this vector and not `up`: the two differ exactly
 * where the main view has nothing else to define it.
 *
 * The inputs are rounded to float32 first, as lookAtMatrix rounds them, so the
 * answer is the same from either side of that rounding. `out` may be `up`.
 * @param {ArrayLike<number>} out - Destination vector
 * @param {ArrayLike<number>} eye - Eye position
 * @param {ArrayLike<number>} center - Point looked at
 * @param {ArrayLike<number>} up - Up direction asked for
 * @returns {ArrayLike<number>} out
 */
export function viewUp(out, eye, center, up) {
  assertOutBuffer(out, 3, 'viewUp out')
  assertVec(eye, 3, 'viewUp eye')
  assertVec(center, 3, 'viewUp center')
  assertVec(up, 3, 'viewUp up')
  return resolveViewUp(out, eye, center, up)
}

/**
 * View matrix for an eye looking at a centre, written into `out`.
 *
 * `out` is written in every case — `mat4.lookAt` fills all sixteen elements,
 * and its degenerate eye-equals-centre branch writes an identity — so a reused
 * buffer can never carry a previous frame's value forward.
 *
 * The matrix is built from viewUp(), so an eye straight above or below its
 * centre gets a full view too.
 * @param {Float32Array} out - Destination matrix
 * @param {ArrayLike<number>} eye - Eye position
 * @param {ArrayLike<number>} center - Point looked at
 * @param {ArrayLike<number>} up - Up direction
 * @returns {Float32Array} out
 */
export function lookAtMatrix(out, eye, center, up) {
  assertOutBuffer(out, 16, 'lookAtMatrix out')
  assertVec(eye, 3, 'lookAtMatrix eye')
  assertVec(center, 3, 'lookAtMatrix center')
  assertVec(up, 3, 'lookAtMatrix up')
  for (let i = 0; i < 3; i++) {
    LOOK_EYE[i] = eye[i]
    LOOK_CENTER[i] = center[i]
    LOOK_UP[i] = up[i]
  }
  mat4.lookAt(out, LOOK_EYE, LOOK_CENTER, LOOK_UP)
  return out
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

function assertPositiveFinite(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${label} must be a positive finite number, got ${formatValue(value)}`)
  }
}

function assertPerspectiveFov(fovDeg) {
  if (typeof fovDeg !== 'number' || !Number.isFinite(fovDeg) || fovDeg <= 0 || fovDeg >= 180) {
    throw new RangeError(`fovDeg must be a finite number strictly between 0 and 180, got ${formatValue(fovDeg)}`)
  }
  const f = 1 / Math.tan(degToRad(fovDeg) / 2)
  if (!Number.isFinite(f)) {
    throw new RangeError(`fovDeg ${fovDeg} produces a non-finite focal length`)
  }
}

function assertPerspectivePlanes(near, far, allowInfiniteFar) {
  assertPositiveFinite(near, 'near')
  if (allowInfiniteFar && (far === null || far === undefined || far === Infinity)) return
  if (typeof far !== 'number' || !Number.isFinite(far) || far <= near) {
    throw new RangeError(`far (${formatValue(far)}) must be a finite number greater than near (${near})`)
  }
}

function assertOrthoPlanes(near, far) {
  if (typeof near !== 'number' || !Number.isFinite(near)) {
    throw new RangeError(`near must be a finite number, got ${formatValue(near)}`)
  }
  if (typeof far !== 'number' || !Number.isFinite(far)) {
    throw new RangeError(`far must be a finite number, got ${formatValue(far)}`)
  }
  if (far <= near || !Number.isFinite(far - near)) {
    throw new RangeError(`far (${far}) must be greater than near (${near}) with finite span`)
  }
}

function assertTileRect(tile) {
  if (!tile || typeof tile !== 'object' || Array.isArray(tile)) {
    throw new RangeError('tile must be an object with finite offset and positive dimensions')
  }
  const x = Object.hasOwn(tile, 'x') ? tile.x : undefined
  const y = Object.hasOwn(tile, 'y') ? tile.y : undefined
  const width = Object.hasOwn(tile, 'width') ? tile.width : undefined
  const height = Object.hasOwn(tile, 'height') ? tile.height : undefined
  const fullWidth = Object.hasOwn(tile, 'fullWidth') ? tile.fullWidth : undefined
  const fullHeight = Object.hasOwn(tile, 'fullHeight') ? tile.fullHeight : undefined
  if (typeof x !== 'number' || !Number.isFinite(x)) {
    throw new RangeError(`tile.x must be a finite number, got ${formatValue(x)}`)
  }
  if (typeof y !== 'number' || !Number.isFinite(y)) {
    throw new RangeError(`tile.y must be a finite number, got ${formatValue(y)}`)
  }
  assertPositiveFinite(width, 'tile.width')
  assertPositiveFinite(height, 'tile.height')
  assertPositiveFinite(fullWidth, 'tile.fullWidth')
  assertPositiveFinite(fullHeight, 'tile.fullHeight')
  return { x, y, width, height, fullWidth, fullHeight }
}

function assertProjectionEntries(out, nonZeroEntries, finiteEntries, label) {
  const isF32 = isFloat32View(out)
  for (const value of nonZeroEntries) {
    const stored = isF32 ? Math.fround(value) : value
    if (!Number.isFinite(stored) || stored === 0) {
      throw new RangeError(`${label} produces non-finite or zero-scale projection entry`)
    }
  }
  for (const value of finiteEntries) {
    const stored = isF32 ? Math.fround(value) : value
    if (!Number.isFinite(stored)) {
      throw new RangeError(`${label} produces non-finite projection entry`)
    }
  }
}

function sumScaled(a, b, inv) {
  const raw = (a + b) * inv
  return Number.isFinite(raw) ? raw : a * inv + b * inv
}

function negSumDiv(a, b, span) {
  const raw = -(a + b) / span
  return Number.isFinite(raw) ? raw : -(a / span + b / span)
}

/**
 * Symmetric perspective projection, written into `out`.
 * @param {Float32Array} out - Destination matrix
 * @param {number} fovDeg - Vertical field of view in degrees
 * @param {number} aspect - Width / height of the target
 * @param {number} near - Near plane distance
 * @param {number} far - Far plane distance
 * @returns {Float32Array} out
 */
export function perspectiveMatrix(out, fovDeg, aspect, near, far) {
  assertOutBuffer(out, 16, 'perspectiveMatrix out')
  assertPerspectiveFov(fovDeg)
  assertPositiveFinite(aspect, 'aspect')
  assertPerspectivePlanes(near, far, true)
  const f = 1 / Math.tan(degToRad(fovDeg) / 2)
  const m0 = f / aspect
  let m10 = -1, m14 = -2 * near
  if (far != null && far !== Infinity) {
    const inv = 1 / (near - far)
    m10 = sumScaled(far, near, inv)
    const rawM14 = 2 * far * near * inv
    m14 = Number.isFinite(rawM14) && rawM14 !== 0 ? rawM14 : 2 * near * (far / (near - far))
  }
  assertProjectionEntries(out, [m0, f, m10, m14], [], 'perspectiveMatrix')
  mat4.perspective(out, degToRad(fovDeg), aspect, near, far)
  return out
}

/**
 * The projection matrix for ONE TILE of a larger image.
 *
 * Hi-res export renders the image in tiles (Pipeline.setTileRegion). A 2D
 * effect is told the tile's pixel offset and the full image size and shifts its
 * own gl_FragCoord to recover a full-image pixel. A projected view has no such
 * coordinate to shift — its pixels come from the rasterizer — so the equivalent
 * for a camera is to restrict its frustum to the tile's sub-rectangle. That
 * renders exactly the tile's content, at the tile's full resolution, with no
 * shader change at all: the projection matrix is the only thing that moves.
 *
 * Derivation. `perspectiveMatrix(out, fov, aspect, near, far)` is, by definition,
 * the symmetric frustum
 *
 *   top = near * tan(fov / 2)      right = top * aspect
 *   frustum(-right, right, -top, top, near, far)
 *
 * The near-plane rectangle [-right, right] x [-top, top] maps onto the whole
 * image. A tile owning image pixels [x, x + width) x [y, y + height) therefore
 * owns the same fraction of that rectangle, so its bounds are the full ones
 * linearly interpolated by the tile's pixel fractions. The result is an
 * off-centre (asymmetric) frustum — mat4.frustum, not mat4.perspective — and
 * the four tiles of a 2x2 split tessellate the original frustum exactly.
 *
 * `aspect` is the FULL image's, not the tile's: the slicing is what gives the
 * tile its own aspect, and deriving from the tile's would stretch every tile.
 *
 * Tile offsets are measured from the BOTTOM-LEFT of the full image, matching
 * the 2D path (gl_FragCoord.y is bottom-up, and the tile-parity gate crops
 * full frames from the bottom-left on both backends).
 *
 * @param {Float32Array} out - Destination matrix
 * @param {number} fovDeg - Vertical field of view in degrees
 * @param {number} near - Near plane distance
 * @param {number} far - Far plane distance
 * @param {{x: number, y: number, width: number, height: number,
 *          fullWidth: number, fullHeight: number}} tile - Tile rectangle in
 *   full-image pixels, with the origin at the bottom-left
 * @returns {Float32Array} out, the off-centre projection matrix for the tile
 */
export function tileFrustumMatrix(out, fovDeg, near, far, tile) {
  assertOutBuffer(out, 16, 'tileFrustumMatrix out')
  assertPerspectiveFov(fovDeg)
  assertPerspectivePlanes(near, far, false)
  const rect = assertTileRect(tile)
  const top = near * Math.tan(degToRad(fovDeg) * 0.5)
  const right = top * (rect.fullWidth / rect.fullHeight)

  const left = -right + 2 * right * (rect.x / rect.fullWidth)
  const tileRight = -right + 2 * right * ((rect.x + rect.width) / rect.fullWidth)
  const bottom = -top + 2 * top * (rect.y / rect.fullHeight)
  const tileTop = -top + 2 * top * ((rect.y + rect.height) / rect.fullHeight)
  if (!Number.isFinite(tileRight - left) || tileRight === left ||
      !Number.isFinite(tileTop - bottom) || tileTop === bottom) {
    throw new RangeError('tileFrustumMatrix bounds are degenerate')
  }
  const rl = 1 / (tileRight - left), tb = 1 / (tileTop - bottom), nf = 1 / (near - far)
  const rawM14 = 2 * far * near * nf
  const m14 = Number.isFinite(rawM14) && rawM14 !== 0 ? rawM14 : 2 * near * (far / (near - far))
  assertProjectionEntries(
    out,
    [2 * near * rl, 2 * near * tb, sumScaled(far, near, nf), m14],
    [sumScaled(tileRight, left, rl), sumScaled(tileTop, bottom, tb)],
    'tileFrustumMatrix'
  )

  mat4.frustum(out, left, tileRight, bottom, tileTop, near, far)
  return out
}

/**
 * A GL orthographic projection with vertical extent `height`, centred on the
 * view axis. The horizontal extent is `height` times `aspect`.
 *
 * @param {Float32Array} out - Destination matrix
 * @param {number} height - Vertical extent of the view, in world units
 * @param {number} aspect - Width / height of the target
 * @param {number} near - Near plane distance
 * @param {number} far - Far plane distance
 * @returns {Float32Array} out
 */
export function orthographicMatrix(out, height, aspect, near, far) {
  assertOutBuffer(out, 16, 'orthographicMatrix out')
  assertPositiveFinite(height, 'height')
  assertPositiveFinite(aspect, 'aspect')
  assertOrthoPlanes(near, far)
  const top = height / 2
  const right = top * aspect
  const m0 = 1 / right
  const m5 = 1 / top
  const m10 = -2 / (far - near)
  const m14 = negSumDiv(far, near, far - near)
  assertProjectionEntries(out, [m0, m5, m10], [m14], 'orthographicMatrix')
  if (Array.isArray(out) && out.length < 16) out.length = 16
  out.fill(0)
  out[0] = m0
  out[5] = m5
  out[10] = m10
  out[14] = m14
  out[15] = 1
  return out
}

/**
 * The orthographic projection for ONE TILE of a larger image: the counterpart
 * of tileFrustumMatrix for orthographicMatrix. The full view's rectangle,
 * `height` tall and `height` times the FULL image's aspect wide, is sliced by
 * the tile's pixel fractions, so the tiles of a split tessellate the full view.
 *
 * @param {Float32Array} out - Destination matrix
 * @param {number} height - Vertical extent of the full view, in world units
 * @param {number} near - Near plane distance
 * @param {number} far - Far plane distance
 * @param {{x: number, y: number, width: number, height: number,
 *          fullWidth: number, fullHeight: number}} tile - Tile rectangle in
 *   full-image pixels, with the origin at the bottom-left
 * @returns {Float32Array} out
 */
export function tileOrthographicMatrix(out, height, near, far, tile) {
  assertOutBuffer(out, 16, 'tileOrthographicMatrix out')
  assertPositiveFinite(height, 'height')
  assertOrthoPlanes(near, far)
  const rect = assertTileRect(tile)
  const top = height / 2
  const right = top * (rect.fullWidth / rect.fullHeight)

  const left = -right + 2 * right * (rect.x / rect.fullWidth)
  const tileRight = -right + 2 * right * ((rect.x + rect.width) / rect.fullWidth)
  const bottom = -top + 2 * top * (rect.y / rect.fullHeight)
  const tileTop = -top + 2 * top * ((rect.y + rect.height) / rect.fullHeight)
  if (!Number.isFinite(tileRight - left) || tileRight === left ||
      !Number.isFinite(tileTop - bottom) || tileTop === bottom) {
    throw new RangeError('tileOrthographicMatrix bounds are degenerate')
  }
  const m0 = 2 / (tileRight - left)
  const m5 = 2 / (tileTop - bottom)
  const m10 = -2 / (far - near)
  const m12 = negSumDiv(tileRight, left, tileRight - left)
  const m13 = negSumDiv(tileTop, bottom, tileTop - bottom)
  const m14 = negSumDiv(far, near, far - near)
  assertProjectionEntries(out, [m0, m5, m10], [m12, m13, m14], 'tileOrthographicMatrix')

  if (Array.isArray(out) && out.length < 16) out.length = 16
  out.fill(0)
  out[0] = m0
  out[5] = m5
  out[10] = m10
  out[12] = m12
  out[13] = m13
  out[14] = m14
  out[15] = 1
  return out
}

function reflectAcrossPlane(out, value, origin, normal) {
  const x = origin ? origin[0] : 0
  const y = origin ? origin[1] : 0
  const z = origin ? origin[2] : 0
  let twice = 2 * ((value[0] - x) * normal[0] + (value[1] - y) * normal[1] + (value[2] - z) * normal[2])
  if (Number.isFinite(twice)) {
    for (let i = 0; i < 3; i++) out[i] = value[i] - twice * normal[i]
  } else {
    // Scale before subtracting: even a tangent offset can overflow before the dot product.
    twice = 2 * ((value[0] / 16 - x / 16) * normal[0] +
      (value[1] / 16 - y / 16) * normal[1] + (value[2] / 16 - z / 16) * normal[2])
    for (let i = 0; i < 3; i++) {
      out[i] = normal[i] === 0 ? value[i] : (value[i] / 16 - twice * normal[i]) * 16
    }
  }
  return out
}

export function reflectPointAcrossPlane(out, point, planePoint, planeNormal) {
  assertOutBuffer(out, 3, 'reflectPointAcrossPlane out')
  assertVec(point, 3, 'reflectPointAcrossPlane point')
  assertVec(planePoint, 3, 'reflectPointAcrossPlane planePoint')
  assertVec(planeNormal, 3, 'reflectPointAcrossPlane planeNormal')
  return reflectAcrossPlane(out, point, planePoint, planeNormal)
}

export function reflectDirectionAcrossPlane(out, direction, planeNormal) {
  assertOutBuffer(out, 3, 'reflectDirectionAcrossPlane out')
  assertVec(direction, 3, 'reflectDirectionAcrossPlane direction')
  assertVec(planeNormal, 3, 'reflectDirectionAcrossPlane planeNormal')
  return reflectAcrossPlane(out, direction, null, planeNormal)
}

export function planeFromWorldMatrix(pointOut, normalOut, worldMatrix) {
  assertOutBuffer(pointOut, 3, 'planeFromWorldMatrix pointOut')
  assertOutBuffer(normalOut, 3, 'planeFromWorldMatrix normalOut')
  assertVec(worldMatrix, 16, 'planeFromWorldMatrix worldMatrix')
  pointOut[0] = worldMatrix[12]
  pointOut[1] = worldMatrix[13]
  pointOut[2] = worldMatrix[14]

  // The local plane spans X/Z. Their transformed cross product remains a
  // valid normal even when parent non-uniform scale introduces shear.
  let x0 = worldMatrix[0], x1 = worldMatrix[1], x2 = worldMatrix[2]
  let z0 = worldMatrix[8], z1 = worldMatrix[9], z2 = worldMatrix[10]
  const maxX = Math.max(Math.abs(x0), Math.abs(x1), Math.abs(x2))
  const maxZ = Math.max(Math.abs(z0), Math.abs(z1), Math.abs(z2))
  if (maxX > 0 && Number.isFinite(maxX)) {
    x0 /= maxX; x1 /= maxX; x2 /= maxX
  }
  if (maxZ > 0 && Number.isFinite(maxZ)) {
    z0 /= maxZ; z1 /= maxZ; z2 /= maxZ
  }
  const nx = z1 * x2 - z2 * x1
  const ny = z2 * x0 - z0 * x2
  const nz = z0 * x1 - z1 * x0
  // Nearly parallel tangents still define a plane. Keep a collapsed plane at zero.
  const length = Math.hypot(nx, ny, nz) || 1
  normalOut[0] = nx / length
  normalOut[1] = ny / length
  normalOut[2] = nz / length
  return normalOut
}

export { vec3, mat4, quat }
