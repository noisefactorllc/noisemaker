/**
 * G-buffer configuration and deferred lighting shader generation.
 *
 * GBufferConfig manages the G-buffer layout and generates shader source code
 * (GLSL 300 es and WGSL) for the deferred rendering pipeline. It does NOT
 * interact with the GPU directly — it produces configuration objects and
 * shader strings that the backend-specific code will consume.
 *
 * G-Buffer Layout:
 *   RT0  RGBA16F  albedo.rgb, metallic
 *   RT1  RGBA16F  normal.xyz (world space, encoded to [0,1]), roughness
 *   RT2  RGBA16F  position.xyz (world space), emission intensity
 *   RT3  R32F     depth
 */

import { GI_HITS_LIGHTING_GLSL, GI_HITS_LIGHTING_WGSL, GI_LIGHTING_GLSL, GI_LIGHTING_WGSL } from './gi-shaders.js'
import {
  FACET_VERTEX_GLSL, FACET_VERTEX_WGSL, NO_SHADOW_PARTS, SHADOW_LIGHTING_GLSL, SHADOW_LIGHTING_WGSL, SHADOW_READING_GLSL, shadowReadingWGSL
} from './shadow-shaders.js'
import { SCENE_SURFACE_GLSL, SCENE_SURFACE_WGSL } from './post-shaders.js'
import { ownOption } from '../scene/node.js'

function formatDiagnosticArg(value) {
  try {
    return String(value)
  } catch {
    try {
      return Object.prototype.toString.call(value)
    } catch {
      return '[Unformattable]'
    }
  }
}

function assertPositiveDimension(value, name) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`GBufferConfig ${name} must be a positive safe integer, got ${formatDiagnosticArg(value)}`)
  }
}

function assertPositiveLightCount(numLights) {
  if (typeof numLights !== 'number' || !Number.isSafeInteger(numLights) || numLights < 1 || numLights > 0x7fffffff) {
    throw new RangeError(`GBufferConfig numLights must be a positive 32-bit signed integer, got ${formatDiagnosticArg(numLights)}`)
  }
}

/**
 * The format of a G-buffer's depth target. In a scene with a light that casts shadows,
 * its second channel holds how much of each such light arrives.
 * @param {boolean} shadows
 */
export function depthFormat(shadows) {
  return shadows ? 'rg32f' : 'r32f'
}

// The same attachment layout is used by the scene, its reflections and GI.
export function gBufferFormats(shadowed) {
  return ['rgba16f', 'rgba16f', 'rgba16f', depthFormat(shadowed)]
}

export function geometryTargets(shadowed, volume = false) {
  const formats = gBufferFormats(shadowed)
  // A mirrored transform reverses winding. Planar reflections turn culling off.
  if (volume) return [{ formats, depth: true, cullMode: 'front' }]
  return [
    { formats, depth: true, cullMode: 'back' },
    { formats, depth: true, cullMode: 'front' },
    { formats, depth: true, cullMode: 'none' }
  ]
}

export class GBufferConfig {
  width
  height
  targets

  /**
   * @param {number} width  - framebuffer width in pixels
   * @param {number} height - framebuffer height in pixels
   */
  constructor(width, height) {
    assertPositiveDimension(width, 'width')
    assertPositiveDimension(height, 'height')
    this.width = width
    this.height = height
    this.targets = [
      { name: 'albedoMetallic', format: 'rgba16float' },
      { name: 'normalRoughness', format: 'rgba16float' },
      { name: 'positionEmission', format: 'rgba16float' },
      { name: 'depth', format: 'r32float' }
    ]
  }

  /**
   * Update the G-buffer resolution.
   * @param {number} w - new width
   * @param {number} h - new height
   */
  resize(w, h) {
    assertPositiveDimension(w, 'width')
    assertPositiveDimension(h, 'height')
    this.width = w
    this.height = h
  }

  /**
   * Return the mesh vertex shader source for the geometry pass.
   * @param {'glsl'|'wgsl'} backend
   * @param {boolean} [shadows=false] - the variant for a scene with a light that casts shadows,
   *   which finds the normal of each facet. The same choice as for the fragment stage.
   * @param {boolean} [topDown=false] - draw into the lit color target instead of the G-buffer
   * @returns {string}
   */
  getMeshVertexShader(backend, shadows = false, topDown = false) {
    if (backend === 'wgsl') return meshVertexWGSL(shadows, topDown)
    return meshVertexGLSL(shadows)
  }

  /**
   * Return the mesh fragment shader source that writes to G-buffer MRT.
   * @param {'glsl'|'wgsl'} backend
   * @param {boolean} [shadows=false] - the variant for a scene with a light that casts shadows.
   *   It reads the maps and writes the shares of the lights beside the depth.
   * @returns {string}
   */
  getMeshFragmentShader(backend, shadows = false) {
    if (backend === 'wgsl') return meshFragmentWGSL(shadows)
    return meshFragmentGLSL(shadows)
  }

  /**
   * Return the instanced mesh vertex shader source for the geometry pass.
   * Reads per-instance transforms and material slots from u_instanceData.
   * @param {'glsl'|'wgsl'} backend
   * @param {boolean} [shadows=false] - see getMeshVertexShader()
   * @param {boolean} [topDown=false] - draw into the lit color target instead of the G-buffer
   * @returns {string}
   */
  getInstancedMeshVertexShader(backend, shadows = false, topDown = false) {
    if (backend === 'wgsl') return instancedMeshVertexWGSL(shadows, topDown)
    return instancedMeshVertexGLSL(shadows)
  }

  /**
   * Return the instanced mesh fragment shader source that writes to G-buffer MRT.
   * @param {'glsl'|'wgsl'} backend
   * @param {boolean} [shadows=false] - see getMeshFragmentShader()
   * @returns {string}
   */
  getInstancedMeshFragmentShader(backend, shadows = false) {
    if (backend === 'wgsl') return instancedMeshFragmentWGSL(shadows)
    return instancedMeshFragmentGLSL(shadows)
  }

  /**
   * Return the deferred lighting fullscreen-quad fragment shader.
   * @param {'glsl'|'wgsl'} backend
   * @param {number} numLights - number of point lights to unroll
   * @param {boolean|'hits'} [gi=false] - the variant for a scene with gi(), or the one that
   *   lights what the rays of its probes met
   * @param {boolean} [shadows=false] - the variant for a scene with a light that casts shadows
   * @returns {string}
   */
  getDeferredLightingShader(backend, numLights, gi = false, shadows = false) {
    assertPositiveLightCount(numLights)
    if (backend === 'wgsl') {
      return deferredLightingWGSL(numLights, gi === 'hits' ? GI_HITS_LIGHTING_WGSL : gi ? GI_LIGHTING_WGSL : NO_PARTS, shadows ? SHADOW_LIGHTING_WGSL : NO_SHADOW_PARTS)
    }
    return deferredLightingGLSL(numLights, gi === 'hits' ? GI_HITS_LIGHTING_GLSL : gi ? GI_LIGHTING_GLSL : NO_PARTS, shadows ? SHADOW_LIGHTING_GLSL : NO_SHADOW_PARTS)
  }

  /**
   * Return the SSAO fullscreen fragment shader.
   * @param {'glsl'|'wgsl'} backend
   * @returns {string}
   */
  getSSAOShader(backend) {
    if (backend === 'wgsl') return ssaoWGSL()
    return ssaoGLSL()
  }

  /**
   * Return the screen-space reflection fullscreen fragment shader.
   * @param {'glsl'|'wgsl'} backend
   * @returns {string}
   */
  getSSRShader(backend) {
    if (backend === 'wgsl') return ssrWGSL()
    return ssrGLSL()
  }
}

// 12 hemisphere kernel samples (z up), lengths 0.3–1.0, shared verbatim by
// both shader languages so the backends occlude identically.
const SSAO_KERNEL = [
  [0.2024, 0.1417, 0.1932], [-0.0918, 0.2528, 0.1932], [-0.2755, -0.0654, 0.2100],
  [0.0917, -0.3170, 0.2377], [0.3677, 0.1997, 0.3134], [-0.4522, 0.2766, 0.2245],
  [-0.2600, -0.5297, 0.2705], [0.5763, -0.3179, 0.3488], [0.6119, 0.4682, 0.4218],
  [-0.7815, 0.1483, 0.3467], [-0.3624, 0.7847, 0.4212], [0.2569, -0.8093, 0.5252]
]

function formatKernel(ctor) {
  let out = ''
  for (let i = 0; i < SSAO_KERNEL.length; i++) {
    if (i > 0) out += ',\n  '
    const v = SSAO_KERNEL[i]
    out += `${ctor}(${v[0]}, ${v[1]}, ${v[2]})`
  }
  return out
}

const SSAO_KERNEL_GLSL = formatKernel('vec3')
const SSAO_KERNEL_WGSL = formatKernel('vec3f')

// ---------------------------------------------------------------------------
// GLSL shaders
// ---------------------------------------------------------------------------

/** The lighting shader without the parts of gi(). */
const NO_PARTS = Object.freeze({
  declarations: '', miss: '', emission: '', diffuse: '', accumulate: '', light: '', sum: ''
})

function meshVertexGLSL(shadows) {
  return `#version 300 es
precision highp float;

uniform mat4 u_modelMatrix;
uniform mat4 u_viewMatrix;
uniform mat4 u_projectionMatrix;
uniform mat4 u_normalMatrix;

uniform sampler2D u_positions;
uniform sampler2D u_normals;
uniform sampler2D u_uvs;
uniform int u_meshTexWidth;

out vec3 v_worldPos;
out vec3 v_worldNormal;
out vec2 v_texCoord;
${shadows ? FACET_VERTEX_GLSL : ''}
void main() {
  int x = gl_VertexID % u_meshTexWidth;
  int y = gl_VertexID / u_meshTexWidth;
  ivec2 texCoord = ivec2(x, y);

  vec3 position = texelFetch(u_positions, texCoord, 0).xyz;
  vec3 normal = texelFetch(u_normals, texCoord, 0).xyz;
  vec2 uv = texelFetch(u_uvs, texCoord, 0).xy;

  vec4 worldPos = u_modelMatrix * vec4(position, 1.0);
  v_worldPos = worldPos.xyz;
  v_worldNormal = normalize((u_normalMatrix * vec4(normal, 0.0)).xyz);
  v_texCoord = uv;${shadows ? '\n  v_facet = facetNormal(u_modelMatrix);' : ''}
  gl_Position = u_projectionMatrix * u_viewMatrix * worldPos;
}
`
}

