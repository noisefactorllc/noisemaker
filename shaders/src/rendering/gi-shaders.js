// shaders/src/rendering/gi-shaders.js
/**
 * Shaders of gi(): the passes that gather and filter bounced light over the
 * guide view, the mean of an emitter's texture, and the parts that the lighting
 * shader gains. light-kernel.js holds the gather and the area lights themselves.
 *
 * The guide is one view of the whole frame, a little wider than it. Positions are
 * relative to its camera. Pixels and uv count from the bottom left. A G-buffer
 * holds its bottom row first on both backends. On WebGPU a fullscreen pass
 * writes its top row first, so WGSL reads the light targets from the other end.
 */

import { EMITTER_GLSL, EMITTER_WGSL, GI_GLSL, GI_WGSL } from './light-kernel.js'
import { SCENE_SURFACE_GLSL, SCENE_SURFACE_WGSL } from './post-shaders.js'
import { GRID_FIELDS_WGSL, GRID_GLSL, TILE, gridWGSL } from './world-shaders.js'

// w holds what does not fit elsewhere: 1 for an orthographic view, near and far.
// Right and up reach from the middle of the guide to its edges.
const VIEW_GLSL = `uniform vec4 u_giForward;
uniform vec4 u_giRight;
uniform vec4 u_giUp;
uniform highp sampler2D u_giLight;
uniform highp sampler2D u_giNormal;

vec3 nm_gi_forward() {
  return u_giForward.xyz;
}
vec3 nm_gi_right() {
  return u_giRight.xyz;
}
vec3 nm_gi_up() {
  return u_giUp.xyz;
}
bool nm_gi_parallel() {
  return u_giForward.w > 0.5;
}
ivec2 nm_gi_size() {
  return textureSize(u_giLight, 0);
}
vec4 nm_gi_texel(ivec2 p) {
  return texelFetch(u_giLight, p, 0);
}
vec3 nm_gi_normal(ivec2 p) {
  return normalize(texelFetch(u_giNormal, p, 0).xyz * 2.0 - 1.0);
}
`

const VIEW_FIELDS_WGSL = `  u_giForward: vec4f,
  u_giRight: vec4f,
  u_giUp: vec4f,
`

const VIEW_VECTORS_WGSL = `
fn nm_gi_forward() -> vec3<f32> {
  return gi.u_giForward.xyz;
}
fn nm_gi_right() -> vec3<f32> {
  return gi.u_giRight.xyz;
}
fn nm_gi_up() -> vec3<f32> {
  return gi.u_giUp.xyz;
}
fn nm_gi_parallel() -> bool {
  return gi.u_giForward.w > 0.5;
}
`

const VIEW_WGSL = `${VIEW_VECTORS_WGSL}fn nm_gi_size() -> vec2<i32> {
  return vec2<i32>(textureDimensions(u_giLight));
}
fn nm_gi_texel(p: vec2<i32>) -> vec4<f32> {
  return textureLoad(u_giLight, vec2<i32>(p.x, nm_gi_size().y - 1 - p.y), 0);
}
fn nm_gi_normal(p: vec2<i32>) -> vec3<f32> {
  return normalize(textureLoad(u_giNormal, p, 0).xyz * 2.0 - 1.0);
}
`

// The views around a pixel of a cube face: how far each reaches at depth 1, 83
// degrees to every side, how far it leans away from the pixel's ray, 72 degrees, and
// to how many sides one leans.
const CUBE_REACH = '8.0'
const CUBE_LEAN = '3.0'
const CUBE_RUNS = 8
// Such a wide view needs more steps than the kernel takes in the view of a camera.
const CUBE_STEPS = 24
const wideKernel = kernel => kernel.replace(/(const (?:int )?NM_GI_STEPS(?:: i32)? = )\d+;/, `$1${CUBE_STEPS};`)

function guidePass(lang, uniform, call) {
  if (lang === 'wgsl') {
    return `struct GiUniforms {
${VIEW_FIELDS_WGSL}  ${uniform}: f32,
}
@group(0) @binding(0) var<uniform> gi: GiUniforms;
@group(0) @binding(1) var u_giLight: texture_2d<f32>;
@group(0) @binding(2) var u_giNormal: texture_2d<f32>;
${VIEW_WGSL}
${GI_WGSL}
@fragment
fn fs_main(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let p = vec2<i32>(i32(position.x), nm_gi_size().y - 1 - i32(position.y));
  return ${call(`gi.${uniform}`, 'i32')};
}
`
  }
  return `#version 300 es
precision highp float;
precision highp int;
${VIEW_GLSL}
uniform float ${uniform};
out vec4 fragColor;
${GI_GLSL}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  fragColor = ${call(uniform, 'int')};
}
`
}

