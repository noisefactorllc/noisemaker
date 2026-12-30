// shaders/src/rendering/world-shaders.js
/**
 * Shaders of world light, for gi() with mode "world" or "full".
 *
 * A grid of probes looks at the copy of the scene that world-bodies.js holds, the same ways
 * in every frame. The passes, in their order:
 *
 *   trace   what each ray of each probe meets, in the form of a G-buffer
 *   (light) the lighting program of gi(), over those hits. See GI_HITS_LIGHTING_GLSL
 *   join    4 by 4 rays of a probe make a patch: a small surface that sends light
 *   gather  the light that the patches of one probe send to a pixel, at half the size of
 *           the guide
 *   spread  that light at the size of the guide
 *
 * Each probe has a tile of 32 by 32 texels, one for each ray, and 8 by 8 for its patches. A
 * tile is a square that folds to an octahedron, so neighbours in it are neighbours on the
 * sphere. As everywhere in gi(), pixels count from the bottom left. On WebGPU a fullscreen
 * pass writes its top row first, so WGSL reads what the lighting pass, the gather and the
 * spread wrote from the other end. The hits and the patches are written and read alike.
 */

import { GI_GLSL, GI_WGSL } from './light-kernel.js'
import { RAY_SHAPES_GLSL, RAY_SHAPES_WGSL } from './ray-shapes.js'
import { SHADOW_READING_GLSL, shadowReadingWGSL } from './shadow-shaders.js'
import { BODIES_PER_ROW, BODY_TEXELS, NODES_PER_ROW } from './world-bodies.js'

/** Rays along the side of a probe's tile. */
export const TILE = 32
/** Rays along the side of a patch. */
const BLOCK = 4
/** Patches along the side of a probe's tile. */
export const PATCH_TILE = TILE / BLOCK
/** How often a point that none of the eight probes around it sees asks another one. */
const FARTHER = 8
/**
 * So many rays of an opened patch count for each pixel. The pixels beside it take the others.
 * With a picture a second filter evens out what fewer rays leave.
 */
const RAYS = Object.freeze({ alone: 4, withPicture: 2 })
/** Which rays those are: all four corners of a square, or two that lie across from each other. */
const CORNERS = Object.freeze({ alone: 'k & 1, k >> 1', withPicture: 'k, k ^ (turn >> 2)' })
/**
 * How often one of them counts, so that all sixteen do alike behind the filters. Of the 36 places
 * of worldTurn() the 4 turns of the first kind have 9 each. Of the 8 turns of the second kind the
 * first four have 5 and the others 4, so the weights are 36 / 5 and 36 / 4.
 */
const WEIGHTS = Object.freeze({ alone: '4.0', withPicture: '(7.2 + 1.8 * float(turn >> 2))' })

const HEADER = `#version 300 es
precision highp float;
precision highp int;
`

// --- The grid ---

export const GRID_GLSL = `
uniform vec4 u_worldFirst;   // the place of the first probe, and the side of a cell
uniform vec4 u_worldMany;    // the probes along each axis, and the tiles in a row
const float WORLD_PI = 3.141592653589793;

ivec2 worldTile(int probe) {
  int across = int(u_worldMany.w);
  return ivec2(probe % across, probe / across);
}
int worldProbe(ivec3 cell) {
  ivec3 many = ivec3(u_worldMany.xyz);
  return cell.x + many.x * (cell.y + many.y * cell.z);
}
ivec3 worldCell(int probe) {
  ivec3 many = ivec3(u_worldMany.xyz);
  return ivec3(probe % many.x, (probe / many.x) % many.y, probe / (many.x * many.y));
}
vec3 worldPlace(ivec3 cell) {
  return u_worldFirst.xyz + vec3(cell) * u_worldFirst.w;
}
// The way of a ray by its texel in the tile. w: the solid angle of the texel over pi.
vec4 worldWay(ivec2 texel) {
  vec2 at = (vec2(texel) + 0.5) / ${TILE}.0 * 2.0 - 1.0;
  vec3 v = vec3(at.x, 1.0 - abs(at.x) - abs(at.y), at.y);
  if (v.y < 0.0) v.xz = (1.0 - abs(v.zx)) * vec2(v.x < 0.0 ? -1.0 : 1.0, v.z < 0.0 ? -1.0 : 1.0);
  float inverse = inversesqrt(dot(v, v));
  return vec4(v * inverse, 4.0 / (${TILE * TILE}.0 * WORLD_PI) * inverse * inverse * inverse);
}
`

export const GRID_FIELDS_WGSL = `  u_worldFirst: vec4f,
  u_worldMany: vec4f,
`

/** @param {string} uniforms - The name of the uniform block that holds GRID_FIELDS_WGSL */
export const gridWGSL = uniforms => `
const WORLD_PI = 3.141592653589793;

fn worldTile(probe: i32) -> vec2i {
  let across = i32(${uniforms}.u_worldMany.w);
  return vec2i(probe % across, probe / across);
}
fn worldProbe(cell: vec3i) -> i32 {
  let many = vec3i(${uniforms}.u_worldMany.xyz);
  return cell.x + many.x * (cell.y + many.y * cell.z);
}
fn worldCell(probe: i32) -> vec3i {
  let many = vec3i(${uniforms}.u_worldMany.xyz);
  return vec3i(probe % many.x, (probe / many.x) % many.y, probe / (many.x * many.y));
}
fn worldPlace(cell: vec3i) -> vec3f {
  return ${uniforms}.u_worldFirst.xyz + vec3f(cell) * ${uniforms}.u_worldFirst.w;
}
fn worldWay(texel: vec2i) -> vec4f {
  let at = (vec2f(texel) + 0.5) / ${TILE}.0 * 2.0 - 1.0;
  var v = vec3f(at.x, 1.0 - abs(at.x) - abs(at.y), at.y);
  if (v.y < 0.0) {
    let folded = (1.0 - abs(v.zx)) * select(vec2f(1.0), vec2f(-1.0), v.xz < vec2f(0.0));
    v = vec3f(folded.x, v.y, folded.y);
  }
  let inverse = inverseSqrt(dot(v, v));
  return vec4f(v * inverse, 4.0 / (${TILE * TILE}.0 * WORLD_PI) * inverse * inverse * inverse);
}
`

// --- trace ---

