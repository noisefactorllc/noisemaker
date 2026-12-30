// Forward draws use the same transforms, vertex textures and instance records
// as the opaque pass. These vertex sources are independent of target size.
import { GBufferConfig } from './gbuffer.js'
import { ownOption } from '../scene/node.js'
import { SCENE_SURFACE_GLSL, SCENE_SURFACE_WGSL } from './post-shaders.js'

const geometry = new GBufferConfig(1, 1)
const over = Object.freeze(['ONE', 'ONE_MINUS_SRC_ALPHA'])
const add = Object.freeze(['ONE', 'ONE'])
// Interpolation at an integer UV can land just below the seam. Wrap the
// last float32 epsilon to zero so both backends sample the first texel.
const WRAP_EDGE = 1 - 2 ** -23

export function forwardBlendState(blendMode) {
  if (blendMode === 'alpha') return over
  if (blendMode === 'add') return add
  throw new RangeError('Expected forward blend mode "alpha" or "add"')
}

const FOG_SCALAR_UNIFORMS = Object.freeze([
  'u_fogMode', 'u_fogDistanceMode', 'u_fogNear', 'u_fogFar', 'u_fogDensity'
])

function formatGlslUniforms(fields) {
  let out = ''
  for (let i = 0; i < fields.length; i++) {
    if (i > 0) out += '\n'
    const field = fields[i]
    out += `uniform ${field[1]} ${field[0]};`
  }
  return out
}

function formatWgslFields(fields) {
  let out = ''
  for (let i = 0; i < fields.length; i++) {
    if (i > 0) out += '\n'
    const field = fields[i]
    out += `  ${field[0]}: ${field[2]},`
  }
  return out
}

// Keep the per-binding WebGPU material and WebGL uniforms in lockstep.
function materialFields(instanced, hasSurface, hasFog) {
  const fields = []
  const appendField = field => {
    Object.defineProperty(fields, fields.length, {
      __proto__: null,
      value: field, writable: true, enumerable: true, configurable: true
    })
  }
  if (hasFog) appendField(['u_viewMatrix', 'mat4', 'mat4x4f'])
  if (!instanced) appendField(['u_baseColor', 'vec4', 'vec4f'])
  if (hasSurface && !instanced) {
    appendField(['u_uvScale', 'vec2', 'vec2f'])
    appendField(['u_uvOffset', 'vec2', 'vec2f'])
  }
  if (hasFog) {
    appendField(['u_fogColor', 'vec3', 'vec3f'])
    for (let i = 0; i < FOG_SCALAR_UNIFORMS.length; i++) {
      appendField([FOG_SCALAR_UNIFORMS[i], 'float', 'f32'])
    }
  }
  if (hasSurface) appendField(['u_extendedColor', 'float', 'f32'])
  appendField(['u_opacity', 'float', 'f32'])
  return fields
}

// Match deferred lighting in view space. Fog affects linear color before
// premultiplication, so transparent fragments do not add an opaque veil.
function fogSource(wgsl) {
  const u = wgsl ? 'material.' : ''
  const local = wgsl ? 'let' : 'float'
  return `
  if (${u}u_fogMode > 0.5) {
    ${wgsl ? 'let' : 'vec3'} viewPos = (${u}u_viewMatrix * ${wgsl ? 'vec4f(input.' : 'vec4('}v_worldPos, 1.0)).xyz;
    ${wgsl ? 'var' : 'float'} fogDist = length(viewPos);
    if (${u}u_fogDistanceMode >= 1.5) {
      fogDist = abs(viewPos.z);
    } else if (${u}u_fogDistanceMode >= 0.5) {
      fogDist = max(-viewPos.z, 0.0);
    }
    ${wgsl ? 'var' : 'float'} fogWeight = 0.0;
    if (${u}u_fogMode < 1.5) {
      ${local} span = ${u}u_fogFar - ${u}u_fogNear;
      if (span > 0.0) {
        fogWeight = clamp((fogDist - ${u}u_fogNear) / span, 0.0, 1.0);
      }
    } else {
      ${local} f = max(${u}u_fogDensity, 0.0) * fogDist;
      if (${u}u_fogMode < 2.5) {
        fogWeight = clamp(1.0 - exp(-f), 0.0, 1.0);
      } else {
        fogWeight = clamp(1.0 - exp(-(f * f)), 0.0, 1.0);
      }
    }
    rgb = mix(rgb, ${u}u_fogColor, fogWeight);
  }`
}

