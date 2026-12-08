#version 300 es
precision highp float;
precision highp int;

uint nm_hash_u32(uint u) {
    uint state = u * 747796405u + 2891336453u;
    uint word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
    return (word >> 22u) ^ word;
}

uint nm_hash_uvec3(uvec3 v) {
    return nm_hash_u32(v.x ^ nm_hash_u32(v.y ^ nm_hash_u32(v.z)));
}

uvec3 nm_pcg3d(uvec3 v) {
    v = v * 1664525u + 1013904223u;
    v.x += v.y * v.z;
    v.y += v.z * v.x;
    v.z += v.x * v.y;
    v ^= v >> 16u;
    v.x += v.y * v.z;
    v.y += v.z * v.x;
    v.z += v.x * v.y;
    return v;
}

float nm_hash_to_unorm(uint h) {
    return float(h >> 8u) * (1.0 / 16777216.0);
}

uint nm_seed_u32(int s) {
    return uint(s);
}

ivec2 nm_lattice_ivec2(vec2 p) {
    return ivec2(floor(p));
}

uint nm_cell_hash2(ivec2 cell, uint seedU) {
    return nm_hash_uvec3(uvec3(uint(cell.x), uint(cell.y), seedU));
}

uniform sampler2D inputTex;
uniform float density;
uniform int seed;
uniform float alpha;
uniform vec2 tileOffset;
uniform vec2 fullResolution;

out vec4 fragColor;

const float TAU = 6.28318530718;
const float GRID_FREQ = 3.0;

float valueNoise2D(vec2 p, uint seedU) {
    ivec2 i = nm_lattice_ivec2(p);
    vec2 f = p - vec2(i);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = nm_hash_to_unorm(nm_cell_hash2(i, seedU));
    float b = nm_hash_to_unorm(nm_cell_hash2(i + ivec2(1, 0), seedU));
    float c = nm_hash_to_unorm(nm_cell_hash2(i + ivec2(0, 1), seedU));
    float d = nm_hash_to_unorm(nm_cell_hash2(i + ivec2(1, 1), seedU));
    float x0 = a + (b - a) * u.x;
    float x1 = c + (d - c) * u.x;
    return x0 + (x1 - x0) * u.y;
}

vec2 segDistT(vec2 p, vec2 a, vec2 b) {
    vec2 ab = b - a;
    float denom = dot(ab, ab);
    float t = denom > 1e-12 ? clamp(dot(p - a, ab) / denom, 0.0, 1.0) : 0.0;
    vec2 d = p - (a + ab * t);
    return vec2(dot(d, d), t);
}

