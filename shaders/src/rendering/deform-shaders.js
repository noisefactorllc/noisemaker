import { GBufferConfig } from './gbuffer.js'
import { ownOption } from '../scene/node.js'
import { latticeOffset, snoise } from '../scene/signal-noise.js'
import { SIGNAL_GLSL, SIGNAL_WGSL } from '../scene/signal-shaders.js'

const MAX_ARRAY_LENGTH = 0xffffffff
const TYPED_ARRAY_PROTO = Object.getPrototypeOf(Int8Array.prototype)
const typedArrayTag = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, Symbol.toStringTag).get
const typedArrayLength = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'length').get
const typedArrayByteLength = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'byteLength').get
const typedArrayBuffer = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'buffer').get
const typedArrayAt = TYPED_ARRAY_PROTO.at
const arrayBufferDetached = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'detached')?.get ?? null

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function ownProp(obj, key) {
  return isPlainObject(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function numericViewLength(value) {
  if (!ArrayBuffer.isView(value)) return -1
  let tag
  try {
    tag = typedArrayTag.call(value)
  } catch {
    return -1
  }
  if (!tag || tag === 'BigInt64Array' || tag === 'BigUint64Array') return -1
  try {
    if (arrayBufferDetached) {
      const buf = typedArrayBuffer.call(value)
      if (arrayBufferDetached.call(buf) === true) return -1
    }
    const byteLength = typedArrayByteLength.call(value)
    if (!Number.isSafeInteger(byteLength) || byteLength < 0) return -1
    const len = typedArrayLength.call(value)
    return Number.isSafeInteger(len) && len >= 0 ? len : -1
  } catch {
    return -1
  }
}

function readVec3(value, exactThree) {
  if (!value || typeof value !== 'object') return null
  if (ArrayBuffer.isView(value)) {
    const len = numericViewLength(value)
    if (exactThree ? len !== 3 : len < 3) return null
    try {
      return [
        f(typedArrayAt.call(value, 0)),
        f(typedArrayAt.call(value, 1)),
        f(typedArrayAt.call(value, 2))
      ]
    } catch {
      return null
    }
  }
  if (!Array.isArray(value)) return null
  let len
  try {
    len = value.length
  } catch {
    return null
  }
  if (!Number.isSafeInteger(len) || len > MAX_ARRAY_LENGTH || (exactThree ? len !== 3 : len < 3)) return null
  if (!Object.hasOwn(value, 0) || !Object.hasOwn(value, 1) || !Object.hasOwn(value, 2)) return null
  const x = f(value[0])
  if (!Object.hasOwn(value, 1)) return null
  const y = f(value[1])
  if (!Object.hasOwn(value, 2)) return null
  const z = f(value[2])
  return [x, y, z]
}

const geometry = new GBufferConfig(1, 1)
export const DEFORM_MODES = Object.freeze({
  twist: [], bend: [], taper: [], wave: ['frequency', 'phase'],
  noise: ['frequency', 'seed'], heightMap: ['frequency', 'heightMap']
})
const X = [1, 0, 0], Y = [0, 1, 0], Z = [0, 0, 1]
const step = 1 / 1024
const f = Math.fround
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]
]
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const clampUV = x => Math.min(1, Math.max(0, x))

function validate(mode, seed) {
  if (typeof mode !== 'string' || !Object.hasOwn(DEFORM_MODES, mode)) throw new RangeError('Unknown deformation')
  if (mode === 'noise' && (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff)) {
    throw new RangeError('Noise seed must be uint32')
  }
}

function unit(v, fallback) {
  const d = dot(v, v)
  if (!(d > 1e-18 && d < 1e30)) return fallback
  const inv = Math.sqrt(d)
  return [v[0] / inv, v[1] / inv, v[2] / inv]
}