/** Gathers the light that arrives at each guide pixel. Keeps the depth in alpha. */
export function giGatherShader(lang) {
  return guidePass(lang, 'u_giRadius', radius => `nm_gi_gather(p, ${radius})`)
}

/**
 * Gathers the light that arrives at each pixel of a cube face's guide from the
 * surfaces that the guides of all six faces show.
 *
 * The gather reads one flat view. Here each pixel has views of its own, which lean
 * from its ray to eight sides in turn, so that together they reach 155 degrees around
 * it. The gather follows a slice to both of its sides. Only the side that the view
 * leans to counts, so each side of a slice counts in half of the views. A sample is
 * looked up in the guide that holds its direction. Pixels on both sides of an edge of
 * the cube have nearly the same views, so they gather the same light.
 */
export function giCubeGatherShader(lang) {
  if (lang === 'wgsl') {
    return `struct GiUniforms {
${VIEW_FIELDS_WGSL}  u_giRadius: f32,
}
@group(0) @binding(0) var<uniform> gi: GiUniforms;
@group(0) @binding(1) var u_giLight: texture_2d<f32>;
@group(0) @binding(2) var u_giCubeLight: texture_2d<f32>;
@group(0) @binding(3) var u_giCubeNormal: texture_2d<f32>;
const GI_REACH = ${CUBE_REACH};
const GI_LEAN = ${CUBE_LEAN};
var<private> giAhead: vec3f;
var<private> giRight: vec3f;
var<private> giUp: vec3f;
var<private> giPixels: i32;
var<private> giHere: vec2i;
var<private> giSeen: vec2i;
var<private> giSeenNormal: vec3f;

fn nm_gi_forward() -> vec3<f32> { return giAhead; }
fn nm_gi_right() -> vec3<f32> { return giRight * GI_REACH; }
fn nm_gi_up() -> vec3<f32> { return giUp * GI_REACH; }
fn nm_gi_parallel() -> bool { return false; }
fn nm_gi_size() -> vec2<i32> { return vec2<i32>(giPixels); }

// What the guides show where the ray of a pixel leads. The guides lie side by side
// in the order of GiRenderer.turn(), and each has the margin around its face.
fn nm_gi_texel(p: vec2<i32>) -> vec4<f32> {
  if (p.x < giHere.x) { return vec4f(0.0); }
  let size = vec2i(textureDimensions(u_giLight));
  let margin = length(gi.u_giRight.xyz);
  let right = gi.u_giRight.xyz / margin;
  let up = gi.u_giUp.xyz / margin;
  let at = (vec2f(p) * 2.0 + 1.0) / f32(giPixels) - 1.0;
  let ray = giAhead + (giRight * at.x + giUp * at.y) * GI_REACH;
  let way = vec3f(dot(ray, right), dot(ray, up), dot(ray, gi.u_giForward.xyz));
  let far = abs(way);
  let ahead = far.z >= far.x && far.z >= far.y;
  let aside = !ahead && far.x >= far.y;
  var face = 5;
  var place = vec2f(way.x * sign(way.z), way.y) / far.z;
  if (aside) {
    face = select(1, 0, way.x > 0.0);
    place = vec2f(-way.z * sign(way.x), way.y) / far.x;
  } else if (!ahead) {
    face = select(4, 3, way.y > 0.0);
    place = vec2f(way.x, -way.z * sign(way.y)) / far.y;
  } else if (way.z < 0.0) { face = 2; }
  let q = clamp(vec2i((place / margin * 0.5 + 0.5) * vec2f(size)), vec2i(0), size - 1);
  let left = face * size.x + q.x;
  let normal = normalize(textureLoad(u_giCubeNormal, vec2i(left, q.y), 0).xyz * 2.0 - 1.0);
  giSeen = p;
  giSeenNormal = normal;
  let light = textureLoad(u_giCubeLight, vec2i(left, size.y - 1 - q.y), 0);
  if (light.a <= 0.0) { return vec4f(0.0); }
  // The middle of the texel, on the plane at depth 1 before its face.
  let middle = ((vec2f(q) * 2.0 + 1.0) / vec2f(size) - 1.0) * margin;
  var spot = vec3f(middle.x * sign(way.z), middle.y, sign(way.z));
  if (aside) { spot = vec3f(sign(way.x), middle.y, -middle.x * sign(way.x)); }
  else if (!ahead) { spot = vec3f(middle.x, sign(way.y), -middle.y * sign(way.y)); }
  let surface = (right * spot.x + up * spot.y + gi.u_giForward.xyz * spot.z) * light.a;
  // The ray meets that surface beside the middle of the texel.
  let depth = dot(surface, giAhead);
  let meet = dot(surface, normal) / dot(ray, normal);
  return vec4f(light.rgb, select(depth, meet, meet > 0.5 * depth && meet < 2.0 * depth));
}
fn nm_gi_normal(p: vec2<i32>) -> vec3<f32> {
  if (any(p != giSeen)) { _ = nm_gi_texel(p); }
  return giSeenNormal;
}

${wideKernel(GI_WGSL)}
// Turn the view so that its ray through at leads along way, and its right side
// toward a, which is at a right angle to way.
fn giAim(way: vec3f, at: vec2f, a: vec3f) {
  let v = normalize(vec3f(at * GI_REACH, 1.0));
  let e1 = normalize(vec3f(v.z, 0.0, -v.x));
  let e2 = cross(v, e1);
  let b = cross(way, a);
  giRight = a * e1.x + b * e2.x + way * v.x;
  giUp = a * e1.y + b * e2.y + way * v.y;
  giAhead = a * e1.z + b * e2.z + way * v.z;
}
@fragment
fn fs_main(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let size = vec2i(textureDimensions(u_giLight));
  let p = vec2<i32>(i32(position.x), size.y - 1 - i32(position.y));
  let depth = textureLoad(u_giLight, vec2i(position.xy), 0).a;
  if (depth <= 0.0) { return vec4f(0.0); }
  let at = (vec2f(p) * 2.0 + 1.0) / vec2f(size) - 1.0;
  let way = normalize(gi.u_giForward.xyz + gi.u_giRight.xyz * at.x + gi.u_giUp.xyz * at.y);
  giPixels = i32(GI_REACH / length(gi.u_giRight.xyz) * f32(size.x));
  let a = normalize(cross(select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(way.y) > 0.9), way));
  let b = cross(way, a);
  let start = vec2i(i32((0.5 - 0.5 * GI_LEAN / GI_REACH) * f32(giPixels)), giPixels / 2) / 12 * 12;
  var light = vec3f(0.0);
  for (var i = 0; i < ${CUBE_RUNS}; i++) {
    // This keeps the gather's pattern over the guide.
    let q = start + (p + vec2<i32>(i * 5, i * 7)) % 12;
    let turn = (f32(i) + 0.5) * ${(2 * Math.PI / CUBE_RUNS).toFixed(7)};
    giAim(way, (vec2f(q) * 2.0 + 1.0) / f32(giPixels) - 1.0, a * cos(turn) + b * sin(turn));
    giHere = q;
    giSeen = vec2i(-1);
    light += nm_gi_gather(q, gi.u_giRadius).rgb;
  }
  return vec4f(light * ${(2 / CUBE_RUNS).toFixed(4)}, depth);
}
`
  }
  return `#version 300 es
precision highp float;
precision highp int;
uniform vec4 u_giForward;
uniform vec4 u_giRight;
uniform vec4 u_giUp;
uniform float u_giRadius;
uniform highp sampler2D u_giLight;
uniform highp sampler2D u_giCubeLight;
uniform highp sampler2D u_giCubeNormal;
out vec4 fragColor;
const float GI_REACH = ${CUBE_REACH};
const float GI_LEAN = ${CUBE_LEAN};
vec3 giAhead;
vec3 giRight;
vec3 giUp;
int giPixels;
ivec2 giHere;
ivec2 giSeen;
vec3 giSeenNormal;

vec3 nm_gi_forward() { return giAhead; }
vec3 nm_gi_right() { return giRight * GI_REACH; }
vec3 nm_gi_up() { return giUp * GI_REACH; }
bool nm_gi_parallel() { return false; }
ivec2 nm_gi_size() { return ivec2(giPixels); }

// What the guides show where the ray of a pixel leads. The guides lie side by side
// in the order of GiRenderer.turn(), and each has the margin around its face.
vec4 nm_gi_texel(ivec2 p) {
  if (p.x < giHere.x) return vec4(0.0);
  ivec2 size = textureSize(u_giLight, 0);
  float margin = length(u_giRight.xyz);
  vec3 right = u_giRight.xyz / margin;
  vec3 up = u_giUp.xyz / margin;
  vec2 at = (vec2(p) * 2.0 + 1.0) / float(giPixels) - 1.0;
  vec3 ray = giAhead + (giRight * at.x + giUp * at.y) * GI_REACH;
  vec3 way = vec3(dot(ray, right), dot(ray, up), dot(ray, u_giForward.xyz));
  vec3 far = abs(way);
  bool ahead = far.z >= far.x && far.z >= far.y;
  bool aside = !ahead && far.x >= far.y;
  int face = way.z < 0.0 ? 2 : 5;
  vec2 place = vec2(way.x * sign(way.z), way.y) / far.z;
  if (aside) {
    face = way.x > 0.0 ? 0 : 1;
    place = vec2(-way.z * sign(way.x), way.y) / far.x;
  } else if (!ahead) {
    face = way.y > 0.0 ? 3 : 4;
    place = vec2(way.x, -way.z * sign(way.y)) / far.y;
  }
  ivec2 q = clamp(ivec2((place / margin * 0.5 + 0.5) * vec2(size)), ivec2(0), size - 1);
  ivec2 texel = ivec2(face * size.x + q.x, q.y);
  giSeen = p;
  giSeenNormal = normalize(texelFetch(u_giCubeNormal, texel, 0).xyz * 2.0 - 1.0);
  vec4 light = texelFetch(u_giCubeLight, texel, 0);
  if (light.a <= 0.0) return vec4(0.0);
  // The middle of the texel, on the plane at depth 1 before its face.
  vec2 middle = ((vec2(q) * 2.0 + 1.0) / vec2(size) - 1.0) * margin;
  vec3 spot = vec3(middle.x * sign(way.z), middle.y, sign(way.z));
  if (aside) spot = vec3(sign(way.x), middle.y, -middle.x * sign(way.x));
  else if (!ahead) spot = vec3(middle.x, sign(way.y), -middle.y * sign(way.y));
  vec3 surface = (right * spot.x + up * spot.y + u_giForward.xyz * spot.z) * light.a;
  // The ray meets that surface beside the middle of the texel.
  float depth = dot(surface, giAhead);
  float meet = dot(surface, giSeenNormal) / dot(ray, giSeenNormal);
  return vec4(light.rgb, meet > 0.5 * depth && meet < 2.0 * depth ? meet : depth);
}
vec3 nm_gi_normal(ivec2 p) {
  if (p != giSeen) nm_gi_texel(p);
  return giSeenNormal;
}

${wideKernel(GI_GLSL)}
// Turn the view so that its ray through at leads along way, and its right side
// toward a, which is at a right angle to way.
void giAim(vec3 way, vec2 at, vec3 a) {
  vec3 v = normalize(vec3(at * GI_REACH, 1.0));
  vec3 e1 = normalize(vec3(v.z, 0.0, -v.x));
  vec3 e2 = cross(v, e1);
  vec3 b = cross(way, a);
  giRight = a * e1.x + b * e2.x + way * v.x;
  giUp = a * e1.y + b * e2.y + way * v.y;
  giAhead = a * e1.z + b * e2.z + way * v.z;
}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float depth = texelFetch(u_giLight, p, 0).a;
  if (depth <= 0.0) {
    fragColor = vec4(0.0);
    return;
  }
  vec2 size = vec2(textureSize(u_giLight, 0));
  vec2 at = (vec2(p) * 2.0 + 1.0) / size - 1.0;
  vec3 way = normalize(u_giForward.xyz + u_giRight.xyz * at.x + u_giUp.xyz * at.y);
  giPixels = int(GI_REACH / length(u_giRight.xyz) * size.x);
  vec3 a = normalize(cross(abs(way.y) > 0.9 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0), way));
  vec3 b = cross(way, a);
  ivec2 start = ivec2(int((0.5 - 0.5 * GI_LEAN / GI_REACH) * float(giPixels)), giPixels / 2) / 12 * 12;
  vec3 light = vec3(0.0);
  for (int i = 0; i < ${CUBE_RUNS}; i++) {
    // This keeps the gather's pattern over the guide.
    ivec2 q = start + (p + ivec2(i * 5, i * 7)) % 12;
    float turn = (float(i) + 0.5) * ${(2 * Math.PI / CUBE_RUNS).toFixed(7)};
    giAim(way, (vec2(q) * 2.0 + 1.0) / float(giPixels) - 1.0, a * cos(turn) + b * sin(turn));
    giHere = q;
    giSeen = ivec2(-1);
    light += nm_gi_gather(q, u_giRadius).rgb;
  }
  fragColor = vec4(light * ${(2 / CUBE_RUNS).toFixed(4)}, depth);
}
`
}

