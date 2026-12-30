// shaders/src/rendering/ray-shapes.js
/**
 * Rays against the primitives of mesh(), in closed form. The probes of gi() look at a
 * scene through these.
 *
 * A cylinder or a cone with few segments counts with its flat sides, such as a pyramid. Any
 * other round shape is the smooth one through the corners of its triangles. Between the
 * corners the triangles lie deeper. How deep goes with the shape, because a point on them must
 * not count as covered. On the mean over all directions a smooth shape is wider than its
 * triangles by 0.2 percent with 32 segments around it, and by 2 with 9.
 */

import { MAX_PRIMITIVE_COUNTS } from '../geometry/primitives.js'

/** What hit() in the shaders takes for each primitive. */
const KINDS = Object.freeze({
  box: 0,
  plane: 1,
  grid: 2,
  sphere: 3,
  icosphere: 3,
  cylinder: 4,
  cone: 5,
  capsule: 6,
  torus: 7
})

/** So many segments of a cylinder or a cone count as flat sides. */
const FLAT_SIDES = 8
const TYPED_ARRAY_PROTO = Object.getPrototypeOf(Int8Array.prototype)
const TYPED_ARRAY_TAG = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, Symbol.toStringTag)?.get
const TYPED_ARRAY_LENGTH = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'length')?.get
const TYPED_ARRAY_AT = TYPED_ARRAY_PROTO.at

function numericTypedArrayLength(value) {
  if (!ArrayBuffer.isView(value) || !TYPED_ARRAY_TAG || !TYPED_ARRAY_LENGTH || !TYPED_ARRAY_AT) return -1
  let tag
  try {
    tag = TYPED_ARRAY_TAG.call(value)
  } catch {
    return -1
  }
  if (!tag || tag === 'BigInt64Array' || tag === 'BigUint64Array') return -1
  try {
    const length = TYPED_ARRAY_LENGTH.call(value)
    return length >= 0 ? length : -1
  } catch {
    return -1
  }
}

/** Whether a mesh type has a closed form. */
export function hasRayShape(meshType) {
  return typeof meshType === 'string' && Object.hasOwn(KINDS, meshType)
}

/** The part of the radius from the axis of a regular polygon to the middle of its sides. */
const inner = sides => Math.cos(Math.PI / sides)
/** The same for the largest triangle of an icosphere. Each step halves how far its corners lean. */
const icosphereInner = subdivisions => 1 / Math.hypot(1, (3 - Math.sqrt(5)) / 2 ** subdivisions)

function hasOption(params, key) {
  return params !== null && typeof params === 'object' && !Array.isArray(params) && !ArrayBuffer.isView(params) && Object.hasOwn(params, key)
}

function option(params, key) {
  return hasOption(params, key) ? params[key] : undefined
}

function count(params, name, usual, least) {
  const value = option(params, name)
  return Number.isFinite(value) ? Math.min(MAX_PRIMITIVE_COUNTS[name], Math.max(least, Math.floor(value))) : usual
}

function dimension(params, name, usual) {
  const value = option(params, name)
  return Number.isFinite(value) ? Math.abs(value) : usual
}

function boxSide(size, length, index) {
  if (index >= length) return 1
  let side
  if (Array.isArray(size)) {
    side = Object.hasOwn(size, index) ? size[index] : undefined
  } else {
    try {
      side = TYPED_ARRAY_AT.call(size, index)
    } catch {
      return 1
    }
  }
  return Number.isFinite(side) ? side : 1
}

function writeComponent(target, index, value) {
  if (Array.isArray(target) && !Object.hasOwn(target, index)) {
    Object.defineProperty(target, index, { __proto__: null, value, writable: true, enumerable: true, configurable: true })
  } else {
    target[index] = value
  }
}

function writeTriple(target, x, y, z) {
  writeComponent(target, 0, x)
  writeComponent(target, 1, y)
  writeComponent(target, 2, z)
}

