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
    vec2 moon = p - vec2(-0.43 + 0.11 * sin(t), 0.14);
    float r = length(moon);
    float radius = 0.55 + 0.066 * bass;
    float a = angleOf(moon);
    col = pigment(0.08) * (0.14 * bell(4.0 * r) + 0.21 * bell(3.0 * (p.y + 0.22)));
    vec2 stars = rot(p, 0.08 * sin(t)) * 13.0;
    vec2 center = floor(stars);
    vec2 seed = fract(center * vec2(0.1317, 0.0931));
    seed += vec2(dot(seed, seed.yx + vec2(19.19)));
    float flicker = 19.0 * fract((seed.x + seed.y) * seed.y);
    float star = length(fract(stars) - vec2(0.5) - 0.36 * sin(vec2(flicker, 3.1 * flicker)));
    col += vec3(bell(star * 23.0) * ridge(sin(13.0 * flicker - t)) * (0.27 + 0.72 * treble));
    vec2 q = rot(moon, 0.25 + 0.19 * mid);
    float band = 13.0 * q.y + sin(2.5 * q.x - t) + 0.32 * sin(19.0 * q.y + t);
    float disc = 1.0 - smoothstep(-0.005, 0.0, r - radius);
    col *= 1.0 - disc;
    float limb = sqrt(max(0.0, 1.0 - r * r / (radius * radius)));
    col += disc * pigment(0.04) * (0.47 * limb + 0.28 * ridge(1.0 - limb));
    col += disc * pigment(0.09 * cos(band)) * (0.08 + 0.42 * pulse(band)) * smoothstep(-0.5, 0.49, q.x);
    col += neon(r - radius, 0.005, 0.15);
    float orbit = length(q * vec2(1.0, 5.1 - mid)) - 1.07;
    float path = angleOf(q * vec2(1.0, 5.1 - mid));
    float debris = 0.28 + 0.65 * pulse(61.0 * path - 2.0 * t + 4.0 * mid) + 0.41 * pulse(37.0 * path - t);
    col += debris * (1.0 - disc * smoothstep(-0.04, 0.04, q.y)) * enamel(orbit, 0.095, 0.21, q.x * 2.0 + t);
    for (int i = 0; i < 6; i++) {
        float k = float(i);
        float x = p.x * (1.6 + k * 0.35) + 0.37 * k * sin(t);
        float hill = 0.1 * sin(x + 2.2 * k) + (0.063 + 0.082 * bass) * cos(2.7 * x + k + t)
            + 0.047 * cos(7.0 * x + t) + 0.018 * sin(19.0 * x - t);
        float d = p.y + 0.18 + k * 0.145 - hill;
        col *= smoothstep(-0.014, 0.0, d);
        col += pigment(0.07 * k) * (0.105 - k * 0.016) * (1.0 - smoothstep(-0.014, 0.0, d));
        col += (0.14 + 0.66 * ridge(sin(x - t))) * neon(d, 0.004 + 0.006 * treble, 0.069 * k);
        col += pigment(0.07 * k) * bell(17.0 * d) * 0.1;
    }

    // Removing the dark field changes coverage while preserving premultiplied radiance.
    vec3 rgb = vec3(1.0) - exp(-max(col, vec3(0.0)));
    float peak = max(rgb.r, max(rgb.g, rgb.b));
    float alpha = mix(peak, 1.0, backdrop);
    fragColor = vec4(rgb, alpha);
}