void main() {
    ivec2 texSize = textureSize(inputTex, 0);
    ivec2 coord = clamp(ivec2(gl_FragCoord.xy), ivec2(0), texSize - ivec2(1));
    vec4 base = texelFetch(inputTex, coord, 0);

    if (alpha <= 0.0) {
        fragColor = base;
        return;
    }

    vec2 fullRes = fullResolution.x > 0.0 ? fullResolution : vec2(texSize);
    float minDim = max(min(fullRes.x, fullRes.y), 1.0);
    float px = 1.0 / minDim;
    vec2 p = (gl_FragCoord.xy + tileOffset) / minDim;

    float halfWidth = 0.5 * max(1.25 * px, 1.0 / 360.0);
    float aa = 0.85 * px;
    float spawnProb = clamp(0.11 + clamp(density, 0.0, 1.0) * 0.34, 0.0, 1.0);

    uint baseSeed = nm_seed_u32(seed);
    uint layerSeed = baseSeed * 1000u + 42u;
    uint flowSeed = nm_hash_u32(layerSeed ^ 0x9e3779b9u);
    uint brightSeed = nm_hash_u32(layerSeed ^ 0x517cc1b7u);
    float invGrid = 1.0 / GRID_FREQ;

    float layerAngle = nm_hash_to_unorm(nm_hash_u32(layerSeed ^ 0x6c8e9cf5u)) * TAU;
    float kinkFactor = 0.55 + float(layerSeed % 45u) / 45.0;
    float bright = 0.67 + 0.33 * valueNoise2D(p * 32.0, brightSeed);

    // 2x2 centered macro-cell stencil: midpoint in [0.06, 0.94] + halfLen <= 0.42
    vec2 gp = p * GRID_FREQ;
    ivec2 baseCell = nm_lattice_ivec2(gp - vec2(0.5));

    vec3 accRgb = vec3(0.0);
    float accAlpha = 0.0;

    for (int dy = 0; dy <= 1; dy++) {
        for (int dx = 0; dx <= 1; dx++) {
            ivec2 cell = baseCell + ivec2(dx, dy);
            uvec3 rA = nm_pcg3d(uvec3(uint(cell.x), uint(cell.y), layerSeed));
            if (nm_hash_to_unorm(rA.x) > spawnProb) {
                continue;
            }

            vec2 jitter = vec2(0.06 + 0.88 * nm_hash_to_unorm(rA.y), 0.06 + 0.88 * nm_hash_to_unorm(rA.z));
            vec2 pMid = (vec2(cell) + jitter) * invGrid;

            uvec3 rB = nm_pcg3d(rA ^ uvec3(0xa5a5a5a5u, 0x3c6ef372u, 0xbb67ae85u));
            float halfLen = (0.20 + 0.22 * nm_hash_to_unorm(rB.x)) * invGrid;
            float reach = halfLen + halfWidth + aa;
            vec2 dp = p - pMid;
            if (dot(dp, dp) > reach * reach) {
                continue;
            }

            // Unruly base angle + smooth organic S/C curl from freq=4 value-noise flow field
            float baseAngle = layerAngle + (nm_hash_to_unorm(rB.y) - 0.5) * 0.65;
            vec2 fwd = vec2(cos(baseAngle), sin(baseAngle));
            float fMid = valueNoise2D(pMid * 4.0, flowSeed);
            float fPos = valueNoise2D((pMid + fwd * halfLen) * 4.0, flowSeed);
            float fNeg = valueNoise2D((pMid - fwd * halfLen) * 4.0, flowSeed);
            float c1 = (fPos - fNeg) * kinkFactor * 2.2 + (nm_hash_to_unorm(rB.z) - 0.5) * 0.9;
            float c2 = (fPos + fNeg - 2.0 * fMid) * kinkFactor * 3.2;

            float ds = halfLen * 0.25;
            float bestCov = 0.0;

            // Trace 4 segments backward from pMid (u: 0.5 -> 0.0)
            vec2 cur = pMid;
            for (int s = 0; s < 4; s++) {
                float k = (float(s) + 0.5) * 0.25;
                float ang = baseAngle - c1 * k + c2 * k * k;
                vec2 nxt = cur - vec2(cos(ang), sin(ang)) * ds;
                vec2 dt = segDistT(p, cur, nxt);
                float u = 0.5 - (float(s) + dt.y) * 0.125;
                float exposure = 1.0 - abs(1.0 - 2.0 * u);
                float w = halfWidth * (0.25 + 0.75 * exposure);
                float cov = (1.0 - smoothstep(max(w - aa, 0.0), w + aa, sqrt(dt.x))) * exposure;
                bestCov = max(bestCov, cov);
                cur = nxt;
            }

            // Trace 4 segments forward from pMid (u: 0.5 -> 1.0)
            cur = pMid;
            for (int s = 0; s < 4; s++) {
                float k = (float(s) + 0.5) * 0.25;
                float ang = baseAngle + c1 * k + c2 * k * k;
                vec2 nxt = cur + vec2(cos(ang), sin(ang)) * ds;
                vec2 dt = segDistT(p, cur, nxt);
                float u = 0.5 + (float(s) + dt.y) * 0.125;
                float exposure = 1.0 - abs(1.0 - 2.0 * u);
                float w = halfWidth * (0.25 + 0.75 * exposure);
                float cov = (1.0 - smoothstep(max(w - aa, 0.0), w + aa, sqrt(dt.x))) * exposure;
                bestCov = max(bestCov, cov);
                cur = nxt;
            }

            if (bestCov > 0.001) {
                uvec3 rC = nm_pcg3d(rB ^ uvec3(0x13198a2eu, 0x03707344u, 0xa4093822u));
                vec3 hairRgb = vec3(
                    nm_hash_to_unorm(rC.x) * 30.0,
                    nm_hash_to_unorm(rC.y) * 30.0,
                    nm_hash_to_unorm(rC.z) * 30.0
                ) * (1.0 / 255.0);
                hairRgb = clamp(hairRgb * bright, vec3(0.0), vec3(1.0));

                float srcA = clamp(bestCov * 0.78, 0.0, 1.0);
                accRgb = hairRgb * srcA + accRgb * (1.0 - srcA);
                accAlpha = srcA + accAlpha * (1.0 - srcA);
            }
        }
    }

    float outA = accAlpha * alpha;
    vec3 result = base.rgb * (1.0 - outA) + accRgb * alpha;
    fragColor = vec4(result, base.a);
}