const WALK_GLSL = `
struct WorldHit {
  float t;
  vec3 normal;
  int body;
  bool sheet;
};
ivec2 worldBody(int body) {
  return ivec2((body % ${BODIES_PER_ROW}) * ${BODY_TEXELS}, body / ${BODIES_PER_ROW});
}
// The first body on a ray.
WorldHit worldTrace(vec3 origin, vec3 way) {
  WorldHit found = WorldHit(FAR, vec3(0.0), -1, false);
  vec3 inverse = 1.0 / mix(way, vec3(TINY), lessThan(abs(way), vec3(TINY)));
  int count = int(u_worldNodes);
  int at = 0;
  // Each turn goes on by one node at least, so a walk ends.
  while (at < count) {
    ivec2 node = ivec2((at % ${NODES_PER_ROW}) * 2, at / ${NODES_PER_ROW});
    vec4 low = texelFetch(u_worldTree, node, 0);
    vec4 high = texelFetch(u_worldTree, node + ivec2(1, 0), 0);
    vec3 a = (low.xyz - origin) * inverse;
    vec3 b = (high.xyz - origin) * inverse;
    vec3 near = min(a, b);
    vec3 far = max(a, b);
    if (max(max(near.x, near.y), max(near.z, 0.0)) > min(min(far.x, far.y), min(far.z, found.t))) {
      at = max(int(low.w), at + 1);
      continue;
    }
    at++;
    int body = int(high.w);
    if (body < 0) continue;
    ivec2 row = worldBody(body);
    vec4 x = texelFetch(u_worldBodies, row, 0);
    vec4 y = texelFetch(u_worldBodies, row + ivec2(1, 0), 0);
    vec4 z = texelFetch(u_worldBodies, row + ivec2(2, 0), 0);
    vec4 shape = texelFetch(u_worldBodies, row + ivec2(3, 0), 0);
    vec4 met = hit(
      vec3(dot(x.xyz, origin) + x.w, dot(y.xyz, origin) + y.w, dot(z.xyz, origin) + z.w),
      vec3(dot(x.xyz, way), dot(y.xyz, way), dot(z.xyz, way)), int(shape.x), shape.yzw);
    if (met.x > 0.0 && met.x < found.t) {
      vec3 normal = met.y * x.xyz + met.z * y.xyz + met.w * z.xyz;
      found = WorldHit(met.x, normalize(normal), body, shape.x == 1.0 || shape.x == 2.0);
    }
  }
  return found;
}
`

const WALK_WGSL = `
struct WorldHit {
  t: f32,
  normal: vec3f,
  body: i32,
  sheet: bool,
}
fn worldBody(body: i32) -> vec2i {
  return vec2i((body % ${BODIES_PER_ROW}) * ${BODY_TEXELS}, body / ${BODIES_PER_ROW});
}
fn worldTrace(origin: vec3f, way: vec3f) -> WorldHit {
  var found = WorldHit(FAR, vec3f(0.0), -1, false);
  let inverse = 1.0 / select(way, vec3f(TINY), abs(way) < vec3f(TINY));
  let count = i32(world.u_worldNodes);
  var at = 0;
  while (at < count) {
    let node = vec2i((at % ${NODES_PER_ROW}) * 2, at / ${NODES_PER_ROW});
    let low = textureLoad(u_worldTree, node, 0);
    let high = textureLoad(u_worldTree, node + vec2i(1, 0), 0);
    let a = (low.xyz - origin) * inverse;
    let b = (high.xyz - origin) * inverse;
    let near = min(a, b);
    let far = max(a, b);
    if (max(max(near.x, near.y), max(near.z, 0.0)) > min(min(far.x, far.y), min(far.z, found.t))) {
      at = max(i32(low.w), at + 1);
      continue;
    }
    at++;
    let body = i32(high.w);
    if (body < 0) { continue; }
    let row = worldBody(body);
    let x = textureLoad(u_worldBodies, row, 0);
    let y = textureLoad(u_worldBodies, row + vec2i(1, 0), 0);
    let z = textureLoad(u_worldBodies, row + vec2i(2, 0), 0);
    let shape = textureLoad(u_worldBodies, row + vec2i(3, 0), 0);
    let met = hit(
      vec3f(dot(x.xyz, origin) + x.w, dot(y.xyz, origin) + y.w, dot(z.xyz, origin) + z.w),
      vec3f(dot(x.xyz, way), dot(y.xyz, way), dot(z.xyz, way)), i32(shape.x), shape.yzw);
    if (met.x > 0.0 && met.x < found.t) {
      let normal = met.y * x.xyz + met.z * y.xyz + met.w * z.xyz;
      found = WorldHit(met.x, normalize(normal), body, shape.x == 1.0 || shape.x == 2.0);
    }
  }
  return found;
}
`

/**
 * What the rays meet, in the four targets of a G-buffer. The depth is the way to the hit, and
 * 0 where a ray meets nothing. The normal has its sign, so one along an axis is exact: it decides
 * on which side of a wall a point lies. In the place of the roughness stands how deep the triangles of
 * the body lie inside it, in cells, or -1 for a ray that meets a body from its inside. Such a
 * hit sends no light.
 */
export function worldTraceShader(lang, shadowed) {
  if (lang === 'wgsl') {
    return `struct WorldUniforms {
${GRID_FIELDS_WGSL}  u_worldNodes: f32,
}
@group(0) @binding(0) var<uniform> world: WorldUniforms;
@group(0) @binding(1) var u_worldBodies: texture_2d<f32>;
@group(0) @binding(2) var u_worldTree: texture_2d<f32>;
@group(0) @binding(3) var u_worldMeans: texture_2d<f32>;
${shadowed ? shadowReadingWGSL(4) : ''}
${gridWGSL('world')}
${RAY_SHAPES_WGSL}
${WALK_WGSL}
struct Hits {
  @location(0) albedo: vec4f,
  @location(1) normal: vec4f,
  @location(2) place: vec4f,
  @location(3) depth: vec4f,
}
@fragment
fn fs_main(@builtin(position) position: vec4f) -> Hits {
  var out = Hits(vec4f(0.0), vec4f(0.0), vec4f(0.0), vec4f(0.0));
  let p = vec2i(position.xy);
  let tile = p / ${TILE};
  let probe = tile.x + i32(world.u_worldMany.w) * tile.y;
  if (probe >= i32(world.u_worldMany.x * world.u_worldMany.y * world.u_worldMany.z)) { return out; }
  let origin = worldPlace(worldCell(probe));
  let way = worldWay(p % ${TILE}).xyz;
  let found = worldTrace(origin, way);
  if (found.body < 0) { return out; }
  let behind = dot(found.normal, way) > 0.0;
  let place = origin + way * found.t;
  let normal = select(found.normal, -found.normal, behind);
  out.depth.x = found.t;
  if (behind && !found.sheet) {
    out.normal = vec4f(normal, -1.0);
    out.place = vec4f(place, 0.0);
    return out;
  }
  let row = worldBody(found.body);
  let glow = textureLoad(u_worldBodies, row + vec2i(5, 0), 0);
  out.albedo = textureLoad(u_worldBodies, row + vec2i(4, 0), 0);
  if (glow.y >= 0.0) { out.albedo = vec4f(out.albedo.rgb * textureLoad(u_worldMeans, vec2i(i32(glow.y), 0), 0).rgb, out.albedo.a); }
  out.normal = vec4f(normal, glow.z / world.u_worldFirst.w);
  out.place = vec4f(place, glow.x);${shadowed ? '\n  out.depth.y = shadowShares(place, normal, normal);' : ''}
  return out;
}
`
  }
  return `${HEADER}layout(location = 0) out vec4 o_albedo;
layout(location = 1) out vec4 o_normal;
layout(location = 2) out vec4 o_place;
layout(location = 3) out vec4 o_depth;
uniform highp sampler2D u_worldBodies;
uniform highp sampler2D u_worldTree;
uniform highp sampler2D u_worldMeans;
uniform float u_worldNodes;
${GRID_GLSL}
${shadowed ? SHADOW_READING_GLSL : ''}
${RAY_SHAPES_GLSL}
${WALK_GLSL}
void main() {
  o_albedo = o_normal = o_place = o_depth = vec4(0.0);
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 tile = p / ${TILE};
  int probe = tile.x + int(u_worldMany.w) * tile.y;
  if (probe >= int(u_worldMany.x * u_worldMany.y * u_worldMany.z)) return;
  vec3 origin = worldPlace(worldCell(probe));
  vec3 way = worldWay(p % ${TILE}).xyz;
  WorldHit found = worldTrace(origin, way);
  if (found.body < 0) return;
  bool behind = dot(found.normal, way) > 0.0;
  vec3 place = origin + way * found.t;
  vec3 normal = behind ? -found.normal : found.normal;
  o_depth.r = found.t;
  if (behind && !found.sheet) {
    o_normal = vec4(normal, -1.0);
    o_place = vec4(place, 0.0);
    return;
  }
  ivec2 row = worldBody(found.body);
  vec4 glow = texelFetch(u_worldBodies, row + ivec2(5, 0), 0);
  o_albedo = texelFetch(u_worldBodies, row + ivec2(4, 0), 0);
  if (glow.y >= 0.0) o_albedo.rgb *= texelFetch(u_worldMeans, ivec2(int(glow.y), 0), 0).rgb;
  o_normal = vec4(normal, glow.z / u_worldFirst.w);
  o_place = vec4(place, glow.x);${shadowed ? '\n  o_depth.g = shadowShares(place, normal, normal);' : ''}
}
`
}

