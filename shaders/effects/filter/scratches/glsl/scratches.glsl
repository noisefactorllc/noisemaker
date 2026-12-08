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

const float GRID_FREQ = 17.0;

void main() {
    vec4 base = texelFetch(inputTex, ivec2(gl_FragCoord.xy), 0);
    vec2 p = (gl_FragCoord.xy + tileOffset) * (GRID_FREQ / max(min(fullResolution.x, fullResolution.y), 1.0));
    vec2 gp = vec2(0.8 * p.x - 0.6 * p.y, 0.6 * p.x + 0.8 * p.y);
    ivec2 cell = nm_lattice_ivec2(gp);
    uint cellKey = (uint(cell.x) & 0xffffu) | (uint(cell.y) << 16u);
    uint h0 = nm_hash_u32(cellKey ^ (nm_seed_u32(seed) * 0x6c8e9cf5u));
    if ((h0 & 0xffu) > uint(90.0 + clamp(density, 0.0, 1.0) * 145.0)) {
        fragColor = base;
        return;
    }

    vec2 dp = fract(gp) - vec2(
        0.45 + float((h0 >> 19u) & 63u) * (0.10 / 63.0),
        0.45 + float(h0 >> 25u) * (0.10 / 127.0)
    );
    vec2 q = (h0 & 0x100u) != 0u ? dp.yx : dp;
    float sgn = (h0 & 0x200u) != 0u ? 1.0 : -1.0;
    float u = (h0 & 0x400u) != 0u ? (q.x + sgn * q.y) * 0.707107 : q.x;
    float v = (h0 & 0x400u) != 0u ? (q.y - sgn * q.x) * 0.707107 : q.y;

    float halfLen = 0.24 + float((h0 >> 13u) & 7u) * 0.028;
    float bend = float((h0 >> 16u) & 7u) * 0.06 - 0.21;
    float tilt = float((h0 >> 11u) & 7u) * 0.11 - 0.385;
    float nd = abs(v - ((bend * u + tilt) * u - bend * 0.02)) * 36.0;
    float sc = clamp((1.0 - nd) * 1.15, 0.0, 1.0) * clamp((halfLen - abs(u)) * 12.0, 0.0, 1.0) * max(alpha, 0.0);
    fragColor = vec4(max(base.rgb, vec3(sc)), base.a);
}
