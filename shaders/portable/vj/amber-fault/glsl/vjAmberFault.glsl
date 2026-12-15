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

    // Amber strata shear above the slower, dark bed of the fissure.
    float shear = 0.18 * sin(2.0 * t);
    vec2 eye = vec2(p.x, p.y + shear * p.x - 0.152 * sin(2.46 * p.x - 2.0 * t));
    float vein = 0.04 * sin(7.2 * eye.x + 2.0 * t) + 0.017 * cos(16.0 * eye.x - 3.0 * t);
    float y = eye.y - vein;
    float side = 2.0 * smoothstep(-0.04, 0.04, y) - 1.0;
    float fault = abs(y) - 0.102 - 0.139 * bass - 0.046 * cos(5.1 * eye.x - 3.0 * t);
    col = pigment(0.636) * (0.026 + 0.072 * bell(8.0 * y));
    col += pigment(0.065) * 0.35 * bell(32.0 * (fault + 0.043));
    for (int i = 0; i < 4; i++) {
        float k = float(i);
        float z = 0.33333 * k;
        float drift = 2.0 * t + 1.318 * k;
        float x = p.x + side * (0.21 + 0.31 * z) * sin(drift) + 0.122 * mid;
        float bank = fault - 0.49 * z - 0.124 * z * cos(3.9 * x + drift);
        float crackle = sin(8.8 * x + drift) * cos(17.4 * x - 2.0 * t);
        bank += 0.053 * crackle + 0.013 * sin(49.0 * x + 3.0 * drift);
        float cap = 1.0 - smoothstep(-0.012, 0.012, -bank);
        float strata = 8.0 * bank + 0.47 * sin(7.1 * x + 1.51 * bank - 2.0 * t);
        float film = 0.43 + 0.57 * pulse(strata + 1.16 * crackle);
        float fleck = ridge(cos(17.37 * x - 3.0 * t + 4.0 * bank));
        float scratch = cell(4.1 * strata + 0.16 * cos(9.9 * x + drift));
        float line = bell(26.0 * scratch) * (1.0 - smoothstep(0.21, 0.51, fwidth(strata)));
        float flare = ridge(cos(2.4 * x + 4.0 * bank - 3.0 * t));
        vec3 stone = pigment(0.061 + 0.05 * film) * (0.123 + 0.37 * film + 0.19 * fleck);
        stone += pigment(0.712) * 0.102 * (1.0 - film);
        stone *= 0.53 + 0.51 * line + 0.23 * pulse(11.0 * strata);
        stone += pigment(0.133) * bell(16.0 * bank) * (0.28 + 0.66 * flare + 0.43 * fleck);
        stone += vec3(0.69, 0.43, 0.184) * bell(11.0 * (bank - 0.122)) * (0.23 + flare);
        col = mix(col, stone, cap * (0.83 + 0.14 * z));
        col += neon(bank, 0.005 + 0.003 * treble, 0.149) * (0.22 + 0.47 * flare + 0.38 * fleck);
    }

    // A winged inclusion drifts under the resin surface. Veins meet the leading edges.
    vec2 center = vec2(0.324 * cos(t), 0.067 + 0.143 * sin(2.0 * t));
    vec2 local = eye - center;
    float roll = 0.391 * cos(2.0 * t) + 0.21 * mid;
    vec2 bug = local * cos(roll) + vec2(-local.y, local.x) * sin(roll);
    float wingBeat = 0.96 + 0.15 * sin(4.0 * t);
    float xWing = abs(bug.x) / wingBeat;
    float yWing = bug.y - 0.283 * xWing + 0.014 * sin(17.0 * xWing - 2.0 * t);
    float fore = length(vec2((xWing - 0.392) * 0.292, yWing - 0.041)) - 0.113;
    float hind = length(vec2((xWing - 0.316) * 0.328, (yWing + 0.149 + 0.148 * xWing) * 0.946)) - 0.104;
    float wings = min(fore, hind);
    float venation = bell(28.0 * cell(xWing * 9.0 - yWing * 3.1 + 0.43 * sin(7.8 * xWing)));
    float membrane = smoothstep(-0.004, 0.005, -wings);
    float lace = cell(23.0 * xWing + 8.4 * yWing) + 0.13 * sin(41.7 * yWing);
    float cellWall = bell(17.0 * lace) + bell(29.0 * cell(13.0 * yWing - 0.48 * abs(lace)));
    float wingFilm = pulse(23.0 * yWing + 0.43 * sin(18.0 * xWing) - 2.0 * t);
    vec3 resin = pigment(0.137) * (0.11 + 0.34 * wingFilm);
    col = mix(col, (0.37 * col + resin * (1.0 - 0.28 * cellWall)) * (1.0 - 0.74 * venation), membrane);
    col *= 1.0 - 0.81 * bell(132.0 * wings);
    col += pigment(0.187) * 0.37 * bell(114.0 * (wings - 0.011));
    float crossVein = min(abs(fore + 0.084), abs(hind + 0.073));
    col += pigment(0.126) * membrane * 0.36 * bell(181.0 * crossVein);
    float tip = length(vec2(xWing - 0.683, yWing - 0.059));
    col += vec3(0.71, 0.48, 0.29) * bell(64.0 * tip);
    float abdomen = length(vec2(bug.x, 0.143 * (bug.y + 0.202))) - 0.049;
    float head = length(bug - vec2(0.0, 0.183)) - 0.074;
    float body = min(head, min(abdomen, length(bug - vec2(0.0, 0.044)) - 0.084));
    float segment = bell(16.0 * cell(22.0 * bug.y + 8.1 * bug.x * bug.x));
    vec3 fossil = pigment(0.076) * (0.034 + 0.137 * segment);
    fossil += pigment(0.132) * (0.11 + 0.24 * wingFilm) * bell(68.0 * (bug.x + 0.021));
    fossil += vec3(0.83, 0.52, 0.18) * bell(72.0 * length(vec2(abs(bug.x) - 0.042, bug.y - 0.207)));
    col = mix(fossil, col, smoothstep(-0.006, 0.002, body));
    col += neon(body, 0.004, 0.142) * 0.36;
    float filmLight = bell(21.0 * (bug.y + 0.57 * xWing * xWing + 0.16 * sin(2.0 * t)));
    col += vec3(0.54, 0.31, 0.131) * filmLight * bell(2.58 * length(bug));

    // Flecks in the foreground drift at a different speed from the surface.
    for (int j = 0; j < 3; j++) {
        float depth = 1.0 + float(j);
        vec2 stream = eye + vec2(0.36 * side * sin(t + depth), 0.27 * sin(2.0 * t + depth));
        vec2 grid = stream * (3.17 * depth);
        vec3 tile = vec3(floor(grid), depth);
        vec3 seed = fract(tile * vec3(0.28, 0.51, 0.63) + vec3(0.28, 0.59, 0.13));
        seed = fract((seed.xzy + seed.zxy) * (seed.xyz + vec3(3.43, 5.91, 11.7)));
        vec2 fleck = fract(grid) - vec2(0.21) - 0.58 * seed.xy;
        float size = 0.017 + 0.026 * seed.z;
        float blur = 0.43 * length(fwidth(grid)) + 0.026 / depth;
        float distanceToFleck = length(fleck * vec2(1.4, 0.66)) / (size + blur);
        float dust = (1.0 - smoothstep(0.44, 1.25, distanceToFleck)) * size / (size + blur);
        float twinkle = 0.18 + 0.82 * ridge(cos(3.0 * t + 17.0 * seed.x));
        col += (pigment(0.122) + vec3(0.46)) * dust * smoothstep(0.47, 0.95, seed.z) * twinkle * 1.31;
    }
    col *= 0.37 + 0.72 * bell(0.58 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
