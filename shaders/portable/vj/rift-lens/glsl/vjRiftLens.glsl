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
    return dye * dye + vec3(0.016, 0.008, 0.028);
}

// Pixel footprint controls the core. The wider optical halo stays in field units.
vec3 neon(float d, float width, float tint) {
    float span = max(width, 0.55 * fwidth(d));
    float core = bell(d / span) * (width / span);
    float halo = bell(d / (span + 4.0 * width)) * (width / span);
    return pigment(tint) * (1.95 * core + 0.55 * glow * halo) + vec3(0.55 * core * core);
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    // Mirror at the source edges before shading in straight color.
    vec2 center = vec2(0.51 * cos(t), 0.28 * sin(2.0 * t));
    vec2 v = p - center;
    float r = length(v);
    float radius = 0.42 + 0.43 * bass;
    float mask = 1.0 - smoothstep(radius - 0.146, radius, r);
    vec2 q = center + rot(v, mask * (1.0 + 1.7 * mid)) * (1.0 + 0.62 * mask * cos(4.0 * r + t));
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
    col += pigment(tint) * ink * (0.11 + 0.43 * treble);
    col += pigment(0.137) * 0.27 * mask;
    col += neon(boundary, 0.011 + 0.007 * treble, 0.052) + neon(boundary + 0.057, 0.006, 0.24);
    float glint = angleOf(v) - t;
    col += vec3(1.11 * ridge(cos(glint)) * bell((boundary + 0.086) * 39.0));

    // Removing the dark field changes coverage while preserving premultiplied radiance.
    vec3 rgb = vec3(1.0) - exp(-max(col, vec3(0.0)));
    float peak = max(rgb.r, max(rgb.g, rgb.b));
    float alpha = mix(peak, 1.0, backdrop);
    fragColor = vec4(rgb, alpha) * sampleColor.a;
}
