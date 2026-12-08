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
uniform float alpha;
uniform int seed;
uniform vec2 tileOffset;
uniform vec2 fullResolution;

out vec4 fragColor;

const float TAU = 6.28318530718;
const float CELL_U = 0.14;
const float CELL_V = 0.036;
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

    float halfWidth = 0.5 * max(0.75 * px, 1.0 / 1024.0);
    float aa = 0.75 * px;
    float spawnProb = clamp(0.18 + clamp(density, 0.0, 1.0) * 0.72, 0.0, 1.0);
    uint baseSeed = nm_seed_u32(seed);
    float invCellU = 1.0 / CELL_U;
    float invCellV = 1.0 / CELL_V;
    float maxV = 0.38 * CELL_V + halfWidth + aa;

    float scratchMask = 0.0;

    for (int layer = 0; layer < 4; layer++) {
        uint layerSeed = baseSeed * 1000u + uint(layer) * 251u + 1u;
        uint flowSeed = nm_hash_u32(layerSeed ^ 0x9e3779b9u);
        float flowFreq = 2.0 + float(layerSeed % 3u);
        float kink = 0.125 + float(layerSeed % 50u) / 400.0;
        float duration = 2.0 + float(layerSeed % 3u);
        bool isUnruly = (layer & 1) == 1;

        float layerAngle = nm_hash_to_unorm(nm_hash_u32(layerSeed ^ 0x6c8e9cf5u)) * TAU;
        vec2 dir = vec2(cos(layerAngle), sin(layerAngle));
        vec2 perp = vec2(-dir.y, dir.x);

        float flowVal = valueNoise2D(p * flowFreq, flowSeed);
        float flowAng = clamp((flowVal - 0.5) * kink * TAU * 0.35, -0.14, 0.14);
        float curveBend = clamp((flowVal - 0.5) * kink * TAU * 0.45, -0.14, 0.14);

        uvec3 ls = nm_pcg3d(uvec3(layerSeed, 0x243f6a88u, 0x85a308d3u));
        vec2 layerShift = vec2(nm_hash_to_unorm(ls.x), nm_hash_to_unorm(ls.y));

        vec2 lp = vec2(dot(p, dir), dot(p, perp));
        vec2 gp = vec2(lp.x * invCellU, lp.y * invCellV) + layerShift;
        ivec2 baseCell = nm_lattice_ivec2(gp - vec2(0.5));

        for (int dv = 0; dv <= 1; dv++) {
            for (int du = 0; du <= 1; du++) {
                ivec2 cell = baseCell + ivec2(du, dv);
                uvec3 rA = nm_pcg3d(uvec3(uint(cell.x), uint(cell.y), layerSeed));
                float rSpawn = float(rA.x & 0xffffu) * INV_U16;
                if (rSpawn > spawnProb) {
                    continue;
                }

                float rU = float(rA.y & 0xffffu) * INV_U16;
                float rV = float(rA.y >> 16u) * INV_U16;
                float midU = (float(cell.x) + 0.06 + 0.88 * rU - layerShift.x) * CELL_U;
                float midV = (float(cell.y) + 0.10 + 0.80 * rV - layerShift.y) * CELL_V;

                float rLen = float(rA.x >> 16u) * INV_U16;
                float halfLen = clamp((0.04 + rLen * rLen * 0.38) * (0.68 + 0.10 * duration), 0.02, 0.42) * CELL_U;

                float padU = halfLen + halfWidth + aa;
                if (abs(lp.x - midU) > padU || abs(lp.y - midV) > maxV) {
                    continue;
                }

                float rSlope = float(rA.z & 0xffffu) * INV_U16;
                float rBend = float(rA.z >> 16u) * INV_U16;
                float unrulyJitter = isUnruly ? (rSlope - 0.5) * 0.20 : 0.0;
                float localSlope = clamp(flowAng + unrulyJitter, -0.20, 0.20);
                float bend = clamp(curveBend + (rBend - 0.5) * 0.12, -0.18, 0.18);

                // Small-angle polynomial tangent (|a| <= 0.38 rad), zero trig inside 2x2 loop
                float a0 = localSlope - bend;
                float a1 = localSlope + bend;
                vec2 sMid = vec2(midU, midV);
                vec2 d0 = vec2(1.0 - 0.5 * a0 * a0, clamp(a0, -0.22, 0.22)) * halfLen;
                vec2 d1 = vec2(1.0 - 0.5 * a1 * a1, clamp(a1, -0.22, 0.22)) * halfLen;
                vec2 sStart = sMid - d0;
                vec2 sEnd = sMid + d1;

                vec2 dt0 = segDistT(lp, sStart, sMid);
                vec2 dt1 = segDistT(lp, sMid, sEnd);
                bool useFirst = dt0.x <= dt1.x;
                float d2 = useFirst ? dt0.x : dt1.x;
                float u = useFirst ? (dt0.y * 0.5) : (0.5 + dt1.y * 0.5);
                float exposure = min(1.0, (1.0 - abs(1.0 - 2.0 * u)) * 1.2);
                float cov = (1.0 - smoothstep(max(halfWidth - aa, 0.0), halfWidth + aa, sqrt(d2))) * exposure;
                scratchMask = max(scratchMask, cov);
            }
        }
    }

    float scratchStrength = clamp(scratchMask * alpha, 0.0, 1.0);
    vec3 result = max(base.rgb, vec3(scratchStrength));
    fragColor = vec4(result, base.a);
}
