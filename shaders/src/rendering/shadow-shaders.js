// shaders/src/rendering/shadow-shaders.js
/**
 * The shaders of cast shadows: the depth-only stage that draws a map, the parts that
 * the programs of the G-buffer take to work out how much of a light arrives, and the
 * parts that the lighting pass takes to read that.
 *
 * A map holds how far before the end of its range a directional light meets the first
 * surface, as a share of the range. Zero means that the light meets nothing. Beside that
 * it holds the plane of the triangle that the light meets.
 *
 * The G-buffer programs read the maps while they draw a surface. There its place, its
 * facet and its normal are at hand with all their digits. In the lighting pass they would
 * have to come back from rounded targets. So the shadow on a place does not depend on
 * the view that shows it. The second channel of the depth takes the result.
 *
 * To read a map, compare the 4 by 4 texels around a point with the depth that the point's
 * own facet has there. So a flat surface never shadows itself, however low the light is,
 * and neither does a mesh that bulges. Where a mesh is hollow, the next facets rise before
 * that plane, but the point lies before theirs. So a caster shadows a point only when it
 * stands before the plane of the point, and the point lies behind the plane of the caster.
 */

import { SHADOW_MAP_SIZE } from './shadow-fit.js'

/** The steepest slope of a surface in the map, in texels of depth for each texel. */
const STEEPEST = 64
/** The steps of a share. Two shares fill the 24 bits that a 32-bit float holds exactly. */
const SHARE_STEPS = 4095
/** The middle of the 4096 steps that a slope has in a map. Two slopes fill those bits as well. */
const NO_SLOPE = 2048
/** The steps for each whole number of the root of a slope. The root of the steepest one is 8. */
const ROOT_STEPS = 255

/**
 * The fragment stage that draws a mesh into a map. Beside the depth it writes how the depth
 * grows along the two sides of the map, as one whole number. It holds the root of each slope,
 * which has fine steps for a flat facet and coarse ones for a steep one. The programs that read
 * it only have to square that. Zero means no plane.
 */
export function shadowDepthShader(backend) {
  if (backend === 'wgsl') {
    return `struct CasterUniforms {
  // The range of the depth over the side of a texel.
  u_shadowScale: f32,
}
@group(0) @binding(5) var<uniform> caster: CasterUniforms;

@fragment
fn fs_main(@builtin(position) position: vec4f) -> @location(0) vec2f {
  let depth = 1.0 - position.z;
  let slopes = clamp(vec2f(dpdx(depth), dpdy(depth)) * caster.u_shadowScale, vec2f(-${STEEPEST}.0), vec2f(${STEEPEST}.0));
  let steps = floor(sign(slopes) * sqrt(abs(slopes)) * ${ROOT_STEPS}.0 + ${NO_SLOPE}.5);
  return vec2f(depth, steps.x + steps.y * ${SHARE_STEPS + 1}.0);
}
`
  }
  return `#version 300 es
precision highp float;

// The range of the depth over the side of a texel.
uniform float u_shadowScale;

layout(location = 0) out vec2 caster;

void main() {
  float depth = 1.0 - gl_FragCoord.z;
  vec2 slopes = clamp(vec2(dFdx(depth), dFdy(depth)) * u_shadowScale, -${STEEPEST}.0, ${STEEPEST}.0);
  vec2 steps = floor(sign(slopes) * sqrt(abs(slopes)) * ${ROOT_STEPS}.0 + ${NO_SLOPE}.5);
  caster = vec2(depth, steps.x + steps.y * ${SHARE_STEPS + 1}.0);
}
`
}

/** What a vertex stage of the G-buffer takes to find the plane of its triangle. */
export const FACET_VERTEX_GLSL = `out vec3 v_facet;

// A corner of the triangle that this vertex belongs to. Every mesh is a list of triangles.
vec3 facetCorner(int corner) {
  int at = gl_VertexID - gl_VertexID % 3 + corner;
  return texelFetch(u_positions, ivec2(at % u_meshTexWidth, at / u_meshTexWidth), 0).xyz;
}

// The normal of that triangle in the world, of any length, on the side that the eye sees.
// All three corners get the same one.
vec3 facetNormal(mat4 model) {
  vec3 start = facetCorner(0);
  vec3 normal = cross(mat3(model) * (facetCorner(1) - start), mat3(model) * (facetCorner(2) - start));
  vec3 toEye = u_projectionMatrix[3][3] == 1.0 ? vec3(0.0, 0.0, 1.0) : -(u_viewMatrix * (model * vec4(start, 1.0))).xyz;
  return dot(mat3(u_viewMatrix) * normal, toEye) < 0.0 ? -normal : normal;
}
`