/** Copies a guide target to its place among six. Its rows keep their order. */
export function giKeepShader(lang) {
  if (lang === 'wgsl') {
    return `struct KeepUniforms {
  u_giLeft: f32,
}
@group(0) @binding(0) var<uniform> params: KeepUniforms;
@group(0) @binding(1) var u_giFrom: texture_2d<f32>;
@fragment
fn fs_main(@builtin(position) position: vec4f) -> @location(0) vec4f {
  return textureLoad(u_giFrom, vec2i(position.xy) - vec2i(i32(params.u_giLeft), 0), 0);
}
`
  }
  return `#version 300 es
precision highp float;
uniform highp sampler2D u_giFrom;
uniform float u_giLeft;
out vec4 fragColor;
void main() {
  fragColor = texelFetch(u_giFrom, ivec2(gl_FragCoord.xy) - ivec2(int(u_giLeft), 0), 0);
}
`
}

const DEPTH_GLSL = `// The depth along the view axis of a stored depth between 0 and 1.
float giDepth(float depth) {
  float near = u_giRight.w;
  float far = u_giUp.w;
  if (u_giForward.w > 0.5) return near + depth * (far - near);
  return 1.0 / ((1.0 - depth) / near + depth / far);
}
`

const DEPTH_WGSL = `// The depth along the view axis of a stored depth between 0 and 1.
fn giDepth(depth: f32) -> f32 {
  let near = gi.u_giRight.w;
  let far = gi.u_giUp.w;
  if (gi.u_giForward.w > 0.5) { return near + depth * (far - near); }
  return 1.0 / ((1.0 - depth) / near + depth / far);
}
`

