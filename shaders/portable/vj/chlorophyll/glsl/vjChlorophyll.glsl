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

    vec2 leaf = rot(p, 0.22 * sin(t) + mid * 0.28);
    leaf.y += 0.18 * sin(2.2 * leaf.x + t);
    vec2 q = leaf;
    float amp = 0.108 * (0.63 + bass * 0.92);
    for (int i = 0; i < 4; i++) {
        float k = float(i) + 1.0;
        float clock = t + 0.4 * k + 0.79 * mid;
        q.y = abs(q.y) - 0.25 + 0.12 * sin(2.0 * q.x + clock);
        q.x += amp * sin(6.0 * q.y * k + clock);
        q = rot(q, 0.17) * 1.13;
        amp *= 0.68;
    }
    float h = 2.5 * cos(q.x * 3.0) - q.y * 4.0;
    float s = q.x * 2.1 - q.y + sin(t);
    // Reconstruct a relief normal from the warped film and light it in screen space.
    vec2 slope = vec2(dFdx(h), dFdy(h)) * (resolution.y * zoom * 0.08);
    vec3 n = normalize(vec3(slope.x, abs(slope.y), 1.0));
    float spec = ridge(dot(n, normalize(vec3(0.42 * sin(t), 0.84, 0.52))));
    float edge = 1.0 - n.z;
    float luster = pulse(3.0 * h + t) * (0.15 + 0.8 * edge);
    float ink = 0.5 + 0.5 * cos(1.13 * s + t);
    float shift = 0.074 * sin(0.67 * h + 0.42 * cos(s));
    col = pigment(shift) * (0.18 + 1.22 * luster + 0.66 * spec) * ink;
    col += pigment(0.086 - 0.53 * shift) * (0.093 + 1.64 * spec * spec + 0.54 * edge) * (1.0 - ink);
    col += vec3(0.43 * spec * spec * spec);
    float groove = cell(h * 0.79 + 0.17 * sin(t));
    col += neon(groove, 0.013 + 0.024 * treble, 0.086 + shift) * (0.113 + 0.55 * ridge(sin(s - t)));
    float blade = length(leaf * vec2(0.65, 1.23)) + 0.081 * abs(leaf.y) - 0.97;
    float rib = cell(3.22 * (leaf.x - 0.81 * abs(leaf.y)) + 0.072 * sin(4.0 * s + t));
    col += 0.59 * neon(rib, 0.027, -0.047);
    col += neon(leaf.y, 0.017, -0.112) * 0.93;
    col *= 0.069 + 0.93 * (1.0 - smoothstep(-0.021, 0.02, blade));
    col += (0.47 + treble) * neon(blade, 0.009, -0.02);

    // Removing the dark field changes coverage while preserving premultiplied radiance.
    vec3 rgb = vec3(1.0) - exp(-max(col, vec3(0.0)));
    float peak = max(rgb.r, max(rgb.g, rgb.b));
    float alpha = mix(peak, 1.0, backdrop);
    fragColor = vec4(rgb, alpha);
}
