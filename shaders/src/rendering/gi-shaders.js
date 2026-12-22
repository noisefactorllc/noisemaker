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

const VIEW_WGSL = `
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
fn nm_gi_size() -> vec2<i32> {
  return vec2<i32>(textureDimensions(u_giLight));
}
fn nm_gi_texel(p: vec2<i32>) -> vec4<f32> {
  return textureLoad(u_giLight, vec2<i32>(p.x, nm_gi_size().y - 1 - p.y), 0);
}
fn nm_gi_normal(p: vec2<i32>) -> vec3<f32> {
  return normalize(textureLoad(u_giNormal, p, 0).xyz * 2.0 - 1.0);
}
`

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
// The depth along the view axis of a stored depth between 0 and 1.
float giDepth(float depth) {
  float near = u_giRight.w;
  float far = u_giUp.w;
  if (u_giForward.w > 0.5) return near + depth * (far - near);
  return 1.0 / ((1.0 - depth) / near + depth / far);
}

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
    if (kind > 3.5) {
      kind -= 4.0;
      radiance *= texelFetch(u_giMeans, ivec2(i, 0), 0).rgb;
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
// The depth along the view axis of a stored depth between 0 and 1.
fn giDepth(depth: f32) -> f32 {
  let near = gi.u_giRight.w;
  let far = gi.u_giUp.w;
  if (gi.u_giForward.w > 0.5) { return near + depth * (far - near); }
  return 1.0 / ((1.0 - depth) / near + depth / far);
}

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
    if (kind > 3.5) {
      kind -= 4.0;
      radiance *= textureLoad(u_giMeans, vec2i(i, 0), 0).rgb;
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
