#version 300 es
precision highp float;
precision highp int;

#include "shared/hash.glsl"

// DIMENSIONS is a compile-time define injected by the runtime (see
// definition.js `globals.dimensions.define`). Picks 2D vs 3D noise at
// compile time so the unused implementation gets DCE'd. Avoids ANGLE→D3D
// inlining both fbm2D + fbm3D + domainWarp2D + domainWarp3D into main(),
// which was producing a 1.3s compile via filter/adjust on Windows Chrome.
#ifndef DIMENSIONS
#define DIMENSIONS 2
#endif

uniform vec2 resolution;
uniform vec2 tileOffset;
uniform vec2 fullResolution;
uniform float aspect;
uniform float time;
uniform float scale;
uniform int seed;
uniform int octaves;
uniform int colorMode;
uniform int ridges;
uniform int warpIterations;
uniform float warpScale;
uniform float warpIntensity;
uniform float speed;

out vec4 fragColor;

/* 3D gradient noise with quintic interpolation
   Animated using periodic z-axis for seamless looping
   2D output is a cross-section through 3D noise volume
   
   Also supports 2D periodic noise using time-animated gradients */

const float TAU = 6.283185307179586;
const float Z_PERIOD = 4.0;  // Period length in z-axis lattice units

// Integer lattice hashes: PCG over ivec3 inputs keeps WebGL2
// and WebGPU bit-identical; the fold keeps negative cells unique.
uvec3 foldIvec3(ivec3 p) {
    return uvec3(
        p.x >= 0 ? uint(p.x) * 2u : uint(-p.x) * 2u + 1u,
        p.y >= 0 ? uint(p.y) * 2u : uint(-p.y) * 2u + 1u,
        p.z >= 0 ? uint(p.z) * 2u : uint(-p.z) * 2u + 1u
    );
}

// Gradient from hash - returns normalized 3D vector
vec3 grad3(ivec3 p, int seed) {
    // Compute the folded base lattice once and evaluate the three axis hashes
    // in a runtime-bounded loop so software WebGL2 does not unroll 24 hashes
    // into a single basic block.
    uvec3 base = foldIvec3(p + ivec3(seed));
    vec3 g = vec3(0.0);
    int axisCount = (resolution.x >= 0.0) ? 3 : 0;
    for (int k = 0; k < axisCount; k++) {
        uvec3 f = uvec3(base.x, base.y, base.z ^ (uint(k) * 0x9E3779B9u));
        float h = nm_hash_to_unorm(nm_hash_uvec3(f)) * 2.0 - 1.0;
        if (k == 0) {
            g.x = h;
        } else if (k == 1) {
            g.y = h;
        } else {
            g.z = h;
        }
    }

    return normalize(g);
}

// Quintic interpolation for smooth transitions (no visible seams)
float quintic(float t) {
    return t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
}

float smoothlerp(float x, float a, float b) {
    return a + quintic(x) * (b - a);
}

// Continuous measure-preserving domain fold: equal limits from both sides
// of every integer boundary (positive and negative).
vec2 ridgeFold(vec2 p) {
    vec2 q = p + 0.5;
    return floor(q) + abs(abs(3.0 * fract(q) - 1.0) - 1.0) - 0.5;
}

// Wrap z index for periodicity at lattice level
float wrapZ(float z) {
    return mod(z, Z_PERIOD);
}

#if DIMENSIONS == 2
// 2D periodic grid function - gradient angle animates with time
float grid2D(vec2 st, vec2 cell, float timeAngle, float channelOffset) {
    ivec2 cellI = ivec2(cell) + ivec2(seed, seed);
    float angle = nm_hash_to_unorm(nm_hash_uvec3(foldIvec3(ivec3(cellI, 1)))) * TAU;
    angle += timeAngle + channelOffset * TAU;  // Animate gradient rotation
    vec2 gradient = vec2(cos(angle), sin(angle));
    vec2 dist = st - cell;
    return dot(gradient, dist);
}

// 2D periodic Perlin noise - time animates gradient angles for seamless loop
float noise2D(vec2 st, float timeAngle, float channelOffset) {
    vec2 cell = floor(st);
    vec2 f = fract(st);
    
    float tl = grid2D(st, cell, timeAngle, channelOffset);
    float tr = grid2D(st, vec2(cell.x + 1.0, cell.y), timeAngle, channelOffset);
    float bl = grid2D(st, vec2(cell.x, cell.y + 1.0), timeAngle, channelOffset);
    float br = grid2D(st, cell + 1.0, timeAngle, channelOffset);
    
    float upper = smoothlerp(f.x, tl, tr);
    float lower = smoothlerp(f.x, bl, br);
    float val = smoothlerp(f.y, upper, lower);
    
    return val;  // Returns -1..1
}
#endif