function meshFragmentGLSL(shadows) {
  return `#version 300 es
precision highp float;

uniform vec4 u_baseColor;
uniform float u_metallic;
uniform float u_roughness;
uniform float u_emissionStrength;
uniform vec2 u_uvScale;
uniform vec2 u_uvOffset;
uniform highp sampler2D u_albedoTexture;
uniform float u_extendedColor;
${SCENE_SURFACE_GLSL}
uniform int u_hasAlbedoTexture;
uniform vec4 u_clipPlane;
uniform int u_clipEnabled;
uniform vec4 u_planeEdges;
uniform vec4 u_planeBounds;

in vec3 v_worldPos;
in vec3 v_worldNormal;
in vec2 v_texCoord;${shadows ? '\nin vec3 v_facet;' : ''}

layout(location = 0) out vec4 gAlbedoMetallic;
layout(location = 1) out vec4 gNormalRoughness;
layout(location = 2) out vec4 gPositionEmission;
layout(location = 3) out ${shadows ? 'vec2' : 'float'} gDepth;
${shadows ? SHADOW_READING_GLSL : ''}
void main() {
  if (u_planeBounds.z > 0.0) {
    vec2 p = gl_FragCoord.xy - u_planeBounds.xy;
    vec2 d = vec2(dot(p, u_planeEdges.xy), dot(p, u_planeEdges.zw));
    if (min(d.x, d.y) < -u_planeBounds.z || max(d.x, d.y) >= u_planeBounds.z) discard;
  }
  if (u_clipEnabled == 1 && dot(vec4(v_worldPos, 1.0), u_clipPlane) < 0.0001) {
    discard;
  }

  vec3 albedo = u_baseColor.rgb;
  if (u_hasAlbedoTexture == 1) {
    vec2 sampleUV = fract(v_texCoord * u_uvScale + u_uvOffset);
    vec4 pixel = texture(u_albedoTexture, sampleUV);
    albedo *= u_extendedColor > 0.5 ? nmSceneLinear(pixel) : pixel.rgb;
  }

  vec3 normal = normalize(v_worldNormal);

  gAlbedoMetallic = vec4(albedo, u_metallic);
  gNormalRoughness = vec4(normal * 0.5 + 0.5, u_roughness);
  gPositionEmission = vec4(v_worldPos, u_emissionStrength);
  // Reserve zero for sky, matching volume hits without changing hardware depth.
  gDepth = ${shadows ? 'vec2(max(gl_FragCoord.z, 1e-6), shadowShares(v_worldPos, normal, normalize(v_facet)))' : 'max(gl_FragCoord.z, 1e-6)'};
}
`
}

function instancedMeshVertexGLSL(shadows) {
  return `#version 300 es
precision highp float;

uniform mat4 u_viewMatrix;
uniform mat4 u_projectionMatrix;

uniform sampler2D u_positions;
uniform sampler2D u_normals;
uniform sampler2D u_uvs;
uniform sampler2D u_instanceData;
uniform int u_meshTexWidth;
uniform int u_instanceOffset;
uniform int u_instancesPerRow;

out vec3 v_worldPos;
out vec3 v_worldNormal;
out vec2 v_texCoord;
flat out vec4 v_colorEmission;
flat out vec4 v_metallicRoughness;
flat out vec4 v_uvTransform;
${shadows ? FACET_VERTEX_GLSL : ''}
void main() {
  int x = gl_VertexID % u_meshTexWidth;
  int y = gl_VertexID / u_meshTexWidth;
  ivec2 texCoord = ivec2(x, y);

  vec3 position = texelFetch(u_positions, texCoord, 0).xyz;
  vec3 normal = texelFetch(u_normals, texCoord, 0).xyz;
  vec2 uv = texelFetch(u_uvs, texCoord, 0).xy;

  int instIdx = u_instanceOffset + gl_InstanceID;
  int instRow = instIdx / u_instancesPerRow;
  int instCol = (instIdx % u_instancesPerRow) * 12;

  mat4 modelMatrix = mat4(
    texelFetch(u_instanceData, ivec2(instCol + 0, instRow), 0),
    texelFetch(u_instanceData, ivec2(instCol + 1, instRow), 0),
    texelFetch(u_instanceData, ivec2(instCol + 2, instRow), 0),
    texelFetch(u_instanceData, ivec2(instCol + 3, instRow), 0)
  );
  mat4 normalMatrix = mat4(
    texelFetch(u_instanceData, ivec2(instCol + 4, instRow), 0),
    texelFetch(u_instanceData, ivec2(instCol + 5, instRow), 0),
    texelFetch(u_instanceData, ivec2(instCol + 6, instRow), 0),
    texelFetch(u_instanceData, ivec2(instCol + 7, instRow), 0)
  );

  v_colorEmission = texelFetch(u_instanceData, ivec2(instCol + 8, instRow), 0);
  v_metallicRoughness = texelFetch(u_instanceData, ivec2(instCol + 9, instRow), 0);
  v_uvTransform = texelFetch(u_instanceData, ivec2(instCol + 10, instRow), 0);

  vec4 worldPos = modelMatrix * vec4(position, 1.0);
  v_worldPos = worldPos.xyz;
  v_worldNormal = normalize((normalMatrix * vec4(normal, 0.0)).xyz);
  v_texCoord = uv;${shadows ? '\n  v_facet = facetNormal(modelMatrix);' : ''}
  gl_Position = u_projectionMatrix * u_viewMatrix * worldPos;
}
`
}

function instancedMeshFragmentGLSL(shadows) {
  return `#version 300 es
precision highp float;

uniform highp sampler2D u_albedoTexture;
uniform float u_extendedColor;
${SCENE_SURFACE_GLSL}
uniform int u_hasAlbedoTexture;
uniform vec4 u_clipPlane;
uniform int u_clipEnabled;

in vec3 v_worldPos;
in vec3 v_worldNormal;
in vec2 v_texCoord;
flat in vec4 v_colorEmission;
flat in vec4 v_metallicRoughness;
flat in vec4 v_uvTransform;${shadows ? '\nin vec3 v_facet;' : ''}

layout(location = 0) out vec4 gAlbedoMetallic;
layout(location = 1) out vec4 gNormalRoughness;
layout(location = 2) out vec4 gPositionEmission;
layout(location = 3) out ${shadows ? 'vec2' : 'float'} gDepth;
${shadows ? SHADOW_READING_GLSL : ''}
void main() {
  if (u_clipEnabled == 1 && dot(vec4(v_worldPos, 1.0), u_clipPlane) < 0.0001) {
    discard;
  }

  vec3 albedo = v_colorEmission.rgb;
  if (u_hasAlbedoTexture == 1) {
    vec2 sampleUV = fract(v_texCoord * v_uvTransform.xy + v_uvTransform.zw);
    vec4 pixel = texture(u_albedoTexture, sampleUV);
    albedo *= u_extendedColor > 0.5 ? nmSceneLinear(pixel) : pixel.rgb;
  }

  vec3 normal = normalize(v_worldNormal);

  gAlbedoMetallic = vec4(albedo, v_metallicRoughness.x);
  gNormalRoughness = vec4(normal * 0.5 + 0.5, v_metallicRoughness.y);
  gPositionEmission = vec4(v_worldPos, v_colorEmission.a);
  // Reserve zero for sky, matching volume hits without changing hardware depth.
  gDepth = ${shadows ? 'vec2(max(gl_FragCoord.z, 1e-6), shadowShares(v_worldPos, normal, normalize(v_facet)))' : 'max(gl_FragCoord.z, 1e-6)'};
}
`
}

