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
    vec4 original = texture(inputTex, gl_FragCoord.xy / resolution);
    float tone = dot(original.rgb, vec3(0.2126, 0.7152, 0.0722)) / max(original.a, 0.000001);
    float offset = tone - 0.5;
    float plate = smoothstep(0.12, 0.18, offset) + smoothstep(-0.16, -0.1, offset) - 1.0;
    vec2 drift = vec2(cos(t + mid * 2.0), sin(t + mid * 2.0));
    vec2 q = p + drift * (0.076 + 0.31 * bass) * (0.68 * plate + 0.32 * offset);
    vec2 ratio = vec2(resolution.y / resolution.x, 1.0);
    vec2 sourceUV = vec2(0.5) + q * ratio * 0.5;
    vec2 uv = vec2(1.0) - abs(fract(sourceUV * 0.5) * 2.0 - vec2(1.0));
    vec4 sampleColor = texture(inputTex, uv);
    vec3 base = sampleColor.rgb / max(sampleColor.a, 0.000001);
    float luma = dot(base, vec3(0.2126, 0.7152, 0.0722));
    float boundary = abs(offset) - 0.138;
    float tint = 0.169 * luma + 0.067 * sin(t);
    float ink = bell(12.0 * boundary);
    col = base * (1.08 + 0.36 * luma);
    col += pigment(tint) * ink * (0.11 + 0.43 * treble);
    float layer = smoothstep(0.25, 0.332, luma) + smoothstep(0.637, 0.724, luma);
    float shadow = max(0.0, dot(vec2(dFdx(tone), abs(dFdy(tone))) * (resolution.y / 270.0), drift));
    col = col * 0.54 + pigment(-0.16 + 0.237 * layer) * (0.105 + 0.53 * layer);
    col *= bell(13.0 * shadow);
    col += (0.21 + 0.59 * treble) * neon(boundary, 0.014, 0.284);

    // Removing the dark field changes coverage while preserving premultiplied radiance.
    vec3 rgb = vec3(1.0) - exp(-max(col, vec3(0.0)));
    float peak = max(rgb.r, max(rgb.g, rgb.b));
    float alpha = mix(peak, 1.0, backdrop);
    fragColor = vec4(rgb, alpha) * sampleColor.a;
}
