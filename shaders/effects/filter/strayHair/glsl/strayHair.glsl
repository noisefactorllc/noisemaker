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

uniform sampler2D inputTex;
uniform float density;
uniform float alpha;
uniform int seed;
uniform vec2 tileOffset;
uniform vec2 fullResolution;

out vec4 fragColor;

void main() {
    vec4 base = texelFetch(inputTex, ivec2(gl_FragCoord.xy), 0);
    vec2 fullRes = fullResolution;
    float invMin = 1.0 / max(min(fullRes.x, fullRes.y), 1.0);
    vec2 span = (fullRes * invMin - vec2(0.26)) * (1.0 / 255.0);
    vec2 p = (gl_FragCoord.xy + tileOffset) * invMin;
    uint s = nm_seed_u32(seed) * 0x9e3779b1u;

    uint h = nm_hash_u32(s ^ 0x243f6a88u);
    vec2 dp = p - (vec2(0.13) + vec2(float(h & 0xffu), float((h >> 8u) & 0xffu)) * span);
    float m = dot(dp, dp);

    if (density > 0.55) {
        uint h1 = nm_hash_u32(s ^ 0x85ebca6bu);
        vec2 t1 = p - (vec2(0.13) + vec2(float(h1 & 0xffu), float((h1 >> 8u) & 0xffu)) * span);
        float m1 = dot(t1, t1);
        bool k1 = m1 < m;
        dp = k1 ? t1 : dp;
        h = k1 ? h1 : h;
        m = min(m, m1);
    }
    if (m >= 0.013) {
        fragColor = base;
        return;
    }

    vec2 q = (h & 0x10000u) != 0u ? dp.yx : dp;
    float sgn = (h & 0x20000u) != 0u ? 1.0 : -1.0;
    float u = (h & 0x40000u) != 0u ? (q.x + sgn * q.y) * 0.707107 : q.x;
    float v = (h & 0x40000u) != 0u ? (q.y - sgn * q.x) * 0.707107 : q.y;

    float b = float((h >> 19u) & 15u) * 0.55 - 4.125;
    float t = float((h >> 23u) & 15u) * 0.056 - 0.42;
    float halfLen = 0.068 + float((h >> 27u) & 7u) * 0.005;
    float invR = min(420.0, 0.72 * max(min(fullResolution.x, fullResolution.y), 1.0));
    float nd = abs(v - ((b * u + t) * u - b * 0.0022)) * invR;
    float outA = max(1.0 - nd, 0.0) * clamp((halfLen - abs(u)) * 18.0, 0.0, 1.0) * 0.85 * max(alpha, 0.0);
    fragColor = vec4(mix(base.rgb, vec3(0.05), outA), base.a);
}