/** The depth of each pixel of the guide, for light that the guide itself does not send. */
export function giDepthShader(lang) {
  if (lang === 'wgsl') {
    return `struct GiUniforms {
${VIEW_FIELDS_WGSL}}
@group(0) @binding(0) var<uniform> gi: GiUniforms;
@group(0) @binding(1) var u_depth: texture_2d<f32>;
${DEPTH_WGSL}
@fragment
fn fs_main(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let depth = textureLoad(u_depth, vec2i(i32(position.x), i32(textureDimensions(u_depth).y) - 1 - i32(position.y)), 0).r;
  return vec4f(0.0, 0.0, 0.0, select(0.0, giDepth(depth), depth > 0.0));
}
`
  }
  return `#version 300 es
precision highp float;
uniform vec4 u_giForward;
uniform vec4 u_giRight;
uniform vec4 u_giUp;
uniform highp sampler2D u_depth;
out vec4 fragColor;
${DEPTH_GLSL}
void main() {
  float depth = texelFetch(u_depth, ivec2(gl_FragCoord.xy), 0).r;
  fragColor = vec4(0.0, 0.0, 0.0, depth > 0.0 ? giDepth(depth) : 0.0);
}
`
}

/** Averages the gathered light over pixels of the same surface. */
export function giFilterShader(lang) {
  return guidePass(lang, 'u_giSpacing', (spacing, integer) => `nm_gi_filter(p, ${integer}(${spacing}))`)
}

