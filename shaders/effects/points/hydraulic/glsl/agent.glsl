#version 300 es
precision highp float;
precision highp sampler2D;
precision highp int;

uniform float particleDepth;
uniform int particleAdvanced;

// Standard uniforms
uniform vec2 resolution;
uniform float time;

// Hflow parameters
uniform float stride;
uniform float quantize;
uniform float inverse;
uniform float inputWeight;
uniform float fieldActive;

// Input state from pipeline (from pointsEmit)
uniform sampler2D heightTex;
uniform sampler2D inputTex;  // Source texture for gradient descent
uniform sampler2D xyzTex;    // [x, y, z, alive]
uniform sampler2D velTex;    // [vx, vy, vz, seed] in normalized position units per second
uniform sampler2D rgbaTex;   // [r, g, b, a]

// Output state (MRT)
layout(location = 0) out vec4 outXYZ;
layout(location = 1) out vec4 outVel;
layout(location = 2) out vec4 outRGBA;

uniform sampler2D diffuseTex;
uniform float diffuseActive;

vec4 selectedDiffuse(vec2 uv) {
    ivec2 size = textureSize(diffuseTex, 0);
    ivec2 pixel = clamp(ivec2(clamp(uv, vec2(0.0), vec2(0.999999)) * vec2(size)), ivec2(0), size - 1);
    return texelFetch(diffuseTex, pixel, 0);
}

uniform sampler2D baseColorTex;  // Agent color kept while a diffuse map is active
layout(location = 3) out vec4 outBaseColor;

// The agent's color without a diffuse map. baseColorTex keeps it (alpha > 0)
// while a diffuse map is active and is cleared otherwise. pointsEmit marks a
// freshly spawned agent with xyz.w > 1.5 so respawns take the new birth color
// without comparing rgba against inputTex.
vec4 baseColor(ivec2 coord, vec4 rgba, float alive) {
    if (alive > 1.5) return rgba;
    vec4 kept = texelFetch(baseColorTex, coord, 0);
    return kept.a == 0.0 ? rgba : kept;
}

vec4 keptBaseColor(vec4 base) {
    return diffuseActive > 0.5 ? vec4(base.rgb, max(base.a, 1.0 / 255.0)) : vec4(0.0);
}

// Height sampling helpers

vec2 hash2(uint seed) {
    uint state = seed * 747796405u + 2891336453u;
    uint word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
    uint x_bits = (word >> 22u) ^ word;
    state = x_bits * 747796405u + 2891336453u;
    word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
    uint y_bits = (word >> 22u) ^ word;
    return vec2(float(x_bits) / 4294967295.0, float(y_bits) / 4294967295.0);
}

float wrap_float(float value, float size) {
    if (size <= 0.0) return 0.0;
    float scaled = floor(value / size);
    float wrapped = value - scaled * size;
    if (wrapped < 0.0) wrapped += size;
    return wrapped;
}

int wrap_int(int value, int size) {
    if (size <= 0) return 0;
    int result = value - (value / size) * size;
    if (result < 0) result += size;
    return result;
}

float srgb_to_linear(float value) {
    if (value <= 0.04045) return value / 12.92;
    return pow((value + 0.055) / 1.055, 2.4);
}

float cube_root(float value) {
    if (value == 0.0) return 0.0;
    float sign_value = value >= 0.0 ? 1.0 : -1.0;
    return sign_value * pow(abs(value), 1.0 / 3.0);
}

float oklab_l(vec3 rgb) {
    float r_lin = srgb_to_linear(clamp(rgb.x, 0.0, 1.0));
    float g_lin = srgb_to_linear(clamp(rgb.y, 0.0, 1.0));
    float b_lin = srgb_to_linear(clamp(rgb.z, 0.0, 1.0));
    float l = 0.4121656120 * r_lin + 0.5362752080 * g_lin + 0.0514575653 * b_lin;
    float m = 0.2118591070 * r_lin + 0.6807189584 * g_lin + 0.1074065790 * b_lin;
    float s = 0.0883097947 * r_lin + 0.2818474174 * g_lin + 0.6302613616 * b_lin;
    return 0.2104542553 * cube_root(l) + 0.7936177850 * cube_root(m) - 0.0040720468 * cube_root(s);
}

