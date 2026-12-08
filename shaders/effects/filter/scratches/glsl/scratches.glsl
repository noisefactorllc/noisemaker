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
uniform float alpha;
uniform int seed;
uniform vec2 tileOffset;
uniform vec2 fullResolution;

out vec4 fragColor;

const float GRID_FREQ = 20.0;

void main() {
    vec4 base = texelFetch(inputTex, ivec2(gl_FragCoord.xy), 0);
    vec2 p = (gl_FragCoord.xy + tileOffset) * (GRID_FREQ / max(min(fullResolution.x, fullResolution.y), 1.0));
    vec2 gp = vec2(0.8 * p.x - 0.6 * p.y, 0.6 * p.x + 0.8 * p.y);
    ivec2 cell = nm_lattice_ivec2(gp);
    uint baseSeed = nm_seed_u32(seed);
    uint cellKey = (uint(cell.x) & 0xffffu) | (uint(cell.y) << 16u);
    uint h0 = nm_hash_u32(cellKey ^ (baseSeed * 0x6c8e9cf5u));
    if ((h0 & 0xffu) > uint(60.0 + clamp(density, 0.0, 1.0) * 145.0)) {
        fragColor = base;
        return;
    }

    vec2 dp = fract(gp) - vec2(
        0.40 + float((h0 >> 19u) & 63u) * (0.20 / 63.0),
        0.40 + float(h0 >> 25u) * (0.20 / 127.0)
    );
    bool aligned = (h0 & 0x1000u) != 0u;
    uint ab = aligned ? baseSeed : (h0 >> 8u);
    vec2 q = (ab & 1u) != 0u ? dp.yx : dp;
    float sgn = (ab & 2u) != 0u ? 1.0 : -1.0;
    float u = (ab & 4u) != 0u ? (q.x + sgn * q.y) * 0.707107 : q.x;
    float v = (ab & 4u) != 0u ? (q.y - sgn * q.x) * 0.707107 : q.y;

    float halfLen = 0.16 + float((h0 >> 13u) & 7u) * 0.023;
    float bend = float((h0 >> 16u) & 7u) * 0.08 - 0.28;
    float randTilt = float((h0 >> 9u) & 7u) * 0.12 - 0.42;
    float baseTilt = float((baseSeed >> 3u) & 7u) * 0.12 - 0.42;
    float tilt = aligned ? (baseTilt + randTilt * 0.28) : randTilt;
    float nd = abs(v - ((bend * u + tilt) * u - bend * 0.015)) * 34.0;
    float sc = max(1.0 - nd, 0.0) * clamp((halfLen - abs(u)) * 5.0, 0.0, 1.0) * max(alpha, 0.0);
    fragColor = vec4(max(base.rgb, vec3(sc)), base.a);
}