// Object space, +Y up. A positive twist rotates +Z toward +X. Bend
// curves the Y axis toward +X. Height fields project the rest XZ plane
// into normalized texture coordinates, with the origin at the center.
export function deformVertex(mode, position, normal, options = {}) {
  const seed = ownOption(options, 'seed', 0)
  const heightMap = ownOption(options, 'heightMap')
  validate(mode, seed)
  const p = readVec3(position, true)
  if (!p) throw new RangeError('Expected XYZ coordinates')
  if (!Number.isFinite(p[0]) || !Number.isFinite(p[1]) || !Number.isFinite(p[2])) {
    throw new RangeError('Expected finite float32 XYZ coordinates')
  }
  const rawNormal = readVec3(normal, false)
  const n = rawNormal ? unit(rawNormal, Y) : Y
  const k = f(ownOption(options, 'strength') ?? 0)
  const frequency = f(ownOption(options, 'frequency') ?? 1)
  const phase = f(ownOption(options, 'phase') ?? 0)
  const x = p[0], y = p[1], z = p[2]
  let q = p, dx = X, dy = Y, dz = Z

  if (k !== 0) {
    if (mode === 'twist' || mode === 'bend') {
      const a = k * y
      const c = Math.cos(a), s = Math.sin(a)
      if (mode === 'twist') {
        q = [c * x + s * z, y, c * z - s * x]
        dx = [c, 0, -s]
        dy = [k * q[2], 1, -k * q[0]]
        dz = [s, 0, c]
      } else {
        // 2*sin(a/2)^2 avoids cancellation in 1-cos(a) close to zero.
        q = [x * c + 2 * Math.sin(a / 2) ** 2 / k, s / k - x * s, z]
        dx = [c, -s, 0]
        dy = [(1 - k * x) * s, (1 - k * x) * c, 0]
      }
    } else if (mode === 'taper') {
      const scale = 1 + k * y
      q = [x * scale, y, z * scale]
      dx = [scale, 0, 0]
      dy = [k * x, 1, k * z]
      dz = [0, 0, scale]
    } else if (mode === 'wave') {
      const a = f(x * frequency + phase)
      q = [x, y + k * Math.sin(a), z]
      dx = [1, k * frequency * Math.cos(a), 0]
    } else {
      const height = (a, b, c) => mode === 'noise'
        ? snoise(a * frequency, b * frequency, c * frequency, seed)
        : f(heightMap(clampUV(a * frequency + 0.5), clampUV(c * frequency + 0.5)))
      const slope = axis => {
        const hi = height(f(p[0] + axis[0] * step), f(p[1] + axis[1] * step), f(p[2] + axis[2] * step))
        const lo = height(f(p[0] - axis[0] * step), f(p[1] - axis[1] * step), f(p[2] - axis[2] * step))
        return k * (hi - lo) / (2 * step)
      }
      q = [x, f(y + f(k * height(p[0], p[1], p[2]))), z]
      dx = [1, slope(X), 0]
      dy = [0, mode === 'noise' ? 1 + slope(Y) : 1, 0]
      dz = [0, slope(Z), 1]
    }
  }

  // Transform the oriented area, preserving mirrored winding. A collapsed
  // frame retains its incoming normal instead of normalizing a zero vector.
  const cx = cross(dy, dz), cy = cross(dz, dx), cz = cross(dx, dy)
  const area = [
    n[0] * cx[0] + n[1] * cy[0] + n[2] * cz[0],
    n[0] * cx[1] + n[1] * cy[1] + n[2] * cz[1],
    n[0] * cx[2] + n[1] * cy[2] + n[2] * cz[2]
  ]
  const valid = Number.isFinite(f(q[0])) && Number.isFinite(f(q[1])) && Number.isFinite(f(q[2]))
  const result = valid && Math.abs(dot(dx, cx)) > 1e-9 ? unit(area, n) : n
  const posOut = new Float32Array(3)
  const srcPos = valid ? q : p
  posOut[0] = srcPos[0]; posOut[1] = srcPos[1]; posOut[2] = srcPos[2]
  const normOut = new Float32Array(3)
  normOut[0] = result[0]; normOut[1] = result[1]; normOut[2] = result[2]
  return { position: posOut, normal: normOut }
}

// Scene noise seeds are static. Fold the shared hash into the lattice
// offset at generation time, leaving the canonical simplex math intact.
function noiseSource(wgsl, seed) {
  const source = wgsl ? SIGNAL_WGSL : SIGNAL_GLSL
  const off = latticeOffset(seed)
  const shift = `${off[0]}u, ${off[1]}u, ${off[2]}u`
  const line = wgsl ? 'let offsets = vec3u(' : 'uvec3 shift = uvec3('
  const result = source.replace(/^[ \t]*(?:let offsets|uvec3 shift) = .*nm_hash_uvec2.*;$/m,
    '    ' + line + shift + ');')
  if (result === source || result.includes('nm_hash_uvec2')) throw new Error('Unexpected simplex lattice source')
  return result
}