// --- What the picture shows ---

// Whether the guide of gi() shows a place, whose light the gather of the picture then has.
const SHOWN_GLSL = `
bool worldShown(vec3 place, vec3 normal) {
  vec3 v = place - u_giOrigin.xyz;
  vec3 right = nm_gi_right();
  vec3 up = nm_gi_up();
  bool parallel = nm_gi_parallel();
  float depth = dot(v, nm_gi_forward());
  if (!parallel && depth <= 0.0) return false;
  vec2 at = vec2(dot(v, right) / dot(right, right), dot(v, up) / dot(up, up));
  if (!parallel) at /= depth;
  if (max(abs(at.x), abs(at.y)) >= 1.0) return false;
  ivec2 size = nm_gi_size();
  ivec2 p = min(ivec2((at * 0.5 + 0.5) * vec2(size)), size - 1);
  float seen = nm_gi_texel(p).a;
  if (seen <= 0.0) return false;
  vec3 shown = nm_gi_normal(p);
  vec2 middle = (vec2(p) * 2.0 + 1.0) / vec2(size) - 1.0;
  vec3 spot = nm_gi_forward() * seen + (right * middle.x + up * middle.y) * (parallel ? 1.0 : seen);
  return dot(shown, normal) > 0.7 && abs(dot(v - spot, shown)) < 0.01 * abs(depth);
}
`

const SHOWN_WGSL = `
fn worldShown(place: vec3f, normal: vec3f) -> bool {
  let v = place - gi.u_giOrigin.xyz;
  let right = nm_gi_right();
  let up = nm_gi_up();
  let parallel = nm_gi_parallel();
  let depth = dot(v, nm_gi_forward());
  if (!parallel && depth <= 0.0) { return false; }
  var at = vec2f(dot(v, right) / dot(right, right), dot(v, up) / dot(up, up));
  if (!parallel) { at /= depth; }
  if (max(abs(at.x), abs(at.y)) >= 1.0) { return false; }
  let size = nm_gi_size();
  let p = min(vec2i((at * 0.5 + 0.5) * vec2f(size)), size - 1);
  let seen = nm_gi_texel(p).a;
  if (seen <= 0.0) { return false; }
  let shown = nm_gi_normal(p);
  let middle = (vec2f(p) * 2.0 + 1.0) / vec2f(size) - 1.0;
  let spot = nm_gi_forward() * seen + (right * middle.x + up * middle.y) * select(seen, 1.0, parallel);
  return dot(shown, normal) > 0.7 && abs(dot(v - spot, shown)) < 0.01 * abs(depth);
}
`

// A face of a cubemap export gathers from the guides of all six directions, which gi() keeps
// side by side. So there a place is shown when any of them shows it.
const SHOWN_CUBE_GLSL = `
uniform highp sampler2D u_giCubeLight;
uniform highp sampler2D u_giCubeNormal;
bool worldShown(vec3 place, vec3 normal) {
  vec3 v = place - u_giOrigin.xyz;
  ivec2 size = textureSize(u_giCubeLight, 0) / ivec2(6, 1);
  float margin = length(nm_gi_right());
  vec3 right = nm_gi_right() / margin;
  vec3 up = nm_gi_up() / margin;
  vec3 way = vec3(dot(v, right), dot(v, up), dot(v, nm_gi_forward()));
  vec3 far = abs(way);
  bool ahead = far.z >= far.x && far.z >= far.y;
  bool aside = !ahead && far.x >= far.y;
  int face = way.z < 0.0 ? 2 : 5;
  float depth = far.z;
  vec2 at = vec2(way.x * sign(way.z), way.y);
  if (aside) {
    face = way.x > 0.0 ? 0 : 1;
    depth = far.x;
    at = vec2(-way.z * sign(way.x), way.y);
  } else if (!ahead) {
    face = way.y > 0.0 ? 3 : 4;
    depth = far.y;
    at = vec2(way.x, -way.z * sign(way.y));
  }
  if (depth <= 0.0) return false;
  ivec2 p = clamp(ivec2((at / (depth * margin) * 0.5 + 0.5) * vec2(size)), ivec2(0), size - 1);
  ivec2 texel = ivec2(face * size.x + p.x, p.y);
  float seen = texelFetch(u_giCubeLight, texel, 0).a;
  if (seen <= 0.0) return false;
  vec3 shown = normalize(texelFetch(u_giCubeNormal, texel, 0).xyz * 2.0 - 1.0);
  vec2 middle = ((vec2(p) * 2.0 + 1.0) / vec2(size) - 1.0) * margin;
  vec3 spot = vec3(middle.x * sign(way.z), middle.y, sign(way.z));
  if (aside) spot = vec3(sign(way.x), middle.y, -middle.x * sign(way.x));
  else if (!ahead) spot = vec3(middle.x, sign(way.y), -middle.y * sign(way.y));
  vec3 surface = (right * spot.x + up * spot.y + nm_gi_forward() * spot.z) * seen;
  return dot(shown, normal) > 0.7 && abs(dot(v - surface, shown)) < 0.01 * depth;
}
`

