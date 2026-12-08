#version 300 es
precision highp float;
precision highp int;

uint nm_hash_u32(uint u) {
    uint state = u * 747796405u + 2891336453u;
    uint word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
    return (word >> 22u) ^ word;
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
const float GRID_FREQ = 48.0;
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

    float halfWidth = 0.5 * max(2.1 * px, 1.0 / 270.0);
    float aa = 0.75 * px;
    float spawnProb = clamp(0.32 + clamp(density, 0.0, 1.0) * 0.68, 0.0, 1.0);
    uint baseSeed = nm_seed_u32(seed);
    float invGrid = 1.0 / GRID_FREQ;

    uint layerSeed = baseSeed * 1000u + 1u;
    uint ls = nm_hash_u32(layerSeed ^ 0x243f6a88u);
    vec2 layerShift = vec2(float(ls & 0xffffu), float(ls >> 16u)) * INV_U16;

    // 2x2 centered stencil: midpoint in [0.06, 0.94] + halfLen <= 0.46 keeps
    // every fiber strictly inside the 2x2 neighborhood around floor(gp - 0.5).
    vec2 gp = p * GRID_FREQ + layerShift;
    ivec2 baseCell = nm_lattice_ivec2(gp - vec2(0.5));

    vec3 accRgb = vec3(0.0);
    float accAlpha = 0.0;

    for (int dy = 0; dy <= 1; dy++) {
        for (int dx = 0; dx <= 1; dx++) {
            ivec2 cell = baseCell + ivec2(dx, dy);
            uint cellKey = (uint(cell.x) * 374761393u) ^ (uint(cell.y) * 668265263u) ^ layerSeed;
            uint h0 = nm_hash_u32(cellKey);
            float rSpawn = float(h0 & 0xffu) * INV_U8;
            if (rSpawn > spawnProb) {
                continue;
            }

            float rLen = float((h0 >> 8u) & 0xffu) * INV_U8;
            float rJx = float((h0 >> 16u) & 0xffu) * INV_U8;
            float rJy = float(h0 >> 24u) * INV_U8;
            vec2 jitter = vec2(0.06 + 0.88 * rJx, 0.06 + 0.88 * rJy);
            vec2 pMid = (vec2(cell) + jitter - layerShift) * invGrid;

            float halfLen = (0.30 + 0.16 * rLen) * invGrid;
            float reach = halfLen + halfWidth + aa;
            vec2 dp = p - pMid;
            if (dot(dp, dp) > reach * reach) {
                continue;
            }

            uint h1 = nm_hash_u32(h0 ^ 0x85ebca6bu);
            float rAng = float(h1 & 0xffffu) * INV_U16;
            float rBend = float(h1 >> 16u) * INV_U16;
            float ang = rAng * TAU;
            float bendRatio = (rBend - 0.5) * 0.64;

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

            float exposure = min(1.0, (1.0 - t) * 1.45);
            float w = halfWidth * (0.40 + 0.60 * exposure);
            float maxDist = w + aa;
            if (d2 >= maxDist * maxDist) {
                continue;
            }

            float cov = (1.0 - smoothstep(max(w - aa, 0.0), maxDist, sqrt(d2))) * exposure;
            if (cov > 0.001) {
                uint hC = nm_hash_u32(h1 ^ 0x13198a2eu);
                float bright = 0.92 + 0.28 * float(hC >> 24u) * INV_U8;
                vec3 fiberRgb = vec3(
                    75.0 + float(hC & 0xffu) * INV_U8 * 180.0,
                    75.0 + float((hC >> 8u) & 0xffu) * INV_U8 * 180.0,
                    75.0 + float((hC >> 16u) & 0xffu) * INV_U8 * 180.0
                ) * (1.0 / 255.0);
                fiberRgb = clamp(fiberRgb * bright, vec3(0.0), vec3(1.0));

                float srcA = clamp(cov * 0.92, 0.0, 1.0);
                accRgb = fiberRgb * srcA + accRgb * (1.0 - srcA);
                accAlpha = srcA + accAlpha * (1.0 - srcA);
            }
        }
    }

    float outA = accAlpha * alpha;
    vec3 result = base.rgb * (1.0 - outA) + accRgb * alpha;
    fragColor = vec4(result, base.a);
}