function helpers(mode, wgsl, seed) {
  const vec = wgsl ? 'vec3f' : 'vec3'
  const scalar = wgsl ? 'let' : 'float'
  const local = wgsl ? 'let' : 'vec3'
  const variable = wgsl ? 'var' : 'vec3'
  const u = wgsl ? 'uniforms.' : ''
  const params = mode === 'wave'
    ? ['u_deformStrength', 'u_deformFrequency', 'u_deformPhase']
    : (mode === 'noise' || mode === 'heightMap')
      ? ['u_deformStrength', 'u_deformFrequency']
      : ['u_deformStrength']
  let field = ''
  let body
  if (mode === 'twist' || mode === 'bend') {
    body = `
    ${scalar} a = k * p.y;
    ${scalar} c = cos(a);
    ${scalar} s = sin(a);`
    body += mode === 'twist' ? `
    q = ${vec}(c * p.x + s * p.z, p.y, c * p.z - s * p.x);
    dx = ${vec}(c, 0.0, -s);
    dy = ${vec}(k * q.z, 1.0, -k * q.x);
    dz = ${vec}(s, 0.0, c);` : `
    ${scalar} h = sin(0.5 * a);
    q = ${vec}(p.x * c + 2.0 * h * h / k, s / k - p.x * s, p.z);
    dx = ${vec}(c, -s, 0.0);
    dy = (1.0 - k * p.x) * ${vec}(s, c, 0.0);`
  } else if (mode === 'taper') {
    body = `
    ${scalar} scale = 1.0 + k * p.y;
    q = ${vec}(p.x * scale, p.y, p.z * scale);
    dx.x = scale;
    dy = ${vec}(k * p.x, 1.0, k * p.z);
    dz.z = scale;`
  } else if (mode === 'wave') {
    body = `
    ${scalar} a = p.x * ${u}u_deformFrequency + ${u}u_deformPhase;
    q.y += k * sin(a);
    dx.y = k * ${u}u_deformFrequency * cos(a);`
  } else {
    const noise = mode === 'noise'
    const read = noise ? `nm_snoise(p * ${u}u_deformFrequency, ${seed}u)` : wgsl
      ? 'textureSampleLevel(u_deformHeight, u_deformSampler, clamp(p.xz * uniforms.u_deformFrequency + vec2f(0.5), vec2f(0.0), vec2f(1.0)), 0.0).r'
      : 'textureLod(u_deformHeight, clamp(p.xz * u_deformFrequency + 0.5, 0.0, 1.0), 0.0).r'
    field = noise ? noiseSource(wgsl, seed) : wgsl
      ? `@group(0) @binding(11) var u_deformHeight: texture_2d<f32>;
@group(0) @binding(12) var u_deformSampler: sampler;`
      : 'uniform highp sampler2D u_deformHeight;'
    field += `
${wgsl ? 'fn nm_height(p: vec3f) -> f32' : 'float nm_height(vec3 p)'} {
  return ${read};
}
${wgsl ? 'fn nm_slope(p: vec3f, axis: vec3f) -> f32' : 'float nm_slope(vec3 p, vec3 axis)'} {
  ${local} d = axis * ${step};
  return (nm_height(p + d) - nm_height(p - d)) / ${step * 2};
}`
    body = `
    q.y += k * nm_height(p);
    dx.y = k * nm_slope(p, dx);${noise ? '\n    dy.y += k * nm_slope(p, dy);' : ''}
    dz.y = k * nm_slope(p, dz);`
  }

  const code = `${field}
${wgsl ? 'struct Deformed { position: vec3f, normal: vec3f, }' : 'struct Deformed { vec3 position; vec3 normal; };'}
${wgsl ? 'fn nm_unit(v: vec3f, backup: vec3f) -> vec3f' : 'vec3 nm_unit(vec3 v, vec3 backup)'} {
  ${scalar} d = dot(v, v);
  if (d > 1e-18 && d < 1e30) { return v / sqrt(d); }
  return backup;
}
${wgsl ? 'fn nm_deform(p: vec3f, raw: vec3f) -> Deformed' : 'Deformed nm_deform(vec3 p, vec3 raw)'} {
  ${local} n = nm_unit(raw, ${vec}(0.0, 1.0, 0.0));
  ${scalar} k = ${u}u_deformStrength;
  if (k == 0.0) { return Deformed(p, n); }
  ${variable} q = p;
  ${variable} dx = ${vec}(1.0, 0.0, 0.0);
  ${variable} dy = ${vec}(0.0, 1.0, 0.0);
  ${variable} dz = ${vec}(0.0, 0.0, 1.0);
  ${body}
  ${wgsl ? 'if (!all(abs(q) <= vec3f(3.4028234e38)))' : 'if (any(isnan(q)) || any(isinf(q)))'} { return Deformed(p, n); }
  ${local} cx = cross(dy, dz);
  if (abs(dot(dx, cx)) <= 1e-9) { return Deformed(q, n); }
  ${local} area = n.x * cx + n.y * cross(dz, dx) + n.z * cross(dx, dy);
  return Deformed(q, nm_unit(area, n));
}
`
  return { params, code }
}

