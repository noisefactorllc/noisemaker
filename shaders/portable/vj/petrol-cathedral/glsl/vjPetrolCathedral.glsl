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

    // A glossy pool folds the lower part of the nave into a rippled reflection.
    vec2 eye = p - vec2(0.23 * sin(2.0 * t), 0.09 * cos(3.0 * t) - 0.11);
    float water = smoothstep(0.038, 0.19, -eye.y);
    float depthWater = 1.0 / (0.16 + abs(eye.y));
    float wave = sin(6.8 * eye.x + 22.0 * depthWater - 4.0 * t) + 0.46 * cos(7.2 * eye.x - 11.0 * depthWater + 3.0 * t);
    vec2 mirror = vec2(eye.x + 0.038 * water * wave, abs(eye.y) + 0.014 * wave * water);
    float center = bell(8.0 * eye.x) * bell(3.9 * eye.y);
    col = pigment(-0.167) * (0.043 + 0.63 * center);
    col += (pigment(0.391) + vec3(0.39)) * 0.97 * bell(29.0 * eye.x) * bell(5.4 * eye.y);
    // Chandelier and rosette at the end of the nave, mirrored below its waterline.
    vec2 window = mirror - vec2(0.0, 0.33 + 0.045 * sin(2.0 * t));
    float a = angleOf(window);
    float radius = length(window);
    float rose = 0.21 + 0.033 * cos(12.0 * a + 2.0 * t);
    float panes = pulse(12.0 * a + 2.0 * t);
    float glass = 1.0 - smoothstep(0.222, 0.239, radius);
    vec3 pane = pigment(0.312 + 0.196 * panes) * (0.19 + 0.36 * pulse(31.0 * radius + t));
    col = mix(col, pane, glass);
    col += neon(radius - rose, 0.004, 0.358) * 0.63;
    col += neon(radius - 0.114 - 0.052 * cos(6.0 * a - t), 0.005, -0.134) * 0.67;
    col += pigment(0.363) * 0.68 * bell(12.0 * radius);
    float advance = (9.0 * t + 0.8 * sin(3.0 * t)) / TAU;
    for (int i = 0; i < 7; i++) {
        float z = (6.0 - float(i) + fract(-advance)) / 7.0;
        float gate = smoothstep(0.0, 0.18, z) * (1.0 - smoothstep(0.75, 1.0, z));
        vec2 q = mirror * exp(3.96 * z - 1.294);
        float curve = 2.0 * t + 6.4 * z;
        float x = abs(q.x + 0.19 * sin(curve) + 0.082 * mid * sin(4.7 * q.y - curve));
        float tide = 0.073 * cos(q.y * 7.2 - 3.0 * t + 9.0 * z);
        float bend = (0.101 + 0.059 * bass) * sin(4.19 * q.y - curve) + tide;
        float arch = length(vec2(x + 0.16 + bend, max(0.0, q.y - 0.377))) - 0.914;
        float beam = abs(arch) - 0.111 - 0.029 * cos(6.69 * q.y + curve);
        float rib = cell(6.0 * arch + 0.164 * sin(5.0 * q.y - 2.0 * t));
        float film = 13.0 * arch + 1.66 * sin(4.0 * q.y + curve) + 0.43 * cos(9.42 * x - 2.0 * t);
        float tint = 0.191 * sin(film + t) + 0.043 * z;
        float sheen = bell(3.26 * sin(film + 0.42));
        float spark = ridge(cos(6.1 * q.y + 11.0 * z - 4.0 * t));
        vec3 oil = pigment(tint) * (0.136 + 0.71 * sheen + 0.46 * spark);
        oil += pigment(-0.239) * (0.22 + 0.43 * spark) * bell(11.0 * rib);
        oil += vec3(0.83, 0.79, 0.91) * (0.53 + 0.54 * treble) * sheen * spark;
        // Paired flutes and suspended lamps mark each arch.
        float flute = bell(7.7 * sin(69.0 * arch + 0.45 * film));
        oil += pigment(-0.182) * (0.29 + 0.43 * spark) * flute;
        vec2 candle = vec2(x - 0.573 - bend * 0.25, q.y - 0.517 - 0.048 * cos(curve));
        float chain = max(abs(candle.x), abs(candle.y - 0.163) - 0.155);
        float flame = length(candle * vec2(1.48, 0.84));
        vec3 lights = neon(chain, 0.003, 0.359) * 0.39;
        lights += neon(flame - 0.057, 0.004, 0.403) * 0.69;
        lights += (pigment(0.385) + vec3(0.416)) * (0.93 + 0.64 * spark) * bell(29.0 * flame);
        col += gate * lights * (1.0 - z);
        float cover = gate * (1.0 - smoothstep(-0.015, 0.012, beam));
        col = mix(col, oil * (1.02 - z), cover);
        col += gate * neon(beam, 0.006, tint - 0.1) * (0.31 + 0.25 * spark);
        col += gate * neon(arch + 0.208, 0.005, 0.349) * (0.17 + 0.14 * pulse(film));
    }
    col *= 1.0 - water * (0.51 - 0.13 * wave);
    col += pigment(-0.173) * 0.27 * water * ridge(cos(wave * 1.89)) * bell(2.69 * eye.x);

    // Flecks in the foreground drift at a different speed from the surface.
    for (int j = 0; j < 3; j++) {
        float depth = 1.0 + float(j);
        vec2 stream = eye + vec2(0.16 * sin(t + depth), 0.25 * cos(2.0 * t + depth));
        vec2 grid = stream * (3.17 * depth);
        vec3 tile = vec3(floor(grid), depth);
        vec3 seed = fract(tile * vec3(0.28, 0.51, 0.63) + vec3(0.28, 0.59, 0.13));
        seed = fract((seed.xzy + seed.zxy) * (seed.xyz + vec3(3.43, 5.91, 11.7)));
        vec2 fleck = fract(grid) - vec2(0.21) - 0.58 * seed.xy;
        float size = 0.017 + 0.026 * seed.z;
        float blur = 0.43 * length(fwidth(grid)) + 0.026 / depth;
        float distanceToFleck = length(fleck * vec2(1.09, 0.61)) / (size + blur);
        float dust = (1.0 - smoothstep(0.44, 1.25, distanceToFleck)) * size / (size + blur);
        float twinkle = 0.18 + 0.82 * ridge(cos(3.0 * t + 17.0 * seed.x));
        col += (pigment(-0.185) + vec3(0.46)) * dust * smoothstep(0.47, 0.95, seed.z) * twinkle * 1.29 * (1.0 - 0.74 * water);
    }
    col *= 0.37 + 0.72 * bell(0.58 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
