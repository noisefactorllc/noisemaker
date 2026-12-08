#version 300 es
precision highp float;
precision highp int;

uint nm_hash_u32(uint u) {
    uint state = u * 747796405u + 2891336453u;
    uint word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
    return (word >> 22u) ^ word;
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

uniform sampler2D inputTex;
uniform float density;
uniform int seed;
uniform float alpha;
uniform vec2 tileOffset;
uniform vec2 fullResolution;

out vec4 fragColor;

const float TAU = 6.28318530718;
const float GRID_FREQ = 42.0;
const float INV_U16 = 1.0 / 65536.0;

float valueNoise2D(vec2 p, uint seedU) {
    ivec2 i = nm_lattice_ivec2(p);
    vec2 f = p - vec2(i);
    vec2 u = f * f * (3.0 - 2.0 * f);
    uint x0u = uint(i.x) * 374761393u;
    uint x1u = uint(i.x + 1) * 374761393u;
    uint y0u = uint(i.y) * 668265263u;
    uint y1u = uint(i.y + 1) * 668265263u;
    float a = nm_hash_to_unorm(nm_hash_u32(x0u ^ y0u ^ seedU));
    float b = nm_hash_to_unorm(nm_hash_u32(x1u ^ y0u ^ seedU));
    float c = nm_hash_to_unorm(nm_hash_u32(x0u ^ y1u ^ seedU));
    float d = nm_hash_to_unorm(nm_hash_u32(x1u ^ y1u ^ seedU));
    float m0 = a + (b - a) * u.x;
    float m1 = c + (d - c) * u.x;
    return m0 + (m1 - m0) * u.y;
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

    float halfWidth = 0.5 * max(1.65 * px, 1.0 / 340.0);
    float aa = 0.75 * px;
    float spawnProb = clamp(0.18 + clamp(density, 0.0, 1.0) * 0.82, 0.0, 1.0);
    uint baseSeed = nm_seed_u32(seed);
    float invGrid = 1.0 / GRID_FREQ;

    vec3 accRgb = vec3(0.0);
    float accAlpha = 0.0;

    // Two overlapping 42x42 grids match the classic 4-pass fiber count (~3,528 cells)
    // while each fiber draws its own classic kink (5..9) and freq=4 flow field deflection.
    for (int layer = 0; layer < 2; layer++) {
        uint layerSeed = baseSeed * 1000u + uint(layer) * 274u + 1u;
        uint flowSeed = nm_hash_u32(layerSeed ^ 0x9e3779b9u);
        uint brightSeed = nm_hash_u32(layerSeed ^ 0x517cc1b7u);
        float flowVal = valueNoise2D(p * 4.0, flowSeed);

        uvec3 ls = nm_pcg3d(uvec3(layerSeed, 0x243f6a88u, 0x85a308d3u));
        vec2 layerShift = vec2(nm_hash_to_unorm(ls.x), nm_hash_to_unorm(ls.y));

        // 2x2 centered stencil: midpoint in [0.06, 0.94] + halfLen <= 0.42 keeps
        // every fiber strictly inside the 2x2 neighborhood around floor(gp - 0.5).
        vec2 gp = p * GRID_FREQ + layerShift;
        ivec2 baseCell = nm_lattice_ivec2(gp - vec2(0.5));

        for (int dy = 0; dy <= 1; dy++) {
            for (int dx = 0; dx <= 1; dx++) {
                ivec2 cell = baseCell + ivec2(dx, dy);
                uvec3 rA = nm_pcg3d(uvec3(uint(cell.x), uint(cell.y), layerSeed));
                float rSpawn = float(rA.x & 0xffffu) * INV_U16;
                if (rSpawn > spawnProb) {
                    continue;
                }

                float rJx = float(rA.y & 0xffffu) * INV_U16;
                float rJy = float(rA.y >> 16u) * INV_U16;
                vec2 jitter = vec2(0.06 + 0.88 * rJx, 0.06 + 0.88 * rJy);
                vec2 pMid = (vec2(cell) + jitter - layerShift) * invGrid;

                float rLen = float(rA.x >> 16u) * INV_U16;
                float halfLen = (0.24 + 0.18 * rLen) * invGrid;
                float reach = halfLen + halfWidth + aa;
                vec2 dp = p - pMid;
                if (dot(dp, dp) > reach * reach) {
                    continue;
                }

                float kink = 5.0 + float((rA.x >> 12u) % 5u);
                float rAng = float(rA.z & 0xffffu) * INV_U16;
                float rBend = float(rA.z >> 16u) * INV_U16;
                float ang = rAng * TAU + flowVal * kink * TAU;
                float bend = clamp((flowVal - 0.5) * (0.25 * kink) + (rBend - 0.5) * 1.15, -1.25, 1.25);

                // Single cos/sin for base angle plus bend rotation
                float ca = cos(ang);
                float sa = sin(ang);
                float cb = cos(bend);
                float sb = sin(bend);
                vec2 dir0 = vec2(ca * cb + sa * sb, sa * cb - ca * sb);
                vec2 dir1 = vec2(ca * cb - sa * sb, sa * cb + ca * sb);

                vec2 pStart = pMid - dir0 * halfLen;
                vec2 pEnd = pMid + dir1 * halfLen;

                vec2 dt0 = segDistT(p, pStart, pMid);
                vec2 dt1 = segDistT(p, pMid, pEnd);
                bool useFirst = dt0.x <= dt1.x;
                float d2 = useFirst ? dt0.x : dt1.x;
                float u = useFirst ? (dt0.y * 0.5) : (0.5 + dt1.y * 0.5);
                float exposure = 1.0 - abs(1.0 - 2.0 * u);
                float w = halfWidth * (0.35 + 0.65 * exposure);
                float cov = (1.0 - smoothstep(max(w - aa, 0.0), w + aa, sqrt(d2))) * exposure;

                if (cov > 0.001) {
                    uvec3 rC = nm_pcg3d(rA ^ uvec3(0x13198a2eu, 0x03707344u, 0xa4093822u));
                    float bright = 0.85 + 0.30 * valueNoise2D(p * 128.0, brightSeed);
                    vec3 fiberRgb = vec3(
                        55.0 + nm_hash_to_unorm(rC.x) * 200.0,
                        55.0 + nm_hash_to_unorm(rC.y) * 200.0,
                        55.0 + nm_hash_to_unorm(rC.z) * 200.0
                    ) * (1.0 / 255.0);
                    fiberRgb = clamp(fiberRgb * bright, vec3(0.0), vec3(1.0));

                    float srcA = clamp(cov * 0.78, 0.0, 1.0);
                    accRgb = fiberRgb * srcA + accRgb * (1.0 - srcA);
                    accAlpha = srcA + accAlpha * (1.0 - srcA);
                }
            }
        }
    }

    float outA = accAlpha * alpha;
    vec3 result = base.rgb * (1.0 - outA) + accRgb * alpha;
    fragColor = vec4(result, base.a);
}
