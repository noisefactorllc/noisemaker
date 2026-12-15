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

    // Project the lantern fleet above and below the waterline in a common frame.
    float horizon = p.y + 0.19 - 0.096 * bass;
    float h = abs(horizon);
    float water = 1.0 - smoothstep(-0.004, 0.004, horizon);
    float wave = sin(52.0 * h - 3.0 * t + 4.0 * p.x) + 0.45 * cos(133.0 * h + t - 11.0 * p.x);
    float x = p.x + water * wave * (0.008 + 0.047 * h) * (1.0 + treble);
    float shore = 0.047 * sin(x * 3.6 + t) + 0.016 * sin(19.0 * x) + 0.095;
    col = pigment(0.01) * (0.46 * bell((h - shore) * 4.7) + 0.077) * smoothstep(shore - 0.006, shore + 0.002, h);
    col += pigment(0.11) * (0.16 * bell(h * 15.0) + 0.04 * bell(12.0 * (h - shore)));
    for (int i = 0; i < 8; i++) {
        float k = float(i);
        float s = 0.11 + k * k * 0.0093;
        float drift = 0.13 * sin(t + 0.56 * k) + 0.17 * mid * cos(t + 0.91 * k);
        vec2 q = vec2(x - (k - 4.0) * 0.417 - drift, h) / s;
        float height = 0.89 + 0.24 * sin(t + 1.41 * k);
        vec2 lantern = rot(q - vec2(0.0, height), 0.12 * sin(t + k));
        float r = length(lantern * vec2(1.24, 0.91));
        float d = max(r - 0.384, abs(lantern.y) - 0.32);
        float ribs = cell(lantern.x * 9.0 / max(0.32, 1.0 - 2.3 * lantern.y * lantern.y));
        float inside = 1.0 - smoothstep(-0.016, 0.005, d);
        float tint = 0.068 * k;
        vec3 paper = pigment(tint) * (0.37 + 1.42 * bell(4.7 * r)) * (1.0 - 0.4 * bell(ribs * 13.0));
        paper += vec3(1.7 * bell(12.0 * r));
        col = mix(col, paper, inside);
        col += enamel(d, 0.018, tint + 0.074, q.y * 6.0 + t);
        col += pigment(tint) * bell(r * 2.4) * (0.84 + treble * 0.56);
        float hull = abs(q.y - 0.18 - 0.17 * q.x * q.x) + 0.11 * abs(q.x) - 0.068;
        col += neon(hull, 0.012, tint) * 0.64;
        col += neon(max(abs(q.y - height * 0.47) - height * 0.28, abs(q.x) - 0.008), 0.007, 0.38) * 0.4;
    }
    col *= 1.0 - water * (0.47 + 0.26 * wave);
    col += neon(horizon, 0.002, 0.01) * 0.18;

    // Removing the dark field changes coverage while preserving premultiplied radiance.
    vec3 rgb = vec3(1.0) - exp(-max(col, vec3(0.0)));
    float peak = max(rgb.r, max(rgb.g, rgb.b));
    float alpha = mix(peak, 1.0, backdrop);
    fragColor = vec4(rgb, alpha);
}