function deferredLightingGLSL(numLights, gi, shadow) {
  return `#version 300 es
precision highp float;${shadow.precision}

#define NUM_LIGHTS ${numLights}
#define PI 3.14159265359

uniform sampler2D u_albedoMetallic;
uniform sampler2D u_normalRoughness;
uniform sampler2D u_positionEmission;
uniform sampler2D u_depth;
uniform sampler2D u_ssao;
uniform sampler2D u_envTexture;
uniform samplerCube u_reflectionProbe;

uniform vec3 u_cameraPos;
uniform vec3 u_orthoView;
uniform vec3 u_backgroundColor;
uniform vec3 u_skyColor;
uniform vec3 u_groundColor;
uniform float u_ssaoStrength;
uniform float u_envIntensity;
uniform float u_probeEnabled;
uniform float u_probeCapture;
uniform float u_fogMode;
uniform float u_fogDistanceMode;
uniform vec3 u_fogColor;
uniform float u_fogNear;
uniform float u_fogFar;
uniform float u_fogDensity;
uniform mat4 u_viewMatrix;

// lightType: 0 = point, 1 = directional, 2 = spot
struct Light {
  vec3 position;
  vec3 color;
  float intensity;
  float lightType;
  vec3 direction;
  float cosInner;
  float cosOuter;
  float falloff;
};

uniform Light u_lights[NUM_LIGHTS];

in vec2 v_texCoord;

out vec4 fragColor;
${gi.declarations}${shadow.declarations}
// GGX / Trowbridge-Reitz normal distribution
float distributionGGX(vec3 N, vec3 H, float roughness) {
  float a = roughness * roughness;
  float a2 = a * a;
  float NdotH = max(dot(N, H), 0.0);
  float NdotH2 = NdotH * NdotH;
  float denom = NdotH2 * (a2 - 1.0) + 1.0;
  return a2 / (PI * denom * denom);
}

// Schlick-GGX geometry function (single direction)
float geometrySchlickGGX(float NdotV, float roughness) {
  float r = roughness + 1.0;
  float k = (r * r) / 8.0;
  return NdotV / (NdotV * (1.0 - k) + k);
}

// Smith's method — combines view and light directions
float geometrySmith(vec3 N, vec3 V, vec3 L, float roughness) {
  float NdotV = max(dot(N, V), 0.0);
  float NdotL = max(dot(N, L), 0.0);
  return geometrySchlickGGX(NdotV, roughness) * geometrySchlickGGX(NdotL, roughness);
}

// Fresnel-Schlick approximation
vec3 fresnelSchlick(float cosTheta, vec3 F0) {
  return F0 + (1.0 - F0) * pow(clamp(1.0 - cosTheta, 0.0, 1.0), 5.0);
}

// Equirectangular lookup for the DSL-surface environment. Pipeline surfaces
// hold row 0 at the bottom of the image on both backends, so v = 1 is the top
// row: straight up (d.y = 1) samples the top of the 2D program, the way an
// equirect image is read. Both languages must compute the same v.
vec2 equirectUV(vec3 d) {
  return vec2(atan(d.z, d.x) / 6.2831853 + 0.5, 1.0 - acos(clamp(d.y, -1.0, 1.0)) / 3.14159265);
}

void environmentBasis(vec3 direction, out vec3 tangent, out vec3 bitangent) {
  vec3 up = abs(direction.y) < 0.999 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  tangent = normalize(cross(up, direction));
  bitangent = cross(direction, tangent);
}

vec3 sampleEnvironmentDiffuse(vec3 normal) {
  vec3 tangent;
  vec3 bitangent;
  environmentBasis(normal, tangent, bitangent);
  const float spread = 0.65;
  vec3 color = textureLod(u_envTexture, equirectUV(normal), 0.0).rgb * 2.0;
  color += textureLod(u_envTexture, equirectUV(normalize(normal + tangent * spread)), 0.0).rgb;
  color += textureLod(u_envTexture, equirectUV(normalize(normal - tangent * spread)), 0.0).rgb;
  color += textureLod(u_envTexture, equirectUV(normalize(normal + bitangent * spread)), 0.0).rgb;
  color += textureLod(u_envTexture, equirectUV(normalize(normal - bitangent * spread)), 0.0).rgb;
  return color / 6.0;
}

// Integrate the same GGX distribution used by direct lighting. Each sample
// covers its solid angle in the captured radiance, rather than reproducing a
// small emitter once at every point of an unfiltered sampling disk.
vec3 specularDirection(int index, float alpha2) {
  float u = (float(index) + 0.5) / 128.0;
  float phi = float(index) * 2.39996323;
  float cosTheta = sqrt((1.0 - u) / (1.0 + (alpha2 - 1.0) * u));
  float sinTheta = sqrt(max(0.0, 1.0 - cosTheta * cosTheta));
  vec3 h = vec3(cos(phi) * sinTheta, sin(phi) * sinTheta, cosTheta);
  return 2.0 * h.z * h - vec3(0.0, 0.0, 1.0);
}

float specularSolidAngle(float cosTheta, float alpha2) {
  // With the prefilter's V = N = reflection direction, GGX's light-direction
  // density is D / 4. Invert the density to cover one sample's share of sky.
  float nDotH2 = (cosTheta + 1.0) * 0.5;
  float denominator = nDotH2 * (alpha2 - 1.0) + 1.0;
  float distribution = alpha2 / (PI * denominator * denominator);
  return 4.0 / (128.0 * distribution);
}

vec3 sampleEnvironmentSpecular(vec3 direction, float roughness) {
  vec3 tangent;
  vec3 bitangent;
  environmentBasis(direction, tangent, bitangent);
  float alpha2 = pow(roughness, 4.0);
  vec2 dimensions = vec2(textureSize(u_envTexture, 0));
  vec3 color = vec3(0.0);
  float weight = 0.0;
  for (int i = 0; i < 128; i++) {
    vec3 local = specularDirection(i, alpha2);
    if (local.z <= 0.0) continue;
    vec3 sampleDirection = tangent * local.x + bitangent * local.y + direction * local.z;
    float latitude = sqrt(max(0.0, 1.0 - sampleDirection.y * sampleDirection.y));
    float texelAngle = 2.0 * PI * PI * max(latitude, 1.0 / dimensions.y)
      / (dimensions.x * dimensions.y);
    // One extra mip gives the finite quadrature cells overlapping footprints;
    // otherwise even a PDF-sized filter leaves individual sample images.
    float lod = max(0.0, 0.5 * log2(specularSolidAngle(local.z, alpha2) / texelAngle) + 1.0);
    color += textureLod(u_envTexture, equirectUV(sampleDirection), lod).rgb * local.z;
    weight += local.z;
  }
  return color / max(weight, 0.0001);
}

vec4 sampleReflectionProbe(vec3 direction, float roughness) {
  vec3 tangent;
  vec3 bitangent;
  environmentBasis(direction, tangent, bitangent);
  float alpha2 = pow(roughness, 4.0);
  float size = float(textureSize(u_reflectionProbe, 0).x);
  vec4 color = vec4(0.0);
  float weight = 0.0;
  for (int i = 0; i < 128; i++) {
    vec3 local = specularDirection(i, alpha2);
    if (local.z <= 0.0) continue;
    vec3 sampleDirection = tangent * local.x + bitangent * local.y + direction * local.z;
    float major = max(abs(sampleDirection.x), max(abs(sampleDirection.y), abs(sampleDirection.z)));
    float texelAngle = 4.0 * major * major * major / (size * size);
    float lod = max(0.0, 0.5 * log2(specularSolidAngle(local.z, alpha2) / texelAngle) + 1.0);
    color += textureLod(u_reflectionProbe, sampleDirection, lod) * local.z;
    weight += local.z;
  }
  return color / max(weight, 0.0001);
}

void main() {
  // Sample G-buffer
  float depth = texture(u_depth, v_texCoord).r;
  if (depth <= 0.0) {${gi.miss}
    fragColor = u_probeCapture > 0.5 ? vec4(0.0) : vec4(u_backgroundColor, 1.0);
    return;
  }
  vec4 albedoMetallic = texture(u_albedoMetallic, v_texCoord);
  vec4 normalRoughness = texture(u_normalRoughness, v_texCoord);
  vec4 positionEmission = texture(u_positionEmission, v_texCoord);

  vec3 albedo = albedoMetallic.rgb;
  float metallic = clamp(albedoMetallic.a, 0.0, 1.0);
  vec3 normal = normalize(${ownOption(gi, 'normal') ?? 'normalRoughness.rgb * 2.0 - 1.0'});
  float roughness = clamp(normalRoughness.a, 0.045, 1.0);
  vec3 worldPos = ${ownOption(gi, 'place') ?? 'positionEmission.rgb'};
  float emission = positionEmission.a;${gi.emission}

  vec3 V = ${ownOption(gi, 'view') ?? '(dot(u_orthoView, u_orthoView) > 0.5 ? u_orthoView : normalize(u_cameraPos - worldPos))'};

  // Dielectric base reflectance; blend toward albedo for metals
  vec3 F0 = mix(vec3(0.04), albedo, metallic);

  vec3 Lo = vec3(0.0);${gi.diffuse}${shadow.shares}

  for (int i = 0; i < NUM_LIGHTS; i++) {
    if (u_lights[i].intensity <= 0.0) continue;
    vec3 L;
    float attenuation;
    if (u_lights[i].lightType > 0.5 && u_lights[i].lightType < 1.5) {
      // Directional: no distance falloff
      float dirLen = length(u_lights[i].direction);
      if (dirLen <= 0.0) continue;
      L = -u_lights[i].direction / dirLen;
      attenuation = u_lights[i].intensity;
    } else {
      // Point and spot: inverse-square falloff from a position
      vec3 toLight = u_lights[i].position - worldPos;
      float dist = length(toLight);
      if (dist <= 0.0) continue;
      L = toLight / dist;
      attenuation = u_lights[i].intensity / (1.0 + max(u_lights[i].falloff, 0.0) * dist * dist);
      if (u_lights[i].lightType > 1.5) {
        // Spot: cone factor between outer and inner cosines
        float dirLen = length(u_lights[i].direction);
        if (dirLen <= 0.0) continue;
        float cosAngle = dot(-L, u_lights[i].direction / dirLen);
        if (u_lights[i].cosOuter < u_lights[i].cosInner) {
          attenuation *= smoothstep(u_lights[i].cosOuter, u_lights[i].cosInner, cosAngle);
        } else {
          attenuation *= step(u_lights[i].cosInner, cosAngle);
        }
      }
    }
    vec3 halfVec = V + L;
    float halfLen = length(halfVec);
    vec3 H = halfLen > 0.0 ? halfVec / halfLen : normal;
    vec3 radiance = u_lights[i].color * attenuation${shadow.share};

    // Cook-Torrance BRDF
    float NDF = distributionGGX(normal, H, roughness);
    float G = geometrySmith(normal, V, L, roughness);
    vec3 F = fresnelSchlick(max(dot(H, V), 0.0), F0);

    vec3 numerator = NDF * G * F;
    float denominator = 4.0 * max(dot(normal, V), 0.0) * max(dot(normal, L), 0.0) + 0.0001;
    vec3 specular = numerator / denominator;

    vec3 kS = F;
    vec3 kD = (1.0 - kS) * (1.0 - metallic);

    float NdotL = max(dot(normal, L), 0.0);
    Lo += (kD * albedo / PI + specular) * radiance * NdotL;${gi.accumulate}
  }

  // Ambient: a DSL-surface environment sampled at the normal when present,
  // else hemisphere sky/ground — either way occluded by SSAO.
  float ao = mix(1.0, texture(u_ssao, v_texCoord).r, u_ssaoStrength);
  vec3 ambientLight;
  if (u_envIntensity > 0.0) {
    ambientLight = sampleEnvironmentDiffuse(normal) * u_envIntensity;
  } else {
    ambientLight = mix(u_groundColor, u_skyColor, normal.y * 0.5 + 0.5);
  }
  vec3 ambientF = fresnelSchlick(max(dot(normal, V), 0.0), F0);
  vec3 ambientKD = (1.0 - ambientF) * (1.0 - metallic);
  vec3 ambient = ambientLight * albedo * ambientKD * ao;${gi.light}
  vec3 ambientSpecular = vec3(0.0);
  vec3 R = reflect(-V, normal);
  if (u_probeEnabled > 0.5) {
    vec4 probe = sampleReflectionProbe(R, roughness);
    vec3 probeFallback = u_backgroundColor;
    if (u_envIntensity > 0.0) {
      probeFallback = sampleEnvironmentSpecular(R, roughness) * u_envIntensity;
    }
    // Capture clears to transparent black, so filtered RGB is already
    // weighted by coverage. Multiplying it by alpha again loses source light.
    ambientSpecular = (probe.rgb + probeFallback * (1.0 - clamp(probe.a, 0.0, 1.0)))
      * ambientF * ao;
  } else if (u_envIntensity > 0.0) {
    ambientSpecular = sampleEnvironmentSpecular(R, roughness)
      * u_envIntensity * ambientF * ao;
  }
  vec3 color = ambient + ambientSpecular + Lo + albedo * emission${gi.sum};

  if (u_fogMode > 0.5 && u_probeCapture <= 0.5) {
    vec3 viewPos = (u_viewMatrix * vec4(worldPos, 1.0)).xyz;
    float fogDist;
    if (u_fogDistanceMode < 0.5) {
      fogDist = length(viewPos);
    } else if (u_fogDistanceMode < 1.5) {
      fogDist = max(-viewPos.z, 0.0);
    } else {
      fogDist = abs(viewPos.z);
    }
    float fogWeight = 0.0;
    if (u_fogMode < 1.5) {
      float fogSpan = u_fogFar - u_fogNear;
      fogWeight = fogSpan > 0.0 ? clamp((fogDist - u_fogNear) / fogSpan, 0.0, 1.0) : 0.0;
    } else if (u_fogMode < 2.5) {
      fogWeight = clamp(1.0 - exp(-max(u_fogDensity, 0.0) * fogDist), 0.0, 1.0);
    } else {
      float f = max(u_fogDensity, 0.0) * fogDist;
      fogWeight = clamp(1.0 - exp(-(f * f)), 0.0, 1.0);
    }
    color = mix(color, u_fogColor, fogWeight);
  }

  fragColor = vec4(color, 1.0);
}
`
}

