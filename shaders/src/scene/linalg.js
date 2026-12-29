// Column-major linear algebra for scene transforms.
const multiplyScratch = new Float64Array(16)
const inverseScratch = new Float64Array(32)
const normalizeScratch = new Float64Array(3)
const viewUpScratch = new Float64Array(3)

export function resolveViewUp(out, eye, center, up) {
  const e0 = Math.fround(eye[0]), e1 = Math.fround(eye[1]), e2 = Math.fround(eye[2])
  const c0 = Math.fround(center[0]), c1 = Math.fround(center[1]), c2 = Math.fround(center[2])
  const u0 = Math.fround(up[0]), u1 = Math.fround(up[1]), u2 = Math.fround(up[2])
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
    fx = center[0] - eye[0]; fy = center[1] - eye[1]; fz = center[2] - eye[2]
    if (!Number.isFinite(fx) || !Number.isFinite(fy) || !Number.isFinite(fz)) {
      const scale = Math.max(
        Math.abs(eye[0]), Math.abs(eye[1]), Math.abs(eye[2]),
        Math.abs(center[0]), Math.abs(center[1]), Math.abs(center[2])
      )
      if (scale > 0 && Number.isFinite(scale)) {
        fx = (center[0] / scale) - (eye[0] / scale)
        fy = (center[1] / scale) - (eye[1] / scale)
        fz = (center[2] / scale) - (eye[2] / scale)
      }
    }
    ux = up[0]; uy = up[1]; uz = up[2]
  }
  const given = ux !== 0 || uy !== 0 || uz !== 0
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
    out[0] = given ? up[0] : 0
    out[1] = given ? up[1] : 1
    out[2] = given ? up[2] : 0
    return out
  }
  const alongZ = sux === 0 && suy === 0
  out[0] = 0
  out[1] = alongZ ? 1 : 0
  out[2] = alongZ ? 0 : (sfx * sux + sfy * suy + sfz * suz < 0 ? -1 : 1)
  return out
}

function isNumericBuffer(value, minLength) {
  return value !== null &&
    typeof value === 'object' &&
    !(value instanceof DataView) &&
    !(value instanceof BigInt64Array) &&
    !(value instanceof BigUint64Array) &&
    typeof value.length === 'number' &&
    value.length >= minLength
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
  fromValues: (x, y, z) => new Float32Array([x, y, z])
}

