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
out vec4 fragColor;

const float TAU = 6.28318530718;

vec2 rot(vec2 v, float a) {
    return cos(a) * v + sin(a) * vec2(-v.y, v.x);
}

float cell(float x) {
    return fract(x + 0.5) - 0.5;
}

float bell(float x) {
    return 1.0 / (1.0 + x * x);
}

float pulse(float t) {
    return 0.5 + 0.5 * cos(t);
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

    vec2 eye = rot(p, -0.37 * sin(2.0 * t) - t);
    vec2 q = eye * (1.2 + 0.24 * cos(2.0 * t)) + vec2(0.43 * cos(2.0 * t), 0.2 * sin(t));
    float amp = 0.163 + 0.061 * mid;
    for (int i = 0; i < 5; i++) {
        float f = float(i) + 1.0;
        float clock = 2.0 * t - 0.643 * f;
        q += amp * sin(q.yx * (2.32 * f) + vec2(clock, -clock));
        q = rot(q, 0.486);
        amp *= 0.57;
    }
    // The two nearest pieces of crust leave a branching channel between them.
    vec2 grid = q * 2.1;
    float first = 6.0;
    float second = 6.0;
    for (int j = 0; j < 3; j++) {
        for (int i = 0; i < 3; i++) {
            vec2 tile = floor(grid) + vec2(float(i) - 1.0, float(j) - 1.0);
            vec2 jitter = fract(tile * vec2(0.161, 0.291) + vec2(0.29, 0.52));
            jitter = fract((jitter + jitter.yx) * (jitter + vec2(5.67, 7.97)));
            vec2 center = tile + vec2(0.177) + 0.646 * jitter;
            float d = length(grid - center);
            second = min(second, max(first, d));
            first = min(first, d);
        }
    }
    float fire = sin(3.23 * q.x + 2.0 * t) * cos(4.17 * q.y - 3.0 * t);
    float grain = sin(16.1 * q.x + 1.48 * sin(12.0 * q.y)) * cos(23.1 * q.y + 2.0 * t);
    float vein = second - first - 0.059 - 0.084 * bass + 0.039 * fire;
    float seam = smoothstep(-0.001, 0.048, vein);
    float crack = cell(0.64 * q.x + 1.59 * q.y + 0.039 * grain + 0.14 * fire);
    float split = bell(39.0 * crack) * smoothstep(0.12, 0.47, first);
    float flare = ridge(cos(7.4 * q.x + 5.3 * q.y - 6.0 * t + fire));
    float glaze = ridge(cos(first * 9.4 + 1.7 * q.x + 0.67 * grain));
    vec3 rock = pigment(0.591) * (0.042 + 0.124 * glaze + 0.046 * grain);
    rock += pigment(0.019) * (0.17 + 0.48 * bell(6.9 * vein)) * (0.56 + 0.34 * fire);
    rock += vec3(0.094, 0.084, 0.099) * glaze;
    rock += pigment(0.094) * split * (0.29 + 0.43 * flare);
    vec3 lava = pigment(0.073 + 0.061 * fire) * (1.28 + 0.76 * flare) + vec3(0.28, 0.067, 0.01);
    lava += vec3(0.82, 0.47, 0.19) * flare * (0.54 + treble);
    col = mix(lava, rock, seam);
    col += neon(vein - 0.028, 0.011, 0.085) * (0.19 + 0.43 * flare);
    col += pigment(-0.018) * 0.38 * bell(9.7 * vein) * pulse(5.47 * q.x - 3.0 * t);

    // Flecks in the foreground drift at a different speed from the surface.
    for (int j = 0; j < 3; j++) {
        float depth = 1.0 + float(j);
        vec2 stream = p + vec2(0.111 * sin(2.0 * t + depth + p.y), 0.45 * cos(t + depth));
        vec2 dustGrid = stream * (3.17 * depth) - vec2(0.0, 8.0 * t / TAU);
        vec3 dustTile = vec3(floor(dustGrid.x), floor(fract(dustGrid.y / 8.0) * 8.0), depth);
        vec3 seed = fract(dustTile * vec3(0.28, 0.51, 0.63) + vec3(0.28, 0.59, 0.13));
        seed = fract((seed.xzy + seed.zxy) * (seed.xyz + vec3(3.43, 5.91, 11.7)));
        vec2 dustFleck = fract(dustGrid) - vec2(0.21) - 0.58 * seed.xy;
        float size = 0.017 + 0.026 * seed.z;
        float blur = 0.43 * length(fwidth(dustGrid)) + 0.026 / depth;
        float distanceToFleck = length(dustFleck * vec2(1.04, 0.61)) / (size + blur);
        float dust = (1.0 - smoothstep(0.44, 1.25, distanceToFleck)) * size / (size + blur);
        float twinkle = 0.18 + 0.82 * ridge(cos(3.0 * t + 17.0 * seed.x));
        col += (pigment(0.101) + vec3(0.46)) * dust * smoothstep(0.47, 0.95, seed.z) * twinkle * 2.07;
    }
    col *= 0.37 + 0.72 * bell(0.58 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
