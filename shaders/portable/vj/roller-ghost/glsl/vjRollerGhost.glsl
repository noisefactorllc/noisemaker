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

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    // Mirror at the source edges before shading in straight color.
    float bar = 1.74 * p.y - 4.0 * t / TAU;
    float lane = floor(bar);
    float roll = bell(5.7 * cell(bar + 0.5));
    vec2 q = p;
    q.x += (0.23 + bass * 0.43) * sin(TAU * lane * 0.3 + 3.2 * t) * roll;
    q.y += mid * 0.12 * sin(p.x * 6.0 - t) * roll;
    vec2 ratio = vec2(resolution.y / resolution.x, 1.0);
    vec2 sourceUV = vec2(0.5) + q * ratio * 0.5;
    vec2 uv = vec2(1.0) - abs(fract(sourceUV * 0.5) * 2.0 - vec2(1.0));
    vec4 sampleColor = texture(inputTex, uv);
    vec3 base = sampleColor.rgb / max(sampleColor.a, 0.000001);
    float luma = dot(base, vec3(0.2126, 0.7152, 0.0722));
    float boundary = cell(bar + 0.5);
    float tint = 0.169 * luma + 0.067 * sin(t);
    float ink = bell(12.0 * boundary);
    col = base * (1.08 + 0.36 * luma);
    col += pigment(tint) * ink * (0.085 + 0.127 * treble);
    vec2 faintUV = vec2(0.5) + (p - vec2(0.25 + 0.15 * sin(2.0 * t), 0.081 * cos(3.0 * t))) * ratio * 0.5;
    vec4 ghost = texture(inputTex, vec2(1.0) - abs(fract(faintUV * 0.5) * 2.0 - vec2(1.0)));
    // An empty reflection contributes no pigment or attenuation.
    float ghostWeight = min(1.0, ghost.a / max(sampleColor.a, 0.000001));
    vec3 reflection = pigment(0.32 + 0.19 * sin(t)) * ghost.rgb / max(ghost.a, 0.000001);
    col = mix(col, reflection * 1.42, 0.56 * roll * ghostWeight);
    col += (0.34 + 0.51 * treble) * neon(boundary, 0.021, 0.17);

    float scan = 0.5 + 0.5 * cos(34.0 * TAU * bar);
    col += pigment(0.58) * (0.17 + 0.36 * scan) * roll * bell(11.0 * (boundary - 0.098));

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), sampleColor.a);
}
