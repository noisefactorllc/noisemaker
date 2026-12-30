// Column-major linear algebra for scene transforms.
const inverseScratch = new Float64Array(32)
let inverseScratchInUse = false

const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype)
const typedArrayTag = Object.getOwnPropertyDescriptor(typedArrayPrototype, Symbol.toStringTag).get
const typedArrayLength = Object.getOwnPropertyDescriptor(typedArrayPrototype, 'length').get
const typedArrayAt = typedArrayPrototype.at

function readAt(buffer, isArr, isView, index) {
  if (isArr) return Object.hasOwn(buffer, index) ? buffer[index] : undefined
  if (isView) return typedArrayAt.call(buffer, index)
  return buffer[index]
}

function writeOutAt(out, isView, index, value) {
  if (!isView && !Object.hasOwn(out, index)) {
    Object.defineProperty(out, index, {
      __proto__: null,
      value,
      writable: true,
      enumerable: true,
      configurable: true
    })
  } else {
    out[index] = value
  }
}

export function resolveViewUp(out, eye, center, up) {
  assertNumericBuffer(out, 3, 'resolveViewUp', 'out')
  assertNumericBuffer(eye, 3, 'resolveViewUp', 'eye')
  assertNumericBuffer(center, 3, 'resolveViewUp', 'center')
  assertNumericBuffer(up, 3, 'resolveViewUp', 'up')
  const isArrEye = Array.isArray(eye), isViewEye = !isArrEye && ArrayBuffer.isView(eye)
  const isArrCenter = Array.isArray(center), isViewCenter = !isArrCenter && ArrayBuffer.isView(center)
  const isArrUp = Array.isArray(up), isViewUp = !isArrUp && ArrayBuffer.isView(up)
  const eye0 = readAt(eye, isArrEye, isViewEye, 0), eye1 = readAt(eye, isArrEye, isViewEye, 1), eye2 = readAt(eye, isArrEye, isViewEye, 2)
  const ctr0 = readAt(center, isArrCenter, isViewCenter, 0), ctr1 = readAt(center, isArrCenter, isViewCenter, 1), ctr2 = readAt(center, isArrCenter, isViewCenter, 2)
  const up0 = readAt(up, isArrUp, isViewUp, 0), up1 = readAt(up, isArrUp, isViewUp, 1), up2 = readAt(up, isArrUp, isViewUp, 2)
  const e0 = Math.fround(eye0), e1 = Math.fround(eye1), e2 = Math.fround(eye2)
  const c0 = Math.fround(ctr0), c1 = Math.fround(ctr1), c2 = Math.fround(ctr2)
  const u0 = Math.fround(up0), u1 = Math.fround(up1), u2 = Math.fround(up2)
  const f32Valid =
    (e0 !== c0 || e1 !== c1 || e2 !== c2) &&
    Number.isFinite(e0) && Number.isFinite(e1) && Number.isFinite(e2) &&
    Number.isFinite(c0) && Number.isFinite(c1) && Number.isFinite(c2) &&
    Number.isFinite(u0) && Number.isFinite(u1) && Number.isFinite(u2)
  let fx, fy, fz, ux, uy, uz
  if (f32Valid) {
    fx = c0 - e0; fy = c1 - e1; fz = c2 - e2
    ux = u0; uy = u1; uz = u2
  } else {
    fx = ctr0 - eye0; fy = ctr1 - eye1; fz = ctr2 - eye2
    if (!Number.isFinite(fx) || !Number.isFinite(fy) || !Number.isFinite(fz)) {
      const scale = Math.max(
        Math.abs(eye0), Math.abs(eye1), Math.abs(eye2),
        Math.abs(ctr0), Math.abs(ctr1), Math.abs(ctr2)
      )
      if (scale > 0 && Number.isFinite(scale)) {
        fx = (ctr0 / scale) - (eye0 / scale)
        fy = (ctr1 / scale) - (eye1 / scale)
        fz = (ctr2 / scale) - (eye2 / scale)
      }
    }
    ux = up0; uy = up1; uz = up2
  }
  const upComplete = Number.isFinite(up0) && Number.isFinite(up1) && Number.isFinite(up2)
  const given = upComplete && (ux !== 0 || uy !== 0 || uz !== 0)
  if (!given) { ux = 0; uy = 1; uz = 0 }
  let sfx = fx, sfy = fy, sfz = fz, sux = ux, suy = uy, suz = uz
  if (!f32Valid) {
    const fMax = Math.max(Math.abs(fx), Math.abs(fy), Math.abs(fz))
    if (fMax > 0 && Number.isFinite(fMax)) { sfx = fx / fMax; sfy = fy / fMax; sfz = fz / fMax }
    const uMax = Math.max(Math.abs(ux), Math.abs(uy), Math.abs(uz))
    if (uMax > 0 && Number.isFinite(uMax)) { sux = ux / uMax; suy = uy / uMax; suz = uz / uMax }
  }
  const cx = sfy * suz - sfz * suy, cy = sfz * sux - sfx * suz, cz = sfx * suy - sfy * sux
  const alongUp = cx === 0 && cy === 0 && cz === 0 && (sfx !== 0 || sfy !== 0 || sfz !== 0)
  if (!alongUp) {
    out[0] = given ? up0 : 0
    out[1] = given ? up1 : 1
    out[2] = given ? up2 : 0
    return out
  }
  const alongZ = sux === 0 && suy === 0
  out[0] = 0
  out[1] = alongZ ? 1 : 0
  out[2] = alongZ ? 0 : (sfx * sux + sfy * suy + sfz * suz < 0 ? -1 : 1)
  return out
}

