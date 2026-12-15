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

    vec2 eye = p + vec2(0.14 * sin(2.0 * t), 0.18 * cos(t));
    float lamp = bell(length(eye - vec2(0.347, 0.231)) * 1.49);
    col = pigment(0.104) * (0.036 + 0.31 * lamp);
    col += pigment(-0.135) * 0.096 * pulse(3.81 * eye.x + 2.32 * eye.y - 2.0 * t);
    for (int i = 0; i < 3; i++) {
        float k = float(i);
        float side = cos(k * TAU * 0.5);
        float clock = t + k * 2.09;
        vec2 motion = vec2((0.49 + 0.27 * mid) * sin(2.0 * clock), 0.39 * cos(clock));
        vec2 q = eye * (1.43 - 0.316 * k) + motion;
        float amp = 0.184 + 0.067 * bass;
        for (int j = 0; j < 4; j++) {
            float f = float(j) + 1.0;
            q += amp * sin(q.yx * 1.67 * f + vec2(clock, -clock) + 0.61 * cos(q * 2.73 + vec2(2.0 * clock)));
            amp *= 0.57;
        }
        float h = 1.28 * q.y + 0.67 * sin(2.7 * q.x + 2.0 * clock) + 0.45 * cos(2.8 * q.y - clock);
        float d = abs(h) - 0.71 - 0.21 * cos(q.x + clock);
        float r = sqrt(max(0.0, -d));
        float film = 1.8 * r + 0.57 * sin(3.8 * q.x + 2.4 * r - clock) + 0.27 * cos(3.2 * q.y - 2.0 * t);
        float tint = 0.139 * sin(2.6 * film - 3.0 * t) + 0.053 * side;
        float reflection = r - 0.619 + 0.22 * sin(3.52 * q.x + 2.0 * t);
        float stripe = bell(29.0 * reflection) + 0.46 * bell(53.0 * (reflection + 0.082));
        float fringe = bell(cell(1.96 * film - t / TAU) * 17.0);
        vec3 split = vec3(reflection) + vec3(-0.048, 0.0, 0.057) * r;
        vec3 sheet = pigment(tint) * (0.082 + 0.24 * pulse(film * 8.0 + clock) + 0.38 * stripe);
        sheet += pigment(-0.164 + 0.059 * cos(film)) * (0.21 + 0.34 * fringe);
        sheet += exp(-abs(split) * 26.0) * (0.19 + 0.65 * lamp);
        sheet += vec3(0.69, 0.75, 0.88) * bell(16.1 * d) * 0.56;
        float mask = 1.0 - smoothstep(-0.009, 0.011, d);
        col = mix(col, 0.52 * col + 0.78 * sheet, mask);
        col += neon(d, 0.006, 0.31) * (0.21 + 0.34 * treble + 0.28 * stripe);
    }

    // A drifting medusa catches the light of the folded film.
    vec2 bellCenter = vec2(0.48 * sin(2.0 * t), 0.201 + 0.128 * cos(3.0 * t));
    vec2 jelly = eye - bellCenter;
    float flex = 0.46 + 0.071 * sin(4.0 * t) + 0.048 * bass;
    float fan = abs(jelly.x) / flex;
    float skirt = jelly.y + 0.047 * cos(19.0 * jelly.x + 3.0 * t);
    float dome = length(vec2(fan, jelly.y * (2.5 + 0.247 * cos(4.0 * t)))) - 1.0;
    float rim = max(dome, -skirt);
    float depthJelly = max(0.0, -jelly.y);
    col *= 1.0 - 0.47 * bell(2.48 * length(jelly * vec2(1.1, 0.76)));
    for (int j = 0; j < 8; j++) {
        float f = float(j) - 3.5;
        float u = jelly.x - 0.187 * f * flex;
        u -= depthJelly * (0.217 * sin(6.8 * depthJelly + 2.0 * t + f) + 0.25 * sin(t + depthJelly));
        float fade = smoothstep(0.0, 0.072, -skirt) * (1.0 - smoothstep(0.32 + 0.18 * cos(f), 0.942 + 0.119 * cos(f), depthJelly));
        float charge = ridge(cos(19.0 * depthJelly - 4.0 * t + f));
        col += neon(u, 0.005, -0.137 + 0.018 * f) * fade * (0.26 + 0.69 * charge);
        col += pigment(0.297) * bell(43.0 * u) * charge * fade * 0.53;
    }
    float spokes = ridge(cos(11.0 * angleOf(vec2(jelly.x, jelly.y - 0.369)) + 0.48 * sin(4.0 * t)));
    float pulseRing = ridge(cos(24.0 * dome + 3.0 * t));
    vec3 bellLight = pigment(0.235) * (0.18 + 0.39 * pulseRing) + pigment(-0.11) * (spokes * 0.63 + 0.17);
    col = mix(col, col * 0.21 + bellLight, 1.0 - smoothstep(-0.019, 0.01, rim));
    col += neon(rim, 0.009, -0.144) * (0.41 + 0.42 * spokes);
    float notch = length(vec2(cell(6.8 * jelly.x) * 0.15, skirt));
    col += (pigment(0.291) + vec3(0.54)) * bell(49.0 * notch) * (1.0 - smoothstep(0.76, 1.0, fan));
    col += (pigment(0.368) + vec3(0.23)) * bell(7.17 * length(jelly - vec2(0.0, 0.136)));

    // Flecks in the foreground drift at a different speed from the surface.
    for (int j = 0; j < 3; j++) {
        float depth = 1.0 + float(j);
        vec2 stream = eye + 0.26 * vec2(cos(2.0 * t + depth), sin(t + depth));
        vec2 grid = stream * (3.17 * depth);
        vec3 tile = vec3(floor(grid), depth);
        vec3 seed = fract(tile * vec3(0.28, 0.51, 0.63) + vec3(0.28, 0.59, 0.13));
        seed = fract((seed.xzy + seed.zxy) * (seed.xyz + vec3(3.43, 5.91, 11.7)));
        vec2 fleck = fract(grid) - vec2(0.21) - 0.58 * seed.xy;
        float size = 0.025 + 0.062 * seed.z;
        float blur = 0.43 * length(fwidth(grid)) + 0.026 / depth;
        float distanceToFleck = length(fleck) / (size + blur);
        float dust = (1.0 - smoothstep(0.44, 1.25, distanceToFleck)) * size / (size + blur);
        float hull = bell(6.8 * (distanceToFleck - 0.813));
        float internalGlint = bell(4.9 * length(fleck / (size + blur) - vec2(-0.31, 0.49)));
        dust *= 0.22 + 0.64 * hull + 1.28 * internalGlint;
        float twinkle = 0.29 + 0.71 * ridge(cos(3.0 * t + 17.0 * seed.x));
        col += (pigment(-0.12) + vec3(0.46)) * dust * smoothstep(0.47, 0.95, seed.z) * twinkle * 1.21;
    }
    col *= 0.37 + 0.72 * bell(0.58 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