/**
 * The mean colour that an emitter's texture gives its surface, over the mesh's UV
 * range from 0 to 1. It takes the mesh shader's own lookup at one point in each
 * cell of a 32 by 32 grid. The place in the cell comes from an integer hash, so
 * that no regular pattern can fall between the points. A UV scale above 1 repeats
 * the texture. The points then cover the texture once, and each counts as often as
 * the range passes it.
 */
export function giMeanShader(lang) {
  if (lang === 'wgsl') {
    return `struct MeanUniforms {
  u_uvScale: vec2f,
  u_uvOffset: vec2f,
  u_extendedColor: f32,
}
@group(0) @binding(0) var<uniform> params: MeanUniforms;
@group(0) @binding(1) var u_albedoTexture: texture_2d<f32>;
@group(0) @binding(2) var u_sampler: sampler;
${SCENE_SURFACE_WGSL}
// Two numbers of 16 bits for a cell, after Jarzynski and Olano's pcg2d (2020).
fn giScatter(cell: vec2u) -> vec2u {
  var v = cell * 1664525u + 1013904223u;
  v.x += v.y * 1664525u;
  v.y += v.x * 1664525u;
  v ^= v >> vec2u(16u);
  v.x += v.y * 1664525u;
  v.y += v.x * 1664525u;
  v ^= v >> vec2u(16u);
  return v >> vec2u(16u);
}
@fragment
fn fs_main(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let size = abs(params.u_uvScale);
  let low = min(params.u_uvOffset, params.u_uvOffset + params.u_uvScale);
  let repeats = size > vec2f(1.0);
  var sum = vec3f(0.0);
  var total = 0.0;
  for (var i = 0u; i < 1024u; i++) {
    let cell = vec2u(i & 31u, i >> 5u);
    let at = (vec2f(cell) + (vec2f(giScatter(cell)) + 0.5) / 65536.0) / 32.0;
    let uv = select(low + at * size, at, repeats);
    let passes = select(vec2f(1.0), floor(low + size - at) - floor(low - at), repeats);
    let pixel = textureSampleLevel(u_albedoTexture, u_sampler, fract(uv), 0.0);
    let color = select(pixel.rgb, nmSceneLinear(pixel), params.u_extendedColor > 0.5);
    sum += color * passes.x * passes.y;
    total += passes.x * passes.y;
  }
  return vec4f(sum / total, 1.0);
}
`
  }
  return `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D u_albedoTexture;
uniform vec2 u_uvScale;
uniform vec2 u_uvOffset;
uniform float u_extendedColor;
${SCENE_SURFACE_GLSL}
out vec4 fragColor;
// Two numbers of 16 bits for a cell, after Jarzynski and Olano's pcg2d (2020).
uvec2 giScatter(uvec2 cell) {
  highp uvec2 v = cell * 1664525u + 1013904223u;
  v.x += v.y * 1664525u;
  v.y += v.x * 1664525u;
  v ^= v >> 16u;
  v.x += v.y * 1664525u;
  v.y += v.x * 1664525u;
  v ^= v >> 16u;
  return v >> 16u;
}
void main() {
  vec2 size = abs(u_uvScale);
  vec2 low = min(u_uvOffset, u_uvOffset + u_uvScale);
  bvec2 repeats = greaterThan(size, vec2(1.0));
  vec3 sum = vec3(0.0);
  float total = 0.0;
  for (uint i = 0u; i < 1024u; i++) {
    uvec2 cell = uvec2(i & 31u, i >> 5u);
    vec2 at = (vec2(cell) + (vec2(giScatter(cell)) + 0.5) / 65536.0) / 32.0;
    vec2 uv = mix(low + at * size, at, repeats);
    vec2 passes = mix(vec2(1.0), floor(low + size - at) - floor(low - at), repeats);
    vec4 pixel = textureLod(u_albedoTexture, fract(uv), 0.0);
    sum += (u_extendedColor > 0.5 ? nmSceneLinear(pixel) : pixel.rgb) * passes.x * passes.y;
    total += passes.x * passes.y;
  }
  fragColor = vec4(sum / total, 1.0);
}
`
}

