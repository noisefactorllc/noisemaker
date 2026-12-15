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

float pulse(float t) {
    return 0.5 + 0.5 * cos(t);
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
    vec2 moon = p - vec2(0.26 * cos(t), 0.19);
    float r = length(moon);
    float radius = 0.53 + 0.066 * bass;
    float a = angleOf(moon);
    col = pigment(0.08) * (0.14 * bell(4.0 * r) + 0.21 * bell(3.0 * (p.y + 0.22)));
    vec2 stars = rot(p, 0.08 * sin(t)) * 13.0;
    vec2 center = floor(stars);
    vec2 seed = fract(center * vec2(0.1317, 0.0931));
    seed += vec2(dot(seed, seed.yx + vec2(19.19)));
    float flicker = 19.0 * fract((seed.x + seed.y) * seed.y);
    float star = length(fract(stars) - vec2(0.5) - 0.36 * sin(vec2(flicker, 3.1 * flicker)));
    col += vec3(bell(star * 23.0) * ridge(sin(13.0 * flicker - t)) * (0.27 + 0.72 * treble));
    float arch = length(vec2(moon.x, max(0.0, moon.y))) - radius;
    float rain = cell(moon.x * 25.0);
    float drop = ridge(cos(9.0 * p.y + floor(25.0 * moon.x + 0.5) * 2.32 + 3.0 * t));
    col += enamel(arch, 0.036, 0.08, 4.0 * a + t);
    col += neon(rain, 0.067, -0.048) * (0.62 + 1.11 * mid) * (0.19 + drop) * (1.0 - smoothstep(-0.06, 0.0, arch));
    float h = -p.y - 0.17 + 0.06 * bass;
    float z = 1.0 / (0.19 + max(0.0, h));
    float x = p.x * z;
    float wave = (0.004 + 0.013 * treble) * sin(24.0 * x + 6.0 * z + t) + 0.03 * sin(6.0 * x + z - t);
    float d = cell((z + wave) * 4.43 - 2.0 * t / TAU);
    float mask = bell((moon.x + wave) * (2.1 + 0.51 * z));
    vec3 sea = (0.08 + mask * 0.71) * neon(d, 0.057 + 0.05 * treble, 0.008 + 0.015 * z);
    sea += pigment(0.043) * mask * 0.21 * bell(h * 2.0);
    float glint = length(vec2(moon.x + wave, max(0.0, h - 0.32 + 0.65 * wave))) - radius;
    sea += (0.25 + 0.66 * pulse(z * 23.0 + t)) * neon(glint, 0.024, -0.02);
    sea += neon(cell(25.0 * (moon.x + wave)), 0.067, 0.037) * (1.0 - smoothstep(-0.1, 0.0, glint)) * drop;
    col = mix(col, sea, smoothstep(-0.004, 0.005, h));
    col += neon(h, 0.002, 0.1) * 0.48;

    // Removing the dark field changes coverage while preserving premultiplied radiance.
    vec3 rgb = vec3(1.0) - exp(-max(col, vec3(0.0)));
    float peak = max(rgb.r, max(rgb.g, rgb.b));
    float alpha = mix(peak, 1.0, backdrop);
    fragColor = vec4(rgb, alpha);
}
