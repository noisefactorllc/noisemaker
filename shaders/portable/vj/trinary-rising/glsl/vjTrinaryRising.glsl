#version 300 es
precision highp float;

uniform vec2 resolution;
uniform float time;
uniform float zoom;
uniform float phase;
uniform float bass;
uniform float mid;
uniform float treble;
uniform float hue;
uniform float glow;
uniform float backdrop;
out vec4 fragColor;

const float TAU = 6.28318530718;

vec2 rot(vec2 v, float a) {
    return cos(a) * v + sin(a) * vec2(-v.y, v.x);
}

float angleOf(vec2 v) {
    return atan(v.y, v.x + 0.000001);
}

float cell(float x) {
    return fract(x + 0.5) - 0.5;
}

float bell(float x) {
    return 1.0 / (1.0 + x * x);
}

float ridge(float x) {
    float v = max(0.0, x);
    float v2 = v * v;
    return v2 * v2 * v2;
}

vec3 pigment(float tint) {
    vec3 dye = vec3(0.5) + 0.5 * cos(TAU * (vec3(hue + tint) + vec3(0.0, 0.67, 0.33)));
    return dye * dye + vec3(0.016, 0.008, 0.028);
}

// Pixel footprint controls the core. The wider optical halo stays in field units.
vec3 neon(float d, float width, float tint) {
    float span = max(width, 0.55 * fwidth(d));
    float core = bell(d / span) * (width / span);
    float halo = bell(d / (span + 4.0 * width)) * (width / span);
    return pigment(tint) * (1.95 * core + 0.55 * glow * halo) + vec3(0.55 * core * core);
}

// Signed profile of a rounded band with a moving reflection and two cut edges.
vec3 enamel(float d, float width, float tint, float light) {
    float v = d / width;
    float aa = max(fwidth(v), 0.001);
    float cover = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, abs(v));
    float sheen = ridge(cos(3.6 * v + light)) + 0.22 * ridge(cos(11.0 * v - light));
    vec3 metal = pigment(tint + 0.1 * v) * (0.14 + 0.96 * sheen);
    return cover * (metal + vec3(0.34 * sheen * sheen)) + 0.64 * neon(abs(d) - width, width * 0.065, tint + 0.14);
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    // A separate horizon and foreground let the low band lift the terrain.
    vec2 moon = p - vec2(0.0, 0.34);
    float r = length(moon);
    float radius = 0.31 + 0.066 * bass;
    float a = angleOf(moon);
    col = pigment(0.08) * (0.14 * bell(4.0 * r) + 0.21 * bell(3.0 * (p.y + 0.22)));
    vec2 stars = rot(p, 0.08 * sin(t)) * 13.0;
    vec2 center = floor(stars);
    vec2 seed = fract(center * vec2(0.1317, 0.0931));
    seed += vec2(dot(seed, seed.yx + vec2(19.19)));
    float flicker = 19.0 * fract((seed.x + seed.y) * seed.y);
    float star = length(fract(stars) - vec2(0.5) - 0.36 * sin(vec2(flicker, 3.1 * flicker)));
    col += vec3(bell(star * 23.0) * ridge(sin(13.0 * flicker - t)) * (0.27 + 0.72 * treble));
    for (int k = 0; k < 3; k++) {
        float s = float(k) - 1.0;
        vec2 q = moon - vec2(s * (0.79 + mid * 0.22), 0.16 * cos(t + 2.0 * s));
        float d = length(q) - radius * (1.0 - 0.44 * abs(s));
        col *= smoothstep(-0.012, 0.003, d);
        col += pigment(0.061 + s * 0.17) * (0.49 + 0.58 * ridge(cos(angleOf(q) + t + s))) * bell(33.0 * (d + 0.037));
        col += enamel(d, 0.022, s * 0.17, q.x * 7.0 + t);
        col += pigment(s * 0.17) * 0.44 * bell(14.0 * d);
    }
    float h = -p.y - 0.15 + 0.09 * bass;
    float z = 1.0 / (0.084 + max(0.0, h));
    float x = p.x * z + 0.28 * cos(0.72 * z + t);
    float grid = min(abs(cell(x * 0.92)), abs(cell(1.5 * z - t / TAU)));
    vec3 floorLight = neon(grid, 0.017 + 0.014 * treble, 0.12 + 0.02 * z);
    floorLight += neon(abs(x) - 1.63, 0.027, 0.25);
    float distant = 1.0 - smoothstep(0.21, 0.64, fwidth(z));
    floorLight *= (0.13 + 0.87 * distant) * smoothstep(0.0, 0.127, h);
    col = mix(col, floorLight, smoothstep(-0.003, 0.012, h));
    col += pigment(0.23) * 0.21 * bell(h * 26.0);

    // Removing the dark field changes coverage while preserving premultiplied radiance.
    vec3 rgb = vec3(1.0) - exp(-max(col, vec3(0.0)));
    float peak = max(rgb.r, max(rgb.g, rgb.b));
    float alpha = mix(peak, 1.0, backdrop);
    fragColor = vec4(rgb, alpha);
}
