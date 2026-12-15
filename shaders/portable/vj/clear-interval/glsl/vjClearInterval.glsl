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

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    // A separate horizon and foreground let the low band lift the terrain.
    vec2 moon = p - vec2(0.25 * sin(t), 0.32 + 0.09 * cos(t));
    float r = length(moon);
    float radius = 0.36 + 0.066 * bass;
    float a = angleOf(moon);
    col = pigment(0.08) * (0.14 * bell(4.0 * r) + 0.21 * bell(3.0 * (p.y + 0.22)));
    vec2 stars = rot(p, 0.08 * sin(t)) * 13.0;
    vec2 center = floor(stars);
    vec2 seed = fract(center * vec2(0.1317, 0.0931));
    seed += vec2(dot(seed, seed.yx + vec2(19.19)));
    float flicker = 19.0 * fract((seed.x + seed.y) * seed.y);
    float star = length(fract(stars) - vec2(0.5) - 0.36 * sin(vec2(flicker, 3.1 * flicker)));
    col += vec3(bell(star * 23.0) * ridge(sin(13.0 * flicker - t)) * (0.27 + 0.72 * treble));
    float x = p.x - 0.081 * sin(p.y * 4.2 - t);
    float width = 0.027 + 0.16 * mid + 0.33 * p.y * p.y;
    col += pigment(0.1 * p.y) * bell(x / width) * (0.43 + 0.86 * bass);
    col += vec3(1.9 * bell(5.0 * x / width) * bell(1.42 * p.y));
    col += neon(abs(x) - width, 0.003, 0.35) * ridge(cos(6.0 * p.y - t));
    float h = -p.y - 0.17 + 0.06 * bass;
    float z = 1.0 / (0.19 + max(0.0, h));
    float seaX = p.x * z;
    float wave = (0.004 + 0.013 * treble) * sin(24.0 * seaX + 6.0 * z + t) + 0.03 * sin(6.0 * seaX + z - t);
    float ripple = cell((z + wave) * 4.43 - 2.0 * t / TAU);
    float mask = bell((moon.x + wave) * (2.1 + 0.51 * z));
    vec3 sea = (0.08 + mask * 0.71) * neon(ripple, 0.057 + 0.05 * treble, 0.23 + 0.061 * z);
    sea += pigment(0.043) * mask * 0.21 * bell(h * 2.0);
    float split = h + 0.063 + 0.128 * mid;
    col += pigment(-0.07) * 0.71 * bell(split * 31.0) * bell(1.61 * p.x);
    col += vec3(0.56 * bell(24.0 * h) * bell(p.x * 2.8));
    sea += pigment(0.035) * 0.61 * bell((x + wave) * 14.0) * bell(h * 1.8);
    col = mix(col, sea, smoothstep(-0.004, 0.005, h));
    col += neon(h, 0.002, 0.1) * 0.48;

    // Removing the dark field changes coverage while preserving premultiplied radiance.
    vec3 rgb = vec3(1.0) - exp(-max(col, vec3(0.0)));
    float peak = max(rgb.r, max(rgb.g, rgb.b));
    float alpha = mix(peak, 1.0, backdrop);
    fragColor = vec4(rgb, alpha);
}
