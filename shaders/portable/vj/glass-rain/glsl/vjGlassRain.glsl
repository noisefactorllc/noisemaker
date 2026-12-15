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

float pulse(float t) {
    return 0.5 + 0.5 * cos(t);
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
    float pane = 4.3 * p.x + 0.13 * sin(2.0 * t + 2.3 * p.y);
    float id = floor(pane);
    float size = pulse(id * 7.45 + 1.2 * sin(2.0 * t));
    float stride = 1.57 + 1.41 * pulse(8.16 * id);
    vec2 bead = vec2(fract(pane) - 0.5, cell(p.y * stride + (3.0 + floor(4.0 * pulse(id * 7.17))) * t / TAU + 0.44 * sin(id * 8.24)));
    float r = length(bead);
    float r0 = 0.11 + 0.099 * size + 0.068 * bass;
    vec2 trail = (bead - vec2(0.021, r0 + 0.098)) * 2.75;
    vec2 lens = bead;
    if (length(trail) < r) { lens = trail; }
    vec2 spray = (bead - vec2(0.26 + 0.067 * size, 0.246 * cos(id + t))) * 4.27;
    if (length(spray) < min(r, length(trail))) { lens = spray; }
    float drop = min(min(r, length(trail)), length(spray));
    vec2 q = p - lens * (0.38 + 0.29 * mid) * (1.0 - smoothstep(r0 - 0.065, r0, drop));
    vec2 ratio = vec2(resolution.y / resolution.x, 1.0);
    vec2 sourceUV = vec2(0.5) + q * ratio * 0.5;
    vec2 uv = vec2(1.0) - abs(fract(sourceUV * 0.5) * 2.0 - vec2(1.0));
    vec4 sampleColor = texture(inputTex, uv);
    vec3 base = sampleColor.rgb / max(sampleColor.a, 0.000001);
    float luma = dot(base, vec3(0.2126, 0.7152, 0.0722));
    float boundary = drop - r0;
    float tint = 0.169 * luma + 0.067 * sin(t);
    float ink = bell(12.0 * boundary);
    col = base * (1.08 + 0.36 * luma);
    col += pigment(tint) * ink * (0.11 + 0.43 * treble);
    float spot = length(lens + r0 * vec2(0.41, -0.53));
    col += neon(boundary, 0.016, 0.031 + 0.34 * size) * (0.14 + 0.29 * treble);
    col += vec3(1.73 * bell(spot / 0.042)) * (1.0 - smoothstep(-0.03, 0.0, boundary));

    // A film of water runs ahead of the suspended drops.
    float wet = bell(14.0 * bead.x) * smoothstep(0.17, 0.32, bead.y) * (1.0 - smoothstep(0.41, 0.5, bead.y));
    float caustic = length(lens - r0 * vec2(0.34, -0.46));
    col += pigment(0.53) * (1.16 * bell(27.0 * caustic) + 0.31 * wet);

    vec2 n = lens / r0;
    float z = sqrt(max(0.0, 1.0 - dot(n,n)));
    float highlight = bell(24.0 * (n.y + 0.61 * z + 0.14 * n.x));
    float edge = abs(drop / r0 - 0.87);
    float shade = smoothstep(0.23, 0.96, n.y + 0.17) * smoothstep(0.01, 0.34, z);
    col *= 1.0 - 0.61 * shade - 0.27 * bell(22.0 * edge);
    col += (pigment(0.11 + size * 0.26) + vec3(0.26)) * highlight * z * (0.33 + 1.79 * luma);

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), sampleColor.a);
}
