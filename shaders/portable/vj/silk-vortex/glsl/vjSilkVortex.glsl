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

    // The vortices pull the upper and lower faces of the weave in opposite directions.
    vec2 pole = vec2(0.634 * cos(t), 0.464 * sin(t));
    float warp = 3.78 + 1.24 * bass + 0.49 * cos(3.0 * t);
    vec2 eye = rot(p, 0.14 * cos(2.0 * t));
    col = pigment(-0.209) * (0.043 + 0.28 * bell(3.9 * length(p + pole)));
    col += pigment(0.113) * 0.262 * bell(3.6 * length(p - pole));
    for (int i = 0; i < 4; i++) {
        float k = float(i);
        float depth = 0.33333 * k;
        float clock = 2.0 * t + k * 1.52;
        float drag = warp * (0.69 + 0.31 * depth);
        vec2 q = rot(eye, 0.12 * sin(clock) + 0.18 * mid) * (1.28 - 0.29 * depth);
        q = rot(q - pole, drag * bell(2.42 * length(q - pole))) + pole;
        q = rot(q + pole, -drag * bell(2.19 * length(q + pole))) - pole;
        float ripple = sin(3.85 * q.x + clock) + 0.23 * sin(8.32 * q.x - 3.0 * t);
        float width = 0.277 + 0.117 * cos(3.8 * q.x - clock) + 0.039 * bass;
        float along = (q.y + 0.198 * ripple + 0.33 * cos(clock)) / width;
        float d = abs(along) - 1.0;
        float turn = 2.9 * along + 1.64 * sin(4.72 * q.x - clock);
        float lobe = ridge(cos(turn + 0.69 * cos(clock + q.x)));
        float sheen = ridge(cos(2.2 * q.x - 3.0 * t + turn * 0.24));
        float yarn = cell(8.6 * along + 0.079 * sin(9.5 * q.x - 2.0 * t));
        float weave = bell(6.81 * yarn) * (1.0 - smoothstep(0.02, 0.084, fwidth(along)));
        float dye = 0.126 * sin(2.88 * depth + q.x + clock) - 0.054;
        vec3 fabric = pigment(dye) * (0.19 + 0.29 * pulse(turn) + 0.53 * lobe);
        fabric *= 0.71 + 0.47 * weave;
        fabric += pigment(0.222) * (0.073 + 0.56 * lobe + 0.32 * weave) * sheen;
        fabric += vec3(0.67, 0.45, 0.48) * (0.82 * lobe * sheen + 0.14 * weave);
        float cover = 1.0 - smoothstep(-0.021, 0.023, d);
        col *= 0.47 + 0.53 * smoothstep(0.0, 0.36, d);
        col = mix(col, fabric * (0.6 + 0.41 * depth), cover);
        col += neon(d, 0.018, 0.161) * (0.19 + 0.31 * treble + 0.25 * sheen);
        col += neon(d - 0.143 - 0.041 * ripple, 0.007, -0.338) * (0.16 + 0.41 * sheen);
    }

    // Twin koi rise through the countercurrents. The curling cloth carries their wakes.
    for (int j = 0; j < 2; j++) {
        float side = 1.0 - 2.0 * float(j);
        vec2 fish = rot(eye - side * pole, -t - 1.37 + 0.187 * sin(3.0 * t)) * side;
        float lengthwise = fish.x;
        float curve = fish.y + 0.24 * lengthwise * sin(5.11 * lengthwise + 4.0 * t) + 0.39 * lengthwise * lengthwise;
        float u = (lengthwise - 0.059) * 2.74;
        float breadth = 0.112 + 0.047 * clamp(u, -1.0, 1.0);
        float y = curve / breadth;
        float body = (length(vec2(u, y)) - 1.0) * breadth;
        float twin = abs(curve) + 0.59 * (lengthwise + 0.297);
        float tail = length(vec2((lengthwise + 0.371) * 0.411, twin)) - 0.066;
        float fin = length(vec2((lengthwise - 0.03) * 0.345, abs(curve) + 0.41 * lengthwise - 0.149)) - 0.041;
        float web = min(fin, tail);
        float ray = ridge(cos(78.0 * twin - 31.0 * lengthwise));
        float tint = 0.092 + 0.128 * side;
        col = mix(col, 0.41 * col + pigment(tint) * (0.26 + 0.72 * ray), 1.0 - smoothstep(-0.007, 0.004, web));
        col += neon(web, 0.003, tint) * 0.17;
        float scale = pulse(114.0 * lengthwise + 1.16 * cos(19.0 * y));
        float silver = smoothstep(-0.27, 0.26, sin(19.7 * lengthwise + 0.53 * y + 0.62 * sin(22.0 * lengthwise - 3.16 * y)) + 0.46 * sin(3.0 * y));
        vec3 carp = mix(pigment(tint), vec3(0.75, 0.54, 0.467), silver);
        carp *= (0.146 + 0.68 * bell(1.37 * y)) * (0.81 + 0.17 * scale);
        float dorsal = bell(9.7 * (y - 0.04 * sin(7.0 * lengthwise + 2.0 * t)));
        float caustic = ridge(cos(23.0 * lengthwise + 0.693 * y + 2.0 * t));
        carp += (pigment(0.183) + vec3(0.36)) * dorsal * (0.21 + 0.51 * caustic);
        float wake = bell(28.0 * (body - 0.056)) * (1.0 - smoothstep(-0.13, 0.23, lengthwise));
        col += pigment(-0.152) * wake * (0.17 + 0.28 * caustic);
        float pupil = length(vec2(lengthwise - 0.296, abs(curve) - 0.061));
        carp *= smoothstep(0.009, 0.026, pupil);
        col *= 0.41 + 0.59 * smoothstep(0.0, 0.051, body);
        col = mix(carp, col, smoothstep(-0.004, 0.005, body));
        col += neon(body, 0.002, tint + 0.119) * 0.147;
        col += vec3(0.83 * bell(163.0 * pupil));
    }

    // Flecks in the foreground drift at a different speed from the surface.
    for (int j = 0; j < 3; j++) {
        float depth = 1.0 + float(j);
        vec2 stream = eye + 0.16 * vec2(sin(2.0 * t + depth), cos(2.0 * t + depth));
        vec2 grid = stream * (3.17 * depth);
        vec3 tile = vec3(floor(grid), depth);
        vec3 seed = fract(tile * vec3(0.28, 0.51, 0.63) + vec3(0.28, 0.59, 0.13));
        seed = fract((seed.xzy + seed.zxy) * (seed.xyz + vec3(3.43, 5.91, 11.7)));
        vec2 fleck = fract(grid) - vec2(0.21) - 0.58 * seed.xy;
        float size = 0.017 + 0.026 * seed.z;
        float blur = 0.43 * length(fwidth(grid)) + 0.026 / depth;
        float distanceToFleck = length(fleck * vec2(0.62, 1.18)) / (size + blur);
        float dust = (1.0 - smoothstep(0.44, 1.25, distanceToFleck)) * size / (size + blur);
        float twinkle = 0.18 + 0.82 * ridge(cos(3.0 * t + 17.0 * seed.x));
        col += (pigment(0.203) + vec3(0.46)) * dust * smoothstep(0.47, 0.95, seed.z) * twinkle * 1.07;
    }
    col *= 0.37 + 0.72 * bell(0.58 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