function ssaoGLSL() {
  return `#version 300 es
precision highp float;

uniform sampler2D u_normalRoughness;
uniform sampler2D u_positionEmission;
uniform sampler2D u_depth;

uniform mat4 u_viewProj;
uniform vec3 u_cameraPos;
uniform vec3 u_orthoView;
uniform float u_radius;
// Bottom-left pixel offset of the tile being rendered into the full image, or
// (0, 0) when untiled. Only the kernel rotation reads it: see the seed below.
// Left unset by the untiled path, where GL's zero initialisation is the
// correct default and adding 0.0 is an exact no-op on the seed.
uniform vec2 u_tileOffset;

in vec2 v_texCoord;
out vec4 fragColor;

const int KERNEL_SIZE = 12;
const vec3 KERNEL[12] = vec3[](
  ${SSAO_KERNEL_GLSL}
);

// Interleaved gradient noise — cheap per-pixel rotation angle
float ign(vec2 p) {
  return fract(52.9829189 * fract(0.06711056 * p.x + 0.00583715 * p.y));
}

void main() {
  float centerDepth = texture(u_depth, v_texCoord).r;
  if (centerDepth <= 0.0) { fragColor = vec4(1.0); return; }

  vec3 P = texture(u_positionEmission, v_texCoord).rgb;
  vec3 N = normalize(texture(u_normalRoughness, v_texCoord).rgb * 2.0 - 1.0);

  // Tangent basis rotated per pixel. The seed is a FULL-IMAGE pixel coordinate:
  // under tiled export gl_FragCoord is tile-local, so hashing it alone restarts
  // the dither at phase zero in every tile and the noise fails to line up
  // across the stitch. Adding the tile's own offset is the same correction the
  // tile-aware 2D effects apply to their procedural seeds.
  float angle = ign(gl_FragCoord.xy + u_tileOffset) * 6.2831853;
  vec3 randVec = vec3(cos(angle), sin(angle), 0.0);
  vec3 T = normalize(randVec - N * dot(randVec, N));
  vec3 B = cross(N, T);

  float occlusion = 0.0;
  for (int i = 0; i < KERNEL_SIZE; i++) {
    vec3 k = KERNEL[i];
    vec3 samplePos = P + (T * k.x + B * k.y + N * k.z) * u_radius;

    vec4 clip = u_viewProj * vec4(samplePos, 1.0);
    if (clip.w <= 0.0) { continue; }
    vec2 uv = clip.xy / clip.w * 0.5 + 0.5;
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) { continue; }

    if (texture(u_depth, uv).r <= 0.0) { continue; } // sky
    vec3 gbufPos = texture(u_positionEmission, uv).rgb;
    float gbufDist = (dot(u_orthoView, u_orthoView) > 0.5 ? dot(u_cameraPos - gbufPos, u_orthoView) : length(gbufPos - u_cameraPos));
    float sampleDist = (dot(u_orthoView, u_orthoView) > 0.5 ? dot(u_cameraPos - samplePos, u_orthoView) : length(samplePos - u_cameraPos));

    if (gbufDist < sampleDist - 0.02) {
      occlusion += smoothstep(0.0, 1.0, u_radius / max(abs(gbufDist - sampleDist), 0.0001));
    }
  }

  float ao = pow(max(1.0 - occlusion / float(KERNEL_SIZE), 0.0), 1.5);
  fragColor = vec4(ao, ao, ao, 1.0);
}
`
}

function ssaoWGSL() {
  return `struct SSAOUniforms {
  u_viewProj: mat4x4f,
  u_cameraPos: vec3f,
  u_radius: f32,
  u_orthoView: vec3f,
  // Bottom-left pixel offset of the tile into the full image, or (0, 0)
  // untiled — the struct is packed into a zeroed buffer, so a pass that omits
  // it gets exactly that, and adding 0.0 is an exact no-op on the seed.
  u_tileOffset: vec2f,
}

@group(0) @binding(0) var u_normalRoughness: texture_2d<f32>;
@group(0) @binding(1) var u_positionEmission: texture_2d<f32>;
@group(0) @binding(2) var u_depth: texture_2d<f32>;
@group(0) @binding(3) var u_sampler: sampler;
@group(0) @binding(4) var<uniform> params: SSAOUniforms;

struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) v_texCoord: vec2f,
}

const KERNEL = array<vec3f, 12>(
  ${SSAO_KERNEL_WGSL}
);

fn ign(p: vec2f) -> f32 {
  return fract(52.9829189 * fract(0.06711056 * p.x + 0.00583715 * p.y));
}

@fragment
fn fs_main(input: VertexOutput) -> @location(0) vec4f {
  // textureSampleLevel throughout: samples occur after non-uniform returns
  // and inside loops with continue, where implicit-derivative sampling is
  // invalid WGSL.
  let centerDepth = textureSampleLevel(u_depth, u_sampler, input.v_texCoord, 0.0).r;
  if (centerDepth <= 0.0) { return vec4f(1.0); }

  let P = textureSampleLevel(u_positionEmission, u_sampler, input.v_texCoord, 0.0).rgb;
  let N = normalize(textureSampleLevel(u_normalRoughness, u_sampler, input.v_texCoord, 0.0).rgb * 2.0 - 1.0);

  // GLSL feeds ign() gl_FragCoord.xy, whose origin is bottom-left; WGSL's
  // @builtin(position) origin is top-left, so passing it straight through
  // mirrors the noise rotation vertically and the two backends compute
  // different AO for the same surface point. v_texCoord * dimensions is
  // gl_FragCoord.xy exactly, on both backends.
  //
  // u_tileOffset lifts that tile-local coordinate to a full-image one so the
  // dither phase is continuous across a tiled export's stitch — see the GLSL
  // shader for the reasoning.
  let angle = ign(input.v_texCoord * vec2f(textureDimensions(u_depth)) + params.u_tileOffset) * 6.2831853;
  let randVec = vec3f(cos(angle), sin(angle), 0.0);
  let T = normalize(randVec - N * dot(randVec, N));
  let B = cross(N, T);

  var occlusion = 0.0;
  for (var i = 0; i < 12; i++) {
    let k = KERNEL[i];
    let samplePos = P + (T * k.x + B * k.y + N * k.z) * params.u_radius;

    let clip = params.u_viewProj * vec4f(samplePos, 1.0);
    if (clip.w <= 0.0) { continue; }
    // Reprojection uses the SAME formula as GLSL: the mesh vertex stage
    // negates clip Y, so a world point lands on the same texture row on
    // both backends — GL ndc.y=-1 → row 0, and (flipped) WebGPU ndc.y=+1
    // → row 0. v = ndc.y * 0.5 + 0.5 in GL convention either way.
    let ndc = clip.xy / clip.w;
    let uv = ndc * 0.5 + 0.5;
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) { continue; }

    if (textureSampleLevel(u_depth, u_sampler, uv, 0.0).r <= 0.0) { continue; }
    let gbufPos = textureSampleLevel(u_positionEmission, u_sampler, uv, 0.0).rgb;
    let gbufDist = select(length(gbufPos - params.u_cameraPos), dot(params.u_cameraPos - gbufPos, params.u_orthoView), dot(params.u_orthoView, params.u_orthoView) > 0.5);
    let sampleDist = select(length(samplePos - params.u_cameraPos), dot(params.u_cameraPos - samplePos, params.u_orthoView), dot(params.u_orthoView, params.u_orthoView) > 0.5);

    if (gbufDist < sampleDist - 0.02) {
      occlusion += smoothstep(0.0, 1.0, params.u_radius / max(abs(gbufDist - sampleDist), 0.0001));
    }
  }

  let ao = pow(max(1.0 - occlusion / 12.0, 0.0), 1.5);
  return vec4f(ao, ao, ao, 1.0);
}
`
}