/**
 * The closed form of a mesh in its own axes.
 * @param {string} meshType
 * @param {object} params
 * @param {{kind: number, measures: number[], half: number[], depth: number, upright: boolean}} out -
 *   The kind and its three measures for hit(), half the sides of its box, 0 for a side that a
 *   flat mesh does not have, how deep the triangles lie inside it at most, and whether that is so
 *   across y alone
 * @returns {boolean} Whether the mesh has one
 */
export function rayShapeOf(meshType, params, out) {
  if (!hasRayShape(meshType) || hasOption(params, 'wireframe')) return false
  const { measures, half } = out
  out.kind = KINDS[meshType]
  out.depth = 0
  out.upright = false
  switch (meshType) {
    case 'box': {
      const size = option(params, 'size')
      const extent = Array.isArray(size) ? size.length : numericTypedArrayLength(size)
      const length = Number.isSafeInteger(extent) && extent >= 0 && extent <= 0xffffffff ? extent : 0
      // The box dimensions may share storage with either output.
      const x = boxSide(size, length, 0)
      const y = boxSide(size, length, 1)
      const z = boxSide(size, length, 2)
      writeTriple(measures, x, y, z)
      writeTriple(half, Math.abs(x) / 2, Math.abs(y) / 2, Math.abs(z) / 2)
      return true
    }
    case 'plane':
    case 'grid': {
      const across = dimension(params, 'width', 1)
      const along = dimension(params, 'height', 1)
      writeTriple(measures, across, along, 0)
      writeTriple(half, across / 2, meshType === 'grid' ? along / 2 : 0, meshType === 'grid' ? 0 : along / 2)
      return true
    }
    case 'sphere': {
      const around = count(params, 'segments', 32, 3)
      const radius = dimension(params, 'radius', 1)
      writeTriple(measures, radius, 0, 0)
      writeTriple(half, radius, radius, radius)
      out.depth = radius * (1 - inner(around) * inner(2 * Math.max(2, Math.floor(around / 2))))
      return true
    }
    case 'icosphere': {
      const radius = dimension(params, 'radius', 1)
      writeTriple(measures, radius, 0, 0)
      writeTriple(half, radius, radius, radius)
      out.depth = radius * (1 - icosphereInner(count(params, 'subdivisions', 2, 0)))
      return true
    }
    case 'torus': {
      const radius = dimension(params, 'radius', 1)
      const tube = dimension(params, 'tube', 0.4)
      const outer = radius + tube
      writeTriple(measures, radius, tube, 0)
      writeTriple(half, outer, tube, outer)
      out.depth = outer * (1 - inner(count(params, 'segments', 32, 3))) + tube * (1 - inner(count(params, 'tubeSegments', 16, 3)))
      return true
    }
    default: {
      const capsule = meshType === 'capsule'
      const radius = dimension(params, 'radius', capsule ? 0.5 : 1)
      const height = dimension(params, 'height', 2)
      const around = count(params, 'segments', 32, 3)
      const flat = !capsule && around <= FLAT_SIDES
      writeTriple(measures, radius, height, flat ? around : 0)
      // The hemispheres meet when the cylinder between them has zero length.
      writeTriple(half, radius, capsule ? Math.max(radius, height / 2) : height / 2, radius)
      out.upright = !capsule
      if (!flat) out.depth = radius * (1 - inner(around) * (capsule ? inner(4 * count(params, 'rings', 8, 1)) : 1))
      return true
    }
  }
}

