// Post-processing and utility shader generators for the scene renderer.
// All shaders use the default fullscreen vertex shader (receives v_texCoord).

import { CURVES_GLSL, CURVES_WGSL, DECODE_EDGE, GAMMA, LINEAR_SLOPE, OFFSET, SCALE } from '../runtime/display-p3-conversion.js'

// Surface RGB is premultiplied extended sRGB. Lighting needs the linear
// contribution, with the transfer curve applied to straight color only.
// For extreme peaks combine coverage with the power in log space before
// exponentiating. Limit the exponent to the float32 range.
export const SCENE_SURFACE_GLSL = `${CURVES_GLSL}
vec3 nmSceneLinear(vec4 pixel) {
  float coverage = pixel.a > 0.0 ? pixel.a : 1.0;
  float peak = max(max(abs(pixel.r), abs(pixel.g)), abs(pixel.b));
  if (peak > 1.0e14 * coverage) {
    vec3 m = abs(pixel.rgb);
    vec3 base = (m + ${OFFSET} * coverage) / ${SCALE};
    vec3 exponent = ${GAMMA} * log2(max(base, vec3(1.17549435e-38))) + (1.0 - ${GAMMA}) * log2(coverage);
    vec3 hi = sign(pixel.rgb) * exp2(min(exponent, vec3(127.99999)));
    return mix(hi, pixel.rgb / ${LINEAR_SLOPE}, lessThanEqual(m, vec3(${DECODE_EDGE} * coverage)));
  }
  return nmDecodeSrgb(pixel.rgb / coverage) * coverage;
}
`

export const SCENE_SURFACE_WGSL = `${CURVES_WGSL}
fn nmSceneLinear(pixel: vec4f) -> vec3f {
  let coverage = select(1.0, pixel.a, pixel.a > 0.0);
  let peak = max(max(abs(pixel.r), abs(pixel.g)), abs(pixel.b));
  if (peak > 1.0e14 * coverage) {
    let m = abs(pixel.rgb);
    let base = (m + vec3f(${OFFSET} * coverage)) / ${SCALE};
    let exponent = ${GAMMA} * log2(max(base, vec3f(1.17549435e-38))) + vec3f((1.0 - ${GAMMA}) * log2(coverage));
    let hi = sign(pixel.rgb) * exp2(min(exponent, vec3f(127.99999)));
    return select(hi, pixel.rgb / ${LINEAR_SLOPE}, m <= vec3f(${DECODE_EDGE} * coverage));
  }
  return nmDecodeSrgb(pixel.rgb / coverage) * coverage;
}
`

// The environment copy preserves physical rows on both backends. Decode
// once here so every mip and every diffuse/specular tap uses linear light.
function environmentShader(backend) {
  if (backend === 'wgsl') return `@group(0) @binding(0) var u_texture: texture_2d<f32>;
${SCENE_SURFACE_WGSL}
@fragment
fn fs_main(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let pixel = textureLoad(u_texture, vec2i(position.xy), 0);
  return vec4f(nmSceneLinear(pixel), pixel.a);
}
`
  return `#version 300 es
precision highp float;
uniform highp sampler2D u_texture;
out vec4 fragColor;
${SCENE_SURFACE_GLSL}
void main() {
  vec4 pixel = texelFetch(u_texture, ivec2(gl_FragCoord.xy), 0);
  fragColor = vec4(nmSceneLinear(pixel), pixel.a);
}
`
}

export function presentShader(backend, options = {}) {
  const linearize = Boolean(options && typeof options === 'object' && !Array.isArray(options) && !ArrayBuffer.isView(options) && Object.hasOwn(options, 'linearize') && options.linearize)
  if (linearize) return environmentShader(backend)
  if (backend === 'wgsl') return presentShaderWGSL()
  return `#version 300 es
precision highp float;
in vec2 v_texCoord;
uniform sampler2D u_texture;
out vec4 fragColor;
void main() {
  fragColor = texture(u_texture, v_texCoord);
}
`
}

function presentShaderWGSL() {
  return `@group(0) @binding(0) var u_texture: texture_2d<f32>;
@group(0) @binding(1) var u_sampler: sampler;

struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) v_texCoord: vec2f,
}

@fragment
fn fs_main(input: VertexOutput) -> @location(0) vec4f {
  return textureSample(u_texture, u_sampler, input.v_texCoord);
}
`
}

export function tonemapPresentShader(backend) {
  if (backend === 'wgsl') return tonemapPresentShaderWGSL()
  return `#version 300 es
precision highp float;
in vec2 v_texCoord;
uniform highp sampler2D u_texture;
uniform float u_exposure;
uniform vec4 u_sceneWindow;
uniform float u_extendedColor;
${CURVES_GLSL}
out vec4 fragColor;
void main() {
  vec3 hdr = texture(u_texture, u_sceneWindow.xy + v_texCoord * u_sceneWindow.zw).rgb * u_exposure;
  if (u_extendedColor > 0.5) {
    fragColor = vec4(nmEncodeSrgb(hdr), 1.0);
    return;
  }
  // Reinhard tone mapping
  vec3 clamped = max(hdr, vec3(0.0));
  vec3 mapped = clamped / (clamped + 1.0);
  // Gamma correction (linear -> sRGB)
  mapped = pow(mapped, vec3(1.0 / 2.2));
  fragColor = vec4(mapped, 1.0);
}
`
}

function tonemapPresentShaderWGSL() {
  return `struct TonemapUniforms {
  u_exposure: f32,
  u_extendedColor: f32,
  u_sceneWindow: vec4f,
}
${CURVES_WGSL}

@group(0) @binding(0) var u_texture: texture_2d<f32>;
@group(0) @binding(1) var u_sampler: sampler;
@group(0) @binding(2) var<uniform> params: TonemapUniforms;

struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) v_texCoord: vec2f,
}

@fragment
fn fs_main(input: VertexOutput) -> @location(0) vec4f {
  let uv = params.u_sceneWindow.xy + input.v_texCoord * params.u_sceneWindow.zw;
  let hdr = textureSample(u_texture, u_sampler, uv).rgb * params.u_exposure;
  if (params.u_extendedColor > 0.5) {
    return vec4f(nmEncodeSrgb(hdr), 1.0);
  }
  // Reinhard tone mapping
  let clamped = max(hdr, vec3f(0.0));
  let mapped = clamped / (clamped + 1.0);
  // Gamma correction (linear -> sRGB)
  let corrected = pow(mapped, vec3f(1.0 / 2.2));
  return vec4f(corrected, 1.0);
}
`
}
