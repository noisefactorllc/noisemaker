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

vec2 fold(vec2 v, float count) {
    float a = cell(angleOf(v) * count / TAU) * TAU / count;
    return length(v) * vec2(cos(a), abs(sin(a)));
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

    float r = length(p);
    float a = angleOf(p);
    col = pigment(0.63) * (0.085 + 0.09 * pulse(14.0 * a - 4.0 * r - t)) * bell(1.65 * r);
    for (int i = 0; i < 5; i++) {
        float k = float(i);
        float size = 0.79 - 0.126 * k;
        vec2 u = rot(p, 0.37 * k + 0.44 * sin(t - k * 0.7) + (0.4 + mid) * r) / size;
        vec2 q = fold(u, 7.0 + k);
        float b = length((q - vec2(0.81, 0.0)) * vec2(1.0, (2.9 - bass) * (1.18 - 0.33 * q.x))) - 0.35;
        float lit = t + k + q.x * 5.0 + 9.0 * q.y;
        vec3 shell = enamel(b, 0.058 + 0.022 * bass, 0.071 * k, lit);
        float vein = min(q.y, abs(q.y - 0.054 * sin(11.0 * q.x - t)));
        float under = 1.0 - smoothstep(-0.12, 0.0, b);
        shell += under * (0.16 + 0.46 * ridge(cos(q.x * 13.0 - t))) * neon(vein, 0.008, 0.04 * k + 0.41);
        shell += under * pigment(0.073 * k + 0.085 * sin(3.0 * lit)) * (0.16 + 0.35 * pulse(lit));
        shell += neon(b + 0.19, 0.008 + treble * 0.012, 0.5 + 0.03 * k);
        col = mix(col, shell, 1.0 - smoothstep(0.07, 0.19, b));
    }
    float seed = 0.072 + 0.016 * bass;
    col *= smoothstep(seed - 0.01, seed + 0.01, r);
    col += enamel(r - seed, 0.013, 0.28, 6.0 * a - t);
    col += pigment(0.22) * 1.4 * bell(r * 25.0) + vec3(2.0 * bell(length(p - vec2(-0.012, 0.021)) * 110.0));

    // Removing the dark field changes coverage while preserving premultiplied radiance.
    vec3 rgb = vec3(1.0) - exp(-max(col, vec3(0.0)));
    float peak = max(rgb.r, max(rgb.g, rgb.b));
    float alpha = mix(peak, 1.0, backdrop);
    fragColor = vec4(rgb, alpha);
}