/** What a lighting pass is for. See u_giMode. */
export const GI_MODE = Object.freeze({
  /** The mirror and the probe: area lights only. */
  area: 0,
  /** The main view: area lights, and bounced light from the guide. */
  view: 1,
  /** The guide: diffuse light that leaves each surface, with its depth. */
  source: 2
})

/**
 * The parts that the lighting shader gains for gi(). Each string goes to one
 * place in gbuffer.js. Emission below 0 marks a mesh that is an area light.
 */
export const GI_LIGHTING_GLSL = Object.freeze({
  declarations: `precision highp int;
${VIEW_GLSL}
uniform highp sampler2D u_giEmitters;
uniform highp sampler2D u_giMeans;
uniform vec4 u_giFrame;
uniform vec3 u_giOrigin;
uniform float u_giIntensity;
uniform float u_giMode;
uniform int u_giEmitterCount;
${GI_GLSL}
${EMITTER_GLSL}
${DEPTH_GLSL}
// Where the surface at uv of the guide lies, relative to the camera.
vec3 giPosition(vec2 uv, float depth) {
  vec2 at = uv * 2.0 - 1.0;
  vec3 aside = u_giRight.xyz * at.x + u_giUp.xyz * at.y;
  return u_giForward.w > 0.5 ? aside + u_giForward.xyz * depth : (aside + u_giForward.xyz) * depth;
}

vec3 giAreaLight(vec3 point, vec3 normal) {
  vec3 light = vec3(0.0);
  for (int i = 0; i < u_giEmitterCount; i++) {
    vec4 color = texelFetch(u_giEmitters, ivec2(i, 1), 0);
    vec3 radiance = color.rgb;
    if (max(radiance.r, max(radiance.g, radiance.b)) <= 0.0) continue;
    vec4 center = texelFetch(u_giEmitters, ivec2(i, 0), 0);
    float kind = center.w;
    int column = int(kind) / 4 - 1;
    if (column >= 0) {
      kind -= 4.0 * float(column + 1);
      radiance *= texelFetch(u_giMeans, ivec2(column, 0), 0).rgb;
    }
    vec3 a = vec3(color.a);
    vec3 b = a;
    vec3 c = a;
    if (kind > 0.5) {
      a = texelFetch(u_giEmitters, ivec2(i, 2), 0).xyz;
      b = texelFetch(u_giEmitters, ivec2(i, 3), 0).xyz;
      c = texelFetch(u_giEmitters, ivec2(i, 4), 0).xyz;
    }
    light += radiance * nm_emitter_share(point, normal, kind, center.xyz, a, b, c);
  }
  return light;
}
`,
  miss: `
    if (u_giMode > 1.5) {
      fragColor = vec4(0.0);
      return;
    }`,
  emission: `
  bool areaLight = emission < 0.0;
  emission = abs(emission);`,
  diffuse: `
  vec3 Ld = vec3(0.0);`,
  accumulate: `
    Ld += kD * albedo / PI * radiance * NdotL;`,
  light: `
  vec2 giUV = v_texCoord * u_giFrame.xy + u_giFrame.zw;
  float giAxis = giDepth(depth);
  // The stored position has 16-bit components. The depth has 32 bits.
  vec3 giPoint = u_giMode > 0.5 ? giPosition(giUV, giAxis) : worldPos - u_giOrigin;
  vec3 giLight = giAreaLight(giPoint, normal);
  if (u_giMode > 1.5) {
    vec3 leaving = Ld + (ambientLight + giLight) * albedo * ambientKD;
    // Few of the gather's rays meet a small bright surface, so such a glow counts
    // as no more than 1. Meshes that glow brighter are area lights where they can.
    vec3 glow = areaLight ? vec3(0.0) : albedo * emission;
    leaving += glow / max(1.0, max(glow.r, max(glow.g, glow.b)));
    fragColor = vec4(leaving, giAxis);
    return;
  }
  if (u_giMode > 0.5) giLight += nm_gi_upsample(giUV, giAxis, normal);`,
  sum: ' + giLight * albedo * ambientKD * u_giIntensity'
})

