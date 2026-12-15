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

    // The shell rocks under the water while the pearl rolls in its bowl.
    vec2 turn = vec2(0.211 * sin(2.0 * t), 0.105 * sin(3.0 * t));
    vec2 eye = p - turn;
    float roll = 0.21 * cos(2.0 * t);
    vec2 q = eye * cos(roll) + vec2(-eye.y, eye.x) * sin(roll);
    q = q * vec2(0.843, 1.232 + 0.068 * sin(3.0 * t)) + vec2(0.0, 0.019);
    vec2 tide = p + vec2(0.29 * cos(2.0 * t + p.y), 0.145 * sin(4.0 * p.x - 2.0 * t));
    float water = sin(tide.x * 3.0 - t) + cos(3.7 * tide.y + t) + 0.46 * sin(6.6 * tide.x + tide.y);
    float shaft = pulse(5.3 * tide.x - 1.92 * tide.y + t + 0.7 * water);
    col = pigment(-0.154) * (0.056 + 0.18 * shaft + 0.23 * bell(6.9 * water));
    // Sun streaks reach the sand through the canopy of glass.
    float shoal = 0.51 - 0.43 * eye.y;
    float shafts = ridge(cos(7.1 * tide.x - 2.8 * p.y + 0.58 * sin(t + 3.0 * p.y)));
    col += pigment(-0.235) * (0.089 + 0.31 * shafts) * (1.0 - shoal);
    for (int i = 0; i < 3; i++) {
        float k = float(i);
        float lane = 0.18 * cos(t + k) + 4.3 * p.x - 0.27 * turn.x;
        float height = -0.361 - 0.173 * k + 0.155 * sin(lane + 2.7 * k) + 0.042 * cos(4.0 * lane + k);
        float floorGap = p.y - height;
        float quartz = ridge(cos(81.0 * floorGap + 3.0 * water));
        vec3 bed = pigment(-0.116 + 0.021 * k) * (0.071 + 0.19 * quartz * shaft);
        bed += pigment(-0.284) * 0.32 * bell(37.0 * floorGap) * (0.35 + shaft);
        col = mix(bed, col, smoothstep(-0.02, 0.009, floorGap));
    }
    float a = angleOf(vec2(q.x, 0.78 + q.y));
    float fan = 22.0 * a + 0.27 * sin(6.0 * q.y + 2.0 * t);
    float spoke = sin(fan);
    float r = length(q);
    float edge = r - 0.936 - 0.042 * spoke + 0.079 * cos(3.0 * a);
    float bowl = 1.0 - smoothstep(-0.014, 0.003, edge);
    float h = 3.1 * r - 0.39 * spoke + 0.21 * sin(5.0 * q.x - t) + 0.055 * sin(4.0 * fan);
    float relief = ridge(cos(2.9 * h + 3.0 * t + 0.51 * water));
    float ring = cell(4.7 * h + 0.21 * sin(7.0 * a + t));
    float film = 0.38 + 0.62 * pulse(3.8 * h + 3.0 * t);
    float glint = bell(8.0 * (spoke - 0.43 + 0.29 * sin(t + 2.0 * r)));
    vec3 nacre = pigment(0.056 + 0.229 * sin(h + t)) * (0.43 + 0.47 * film);
    nacre += pigment(-0.251 + 0.14 * cos(4.4 * r - 3.0 * t)) * (0.24 + 0.46 * relief);
    nacre += vec3(0.94, 0.79, 0.68) * (0.16 + 0.21 * film + 0.38 * glint + 0.31 * relief);
    nacre *= 0.43 + 0.37 * pulse(fan) + 0.12 * shaft + 0.13 * bass;
    nacre += neon(ring, 0.026 + 0.014 * bass, 0.32) * (0.097 + 0.28 * relief);
    nacre += vec3(0.68, 0.88, 0.96) * bell(28.0 * (edge + 0.12)) * (0.22 + treble);
    float hinge = length(vec2(q.x, q.y + 0.78));
    nacre *= 0.69 + 0.31 * smoothstep(0.011, 0.43, hinge);
    nacre += pigment(-0.189) * 0.33 * ridge(cos(46.7 * hinge + 0.71 * spoke)) * glint;
    float gemBand = length(vec2(edge + 0.076, 0.072 * cell(a * 66.0 / TAU)));
    nacre += vec3(0.93, 0.81, 0.57) * bell(gemBand * 127.0) * (0.17 + 0.81 * film);
    col = mix(col, nacre, bowl) + neon(edge, 0.009, 0.304) * (0.22 + 0.24 * film);
    float sizeGem = 0.318 + 0.036 * bass + 0.025 * cos(3.0 * t);
    vec2 gem = (eye - vec2((0.227 + 0.143 * mid) * sin(2.0 * t), -0.088 + 0.113 * cos(2.0 * t))) / sizeGem;
    float d = length(gem);
    float shadow = length((gem - vec2(0.16, -0.36)) * vec2(0.87, 1.24));
    col *= 0.23 + 0.77 * smoothstep(0.71, 1.45, shadow);
    vec3 n = normalize(vec3(gem, sqrt(max(0.0001, 1.0 - d * d))));
    vec3 light = normalize(vec3(-0.72 + 0.43 * sin(2.0 * t), 0.59, 0.82));
    vec3 reflected = reflect(vec3(0.0, 0.0, -1.0), n);
    float shine = ridge(dot(light, reflected));
    float soft = max(0.0, dot(n, light));
    float lip = 1.0 - n.z;
    float tint = 0.18 * sin(6.9 * n.z + 2.21 * n.y - 2.0 * t);
    vec3 opal = vec3(1.26, 1.11, 0.985) * (0.12 + 0.83 * soft);
    opal += pigment(-0.012 + tint) * (0.23 + 0.61 * lip);
    opal += pigment(0.34) * bell(13.0 * (reflected.y + 0.47)) * (0.27 + 0.43 * lip);
    opal += vec3(0.78, 0.91, 1.0) * (1.44 * shine + 2.27 * shine * shine * shine + 0.24 * lip);
    float aa = max(0.004, fwidth(d));
    col = mix(opal, col, smoothstep(1.0 - aa, 1.0 + aa, d));

    // Fronds rise in front of the hinge, closing around the pearl as the shell turns.
    for (int i = 0; i < 7; i++) {
        float k = float(i);
        float side = cos(0.5 * TAU * k);
        float stalk = side * p.x - 0.73 - 0.109 * k + 0.12 * sin(t + 0.76 * k) + 0.108 * sin(3.45 * p.y - 2.0 * t + k);
        float top = -0.454 + k * 0.122 + 0.09 * sin(2.0 * t + k);
        float cut = smoothstep(-0.09, 0.043, top - p.y);
        float leaflet = bell(6.7 * sin(33.0 * p.y + 9.3 * abs(stalk) + k)) * bell(17.0 * stalk);
        float branch = cut * (bell(96.0 * stalk) + 0.98 * leaflet);
        col *= 1.0 - min(0.91, branch);
        col += pigment(-0.204) * branch * (0.27 + 0.34 * shaft);
        col += neon(length(vec2(stalk, p.y - top)), 0.012, 0.298) * (0.37 + treble);
    }

    // Flecks in the foreground drift at a different speed from the surface.
    for (int j = 0; j < 3; j++) {
        float depth = 1.0 + float(j);
        vec2 stream = p + vec2(0.08 * sin(2.0 * t + depth), 0.26 * cos(t + depth));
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
        col += (pigment(-0.21) + vec3(0.46)) * dust * smoothstep(0.47, 0.95, seed.z) * twinkle * 0.98 * smoothstep(1.0, 1.35, d);
    }
    col *= 0.37 + 0.72 * bell(0.58 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
