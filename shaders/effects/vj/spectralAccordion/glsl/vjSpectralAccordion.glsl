#version 300 es
precision highp float;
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

float cell(float x) {
    return fract(x + 0.5) - 0.5;
}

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

float ridge(float x) {
    float v = max(0.0, x);
    float v2 = v * v;
    return v2 * v2 * v2;
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    // Mirror at the source edges before shading in straight color.
    float foldX = cell(2.22 * p.x + 0.39 * sin(2.3 * p.y + 2.0 * t) - 3.0 * t / TAU);
    float tilt = sin(3.1 * p.x + 1.54 * p.y + 3.0 * t);
    vec2 q = p + vec2((abs(foldX) - 0.25) * (0.34 + 0.41 * bass), (0.15 + mid * 0.29) * tilt);
    vec2 ratio = vec2(resolution.y / resolution.x, 1.0);
    vec2 sourceUV = vec2(0.5) + q * ratio * 0.5;
    vec2 uv = vec2(1.0) - abs(fract(sourceUV * 0.5) * 2.0 - vec2(1.0));
    vec4 sampleColor = texture(inputTex, uv);
    vec3 base = sampleColor.rgb / max(sampleColor.a, 0.000001);
    float luma = dot(base, vec3(0.2126, 0.7152, 0.0722));
    float boundary = abs(foldX) - 0.47;
    float tint = 0.169 * luma + 0.067 * sin(t);
    float ink = bell(12.0 * boundary);
    col = base * (1.08 + 0.36 * luma);
    col += pigment(tint) * ink * (0.06 + 0.21 * treble);
    col *= 0.76 + 0.254 * sin(TAU * foldX) + 0.264 * cos(TAU * foldX);
    col += neon(boundary, 0.017 + 0.021 * treble, 0.29 + 0.19 * tilt) * (0.14 + 0.81 * luma);
    col += pigment(-0.019) * 0.31 * bell(11.0 * (foldX - 0.09));

    float sheen = bell(14.0 * (foldX + 0.26 * tilt));
    col += pigment(0.52) * (0.13 + 0.67 * luma) * sheen;

    float rib = cos(13.0 * TAU * foldX + 1.2 * tilt);
    float foldShade = smoothstep(-0.394, -0.126, foldX) * (1.0 - smoothstep(0.36, 0.498, foldX));
    float crest = abs(foldX) - 0.439;
    float glint = ridge(cos(5.1 * p.y + 2.7 * tilt + 3.0 * t));
    col *= 0.16 + (0.77 + 0.22 * rib) * foldShade;
    col += (pigment(0.43 + 0.07 * tilt) + vec3(0.13)) * bell(118.0 * crest) * (0.21 + 1.77 * glint);
    col += pigment(0.14) * foldShade * ridge(rib) * glint * (0.14 + 0.67 * luma);

    // Carry linear light and coverage separately until the final resolve.
    if (nmExtendedColor) { fragColor = vec4(clamp(col, vec3(-128.0), vec3(128.0)), sampleColor.a); return; }
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), sampleColor.a);
}