function ssrGLSL() {
  return `#version 300 es
precision highp float;

uniform sampler2D u_litColor;
uniform sampler2D u_albedoMetallic;
uniform sampler2D u_normalRoughness;
uniform sampler2D u_positionEmission;
uniform sampler2D u_depth;
uniform sampler2D u_planarReflection;

uniform mat4 u_viewProj;
uniform mat4 u_reflectionViewProj;
uniform vec3 u_cameraPos;
uniform vec3 u_orthoView;
uniform float u_reflStrength;
uniform vec3 u_planePoint;
uniform vec3 u_planeNormal;
uniform int u_planarEnabled;

in vec2 v_texCoord;
out vec4 fragColor;

// Local SSR has no roughness convolution, so ray hits on moderately rough
// materials become discrete depth bands. Above this point the environment
// fallback is both smoother and more physically plausible.
const float MAX_SSR_ROUGHNESS = 0.3;
const float HIT_THICKNESS = 0.001;
const int REFINEMENT_STEPS = 6;

vec3 fresnelSchlick(float cosTheta, vec3 F0) {
  return F0 + (1.0 - F0) * pow(clamp(1.0 - cosTheta, 0.0, 1.0), 5.0);
}

vec3 samplePlanarReflection(vec2 uv, float roughness) {
  vec2 texel = 1.0 / vec2(textureSize(u_planarReflection, 0));
  float spread = roughness * roughness * 12.0;
  vec2 dx = vec2(texel.x * spread, 0.0);
  vec2 dy = vec2(0.0, texel.y * spread);
  vec3 color = texture(u_planarReflection, uv).rgb * 4.0;
  color += texture(u_planarReflection, uv + dx).rgb;
  color += texture(u_planarReflection, uv - dx).rgb;
  color += texture(u_planarReflection, uv + dy).rgb;
  color += texture(u_planarReflection, uv - dy).rgb;
  return color / 8.0;
}

void main() {
  vec4 lit = texture(u_litColor, v_texCoord);
  vec4 nr = texture(u_normalRoughness, v_texCoord);
  float roughness = clamp(nr.a, 0.045, 1.0);
  float centerDepth = texture(u_depth, v_texCoord).r;

  if (centerDepth <= 0.0) {
    fragColor = lit;
    return;
  }

  vec3 N = normalize(nr.rgb * 2.0 - 1.0);
  vec3 P = texture(u_positionEmission, v_texCoord).rgb;
  float planarDistance = abs(dot(P - u_planePoint, u_planeNormal));
  if (u_planarEnabled == 1
      && planarDistance < 0.025
      && abs(dot(N, u_planeNormal)) > 0.9) {
    vec4 reflectionClip = u_reflectionViewProj * vec4(P, 1.0);
    if (reflectionClip.w <= 0.0) {
      fragColor = lit;
      return;
    }
    vec2 reflectionUV = reflectionClip.xy / reflectionClip.w * 0.5 + 0.5;
    if (reflectionUV.x <= 0.0 || reflectionUV.x >= 1.0
        || reflectionUV.y <= 0.0 || reflectionUV.y >= 1.0) {
      fragColor = lit;
      return;
    }
    vec4 planarAM = texture(u_albedoMetallic, v_texCoord);
    vec3 planarV = (dot(u_orthoView, u_orthoView) > 0.5 ? u_orthoView : normalize(u_cameraPos - P));
    vec3 planarF0 = mix(vec3(0.04), planarAM.rgb, planarAM.a);
    vec3 planarF = fresnelSchlick(max(dot(N, planarV), 0.0), planarF0);
    vec3 reflection = samplePlanarReflection(reflectionUV, roughness);
    fragColor = vec4(lit.rgb + reflection * planarF * u_reflStrength, lit.a);
    return;
  }
  vec3 V = (dot(u_orthoView, u_orthoView) > 0.5 ? u_orthoView : normalize(u_cameraPos - P));
  vec3 R = reflect(-V, N);

  // Exponentially growing march along the reflection ray
  vec3 rayPos = P + N * 0.03;
  float stepSize = 0.1;
  bool hit = false;
  vec2 hitUV = vec2(0.0);
  bool previousDepthValid = false;
  float previousDepthDelta = 0.0;

  if (roughness < MAX_SSR_ROUGHNESS) {
    for (int i = 0; i < 24; i++) {
      vec3 prev = rayPos;
      rayPos += R * stepSize;

      vec4 clip = u_viewProj * vec4(rayPos, 1.0);
      if (clip.w <= 0.0) { break; }
      vec2 uv = clip.xy / clip.w * 0.5 + 0.5;
      if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) { break; }

      float sceneDepth = texture(u_depth, uv).r;
      if (sceneDepth > 0.0) {
        float rayDepth = clip.z / clip.w * 0.5 + 0.5;
        float depthDelta = rayDepth - sceneDepth;
        bool crossedSurface = previousDepthValid && previousDepthDelta <= 0.0 && depthDelta > 0.0;
        if (crossedSurface) {
          // Binary refinement between prev and rayPos
          vec3 lo = prev;
          vec3 hi = rayPos;
          bool bracketValid = true;
          for (int r = 0; r < REFINEMENT_STEPS; r++) {
            vec3 mid = (lo + hi) * 0.5;
            vec4 mclip = u_viewProj * vec4(mid, 1.0);
            vec2 muv = mclip.xy / mclip.w * 0.5 + 0.5;
            float midDepth = mclip.z / mclip.w * 0.5 + 0.5;
            float sampledDepth = texture(u_depth, muv).r;
            if (sampledDepth <= 0.0) {
              bracketValid = false;
              break;
            }
            if (midDepth > sampledDepth) { hi = mid; } else { lo = mid; }
          }
          vec3 hitPos = (lo + hi) * 0.5;
          vec4 fclip = u_viewProj * vec4(hitPos, 1.0);
          hitUV = fclip.xy / fclip.w * 0.5 + 0.5;
          float hitSceneDepth = texture(u_depth, hitUV).r;
          float hitRayDepth = fclip.z / fclip.w * 0.5 + 0.5;
          float hitDepthDelta = abs(hitRayDepth - hitSceneDepth);
          vec3 hitSurfacePos = texture(u_positionEmission, hitUV).rgb;
          float hitWorldDistance = length(hitSurfacePos - hitPos);
          float hitWorldThickness = max(0.03, (dot(u_orthoView, u_orthoView) > 0.5 ? dot(u_cameraPos - hitSurfacePos, u_orthoView) : length(hitSurfacePos - u_cameraPos)) * 0.003);
          vec3 hitNormal = normalize(texture(u_normalRoughness, hitUV).rgb * 2.0 - 1.0);
          if (bracketValid && hitSceneDepth > 0.0
              && hitDepthDelta <= HIT_THICKNESS
              && hitWorldDistance <= hitWorldThickness
              && dot(hitNormal, -R) > 0.05) {
            hit = true;
            break;
          }
        }
        previousDepthDelta = depthDelta;
        previousDepthValid = true;
      } else {
        previousDepthValid = false;
      }

      stepSize *= 1.35;
    }
  }

  vec3 reflColor;
  float edgeFade = 1.0;
  if (hit) {
    reflColor = texture(u_litColor, hitUV).rgb;
    vec2 edge = min(hitUV, 1.0 - hitUV);
    edgeFade = smoothstep(0.0, 0.1, min(edge.x, edge.y));
  } else {
    fragColor = lit;
    return;
  }

  vec3 F0 = mix(vec3(0.04), texture(u_albedoMetallic, v_texCoord).rgb, texture(u_albedoMetallic, v_texCoord).a);
  vec3 F = fresnelSchlick(max(dot(N, V), 0.0), F0);
  float roughFade = hit ? 1.0 - roughness / MAX_SSR_ROUGHNESS : 1.0;

  fragColor = vec4(lit.rgb + reflColor * F * roughFade * edgeFade * u_reflStrength, lit.a);
}
`
}

function ssrWGSL() {
  return `struct SSRUniforms {
  u_viewProj: mat4x4f,
  u_reflectionViewProj: mat4x4f,
  u_cameraPos: vec3f,
  u_reflStrength: f32,
  u_planePoint: vec3f,
  u_planarEnabled: i32,
  u_planeNormal: vec3f,
  _pad0: f32,
  u_orthoView: vec3f,
}

@group(0) @binding(0) var u_litColor: texture_2d<f32>;
@group(0) @binding(1) var u_albedoMetallic: texture_2d<f32>;
@group(0) @binding(2) var u_normalRoughness: texture_2d<f32>;
@group(0) @binding(3) var u_positionEmission: texture_2d<f32>;
@group(0) @binding(4) var u_depth: texture_2d<f32>;
@group(0) @binding(5) var u_planarReflection: texture_2d<f32>;
@group(0) @binding(6) var u_sampler: sampler;
@group(0) @binding(7) var<uniform> params: SSRUniforms;

struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) v_texCoord: vec2f,
}

// Local SSR has no roughness convolution, so ray hits on moderately rough
// materials become discrete depth bands. Above this point the environment
// fallback is both smoother and more physically plausible.
const MAX_SSR_ROUGHNESS: f32 = 0.3;
const HIT_THICKNESS: f32 = 0.001;
const REFINEMENT_STEPS: i32 = 6;

fn fresnelSchlick(cosTheta: f32, F0: vec3f) -> vec3f {
  return F0 + (1.0 - F0) * pow(clamp(1.0 - cosTheta, 0.0, 1.0), 5.0);
}

fn samplePlanarReflection(uv: vec2f, roughness: f32) -> vec3f {
  let texel = 1.0 / vec2f(textureDimensions(u_planarReflection));
  let spread = roughness * roughness * 12.0;
  let dx = vec2f(texel.x * spread, 0.0);
  let dy = vec2f(0.0, texel.y * spread);
  var color = textureSampleLevel(u_planarReflection, u_sampler, uv, 0.0).rgb * 4.0;
  color += textureSampleLevel(u_planarReflection, u_sampler, uv + dx, 0.0).rgb;
  color += textureSampleLevel(u_planarReflection, u_sampler, uv - dx, 0.0).rgb;
  color += textureSampleLevel(u_planarReflection, u_sampler, uv + dy, 0.0).rgb;
  color += textureSampleLevel(u_planarReflection, u_sampler, uv - dy, 0.0).rgb;
  return color / 8.0;
}

@fragment
fn fs_main(input: VertexOutput) -> @location(0) vec4f {
  // textureSampleLevel throughout: sampling occurs after non-uniform
  // returns and inside divergent loops. Reprojection uses the same uv
  // formula as GLSL — see the SSAO shader for the derivation.
  let uv0 = input.v_texCoord;
  let litUV = vec2f(uv0.x, 1.0 - uv0.y);
  let lit = textureSampleLevel(u_litColor, u_sampler, litUV, 0.0);
  let nr = textureSampleLevel(u_normalRoughness, u_sampler, uv0, 0.0);
  let roughness = clamp(nr.a, 0.045, 1.0);
  let centerDepth = textureSampleLevel(u_depth, u_sampler, uv0, 0.0).r;

  if (centerDepth <= 0.0) {
    return lit;
  }

  let N = normalize(nr.rgb * 2.0 - 1.0);
  let P = textureSampleLevel(u_positionEmission, u_sampler, uv0, 0.0).rgb;
  let planarDistance = abs(dot(P - params.u_planePoint, params.u_planeNormal));
  if (params.u_planarEnabled == 1
      && planarDistance < 0.025
      && abs(dot(N, params.u_planeNormal)) > 0.9) {
    let reflectionClip = params.u_reflectionViewProj * vec4f(P, 1.0);
    if (reflectionClip.w <= 0.0) {
      return lit;
    }
    var reflectionUV = reflectionClip.xy / reflectionClip.w * 0.5 + 0.5;
    reflectionUV.y = 1.0 - reflectionUV.y;
    if (reflectionUV.x <= 0.0 || reflectionUV.x >= 1.0
        || reflectionUV.y <= 0.0 || reflectionUV.y >= 1.0) {
      return lit;
    }
    let planarAM = textureSampleLevel(u_albedoMetallic, u_sampler, uv0, 0.0);
    let planarV = select(normalize(params.u_cameraPos - P), params.u_orthoView, dot(params.u_orthoView, params.u_orthoView) > 0.5);
    let planarF0 = mix(vec3f(0.04), planarAM.rgb, planarAM.a);
    let planarF = fresnelSchlick(max(dot(N, planarV), 0.0), planarF0);
    let reflection = samplePlanarReflection(reflectionUV, roughness);
    return vec4f(lit.rgb + reflection * planarF * params.u_reflStrength, lit.a);
  }
  let V = select(normalize(params.u_cameraPos - P), params.u_orthoView, dot(params.u_orthoView, params.u_orthoView) > 0.5);
  let R = reflect(-V, N);

  var rayPos = P + N * 0.03;
  var stepSize = 0.1;
  var hit = false;
  var hitUV = vec2f(0.0);
  var previousDepthValid = false;
  var previousDepthDelta = 0.0;

  if (roughness < MAX_SSR_ROUGHNESS) {
    for (var i = 0; i < 24; i++) {
      let prev = rayPos;
      rayPos += R * stepSize;

      let clip = params.u_viewProj * vec4f(rayPos, 1.0);
      if (clip.w <= 0.0) { break; }
      let uv = clip.xy / clip.w * 0.5 + 0.5;
      if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) { break; }

      let sceneDepth = textureSampleLevel(u_depth, u_sampler, uv, 0.0).r;
      if (sceneDepth > 0.0) {
        let rayDepth = clip.z / clip.w * 0.5 + 0.5;
        let depthDelta = rayDepth - sceneDepth;
        let crossedSurface = previousDepthValid && previousDepthDelta <= 0.0 && depthDelta > 0.0;
        if (crossedSurface) {
          var lo = prev;
          var hi = rayPos;
          var bracketValid = true;
          for (var r = 0; r < REFINEMENT_STEPS; r++) {
            let mid = (lo + hi) * 0.5;
            let mclip = params.u_viewProj * vec4f(mid, 1.0);
            let muv = mclip.xy / mclip.w * 0.5 + 0.5;
            let midDepth = mclip.z / mclip.w * 0.5 + 0.5;
            let sampledDepth = textureSampleLevel(u_depth, u_sampler, muv, 0.0).r;
            if (sampledDepth <= 0.0) {
              bracketValid = false;
              break;
            }
            if (midDepth > sampledDepth) { hi = mid; } else { lo = mid; }
          }
          let hitPos = (lo + hi) * 0.5;
          let fclip = params.u_viewProj * vec4f(hitPos, 1.0);
          hitUV = fclip.xy / fclip.w * 0.5 + 0.5;
          let hitSceneDepth = textureSampleLevel(u_depth, u_sampler, hitUV, 0.0).r;
          let hitRayDepth = fclip.z / fclip.w * 0.5 + 0.5;
          let hitDepthDelta = abs(hitRayDepth - hitSceneDepth);
          let hitSurfacePos = textureSampleLevel(u_positionEmission, u_sampler, hitUV, 0.0).rgb;
          let hitWorldDistance = length(hitSurfacePos - hitPos);
          let hitWorldThickness = max(0.03, select(length(hitSurfacePos - params.u_cameraPos), dot(params.u_cameraPos - hitSurfacePos, params.u_orthoView), dot(params.u_orthoView, params.u_orthoView) > 0.5) * 0.003);
          let hitNormal = normalize(textureSampleLevel(u_normalRoughness, u_sampler, hitUV, 0.0).rgb * 2.0 - 1.0);
          if (bracketValid && hitSceneDepth > 0.0
              && hitDepthDelta <= HIT_THICKNESS
              && hitWorldDistance <= hitWorldThickness
              && dot(hitNormal, -R) > 0.05) {
            hit = true;
            break;
          }
        }
        previousDepthDelta = depthDelta;
        previousDepthValid = true;
      } else {
        previousDepthValid = false;
      }

      stepSize *= 1.35;
    }
  }

  var reflColor = vec3f(0.0);
  var edgeFade = 1.0;
  if (hit) {
    let hitLitUV = vec2f(hitUV.x, 1.0 - hitUV.y);
    reflColor = textureSampleLevel(u_litColor, u_sampler, hitLitUV, 0.0).rgb;
    let edge = min(hitUV, 1.0 - hitUV);
    edgeFade = smoothstep(0.0, 0.1, min(edge.x, edge.y));
  } else {
    return lit;
  }

  let am = textureSampleLevel(u_albedoMetallic, u_sampler, uv0, 0.0);
  let F0 = mix(vec3f(0.04), am.rgb, am.a);
  let F = fresnelSchlick(max(dot(N, V), 0.0), F0);
  let roughFade = select(1.0, 1.0 - roughness / MAX_SSR_ROUGHNESS, hit);

  return vec4f(lit.rgb + reflColor * F * roughFade * edgeFade * params.u_reflStrength, lit.a);
}
`
}