export const FACET_VERTEX_WGSL = `
// A corner of the triangle that a vertex belongs to. Every mesh is a list of triangles.
fn facetCorner(vertex: i32, corner: i32) -> vec3f {
  let at = vertex - vertex % 3 + corner;
  return textureLoad(u_positions, vec2i(at % uniforms.u_meshTexWidth, at / uniforms.u_meshTexWidth), 0).xyz;
}

// The normal of that triangle in the world, of any length, on the side that the eye sees.
// All three corners get the same one.
fn facetNormal(model: mat4x4f, vertex: i32) -> vec3f {
  let axes = mat3x3f(model[0].xyz, model[1].xyz, model[2].xyz);
  let start = facetCorner(vertex, 0);
  let normal = cross(axes * (facetCorner(vertex, 1) - start), axes * (facetCorner(vertex, 2) - start));
  let view = uniforms.u_viewMatrix;
  let toEye = select(-(view * (model * vec4f(start, 1.0))).xyz, vec3f(0.0, 0.0, 1.0), uniforms.u_projectionMatrix[3][3] == 1.0);
  return select(normal, -normal, dot(mat3x3f(view[0].xyz, view[1].xyz, view[2].xyz) * normal, toEye) < 0.0);
}
`

/**
 * What a fragment stage of the G-buffer takes to read the maps.
 * shadowShares(place, normal, facet) returns what it writes beside the depth.
 */