export const RAY_SHAPES_GLSL = `
// Rays against the shapes of mesh(), in the shape's own axes.
// hit() gives (t, normal). origin + t * way is the first point of the surface with t > 0; a miss is
// t = -1. The normal is the outer one of the engine's triangles, also where a ray leaves the solid:
// there dot(normal, way) > 0. A plane gives +y and a grid +z from both sides. way must not be 0.
const int BOX = 0;      // params: size
const int PLANE = 1;    // width, height: x and z, across y = 0
const int GRID = 2;     // width, height: x and y, across z = 0
const int SPHERE = 3;   // radius; also the icosphere
const int CYLINDER = 4; // radius, height, flat sides or 0: along y, the middle in the origin
const int CONE = 5;     // radius, height, flat sides or 0: the point at +y, the base at -y
const int CAPSULE = 6;  // radius, height over all: along y
const int TORUS = 7;    // radius, tube: the ring lies across y
const vec4 MISS = vec4(-1.0, 0.0, 0.0, 0.0);
const float FAR = 1e30;
const float TINY = 1e-20;   // in the place of a 0 that would divide
const float HALF = 0.5000005;   // over one half, so that no ray slips between two walls that touch

vec4 hitBox(vec3 o, vec3 d, vec3 size) {
  vec3 w = mix(d, vec3(TINY), lessThan(abs(d), vec3(TINY)));
  vec3 k = 1.0 / w, a = (-HALF * size - o) * k, b = (HALF * size - o) * k;
  vec3 lo = min(a, b), hi = max(a, b);
  float enter = max(lo.x, max(lo.y, lo.z)), leave = min(hi.x, min(hi.y, hi.z));
  if (leave <= 0.0 || leave < enter) return MISS;
  bool outer = enter > 0.0;
  float t = outer ? enter : leave;
  vec3 at = outer ? lo : hi, n = outer ? -sign(w) : sign(w);
  if (at.x == t) return vec4(t, n.x, 0.0, 0.0);
  if (at.y == t) return vec4(t, 0.0, n.y, 0.0);
  return vec4(t, 0.0, 0.0, n.z);
}

vec4 hitPlane(vec3 o, vec3 d, vec2 size) {
  float t = -o.y / (abs(d.y) < TINY ? TINY : d.y);
  vec2 p = abs(o.xz + t * d.xz);
  return t > 0.0 && p.x <= HALF * size.x && p.y <= HALF * size.y ? vec4(t, 0.0, 1.0, 0.0) : MISS;
}

vec4 hitSphere(vec3 o, vec3 d, float r) {
  float a = dot(d, d), m = -dot(o, d) / a;
  vec3 c = o + m * d;   // the nearest point of the ray to the centre
  float k = r * r - dot(c, c);
  if (k < 0.0) return MISS;
  float s = sqrt(k / a);
  if (m + s <= 0.0) return MISS;
  if (m - s <= 0.0) s = -s;
  return vec4(m - s, (c - s * d) / r);
}

vec4 hitCylinder(vec3 o, vec3 d, float r, float height) {
  float a = max(dot(d.xz, d.xz), 1e-24), m = -dot(o.xz, d.xz) / a;
  vec2 c = o.xz + m * d.xz;   // the nearest point of the ray to the axis
  float k = r * r - dot(c, c);
  if (k < 0.0) return MISS;
  float s = sqrt(k / a), w = 1.0 / (abs(d.y) < TINY ? TINY : d.y);
  float y0 = (-HALF * height - o.y) * w, y1 = (HALF * height - o.y) * w, lo = min(y0, y1), hi = max(y0, y1);
  float enter = max(m - s, lo), leave = min(m + s, hi);
  if (leave <= 0.0 || leave < enter) return MISS;
  bool outer = enter > 0.0;
  float t = outer ? enter : leave;
  if (t == (outer ? lo : hi)) return vec4(t, 0.0, outer ? -sign(w) : sign(w), 0.0);
  vec2 n = (c + (outer ? -s : s) * d.xz) / r;
  return vec4(t, n.x, 0.0, n.y);
}

vec4 hitCone(vec3 o, vec3 d, float r, float height) {
  vec3 c = o - vec3(0.0, 0.5 * height, 0.0);   // from the point of the cone, where the numbers are smallest
  float m = -dot(c, d) / dot(d, d), k = r / height;
  c += m * d;   // t counts from here, the nearest point of the ray to it
  vec3 p = vec3(c.xz, -k * c.y), v = vec3(d.xz, -k * d.y);   // z: the radius of the cone at that height
  float a = dot(v.xy, v.xy) - v.z * v.z, b = dot(p.xy, v.xy) - p.z * v.z, e = dot(p.xy, p.xy) - p.z * p.z;
  if (abs(a) < 1e-30) a = 1e-30;
  float q = b * b - a * e;
  if (q < 0.0 && a > 0.0) return MISS;
  q = sqrt(max(q, 0.0));
  q = b < 0.0 ? q - b : -q - b;
  if (q == 0.0) q = TINY;
  float t0 = e / q, t1 = q / a, lo = min(t0, t1), hi = max(t0, t1), w = abs(v.z) < TINY ? TINY : v.z;
  float base = (r - p.z) / w;
  if (a > 0.0) { if (p.z + t0 * v.z < 0.0) return MISS; }   // the other half of the double cone
  else if (w > 0.0) { lo = hi; hi = base; }
  else { hi = lo; lo = base; }
  if (w > 0.0) hi = min(hi, base);
  else lo = max(lo, base);
  if (hi + m <= 0.0 || hi < lo) return MISS;
  float t = lo + m > 0.0 ? lo : hi;
  if (t == base) return vec4(t + m, 0.0, -1.0, 0.0);
  vec3 n = p + t * v;
  return vec4(t + m, normalize(vec3(n.x, k * n.z + 1e-12, n.y)));   // straight up at the point itself
}

// A cylinder or a cone with flat sides: the part of the ray that is inside every one of its planes.
// The first side lies between the corners at the angles 0 and 1. lean: how far a side leans inward.
vec4 hitFlatSides(vec3 o, vec3 d, float r, float height, int sides, bool cone) {
  float turn = 6.283185307179586 / float(sides), inner = r * cos(0.5 * turn);
  vec2 lean = cone ? normalize(vec2(height, inner)) : vec2(1.0, 0.0);
  vec4 enter = vec4(-FAR, 0.0, 0.0, 0.0), leave = vec4(FAR, 0.0, 0.0, 0.0);
  for (int i = -2; i < sides; i++) {
    float angle = (float(i) + 0.5) * turn;
    vec3 n = i < 0 ? vec3(0.0, i == -1 ? 1.0 : -1.0, 0.0) : vec3(lean.x * cos(angle), lean.y, lean.x * sin(angle));
    // How far inside the plane the ray starts. The sides of a cone meet in its point.
    float room = i < 0 ? HALF * height - n.y * o.y : lean.x * (cone ? 0.0 : inner) + lean.y * 0.5 * height - dot(n, o);
    float speed = dot(n, d);
    if (abs(speed) < TINY) {
      if (room < 0.0) return MISS;
      continue;
    }
    float t = room / speed;
    if (speed < 0.0) { if (t > enter.x) enter = vec4(t, n); }
    else if (t < leave.x) leave = vec4(t, n);
  }
  if (leave.x <= 0.0 || leave.x < enter.x) return MISS;
  return enter.x > 0.0 ? enter : leave;
}

vec4 hitCapsule(vec3 o, vec3 d, float r, float height) {
  float l = max(0.5 * height - r, 0.0);   // the balls stand at y = -l and l
  float a = max(dot(d.xz, d.xz), 1e-24), m = -dot(o.xz, d.xz) / a;
  vec2 c = o.xz + m * d.xz;
  float k = r * r - dot(c, c);
  if (k < 0.0) return MISS;
  float s = -sqrt(k / a);
  for (int i = 0; i < 2; i++) {   // where the ray enters, then where it leaves
    float t = m + s, y = o.y + t * d.y;
    if (abs(y) <= l) {
      vec2 n = (c + s * d.xz) / r;
      if (t > 0.0) return vec4(t, n.x, 0.0, n.y);
    } else {
      vec3 p = vec3(o.x, o.y - (y > 0.0 ? l : -l), o.z);
      float a2 = dot(d, d), m2 = -dot(p, d) / a2;
      vec3 c2 = p + m2 * d;
      float k2 = r * r - dot(c2, c2);
      if (k2 < 0.0) return MISS;
      float s2 = i == 0 ? -sqrt(k2 / a2) : sqrt(k2 / a2);
      if (m2 + s2 > 0.0) return vec4(m2 + s2, (c2 + s2 * d) / r);
    }
    s = -s;
  }
  return MISS;
}

// The first zero in (a, b) of s^4 + q.x s^2 + q.y s + q.z, or FAR. g times the curve is convex there, so
// Newton's method comes to the zero from one side and cannot pass it.
float firstZero(vec3 q, float a, float b, float g) {
  if (a >= b) return FAR;
  float fa = g * (((a * a + q.x) * a + q.y) * a + q.z), fb = g * (((b * b + q.x) * b + q.y) * b + q.z);
  if (fa <= 0.0 && fb <= 0.0) return FAR;
  float s = fa > 0.0 ? a : b;
  for (int i = 0; i < 20; i++) {
    float f = ((s * s + q.x) * s + q.y) * s + q.z, slope = (4.0 * s * s + 2.0 * q.x) * s + q.y;
    if (fa > 0.0 && g * slope >= 0.0) return FAR;   // over the lowest point, and no zero
    float way = f / slope;
    s -= way;
    if (s > b) return FAR;
    if (abs(way) < 1e-6) break;
  }
  return s;
}

vec4 hitTorus(vec3 o, vec3 d, float radius, float tube) {
  float l = length(d), r = tube / radius, far = 1.01 * r;   // from here in radii of the ring
  vec3 e = d / l, c = o / radius;
  float m = -dot(c, e);
  c += m * e;   // the nearest point of the ray to the centre: there the cubic term is 0
  float cc = dot(c, c), k = (1.0 + far) * (1.0 + far) - cc;
  if (k < 0.0) return MISS;
  k = sqrt(k);
  float w = 1.0 / (abs(e.y) < TINY ? TINY : e.y), y0 = (-far - c.y) * w, y1 = (far - c.y) * w;
  float lo = max(max(-k, -m), min(y0, y1)), hi = min(k, max(y0, y1));
  if (lo >= hi) return MISS;
  float g = cc + 1.0 - r * r;
  vec3 q = vec3(2.0 * g - 4.0 * (1.0 - e.y * e.y), 8.0 * c.y * e.y, g * g - 4.0 * dot(c.xz, c.xz));
  float bend = sqrt(max(-q.x / 6.0, 0.0));   // the curve is convex, concave, convex
  float s = firstZero(q, lo, min(hi, -bend), 1.0);
  if (s == FAR) s = firstZero(q, max(lo, -bend), min(hi, bend), -1.0);
  if (s == FAR) s = firstZero(q, max(lo, bend), hi, 1.0);
  if (s == FAR) return MISS;
  vec3 p = c + s * e;
  vec2 ring = p.xz / max(length(p.xz), TINY);
  vec3 n = vec3(p.x - ring.x, p.y, p.z - ring.y);
  float z = length(n), f = dot(n, e) / z;
  if (abs(f) > 0.1) s -= (z - r) / f;   // one step on the true distance
  return vec4((m + s) * radius / l, n / z);
}

vec4 hit(vec3 origin, vec3 way, int kind, vec3 params) {
  if (kind == BOX) return hitBox(origin, way, params);
  if (kind == PLANE) return hitPlane(origin, way, params.xy);
  if (kind == GRID) return hitPlane(origin.xzy, way.xzy, params.xy).xywz;
  if (kind == SPHERE) return hitSphere(origin, way, params.x);
  if (params.z > 0.0) return hitFlatSides(origin, way, params.x, params.y, int(params.z), kind == CONE);
  if (kind == CYLINDER) return hitCylinder(origin, way, params.x, params.y);
  if (kind == CONE) return hitCone(origin, way, params.x, params.y);
  if (kind == CAPSULE) return hitCapsule(origin, way, params.x, params.y);
  return hitTorus(origin, way, params.x, params.y);
}
`