vec4 fetch_texel(int x, int y, int width, int height) {
    int wrapped_x = wrap_int(x, width);
    int wrapped_y = wrap_int(y, height);
    return fieldActive > 0.5 ? texelFetch(heightTex, ivec2(wrapped_x, wrapped_y), 0) : texelFetch(inputTex, ivec2(wrapped_x, wrapped_y), 0);
}

float luminance_at(int x, int y, int width, int height) {
    vec4 texel = fetch_texel(x, y, width, height);
    return oklab_l(texel.xyz);
}

void main() {
    ivec2 coord = ivec2(gl_FragCoord.xy);
    
    // Read input state from pipeline
    vec4 xyz = texelFetch(xyzTex, coord, 0);
    vec4 vel = texelFetch(velTex, coord, 0);
    vec4 rgba = texelFetch(rgbaTex, coord, 0);
    vec4 base = baseColor(coord, rgba, xyz.w);
    
    if (xyz.w < 0.5) {
        outXYZ = xyz;
        outVel = vel;
        outRGBA = rgba;
        outBaseColor = keptBaseColor(base);
        return;
    }

    // Preserve a neutral modifier exactly, including wrapped positions.
    if (particleAdvanced != 0 && inputWeight <= 0.0) {
        outXYZ = xyz;
        outVel = vel;
        outRGBA = diffuseActive > 0.5 ? selectedDiffuse(xyz.xy) : base;
        outBaseColor = keptBaseColor(base);
        return;
    }

    ivec2 dims = fieldActive > 0.5 ? textureSize(heightTex, 0) : textureSize(inputTex, 0);
    // Differentiate bilinear height at texel centers in the source's
    // coordinates. The downhill step itself is measured in output pixels.
    vec2 p = xyz.xy * vec2(dims) - vec2(0.5);
    ivec2 q = ivec2(floor(p));
    vec2 f = fract(p);
    float c00 = luminance_at(q.x, q.y, dims.x, dims.y);
    float c10 = luminance_at(q.x + 1, q.y, dims.x, dims.y);
    float c01 = luminance_at(q.x, q.y + 1, dims.x, dims.y);
    float c11 = luminance_at(q.x + 1, q.y + 1, dims.x, dims.y);

    vec2 slope = vec2(mix(c00 - c10, c01 - c11, f.y), mix(c00 - c01, c10 - c11, f.x));
    slope *= vec2(dims) / resolution;
    if (inverse > 0.5) { slope = -slope; }
    vec2 dir = slope / max(length(slope), 0.000001);
    if (quantize > 0.5) {
        dir = floor(dir + vec2(0.5));
        dir = dir / max(1.0, length(dir));
    }

    float response = (0.7 + vel.w * 0.3) * clamp(inputWeight * 0.01, 0.0, 1.0);
    // Publish the blended velocity but apply only the displacement
    // that the upstream solver has not already integrated this tick.
    vec3 incoming = vel.xyz / 60.0;
    vec3 consumed = particleAdvanced != 0 ? incoming : vec3(0.0);
    vec2 travel = mix(incoming.xy, dir * (0.1 * stride) / resolution, response);
    float dz = 0.0;
    float nextZ = xyz.z;
    if (particleDepth > 0.0) {
        // Approach the sampled relief with inertia, keeping a thin
        // distribution around the surface instead of snapping to it.
        float relief = mix(mix(c00, c10, f.x), mix(c01, c11, f.x), f.y);
        float level = (0.86 * (relief - 0.5) + 0.12 * vel.w) * particleDepth;
        float speed = stride * 0.1 / max(resolution.x, resolution.y);
        dz = mix(incoming.z, clamp((level - xyz.z) * 0.15, -speed, speed), response);
        float startZ = xyz.z - consumed.z;
        dz = clamp(dz, -particleDepth * 0.5 - startZ, particleDepth * 0.5 - startZ);
        nextZ = startZ + dz;
    }
    vec3 nextPos = vec3(fract(xyz.xy + (travel - consumed.xy)), nextZ);
    outXYZ = vec4(nextPos, xyz.w);
    outVel = vec4(vec3(travel, dz) * 60.0, vel.w);
    outRGBA = diffuseActive > 0.5 ? selectedDiffuse(nextPos.xy) : base;
    outBaseColor = keptBaseColor(base);
}