export function numericViewLength(value) {
  if (!ArrayBuffer.isView(value)) return 0
  const tag = typedArrayTag.call(value)
  if (tag === undefined || tag === 'BigInt64Array' || tag === 'BigUint64Array') return 0
  try {
    const len = typedArrayLength.call(value)
    if (len > 0) typedArrayAt.call(value, 0)
    return len
  } catch {
    return 0
  }
}

function isNumericBuffer(value, minLength) {
  if (value === null || typeof value !== 'object') return false
  if (ArrayBuffer.isView(value)) return numericViewLength(value) >= minLength
  const length = value.length
  return Number.isSafeInteger(length) && length >= minLength
}

function assertNumericBuffer(value, minLength, caller, argName) {
  if (!isNumericBuffer(value, minLength)) {
    throw new TypeError(`${caller}: ${argName} must be a ${minLength}-element numeric buffer`)
  }
}

function normalize3Into(out, vx, vy, vz) {
  const sq = vx * vx + vy * vy + vz * vz
  // Rescale when squaring loses precision in the subnormal range.
  if (sq >= 2 ** -1022 && Number.isFinite(sq)) {
    const inv = 1 / Math.sqrt(sq)
    out[0] = vx * inv; out[1] = vy * inv; out[2] = vz * inv
    return
  }
  const max = Math.max(Math.abs(vx), Math.abs(vy), Math.abs(vz))
  if (max === 0 || !Number.isFinite(max)) {
    out[0] = 0; out[1] = 0; out[2] = 0
    return
  }
  const sx = vx / max, sy = vy / max, sz = vz / max
  const len = Math.hypot(sx, sy, sz)
  if (len > 0) {
    out[0] = sx / len; out[1] = sy / len; out[2] = sz / len
  } else {
    out[0] = 0; out[1] = 0; out[2] = 0
  }
}

export const vec3 = {
  create: () => new Float32Array(3),
  fromValues(x, y, z) {
    const out = new Float32Array(3)
    out[0] = x
    out[1] = y
    out[2] = z
    return out
  }
}

export const quat = {
  create() {
    const out = new Float32Array(4)
    out[3] = 1
    return out
  },
  fromEuler(out, x, y, z) {
    assertNumericBuffer(out, 4, 'quat.fromEuler', 'out')
    // A full quaternion period preserves the sign as well as the rotation.
    if (Math.abs(x) > Number.MAX_VALUE / Math.PI) x %= 720
    if (Math.abs(y) > Number.MAX_VALUE / Math.PI) y %= 720
    if (Math.abs(z) > Number.MAX_VALUE / Math.PI) z %= 720
    const sx = Math.sin(x * Math.PI / 360), cx = Math.cos(x * Math.PI / 360)
    const sy = Math.sin(y * Math.PI / 360), cy = Math.cos(y * Math.PI / 360)
    const sz = Math.sin(z * Math.PI / 360), cz = Math.cos(z * Math.PI / 360)
    out[0] = sx * cy * cz - cx * sy * sz
    out[1] = cx * sy * cz + sx * cy * sz
    out[2] = cx * cy * sz - sx * sy * cz
    out[3] = cx * cy * cz + sx * sy * sz
    return out
  }
}