export const GI_LIGHTING_WGSL = Object.freeze({
  declarations: `struct GiUniforms {
${VIEW_FIELDS_WGSL}  u_giFrame: vec4f,
  u_giOrigin: vec3f,
  u_giIntensity: f32,
  u_giMode: f32,
  u_giEmitterCount: i32,
}
@group(0) @binding(10) var<uniform> gi: GiUniforms;
@group(0) @binding(11) var u_giLight: texture_2d<f32>;
@group(0) @binding(12) var u_giNormal: texture_2d<f32>;
@group(0) @binding(13) var u_giEmitters: texture_2d<f32>;
@group(0) @binding(14) var u_giMeans: texture_2d<f32>;
${VIEW_WGSL}
${GI_WGSL}
${EMITTER_WGSL}
${DEPTH_WGSL}
// Where the surface at uv of the guide lies, relative to the camera.
fn giPosition(uv: vec2f, depth: f32) -> vec3f {
  let at = uv * 2.0 - 1.0;
  let aside = gi.u_giRight.xyz * at.x + gi.u_giUp.xyz * at.y;
  if (gi.u_giForward.w > 0.5) { return aside + gi.u_giForward.xyz * depth; }
  return (aside + gi.u_giForward.xyz) * depth;
}

fn giAreaLight(point: vec3f, normal: vec3f) -> vec3f {
  var light = vec3f(0.0);
  for (var i = 0; i < gi.u_giEmitterCount; i++) {
    let color = textureLoad(u_giEmitters, vec2i(i, 1), 0);
    var radiance = color.rgb;
    if (max(radiance.r, max(radiance.g, radiance.b)) <= 0.0) { continue; }
    let center = textureLoad(u_giEmitters, vec2i(i, 0), 0);
    var kind = center.w;
    let column = i32(kind) / 4 - 1;
    if (column >= 0) {
      kind -= 4.0 * f32(column + 1);
      radiance *= textureLoad(u_giMeans, vec2i(column, 0), 0).rgb;
    }
    var a = vec3f(color.a);
    var b = a;
    var c = a;
    if (kind > 0.5) {
      a = textureLoad(u_giEmitters, vec2i(i, 2), 0).xyz;
      b = textureLoad(u_giEmitters, vec2i(i, 3), 0).xyz;
      c = textureLoad(u_giEmitters, vec2i(i, 4), 0).xyz;
    }
    light += radiance * nm_emitter_share(point, normal, kind, center.xyz, a, b, c);
  }
  return light;
}
`,
  miss: `
    if (gi.u_giMode > 1.5) { return vec4f(0.0); }`,
  emission: `
  let areaLight = emission < 0.0;
  emission = abs(emission);`,
  diffuse: `
  var Ld = vec3f(0.0);`,
  accumulate: `
    Ld += kD * albedo / PI * radiance * NdotL;`,
  light: `
  let giUV = input.v_texCoord * gi.u_giFrame.xy + gi.u_giFrame.zw;
  let giAxis = giDepth(depth);
  // The stored position has 16-bit components. The depth has 32 bits.
  let giPoint = select(worldPos - gi.u_giOrigin, giPosition(giUV, giAxis), gi.u_giMode > 0.5);
  var giLight = giAreaLight(giPoint, normal);
  if (gi.u_giMode > 1.5) {
    var leaving = Ld + (ambientLight + giLight) * albedo * ambientKD;
    // Few of the gather's rays meet a small bright surface, so such a glow counts
    // as no more than 1. Meshes that glow brighter are area lights where they can.
    let glow = select(albedo * emission, vec3f(0.0), areaLight);
    leaving += glow / max(1.0, max(glow.r, max(glow.g, glow.b)));
    return vec4f(leaving, giAxis);
  }
  if (gi.u_giMode > 0.5) { giLight += nm_gi_upsample(giUV, giAxis, normal); }`,
  sum: ' + giLight * albedo * ambientKD * gi.u_giIntensity'
})

