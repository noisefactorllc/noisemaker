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

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    vec2 q = p + vec2(0.18 * mid * p.y, 0.0);
    float amp = 0.12 * (0.63 + bass * 0.92);
    for (int i = 0; i < 5; i++) {
        float k = float(i) + 1.0;
        float clock = t + 0.4 * k + 0.79 * mid;
        q = rot(q, amp * sin(4.2 * length(q - vec2(0.5 * cos(clock), 0.32 * sin(clock))) * k - clock));
        amp *= 0.68;
    }
    float h = 4.25 * (length(q - vec2(0.76, 0.0)) - length(q + vec2(0.76, 0.0)));
    float s = length(q) * 5.7 - sin(t);
    // Reconstruct a relief normal from the warped film and light it in screen space.
    vec2 slope = vec2(dFdx(h), dFdy(h)) * (resolution.y * zoom * 0.08);
    vec3 n = normalize(vec3(slope.x, abs(slope.y), 1.0));
    float spec = ridge(dot(n, normalize(vec3(0.42 * sin(t), 0.84, 0.52))));
    float edge = 1.0 - n.z;
    float luster = pulse(3.0 * h + t) * (0.15 + 0.8 * edge);
    float ink = 0.5 + 0.5 * cos(1.13 * s + t);
    float shift = 0.089 * sin(0.67 * h + 0.42 * cos(s));
    col = pigment(shift) * (0.18 + 1.22 * luster + 0.66 * spec) * ink;
    col += pigment(0.135 - 0.53 * shift) * (0.093 + 1.64 * spec * spec + 0.54 * edge) * (1.0 - ink);
    col += vec3(0.43 * spec * spec * spec);
    float groove = cell(h * 0.79 + 0.17 * sin(t));
    col += neon(groove, 0.013 + 0.024 * treble, 0.135 + shift) * (0.113 + 0.55 * ridge(sin(s - t)));
    float right = length(q - vec2(0.44, 0.0)) - 0.83;
    float left = length(q + vec2(0.44, 0.0)) - 0.83;
    col += (0.41 + 0.56 * treble) * neon(min(abs(right), abs(left)), 0.012, 0.059);
    col += vec3(1.24) * bell(13.0 * left) * bell(13.0 * right);

    // Removing the dark field changes coverage while preserving premultiplied radiance.
    vec3 rgb = vec3(1.0) - exp(-max(col, vec3(0.0)));
    float peak = max(rgb.r, max(rgb.g, rgb.b));
    float alpha = mix(peak, 1.0, backdrop);
    fragColor = vec4(rgb, alpha);
}
