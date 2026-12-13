/*
 * Scanline-based data corruption.
 * All corruption operates along horizontal scanlines, simulating linear
 * byte-stream corruption: pixel sorting, horizontal shifting, bit manipulation,
 * and channel separation.
 */

#ifdef GL_ES
precision highp float;
precision highp int;
#endif

#include "shared/hash.glsl"

uniform sampler2D inputTex;
uniform vec2 tileOffset;
uniform vec2 fullResolution;
uniform float time;
uniform float seed;
uniform float intensity;
uniform float sort;
uniform float shift;
uniform float bits;
uniform float channelShift;
uniform float speed;
uniform float melt;
uniform float scatter;
uniform float bandHeight;
uniform float renderScale;

out vec4 fragColor;

#define PI 3.14159265359
#define TAU 6.28318530718

// Integer PCG PRNG via shared/hash.glsl
vec3 prng_i32(ivec3 p) {
    uvec3 folded = uvec3(
        p.x >= 0 ? uint(p.x) * 2u : uint(-p.x) * 2u + 1u,
        p.y >= 0 ? uint(p.y) * 2u : uint(-p.y) * 2u + 1u,
        p.z >= 0 ? uint(p.z) * 2u : uint(-p.z) * 2u + 1u
    );
    uvec3 h = nm_pcg3d(folded);
    return vec3(nm_hash_to_unorm(h.x), nm_hash_to_unorm(h.y), nm_hash_to_unorm(h.z));
}

// Periodic staggered discrete step over unit loop time in [0, 1), anchored to floor(phase * 8.0) at t = 0
int staggeredStep(float loopT, float phase, int spdI) {
    if (spdI <= 0) return int(floor(phase * 8.0));
    int totalSteps = spdI * 50;
    int raw = int(floor(loopT * float(totalSteps) + phase * 8.0));
    return ((raw % totalSteps) + totalSteps) % totalSteps;
}

// Per-row time: each row gets its own phase offset so corruption
// rolls through the image rather than all rows jumping simultaneously
int rowTime(int row, int seedI, float loopT, int spdI) {
    float phase = prng_i32(ivec3(row, seedI + 777, 0)).x;
    return staggeredStep(loopT, phase, spdI);
}

// Hash for a scanline region
vec3 lineHash(int line, int seedI, int rt) {
    return prng_i32(ivec3(line, seedI, rt));
}

// Pixel sorting: shift UV horizontally based on brightness threshold
vec2 pixelSort(vec2 uv, int row, float sortAmt, int rt, int seedI, float resX) {
    vec3 rh = lineHash(row, seedI, rt);
    float threshold = mix(0.8, 0.2, sortAmt);
    float regionSize = 3.0 + rh.y * 20.0;
    int region = int(floor(uv.x * resX / regionSize));
    vec3 regionHash = prng_i32(ivec3(region, row, seedI + rt));
    float regionPos = fract(uv.x * resX / regionSize);
    float sortShift = regionPos * regionHash.x * sortAmt * 0.15;
    if (regionHash.y > threshold) {
        uv.x = fract(uv.x + sortShift);
    }
    return uv;
}

// Byte-shift: displace scanline chunks horizontally
vec2 byteShift(vec2 uv, int row, float shiftAmt, int rt, int seedI, float resX) {
    vec3 rh = lineHash(row, seedI, rt);
    float chunkWidth = 8.0 + rh.x * 80.0;
    int chunk = int(floor(uv.x * resX / chunkWidth));
    vec3 ch = prng_i32(ivec3(chunk, row + 200, seedI + rt));
    float shiftPx = (ch.x - 0.5) * 2.0 * shiftAmt * resX * 0.15;
    float sparsity = mix(0.85, 0.3, shiftAmt);
    if (ch.y > sparsity) {
        uv.x = fract(uv.x + shiftPx / resX);
    }
    return uv;
}

// Bit corruption: quantize, XOR patterns, bit shifting
vec3 bitCorrupt(vec3 color, vec2 uv, int row, float bitAmt, int rt, int seedI, float resX) {
    vec3 bh = lineHash(row + 400, seedI, rt);
    float levels = mix(256.0, 2.0, bitAmt * bitAmt);
    color = floor(color * levels + 0.5) / levels;
    if (bitAmt > 0.3) {
        float xorStrength = (bitAmt - 0.3) / 0.7;
        int px = int(floor(uv.x * resX));
        vec3 xorHash = prng_i32(ivec3(px, row, seedI + rt + 500));
        vec3 mask = step(vec3(1.0 - xorStrength * 0.5), xorHash);
        color = mix(color, 1.0 - color, mask);
    }
    if (bitAmt > 0.6) {
        float shiftStr = (bitAmt - 0.6) / 0.4;
        float bitShift = floor(bh.x * 4.0) + 1.0;
        float scale = pow(2.0, bitShift);
        color = fract(color * mix(1.0, scale, shiftStr));
    }
    return color;
}