export const SHADOW_READING_GLSL = `
// Two maps. The rows take a place to the map, from a point near its middle: two sides
// and depth. Far from the origin that keeps the digits of the place.
// From.w: how far rounding can move a place off its surface.
// Map: 1 for a map in use, the side of a texel, the range of the depth, and what a
// comparison takes for the side of a texel.
uniform vec4 u_shadowSide0;
uniform vec4 u_shadowOver0;
uniform vec4 u_shadowDepth0;
uniform vec4 u_shadowFrom0;
uniform vec4 u_shadowMap0;
uniform vec4 u_shadowSide1;
uniform vec4 u_shadowOver1;
uniform vec4 u_shadowDepth1;
uniform vec4 u_shadowFrom1;
uniform vec4 u_shadowMap1;
uniform highp sampler2D u_shadowTexture0;
uniform highp sampler2D u_shadowTexture1;

// How the depth of a plane grows along the two sides of the map. A plane that stands edge-on
// to the light or is turned away from it has the steepest slope.
vec2 shadowSlopes(vec3 normal) {
  return normal.xy / max(max(-normal.z, length(normal.xy) / ${STEEPEST}.0), 1e-9);
}

// What a comparison with a plane needs. xy: its slopes.
// It allows for the texel's own width, for the grid on which a map is drawn, and for rounding.
// Behind that the light falls to nothing over a short depth, so that rounding does not switch
// a texel on or off. w: 1 / that depth. z: where it ends, times w.
vec4 shadowPlane(vec2 slopes, float texel, float rounding) {
  float slope = texel * length(slopes);
  float off = rounding * sqrt(1.0 + dot(slopes, slopes));
  float allowed = slope + max(0.1875 * texel, 0.125 * texel + off);
  float fall = 0.125 * slope + max(0.125 * texel, 2.0 * off);
  return vec4(slopes, allowed / fall + 1.0, 1.0 / fall);
}

// The light that passes four casters of a row, each at a distance before the depth of the point.
vec4 shadowPassing(vec4 before, vec4 columns, float row, vec4 plane) {
  return clamp(plane.z - (before + columns * plane.x + row * plane.y) * plane.w, 0.0, 1.0);
}

// The slopes of four casters along one side of the map, from their steps.
vec4 casterSlopes(vec4 steps) {
  vec4 root = (steps - ${NO_SLOPE}.0) * ${1 / ROOT_STEPS};
  return root * abs(root);
}

// The light that passes the same casters by their own planes. The point lies before such a
// plane where a mesh is hollow, and the facets of both see each other. The allowance has half
// the slope: it need not cover the facet of the point. An empty texel holds no plane, and
// neither does a volume. Every pixel at the edge of a shadow comes here, so it divides once.
vec4 shadowPassingBehind(vec4 before, vec4 columns, float row, vec4 planes, float texel, float rounding) {
  vec4 over = floor(planes * ${1 / (SHARE_STEPS + 1)});
  vec4 across = casterSlopes(planes - over * ${SHARE_STEPS + 1}.0);
  vec4 along = casterSlopes(over);
  vec4 square = across * across + along * along;
  vec4 slope = sqrt(square);
  vec4 off = rounding * sqrt(1.0 + square);
  vec4 allowed = 0.5 * texel * slope + max(vec4(0.1875 * texel), 0.125 * texel + off);
  vec4 fall = 0.125 * texel * slope + max(vec4(0.125 * texel), 2.0 * off);
  return step(0.5, planes) * clamp(1.0 + (allowed - before + columns * across + row * along) / fall, 0.0, 1.0);
}

// The share of a light that arrives at a place. normal: for shading. facet: of the surface
// itself, on the side that the eye sees. Both have the length 1.
float shadowShare(highp sampler2D first, vec4 side, vec4 over, vec4 through, vec4 from, vec4 map, vec3 place, vec3 worldNormal, vec3 worldFacet) {
  if (map.x < 0.5) return 1.0;
  mat3 toMap = transpose(mat3(side.xyz, over.xyz, through.xyz));
  vec3 normal = toMap * worldNormal;
  // Nothing arrives on a surface that faces away. The lighting pass has a rounded normal,
  // which can still see a trace of the light there.
  if (normal.z >= 0.0) return 0.0;

  // A facet that is turned away from the light lies in the shadow of its own mesh. Where
  // the lit side of a round mesh ends, the shading normals still give it a little light. It
  // keeps that up to a tenth of full sunlight, so that a fine mesh looks round. The far side
  // of a wall, whose normal points the other way, keeps nothing.
  vec3 facet = toMap * worldFacet;
  float facing = clamp(-${STEEPEST}.0 * facet.z, 0.0, 1.0);
  float terminator = dot(worldNormal, worldFacet) > 0.0 ? clamp(2.0 - 10.0 * max(-normal.z, facet.z), 0.0, 1.0) : 0.0;
  float kept = mix(terminator, 1.0, facing);
  if (kept <= 0.0) return 0.0;

  float texel = map.y;
  vec3 at = toMap * (place - from.xyz) + vec3(side.w, over.w, through.w);
  // No other mesh shadows what the square leaves out.
  if (max(abs(at.x), abs(at.y)) >= ${SHADOW_MAP_SIZE / 2 - 3}.0 * texel) return kept;

  vec2 own = shadowSlopes(facet);
  vec4 facetPlane = shadowPlane(own, map.w, from.w);
  // While its facet stands almost edge-on to the light, the plane of the shading normal takes over.
  bool edgeOn = facing < 1.0;
  vec4 smoothPlane = edgeOn ? shadowPlane(mix(shadowSlopes(normal), own, facing), map.w, from.w) : facetPlane;
  vec2 texels = at.xy / texel + ${SHADOW_MAP_SIZE / 2 - 0.5};
  vec2 part = fract(texels);
  ivec2 corner = ivec2(floor(texels)) - 1;
  // The way from the point to the middle of each texel, and the weight of each.
  vec4 columns = (vec4(-1.0, 0.0, 1.0, 2.0) - part.x) * texel;
  vec4 rows = (vec4(-1.0, 0.0, 1.0, 2.0) - part.y) * texel;
  vec4 across = vec4(1.0 - part.x, 1.0, 1.0, part.x);
  vec4 along = vec4(1.0 - part.y, 1.0, 1.0, part.y);
  // The light by the plane of the point. Where all of it arrives, nothing is left to ask.
  vec4 before[4];
  vec4 planes[4];
  vec4 light[4];
  float alone = 0.0;
  for (int j = 0; j < 4; j++) {
    vec2 a = texelFetch(first, corner + ivec2(0, j), 0).rg;
    vec2 b = texelFetch(first, corner + ivec2(1, j), 0).rg;
    vec2 c = texelFetch(first, corner + ivec2(2, j), 0).rg;
    vec2 d = texelFetch(first, corner + ivec2(3, j), 0).rg;
    before[j] = at.z + vec4(a.r, b.r, c.r, d.r) * map.z;
    planes[j] = vec4(a.g, b.g, c.g, d.g);
    light[j] = shadowPassing(before[j], columns, rows[j], facetPlane);
    if (edgeOn) {
      vec4 shading = shadowPassing(before[j], columns, rows[j], smoothPlane);
      light[j] = mix(shading, max(shading, light[j]), facing);
    }
    alone += dot(light[j], across) * along[j];
  }
  if (alone > 8.999) return kept;

  // The planes of the casters. They count as far as light passes at the place itself, between
  // the middle four texels. Below a plate that carries a wall none does. In a groove that is
  // narrower than a texel they alone let light pass, so no light by the plane of the point does
  // not end this.
  for (int j = 1; j < 3; j++) light[j] = max(light[j], facing * shadowPassingBehind(before[j], columns, rows[j], planes[j], map.w, from.w));
  float here = mix(mix(light[1].y, light[1].z, part.x), mix(light[2].y, light[2].z, part.x), part.y);
  if (here <= 0.0) return kept * alone / 9.0;
  for (int j = 0; j < 4; j += 3) light[j] = max(light[j], facing * shadowPassingBehind(before[j], columns, rows[j], planes[j], map.w, from.w));
  float both = dot(light[0] * along.x + light[1] + light[2] + light[3] * along.w, across);
  return kept * mix(alone, both, here) / 9.0;
}

// The shares of both lights as one whole number below 2^24.
float shadowShares(vec3 place, vec3 normal, vec3 facet) {
  vec2 share = vec2(
    shadowShare(u_shadowTexture0, u_shadowSide0, u_shadowOver0, u_shadowDepth0, u_shadowFrom0, u_shadowMap0, place, normal, facet),
    shadowShare(u_shadowTexture1, u_shadowSide1, u_shadowOver1, u_shadowDepth1, u_shadowFrom1, u_shadowMap1, place, normal, facet));
  share = floor(share * ${SHARE_STEPS}.0 + 0.5);
  return share.x + share.y * ${SHARE_STEPS + 1}.0;
}
`