// ---------------------------------------------------------------------------
// WGSL shaders
// ---------------------------------------------------------------------------

// Opaque geometry writes the bottom-up G-buffer. Forward geometry writes
// top-down lit color. Both convert GL clip depth to the WebGPU range.
function meshClipWGSL(topDown) {
  const flip = topDown ? '' : '  output.position.y = -output.position.y;\n'
  return flip + '  output.position.z = (output.position.z + output.position.w) * 0.5;'
}

function meshVertexWGSL(shadows, topDown) {
  return `struct Uniforms {
  u_modelMatrix: mat4x4f,
  u_viewMatrix: mat4x4f,
  u_projectionMatrix: mat4x4f,
  u_normalMatrix: mat4x4f,
  u_meshTexWidth: i32,
}

@group(0) @binding(0) var<uniform> uniforms: Uniforms;
@group(0) @binding(1) var u_positions: texture_2d<f32>;
@group(0) @binding(2) var u_normals: texture_2d<f32>;
@group(0) @binding(3) var u_uvs: texture_2d<f32>;

struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) v_worldPos: vec3f,
  @location(1) v_worldNormal: vec3f,
  @location(2) v_texCoord: vec2f,${shadows ? '\n  @location(3) v_facet: vec3f,' : ''}
}
${shadows ? FACET_VERTEX_WGSL : ''}
@vertex
fn vs_main(@builtin(vertex_index) vertexIndex: u32) -> VertexOutput {
  let idx = i32(vertexIndex);
  let x = idx % uniforms.u_meshTexWidth;
  let y = idx / uniforms.u_meshTexWidth;
  let texCoord = vec2i(x, y);

  let pos = textureLoad(u_positions, texCoord, 0).xyz;
  let norm = textureLoad(u_normals, texCoord, 0).xyz;
  let uv = textureLoad(u_uvs, texCoord, 0).xy;

  let worldPos = uniforms.u_modelMatrix * vec4f(pos, 1.0);

  var output: VertexOutput;
  output.v_worldPos = worldPos.xyz;
  output.v_worldNormal = normalize((uniforms.u_normalMatrix * vec4f(norm, 0.0)).xyz);
  output.v_texCoord = uv;${shadows ? '\n  output.v_facet = facetNormal(uniforms.u_modelMatrix, idx);' : ''}
  output.position = uniforms.u_projectionMatrix * uniforms.u_viewMatrix * worldPos;
${meshClipWGSL(topDown)}
  return output;
}
`
}

function meshFragmentWGSL(shadows) {
  return `struct MaterialUniforms {
  u_baseColor: vec4f,
  u_metallic: f32,
  u_roughness: f32,
  u_emissionStrength: f32,
  u_hasAlbedoTexture: i32,
  u_uvScale: vec2f,
  u_uvOffset: vec2f,
  u_clipPlane: vec4f,
  u_clipEnabled: i32,
  u_extendedColor: f32,
  u_planeEdges: vec4f,
  u_planeBounds: vec4f,
}
${SCENE_SURFACE_WGSL}

// Bindings 0-3 belong to the vertex stage (transform uniforms + geometry
// textures). WebGPU merges both stages' bindings into one @group(0) layout,
// so the fragment stage starts at 4 — colliding indices with different
// resource kinds (texture vs sampler) fail pipeline creation, and colliding
// same-kind indices silently drop one side's binding.
@group(0) @binding(4) var<uniform> material: MaterialUniforms;
@group(0) @binding(5) var u_albedoTexture: texture_2d<f32>;
@group(0) @binding(6) var u_sampler: sampler;

struct FragmentInput {
  @location(0) v_worldPos: vec3f,
  @location(1) v_worldNormal: vec3f,
  @location(2) v_texCoord: vec2f,${shadows ? '\n  @location(3) v_facet: vec3f,' : ''}
}

struct GBufferOutput {
  @location(0) albedoMetallic: vec4f,
  @location(1) normalRoughness: vec4f,
  @location(2) positionEmission: vec4f,
  @location(3) depth: ${shadows ? 'vec2f' : 'f32'},
}
${shadows ? shadowReadingWGSL(7) : ''}
@fragment
fn fs_main(input: FragmentInput, @builtin(position) fragCoord: vec4f) -> GBufferOutput {
  if (material.u_planeBounds.z > 0.0) {
    let p = fragCoord.xy - material.u_planeBounds.xy;
    let d = vec2f(dot(p, material.u_planeEdges.xy), dot(p, material.u_planeEdges.zw));
    if (min(d.x, d.y) < -material.u_planeBounds.z || max(d.x, d.y) >= material.u_planeBounds.z) { discard; }
  }
  if (material.u_clipEnabled == 1 && dot(vec4f(input.v_worldPos, 1.0), material.u_clipPlane) < 0.0001) {
    discard;
  }

  var albedo = material.u_baseColor.rgb;
  if (material.u_hasAlbedoTexture == 1) {
    let sampleUV = fract(input.v_texCoord * material.u_uvScale + material.u_uvOffset);
    let pixel = textureSample(u_albedoTexture, u_sampler, sampleUV);
    if (material.u_extendedColor > 0.5) {
      albedo *= nmSceneLinear(pixel);
    } else {
      albedo *= pixel.rgb;
    }
  }

  let normal = normalize(input.v_worldNormal);

  var output: GBufferOutput;
  output.albedoMetallic = vec4f(albedo, material.u_metallic);
  output.normalRoughness = vec4f(normal * 0.5 + 0.5, material.u_roughness);
  output.positionEmission = vec4f(input.v_worldPos, material.u_emissionStrength);
  // Reserve zero for sky, matching volume hits without changing hardware depth.
  output.depth = ${shadows ? 'vec2f(max(fragCoord.z, 1e-6), shadowShares(input.v_worldPos, normal, normalize(input.v_facet)))' : 'max(fragCoord.z, 1e-6)'};
  return output;
}
`
}

