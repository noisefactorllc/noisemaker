#version 300 es

precision highp float;
precision highp int;

#include "shared/hash.glsl"

// Snow effect: blends animated static noise into the source image.

const uint CHANNEL_COUNT = 4u;
const float TAU = 6.283185307179586;
const vec3 TIME_SEED_OFFSETS = vec3(97.0, 57.0, 131.0);
const vec3 STATIC_SEED = vec3(37.0, 17.0, 53.0);
const vec3 LIMITER_SEED = vec3(113.0, 71.0, 193.0);


uniform sampler2D inputTex;
uniform vec2 resolution;
uniform vec2 tileOffset;
uniform vec2 fullResolution;
uniform float alpha;
uniform float time;
uniform float pause;
uniform float density;

out vec4 fragColor;

uint as_u32(float value) {
    return uint(max(round(value), 0.0));
}

float clamp_01(float value) {
    return clamp(value, 0.0, 1.0);
}

float normalized_sine(float value) {
    return (sin(value) + 1.0) * 0.5;
}

float periodic_value(float time, float value) {
    return normalized_sine((time - value) * TAU);
}

// Static-noise hash: PCG3D over the integer global pixel cell with the
// float phase (the z coordinate) folded in as exact f32 bits, so WebGL2
// and WebGPU agree bit-for-bit; the fold keeps negative cells unique.
float snow_hash(ivec2 cell, uint phase_bits) {
    uvec3 folded = uvec3(
        uint(cell.x >= 0 ? cell.x * 2 : -cell.x * 2 + 1),
        uint(cell.y >= 0 ? cell.y * 2 : -cell.y * 2 + 1),
        phase_bits
    );
    return nm_hash_to_unorm(nm_pcg3d(folded).x);
}

float snow_noise(vec2 coord, float time, float speed, vec3 seed) {
    float phase = fract(time);
    float angle = phase * TAU;
    float z_base = cos(angle) * speed;
    ivec2 base_cell = ivec2(coord + seed.xy);
    float base_value = snow_hash(base_cell, floatBitsToUint(z_base + seed.z));

    if (speed == 0.0 || phase == 0.0) {
        return base_value;
    }

    vec3 time_seed = seed + TIME_SEED_OFFSETS;
    ivec2 time_cell = ivec2(coord + time_seed.xy);
    float time_value = snow_hash(time_cell, floatBitsToUint(1.0 + time_seed.z));
    float scaled_time = periodic_value(phase, time_value) * speed;
    float periodic = periodic_value(scaled_time, base_value);
    return clamp(periodic, 0.0, 1.0);
}

void main() {
    vec2 globalCoord = gl_FragCoord.xy + tileOffset;
    ivec2 coords = ivec2(int(gl_FragCoord.x), int(gl_FragCoord.y));
    vec4 texel = texelFetch(inputTex, coords, 0);

    float alphaVal = clamp(alpha, 0.0, 1.0);
    if (alphaVal == 0.0) {
        fragColor = texel;
        return;
    }

    vec2 pixelCoord = vec2(gl_FragCoord.x + tileOffset.x, gl_FragCoord.y + tileOffset.y);
    float timeVal = pause > 0.5 ? 0.0 : time;
    float speedVal = 100.0;

    float static_value = snow_noise(pixelCoord, timeVal, speedVal, STATIC_SEED);
    float limiter_value = snow_noise(pixelCoord, timeVal, speedVal, LIMITER_SEED);
    float d = max(density * 0.01, 0.0001);
    float exponent = (1.0 - d) / d;
    float limiter_mask = pow(min(limiter_value, 0.99), exponent) * alphaVal;

    vec3 static_color = vec3(static_value);
    vec3 mixed_rgb = mix(texel.xyz, static_color, vec3(limiter_mask));

    fragColor = vec4(mixed_rgb, texel.w);
}