const shownCubeWGSL = binding => `
@group(0) @binding(${binding}) var u_giCubeLight: texture_2d<f32>;
@group(0) @binding(${binding + 1}) var u_giCubeNormal: texture_2d<f32>;
fn worldShown(place: vec3f, normal: vec3f) -> bool {
  let v = place - gi.u_giOrigin.xyz;
  let size = vec2i(textureDimensions(u_giCubeLight)) / vec2i(6, 1);
  let margin = length(nm_gi_right());
  let right = nm_gi_right() / margin;
  let up = nm_gi_up() / margin;
  let way = vec3f(dot(v, right), dot(v, up), dot(v, nm_gi_forward()));
  let far = abs(way);
  let ahead = far.z >= far.x && far.z >= far.y;
  let aside = !ahead && far.x >= far.y;
  var face = select(5, 2, way.z < 0.0);
  var depth = far.z;
  var at = vec2f(way.x * sign(way.z), way.y);
  if (aside) {
    face = select(1, 0, way.x > 0.0);
    depth = far.x;
    at = vec2f(-way.z * sign(way.x), way.y);
  } else if (!ahead) {
    face = select(4, 3, way.y > 0.0);
    depth = far.y;
    at = vec2f(way.x, -way.z * sign(way.y));
  }
  if (depth <= 0.0) { return false; }
  let p = clamp(vec2i((at / (depth * margin) * 0.5 + 0.5) * vec2f(size)), vec2i(0), size - 1);
  let left = face * size.x + p.x;
  let seen = textureLoad(u_giCubeLight, vec2i(left, size.y - 1 - p.y), 0).a;
  if (seen <= 0.0) { return false; }
  let shown = normalize(textureLoad(u_giCubeNormal, vec2i(left, p.y), 0).xyz * 2.0 - 1.0);
  let middle = ((vec2f(p) * 2.0 + 1.0) / vec2f(size) - 1.0) * margin;
  var spot = vec3f(middle.x * sign(way.z), middle.y, sign(way.z));
  if (aside) { spot = vec3f(sign(way.x), middle.y, -middle.x * sign(way.x)); }
  else if (!ahead) { spot = vec3f(middle.x, sign(way.y), -middle.y * sign(way.y)); }
  let surface = (right * spot.x + up * spot.y + nm_gi_forward() * spot.z) * seen;
  return dot(shown, normal) > 0.7 && abs(dot(v - surface, shown)) < 0.01 * depth;
}
`

function guideSource(view, key) {
  const prop = view && typeof view === 'object' && !Array.isArray(view) && !ArrayBuffer.isView(view)
    ? Object.getOwnPropertyDescriptor(view, key) : null
  if (!prop || !Object.hasOwn(prop, 'value') || typeof prop.value !== 'string') {
    throw new TypeError(`Expected a guide view with an own ${key} source string`)
  }
  return prop.value
}

/** What the passes that work with the guide have in common. */
function guideGLSL(view, more = '') {
  return `${guideSource(view, 'functions')}
uniform vec4 u_giOrigin;
uniform highp sampler2D u_hitLight;
uniform highp sampler2D u_hitNormal;
${GRID_GLSL}${more}`
}

function guideWGSL(view, options) {
  const uniforms = Object.hasOwn(options, 'uniforms') ? options.uniforms : ''
  const guide = Object.hasOwn(options, 'guide') ? options.guide : true
  const more = Object.hasOwn(options, 'more') ? options.more : ''
  return `struct GiUniforms {
${guideSource(view, 'fields')}  u_giOrigin: vec4f,
${GRID_FIELDS_WGSL}${uniforms}}
@group(0) @binding(0) var<uniform> gi: GiUniforms;
${guide ? `@group(0) @binding(1) var u_giLight: texture_2d<f32>;
@group(0) @binding(2) var u_giNormal: texture_2d<f32>;
` : ''}@group(0) @binding(3) var u_hitLight: texture_2d<f32>;
@group(0) @binding(4) var u_hitNormal: texture_2d<f32>;
${guideSource(view, guide ? 'functions' : 'vectors')}
${gridWGSL('gi')}${more}
fn worldHitLight(p: vec2i) -> vec4f {
  return textureLoad(u_hitLight, vec2i(p.x, i32(textureDimensions(u_hitLight).y) - 1 - p.y), 0);
}
`
}

// --- join ---

/**
 * The patches of each probe. A patch holds the light of its lit rays, in the middle of that
 * light, with an area for which worldPatchSends() gives the probe the weight of those rays, however
 * few of them there are. Only one that sends its light at a very flat angle gives less.
 * Lengths are in cells.
 *
 *   0  the light that leaves the patch, and its area over pi and over its distance squared
 *   1  from the probe to the middle of that light, and how far it spreads around it
 *   2  the normal
 *   3  with a picture: the light of the rays that end where the picture does not show it
 *
 * In the alpha of 2 and 3 stand the marks of the rays that the picture does show, 8 each.
 * @param {'none'|'frame'|'cube'} picture - What the picture adds: nothing, the light that the
 *   guide shows, or for a face of a cubemap that of all six guides
 */
