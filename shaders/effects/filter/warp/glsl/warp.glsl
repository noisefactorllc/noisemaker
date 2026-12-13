/*
 * Perlin noise-based warp distortion
 */

#ifdef GL_ES
precision highp float;
precision highp int;
#endif

#include "shared/hash.glsl"

uniform sampler2D inputTex;
uniform vec2 resolution;
uniform vec2 tileOffset;
uniform vec2 fullResolution;
uniform float time;
uniform float strength;
uniform float scale;
uniform int seed;
uniform int speed;
uniform int wrap;
uniform bool antialias;

out vec4 fragColor;

#define PI 3.14159265359
#define TAU 6.28318530718

// Cell-gradient hash: PCG3D over the integer lattice cell, so WebGL2 and
// WebGPU agree bit-for-bit; the fold keeps negative cells unique, and the
// constant third lane keeps the per-axis gradient lanes independent.
uint lattice_fold(int v) {
    return uint(v >= 0 ? v * 2 : -v * 2 + 1);
}

float cell_gradient_random(ivec2 cell) {
    uvec3 r = nm_pcg3d(uvec3(lattice_fold(cell.x), lattice_fold(cell.y), 2u));
    return float(r.x) / float(0xffffffffu);
}

float smootherstep(float x) {
    return x * x * x * (x * (x * 6.0 - 15.0) + 10.0);
}

float smoothlerp(float x, float a, float b) {
    return a + smootherstep(x) * (b - a);
}

float grid(vec2 st, ivec2 cell) {
    float angle = cell_gradient_random(cell) * TAU;
    angle += time * TAU * float(speed);
    vec2 gradient = vec2(cos(angle), sin(angle));
    vec2 dist = st - vec2(cell);
    return dot(gradient, dist);
}

float perlinNoise(vec2 st, vec2 noiseScale) {
    st *= noiseScale;
    ivec2 cell = ivec2(floor(st));
    float tl = grid(st, cell);
    float tr = grid(st, cell + ivec2(1, 0));
    float bl = grid(st, cell + ivec2(0, 1));
    float br = grid(st, cell + ivec2(1, 1));
    float upper = smoothlerp(st.x - float(cell.x), tl, tr);
    float lower = smoothlerp(st.x - float(cell.x), bl, br);
    float val = smoothlerp(st.y - float(cell.y), upper, lower);
    return val * 0.5 + 0.5;
}

void main() {
    vec2 fullRes = fullResolution.x > 0.0 ? fullResolution : resolution;
    float aspectRatio = fullRes.x / fullRes.y;
    vec2 uv = (gl_FragCoord.xy + tileOffset) / fullRes;

    // Perlin warp — sample both axes before applying either
    vec2 noiseCoord = uv * vec2(aspectRatio, 1.0);
    vec2 noiseScale = vec2(abs(scale * 3.0));
    float dx = (perlinNoise(noiseCoord + float(seed), noiseScale) - 0.5) * strength * 0.01;
    float dy = (perlinNoise(noiseCoord + float(seed) + 10.0, noiseScale) - 0.5) * strength * 0.01;
    uv.x += dx;
    uv.y += dy;

    // Apply wrap mode
    if (wrap == 0) {
        // mirror
        uv = abs(mod(uv + 1.0, 2.0) - 1.0);
    } else if (wrap == 1) {
        // repeat
        uv = mod(uv, 1.0);
    } else {
        // clamp
        uv = clamp(uv, 0.0, 1.0);
    }

    if (antialias) {
        vec2 dx = dFdx(uv);
        vec2 dy = dFdy(uv);
        vec4 col = vec4(0.0);
        col += texture(inputTex, uv + dx * -0.375 + dy * -0.125);
        col += texture(inputTex, uv + dx *  0.125 + dy * -0.375);
        col += texture(inputTex, uv + dx *  0.375 + dy *  0.125);
        col += texture(inputTex, uv + dx * -0.125 + dy *  0.375);
        fragColor = col * 0.25;
    } else {
        fragColor = texture(inputTex, uv);
    }
}
