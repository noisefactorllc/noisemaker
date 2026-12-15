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

float angleOf(vec2 v) {
    return atan(v.y, v.x + 0.000001);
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

    vec2 eye = rot(p * 1.12, t + 0.29 * sin(2.0 * t));
    float swing = 0.57 * cos(3.0 * t);
    vec2 bob = vec2(swing, 0.13 * cos(6.0 * t));
    vec2 v = eye - bob;
    float distanceToBob = length(v);
    float wave = 17.2 * distanceToBob - 5.0 * t;
    float ripple = (0.077 + 0.039 * bass) * sin(wave) * bell(1.52 * distanceToBob);
    vec2 lens = eye + v * ripple;
    vec2 flow = lens + vec2(0.098 * cos(4.7 * lens.y + 2.0 * t), 0.105 * sin(4.8 * lens.x - 2.0 * t));
    float caustic = sin(4.1 * flow.x) + cos(4.3 * flow.y) + 0.48 * sin(flow.x * 8.0 - t);
    col = pigment(0.177) * (0.14 + 0.39 * bell(5.1 * caustic));
    col += pigment(0.039) * (0.11 + 0.17 * pulse(5.4 * flow.y + t));
    // A tilted astrolabe is visible through the liquid. The two rings counterturn.
    vec2 dial = rot(p, 0.21 * sin(2.0 * t)) * vec2(0.757, 1.154 + 0.112 * sin(3.0 * t));
    float a = angleOf(dial);
    float dialRadius = length(dial);
    float dialPhase = a / TAU - t / TAU;
    float bronze = 0.31 + 0.69 * pulse(4.0 * a + 2.0 * t);
    float caseD = abs(dialRadius - 0.852) - 0.078;
    float tickLength = 0.021 + 0.036 * ridge(cos(12.0 * a - 12.0 * t));
    float indexMark = max(abs(cell(60.0 * dialPhase)) * 0.088 - 0.003, abs(dialRadius - 0.862) - tickLength);
    float cap = length(vec2(dialRadius - 0.693, cell((a + t) * 12.0 / TAU) * 0.418));
    vec3 brass = pigment(0.652) + vec3(0.12, 0.064, 0.031);
    vec3 casing = brass * (0.17 + bronze * 0.58) * (0.51 + 0.49 * pulse(71.0 * dialRadius + t));
    col = mix(casing, col, smoothstep(-0.006, 0.004, caseD));
    col += neon(caseD, 0.004, 0.683) * 0.51 + neon(indexMark, 0.004, 0.71) * bronze;
    col += brass * bell(cap * 27.0) * (0.38 + 0.86 * bronze);
    col += neon(cap - 0.031, 0.004, 0.604) * (0.25 + 0.38 * bronze);
    float spoke = max(abs(cell(12.0 * dialPhase)) * dialRadius, abs(dialRadius - 0.505) - 0.239);
    col += neon(spoke, 0.008, 0.66) * 0.21;
    for (int i = 0; i < 2; i++) {
        float side = 1.0 - 2.0 * float(i);
        vec2 q = flow - vec2(side * (0.49 + 0.167 * sin(2.0 * t)), 0.071 * side * cos(3.0 * t));
        q = rot(q, 0.21 * sin(4.0 * length(q) - t)) + vec2(q.y * 0.144 * mid, 0.0);
        float r = length(q) / (0.744 + 0.061 * bass);
        float dome = sqrt(max(0.0, 1.0 - r * r));
        float mask = 1.0 - smoothstep(0.983, 1.016, r);
        float reflected = 2.0 * dome * (0.63 * q.x + side * 0.74 * q.y);
        float highlight = bell(23.0 * (reflected - 0.36 + 0.12 * sin(2.0 * t)));
        float rings = cell(3.24 * dome - 3.0 * t / TAU);
        float tick = cell(16.0 * dot(q, vec2(sin(t), cos(t))));
        vec3 pool = pigment(0.128 + 0.075 * side + 0.068 * dome) * (0.21 + 0.34 * pulse(8.0 * r - 3.0 * t));
        pool += vec3(0.42, 0.74, 0.99) * (0.75 * highlight + 0.25 * bell(9.1 * rings));
        pool += pigment(0.646) * bell(24.0 * (r - 0.91)) * bell(11.0 * tick) * (0.71 + treble);
        col = mix(col, 0.67 * col + 0.73 * pool, mask);
        col += neon(r - 1.0, 0.008, 0.037) * (0.37 + 0.32 * highlight);
        col += neon(r - 0.687, 0.004, 0.694) * (0.26 + 0.27 * treble);
    }
    col += pigment(0.091) * ridge(cos(wave)) * bell(2.3 * distanceToBob) * 0.69;
    vec2 trail = vec2(0.57 * cos(3.0 * t - 0.259), 0.13 * cos(6.0 * t - 0.518));
    float beadTrail = length(eye - trail);
    col += neon(beadTrail - 0.076, 0.004, 0.638) * 0.41;
    col += brass * 0.36 * bell(22.0 * distanceToBob);
    float unit = distanceToBob / (0.102 + 0.019 * bass);
    float glint = bell(49.0 * length(v - vec2(-0.031, 0.033)));
    vec3 bead = pigment(0.662) * (0.39 + 0.87 * bell(1.84 * unit)) + vec3(glint * 1.89);
    col = mix(bead, col, smoothstep(0.944, 1.046, unit));
    col += neon(unit - 1.0, 0.037, 0.695) * 0.66;

    // Flecks in the foreground drift at a different speed from the surface.
    for (int j = 0; j < 3; j++) {
        float depth = 1.0 + float(j);
        vec2 stream = eye + 0.17 * vec2(cos(t + depth), sin(2.0 * t + depth));
        vec2 grid = stream * (3.17 * depth);
        vec3 tile = vec3(floor(grid), depth);
        vec3 seed = fract(tile * vec3(0.28, 0.51, 0.63) + vec3(0.28, 0.59, 0.13));
        seed = fract((seed.xzy + seed.zxy) * (seed.xyz + vec3(3.43, 5.91, 11.7)));
        vec2 fleck = fract(grid) - vec2(0.21) - 0.58 * seed.xy;
        float size = 0.024 + 0.043 * seed.z;
        float blur = 0.43 * length(fwidth(grid)) + 0.026 / depth;
        float distanceToFleck = length(fleck) / (size + blur);
        float dust = (1.0 - smoothstep(0.44, 1.25, distanceToFleck)) * size / (size + blur);
        float hull = bell(6.8 * (distanceToFleck - 0.813));
        float internalGlint = bell(4.9 * length(fleck / (size + blur) - vec2(-0.31, 0.49)));
        dust *= 0.22 + 0.64 * hull + 1.28 * internalGlint;
        float twinkle = 0.29 + 0.71 * ridge(cos(3.0 * t + 17.0 * seed.x));
        col += (pigment(0.068) + vec3(0.46)) * dust * smoothstep(0.47, 0.95, seed.z) * twinkle * 0.94;
    }
    col *= 0.37 + 0.72 * bell(0.58 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