/**
 * What a shader needs of the guide's view: the functions that the kernel reads it with. A WGSL
 * program that reads no texture of the guide takes the vectors only, because WebGPU refuses a
 * texture that is declared and not read.
 */
export function guideView(lang) {
  return lang === 'wgsl'
    ? { fields: VIEW_FIELDS_WGSL, vectors: VIEW_VECTORS_WGSL, functions: VIEW_WGSL }
    : { fields: '', vectors: VIEW_GLSL, functions: VIEW_GLSL }
}

/** The text of a part with one place in it changed. */
function changed(part, from, to) {
  const pieces = part.split(from)
  if (pieces.length !== 2) throw new Error('A part of the lighting shader has changed')
  return pieces[0] + to + pieces[1]
}

/**
 * The lighting of what the rays of the probes met. See world-shaders.js. It writes the light
 * that leaves each hit, as for the guide, with these differences. The place of a hit comes from
 * its probe and the 32-bit way to it, and its normal is stored as it is. And the light leaves
 * along the normal, toward no camera, so it stays the same when only the camera moves. In alpha stands the way to the hit, in
 * cells. The later passes reckon in cells, so a scene of any size has the same numbers.
 */
export const GI_HITS_LIGHTING_GLSL = Object.freeze({
  ...GI_LIGHTING_GLSL,
  declarations: `${GI_LIGHTING_GLSL.declarations}${GRID_GLSL}
vec3 worldHitPlace(float way) {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 tile = p / ${TILE};
  return worldPlace(worldCell(tile.x + int(u_worldMany.w) * tile.y)) + worldWay(p % ${TILE}).xyz * way;
}
`,
  place: 'worldHitPlace(depth)',
  view: 'normal',
  normal: 'normalRoughness.rgb',
  light: changed(changed(GI_LIGHTING_GLSL.light,
    'u_giMode > 0.5 ? giPosition(giUV, giAxis) : worldPos - u_giOrigin', 'worldPos - u_giOrigin'),
  'fragColor = vec4(leaving, giAxis);', 'fragColor = vec4(leaving, min(depth / u_worldFirst.w, 6e4));')
})

export const GI_HITS_LIGHTING_WGSL = Object.freeze({
  ...GI_LIGHTING_WGSL,
  declarations: `${changed(GI_LIGHTING_WGSL.declarations, '  u_giEmitterCount: i32,\n', `  u_giEmitterCount: i32,\n${GRID_FIELDS_WGSL}`)}${gridWGSL('gi')}
fn worldHitPlace(uv: vec2f, way: f32) -> vec3f {
  let p = vec2i(uv * vec2f(textureDimensions(u_depth)));
  let tile = p / ${TILE};
  return worldPlace(worldCell(tile.x + i32(gi.u_worldMany.w) * tile.y)) + worldWay(p % ${TILE}).xyz * way;
}
`,
  place: 'worldHitPlace(gbufferUV, depth)',
  view: 'normal',
  normal: 'normalRoughness.rgb',
  light: changed(changed(GI_LIGHTING_WGSL.light,
    'select(worldPos - gi.u_giOrigin, giPosition(giUV, giAxis), gi.u_giMode > 0.5)', 'worldPos - gi.u_giOrigin'),
  'return vec4f(leaving, giAxis);', 'return vec4f(leaving, min(depth / gi.u_worldFirst.w, 6e4));')
})