#if DIMENSIONS == 3
// 3D gradient noise - Perlin-style with quintic interpolation
// z-axis is periodic with period Z_PERIOD
float noise3D(vec3 p) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    
    // Quintic interpolation curves
    vec3 u = vec3(quintic(f.x), quintic(f.y), quintic(f.z));
    
    // Wrap z indices for periodicity - gradients at z=0 and z=Z_PERIOD will match
    float iz0 = wrapZ(i.z);
    float iz1 = wrapZ(i.z + 1.0);
    ivec3 cellA = ivec3(int(i.x), int(i.y), int(iz0));
    ivec3 cellB = ivec3(int(i.x), int(i.y), int(iz1));

    // 8 corners of 3D cube with wrapped z, evaluated in a runtime-bounded loop
    // to keep software WebGL2 shader compilation fast while preserving exact mix order.
    float n000 = 0.0, n100 = 0.0, n010 = 0.0, n110 = 0.0;
    float n001 = 0.0, n101 = 0.0, n011 = 0.0, n111 = 0.0;
    int cornerCount = (resolution.x >= 0.0) ? 8 : 0;
    for (int idx = 0; idx < cornerCount; idx++) {
        int dx = idx & 1;
        int dy = (idx >> 1) & 1;
        int dz = (idx >> 2) & 1;
        ivec3 cell = (dz == 0 ? cellA : cellB) + ivec3(dx, dy, 0);
        float v = dot(grad3(cell, seed), f - vec3(float(dx), float(dy), float(dz)));
        if (idx == 0) n000 = v;
        else if (idx == 1) n100 = v;
        else if (idx == 2) n010 = v;
        else if (idx == 3) n110 = v;
        else if (idx == 4) n001 = v;
        else if (idx == 5) n101 = v;
        else if (idx == 6) n011 = v;
        else n111 = v;
    }
    
    // Trilinear interpolation along x
    float nx00 = mix(n000, n100, u.x);
    float nx10 = mix(n010, n110, u.x);
    float nx01 = mix(n001, n101, u.x);
    float nx11 = mix(n011, n111, u.x);
    
    // Interpolation along y
    float nxy0 = mix(nx00, nx10, u.y);
    float nxy1 = mix(nx01, nx11, u.y);
    
    // Final interpolation along z
    return mix(nxy0, nxy1, u.z);
}
#endif

#if DIMENSIONS == 2
// FBM for 2D periodic noise. Centered octaves with an RMS weight norm keep
// the summed field's spread constant across octave counts.
float fbm2D(vec2 st, float timeAngle, float channelOffset, int ridgedMode) {
    const int MAX_OCT = 8;
    float amplitude = 0.5;
    float frequency = 1.0;
    float sum = 0.0;
    float weightNormAcc = 0.0;
    int oct = octaves;
    if (oct < 1) oct = 1;
    
    for (int i = 0; i < MAX_OCT; i++) {
        if (i >= oct) break;
        vec2 ps = st * frequency;
        if (ridgedMode == 1) {
            // ridges folds the sampling domain, not the field
            // values, so the ridged variant keeps the unridged value
            // distribution across seeds.
            ps = ridgeFold(ps);
        }
        float n = noise2D(ps, timeAngle, channelOffset);  // -1..1
        n = clamp(n * 1.5, -1.0, 1.0);
        n = (n + 1.0) * 0.5;
        sum += (n - 0.5) * amplitude;
        weightNormAcc += amplitude * amplitude;
        frequency *= 2.0;
        amplitude *= 0.5;
    }
    return clamp(0.5 + sum / sqrt(max(weightNormAcc, 1e-12)), 0.0, 1.0);
}
#endif

#if DIMENSIONS == 3
// FBM using 3D noise with circular time for seamless looping
// 2D cross-section moves through 3D noise as time varies
// Centered octaves with an RMS weight norm keep the summed field's spread
// constant across octave counts.
float fbm3D(vec2 st, float timeAngle, float channelOffset, int ridgedMode) {
    const int MAX_OCT = 8;
    float amplitude = 0.5;
    float frequency = 1.0;
    float sum = 0.0;
    float weightNormAcc = 0.0;
    int oct = clamp(octaves, 1, MAX_OCT);

    // Linear time traversal with periodic z-axis
    // time goes 0->1, map to 0->Z_PERIOD for one complete loop
    float z = timeAngle / TAU * Z_PERIOD + channelOffset;

    for (int i = 0; i < oct; i++) {
        vec3 p = vec3(st * frequency, z);
        if (ridgedMode == 1) {
            // ridges folds the sampling domain, not the field
            // values, so the ridged variant keeps the unridged value
            // distribution across seeds.
            p.xy = ridgeFold(p.xy);
        }
        float n = noise3D(p);  // -1..1
        // Scale up by ~1.5 to spread the gaussian-ish distribution
        // Perlin noise rarely hits +-1, so this expands the usable range
        n = clamp(n * 1.5, -1.0, 1.0);
        n = (n + 1.0) * 0.5;  // normalize to 0..1
        sum += (n - 0.5) * amplitude;
        weightNormAcc += amplitude * amplitude;
        frequency *= 2.0;
        amplitude *= 0.5;
    }
    return clamp(0.5 + sum / sqrt(max(weightNormAcc, 1e-12)), 0.0, 1.0);
}
#endif

