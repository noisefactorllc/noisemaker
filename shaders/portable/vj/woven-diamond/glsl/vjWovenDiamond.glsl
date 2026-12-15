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

    vec2 q = vec2(p.x + p.y * 0.58, p.x - p.y * 0.58);
    float weight = 1.0;
    for (int i = 0; i < 7; i++) {
        float k = float(i);
        q = abs(fract(q * 0.82 + vec2(0.5)) * 2.0 - vec2(1.0)) - vec2(0.5);
        q = rot(q, 0.32 * sin(t + mid) + 0.28 * mid);
        float d = abs(q.x) + abs(q.y) - 0.31 - 0.19 * bass;
        float s = q.y - q.x;
        float tint = k * 0.047 + 0.052 * cos(s);
        float spark = ridge(cos(5.0 * s - t + k));
        // Stop fine recursive detail at the pixel footprint.
        weight *= 1.0 - smoothstep(0.12, 0.66, length(fwidth(q)));
        col += weight * (0.38 + spark + 0.37 * treble) * neon(d, 0.012 + 0.011 * treble, tint);
        col += weight * pigment(tint + 0.11) * bell(8.0 * d) * (0.095 + 0.31 * spark);
        col += weight * 0.36 * enamel(d, 0.042, tint, s - t);
        weight *= 0.54;
    }
    vec2 loom = vec2(p.x + p.y * 0.58, p.x - p.y * 0.58) * 0.82;
    float warp = cell(loom.x);
    float weft = cell(loom.y);
    vec3 gold = enamel(warp, 0.073, 0.01, 6.0 * loom.y - t);
    vec3 silk = enamel(weft, 0.073, 0.23, 6.0 * loom.x + t);
    float over = smoothstep(-0.18, 0.18, cos(0.5 * TAU * (loom.x + loom.y)));
    col *= 0.36;
    col += gold * mix(smoothstep(0.084, 0.16, abs(weft)), 1.0, over);
    col += silk * mix(1.0, smoothstep(0.084, 0.16, abs(warp)), over);

    // Removing the dark field changes coverage while preserving premultiplied radiance.
    vec3 rgb = vec3(1.0) - exp(-max(col, vec3(0.0)));
    float peak = max(rgb.r, max(rgb.g, rgb.b));
    float alpha = mix(peak, 1.0, backdrop);
    fragColor = vec4(rgb, alpha);
}
