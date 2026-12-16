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

    // Separate paired ganglia from the fine fibres behind them.
    vec2 eye = rot(p, 0.156 * sin(2.0 * t) + 0.114 * mid);
    float cloud = sin(3.7 * eye.x + t) + cos(4.0 * eye.y - 2.0 * t) + 0.56 * sin(6.6 * eye.y + 3.2 * eye.x);
    col = pigment(0.145) * (0.072 + 0.126 * pulse(cloud * 2.0 + t));
    col += pigment(-0.054) * (0.18 + 0.082 * sin(cloud)) * bell(1.63 * length(eye));
    // Receding chains of cells give the discharges a volume to travel through.
    for (int j = 0; j < 4; j++) {
        float row = float(j);
        vec2 remote = rot(eye, 0.221 * sin(t + row)) + vec2(0.076 * row * sin(t), 0.13 * sin(3.0 * eye.x - t + row));
        vec2 lanes = remote * vec2(2.0 + 0.74 * row, 2.9 + row) + vec2(0.48 * row, 0.56 * cos(t + row));
        vec2 indexCell = floor(lanes);
        float pulseCell = pulse(dot(indexCell, vec2(7.43, 2.387)) - 3.0 * t);
        vec2 site = fract(lanes) - vec2(0.5) + 0.116 * cos(indexCell.yx * 3.16 + vec2(t));
        float membraneD = length(site) - 0.149 - 0.082 * pulseCell;
        float thorn = ridge(cos(9.0 * angleOf(site) + 2.0 * t));
        col += pigment(0.181 - 0.031 * row) * (0.056 + 0.117 * thorn) * bell(26.0 * membraneD) * pulseCell;
    }
    for (int i = 0; i < 3; i++) {
        float k = float(i);
        float z = 0.5 * k;
        float bend = 2.0 * t + 2.3 * k;
        vec2 shift = vec2(0.123 * cos(bend), 0.143 * sin(bend));
        vec2 q = rot(eye - shift, 0.44 * sin(bend) + 0.16 * mid) * (1.53 - 0.59 * z);
        float span = 0.61 + 0.162 * sin(3.0 * t + k) + 0.17 * bass;
        float x = length(vec2(q.x, 0.012)) - span;
        float arch = 0.22 * sin(2.57 * q.x + bend) + 0.142 * cos(4.62 * q.x - 3.0 * t + k);
        float y = q.y - arch;
        float node = length(vec2(x, y));
        float voltage = ridge(cos(5.8 * q.x - 6.0 * t - 1.47 * k));
        float axis = y + 0.058 * sin(12.0 * x + 3.0 * t);
        float tip = 0.33 + 0.156 * bass;
        float fork = length(vec2(axis, 0.017)) - tip * x - 0.066 * sin(7.6 * x - bend);
        float dendrite = length(vec2(fork, 0.013)) - max(0.0, 0.279 * (x - 0.126));
        float twig = abs(dendrite) - 0.111 * abs(x - 0.29) * (1.0 + 0.52 * cos(12.0 * y + 2.0 * t));
        float branch = mix(abs(axis), min(abs(dendrite), abs(fork)), smoothstep(-0.11, 0.084, x));
        float thickness = 0.006 + 0.006 * z + 0.008 * voltage;
        float extension = smoothstep(-0.04, 0.35, x);
        vec3 light = pigment(0.161 - 0.24 * z) * (0.16 + 0.62 * voltage) * bell(9.3 * branch);
        light += neon(branch, thickness, 0.088 - 0.144 * z) * (0.43 + 0.46 * voltage);
        light += neon(twig, 0.0036, 0.266) * (0.23 + 0.77 * treble) * extension;
        float sheath = bell(cell(6.3 * x + 0.47 * axis - 3.0 * t / TAU) * 13.0);
        light += pigment(0.047) * sheath * bell(97.0 * (branch - 0.026)) * (0.47 + 0.71 * treble);
        float charge = ridge(cos(19.2 * x - 7.0 * t + 1.25 * k));
        light += (vec3(0.46) + pigment(-0.394)) * charge * bell(33.0 * branch) * 1.63;
        float pulseRadius = 0.104 + 0.037 * voltage;
        float radial = node / pulseRadius;
        float core = bell(2.3 * radial);
        float membrane = radial - 1.0 + 0.124 * cos(26.0 * x - 2.0 * t);
        float polar = angleOf(vec2(x, y));
        float tentacle = abs(sin(polar * 8.0 + 1.37 * sin(9.0 * node + bend))) * node;
        float halo = bell(7.34 * (node - 0.17));
        float tipNode = length(vec2(node - 0.244 - 0.057 * sin(3.0 * polar + bend), 0.274 * sin(8.0 * polar + 1.37 * sin(9.0 * node + bend))));
        light += neon(tentacle, 0.017, 0.12) * (0.13 + 0.35 * voltage) * halo;
        light += (pigment(-0.327) + vec3(0.37)) * (0.64 + voltage) * bell(39.0 * tipNode);
        float bundle = branch - 0.037 - 0.011 * sin(42.0 * x + 3.0 * t);
        light += neon(bundle, 0.003, -0.081) * (0.18 + 0.27 * charge);
        vec2 uv = vec2(x * sign(q.x),y) / pulseRadius;
        float gel = sqrt(max(0.0,1.0 - dot(uv,uv)));
        vec3 norm = vec3(uv,gel);
        vec3 reflected = 2.0 * norm * gel - vec3(0.0,0.0,1.0);
        float glint = ridge(dot(reflected,normalize(vec3(-0.75,0.77,0.21 + 0.32 * sin(t)))));
        float vein = bell(11.0 * (reflected.y - 0.21 * sin(7.0 * reflected.x + bend)));
        float shell = 1.0 - smoothstep(0.91,1.04,radial);
        light *= 1.0 - 0.87 * shell;
        light += pigment(-0.076) * (0.64 + voltage) * bell(radial);
        light += neon(membrane, 0.046, 0.213) * (0.41 + 0.54 * voltage);
        light += (pigment(-0.417) + vec3(0.87)) * core * (0.32 + 0.91 * gel + voltage);
        light += shell * (pigment(0.143) * (0.77 + voltage) * vein + vec3(3.1 * glint));
        col *= 1.0 - z * 0.79 * bell(0.86 * radial);
        col += light * (0.197 + 0.657 * z);
    }

    // Flecks in the foreground drift at a different speed from the surface.
    for (int j = 0; j < 3; j++) {
        float depth = 1.0 + float(j);
        vec2 stream = eye + vec2(0.22 * cos(t + depth), 0.15 * sin(2.0 * t + depth));
        vec2 grid = stream * (3.17 * depth);
        vec3 tile = vec3(floor(grid), depth);
        vec3 seed = fract(tile * vec3(0.28, 0.51, 0.63) + vec3(0.28, 0.59, 0.13));
        seed = fract((seed.xzy + seed.zxy) * (seed.xyz + vec3(3.43, 5.91, 11.7)));
        vec2 fleck = fract(grid) - vec2(0.21) - 0.58 * seed.xy;
        float size = 0.017 + 0.026 * seed.z;
        float blur = 0.43 * length(fwidth(grid)) + 0.026 / depth;
        float distanceToFleck = length(fleck) / (size + blur);
        float dust = (1.0 - smoothstep(0.44, 1.25, distanceToFleck)) * size / (size + blur);
        float twinkle = 0.18 + 0.82 * ridge(cos(3.0 * t + 17.0 * seed.x));
        col += (pigment(-0.054) + vec3(0.46)) * dust * smoothstep(0.47, 0.95, seed.z) * twinkle * (0.76 + 1.32 * pulse(5.1 * eye.x - 4.0 * t));
    }
    col *= 0.37 + 0.72 * bell(0.58 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