function instancedMeshVertexWGSL(shadows, topDown) {
  return `struct InstancedUniforms {
  u_viewMatrix: mat4x4f,
  u_projectionMatrix: mat4x4f,
  u_meshTexWidth: i32,
  u_instanceOffset: i32,
  u_instancesPerRow: i32,
  _pad0: i32,
}

@group(0) @binding(0) var<uniform> uniforms: InstancedUniforms;
@group(0) @binding(1) var u_positions: texture_2d<f32>;
@group(0) @binding(2) var u_normals: texture_2d<f32>;
@group(0) @binding(3) var u_uvs: texture_2d<f32>;
@group(0) @binding(4) var u_instanceData: texture_2d<f32>;

struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) v_worldPos: vec3f,
  @location(1) v_worldNormal: vec3f,
  @location(2) v_texCoord: vec2f,
  @location(3) @interpolate(flat) v_colorEmission: vec4f,
  @location(4) @interpolate(flat) v_metallicRoughness: vec4f,
  @location(5) @interpolate(flat) v_uvTransform: vec4f,${shadows ? '\n  @location(6) v_facet: vec3f,' : ''}
}
${shadows ? FACET_VERTEX_WGSL : ''}
@vertex
fn vs_main(
  @builtin(vertex_index) vertexIndex: u32,
  @builtin(instance_index) instanceIndex: u32
) -> VertexOutput {
  let idx = i32(vertexIndex);
  let x = idx % uniforms.u_meshTexWidth;
  let y = idx / uniforms.u_meshTexWidth;
  let texCoord = vec2i(x, y);

  let pos = textureLoad(u_positions, texCoord, 0).xyz;
  let norm = textureLoad(u_normals, texCoord, 0).xyz;
  let uv = textureLoad(u_uvs, texCoord, 0).xy;

  let instIdx = uniforms.u_instanceOffset + i32(instanceIndex);
  let instRow = instIdx / uniforms.u_instancesPerRow;
  let instCol = (instIdx % uniforms.u_instancesPerRow) * 12;

  let modelMatrix = mat4x4f(
    textureLoad(u_instanceData, vec2i(instCol + 0, instRow), 0),
    textureLoad(u_instanceData, vec2i(instCol + 1, instRow), 0),
    textureLoad(u_instanceData, vec2i(instCol + 2, instRow), 0),
    textureLoad(u_instanceData, vec2i(instCol + 3, instRow), 0)
  );
  let normalMatrix = mat4x4f(
    textureLoad(u_instanceData, vec2i(instCol + 4, instRow), 0),
    textureLoad(u_instanceData, vec2i(instCol + 5, instRow), 0),
    textureLoad(u_instanceData, vec2i(instCol + 6, instRow), 0),
    textureLoad(u_instanceData, vec2i(instCol + 7, instRow), 0)
  );

  let worldPos = modelMatrix * vec4f(pos, 1.0);

  var output: VertexOutput;
  output.v_worldPos = worldPos.xyz;
  output.v_worldNormal = normalize((normalMatrix * vec4f(norm, 0.0)).xyz);
  output.v_texCoord = uv;${shadows ? '\n  output.v_facet = facetNormal(modelMatrix, idx);' : ''}
  output.v_colorEmission = textureLoad(u_instanceData, vec2i(instCol + 8, instRow), 0);
  output.v_metallicRoughness = textureLoad(u_instanceData, vec2i(instCol + 9, instRow), 0);
  output.v_uvTransform = textureLoad(u_instanceData, vec2i(instCol + 10, instRow), 0);
  output.position = uniforms.u_projectionMatrix * uniforms.u_viewMatrix * worldPos;
${meshClipWGSL(topDown)}
  return output;
}
`
}

function instancedMeshFragmentWGSL(shadows) {
  return `struct InstancedMaterialUniforms {
  u_clipPlane: vec4f,
  u_hasAlbedoTexture: i32,
  u_clipEnabled: i32,
  u_extendedColor: f32,
  _pad1: i32,
}
${SCENE_SURFACE_WGSL}

// Bindings 0-4 belong to the vertex stage (view/projection uniforms, geometry
// textures, and the per-scene instance data texture).
@group(0) @binding(5) var<uniform> material: InstancedMaterialUniforms;
@group(0) @binding(6) var u_albedoTexture: texture_2d<f32>;
@group(0) @binding(7) var u_sampler: sampler;

struct FragmentInput {
  @location(0) v_worldPos: vec3f,
  @location(1) v_worldNormal: vec3f,
  @location(2) v_texCoord: vec2f,
  @location(3) @interpolate(flat) v_colorEmission: vec4f,
  @location(4) @interpolate(flat) v_metallicRoughness: vec4f,
  @location(5) @interpolate(flat) v_uvTransform: vec4f,${shadows ? '\n  @location(6) v_facet: vec3f,' : ''}
}

struct GBufferOutput {
  @location(0) albedoMetallic: vec4f,
  @location(1) normalRoughness: vec4f,
  @location(2) positionEmission: vec4f,
  @location(3) depth: ${shadows ? 'vec2f' : 'f32'},
}
${shadows ? shadowReadingWGSL(8) : ''}
@fragment
fn fs_main(input: FragmentInput, @builtin(position) fragCoord: vec4f) -> GBufferOutput {
  if (material.u_clipEnabled == 1 && dot(vec4f(input.v_worldPos, 1.0), material.u_clipPlane) < 0.0001) {
    discard;
  }

  var albedo = input.v_colorEmission.rgb;
  if (material.u_hasAlbedoTexture == 1) {
    let sampleUV = fract(input.v_texCoord * input.v_uvTransform.xy + input.v_uvTransform.zw);
    let pixel = textureSample(u_albedoTexture, u_sampler, sampleUV);
    if (material.u_extendedColor > 0.5) {
      albedo *= nmSceneLinear(pixel);
    } else {
      albedo *= pixel.rgb;
    }
  }

  let normal = normalize(input.v_worldNormal);

  var output: GBufferOutput;
  output.albedoMetallic = vec4f(albedo, input.v_metallicRoughness.x);
  output.normalRoughness = vec4f(normal * 0.5 + 0.5, input.v_metallicRoughness.y);
  output.positionEmission = vec4f(input.v_worldPos, input.v_colorEmission.a);
  // Reserve zero for sky, matching volume hits without changing hardware depth.
  output.depth = ${shadows ? 'vec2f(max(fragCoord.z, 1e-6), shadowShares(input.v_worldPos, normal, normalize(input.v_facet)))' : 'max(fragCoord.z, 1e-6)'};
  return output;
}
`
}

