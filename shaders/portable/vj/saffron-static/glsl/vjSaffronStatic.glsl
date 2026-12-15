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

    // Gather the cloth toward a moving pinch. The outer hems peel back at different rates.
    vec2 eye = rot(p, 0.347 + 0.238 * sin(2.0 * t));
    float ray = bell(4.2 * (eye.y - 0.31 * sin(2.2 * eye.x - 2.0 * t)));
    col = pigment(-0.114) * (0.041 + 0.272 * ray);
    col += pigment(0.482) * 0.145 * bell(2.3 * length(p + vec2(0.58, 0.0)));
    for (int i = 0; i < 5; i++) {
        float k = float(i);
        float side = cos(k * TAU * 0.5);
        float z = k * 0.25;
        float clock = 2.0 * t + 1.53 * k;
        vec2 q = rot(eye, 0.21 * sin(clock) + 0.17 * mid * side);
        float x = q.x * (1.13 - 0.39 * z) + 0.33 * cos(clock - 0.4 * q.y);
        float pinch = bell(1.91 * (x - 0.61 * cos(2.0 * t - z)));
        float width = 0.51 - 0.288 * pinch + 0.133 * bass + 0.058 * sin(4.2 * x + clock);
        float arc = (0.138 + 0.29 * z) * sin(2.37 * x + clock) + 0.078 * cos(5.0 * x - 3.0 * t);
        float y = (q.y - arc + side * z * 0.9) / width;
        float d = abs(y) - 1.0;
        float pleat = 6.6 * y + 0.94 * sin(x * 2.77 - 3.0 * t + k) + 0.37 * cos(5.0 * y + clock);
        float trough = pulse(pleat);
        float foldLight = pulse(pleat + 0.71 * cos(clock + x));
        float sheen = ridge(cos(pleat - 0.74 + 0.44 * sin(3.0 * t + k + x)));
        float fiber = 94.0 * y + 2.3 * cos(4.0 * x - clock);
        float yarn = (0.5 + 0.5 * sin(fiber)) * (1.0 - smoothstep(1.1, 3.4, fwidth(fiber)));
        float shuttle = ridge(cos(3.74 * x + 0.19 * y - 4.0 * t));
        float stitch = bell(9.2 * cell(11.6 * x + 0.4 * y - 2.0 * t / TAU));
        float edge = bell(36.0 * (d + 0.087));
        vec3 silk = pigment(-0.089 + 0.101 * foldLight + 0.039 * z) * (0.25 + 1.08 * trough);
        silk *= 0.39 + 0.22 * yarn + 0.51 * foldLight;
        silk += (pigment(0.056) + vec3(0.38, 0.27, 0.16)) * sheen * (0.24 + 0.91 * shuttle);
        silk += vec3(0.72, 0.82, 0.91) * edge * (0.32 + (0.81 + treble) * stitch);
        float cover = 1.0 - smoothstep(-0.012, 0.012, d);
        col *= 0.38 + 0.62 * smoothstep(0.0, 0.25, d);
        col = mix(col, silk * (0.62 + 0.38 * z), cover);
        col += neon(d, 0.009, 0.476) * (0.117 + 0.44 * shuttle);
    }

    // Flecks in the foreground drift at a different speed from the surface.
    for (int j = 0; j < 3; j++) {
        float depth = 1.0 + float(j);
        vec2 stream = eye + vec2(0.39 * sin(t + depth), 0.16 * cos(2.0 * t + depth));
        vec2 grid = stream * (3.17 * depth);
        vec3 tile = vec3(floor(grid), depth);
        vec3 seed = fract(tile * vec3(0.28, 0.51, 0.63) + vec3(0.28, 0.59, 0.13));
        seed = fract((seed.xzy + seed.zxy) * (seed.xyz + vec3(3.43, 5.91, 11.7)));
        vec2 fleck = fract(grid) - vec2(0.21) - 0.58 * seed.xy;
        float size = 0.017 + 0.026 * seed.z;
        float blur = 0.43 * length(fwidth(grid)) + 0.026 / depth;
        float distanceToFleck = length(fleck * vec2(0.53, 1.39)) / (size + blur);
        float dust = (1.0 - smoothstep(0.44, 1.25, distanceToFleck)) * size / (size + blur);
        float twinkle = 0.18 + 0.82 * ridge(cos(3.0 * t + 17.0 * seed.x));
        col += (pigment(0.062) + vec3(0.46)) * dust * smoothstep(0.47, 0.95, seed.z) * twinkle * 1.25;
    }
    col *= 0.37 + 0.72 * bell(0.58 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