function insert(source, anchor, replacement) {
  if (!source.includes(anchor)) throw new Error('Unexpected mesh vertex interface: ' + anchor)
  return source.replace(anchor, replacement)
}

// The mode and the noise seed change the shader source. Other parameters
// are uniforms or texture inputs and only separate draws, not programs.
export function deformProgram(base, deform) {
  if (!isPlainObject(deform)) return base
  const mode = ownProp(deform, 'mode')
  if (mode === undefined) return base
  return `${base}_deform_${mode}${mode === 'noise' ? '_' + ownProp(deform, 'seed') : ''}`
}

export function deformVertexStage(lang, deform, instanced, shadows = false, topDown = false) {
  const mode = ownProp(deform, 'mode')
  const opts = { instanced, shadows, topDown }
  if (mode === 'noise') {
    const seed = ownProp(deform, 'seed')
    if (seed !== undefined) opts.seed = seed
  }
  const source = buildDeformVertexShader(lang, mode, opts)
  return lang === 'wgsl' ? { vertexWGSL: source, perBindingUniforms: true } : { vertex: source }
}

// Inject before the canonical model and normal transforms. Keep the vertex
// inputs, instance packing, varyings and backend clip-space rules unchanged.
export function buildDeformVertexShader(language, mode, options = {}) {
  const instanced = ownOption(options, 'instanced', false)
  const seed = ownOption(options, 'seed', 0)
  const shadows = ownOption(options, 'shadows', false)
  const topDown = ownOption(options, 'topDown', false)
  validate(mode, seed)
  if (language !== 'glsl' && language !== 'wgsl') throw new RangeError('Unknown shader language')
  const wgsl = language === 'wgsl'
  const { params, code } = helpers(mode, wgsl, seed)
  let source = instanced ? geometry.getInstancedMeshVertexShader(language, shadows, topDown) : geometry.getMeshVertexShader(language, shadows, topDown)
  if (wgsl) {
    let fields = ''
    for (let i = 0; i < params.length; i++) {
      if (i > 0) fields += '\n'
      fields += `  ${params[i]}: f32,`
    }
    source = insert(source, '  u_meshTexWidth: i32,', '  u_meshTexWidth: i32,\n' + fields)
    source = insert(source, '@vertex', code + '\n@vertex')
    source = insert(source, '  let worldPos =', '  let deformed = nm_deform(pos, norm);\n  let worldPos =')
    source = insert(source, 'vec4f(pos, 1.0)', 'vec4f(deformed.position, 1.0)')
    return insert(source, 'vec4f(norm, 0.0)', 'vec4f(deformed.normal, 0.0)')
  }
  let fields = ''
  for (let i = 0; i < params.length; i++) {
    if (i > 0) fields += '\n'
    fields += `uniform float ${params[i]};`
  }
  source = insert(source, 'void main()', fields + '\n' + code + '\nvoid main()')
  source = insert(source, '  vec4 worldPos =', '  Deformed deformed = nm_deform(position, normal);\n  vec4 worldPos =')
  source = insert(source, 'vec4(position, 1.0)', 'vec4(deformed.position, 1.0)')
  return insert(source, 'vec4(normal, 0.0)', 'vec4(deformed.normal, 0.0)')
}
