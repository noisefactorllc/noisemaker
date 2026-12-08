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
const float GRID_FREQ = 15.0;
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

    float halfWidth = 0.5 * max(0.85 * px, 1.0 / 950.0);
    float aa = 0.75 * px;
    float maxDist = halfWidth + aa;
    float maxDist2 = maxDist * maxDist;
    float spawnProb = clamp(0.28 + clamp(density, 0.0, 1.0) * 0.70, 0.0, 1.0);
    uint baseSeed = nm_seed_u32(seed);
    float invGrid = 1.0 / GRID_FREQ;
    float baseAngle = nm_hash_to_unorm(nm_hash_u32(baseSeed ^ 0x6c8e9cf5u)) * TAU;

    float scratchMask = 0.0;

    // Two 1x1 cell layers (2 cells/pixel total): layer 0 carries grain-aligned
    // obedient scratches; layer 1 is rotated by an exact (0.8, 0.6) frame and
    // carries unruly crossing scratches so no lattice pattern can appear.
    for (int layer = 0; layer < 2; layer++) {
        uint layerSeed = baseSeed * 1000u + uint(layer) * 251u + 1u;
        uint ls = nm_hash_u32(layerSeed ^ 0x243f6a88u);
        vec2 layerShift = vec2(float(ls & 0xffffu), float(ls >> 16u)) * INV_U16;
        vec2 lp = layer == 1
            ? vec2(0.8 * p.x - 0.6 * p.y, 0.6 * p.x + 0.8 * p.y)
            : p;

        vec2 gp = lp * GRID_FREQ + layerShift;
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

        float haloCell = maxDist * GRID_FREQ;
        float maxHalfCell = max((0.49 - haloCell) / 1.06, 0.04);
        float halfLenCell = min(0.12 + 0.30 * rLen, maxHalfCell);
        float margin = halfLenCell * 1.06 + haloCell;
        float span = max(1.0 - 2.0 * margin, 0.0);
        vec2 pMid = (vec2(cell) + vec2(margin + span * rJx, margin + span * rJy) - layerShift) * invGrid;

        float halfLen = halfLenCell * invGrid;
        float reach = halfLen * 1.06 + maxDist;
        vec2 dp = lp - pMid;
        if (dot(dp, dp) > reach * reach) {
            continue;
        }

        uint h1 = nm_hash_u32(h0 ^ 0x85ebca6bu);
        float rAng = float(h1 & 0xffffu) * INV_U16;
        float rBend = float(h1 >> 16u) * INV_U16;
        float ang = layer == 1
            ? (baseAngle + (rAng - 0.5) * TAU)
            : (baseAngle + (rAng - 0.5) * 0.55);
        float bendRatio = (rBend - 0.5) * 0.24;

        vec2 dir = vec2(cos(ang), sin(ang));
        float lu = abs(dp.x * dir.x + dp.y * dir.y);
        float lv = -dp.x * dir.y + dp.y * dir.x;
        float segX = halfLen * (1.0 - 0.22 * bendRatio * bendRatio);
        float segY = halfLen * bendRatio;
        float denom = segX * segX + segY * segY;
        float t = clamp((lu * segX + lv * segY) / max(denom, 1e-12), 0.0, 1.0);
        float dxSeg = lu - segX * t;
        float dySeg = lv - segY * t;
        float d2 = dxSeg * dxSeg + dySeg * dySeg;
        if (d2 >= maxDist2) {
            continue;
        }

        float exposure = min(1.0, (1.0 - t) * 1.6);
        float cov = (1.0 - smoothstep(max(halfWidth - aa, 0.0), maxDist, sqrt(d2))) * exposure;
        scratchMask = max(scratchMask, cov);
    }

    float scratchStrength = clamp(scratchMask * alpha, 0.0, 1.0);
    vec3 result = max(base.rgb, vec3(scratchStrength));
    fragColor = vec4(result, base.a);
}