#if DIMENSIONS == 2
// Single-octave warp noise helper (cheap, no fbm)
float warpNoise2D(vec2 p, float timeAngle) {
    return noise2D(p, timeAngle, 0.0);
}

// Domain warp: iteratively displace coordinates using noise
// Each iteration uses a different spatial offset so it samples a distinct noise field
vec2 domainWarp2D(vec2 st, float timeAngle, int iterations, float wScale, float wIntensity) {
    float wFreq = max(0.1, 100.0 / max(wScale, 0.01));
    float disp = wIntensity * 0.02;
    vec2 p = st;
    for (int i = 0; i < 4; i++) {
        if (i >= iterations) break;
        float fi = float(i);
        float nx = warpNoise2D(p * wFreq + vec2(fi * 5.2 + 1.7, fi * 1.3 + 13.7), timeAngle);
        float ny = warpNoise2D(p * wFreq + vec2(fi * 2.8 + 7.3, fi * 4.1 + 3.9), timeAngle);
        p += vec2(nx, ny) * disp;
    }
    return p;
}
#endif

#if DIMENSIONS == 3
float warpNoise3D(vec2 p, float z) {
    return noise3D(vec3(p, z));
}

vec2 domainWarp3D(vec2 st, float z, int iterations, float wScale, float wIntensity) {
    float wFreq = max(0.1, 100.0 / max(wScale, 0.01));
    float disp = wIntensity * 0.02;
    vec2 p = st;
    int count = clamp(iterations, 0, 4);
    int axisCount = (resolution.x >= 0.0) ? 2 : 0;
    for (int i = 0; i < count; i++) {
        float fi = float(i);
        float nx = 0.0;
        float ny = 0.0;
        for (int axis = 0; axis < axisCount; axis++) {
            vec2 offset = (axis == 0)
                ? vec2(fi * 5.2 + 1.7, fi * 1.3 + 13.7)
                : vec2(fi * 2.8 + 7.3, fi * 4.1 + 3.9);
            float n = warpNoise3D(p * wFreq + offset, z);
            if (axis == 0) {
                nx = n;
            } else {
                ny = n;
            }
        }
        p += vec2(nx, ny) * disp;
    }
    return p;
}
#endif

void main() {
    vec2 globalCoord = gl_FragCoord.xy + tileOffset;
    vec2 res = fullResolution;
    if (res.x < 1.0) res = vec2(1024.0, 1024.0);
    vec2 st = (gl_FragCoord.xy + tileOffset) / res;
    // Center UVs so zoom scales from center, not corner
    st -= 0.5;
    st.x *= aspect;
    // Invert scale to match vnoise convention: higher scale = fewer cells (zoomed in)
    float freq = max(0.1, 100.0 / max(scale, 0.01));
    st *= freq;
    // Offset to keep noise coords positive (avoids hash artifacts at boundaries)
    st += 1000.0;
    
    // time is 0-1 representing position around circle for seamless looping
    // speed multiplies the time to control animation speed
    float timeAngle = time * speed * TAU;

    // Apply domain warp if enabled
#if DIMENSIONS == 2
    if (warpIterations > 0) {
        st = domainWarp2D(st, timeAngle, warpIterations, warpScale, warpIntensity);
    }
#else
    float zWarp = timeAngle / TAU * Z_PERIOD;
    if (warpIterations > 0) {
        st = domainWarp3D(st, zWarp, warpIterations, warpScale, warpIntensity);
    }
#endif

#if DIMENSIONS == 2
    // 2D periodic noise (faster)
    float r = fbm2D(st, timeAngle, 0.0, ridges);
    float g = fbm2D(st, timeAngle, 0.333, ridges);
    float b = fbm2D(st, timeAngle, 0.667, ridges);
    vec3 col = (colorMode == 0) ? vec3(r) : vec3(r, g, b);
#else
    // 3D cross-section noise (original), evaluated in a single channel loop
    // to avoid inlining three separate fbm3D copies into main().
    int numChannels = (colorMode == 0) ? 1 : 3;
    vec3 col = vec3(0.0);
    for (int c = 0; c < numChannels; c++) {
        float chOffset = (c == 0) ? 0.0 : ((c == 1) ? 1.33 : 2.67);
        float val = fbm3D(st, timeAngle, chOffset, ridges);
        if (c == 0) {
            col.r = val;
        } else if (c == 1) {
            col.g = val;
        } else {
            col.b = val;
        }
    }
    if (colorMode == 0) {
        col = vec3(col.r);
    }
#endif
    
    fragColor = vec4(col, 1.0);
}