function fragmentGLSL(fields, instanced, hasSurface, hasFog, alpha) {
  return `#version 300 es
precision highp float;

${formatGlslUniforms(fields)}
uniform highp sampler2D u_depth;
${hasSurface ? `uniform highp sampler2D u_albedoTexture;
${SCENE_SURFACE_GLSL}` : ''}
in vec3 v_worldPos;
in vec2 v_texCoord;
${instanced ? `flat in vec4 v_colorEmission;
flat in vec4 v_uvTransform;` : ''}
layout(location = 0) out vec4 outColor;

void main() {
  float opaqueDepth = texelFetch(u_depth, ivec2(gl_FragCoord.xy), 0).r;
  if (opaqueDepth > 0.0 && opaqueDepth <= gl_FragCoord.z) { discard; }

  vec3 rgb = ${instanced ? 'v_colorEmission' : 'u_baseColor'}.rgb;${hasSurface ? `
  vec2 wrapped = fract(v_texCoord * ${instanced ? 'v_uvTransform.xy + v_uvTransform.zw' : 'u_uvScale + u_uvOffset'});
  vec2 uv = mix(wrapped, vec2(0.0), greaterThanEqual(wrapped, vec2(${WRAP_EDGE})));
  vec4 pixel = textureLod(u_albedoTexture, uv, 0.0);
  rgb *= u_extendedColor > 0.5 ? nmSceneLinear(pixel) : pixel.rgb;` : ''}${hasFog ? fogSource(false) : ''}
  float opacity = clamp(u_opacity, 0.0, 1.0);
  outColor = vec4(rgb * opacity, ${alpha});
}
`
}

function fragmentWGSL(fields, instanced, hasSurface, hasFog, alpha) {
  // The instance texture follows the ordinary geometry bindings. Use an
  // explicit mip level for surface reads after the non-uniform discard.
  const binding = instanced ? 5 : 4
  return `struct ForwardMaterial {
${formatWgslFields(fields)}
}

@group(0) @binding(${binding}) var<uniform> material: ForwardMaterial;
@group(0) @binding(${binding + 1}) var u_depth: texture_2d<f32>;
${hasSurface ? `@group(0) @binding(${binding + 2}) var u_albedoTexture: texture_2d<f32>;
@group(0) @binding(${binding + 3}) var u_sampler: sampler;
${SCENE_SURFACE_WGSL}` : ''}
struct FragmentInput {
  @location(0) v_worldPos: vec3f,
  @location(1) v_worldNormal: vec3f,
  @location(2) v_texCoord: vec2f,${instanced ? `
  @location(3) @interpolate(flat) v_colorEmission: vec4f,
  @location(4) @interpolate(flat) v_metallicRoughness: vec4f,
  @location(5) @interpolate(flat) v_uvTransform: vec4f,` : ''}
}

@fragment
fn fs_main(input: FragmentInput, @builtin(position) fragCoord: vec4f) -> @location(0) vec4f {
  let depthRow = i32(textureDimensions(u_depth).y) - 1 - i32(fragCoord.y);
  let opaqueDepth = textureLoad(u_depth, vec2i(i32(fragCoord.x), depthRow), 0).r;
  if (opaqueDepth > 0.0 && opaqueDepth <= fragCoord.z) { discard; }

  var rgb = ${instanced ? 'input.v_colorEmission' : 'material.u_baseColor'}.rgb;${hasSurface ? `
  let wrapped = fract(input.v_texCoord * ${instanced ? 'input.v_uvTransform.xy + input.v_uvTransform.zw' : 'material.u_uvScale + material.u_uvOffset'});
  let uv = select(wrapped, vec2f(0.0), wrapped >= vec2f(${WRAP_EDGE}));
  let pixel = textureSampleLevel(u_albedoTexture, u_sampler, uv, 0.0);
  if (material.u_extendedColor > 0.5) {
    rgb *= nmSceneLinear(pixel);
  } else {
    rgb *= pixel.rgb;
  }` : ''}${hasFog ? fogSource(true) : ''}
  let opacity = clamp(material.u_opacity, 0.0, 1.0);
  return vec4f(rgb * opacity, ${alpha});
}
`
}

// Main view only, after reflections and before the output transform. Bind
// scene_gbuf_depth as u_depth and load the existing lit or reflected color.
export function buildForwardMeshShaders(options = {}) {
  if (ArrayBuffer.isView(options)) options = null
  const instanced = ownOption(options, 'instanced', false)
  const hasSurface = ownOption(options, 'hasSurface', false)
  const hasFog = ownOption(options, 'hasFog', false)
  const blendMode = ownOption(options, 'blendMode', 'alpha')
  const blend = forwardBlendState(blendMode)
  const alpha = blendMode === 'alpha' ? 'opacity' : '0.0'
  const fields = materialFields(instanced, hasSurface, hasFog)
  const vertex = instanced ? 'getInstancedMeshVertexShader' : 'getMeshVertexShader'
  return {
    glsl: {
      vertex: geometry[vertex]('glsl'),
      fragment: fragmentGLSL(fields, instanced, hasSurface, hasFog, alpha)
    },
    wgsl: {
      vertexWGSL: geometry[vertex]('wgsl', false, true),
      fragment: fragmentWGSL(fields, instanced, hasSurface, hasFog, alpha),
      perBindingUniforms: true
    },
    blend,
    depthWrite: false
  }
}
