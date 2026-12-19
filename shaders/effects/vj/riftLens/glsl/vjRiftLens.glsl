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

float cell(float x) {
    return fract(x + 0.5) - 0.5;
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    // Mirror at the source edges before shading in straight color.
    vec2 center = vec2(0.17 * cos(t + 0.46 * sin(2.0 * t)), 0.031 * sin(2.0 * t));
    vec2 v = p - center;
    float r = length(v);
    // Carry the same wave through the lens, bezel and reflected arc.
    float bearing = angleOf(v);
    float swell = 0.113 * cos(3.0 * bearing + 0.71 * sin(2.0 * t)) * sin(t + 0.72 * sin(2.0 * t - 2.0 * bearing));
    swell += 0.066 * sin(5.0 * bearing + 0.42 * cos(t)) * cos(2.0 * t);
    swell *= smoothstep(0.06, 0.32, r);
    float radius = 0.585 + 0.058 * cos(3.0 * t) + 0.31 * 0.18 + swell;
    float mask = 1.0 - smoothstep(radius - 0.146, radius, r);
    vec2 q = center + rot(v, mask * (1.4 + 1.12 * sin(2.0 * t - 3.13 * r + 1.89 * swell) + 1.57 * 0.24)) * (1.0 + 0.7 * mask * cos(5.0 * r + 2.0 * t + 0.89 * sin(t - 3.27 * v.x)));
    vec2 ratio = vec2(resolution.y / resolution.x, 1.0);
    vec2 sourceUV = vec2(0.5) + q * ratio * 0.5;
    vec2 uv = vec2(1.0) - abs(fract(sourceUV * 0.5) * 2.0 - vec2(1.0));
    vec4 sampleColor = texture(inputTex, uv);
    vec3 base = sampleColor.rgb / max(sampleColor.a, 0.000001);
    float luma = dot(base, vec3(0.2126, 0.7152, 0.0722));
    float boundary = r - radius;
    float tint = 0.169 * luma + 0.067 * sin(t);
    float ink = bell(12.0 * boundary);
    col = base * (1.08 + 0.36 * luma);
    col += pigment(tint) * ink * (0.11 + 0.43 * 0.16);
    col += pigment(0.237) * 0.14 * mask;
    col += neon(boundary, 0.011 + 0.007 * 0.16, 0.052) + neon(boundary + 0.057, 0.006, 0.24);
    float glint = bearing + 0.18 * sin(t - 2.0 * bearing);
    col += vec3(1.11 * ridge(cos(glint)) * bell((boundary + 0.086) * 39.0));

    float facet = 0.62 + 0.38 * cos(16.0 * glint + 2.0 * t);
    float edge = bell((boundary + 0.03) * 14.0);
    col += pigment(0.46 + 0.19 * cos(glint)) * (0.12 + 0.82 * facet) * edge;
    col += vec3(0.82 * ridge(cos(glint + 2.47)) * bell(14.0 * (boundary + 0.22)));

    float bezel = abs(boundary - 0.045) - 0.038;
    float groove = abs(cell(54.0 * glint / TAU)) - 0.24;
    float knurl = max(0.066 * groove, abs(boundary - 0.041) - 0.018);
    float sweep = ridge(cos(2.0 * glint + t));
    col *= 0.071 + 0.929 * smoothstep(-0.004, 0.017, bezel);
    col += pigment(0.12) * bell(173.0 * knurl) * (0.09 + 0.94 * sweep);
    col += (vec3(0.22) + pigment(0.38)) * bell(124.0 * bezel) * (0.16 + 1.49 * sweep);
    float dome = sqrt(max(0.0, 1.0 - dot(v,v) / (radius * radius)));
    float arc = v.y / radius - 0.51 * dome - 0.127 * cos(t) + v.x * 0.17;
    col += vec3(0.57 * bell(29.0 * arc) * mask * sweep);

    // Carry linear light and coverage separately until the final resolve.
    if (nmExtendedColor) { fragColor = vec4(clamp(col, vec3(-128.0), vec3(128.0)), sampleColor.a); return; }
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), sampleColor.a);
}