function deferredLightingWGSL(numLights, gi, shadow) {
  return `const NUM_LIGHTS: u32 = ${numLights}u;
const PI: f32 = 3.14159265359;

// lightType: 0 = point, 1 = directional, 2 = spot
struct Light {
  position: vec3f,
  intensity: f32,
  color: vec3f,
  lightType: f32,
  direction: vec3f,
  cosInner: f32,
  cosOuter: f32,
  falloff: f32,
  _pad0: f32,
  _pad1: f32,
}

struct SceneUniforms {
  u_cameraPos: vec3f,
  u_ssaoStrength: f32,
  u_skyColor: vec3f,
  u_envIntensity: f32,
  u_groundColor: vec3f,
  u_fogMode: f32,
  u_backgroundColor: vec3f,
  u_probeEnabled: f32,
  u_fogColor: vec3f,
  u_probeCapture: f32,
  u_fogDistanceMode: f32,
  u_fogNear: f32,
  u_fogFar: f32,
  u_fogDensity: f32,
  u_viewMatrix: mat4x4f,
  u_orthoView: vec3f,
  u_lights: array<Light, ${numLights}>,
}

@group(0) @binding(0) var<uniform> scene: SceneUniforms;
@group(0) @binding(1) var u_albedoMetallic: texture_2d<f32>;
@group(0) @binding(2) var u_normalRoughness: texture_2d<f32>;
@group(0) @binding(3) var u_positionEmission: texture_2d<f32>;
@group(0) @binding(4) var u_depth: texture_2d<f32>;
@group(0) @binding(5) var u_ssao: texture_2d<f32>;
@group(0) @binding(6) var u_envTexture: texture_2d<f32>;
@group(0) @binding(7) var u_reflectionProbe: texture_cube<f32>;
@group(0) @binding(8) var u_sampler: sampler;
// The probe has its own sampler because WebGL2 filters a cube texture
// linearly and every other input of this pass with nearest.
@group(0) @binding(9) var u_probeSampler: sampler;
${gi.declarations}${shadow.declarations}
struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) v_texCoord: vec2f,
}

fn distributionGGX(N: vec3f, H: vec3f, roughness: f32) -> f32 {
  let a = roughness * roughness;
  let a2 = a * a;
  let NdotH = max(dot(N, H), 0.0);
  let NdotH2 = NdotH * NdotH;
  let denom = NdotH2 * (a2 - 1.0) + 1.0;
  return a2 / (PI * denom * denom);
}

fn geometrySchlickGGX(NdotV: f32, roughness: f32) -> f32 {
  let r = roughness + 1.0;
  let k = (r * r) / 8.0;
  return NdotV / (NdotV * (1.0 - k) + k);
}

fn geometrySmith(N: vec3f, V: vec3f, L: vec3f, roughness: f32) -> f32 {
  let NdotV = max(dot(N, V), 0.0);
  let NdotL = max(dot(N, L), 0.0);
  return geometrySchlickGGX(NdotV, roughness) * geometrySchlickGGX(NdotL, roughness);
}

fn fresnelSchlick(cosTheta: f32, F0: vec3f) -> vec3f {
  return F0 + (1.0 - F0) * pow(clamp(1.0 - cosTheta, 0.0, 1.0), 5.0);
}

// Equirectangular lookup for the DSL-surface environment. Pipeline surfaces
// hold row 0 at the bottom of the image on both backends (the surface()
// material samples them with no flip and matches GLSL byte for byte), so
// v = 1 is the top row: straight up samples the top of the 2D program. This
// must stay identical to the GLSL equirectUV.
fn equirectUV(d: vec3f) -> vec2f {
  return vec2f(atan2(d.z, d.x) / 6.2831853 + 0.5, 1.0 - acos(clamp(d.y, -1.0, 1.0)) / 3.14159265);
}

fn environmentTangent(direction: vec3f) -> vec3f {
  let up = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(direction.y) < 0.999);
  return normalize(cross(up, direction));
}

fn sampleEnvironmentDiffuse(normal: vec3f) -> vec3f {
  let tangent = environmentTangent(normal);
  let bitangent = cross(normal, tangent);
  let spread = 0.65;
  var color = textureSampleLevel(u_envTexture, u_sampler, equirectUV(normal), 0.0).rgb * 2.0;
  color += textureSampleLevel(u_envTexture, u_sampler, equirectUV(normalize(normal + tangent * spread)), 0.0).rgb;
  color += textureSampleLevel(u_envTexture, u_sampler, equirectUV(normalize(normal - tangent * spread)), 0.0).rgb;
  color += textureSampleLevel(u_envTexture, u_sampler, equirectUV(normalize(normal + bitangent * spread)), 0.0).rgb;
  color += textureSampleLevel(u_envTexture, u_sampler, equirectUV(normalize(normal - bitangent * spread)), 0.0).rgb;
  return color / 6.0;
}

fn specularDirection(index: i32, alpha2: f32) -> vec3f {
  let u = (f32(index) + 0.5) / 128.0;
  let phi = f32(index) * 2.39996323;
  let cosTheta = sqrt((1.0 - u) / (1.0 + (alpha2 - 1.0) * u));
  let sinTheta = sqrt(max(0.0, 1.0 - cosTheta * cosTheta));
  let h = vec3f(cos(phi) * sinTheta, sin(phi) * sinTheta, cosTheta);
  return 2.0 * h.z * h - vec3f(0.0, 0.0, 1.0);
}

fn specularSolidAngle(cosTheta: f32, alpha2: f32) -> f32 {
  let nDotH2 = (cosTheta + 1.0) * 0.5;
  let denominator = nDotH2 * (alpha2 - 1.0) + 1.0;
  let distribution = alpha2 / (PI * denominator * denominator);
  return 4.0 / (128.0 * distribution);
}

fn sampleEnvironmentSpecular(direction: vec3f, roughness: f32) -> vec3f {
  let tangent = environmentTangent(direction);
  let bitangent = cross(direction, tangent);
  let alpha2 = pow(roughness, 4.0);
  let dimensions = vec2f(textureDimensions(u_envTexture, 0));
  var color = vec3f(0.0);
  var weight = 0.0;
  for (var i = 0; i < 128; i++) {
    let local = specularDirection(i, alpha2);
    if (local.z <= 0.0) { continue; }
    let sampleDirection = tangent * local.x + bitangent * local.y + direction * local.z;
    let latitude = sqrt(max(0.0, 1.0 - sampleDirection.y * sampleDirection.y));
    let texelAngle = 2.0 * PI * PI * max(latitude, 1.0 / dimensions.y)
      / (dimensions.x * dimensions.y);
    let lod = max(0.0, 0.5 * log2(specularSolidAngle(local.z, alpha2) / texelAngle) + 1.0);
    color += textureSampleLevel(u_envTexture, u_sampler, equirectUV(sampleDirection), lod).rgb * local.z;
    weight += local.z;
  }
  return color / max(weight, 0.0001);
}

fn sampleReflectionProbe(direction: vec3f, roughness: f32) -> vec4f {
  let tangent = environmentTangent(direction);
  let bitangent = cross(direction, tangent);
  let alpha2 = pow(roughness, 4.0);
  let size = f32(textureDimensions(u_reflectionProbe, 0).x);
  var color = vec4f(0.0);
  var weight = 0.0;
  for (var i = 0; i < 128; i++) {
    let local = specularDirection(i, alpha2);
    if (local.z <= 0.0) { continue; }
    let sampleDirection = tangent * local.x + bitangent * local.y + direction * local.z;
    let major = max(abs(sampleDirection.x), max(abs(sampleDirection.y), abs(sampleDirection.z)));
    let texelAngle = 4.0 * major * major * major / (size * size);
    let lod = max(0.0, 0.5 * log2(specularSolidAngle(local.z, alpha2) / texelAngle) + 1.0);
    color += textureSampleLevel(u_reflectionProbe, u_probeSampler, sampleDirection, lod) * local.z;
    weight += local.z;
  }
  return color / max(weight, 0.0001);
}

@fragment
fn fs_main(input: VertexOutput) -> @location(0) vec4f {
  // A fullscreen pass stores its rows flipped against the G-buffer, whose rows
  // the mesh vertex stage puts in WebGL2's order, and each reader of a 2D
  // target inverts v to compensate. A probe face has no such reader: it is
  // sampled by direction, so a capture reads the G-buffer row it writes and
  // the face keeps the G-buffer's rows, as it does on WebGL2.
  var gbufferUV = input.v_texCoord;
  if (scene.u_probeCapture > 0.5) {
    gbufferUV.y = 1.0 - gbufferUV.y;
  }
  let depth = textureSampleLevel(u_depth, u_sampler, gbufferUV, 0.0).r;
  if (depth <= 0.0) {${gi.miss}
    if (scene.u_probeCapture > 0.5) { return vec4f(0.0); }
    return vec4f(scene.u_backgroundColor, 1.0);
  }
  let albedoMetallic = textureSampleLevel(u_albedoMetallic, u_sampler, gbufferUV, 0.0);
  let normalRoughness = textureSampleLevel(u_normalRoughness, u_sampler, gbufferUV, 0.0);
  let positionEmission = textureSampleLevel(u_positionEmission, u_sampler, gbufferUV, 0.0);

  let albedo = albedoMetallic.rgb;
  let metallic = clamp(albedoMetallic.a, 0.0, 1.0);
  let normal = normalize(${ownOption(gi, 'normal') ?? 'normalRoughness.rgb * 2.0 - 1.0'});
  let roughness = clamp(normalRoughness.a, 0.045, 1.0);
  let worldPos = ${ownOption(gi, 'place') ?? 'positionEmission.rgb'};
  ${gi.emission ? 'var' : 'let'} emission = positionEmission.a;${gi.emission}

  let V = ${ownOption(gi, 'view') ?? 'select(normalize(scene.u_cameraPos - worldPos), scene.u_orthoView, dot(scene.u_orthoView, scene.u_orthoView) > 0.5)'};
  let F0 = mix(vec3f(0.04), albedo, metallic);

  var Lo = vec3f(0.0);${gi.diffuse}${shadow.shares}

  for (var i: u32 = 0u; i < NUM_LIGHTS; i++) {
    let light = scene.u_lights[i];
    if (light.intensity <= 0.0) { continue; }
    var L: vec3f;
    var attenuation: f32;
    if (light.lightType > 0.5 && light.lightType < 1.5) {
      // Directional: no distance falloff
      let dirLen = length(light.direction);
      if (dirLen <= 0.0) { continue; }
      L = -light.direction / dirLen;
      attenuation = light.intensity;
    } else {
      // Point and spot: inverse-square falloff from a position
      let toLight = light.position - worldPos;
      let dist = length(toLight);
      if (dist <= 0.0) { continue; }
      L = toLight / dist;
      attenuation = light.intensity / (1.0 + max(light.falloff, 0.0) * dist * dist);
      if (light.lightType > 1.5) {
        // Spot: cone factor between outer and inner cosines
        let dirLen = length(light.direction);
        if (dirLen <= 0.0) { continue; }
        let cosAngle = dot(-L, light.direction / dirLen);
        if (light.cosOuter < light.cosInner) {
          attenuation *= smoothstep(light.cosOuter, light.cosInner, cosAngle);
        } else {
          attenuation *= step(light.cosInner, cosAngle);
        }
      }
    }
    let halfVec = V + L;
    let halfLen = length(halfVec);
    var H = normal;
    if (halfLen > 0.0) {
      H = halfVec / halfLen;
    }
    let radiance = light.color * attenuation${shadow.share};

    let NDF = distributionGGX(normal, H, roughness);
    let G = geometrySmith(normal, V, L, roughness);
    let F = fresnelSchlick(max(dot(H, V), 0.0), F0);

    let numerator = NDF * G * F;
    let denominator = 4.0 * max(dot(normal, V), 0.0) * max(dot(normal, L), 0.0) + 0.0001;
    let specular = numerator / denominator;

    let kS = F;
    let kD = (1.0 - kS) * (1.0 - metallic);

    let NdotL = max(dot(normal, L), 0.0);
    Lo += (kD * albedo / PI + specular) * radiance * NdotL;${gi.accumulate}
  }

  // Ambient: a DSL-surface environment sampled at the normal when present,
  // else hemisphere sky/ground — either way occluded by SSAO.
  // The SSAO buffer is written by a fullscreen pass, so on WebGPU its rows
  // are stored flipped relative to the G-buffer (which the mesh vertex stage
  // negates into GL row order). Sampling it with the G-buffer's uv applies
  // the occlusion upside down; invert v, the same compensation the SSR
  // shader makes for u_litColor and u_planarReflection.
  let ssaoUV = vec2f(input.v_texCoord.x, 1.0 - input.v_texCoord.y);
  let ao = mix(1.0, textureSampleLevel(u_ssao, u_sampler, ssaoUV, 0.0).r, scene.u_ssaoStrength);
  var ambientLight: vec3f;
  if (scene.u_envIntensity > 0.0) {
    ambientLight = sampleEnvironmentDiffuse(normal) * scene.u_envIntensity;
  } else {
    ambientLight = mix(scene.u_groundColor, scene.u_skyColor, normal.y * 0.5 + 0.5);
  }
  let ambientF = fresnelSchlick(max(dot(normal, V), 0.0), F0);
  let ambientKD = (1.0 - ambientF) * (1.0 - metallic);
  let ambient = ambientLight * albedo * ambientKD * ao;${gi.light}
  var ambientSpecular = vec3f(0.0);
  let R = reflect(-V, normal);
  if (scene.u_probeEnabled > 0.5) {
    let probe = sampleReflectionProbe(R, roughness);
    var probeFallback = scene.u_backgroundColor;
    if (scene.u_envIntensity > 0.0) {
      probeFallback = sampleEnvironmentSpecular(R, roughness) * scene.u_envIntensity;
    }
    ambientSpecular = (probe.rgb + probeFallback * (1.0 - clamp(probe.a, 0.0, 1.0)))
      * ambientF * ao;
  } else if (scene.u_envIntensity > 0.0) {
    ambientSpecular = sampleEnvironmentSpecular(R, roughness)
      * scene.u_envIntensity * ambientF * ao;
  }
  var color = ambient + ambientSpecular + Lo + albedo * emission${gi.sum};

  if (scene.u_fogMode > 0.5 && scene.u_probeCapture <= 0.5) {
    let viewPos = (scene.u_viewMatrix * vec4f(worldPos, 1.0)).xyz;
    var fogDist: f32;
    if (scene.u_fogDistanceMode < 0.5) {
      fogDist = length(viewPos);
    } else if (scene.u_fogDistanceMode < 1.5) {
      fogDist = max(-viewPos.z, 0.0);
    } else {
      fogDist = abs(viewPos.z);
    }
    var fogWeight: f32 = 0.0;
    if (scene.u_fogMode < 1.5) {
      let fogSpan = scene.u_fogFar - scene.u_fogNear;
      if (fogSpan > 0.0) {
        fogWeight = clamp((fogDist - scene.u_fogNear) / fogSpan, 0.0, 1.0);
      }
    } else if (scene.u_fogMode < 2.5) {
      fogWeight = clamp(1.0 - exp(-max(scene.u_fogDensity, 0.0) * fogDist), 0.0, 1.0);
    } else {
      let f = max(scene.u_fogDensity, 0.0) * fogDist;
      fogWeight = clamp(1.0 - exp(-(f * f)), 0.0, 1.0);
    }
    color = mix(color, scene.u_fogColor, fogWeight);
  }

  return vec4f(color, 1.0);
}
`
}