export const quat = {
  create: () => new Float32Array([0, 0, 0, 1]),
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
  create() { return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) },
  fromValues(...values) { return new Float32Array(values) },
  identity(out) {
    assertNumericBuffer(out, 16, 'mat4.identity', 'out')
    for (let i = 0; i < 16; i++) out[i] = i % 5 === 0 ? 1 : 0
    return out
  },
  copy(out, a) {
    assertNumericBuffer(out, 16, 'mat4.copy', 'out')
    assertNumericBuffer(a, 16, 'mat4.copy', 'a')
    for (let i = 0; i < 16; i++) out[i] = a[i]
    return out
  },
  multiply(out, a, b) {
    assertNumericBuffer(out, 16, 'mat4.multiply', 'out')
    assertNumericBuffer(a, 16, 'mat4.multiply', 'a')
    assertNumericBuffer(b, 16, 'mat4.multiply', 'b')
    for (let col = 0; col < 4; col++) {
      for (let row = 0; row < 4; row++) {
        multiplyScratch[col * 4 + row] = a[row] * b[col * 4] + a[4 + row] * b[col * 4 + 1] + a[8 + row] * b[col * 4 + 2] + a[12 + row] * b[col * 4 + 3]
      }
    }
    for (let i = 0; i < 16; i++) out[i] = multiplyScratch[i]
    return out
  },
  transpose(out, a) {
    assertNumericBuffer(out, 16, 'mat4.transpose', 'out')
    assertNumericBuffer(a, 16, 'mat4.transpose', 'a')
    for (let col = 0; col < 4; col++) for (let row = 0; row < 4; row++) multiplyScratch[col * 4 + row] = a[row * 4 + col]
    for (let i = 0; i < 16; i++) out[i] = multiplyScratch[i]
    return out
  },
  invert(out, a) {
    if (!isNumericBuffer(a, 16) || !isNumericBuffer(out, 16)) return null
    const isArrayA = Array.isArray(a)
    for (let i = 0; i < 16; i++) {
      if ((isArrayA && !Object.hasOwn(a, i)) || typeof a[i] !== 'number' || !Number.isFinite(a[i])) return null
    }
    const m = inverseScratch
    for (let row = 0; row < 4; row++) for (let col = 0; col < 8; col++) m[row * 8 + col] = col < 4 ? a[col * 4 + row] : Number(col - 4 === row)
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
    const isF32 = out instanceof Float32Array
    for (let row = 0; row < 4; row++) {
      for (let col = 0; col < 4; col++) {
        const val = m[row * 8 + col + 4]
        if (!Number.isFinite(isF32 ? Math.fround(val) : val)) return null
      }
    }
    for (let row = 0; row < 4; row++) for (let col = 0; col < 4; col++) out[col * 4 + row] = m[row * 8 + col + 4]
    return out
  },
  fromRotationTranslationScale(out, q, p, s) {
    assertNumericBuffer(out, 16, 'mat4.fromRotationTranslationScale', 'out')
    assertNumericBuffer(q, 4, 'mat4.fromRotationTranslationScale', 'q')
    assertNumericBuffer(p, 3, 'mat4.fromRotationTranslationScale', 'p')
    assertNumericBuffer(s, 3, 'mat4.fromRotationTranslationScale', 's')
    const x = q[0], y = q[1], z = q[2], w = q[3]
    const xx = x * x * 2, yy = y * y * 2, zz = z * z * 2
    const xy = x * y * 2, xz = x * z * 2, yz = y * z * 2
    const wx = w * x * 2, wy = w * y * 2, wz = w * z * 2
    out[0] = (1 - yy - zz) * s[0]; out[1] = (xy + wz) * s[0]; out[2] = (xz - wy) * s[0]; out[3] = 0
    out[4] = (xy - wz) * s[1]; out[5] = (1 - xx - zz) * s[1]; out[6] = (yz + wx) * s[1]; out[7] = 0
    out[8] = (xz + wy) * s[2]; out[9] = (yz - wx) * s[2]; out[10] = (1 - xx - yy) * s[2]; out[11] = 0
    out[12] = p[0]; out[13] = p[1]; out[14] = p[2]; out[15] = 1
    return out
  },
  getTranslation(out, m) {
    assertNumericBuffer(out, 3, 'mat4.getTranslation', 'out')
    assertNumericBuffer(m, 16, 'mat4.getTranslation', 'm')
    out[0] = m[12]; out[1] = m[13]; out[2] = m[14]; return out
  },
  getScaling(out, m) {
    assertNumericBuffer(out, 3, 'mat4.getScaling', 'out')
    assertNumericBuffer(m, 16, 'mat4.getScaling', 'm')
    out[0] = Math.hypot(m[0], m[1], m[2]); out[1] = Math.hypot(m[4], m[5], m[6]); out[2] = Math.hypot(m[8], m[9], m[10]); return out
  },
  getRotation(out, m) {
    assertNumericBuffer(out, 4, 'mat4.getRotation', 'out')
    const isArrayM = Array.isArray(m)
    if (
      !isNumericBuffer(m, 16) ||
      (isArrayM && (
        !Object.hasOwn(m, 0) || !Object.hasOwn(m, 1) || !Object.hasOwn(m, 2) ||
        !Object.hasOwn(m, 4) || !Object.hasOwn(m, 5) || !Object.hasOwn(m, 6) ||
        !Object.hasOwn(m, 8) || !Object.hasOwn(m, 9) || !Object.hasOwn(m, 10)
      )) ||
      typeof m[0] !== 'number' || typeof m[1] !== 'number' || typeof m[2] !== 'number' ||
      typeof m[4] !== 'number' || typeof m[5] !== 'number' || typeof m[6] !== 'number' ||
      typeof m[8] !== 'number' || typeof m[9] !== 'number' || typeof m[10] !== 'number'
    ) {
      out[0] = 0; out[1] = 0; out[2] = 0; out[3] = 1
      return out
    }
    const sx = Math.hypot(m[0], m[1], m[2]), sy = Math.hypot(m[4], m[5], m[6]), sz = Math.hypot(m[8], m[9], m[10])
    if (!Number.isFinite(sx) || !Number.isFinite(sy) || !Number.isFinite(sz) || (sx === 0 && sy === 0 && sz === 0)) {
      out[0] = 0; out[1] = 0; out[2] = 0; out[3] = 1
      return out
    }
    let a = sx ? m[0] / sx : 0, b = sx ? m[1] / sx : 0, c = sx ? m[2] / sx : 0
    let d = sy ? m[4] / sy : 0, e = sy ? m[5] / sy : 0, f = sy ? m[6] / sy : 0
    let g = sz ? m[8] / sz : 0, h = sz ? m[9] / sz : 0, i = sz ? m[10] / sz : 0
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
    assertNumericBuffer(out, 16, 'mat4.lookAt', 'out')
    assertNumericBuffer(eye, 3, 'mat4.lookAt', 'eye')
    assertNumericBuffer(center, 3, 'mat4.lookAt', 'center')
    assertNumericBuffer(up, 3, 'mat4.lookAt', 'up')
    let zx = eye[0] - center[0], zy = eye[1] - center[1], zz = eye[2] - center[2]
    if (!Number.isFinite(zx) || !Number.isFinite(zy) || !Number.isFinite(zz)) {
      const scale = Math.max(
        Math.abs(eye[0]), Math.abs(eye[1]), Math.abs(eye[2]),
        Math.abs(center[0]), Math.abs(center[1]), Math.abs(center[2])
      )
      if (scale > 0 && Number.isFinite(scale)) {
        zx = (eye[0] / scale) - (center[0] / scale)
        zy = (eye[1] / scale) - (center[1] / scale)
        zz = (eye[2] / scale) - (center[2] / scale)
      }
    }
    if (zx === 0 && zy === 0 && zz === 0) return mat4.identity(out)
    normalize3Into(normalizeScratch, zx, zy, zz)
    zx = normalizeScratch[0]; zy = normalizeScratch[1]; zz = normalizeScratch[2]
    const axis = resolveViewUp(viewUpScratch, eye, center, up)
    let ux = axis[0], uy = axis[1], uz = axis[2]
    const upMax = Math.max(Math.abs(ux), Math.abs(uy), Math.abs(uz))
    if (upMax > 1e150 || (upMax > 0 && upMax < 1e-150)) {
      normalize3Into(normalizeScratch, ux, uy, uz)
      ux = normalizeScratch[0]; uy = normalizeScratch[1]; uz = normalizeScratch[2]
    }
    let xx = uy * zz - uz * zy, xy = uz * zx - ux * zz, xz = ux * zy - uy * zx
    normalize3Into(normalizeScratch, xx, xy, xz)
    xx = normalizeScratch[0]; xy = normalizeScratch[1]; xz = normalizeScratch[2]
    let yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx
    normalize3Into(normalizeScratch, yx, yy, yz)
    yx = normalizeScratch[0]; yy = normalizeScratch[1]; yz = normalizeScratch[2]
    out[0] = xx; out[1] = yx; out[2] = zx; out[3] = 0
    out[4] = xy; out[5] = yy; out[6] = zy; out[7] = 0
    out[8] = xz; out[9] = yz; out[10] = zz; out[11] = 0
    out[12] = -(xx * eye[0] + xy * eye[1] + xz * eye[2]); out[13] = -(yx * eye[0] + yy * eye[1] + yz * eye[2]); out[14] = -(zx * eye[0] + zy * eye[1] + zz * eye[2]); out[15] = 1
    return out
  }
}