export function worldJoinShader(lang, view, picture) {
  if (picture !== 'none' && picture !== 'frame' && picture !== 'cube') {
    throw new RangeError('Invalid world light picture mode')
  }
  const split = picture !== 'none'
  if (lang === 'wgsl') {
    return `${guideWGSL(view, { guide: picture === 'frame', more: picture === 'frame' ? SHOWN_WGSL : picture === 'cube' ? shownCubeWGSL(5) : '' })}
struct Patch {
  @location(0) light: vec4f,
  @location(1) place: vec4f,
  @location(2) normal: vec4f,${split ? '\n  @location(3) hidden: vec4f,' : ''}
}
@fragment
fn fs_main(@builtin(position) position: vec4f) -> Patch {
  var out = Patch(vec4f(0.0), vec4f(0.0), vec4f(0.0)${split ? ', vec4f(0.0)' : ''});
  let p = vec2i(position.xy);
  let tile = p / ${PATCH_TILE};
  let first = p % ${PATCH_TILE} * ${BLOCK};
  let probe = worldPlace(worldCell(tile.x + i32(gi.u_worldMany.w) * tile.y));
  var light = vec3f(0.0);
  var hidden = vec3f(0.0);
  var marks = 0;
  var angle = 0.0;
  var place = vec3f(0.0);
  var normal = vec3f(0.0);
  var square = 0.0;
  var total = 0.0;
  for (var i = 0; i < ${BLOCK * BLOCK}; i++) {
    let texel = first + vec2i(i % ${BLOCK}, i / ${BLOCK});
    let ray = worldHitLight(tile * ${TILE} + texel);
    let bright = ray.r + ray.g + ray.b;
    if (ray.a <= 0.0 || bright <= 0.0) { continue; }
    let way = worldWay(texel);
    let to = way.xyz * ray.a;
    let face = textureLoad(u_hitNormal, tile * ${TILE} + texel, 0).xyz;
    let much = bright * way.w;
    light += ray.rgb * way.w;${split ? '\n    if (worldShown(probe + to * gi.u_worldFirst.w, face)) { marks |= 1 << u32(i); } else { hidden += ray.rgb * way.w; }' : ''}
    angle += way.w;
    place += to * much;
    normal += face * much;
    square += dot(to, to) * much;
    total += much;
  }
  if (total <= 0.0) { return out; }
  let middle = place / total;
  let far = dot(middle, middle);
  if (far <= 0.0 || dot(normal, normal) <= 0.0) { return out; }
  let spread = max(square / total - far, 0.0);
  normal = normalize(normal);
  let leaves = -dot(middle, normal) * inverseSqrt(far);
  out.light = vec4f(light / angle, angle / max(leaves * (1.0 + 4.0 * min(spread / far, 0.1) * (1.0 - leaves * leaves)) - angle, 0.02));
  out.place = vec4f(middle, sqrt(spread));
  out.normal = vec4f(normal, f32(marks & 255));${split ? '\n  out.hidden = vec4f(hidden / angle, f32(marks >> 8));' : ''}
  return out;
}
`
  }
  return `${HEADER}layout(location = 0) out vec4 o_light;
layout(location = 1) out vec4 o_place;
layout(location = 2) out vec4 o_normal;
${split ? 'layout(location = 3) out vec4 o_hidden;\n' : ''}${guideGLSL(view, picture === 'frame' ? SHOWN_GLSL : picture === 'cube' ? SHOWN_CUBE_GLSL : '')}
void main() {
  o_light = o_place = o_normal = vec4(0.0);${split ? '\n  o_hidden = vec4(0.0);' : ''}
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 tile = p / ${PATCH_TILE};
  ivec2 first = p % ${PATCH_TILE} * ${BLOCK};
  vec3 probe = worldPlace(worldCell(tile.x + int(u_worldMany.w) * tile.y));
  vec3 light = vec3(0.0);
  vec3 hidden = vec3(0.0);
  int marks = 0;
  float angle = 0.0;
  vec3 place = vec3(0.0);
  vec3 normal = vec3(0.0);
  float square = 0.0;
  float total = 0.0;
  for (int i = 0; i < ${BLOCK * BLOCK}; i++) {
    ivec2 texel = first + ivec2(i % ${BLOCK}, i / ${BLOCK});
    vec4 ray = texelFetch(u_hitLight, tile * ${TILE} + texel, 0);
    float bright = ray.r + ray.g + ray.b;
    if (ray.a <= 0.0 || bright <= 0.0) continue;
    vec4 way = worldWay(texel);
    vec3 to = way.xyz * ray.a;
    vec3 face = texelFetch(u_hitNormal, tile * ${TILE} + texel, 0).xyz;
    float much = bright * way.w;
    light += ray.rgb * way.w;${split ? '\n    if (worldShown(probe + to * u_worldFirst.w, face)) marks |= 1 << i;\n    else hidden += ray.rgb * way.w;' : ''}
    angle += way.w;
    place += to * much;
    normal += face * much;
    square += dot(to, to) * much;
    total += much;
  }
  if (total <= 0.0) return;
  vec3 middle = place / total;
  float far = dot(middle, middle);
  if (far <= 0.0 || dot(normal, normal) <= 0.0) { return; }
  float spread = max(square / total - far, 0.0);
  normal = normalize(normal);
  float leaves = -dot(middle, normal) * inversesqrt(far);
  o_light = vec4(light / angle, angle / max(leaves * (1.0 + 4.0 * min(spread / far, 0.1) * (1.0 - leaves * leaves)) - angle, 0.02));
  o_place = vec4(middle, sqrt(spread));
  o_normal = vec4(normal, float(marks & 255));${split ? '\n  o_hidden = vec4(hidden / angle, float(marks >> 8));' : ''}
}
`
}

// --- gather ---