export const RAY_SHAPES_WGSL = `
// Rays against the shapes of mesh(), in the shape's own axes.
// hit() gives (t, normal). origin + t * way is the first point of the surface with t > 0; a miss is
// t = -1. The normal is the outer one of the engine's triangles, also where a ray leaves the solid:
// there dot(normal, way) > 0. A plane gives +y and a grid +z from both sides. way must not be 0.
const BOX = 0;      // params: size
const PLANE = 1;    // width, height: x and z, across y = 0
const GRID = 2;     // width, height: x and y, across z = 0
const SPHERE = 3;   // radius; also the icosphere
const CYLINDER = 4; // radius, height, flat sides or 0: along y, the middle in the origin
const CONE = 5;     // radius, height, flat sides or 0: the point at +y, the base at -y
const CAPSULE = 6;  // radius, height over all: along y
const TORUS = 7;    // radius, tube: the ring lies across y
const MISS = vec4f(-1.0, 0.0, 0.0, 0.0);
const FAR = 1e30;
const TINY = 1e-20;   // in the place of a 0 that would divide
const HALF = 0.5000005;   // over one half, so that no ray slips between two walls that touch

fn hitBox(o: vec3f, d: vec3f, size: vec3f) -> vec4f {
  let w = select(d, vec3f(TINY), abs(d) < vec3f(TINY));
  let k = 1.0 / w;
  let a = (-HALF * size - o) * k;
  let b = (HALF * size - o) * k;
  let lo = min(a, b);
  let hi = max(a, b);
  let enter = max(lo.x, max(lo.y, lo.z));
  let leave = min(hi.x, min(hi.y, hi.z));
  if (leave <= 0.0 || leave < enter) { return MISS; }
  let outer = enter > 0.0;
  let t = select(leave, enter, outer);
  let at = select(hi, lo, outer);
  let n = select(sign(w), -sign(w), outer);
  if (at.x == t) { return vec4f(t, n.x, 0.0, 0.0); }
  if (at.y == t) { return vec4f(t, 0.0, n.y, 0.0); }
  return vec4f(t, 0.0, 0.0, n.z);
}

fn hitPlane(o: vec3f, d: vec3f, size: vec2f) -> vec4f {
  let t = -o.y / select(d.y, TINY, abs(d.y) < TINY);
  let p = abs(o.xz + t * d.xz);
  return select(MISS, vec4f(t, 0.0, 1.0, 0.0), t > 0.0 && p.x <= HALF * size.x && p.y <= HALF * size.y);
}

fn hitSphere(o: vec3f, d: vec3f, r: f32) -> vec4f {
  let a = dot(d, d);
  let m = -dot(o, d) / a;
  let c = o + m * d;   // the nearest point of the ray to the centre
  let k = r * r - dot(c, c);
  if (k < 0.0) { return MISS; }
  var s = sqrt(k / a);
  if (m + s <= 0.0) { return MISS; }
  if (m - s <= 0.0) { s = -s; }
  return vec4f(m - s, (c - s * d) / r);
}

fn hitCylinder(o: vec3f, d: vec3f, r: f32, height: f32) -> vec4f {
  let a = max(dot(d.xz, d.xz), 1e-24);
  let m = -dot(o.xz, d.xz) / a;
  let c = o.xz + m * d.xz;   // the nearest point of the ray to the axis
  let k = r * r - dot(c, c);
  if (k < 0.0) { return MISS; }
  let s = sqrt(k / a);
  let w = 1.0 / select(d.y, TINY, abs(d.y) < TINY);
  let y0 = (-HALF * height - o.y) * w;
  let y1 = (HALF * height - o.y) * w;
  let lo = min(y0, y1);
  let hi = max(y0, y1);
  let enter = max(m - s, lo);
  let leave = min(m + s, hi);
  if (leave <= 0.0 || leave < enter) { return MISS; }
  let outer = enter > 0.0;
  let t = select(leave, enter, outer);
  if (t == select(hi, lo, outer)) { return vec4f(t, 0.0, select(sign(w), -sign(w), outer), 0.0); }
  let n = (c + select(s, -s, outer) * d.xz) / r;
  return vec4f(t, n.x, 0.0, n.y);
}

fn hitCone(o: vec3f, d: vec3f, r: f32, height: f32) -> vec4f {
  let top = o - vec3f(0.0, 0.5 * height, 0.0);   // from the point of the cone, where the numbers are smallest
  let m = -dot(top, d) / dot(d, d);
  let k = r / height;
  let c = top + m * d;   // t counts from here, the nearest point of the ray to it
  let p = vec3f(c.xz, -k * c.y);   // z: the radius of the cone at that height
  let v = vec3f(d.xz, -k * d.y);
  var a = dot(v.xy, v.xy) - v.z * v.z;
  let b = dot(p.xy, v.xy) - p.z * v.z;
  let e = dot(p.xy, p.xy) - p.z * p.z;
  if (abs(a) < 1e-30) { a = 1e-30; }
  var q = b * b - a * e;
  if (q < 0.0 && a > 0.0) { return MISS; }
  q = sqrt(max(q, 0.0));
  q = select(-q - b, q - b, b < 0.0);
  if (q == 0.0) { q = TINY; }
  let t0 = e / q;
  let t1 = q / a;
  var lo = min(t0, t1);
  var hi = max(t0, t1);
  let w = select(v.z, TINY, abs(v.z) < TINY);
  let base = (r - p.z) / w;
  if (a > 0.0) {
    if (p.z + t0 * v.z < 0.0) { return MISS; }   // the other half of the double cone
  } else if (w > 0.0) {
    lo = hi;
    hi = base;
  } else {
    hi = lo;
    lo = base;
  }
  if (w > 0.0) { hi = min(hi, base); } else { lo = max(lo, base); }
  if (hi + m <= 0.0 || hi < lo) { return MISS; }
  let t = select(hi, lo, lo + m > 0.0);
  if (t == base) { return vec4f(t + m, 0.0, -1.0, 0.0); }
  let n = p + t * v;
  return vec4f(t + m, normalize(vec3f(n.x, k * n.z + 1e-12, n.y)));   // straight up at the point itself
}

// A cylinder or a cone with flat sides: the part of the ray that is inside every one of its planes.
// The first side lies between the corners at the angles 0 and 1. lean: how far a side leans inward.
fn hitFlatSides(o: vec3f, d: vec3f, r: f32, height: f32, sides: i32, cone: bool) -> vec4f {
  let turn = 6.283185307179586 / f32(sides);
  let inner = r * cos(0.5 * turn);
  let lean = select(vec2f(1.0, 0.0), normalize(vec2f(height, inner)), cone);
  var enter = vec4f(-FAR, 0.0, 0.0, 0.0);
  var leave = vec4f(FAR, 0.0, 0.0, 0.0);
  for (var i = -2; i < sides; i++) {
    let angle = (f32(i) + 0.5) * turn;
    let n = select(vec3f(lean.x * cos(angle), lean.y, lean.x * sin(angle)), vec3f(0.0, select(-1.0, 1.0, i == -1), 0.0), i < 0);
    // How far inside the plane the ray starts. The sides of a cone meet in its point.
    let room = select(lean.x * select(inner, 0.0, cone) + lean.y * 0.5 * height - dot(n, o), HALF * height - n.y * o.y, i < 0);
    let speed = dot(n, d);
    if (abs(speed) < TINY) {
      if (room < 0.0) { return MISS; }
      continue;
    }
    let t = room / speed;
    if (speed < 0.0) { if (t > enter.x) { enter = vec4f(t, n); } }
    else if (t < leave.x) { leave = vec4f(t, n); }
  }
  if (leave.x <= 0.0 || leave.x < enter.x) { return MISS; }
  return select(leave, enter, enter.x > 0.0);
}

fn hitCapsule(o: vec3f, d: vec3f, r: f32, height: f32) -> vec4f {
  let l = max(0.5 * height - r, 0.0);   // the balls stand at y = -l and l
  let a = max(dot(d.xz, d.xz), 1e-24);
  let m = -dot(o.xz, d.xz) / a;
  let c = o.xz + m * d.xz;
  let k = r * r - dot(c, c);
  if (k < 0.0) { return MISS; }
  var s = -sqrt(k / a);
  for (var i = 0; i < 2; i++) {   // where the ray enters, then where it leaves
    let t = m + s;
    let y = o.y + t * d.y;
    if (abs(y) <= l) {
      let n = (c + s * d.xz) / r;
      if (t > 0.0) { return vec4f(t, n.x, 0.0, n.y); }
    } else {
      let p = vec3f(o.x, o.y - select(-l, l, y > 0.0), o.z);
      let a2 = dot(d, d);
      let m2 = -dot(p, d) / a2;
      let c2 = p + m2 * d;
      let k2 = r * r - dot(c2, c2);
      if (k2 < 0.0) { return MISS; }
      let s2 = select(sqrt(k2 / a2), -sqrt(k2 / a2), i == 0);
      if (m2 + s2 > 0.0) { return vec4f(m2 + s2, (c2 + s2 * d) / r); }
    }
    s = -s;
  }
  return MISS;
}

// The first zero in (a, b) of s^4 + q.x s^2 + q.y s + q.z, or FAR. g times the curve is convex there, so
// Newton's method comes to the zero from one side and cannot pass it.
fn firstZero(q: vec3f, a: f32, b: f32, g: f32) -> f32 {
  if (a >= b) { return FAR; }
  let fa = g * (((a * a + q.x) * a + q.y) * a + q.z);
  let fb = g * (((b * b + q.x) * b + q.y) * b + q.z);
  if (fa <= 0.0 && fb <= 0.0) { return FAR; }
  var s = select(b, a, fa > 0.0);
  for (var i = 0; i < 20; i++) {
    let f = ((s * s + q.x) * s + q.y) * s + q.z;
    let slope = (4.0 * s * s + 2.0 * q.x) * s + q.y;
    if (fa > 0.0 && g * slope >= 0.0) { return FAR; }   // over the lowest point, and no zero
    let way = f / slope;
    s -= way;
    if (s > b) { return FAR; }
    if (abs(way) < 1e-6) { break; }
  }
  return s;
}

fn hitTorus(o: vec3f, d: vec3f, radius: f32, tube: f32) -> vec4f {
  let l = length(d);
  let r = tube / radius;
  let far = 1.01 * r;   // from here in radii of the ring
  let e = d / l;
  let m = -dot(o / radius, e);
  let c = o / radius + m * e;   // the nearest point of the ray to the centre: there the cubic term is 0
  let cc = dot(c, c);
  let kk = (1.0 + far) * (1.0 + far) - cc;
  if (kk < 0.0) { return MISS; }
  let k = sqrt(kk);
  let w = 1.0 / select(e.y, TINY, abs(e.y) < TINY);
  let y0 = (-far - c.y) * w;
  let y1 = (far - c.y) * w;
  let lo = max(max(-k, -m), min(y0, y1));
  let hi = min(k, max(y0, y1));
  if (lo >= hi) { return MISS; }
  let g = cc + 1.0 - r * r;
  let q = vec3f(2.0 * g - 4.0 * (1.0 - e.y * e.y), 8.0 * c.y * e.y, g * g - 4.0 * dot(c.xz, c.xz));
  let bend = sqrt(max(-q.x / 6.0, 0.0));   // the curve is convex, concave, convex
  var s = firstZero(q, lo, min(hi, -bend), 1.0);
  if (s == FAR) { s = firstZero(q, max(lo, -bend), min(hi, bend), -1.0); }
  if (s == FAR) { s = firstZero(q, max(lo, bend), hi, 1.0); }
  if (s == FAR) { return MISS; }
  let p = c + s * e;
  let ring = p.xz / max(length(p.xz), TINY);
  let n = vec3f(p.x - ring.x, p.y, p.z - ring.y);
  let z = length(n);
  let f = dot(n, e) / z;
  if (abs(f) > 0.1) { s -= (z - r) / f; }   // one step on the true distance
  return vec4f((m + s) * radius / l, n / z);
}

fn hit(origin: vec3f, way: vec3f, kind: i32, params: vec3f) -> vec4f {
  if (kind == BOX) { return hitBox(origin, way, params); }
  if (kind == PLANE) { return hitPlane(origin, way, params.xy); }
  if (kind == GRID) { return hitPlane(origin.xzy, way.xzy, params.xy).xywz; }
  if (kind == SPHERE) { return hitSphere(origin, way, params.x); }
  if (params.z > 0.0) { return hitFlatSides(origin, way, params.x, params.y, i32(params.z), kind == CONE); }
  if (kind == CYLINDER) { return hitCylinder(origin, way, params.x, params.y); }
  if (kind == CONE) { return hitCone(origin, way, params.x, params.y); }
  if (kind == CAPSULE) { return hitCapsule(origin, way, params.x, params.y); }
  return hitTorus(origin, way, params.x, params.y);
}
`
