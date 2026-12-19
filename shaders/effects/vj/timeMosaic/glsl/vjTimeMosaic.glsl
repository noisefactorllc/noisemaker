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

vec2 rot(vec2 v, float a) {
    return cos(a) * v + sin(a) * vec2(-v.y, v.x);
}

float box(vec2 v, vec2 extent) {
    vec2 q = abs(v) - extent;
    return length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0);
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
    vec2 id = floor((p + vec2(0.161 * sin(t + 2.36 * p.y), 0.124 * cos(2.0 * t - 2.31 * p.x))) * 1.89);
    vec2 v = fract((p + vec2(0.161 * sin(t + 2.36 * p.y), 0.124 * cos(2.0 * t - 2.31 * p.x))) * 1.89) - vec2(0.5);
    float roll = (0.73 * 0.24 + 1.06) * cos(3.0 * t + id.x + id.y * 0.86 + 0.97 * sin(t - 1.71 * length(id)));
    vec2 q = (id + vec2(0.5)) / 1.89 + rot(v, roll) * (0.44 + 0.17 * 0.18);
    vec2 ratio = vec2(resolution.y / resolution.x, 1.0);
    vec2 sourceUV = vec2(0.5) + q * ratio * 0.5;
    vec2 uv = vec2(1.0) - abs(fract(sourceUV * 0.5) * 2.0 - vec2(1.0));
    vec4 sampleColor = texture(inputTex, uv);
    vec3 base = sampleColor.rgb / max(sampleColor.a, 0.000001);
    float luma = dot(base, vec3(0.2126, 0.7152, 0.0722));
    float boundary = box(v, vec2(0.452 - 0.065 * abs(roll) - 0.18 * 0.048)) - 0.011;
    float tint = 0.169 * luma + 0.067 * sin(t);
    float ink = bell(12.0 * boundary);
    col = base * (1.08 + 0.36 * luma);
    col += pigment(tint) * ink * (0.11 + 0.43 * 0.16);
    float face = 1.0 - smoothstep(-0.017, 0.0, boundary);
    col *= face * (0.83 + 0.33 * cos(roll * 2.71));
    col += (0.21 + 0.32 * 0.16) * neon(boundary, 0.012, 0.24 * roll);
    col += pigment(0.21) * face * 0.91 * bell((v.y - roll * 0.14 - 0.29) * 16.0);

    float edge = box(v, vec2(0.493)) - 0.003;
    col += pigment(0.5) * 0.32 * bell(34.0 * edge) * (1.0 - face);

    float shade = max(0.0, 0.66 * roll + 0.11);
    float pin = length(vec2(abs(v.x) - 0.449, v.y));
    float glint = ridge(cos(4.2 * (v.x + v.y) - 3.61 * roll));
    float bevel = abs(boundary - 0.037) - 0.027;
    float wall = step(abs(v.y), abs(v.x)) * step(0.0, roll * v.x);
    col += pigment(0.43 + 0.1 * roll) * (1.0 - smoothstep(-0.011, 0.013, bevel)) * (0.043 + wall * (0.19 + 0.3 * shade));
    col += (pigment(0.15) + vec3(0.18)) * (0.12 + 0.71 * glint) * bell(139.0 * bevel);
    col += vec3(0.53, 0.64, 0.75) * bell(152.0 * (pin - 0.023));
    col += pigment(-0.046) * glint * face * (0.043 + 0.21 * luma);

    // Carry linear light and coverage separately until the final resolve.
    if (nmExtendedColor) { fragColor = vec4(clamp(col, vec3(-128.0), vec3(128.0)), sampleColor.a); return; }
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), sampleColor.a);
}