/** @param {number} binding - The first of three free binding numbers of the program */
export function shadowReadingWGSL(binding) {
  if (!Number.isInteger(binding) || binding < 0 || binding + 2 > 0xffffffff) {
    throw new RangeError('Expected a range of three uint32 shadow bindings')
  }
  return `
struct ShadowUniforms {
  // Two maps. The rows take a place to the map, from a point near its middle: two sides
  // and depth. Far from the origin that keeps the digits of the place.
  // From.w: how far rounding can move a place off its surface.
  // Map: 1 for a map in use, the side of a texel, the range of the depth, and what a
  // comparison takes for the side of a texel.
  u_shadowSide0: vec4f,
  u_shadowOver0: vec4f,
  u_shadowDepth0: vec4f,
  u_shadowFrom0: vec4f,
  u_shadowMap0: vec4f,
  u_shadowSide1: vec4f,
  u_shadowOver1: vec4f,
  u_shadowDepth1: vec4f,
  u_shadowFrom1: vec4f,
  u_shadowMap1: vec4f,
}
@group(0) @binding(${binding}) var<uniform> shadow: ShadowUniforms;
@group(0) @binding(${binding + 1}) var u_shadowTexture0: texture_2d<f32>;
@group(0) @binding(${binding + 2}) var u_shadowTexture1: texture_2d<f32>;

// How the depth of a plane grows along the two sides of the map. A plane that stands edge-on
// to the light or is turned away from it has the steepest slope.
fn shadowSlopes(normal: vec3f) -> vec2f {
  return normal.xy / max(max(-normal.z, length(normal.xy) / ${STEEPEST}.0), 1e-9);
}

// What a comparison with a plane needs. xy: its slopes.
// It allows for the texel's own width, for the grid on which a map is drawn, and for rounding.
// Behind that the light falls to nothing over a short depth, so that rounding does not switch
// a texel on or off. w: 1 / that depth. z: where it ends, times w.
fn shadowPlane(slopes: vec2f, texel: f32, rounding: f32) -> vec4f {
  let slope = texel * length(slopes);
  let off = rounding * sqrt(1.0 + dot(slopes, slopes));
  let allowed = slope + max(0.1875 * texel, 0.125 * texel + off);
  let fall = 0.125 * slope + max(0.125 * texel, 2.0 * off);
  return vec4f(slopes, allowed / fall + 1.0, 1.0 / fall);
}

// The light that passes four casters of a row, each at a distance before the depth of the point.
fn shadowPassing(before: vec4f, columns: vec4f, row: f32, plane: vec4f) -> vec4f {
  return saturate(plane.z - (before + columns * plane.x + row * plane.y) * plane.w);
}

// The slopes of four casters along one side of the map, from their steps.
fn casterSlopes(steps: vec4f) -> vec4f {
  let root = (steps - ${NO_SLOPE}.0) * ${1 / ROOT_STEPS};
  return root * abs(root);
}

// The light that passes the same casters by their own planes. The point lies before such a
// plane where a mesh is hollow, and the facets of both see each other. The allowance has half
// the slope: it need not cover the facet of the point. An empty texel holds no plane, and
// neither does a volume. Every pixel at the edge of a shadow comes here, so it divides once.
fn shadowPassingBehind(before: vec4f, columns: vec4f, row: f32, planes: vec4f, texel: f32, rounding: f32) -> vec4f {
  let over = floor(planes * ${1 / (SHARE_STEPS + 1)});
  let across = casterSlopes(planes - over * ${SHARE_STEPS + 1}.0);
  let along = casterSlopes(over);
  let square = across * across + along * along;
  let slope = sqrt(square);
  let off = rounding * sqrt(1.0 + square);
  let allowed = 0.5 * texel * slope + max(vec4f(0.1875 * texel), 0.125 * texel + off);
  let fall = 0.125 * texel * slope + max(vec4f(0.125 * texel), 2.0 * off);
  return step(vec4f(0.5), planes) * saturate(1.0 + (allowed - before + columns * across + row * along) / fall);
}

// The share of a light that arrives at a place. normal: for shading. facet: of the surface
// itself, on the side that the eye sees. Both have the length 1.
fn shadowShare(first: texture_2d<f32>, side: vec4f, over: vec4f, through: vec4f, origin: vec4f, map: vec4f, place: vec3f, worldNormal: vec3f, worldFacet: vec3f) -> f32 {
  if (map.x < 0.5) { return 1.0; }
  let toMap = transpose(mat3x3f(side.xyz, over.xyz, through.xyz));
  let normal = toMap * worldNormal;
  // Nothing arrives on a surface that faces away. The lighting pass has a rounded normal,
  // which can still see a trace of the light there.
  if (normal.z >= 0.0) { return 0.0; }

  // A facet that is turned away from the light lies in the shadow of its own mesh. Where
  // the lit side of a round mesh ends, the shading normals still give it a little light. It
  // keeps that up to a tenth of full sunlight, so that a fine mesh looks round. The far side
  // of a wall, whose normal points the other way, keeps nothing.
  let facet = toMap * worldFacet;
  let facing = clamp(-${STEEPEST}.0 * facet.z, 0.0, 1.0);
  let terminator = select(0.0, clamp(2.0 - 10.0 * max(-normal.z, facet.z), 0.0, 1.0), dot(worldNormal, worldFacet) > 0.0);
  let kept = mix(terminator, 1.0, facing);
  if (kept <= 0.0) { return 0.0; }

  let texel = map.y;
  let at = toMap * (place - origin.xyz) + vec3f(side.w, over.w, through.w);
  // No other mesh shadows what the square leaves out.
  if (max(abs(at.x), abs(at.y)) >= ${SHADOW_MAP_SIZE / 2 - 3}.0 * texel) { return kept; }

  let own = shadowSlopes(facet);
  let facetPlane = shadowPlane(own, map.w, origin.w);
  // While its facet stands almost edge-on to the light, the plane of the shading normal takes over.
  let edgeOn = facing < 1.0;
  var smoothPlane = facetPlane;
  if (edgeOn) { smoothPlane = shadowPlane(mix(shadowSlopes(normal), own, facing), map.w, origin.w); }
  let texels = at.xy / texel + ${SHADOW_MAP_SIZE / 2 - 0.5};
  let part = fract(texels);
  let corner = vec2i(floor(texels)) - 1;
  // The way from the point to the middle of each texel, and the weight of each.
  let columns = (vec4f(-1.0, 0.0, 1.0, 2.0) - part.x) * texel;
  let rows = (vec4f(-1.0, 0.0, 1.0, 2.0) - part.y) * texel;
  let across = vec4f(1.0 - part.x, 1.0, 1.0, part.x);
  let along = vec4f(1.0 - part.y, 1.0, 1.0, part.y);
  // The light by the plane of the point. Where all of it arrives, nothing is left to ask.
  var before: array<vec4f, 4>;
  var planes: array<vec4f, 4>;
  var light: array<vec4f, 4>;
  var alone = 0.0;
  for (var j = 0; j < 4; j++) {
    let a = textureLoad(first, corner + vec2i(0, j), 0).rg;
    let b = textureLoad(first, corner + vec2i(1, j), 0).rg;
    let c = textureLoad(first, corner + vec2i(2, j), 0).rg;
    let d = textureLoad(first, corner + vec2i(3, j), 0).rg;
    before[j] = at.z + vec4f(a.r, b.r, c.r, d.r) * map.z;
    planes[j] = vec4f(a.g, b.g, c.g, d.g);
    light[j] = shadowPassing(before[j], columns, rows[j], facetPlane);
    if (edgeOn) {
      let shading = shadowPassing(before[j], columns, rows[j], smoothPlane);
      light[j] = mix(shading, max(shading, light[j]), facing);
    }
    alone += dot(light[j], across) * along[j];
  }
  if (alone > 8.999) { return kept; }

  // The planes of the casters. They count as far as light passes at the place itself, between
  // the middle four texels. Below a plate that carries a wall none does. In a groove that is
  // narrower than a texel they alone let light pass, so no light by the plane of the point does
  // not end this.
  for (var j = 1; j < 3; j++) { light[j] = max(light[j], facing * shadowPassingBehind(before[j], columns, rows[j], planes[j], map.w, origin.w)); }
  let here = mix(mix(light[1].y, light[1].z, part.x), mix(light[2].y, light[2].z, part.x), part.y);
  if (here <= 0.0) { return kept * alone / 9.0; }
  for (var j = 0; j < 4; j += 3) { light[j] = max(light[j], facing * shadowPassingBehind(before[j], columns, rows[j], planes[j], map.w, origin.w)); }
  let both = dot(light[0] * along.x + light[1] + light[2] + light[3] * along.w, across);
  return kept * mix(alone, both, here) / 9.0;
}

// The shares of both lights as one whole number below 2^24.
fn shadowShares(place: vec3f, normal: vec3f, facet: vec3f) -> f32 {
  let share = floor(vec2f(
    shadowShare(u_shadowTexture0, shadow.u_shadowSide0, shadow.u_shadowOver0, shadow.u_shadowDepth0, shadow.u_shadowFrom0, shadow.u_shadowMap0, place, normal, facet),
    shadowShare(u_shadowTexture1, shadow.u_shadowSide1, shadow.u_shadowOver1, shadow.u_shadowDepth1, shadow.u_shadowFrom1, shadow.u_shadowMap1, place, normal, facet)
  ) * ${SHARE_STEPS}.0 + 0.5);
  return share.x + share.y * ${SHARE_STEPS + 1}.0;
}
`
}

