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

    p -= vec2(0.066 * sin(t), 0.18 + 0.06 * cos(2.0 * t));

    // Mirror at the source edges before shading in straight color.
    float r = max(0.003, length(p));
    float u = log(r) * 0.671 - 2.0 * t / TAU;
    float a = angleOf(p) + log(r) * 0.671 * TAU + 0.42 * sin(u * TAU) + (0.24 + 0.3) * sin(2.46 * log(r) + t);
    float incline = 0.517 + 0.247 * cos(2.0 * t);
    float slope = 0.33 * sin(t + 1.84 * log(r));
    vec2 axis = vec2(cos(slope), sin(slope));
    float height = dot(p, axis);
    float depth = max(0.19, 1.0 + 0.47 * incline * height);
    vec2 bank = (p + axis * height * (1.0 / cos(incline) - 1.0)) / depth;
    float sweep = angleOf(bank);
    float coil = 0.671 * log(0.006 + length(bank)) - 2.0 * t / TAU - sweep / TAU;
    float roll = 0.981 * sin(3.0 * sweep - 2.0 * t + 0.67 * sin(5.0 * sweep + t));
    float strand = cell(coil);
    float crossSection = strand / (0.271 * cos(roll));
    float normalZ = sqrt(max(0.0, 1.0 - crossSection * crossSection));
    float offset = normalZ * (0.23 * sin(roll) + 0.156 * crossSection);
    vec2 q = vec2(cos(a + offset), sin(a + offset)) * (0.96 + 0.18 * 0.53) * (0.57 + 0.43 * cos(TAU * u));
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
    col += pigment(tint) * ink * (0.11 + 0.43 * 0.16);
    float eye = r - 0.17 - 0.061 * sin(3.0 * t) - 0.048 * 0.18;
    col *= 0.71 + 0.29 * cos(3.0 * log(r) + t);
    col += neon(abs(boundary), 0.017 + 0.019 * 0.16, 0.21 * sin(a)) * (0.5 + luma);
    col *= smoothstep(0.0, 0.124, eye);
    col += 0.61 * neon(eye, 0.009, 0.18);

    float run = cell(3.0 * u + 0.082 * sin(12.0 * a + t));
    col += pigment(0.48) * smoothstep(0.0, 0.15, eye) * bell(23.0 * run) * (0.15 + 0.33 * luma);

    float glint = ridge(max(0.0, 0.629 * crossSection + normalZ * 0.78)) * normalZ;
    float rail = bell(31.0 * (abs(crossSection) - 0.821));
    float sheen = normalZ * (0.53 + 0.47 * cos(4.0 * roll - 3.0 * t));
    float gate = smoothstep(0.031, 0.168, eye);
    col *= 1.0 - 0.48 * gate * bell(4.9 * (abs(crossSection) - 1.1));
    col += gate * (pigment(0.351 + 0.217 * sin(roll)) * (0.26 * sheen + 0.66 * rail) + vec3(0.49 * glint));

    // Carry linear light and coverage separately until the final resolve.
    if (nmExtendedColor) { fragColor = vec4(clamp(col, vec3(-128.0), vec3(128.0)), sampleColor.a); return; }
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), sampleColor.a);
}
