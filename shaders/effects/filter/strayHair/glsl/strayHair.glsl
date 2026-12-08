#version 300 es
precision highp float;
precision highp int;

uint nm_hash_u32(uint u) {
    uint state = u * 747796405u + 2891336453u;
    uint word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
    return (word >> 22u) ^ word;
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
const float GRID_FREQ = 2.4;
const float INV_U8 = 1.0 / 256.0;
const float INV_U16 = 1.0 / 65536.0;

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
    float maxHalo = halfWidth + aa;
    float spawnProb = clamp(0.11 + clamp(density, 0.0, 1.0) * 0.34, 0.0, 1.0);
    uint baseSeed = nm_seed_u32(seed);
    float invGrid = 1.0 / GRID_FREQ;
    float baseAngle = nm_hash_to_unorm(nm_hash_u32(baseSeed ^ 0x6c8e9cf5u)) * TAU;

    vec3 accRgb = vec3(0.0);
    float accAlpha = 0.0;

    // Two shifted 1x1 cell layers (2 cells/pixel total). Each stray hair is an
    // analytic cubic arc strictly bounded inside its own cell for exact tiling.
    for (int layer = 0; layer < 2; layer++) {
        uint layerSeed = baseSeed * 1000u + uint(layer) * 197u + 42u;
        uint ls = nm_hash_u32(layerSeed ^ 0x243f6a88u);
        vec2 layerShift = vec2(float(ls & 0xffffu), float(ls >> 16u)) * INV_U16
            + vec2(float(layer) * 0.5);

        vec2 gp = p * GRID_FREQ + layerShift;
        ivec2 cell = nm_lattice_ivec2(gp);
        uint cellKey = (uint(cell.x) * 374761393u) ^ (uint(cell.y) * 668265263u) ^ layerSeed;
        uint h0 = nm_hash_u32(cellKey);
        float rSpawn = float(h0 & 0xffu) * INV_U8;
        if (rSpawn > spawnProb) {
            continue;
        }

        float rLen = float((h0 >> 8u) & 0xffu) * INV_U8;
        float rJx = float((h0 >> 16u) & 0xffu) * INV_U8;
        float rJy = float(h0 >> 24u) * INV_U8;

        float haloCell = maxHalo * GRID_FREQ;
        float maxHalfCell = max((0.49 - haloCell) / 1.15, 0.04);
        float halfLenCell = min(0.18 + 0.16 * rLen, maxHalfCell);
        float margin = halfLenCell * 1.15 + haloCell;
        float span = max(1.0 - 2.0 * margin, 0.0);
        vec2 pMid = (vec2(cell) + vec2(margin + span * rJx, margin + span * rJy) - layerShift) * invGrid;

        float halfLen = halfLenCell * invGrid;
        float reach = halfLen * 1.15 + maxHalo;
        vec2 dp = p - pMid;
        if (dot(dp, dp) > reach * reach) {
            continue;
        }

        uint h1 = nm_hash_u32(h0 ^ 0x85ebca6bu);
        float rAng = float(h1 & 0xffu) * INV_U8;
        float rC1 = float((h1 >> 8u) & 0xffu) * INV_U8;
        float rC2 = float((h1 >> 16u) & 0xffu) * INV_U8;
        float ang = baseAngle + (rAng - 0.5) * 1.4;
        float c1 = (rC1 - 0.5) * 0.72;
        float c2 = (rC2 - 0.5) * 0.48;

        vec2 dir = vec2(cos(ang), sin(ang));
        float u = dp.x * dir.x + dp.y * dir.y;
        float v = -dp.x * dir.y + dp.y * dir.x;
        float uClamp = clamp(u, -halfLen, halfLen);
        float s = uClamp / max(halfLen, 1e-6);
        float s2 = s * s;
        float curveY = (c1 * (s2 - 0.333333) + c2 * s * (s2 - 0.5)) * halfLen;
        float slope = 2.0 * c1 * s + c2 * (3.0 * s2 - 0.5);
        float dx = u - uClamp;
        float dy = v - curveY;
        float d2 = dx * dx + (dy * dy) / (1.0 + slope * slope);

        float exposure = 1.0 - abs(s);
        float w = halfWidth * (0.25 + 0.75 * exposure);
        float maxDist = w + aa;
        if (d2 >= maxDist * maxDist) {
            continue;
        }

        float cov = (1.0 - smoothstep(max(w - aa, 0.0), maxDist, sqrt(d2))) * exposure;
        if (cov > 0.001) {
            uint hC = nm_hash_u32(h1 ^ 0x13198a2eu);
            float bright = 0.67 + 0.33 * float(hC >> 24u) * INV_U8;
            vec3 hairRgb = vec3(
                float(hC & 0xffu) * INV_U8 * 30.0,
                float((hC >> 8u) & 0xffu) * INV_U8 * 30.0,
                float((hC >> 16u) & 0xffu) * INV_U8 * 30.0
            ) * (1.0 / 255.0);
            hairRgb = clamp(hairRgb * bright, vec3(0.0), vec3(1.0));

            float srcA = clamp(cov * 0.78, 0.0, 1.0);
            accRgb = hairRgb * srcA + accRgb * (1.0 - srcA);
            accAlpha = srcA + accAlpha * (1.0 - srcA);
        }
    }

    float outA = accAlpha * alpha;
    vec3 result = base.rgb * (1.0 - outA) + accRgb * alpha;
    fragColor = vec4(result, base.a);
}