/** The lighting shader without shadows. */
export const NO_SHADOW_PARTS = Object.freeze({ precision: '', declarations: '', shares: '', share: '' })

/** What the lighting shader takes to read the shares from the depth. */
export const SHADOW_LIGHTING_GLSL = Object.freeze({
  // The number beside the depth needs all 32 bits. GLSL reads a sampler with fewer.
  precision: '\nprecision highp sampler2D;',
  declarations: `
// The lights whose shares the second channel of the depth holds, or -1.
uniform vec2 u_shadowLights;
`,
  shares: `
  float shadowCode = texelFetch(u_depth, ivec2(v_texCoord * vec2(textureSize(u_depth, 0))), 0).g;
  float shadowSecond = floor(shadowCode / ${SHARE_STEPS + 1}.0);
  vec2 shadowShare = vec2(shadowCode - shadowSecond * ${SHARE_STEPS + 1}.0, shadowSecond) / ${SHARE_STEPS}.0;`,
  share: ' * (float(i) == u_shadowLights.x ? shadowShare.x : float(i) == u_shadowLights.y ? shadowShare.y : 1.0)'
})

export const SHADOW_LIGHTING_WGSL = Object.freeze({
  precision: '',
  declarations: `
struct ShadowLights {
  // The lights whose shares the second channel of the depth holds, or -1.
  u_shadowLights: vec2f,
}
@group(0) @binding(15) var<uniform> shadowed: ShadowLights;
`,
  shares: `
  let shadowCode = textureLoad(u_depth, vec2i(gbufferUV * vec2f(textureDimensions(u_depth))), 0).g;
  let shadowSecond = floor(shadowCode / ${SHARE_STEPS + 1}.0);
  let shadowShare = vec2f(shadowCode - shadowSecond * ${SHARE_STEPS + 1}.0, shadowSecond) / ${SHARE_STEPS}.0;`,
  share: ' * select(select(1.0, shadowShare.y, f32(i) == shadowed.u_shadowLights.y), shadowShare.x, f32(i) == shadowed.u_shadowLights.x)'
})
