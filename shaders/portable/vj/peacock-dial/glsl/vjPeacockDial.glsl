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

float angleOf(vec2 v) {
    return atan(v.y, v.x + 0.000001);
}

float cell(float x) {
    return fract(x + 0.5) - 0.5;
}

float segment(vec2 v, vec2 a, vec2 b) {
    vec2 axis = b - a;
    float h = clamp(dot(v - a, axis) / max(0.000001, dot(axis, axis)), 0.0, 1.0);
    return length(v - a - h * axis);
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

    // Work on one half of the figure. Tie both wings to the same root.
    vec2 q = vec2(abs(p.x), p.y + 0.05 * cos(t));
    float breath = sin(t) * 0.07 + 0.17 * bass;
    float beat = cos(t) * 0.19 + 0.33 * mid;
    vec2 origin = p + vec2(0.0, 0.495);
    float azimuth = angleOf(origin);
    float sector = floor(azimuth * 19.0 / TAU + 0.5);
    float fan = smoothstep(-0.26, 0.035, sin(azimuth));
    float plume = 0.873 + 0.101 * sin(t + sector * 1.37 + beat) + 0.087 * bass;
    vec2 v = fold(origin, 19.0) - vec2(plume, 0.0);
    float shell = length((v + vec2(0.087, 0.0)) * vec2(0.427, 1.38)) - 0.161 - 0.139 * breath;
    float a = angleOf(v);
    float r = length(v);
    float texturePhase = 4.0 * a - 6.0 * r + 0.9 * sin(6.0 * a + t);
    float lace = cell(6.0 * r + 0.36 * cos(texturePhase) + 0.21 * sin(t));
    float lit = pulse(9.0 * a + t + 3.0 * r);
    vec3 skin = pigment(0.09 * cos(texturePhase)) * (0.15 + 0.33 * lit);
    skin += neon(lace, 0.028 + treble * 0.041, 0.17 + 0.16 * lit) * (0.26 + 0.53 * lit);
    col += skin * (1.0 - smoothstep(-0.043, 0.0, shell));
    col += enamel(shell, 0.014 + 0.013 * bass, 0.071, texturePhase);
    float inside = 1.0 - smoothstep(-0.033, 0.0, shell);
    float shaft = segment(v, vec2(-0.66, 0.0), vec2(0.16, 0.0));
    float barb = cell(14.0 * v.x - 8.0 * v.y);
    col += neon(shaft, 0.006, 0.12) * 0.63 + neon(barb, 0.032, 0.19) * inside * (0.36 + treble);
    vec2 lens = v - vec2(0.102, 0.0);
    float iris = length(lens) * 1.09;
    float spoke = ridge(cos(19.0 * angleOf(lens) + 6.0 * iris + t));
    float pupil = 0.033 + 0.029 * bass;
    col *= smoothstep(0.095, 0.122, iris);
    col += neon(iris - 0.112, 0.007, 0.42) + neon(iris - pupil, 0.004 + 0.004 * treble, 0.21);
    col += pigment(0.37) * (0.21 + 1.1 * spoke) * smoothstep(pupil, pupil + 0.006, iris) * (1.0 - smoothstep(0.086, 0.1, iris));
    col += vec3(0.91, 0.93, 0.98) * bell(99.0 * length(lens - vec2(0.016, 0.033)));
    col *= fan * smoothstep(0.28, 0.417, length(origin));
    col += enamel(length(origin) - 0.323, 0.066, 0.14, 4.0 * azimuth + t);
    col += neon(length(origin) - 0.167, 0.013, 0.26);

    // Removing the dark field changes coverage while preserving premultiplied radiance.
    vec3 rgb = vec3(1.0) - exp(-max(col, vec3(0.0)));
    float peak = max(rgb.r, max(rgb.g, rgb.b));
    float alpha = mix(peak, 1.0, backdrop);
    fragColor = vec4(rgb, alpha);
}