const arriveGLSL = (split, kind = split ? 'withPicture' : 'alone') => `
// From here to the filters all lengths are in cells.
// How near a patch opens: its spread over its distance, both squared. How far above its surface
// a point looks out. How far the gather of the picture reaches, squared.
uniform vec3 u_worldRead;
uniform highp sampler2D u_hitDepth;
uniform highp sampler2D u_patchLight;
uniform highp sampler2D u_patchPlace;
uniform highp sampler2D u_patchNormal;
${split ? 'uniform highp sampler2D u_patchHidden;\n' : ''}
// Whether a probe sees a point. No ray is needed: the probe has looked past the point already.
// The point stands in the open when it does not lie behind what the four rays around it met.
// Behind a flat side it counts as hidden also when the ray met that side farther away, because
// the side can reach before the point. On a round body it can lie a little inside, as deep as the
// triangles do. The ways of the hits have 32 bits here: beside a thin wall a little decides.
bool worldSees(ivec2 tile, vec3 way) {
  float distance = length(way);
  if (distance < 1e-5) return true;
  vec3 v = way / (abs(way.x) + abs(way.y) + abs(way.z));
  vec2 at = v.y >= 0.0 ? v.xz : (1.0 - abs(v.zx)) * vec2(v.x < 0.0 ? -1.0 : 1.0, v.z < 0.0 ? -1.0 : 1.0);
  ivec2 low = ivec2(floor((at * 0.5 + 0.5) * ${TILE}.0 - 0.5));
  for (int i = 0; i < 4; i++) {
    // Beyond a side of the square its own other half goes on.
    ivec2 texel = low + ivec2(i & 1, i >> 1);
    if (texel.x < 0 || texel.x > ${TILE - 1}) texel = ivec2(texel.x < 0 ? -1 - texel.x : ${2 * TILE - 1} - texel.x, ${TILE - 1} - texel.y);
    if (texel.y < 0 || texel.y > ${TILE - 1}) texel = ivec2(${TILE - 1} - texel.x, texel.y < 0 ? -1 - texel.y : ${2 * TILE - 1} - texel.y);
    float t = texelFetch(u_hitDepth, tile * ${TILE} + texel, 0).r / u_worldFirst.w;
    if (t <= 0.0) continue;
    vec4 face = texelFetch(u_hitNormal, tile * ${TILE} + texel, 0);
    // From the inside of a body nothing is seen.
    if (face.w < 0.0) return false;
    if ((face.w == 0.0 || distance > t) && dot(way - worldWay(texel).xyz * t, face.xyz) < -face.w) return false;
  }
  return true;
}

// What a pixel draws by. The spread pass takes 4 by 4 pixels, and the wide filter 3 by 3 of these
// windows, 2 pixels apart. Together they take each place of a pattern of 6 by 6 pixels equally
// often. So both choices come from one such pattern. With one of 4 by 4 for the second, the two
// together come back every 12 pixels only, and a wall shows it.
// x: its place among 36, for the draw of a probe. y: which rays of an opened patch count for it.
// Any 8 places in a row have all 8 of them.
ivec2 worldTurn(ivec2 p) {
  ivec2 pair = p >> 1;
  int quarter = ((p.x ^ p.y) & 1) << 1 | (p.y & 1);
  int place = quarter * 9 + (pair.x % 3 * 3 + pair.y % 3 * 4) % 9;
  return ivec2(place, place & 7);
}

// The part of its light that a small surface sends to a point. area: over pi.
float worldSends(vec3 to, vec3 normal, vec3 face, float area) {
  float up = dot(to, normal);
  float leaves = -dot(to, face);
  if (up <= 0.0 || leaves <= 0.0) return 0.0;
  float square = dot(to, to);
  return up * leaves / square * area / (square + area);
}

// The same for a whole patch. spread: how far it reaches around its middle, squared. What lies
// beside the middle is nearer or farther, and higher or lower above the horizon of the point. So
// up is the mean over an even round patch, to the second order. rim: from so far below the horizon
// to so far above it, only a part of the patch is in sight.
float worldPatchSends(vec3 to, vec3 normal, vec3 face, float area, float spread) {
  float leaves = -dot(to, face);
  if (leaves <= 0.0) return 0.0;
  float square = dot(to, to);
  float near = inversesqrt(square);
  leaves *= near;
  float wide = spread / square;
  float alike = dot(normal, face);
  float up = dot(to, normal) * near * (1.0 + wide * (4.0 - 6.0 * leaves * leaves)) - 2.0 * wide * leaves * alike;
  float rim = sqrt(1.5 * wide * max(1.0 - alike * alike, 0.0));
  if (up <= -rim) return 0.0;
  if (up < rim) up = (up + rim) * (up + rim) / (4.0 * rim);
  return up * leaves * area / (square + area);
}

// The light that the hits of one probe send to a point. from: the way from the point to the probe.
vec3 worldLight(ivec2 tile, vec3 from, vec3 normal, int turn) {
  vec3 light = vec3(0.0);
  for (int i = 0; i < ${PATCH_TILE * PATCH_TILE}; i++) {
    ivec2 number = ivec2(i % ${PATCH_TILE}, i / ${PATCH_TILE});
    ivec2 texel = tile * ${PATCH_TILE} + number;
    vec4 sent = texelFetch(u_patchLight, texel, 0);
    if (sent.a <= 0.0) continue;
    vec4 place = texelFetch(u_patchPlace, texel, 0);
    vec3 to = from + place.xyz;
    float square = dot(to, to);
    vec4 leaving = texelFetch(u_patchNormal, texel, 0);
    if (place.w * place.w <= u_worldRead.x * square) {${split ? `
      // What the picture shows within its reach comes from there.
      if (square < u_worldRead.z) sent.rgb = texelFetch(u_patchHidden, texel, 0).rgb;` : ''}
      light += sent.rgb * worldPatchSends(to, normal, leaving.xyz, sent.a * dot(place.xyz, place.xyz), place.w * place.w);
      continue;
    }
    // From close by its middle does not stand for a patch, so its rays count one by one: some of
    // the sixteen here, and the others in the pixels beside this one.
${split ? `    int marks = int(leaving.w) | int(texelFetch(u_patchHidden, texel, 0).w) << 8;
` : ''}    for (int k = 0; k < ${RAYS[kind]}; k++) {
      ivec2 one = ivec2(turn & 1, (turn >> 1) & 1) + ivec2(${CORNERS[kind]}) * 2;${split ? `
      bool shown = (marks >> (one.x + one.y * ${BLOCK}) & 1) == 1;` : ''}
      one += number * ${BLOCK};
      vec4 ray = texelFetch(u_hitLight, tile * ${TILE} + one, 0);
      if (ray.a <= 0.0) continue;
      vec4 way = worldWay(one);
      vec3 face = texelFetch(u_hitNormal, tile * ${TILE} + one, 0).xyz;
      to = from + way.xyz * ray.a;${split ? `
      if (shown && dot(to, to) < u_worldRead.z) continue;` : ''}
      light += ${WEIGHTS[kind]} * ray.rgb * worldSends(to, normal, face, way.w * ray.a * ray.a / max(-dot(way.xyz, face) - way.w, 0.02));
    }
  }
  return light;
}

// What arrives at a pixel of the guide. place: where it stands in the pattern. In alpha its
// depth, or 0 when no probe sees it.
vec4 worldArrive(ivec2 p, ivec2 place) {
  float depth = nm_gi_texel(p).a;
  if (depth <= 0.0) return vec4(0.0);
  vec2 side = nm_gi_at(p);
  vec3 aside = nm_gi_right() * side.x + nm_gi_up() * side.y;
  vec3 at = u_giOrigin.xyz + nm_gi_forward() * depth + aside * (nm_gi_parallel() ? 1.0 : depth);
  vec3 normal = nm_gi_normal(p);
  float step = u_worldFirst.w;
  vec3 eye = normal * u_worldRead.y;
  vec3 cell = (at + normal * 0.35 * step - u_worldFirst.xyz) / step;
  ivec3 low = ivec3(clamp(floor(cell), vec3(0.0), u_worldMany.xyz - 2.0));
  vec3 part = clamp(cell - vec3(low), 0.0, 1.0);

  float weights[8];
  float total = 0.0;
  for (int i = 0; i < 8; i++) {
    vec3 corner = vec3(i & 1, (i >> 1) & 1, i >> 2);
    vec3 near = mix(1.0 - part, part, corner);
    vec3 toward = worldPlace(low + ivec3(corner)) - at;
    float above = 0.5;
    if (dot(toward, toward) > 0.0) { above += dot(normalize(toward), normal) * 0.5; }
    weights[i] = near.x * near.y * near.z * (above * above + 0.05);
    total += weights[i];
  }

  // A point takes one probe. It draws it by its weight, and draws again when something stands
  // between, so on the mean the ones that it sees count by their weights.
  ivec2 turn = worldTurn(place);
  float number = (float(turn.x) + 0.5) / 36.0;
  for (int i = 0; i < 8 && total > 1e-6; i++) {
    float left = fract(number + float(i) * 0.6180339887) * total;
    int k = 0;
    for (; k < 7; k++) {
      if (left < weights[k]) break;
      left -= weights[k];
    }
    if (weights[k] <= 0.0) continue;
    ivec3 corner = low + ivec3(k & 1, (k >> 1) & 1, k >> 2);
    vec3 from = (worldPlace(corner) - at) / step;
    ivec2 tile = worldTile(worldProbe(corner));
    if (worldSees(tile, eye - from)) return vec4(worldLight(tile, from, normal, turn.y), depth);
    total -= weights[k];
    weights[k] = 0.0;
  }
  // None of the eight sees it, as below a table or inside a shelf. Ask some of the 56 around.
  ivec3 last = ivec3(u_worldMany.xyz) - 1;
  for (int i = 0; i < ${FARTHER}; i++) {
    int k = (turn.x * 23 + i * 27) % 64;
    ivec3 corner = ivec3(k & 3, (k >> 2) & 3, k >> 4) - 1;
    if (min(corner.x, min(corner.y, corner.z)) >= 0 && max(corner.x, max(corner.y, corner.z)) <= 1) continue;
    corner += low;
    if (clamp(corner, ivec3(0), last) != corner) continue;
    vec3 from = (worldPlace(corner) - at) / step;
    ivec2 tile = worldTile(worldProbe(corner));
    if (worldSees(tile, eye - from)) return vec4(worldLight(tile, from, normal, turn.y), depth);
  }
  return vec4(0.0);
}
`

