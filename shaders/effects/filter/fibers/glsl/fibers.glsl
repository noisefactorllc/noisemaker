#version 300 es
precision highp float;
precision highp int;

uint nm_hash_u32(uint x) {
    uint h = (x ^ (x >> 15u)) * 0x85ebca6bu;
    return h ^ (h >> 13u);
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

const float GRID_FREQ = 44.0;

void main() {
    vec4 base = texelFetch(inputTex, ivec2(gl_FragCoord.xy), 0);
    vec2 p = (gl_FragCoord.xy + tileOffset) * (GRID_FREQ / max(min(fullResolution.x, fullResolution.y), 1.0));
    vec2 gp = vec2(0.8 * p.x - 0.6 * p.y, 0.6 * p.x + 0.8 * p.y);
    ivec2 cell = nm_lattice_ivec2(gp);
    uint cellKey = (uint(cell.x) & 0xffffu) | (uint(cell.y) << 16u);
    uint h0 = nm_hash_u32(cellKey ^ (nm_seed_u32(seed) * 0x6c8e9cf5u + 1u));
    if ((h0 & 0xffu) > uint(82.0 + clamp(density, 0.0, 1.0) * 173.0)) {
        fragColor = base;
        return;
    }

    vec2 dp = fract(gp) - vec2(
        0.41 + float((h0 >> 19u) & 63u) * (0.18 / 63.0),
        0.41 + float(h0 >> 25u) * (0.18 / 127.0)
    );
    vec2 q = (h0 & 0x100u) != 0u ? dp.yx : dp;
    float sgn = (h0 & 0x200u) != 0u ? 1.0 : -1.0;
    float u = (h0 & 0x400u) != 0u ? (q.x + sgn * q.y) * 0.707107 : q.x;
    float v = (h0 & 0x400u) != 0u ? (q.y - sgn * q.x) * 0.707107 : q.y;

    float halfLen = 0.17 + float((h0 >> 11u) & 7u) * 0.013;
    float bend = float((h0 >> 14u) & 7u) * 0.17 - 0.60;
    float tilt = float((h0 >> 17u) & 7u) * 0.12 - 0.42;
    float nd = abs(v - ((bend * u + tilt) * u - bend * 0.02)) * 9.5;
    float cov = max(1.0 - nd, 0.0) * clamp((halfLen - abs(u)) * 6.5, 0.0, 1.0);
    if (cov <= 0.0) {
        fragColor = base;
        return;
    }

    uint hC = nm_hash_u32(h0 ^ 0x13198a2eu);
    float bright = 0.92 + float(hC >> 24u) * (0.28 / 255.0);
    vec3 fiberRgb = clamp(vec3(
        75.0 + float(hC & 0xffu) * (180.0 / 255.0),
        75.0 + float((hC >> 8u) & 0xffu) * (180.0 / 255.0),
        75.0 + float((hC >> 16u) & 0xffu) * (180.0 / 255.0)
    ) * (bright / 255.0), vec3(0.0), vec3(1.0));

    float outA = clamp(cov * 0.95, 0.0, 1.0) * max(alpha, 0.0);
    fragColor = vec4(mix(base.rgb, fiberRgb, outA), base.a);
}
