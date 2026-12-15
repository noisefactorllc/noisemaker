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
uniform sampler2D inputTex;
out vec4 fragColor;

const float TAU = 6.28318530718;

float angleOf(vec2 v) {
    return atan(v.y, v.x + 0.000001);
}

float cell(float x) {
    return fract(x + 0.5) - 0.5;
}

float bell(float x) {
    return 1.0 / (1.0 + x * x);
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

float ridge(float x) {
    float v = max(0.0, x);
    float v2 = v * v;
    return v2 * v2 * v2;
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    p -= vec2(0.49 * sin(t), 0.24 * cos(2.0 * t));

    // Mirror at the source edges before shading in straight color.
    float r = max(0.003, length(p));
    float u = log(r) * 0.671 - 2.0 * t / TAU;
    float a = angleOf(p) + u * TAU + (mid + 0.3) * sin(2.46 * log(r) + t);
    vec2 q = vec2(cos(a), sin(a)) * (0.96 + bass * 0.53) * (0.57 + 0.43 * cos(TAU * u));
    vec2 ratio = vec2(resolution.y / resolution.x, 1.0);
    vec2 sourceUV = vec2(0.5) + q * ratio * 0.5;
    vec2 uv = vec2(1.0) - abs(fract(sourceUV * 0.5) * 2.0 - vec2(1.0));
    vec4 sampleColor = texture(inputTex, uv);
    vec3 base = sampleColor.rgb / max(sampleColor.a, 0.000001);
    float luma = dot(base, vec3(0.2126, 0.7152, 0.0722));
    float boundary = cell(u);
    float tint = 0.169 * luma + 0.067 * sin(t);
    float ink = bell(12.0 * boundary);
    col = base * (1.08 + 0.36 * luma);
    col += pigment(tint) * ink * (0.11 + 0.43 * treble);
    float eye = r - 0.17 - 0.061 * sin(3.0 * t) - 0.048 * bass;
    col *= 0.71 + 0.29 * cos(3.0 * log(r) + t);
    col += neon(abs(boundary), 0.017 + 0.019 * treble, 0.21 * sin(a)) * (0.5 + luma);
    col *= smoothstep(0.0, 0.124, eye);
    col += 0.61 * neon(eye, 0.009, 0.18);

    float run = cell(3.0 * u + 0.082 * sin(12.0 * a + t));
    col += pigment(0.48) * smoothstep(0.0, 0.15, eye) * bell(23.0 * run) * (0.15 + 0.33 * luma);

    float spiral = cell(u - angleOf(p) / TAU);
    float strip = abs(spiral) - 0.398;
    float border = abs(strip) - 0.067;
    float holes = max(abs(cell(23.0 * angleOf(p) / TAU + 4.0 * t / TAU)) - 0.267, 6.0 * abs(strip) - 0.19);
    float show = smoothstep(0.03, 0.174, eye);
    float glint = ridge(cos(4.0 * a - t));
    col *= 1.0 - 0.89 * show * (1.0 - smoothstep(-0.019, 0.014, border));
    col += pigment(0.49 + 0.19 * cos(a)) * bell(96.0 * border) * show * (0.19 + glint);
    col += (vec3(0.17) + pigment(0.124)) * (0.21 + 1.1 * glint) * (1.0 - smoothstep(-0.09, 0.076, holes)) * show;

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), sampleColor.a);
}