const ARRIVE_FIELDS_WGSL = `  u_worldRead: vec3f,
`

const arriveWGSL = (split, kind = split ? 'withPicture' : 'alone') => `
@group(0) @binding(5) var u_hitDepth: texture_2d<f32>;
@group(0) @binding(7) var u_patchLight: texture_2d<f32>;
@group(0) @binding(8) var u_patchPlace: texture_2d<f32>;
@group(0) @binding(9) var u_patchNormal: texture_2d<f32>;
${split ? '@group(0) @binding(10) var u_patchHidden: texture_2d<f32>;\n' : ''}
fn worldSees(tile: vec2i, way: vec3f) -> bool {
  let distance = length(way);
  if (distance < 1e-5) { return true; }
  let v = way / (abs(way.x) + abs(way.y) + abs(way.z));
  let folded = (1.0 - abs(v.zx)) * select(vec2f(1.0), vec2f(-1.0), v.xz < vec2f(0.0));
  let at = select(folded, v.xz, v.y >= 0.0);
  let low = vec2i(floor((at * 0.5 + 0.5) * ${TILE}.0 - 0.5));
  for (var i = 0; i < 4; i++) {
    var texel = low + vec2i(i & 1, i >> 1);
    if (texel.x < 0 || texel.x > ${TILE - 1}) { texel = vec2i(select(${2 * TILE - 1} - texel.x, -1 - texel.x, texel.x < 0), ${TILE - 1} - texel.y); }
    if (texel.y < 0 || texel.y > ${TILE - 1}) { texel = vec2i(${TILE - 1} - texel.x, select(${2 * TILE - 1} - texel.y, -1 - texel.y, texel.y < 0)); }
    let t = textureLoad(u_hitDepth, tile * ${TILE} + texel, 0).r / gi.u_worldFirst.w;
    if (t <= 0.0) { continue; }
    let face = textureLoad(u_hitNormal, tile * ${TILE} + texel, 0);
    if (face.w < 0.0) { return false; }
    if ((face.w == 0.0 || distance > t) && dot(way - worldWay(texel).xyz * t, face.xyz) < -face.w) { return false; }
  }
  return true;
}

fn worldTurn(p: vec2i) -> vec2i {
  let pair = p >> vec2u(1u);
  let quarter = (((p.x ^ p.y) & 1) << 1u) | (p.y & 1);
  let place = quarter * 9 + (pair.x % 3 * 3 + pair.y % 3 * 4) % 9;
  return vec2i(place, place & 7);
}

fn worldSends(to: vec3f, normal: vec3f, face: vec3f, area: f32) -> f32 {
  let up = dot(to, normal);
  let leaves = -dot(to, face);
  if (up <= 0.0 || leaves <= 0.0) { return 0.0; }
  let square = dot(to, to);
  return up * leaves / square * area / (square + area);
}

fn worldPatchSends(to: vec3f, normal: vec3f, face: vec3f, area: f32, spread: f32) -> f32 {
  var leaves = -dot(to, face);
  if (leaves <= 0.0) { return 0.0; }
  let square = dot(to, to);
  let near = inverseSqrt(square);
  leaves *= near;
  let wide = spread / square;
  let alike = dot(normal, face);
  var up = dot(to, normal) * near * (1.0 + wide * (4.0 - 6.0 * leaves * leaves)) - 2.0 * wide * leaves * alike;
  let rim = sqrt(1.5 * wide * max(1.0 - alike * alike, 0.0));
  if (up <= -rim) { return 0.0; }
  if (up < rim) { up = (up + rim) * (up + rim) / (4.0 * rim); }
  return up * leaves * area / (square + area);
}

fn worldLight(tile: vec2i, start: vec3f, normal: vec3f, turn: i32) -> vec3f {
  var light = vec3f(0.0);
  for (var i = 0; i < ${PATCH_TILE * PATCH_TILE}; i++) {
    let number = vec2i(i % ${PATCH_TILE}, i / ${PATCH_TILE});
    let texel = tile * ${PATCH_TILE} + number;
    let sent = textureLoad(u_patchLight, texel, 0);
    if (sent.a <= 0.0) { continue; }
    let place = textureLoad(u_patchPlace, texel, 0);
    let to = start + place.xyz;
    let square = dot(to, to);
    let leaving = textureLoad(u_patchNormal, texel, 0);
    if (place.w * place.w <= gi.u_worldRead.x * square) {
      var color = sent.rgb;${split ? `
      if (square < gi.u_worldRead.z) { color = textureLoad(u_patchHidden, texel, 0).rgb; }` : ''}
      light += color * worldPatchSends(to, normal, leaving.xyz, sent.a * dot(place.xyz, place.xyz), place.w * place.w);
      continue;
    }
${split ? `    let marks = i32(leaving.w) | (i32(textureLoad(u_patchHidden, texel, 0).w) << 8u);
` : ''}    for (var k = 0; k < ${RAYS[kind]}; k++) {
      let part = vec2i(turn & 1, (turn >> 1u) & 1) + vec2i(${CORNERS[kind].replace('>> 2', '>> 2u').replace('>> 1', '>> 1u')}) * 2;
      let one = number * ${BLOCK} + part;
      let ray = worldHitLight(tile * ${TILE} + one);
      if (ray.a <= 0.0) { continue; }
      let way = worldWay(one);
      let face = textureLoad(u_hitNormal, tile * ${TILE} + one, 0).xyz;
      let there = start + way.xyz * ray.a;${split ? `
      let shown = ((marks >> u32(part.x + part.y * ${BLOCK})) & 1) == 1;
      if (shown && dot(there, there) < gi.u_worldRead.z) { continue; }` : ''}
      light += ${WEIGHTS[kind].replace('float', 'f32').replace('>> 2', '>> 2u')} * ray.rgb * worldSends(there, normal, face, way.w * ray.a * ray.a / max(-dot(way.xyz, face) - way.w, 0.02));
    }
  }
  return light;
}

fn worldArrive(p: vec2i, place: vec2i) -> vec4f {
  let depth = nm_gi_texel(p).a;
  if (depth <= 0.0) { return vec4f(0.0); }
  let side = nm_gi_at(p);
  let aside = nm_gi_right() * side.x + nm_gi_up() * side.y;
  let at = gi.u_giOrigin.xyz + nm_gi_forward() * depth + aside * select(depth, 1.0, nm_gi_parallel());
  let normal = nm_gi_normal(p);
  let step = gi.u_worldFirst.w;
  let eye = normal * gi.u_worldRead.y;
  let cell = (at + normal * 0.35 * step - gi.u_worldFirst.xyz) / step;
  let low = vec3i(clamp(floor(cell), vec3f(0.0), gi.u_worldMany.xyz - 2.0));
  let part = clamp(cell - vec3f(low), vec3f(0.0), vec3f(1.0));

  var weights: array<f32, 8>;
  var total = 0.0;
  for (var i = 0; i < 8; i++) {
    let corner = vec3f(f32(i & 1), f32((i >> 1) & 1), f32(i >> 2));
    let near = mix(1.0 - part, part, corner);
    let toward = worldPlace(low + vec3i(corner)) - at;
    var above = 0.5;
    if (dot(toward, toward) > 0.0) { above += dot(normalize(toward), normal) * 0.5; }
    weights[i] = near.x * near.y * near.z * (above * above + 0.05);
    total += weights[i];
  }

  let turn = worldTurn(place);
  let number = (f32(turn.x) + 0.5) / 36.0;
  for (var i = 0; i < 8 && total > 1e-6; i++) {
    var left = fract(number + f32(i) * 0.6180339887) * total;
    var k = 0;
    for (; k < 7; k++) {
      if (left < weights[k]) { break; }
      left -= weights[k];
    }
    if (weights[k] <= 0.0) { continue; }
    let corner = low + vec3i(k & 1, (k >> 1) & 1, k >> 2);
    let start = (worldPlace(corner) - at) / step;
    let tile = worldTile(worldProbe(corner));
    if (worldSees(tile, eye - start)) { return vec4f(worldLight(tile, start, normal, turn.y), depth); }
    total -= weights[k];
    weights[k] = 0.0;
  }
  let last = vec3i(gi.u_worldMany.xyz) - 1;
  for (var i = 0; i < ${FARTHER}; i++) {
    let k = (turn.x * 23 + i * 27) % 64;
    var corner = vec3i(k & 3, (k >> 2) & 3, k >> 4) - 1;
    if (min(corner.x, min(corner.y, corner.z)) >= 0 && max(corner.x, max(corner.y, corner.z)) <= 1) { continue; }
    corner += low;
    if (any(clamp(corner, vec3i(0), last) != corner)) { continue; }
    let start = (worldPlace(corner) - at) / step;
    let tile = worldTile(worldProbe(corner));
    if (worldSees(tile, eye - start)) { return vec4f(worldLight(tile, start, normal, turn.y), depth); }
  }
  return vec4f(0.0);
}
`