// Melt: vertical displacement weighted by position, pixels drip downward
vec2 meltDisplace(vec2 uv, float meltAmt, float loopT, float angleT, int spdI, int seedI, float resX) {
    int col = int(floor(uv.x * resX / 3.0));
    float colPhase = prng_i32(ivec3(col, seedI + 601, 0)).x;
    int dripStep = staggeredStep(loopT, colPhase, spdI);
    vec3 dripHash = prng_i32(ivec3(col, seedI + 600, dripStep));
    float gravity = (1.0 - uv.y) * (1.0 - uv.y);
    float dripAmt = dripHash.x * meltAmt * gravity * 0.4;
    float dripProb = mix(0.9, 0.2, meltAmt);
    if (dripHash.y > dripProb) {
        float wobble = sin(uv.y * 20.0 + dripHash.z * TAU + angleT) * meltAmt * 0.02;
        uv.y = clamp(uv.y + dripAmt, 0.0, 1.0);
        uv.x = fract(uv.x + wobble);
    }
    return uv;
}

// Scatter: per-pixel random displacement
vec2 scatterDisplace(vec2 uv, float scatterAmt, float loopT, int spdI, int seedI, float rs, vec2 tileOff) {
    ivec2 scaledCoord = ivec2(floor((gl_FragCoord.xy + tileOff) / rs));
    vec3 phaseHash = prng_i32(ivec3(scaledCoord, seedI + 700));
    int pixTime = staggeredStep(loopT, phaseHash.x, spdI);
    vec3 pixHash = prng_i32(ivec3(scaledCoord, pixTime + seedI));
    float threshold = mix(0.98, 0.1, scatterAmt * scatterAmt);
    if (pixHash.x > threshold) {
        vec3 dirHash = prng_i32(ivec3(scaledCoord + ivec2(1000), pixTime + seedI));
        float dist = scatterAmt * 0.15 * (0.5 + pixHash.y * 0.5);
        uv.x = fract(uv.x + (dirHash.x - 0.5) * dist);
        uv.y = clamp(uv.y + (dirHash.y - 0.5) * dist, 0.0, 1.0);
    }
    return uv;
}

void main() {
    vec2 tileDims = vec2(textureSize(inputTex, 0));
    vec2 resolution = fullResolution.x > 0.0 ? fullResolution : tileDims;
    vec2 globalCoord = gl_FragCoord.xy + tileOffset;
    vec2 uv = globalCoord / resolution;
    // Scale pixel-space coordinates so corruption patterns maintain their
    // visual size regardless of export resolution
    float rs = max(renderScale, 1.0);
    float resX = resolution.x / rs;
    int seedI = int(round(seed));
    int spdI = max(int(round(speed)), 0);
    float loopT = fract(time);
    float angleT = loopT * TAU * float(spdI);

    // Scanline grouping — scale band height so rows stay visually consistent
    float rawRow = globalCoord.y / rs;
    float bh = max(1.0, floor(bandHeight * 0.32));
    int row = int(floor(rawRow / bh));

    // Per-row staggered time — rows change state independently
    int rt = rowTime(row, seedI, loopT, spdI);

    // Per-scanline corruption probability
    vec3 rowHash = lineHash(row, seedI, rt);
    float prob = intensity / 100.0;
    bool isCorrupt = rowHash.x < prob;

    vec2 sampleUv = uv;

    // 2D effects (not band-based)
    float meltAmt = melt / 100.0;
    if (meltAmt > 0.0) {
        sampleUv = meltDisplace(sampleUv, meltAmt, loopT, angleT, spdI, seedI, resX);
    }
    float scatterAmt = scatter / 100.0;
    if (scatterAmt > 0.0) {
        sampleUv = scatterDisplace(sampleUv, scatterAmt, loopT, spdI, seedI, rs, tileOffset);
    }

    // Band-based corruption to UV
    if (isCorrupt) {
        float sortAmt = sort / 100.0;
        float shiftAmt = shift / 100.0;
        if (sortAmt > 0.0) {
            sampleUv = pixelSort(sampleUv, row, sortAmt, rt, seedI, resX);
        }
        if (shiftAmt > 0.0) {
            sampleUv = byteShift(sampleUv, row, shiftAmt, rt, seedI, resX);
        }
    }

    // Sample color from input
    vec3 color = texture(inputTex, sampleUv).rgb;

    // Channel separation
    if (channelShift > 0.0 && isCorrupt) {
        float chAmt = channelShift / 100.0;
        vec3 chHash = lineHash(row + 300, seedI, rt);
        float rShift = (chHash.x - 0.5) * chAmt * 0.08;
        float bShift = (chHash.y - 0.5) * chAmt * 0.08;
        vec2 rUv = vec2(fract(sampleUv.x + rShift), sampleUv.y);
        vec2 bUv = vec2(fract(sampleUv.x + bShift), sampleUv.y);
        color.r = texture(inputTex, rUv).r;
        color.b = texture(inputTex, bUv).b;
    }

    // Bit corruption
    if (bits > 0.0 && isCorrupt) {
        color = bitCorrupt(color, uv, row, bits / 100.0, rt, seedI, resX);
    }

    fragColor = vec4(color, 1.0);
}