export const mat4 = {
  create() {
    const out = new Float32Array(16)
    out[0] = out[5] = out[10] = out[15] = 1
    return out
  },
  fromValues(...values) {
    const out = new Float32Array(values.length)
    for (let i = 0; i < values.length; i++) out[i] = values[i]
    return out
  },
  identity(out) {
    assertNumericBuffer(out, 16, 'mat4.identity', 'out')
    for (let i = 0; i < 16; i++) out[i] = i % 5 === 0 ? 1 : 0
    return out
  },
  copy(out, a) {
    assertNumericBuffer(out, 16, 'mat4.copy', 'out')
    assertNumericBuffer(a, 16, 'mat4.copy', 'a')
    const isArrA = Array.isArray(a)
    const isViewA = !isArrA && ArrayBuffer.isView(a)
    const isViewOut = ArrayBuffer.isView(out)
    const snap = new Array(16)
    for (let i = 0; i < 16; i++) writeOutAt(snap, false, i, readAt(a, isArrA, isViewA, i))
    for (let i = 0; i < 16; i++) writeOutAt(out, isViewOut, i, snap[i])
    return out
  },
  multiply(out, a, b) {
    assertNumericBuffer(out, 16, 'mat4.multiply', 'out')
    assertNumericBuffer(a, 16, 'mat4.multiply', 'a')
    assertNumericBuffer(b, 16, 'mat4.multiply', 'b')
    const isArrA = Array.isArray(a), isViewA = !isArrA && ArrayBuffer.isView(a)
    const isArrB = Array.isArray(b), isViewB = !isArrB && ArrayBuffer.isView(b)
    const a00 = readAt(a, isArrA, isViewA, 0), a01 = readAt(a, isArrA, isViewA, 1), a02 = readAt(a, isArrA, isViewA, 2), a03 = readAt(a, isArrA, isViewA, 3)
    const a10 = readAt(a, isArrA, isViewA, 4), a11 = readAt(a, isArrA, isViewA, 5), a12 = readAt(a, isArrA, isViewA, 6), a13 = readAt(a, isArrA, isViewA, 7)
    const a20 = readAt(a, isArrA, isViewA, 8), a21 = readAt(a, isArrA, isViewA, 9), a22 = readAt(a, isArrA, isViewA, 10), a23 = readAt(a, isArrA, isViewA, 11)
    const a30 = readAt(a, isArrA, isViewA, 12), a31 = readAt(a, isArrA, isViewA, 13), a32 = readAt(a, isArrA, isViewA, 14), a33 = readAt(a, isArrA, isViewA, 15)
    const b00 = readAt(b, isArrB, isViewB, 0), b01 = readAt(b, isArrB, isViewB, 1), b02 = readAt(b, isArrB, isViewB, 2), b03 = readAt(b, isArrB, isViewB, 3)
    const b10 = readAt(b, isArrB, isViewB, 4), b11 = readAt(b, isArrB, isViewB, 5), b12 = readAt(b, isArrB, isViewB, 6), b13 = readAt(b, isArrB, isViewB, 7)
    const b20 = readAt(b, isArrB, isViewB, 8), b21 = readAt(b, isArrB, isViewB, 9), b22 = readAt(b, isArrB, isViewB, 10), b23 = readAt(b, isArrB, isViewB, 11)
    const b30 = readAt(b, isArrB, isViewB, 12), b31 = readAt(b, isArrB, isViewB, 13), b32 = readAt(b, isArrB, isViewB, 14), b33 = readAt(b, isArrB, isViewB, 15)
    out[0] = a00 * b00 + a10 * b01 + a20 * b02 + a30 * b03
    out[1] = a01 * b00 + a11 * b01 + a21 * b02 + a31 * b03
    out[2] = a02 * b00 + a12 * b01 + a22 * b02 + a32 * b03
    out[3] = a03 * b00 + a13 * b01 + a23 * b02 + a33 * b03
    out[4] = a00 * b10 + a10 * b11 + a20 * b12 + a30 * b13
    out[5] = a01 * b10 + a11 * b11 + a21 * b12 + a31 * b13
    out[6] = a02 * b10 + a12 * b11 + a22 * b12 + a32 * b13
    out[7] = a03 * b10 + a13 * b11 + a23 * b12 + a33 * b13
    out[8] = a00 * b20 + a10 * b21 + a20 * b22 + a30 * b23
    out[9] = a01 * b20 + a11 * b21 + a21 * b22 + a31 * b23
    out[10] = a02 * b20 + a12 * b21 + a22 * b22 + a32 * b23
    out[11] = a03 * b20 + a13 * b21 + a23 * b22 + a33 * b23
    out[12] = a00 * b30 + a10 * b31 + a20 * b32 + a30 * b33
    out[13] = a01 * b30 + a11 * b31 + a21 * b32 + a31 * b33
    out[14] = a02 * b30 + a12 * b31 + a22 * b32 + a32 * b33
    out[15] = a03 * b30 + a13 * b31 + a23 * b32 + a33 * b33
    return out
  },
  transpose(out, a) {
    assertNumericBuffer(out, 16, 'mat4.transpose', 'out')
    assertNumericBuffer(a, 16, 'mat4.transpose', 'a')
    const isArrA = Array.isArray(a), isViewA = !isArrA && ArrayBuffer.isView(a)
    const a00 = readAt(a, isArrA, isViewA, 0), a01 = readAt(a, isArrA, isViewA, 1), a02 = readAt(a, isArrA, isViewA, 2), a03 = readAt(a, isArrA, isViewA, 3)
    const a10 = readAt(a, isArrA, isViewA, 4), a11 = readAt(a, isArrA, isViewA, 5), a12 = readAt(a, isArrA, isViewA, 6), a13 = readAt(a, isArrA, isViewA, 7)
    const a20 = readAt(a, isArrA, isViewA, 8), a21 = readAt(a, isArrA, isViewA, 9), a22 = readAt(a, isArrA, isViewA, 10), a23 = readAt(a, isArrA, isViewA, 11)
    const a30 = readAt(a, isArrA, isViewA, 12), a31 = readAt(a, isArrA, isViewA, 13), a32 = readAt(a, isArrA, isViewA, 14), a33 = readAt(a, isArrA, isViewA, 15)
    out[0] = a00; out[1] = a10; out[2] = a20; out[3] = a30
    out[4] = a01; out[5] = a11; out[6] = a21; out[7] = a31
    out[8] = a02; out[9] = a12; out[10] = a22; out[11] = a32
    out[12] = a03; out[13] = a13; out[14] = a23; out[15] = a33
    return out
  },
  invert(out, a) {
    if (!isNumericBuffer(a, 16) || !isNumericBuffer(out, 16)) return null
    const isArrayA = Array.isArray(a)
    const isViewA = !isArrayA && ArrayBuffer.isView(a)
    const usesScratch = !inverseScratchInUse
    if (usesScratch) inverseScratchInUse = true
    const m = usesScratch ? inverseScratch : new Float64Array(32)
    try {
      for (let i = 0; i < 16; i++) {
        if (isArrayA && !Object.hasOwn(a, i)) return null
        const v = isViewA ? typedArrayAt.call(a, i) : a[i]
        if (typeof v !== 'number' || !Number.isFinite(v)) return null
        m[(i & 3) * 8 + (i >> 2)] = v
      }
      for (let row = 0; row < 4; row++) {
        for (let col = 4; col < 8; col++) m[row * 8 + col] = Number(col - 4 === row)
      }
      for (let col = 0; col < 4; col++) {
        let pivot = col
        for (let row = col + 1; row < 4; row++) if (Math.abs(m[row * 8 + col]) > Math.abs(m[pivot * 8 + col])) pivot = row
        if (!m[pivot * 8 + col] || !Number.isFinite(m[pivot * 8 + col])) return null
        if (pivot !== col) for (let j = 0; j < 8; j++) { const v = m[pivot * 8 + j]; m[pivot * 8 + j] = m[col * 8 + j]; m[col * 8 + j] = v }
        const factor = m[col * 8 + col]
        for (let j = 0; j < 8; j++) m[col * 8 + j] /= factor
        for (let row = 0; row < 4; row++) if (row !== col) {
          const scale = m[row * 8 + col]
          for (let j = 0; j < 8; j++) m[row * 8 + j] -= scale * m[col * 8 + j]
        }
      }
      const isF32 = typedArrayTag.call(out) === 'Float32Array'
      for (let row = 0; row < 4; row++) {
        for (let col = 0; col < 4; col++) {
          const val = m[row * 8 + col + 4]
          if (!Number.isFinite(isF32 ? Math.fround(val) : val)) return null
        }
      }
      for (let row = 0; row < 4; row++) for (let col = 0; col < 4; col++) out[col * 4 + row] = m[row * 8 + col + 4]
      return out
    } finally {
      if (usesScratch) inverseScratchInUse = false
    }
  },
  fromRotationTranslationScale(out, q, p, s) {
    assertNumericBuffer(out, 16, 'mat4.fromRotationTranslationScale', 'out')
    assertNumericBuffer(q, 4, 'mat4.fromRotationTranslationScale', 'q')
    assertNumericBuffer(p, 3, 'mat4.fromRotationTranslationScale', 'p')
    assertNumericBuffer(s, 3, 'mat4.fromRotationTranslationScale', 's')
    const isArrQ = Array.isArray(q), isViewQ = !isArrQ && ArrayBuffer.isView(q)
    const isArrP = Array.isArray(p), isViewP = !isArrP && ArrayBuffer.isView(p)
    const isArrS = Array.isArray(s), isViewS = !isArrS && ArrayBuffer.isView(s)
    const x = readAt(q, isArrQ, isViewQ, 0), y = readAt(q, isArrQ, isViewQ, 1), z = readAt(q, isArrQ, isViewQ, 2), w = readAt(q, isArrQ, isViewQ, 3)
    const px = readAt(p, isArrP, isViewP, 0), py = readAt(p, isArrP, isViewP, 1), pz = readAt(p, isArrP, isViewP, 2)
    const sx = readAt(s, isArrS, isViewS, 0), sy = readAt(s, isArrS, isViewS, 1), sz = readAt(s, isArrS, isViewS, 2)
    const xx = x * x * 2, yy = y * y * 2, zz = z * z * 2
    const xy = x * y * 2, xz = x * z * 2, yz = y * z * 2
    const wx = w * x * 2, wy = w * y * 2, wz = w * z * 2
    out[0] = (1 - yy - zz) * sx; out[1] = (xy + wz) * sx; out[2] = (xz - wy) * sx; out[3] = 0
    out[4] = (xy - wz) * sy; out[5] = (1 - xx - zz) * sy; out[6] = (yz + wx) * sy; out[7] = 0
    out[8] = (xz + wy) * sz; out[9] = (yz - wx) * sz; out[10] = (1 - xx - yy) * sz; out[11] = 0
    out[12] = px; out[13] = py; out[14] = pz; out[15] = 1
    return out
  },
  getTranslation(out, m) {
    assertNumericBuffer(out, 3, 'mat4.getTranslation', 'out')
    assertNumericBuffer(m, 16, 'mat4.getTranslation', 'm')
    const isArrM = Array.isArray(m), isViewM = !isArrM && ArrayBuffer.isView(m)
    const isViewOut = ArrayBuffer.isView(out)
    const tx = readAt(m, isArrM, isViewM, 12)
    const ty = readAt(m, isArrM, isViewM, 13)
    const tz = readAt(m, isArrM, isViewM, 14)
    writeOutAt(out, isViewOut, 0, tx)
    writeOutAt(out, isViewOut, 1, ty)
    writeOutAt(out, isViewOut, 2, tz)
    return out
  },
  getScaling(out, m) {
    assertNumericBuffer(out, 3, 'mat4.getScaling', 'out')
    assertNumericBuffer(m, 16, 'mat4.getScaling', 'm')
    const isArrM = Array.isArray(m), isViewM = !isArrM && ArrayBuffer.isView(m)
    const isViewOut = ArrayBuffer.isView(out)
    const m0 = readAt(m, isArrM, isViewM, 0), m1 = readAt(m, isArrM, isViewM, 1), m2 = readAt(m, isArrM, isViewM, 2)
    const m4 = readAt(m, isArrM, isViewM, 4), m5 = readAt(m, isArrM, isViewM, 5), m6 = readAt(m, isArrM, isViewM, 6)
    const m8 = readAt(m, isArrM, isViewM, 8), m9 = readAt(m, isArrM, isViewM, 9), m10 = readAt(m, isArrM, isViewM, 10)
    writeOutAt(out, isViewOut, 0, Math.hypot(m0, m1, m2))
    writeOutAt(out, isViewOut, 1, Math.hypot(m4, m5, m6))
    writeOutAt(out, isViewOut, 2, Math.hypot(m8, m9, m10))
    return out
  },
  getRotation(out, m) {
    assertNumericBuffer(out, 4, 'mat4.getRotation', 'out')
    const isArrayM = Array.isArray(m)
    const isViewM = !isArrayM && ArrayBuffer.isView(m)
    if (
      !isNumericBuffer(m, 16) ||
      (isArrayM && (
        !Object.hasOwn(m, 0) || !Object.hasOwn(m, 1) || !Object.hasOwn(m, 2) ||
        !Object.hasOwn(m, 4) || !Object.hasOwn(m, 5) || !Object.hasOwn(m, 6) ||
        !Object.hasOwn(m, 8) || !Object.hasOwn(m, 9) || !Object.hasOwn(m, 10)
      ))
    ) {
      out[0] = 0; out[1] = 0; out[2] = 0; out[3] = 1
      return out
    }
    const m0 = readAt(m, isArrayM, isViewM, 0), m1 = readAt(m, isArrayM, isViewM, 1), m2 = readAt(m, isArrayM, isViewM, 2)
    const m4 = readAt(m, isArrayM, isViewM, 4), m5 = readAt(m, isArrayM, isViewM, 5), m6 = readAt(m, isArrayM, isViewM, 6)
    const m8 = readAt(m, isArrayM, isViewM, 8), m9 = readAt(m, isArrayM, isViewM, 9), m10 = readAt(m, isArrayM, isViewM, 10)
    if (
      typeof m0 !== 'number' || typeof m1 !== 'number' || typeof m2 !== 'number' ||
      typeof m4 !== 'number' || typeof m5 !== 'number' || typeof m6 !== 'number' ||
      typeof m8 !== 'number' || typeof m9 !== 'number' || typeof m10 !== 'number'
    ) {
      out[0] = 0; out[1] = 0; out[2] = 0; out[3] = 1
      return out
    }
    const sx = Math.hypot(m0, m1, m2), sy = Math.hypot(m4, m5, m6), sz = Math.hypot(m8, m9, m10)
    if (!Number.isFinite(sx) || !Number.isFinite(sy) || !Number.isFinite(sz) || (sx === 0 && sy === 0 && sz === 0)) {
      out[0] = 0; out[1] = 0; out[2] = 0; out[3] = 1
      return out
    }
    let a = sx ? m0 / sx : 0, b = sx ? m1 / sx : 0, c = sx ? m2 / sx : 0
    let d = sy ? m4 / sy : 0, e = sy ? m5 / sy : 0, f = sy ? m6 / sy : 0
    let g = sz ? m8 / sz : 0, h = sz ? m9 / sz : 0, i = sz ? m10 / sz : 0
    const det = a * (e * i - f * h) - d * (b * i - c * h) + g * (b * f - c * e)
    if (sx > 0 && sy > 0 && sz > 0 && Math.abs(det) > 1e-12) {
      if (det < 0) { a = -a; b = -b; c = -c }
    } else {
      const crossUnit = (ux, uy, uz, vx, vy, vz) => {
        const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx
        const len = Math.hypot(cx, cy, cz)
        return len > 1e-12 ? [cx / len, cy / len, cz / len] : null
      }
      const anyPerp = (ux, uy, uz) => (Math.abs(ux) < 0.9
        ? crossUnit(ux, uy, uz, 1, 0, 0)
        : crossUnit(ux, uy, uz, 0, 1, 0))
      let basis = false
      if (sx > 0 && sy > 0) {
        const u2 = crossUnit(a, b, c, d, e, f)
        if (u2) {
          ;[g, h, i] = u2
          ;[d, e, f] = crossUnit(g, h, i, a, b, c)
          basis = true
        }
      } else if (sy > 0 && sz > 0) {
        const u0 = crossUnit(d, e, f, g, h, i)
        if (u0) {
          ;[a, b, c] = u0
          ;[g, h, i] = crossUnit(a, b, c, d, e, f)
          basis = true
        }
      } else if (sz > 0 && sx > 0) {
        const u1 = crossUnit(g, h, i, a, b, c)
        if (u1) {
          ;[d, e, f] = u1
          ;[g, h, i] = crossUnit(a, b, c, d, e, f)
          basis = true
        }
      }
      if (!basis) {
        let p, q
        if (sx > 0) {
          p = anyPerp(a, b, c)
          q = p ? crossUnit(a, b, c, p[0], p[1], p[2]) : null
          if (p && q) {
            ;[d, e, f] = p
            ;[g, h, i] = q
            basis = true
          }
        } else if (sy > 0) {
          p = anyPerp(d, e, f)
          q = p ? crossUnit(d, e, f, p[0], p[1], p[2]) : null
          if (p && q) {
            ;[g, h, i] = p
            ;[a, b, c] = q
            basis = true
          }
        } else {
          p = anyPerp(g, h, i)
          q = p ? crossUnit(g, h, i, p[0], p[1], p[2]) : null
          if (p && q) {
            ;[a, b, c] = p
            ;[d, e, f] = q
            basis = true
          }
        }
        if (!basis) {
          out[0] = 0; out[1] = 0; out[2] = 0; out[3] = 1
          return out
        }
      }
    }
    const trace = a + e + i
    let qx, qy, qz, qw
    if (trace > 0) {
      const t = Math.sqrt(Math.max(0, trace + 1)) * 2
      qw = t / 4; qx = (f - h) / t; qy = (g - c) / t; qz = (b - d) / t
    } else if (a > e && a > i) {
      const t = Math.sqrt(Math.max(0, 1 + a - e - i)) * 2
      qw = (f - h) / t; qx = t / 4; qy = (b + d) / t; qz = (g + c) / t
    } else if (e > i) {
      const t = Math.sqrt(Math.max(0, 1 + e - a - i)) * 2
      qw = (g - c) / t; qx = (b + d) / t; qy = t / 4; qz = (f + h) / t
    } else {
      const t = Math.sqrt(Math.max(0, 1 + i - a - e)) * 2
      qw = (b - d) / t; qx = (g + c) / t; qy = (f + h) / t; qz = t / 4
    }
    const qLen = Math.hypot(qx, qy, qz, qw)
    if (!Number.isFinite(qLen) || qLen === 0) {
      out[0] = 0; out[1] = 0; out[2] = 0; out[3] = 1
      return out
    }
    out[0] = qx / qLen; out[1] = qy / qLen; out[2] = qz / qLen; out[3] = qw / qLen
    return out
  },
  perspective(out, fovy, aspect, near, far) {
    assertNumericBuffer(out, 16, 'mat4.perspective', 'out')
    const f = 1 / Math.tan(fovy / 2)
    for (let i = 0; i < 16; i++) out[i] = 0
    out[0] = f / aspect; out[5] = f; out[11] = -1
    if (far != null && far !== Infinity) {
      const inv = 1 / (near - far)
      const m10 = (far + near) * inv
      out[10] = Number.isFinite(m10) ? m10 : far * inv + near * inv
      const m14 = 2 * far * near * inv
      out[14] = Number.isFinite(m14) && m14 !== 0 ? m14 : 2 * near * (far / (near - far))
    }
    else { out[10] = -1; out[14] = -2 * near }
    return out
  },
  frustum(out, left, right, bottom, top, near, far) {
    assertNumericBuffer(out, 16, 'mat4.frustum', 'out')
    const rl = 1 / (right - left), tb = 1 / (top - bottom), nf = 1 / (near - far)
    const m8 = (right + left) * rl
    const m9 = (top + bottom) * tb
    const m10 = (far + near) * nf
    for (let i = 0; i < 16; i++) out[i] = 0
    out[0] = 2 * near * rl
    out[5] = 2 * near * tb
    out[8] = Number.isFinite(m8) ? m8 : right * rl + left * rl
    out[9] = Number.isFinite(m9) ? m9 : top * tb + bottom * tb
    out[10] = Number.isFinite(m10) ? m10 : far * nf + near * nf
    out[11] = -1
    const m14 = 2 * far * near * nf
    out[14] = Number.isFinite(m14) && m14 !== 0 ? m14 : 2 * near * (far / (near - far))
    return out
  },
  lookAt(out, eye, center, up) {
    assertNumericBuffer(eye, 3, 'mat4.lookAt', 'eye')
    assertNumericBuffer(center, 3, 'mat4.lookAt', 'center')
    const isArrEye = Array.isArray(eye), isViewEye = !isArrEye && ArrayBuffer.isView(eye)
    const isArrCenter = Array.isArray(center), isViewCenter = !isArrCenter && ArrayBuffer.isView(center)
    const ex = readAt(eye, isArrEye, isViewEye, 0), ey = readAt(eye, isArrEye, isViewEye, 1), ez = readAt(eye, isArrEye, isViewEye, 2)
    const cx = readAt(center, isArrCenter, isViewCenter, 0), cy = readAt(center, isArrCenter, isViewCenter, 1), cz = readAt(center, isArrCenter, isViewCenter, 2)
    let zx = ex - cx, zy = ey - cy, zz = ez - cz
    if (!Number.isFinite(zx) || !Number.isFinite(zy) || !Number.isFinite(zz)) {
      const scale = Math.max(
        Math.abs(ex), Math.abs(ey), Math.abs(ez),
        Math.abs(cx), Math.abs(cy), Math.abs(cz)
      )
      if (scale > 0 && Number.isFinite(scale)) {
        zx = (ex / scale) - (cx / scale)
        zy = (ey / scale) - (cy / scale)
        zz = (ez / scale) - (cz / scale)
      }
    }
    // identity validates out, while resolveViewUp validates up on the other path.
    if (zx === 0 && zy === 0 && zz === 0) {
      assertNumericBuffer(up, 3, 'mat4.lookAt', 'up')
      return mat4.identity(out)
    }
    assertNumericBuffer(out, 16, 'mat4.lookAt', 'out')
    const normScratch = new Float64Array(3)
    const viewUpBuf = new Float64Array(3)
    const eyeBuf = new Float64Array(3)
    eyeBuf[0] = ex
    eyeBuf[1] = ey
    eyeBuf[2] = ez
    const centerBuf = new Float64Array(3)
    centerBuf[0] = cx
    centerBuf[1] = cy
    centerBuf[2] = cz
    normalize3Into(normScratch, zx, zy, zz)
    zx = normScratch[0]; zy = normScratch[1]; zz = normScratch[2]
    const axis = resolveViewUp(viewUpBuf, eyeBuf, centerBuf, up)
    let ux = axis[0], uy = axis[1], uz = axis[2]
    const upMax = Math.max(Math.abs(ux), Math.abs(uy), Math.abs(uz))
    if (upMax > 1e150 || (upMax > 0 && upMax < 1e-150)) {
      normalize3Into(normScratch, ux, uy, uz)
      ux = normScratch[0]; uy = normScratch[1]; uz = normScratch[2]
    }
    let xx = uy * zz - uz * zy, xy = uz * zx - ux * zz, xz = ux * zy - uy * zx
    normalize3Into(normScratch, xx, xy, xz)
    xx = normScratch[0]; xy = normScratch[1]; xz = normScratch[2]
    let yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx
    normalize3Into(normScratch, yx, yy, yz)
    yx = normScratch[0]; yy = normScratch[1]; yz = normScratch[2]
    out[0] = xx; out[1] = yx; out[2] = zx; out[3] = 0
    out[4] = xy; out[5] = yy; out[6] = zy; out[7] = 0
    out[8] = xz; out[9] = yz; out[10] = zz; out[11] = 0
    out[12] = -(xx * ex + xy * ey + xz * ez); out[13] = -(yx * ex + yy * ey + yz * ez); out[14] = -(zx * ex + zy * ey + zz * ez); out[15] = 1
    return out
  }
}