/**
 * What arrives at every second pixel of the guide in both directions.
 * @param {boolean} split - Whether light from close by comes from the picture where that shows it
 */
export function worldGatherShader(lang, view, split) {
  if (lang === 'wgsl') {
    return `${guideWGSL(view, { uniforms: ARRIVE_FIELDS_WGSL })}
${GI_WGSL}
${arriveWGSL(split)}
@fragment
fn fs_main(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let p = vec2i(i32(position.x), (nm_gi_size().y + 1) / 2 - 1 - i32(position.y));
  return worldArrive(min(p * 2, nm_gi_size() - 1), p);
}
`
  }
  return `${HEADER}${guideGLSL(view)}
${GI_GLSL}
${arriveGLSL(split)}
out vec4 fragColor;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  fragColor = worldArrive(min(p * 2, nm_gi_size() - 1), p);
}
`
}

// --- spread ---

/**
 * That light at the size of the guide, with the weights of the filter of gi(). When it is
 * split it also adds what the gather of the picture found.
 */
export function worldSpreadShader(lang, view, split) {
  if (lang === 'wgsl') {
    return `${guideWGSL(view, { uniforms: ARRIVE_FIELDS_WGSL })}
@group(0) @binding(11) var u_worldLight: texture_2d<f32>;
${split ? '@group(0) @binding(12) var u_pictureLight: texture_2d<f32>;\n' : ''}${GI_WGSL}
${arriveWGSL(split)}
@fragment
fn fs_main(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let p = vec2i(i32(position.x), nm_gi_size().y - 1 - i32(position.y));
  let depth = nm_gi_texel(p).a;
  if (depth <= 0.0) { return vec4f(0.0); }
  let size = vec2i(textureDimensions(u_worldLight));
  let at = nm_gi_at(p);
  let normal = nm_gi_normal(p);
  let plane = nm_gi_plane(at, depth, normal);
  var sum = vec4f(0.0);
  for (var y = -1; y <= 2; y++) {
    for (var x = -1; x <= 2; x++) {
      let q = p / 2 + vec2i(x, y);
      if (q.x < 0 || q.y < 0 || q.x >= size.x || q.y >= size.y) { continue; }
      let texel = textureLoad(u_worldLight, vec2i(q.x, size.y - 1 - q.y), 0);
      sum += vec4f(texel.rgb, 1.0) * nm_gi_match(min(q * 2, nm_gi_size() - 1), texel.a, at, depth, normal, plane);
    }
  }
  var light = sum.rgb / max(sum.a, 1e-30);
  if (sum.a < 0.1) { light = worldArrive(p, p).rgb; }${split ? '\n  light += textureLoad(u_pictureLight, vec2i(position.xy), 0).rgb;' : ''}
  return vec4f(light, depth);
}
`
  }
  return `${HEADER}${guideGLSL(view)}
uniform highp sampler2D u_worldLight;
${split ? 'uniform highp sampler2D u_pictureLight;\n' : ''}${GI_GLSL}
${arriveGLSL(split)}
out vec4 fragColor;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float depth = nm_gi_texel(p).a;
  if (depth <= 0.0) {
    fragColor = vec4(0.0);
    return;
  }
  ivec2 size = textureSize(u_worldLight, 0);
  vec2 at = nm_gi_at(p);
  vec3 normal = nm_gi_normal(p);
  vec4 plane = nm_gi_plane(at, depth, normal);
  vec4 sum = vec4(0.0);
  for (int y = -1; y <= 2; y++) {
    for (int x = -1; x <= 2; x++) {
      ivec2 q = p / 2 + ivec2(x, y);
      if (q.x < 0 || q.y < 0 || q.x >= size.x || q.y >= size.y) continue;
      vec4 texel = texelFetch(u_worldLight, q, 0);
      sum += vec4(texel.rgb, 1.0) * nm_gi_match(min(q * 2, nm_gi_size() - 1), texel.a, at, depth, normal, plane);
    }
  }
  vec3 light = sum.rgb / max(sum.a, 1e-30);
  // A narrow thing, or a corner that the smaller picture does not show, gathers for itself.
  if (sum.a < 0.1) light = worldArrive(p, p).rgb;${split ? '\n  light += texelFetch(u_pictureLight, p, 0).rgb;' : ''}
  fragColor = vec4(light, depth);
}
`
}
