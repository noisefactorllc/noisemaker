#version 300 es
precision highp float;
precision highp sampler2D;
const bool nmExtendedColor = false;

// Linear Display P3 to linear sRGB (D65).
vec3 nmP3Linear(vec3 c) {
    return vec3(dot(c.rg, vec2(1.22493995, -0.224940095)),
                dot(c.rg, vec2(-0.042056822, 1.04205693)),
                dot(c, vec3(-0.019637657, -0.078635984, 1.09827363)));
}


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

float bell(float x) {
    return 1.0 / (1.0 + x * x);
}

vec3 pigment(float tint) {
    vec3 dye = vec3(0.5) + 0.5 * cos(TAU * (vec3(hue + tint) + vec3(0.0, 0.67, 0.33)));
    if (nmExtendedColor) { return nmP3Linear(dye * dye + vec3(0.016, 0.008, 0.028)); }
    return dye * dye + vec3(0.016, 0.008, 0.028);
}

// Pixel footprint controls the core. The wider optical halo stays in field units.
vec3 neon(float d, float width, float tint) {
    float span = max(width, 0.55 * fwidth(d));
    float core = bell(d / span) * (width / span);
    float halo = bell(d / (span + 4.0 * width)) * (width / span);
    return pigment(tint) * (1.95 * core + 0.55 * glow * halo) + vec3(0.55 * core * core);
}

// Separate the plates at a fixed ink precision, independent of source coverage.
vec3 inkColor(vec4 source) {
    vec3 straight = source.rgb / max(source.a, 0.000001);
    return floor(straight * 255.0 + 0.5) / 255.0;
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    // Mirror at the source edges before shading in straight color.
    vec4 original = texture(inputTex, gl_FragCoord.xy / resolution);
    float tone = dot(inkColor(original), vec3(0.2126, 0.7152, 0.0722));
    float offset = tone - 0.5;
    float plate = smoothstep(0.12, 0.18, offset) + smoothstep(-0.16, -0.1, offset) - 1.0;
    vec2 drift = vec2(cos(2.0 * t + mid * 1.1), sin(2.0 * t + mid * 1.1));
    vec2 q = p + drift * (0.22 + 0.26 * bass) * (0.68 * plate + 0.32 * offset);
    vec2 ratio = vec2(resolution.y / resolution.x, 1.0);
    vec2 sourceUV = vec2(0.5) + q * ratio * 0.5;
    vec2 uv = vec2(1.0) - abs(fract(sourceUV * 0.5) * 2.0 - vec2(1.0));
    vec4 sampleColor = texture(inputTex, uv);
    vec3 base = inkColor(sampleColor);
    float luma = dot(base, vec3(0.2126, 0.7152, 0.0722));
    float boundary = abs(offset) - 0.138;
    float tint = 0.169 * luma + 0.067 * sin(t);
    float ink = bell(12.0 * boundary);
    col = base * (1.08 + 0.36 * luma);
    col += pigment(tint) * ink * (0.11 + 0.43 * treble);
    float layer = smoothstep(0.25, 0.332, luma) + smoothstep(0.637, 0.724, luma);
    float shadow = max(0.0, dot(vec2(dFdx(tone), abs(dFdy(tone))) * (resolution.y / 270.0), drift));
    col = col * 0.57 + pigment(-0.21 + 0.318 * layer) * (0.083 + 0.49 * layer);
    col *= bell(13.0 * shadow);
    col += (0.21 + 0.59 * treble) * neon(boundary, 0.014, 0.284);

    // The registration shadow moves with the light and stays within source alpha.
    vec2 delayUV = vec2(0.5) + (q - 0.074 * drift) * ratio * 0.5;
    vec4 prior = texture(inputTex, vec2(1.0) - abs(fract(delayUV * 0.5) * 2.0 - vec2(1.0)));
    float delay = dot(inkColor(prior), vec3(0.2126, 0.7152, 0.0722));
    float support = min(1.0, prior.a / max(0.000001, sampleColor.a));
    col *= 1.0 - 0.58 * smoothstep(0.03, 0.17, delay - luma) * support;
    col += pigment(0.49) * 0.71 * smoothstep(0.04, 0.32, luma - delay) * support;

    vec2 press = vec2(dot(p, drift), dot(p, vec2(-drift.y, drift.x)));
    float etch = 19.0 * (press.x + 0.39 * press.y) + 0.34 * plate;
    float lines = cos(TAU * etch);
    float halftone = smoothstep(0.53, 0.94, lines * cos(press.y * TAU * 22.0));
    float darkInk = 1.0 - smoothstep(0.17, 0.59, luma);
    float registration = max(0.0, tone - delay) * support;
    col *= 1.0 - darkInk * (0.24 + 0.56 * halftone);
    col += pigment(0.085) * registration * (0.14 + 1.19 * halftone) * (0.29 + 0.67 * treble);
    col += pigment(0.19) * bell(56.0 * (boundary - 0.039)) * (0.066 + 0.27 * lines * lines);

    // Carry linear light and coverage separately until the final resolve.
    if (nmExtendedColor) { fragColor = vec4(clamp(col, vec3(-128.0), vec3(128.0)), sampleColor.a); return; }
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), sampleColor.a);
}
