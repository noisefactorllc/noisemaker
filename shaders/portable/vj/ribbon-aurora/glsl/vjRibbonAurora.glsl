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
    for (int i = 0; i < 5; i++) {
        float k = float(i);
        float x = p.x + 0.34 * k + 0.056 * cos(6.0 * p.x - t + k);
        float front = p.y - 0.13 - 0.066 * k - (0.11 + 0.19 * mid) * sin(2.9 * x + t) - 0.065 * sin(7.0 * x - t);
        float rays = 0.35 + (0.42 + 1.4 * treble) * ridge(cos(x * (36.0 + 5.0 * k) + 2.2 * sin(3.0 * x + t)));
        col += pigment(0.081 * k + 0.18 * front) * rays * exp(-abs(front) * (4.6 + 1.7 * k - 2.7 * bass)) * smoothstep(-0.035, 0.05, front);
        col += neon(front, 0.011 - 0.0018 * k, 0.044 * k) * (0.49 - 0.08 * k);
    }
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
