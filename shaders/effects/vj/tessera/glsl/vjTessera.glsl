#version 300 es
precision highp float;

uniform vec2 resolution;
uniform float time;
uniform float zoom;
uniform float phase;
uniform float hue;
uniform float glow;
out vec4 fragColor;

const float TAU = 6.28318530718;

vec2 rot(vec2 v, float a) {
    return cos(a) * v + sin(a) * vec2(-v.y, v.x);
}

float box(vec2 v, vec2 extent) {
    vec2 q = abs(v) - extent;
    return length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0);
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

// Integer cell IDs keep the same lights in view when the camera reverses.
float seedAt(vec2 id) {
    uint x = uint(int(id.x)) * 1597334677u + uint(int(id.y)) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return float((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
}

// Recessed wall panels, grilles, and travelling lights at successive depths.
vec3 gallery(vec2 uv, float t, float tint, float corners) {
    vec2 ray = rot(uv, 0.19 * sin(t));
    float a = atan(ray.y, ray.x + 0.000001);
    float sector = TAU / corners;
    float local = fract(a / sector + 0.5) - 0.5;
    float span = max(0.045, length(ray) * cos(sector * local));
    float travel = 2.6 / span + 0.77 * sin(t);
    vec2 panel = vec2((local + floor(a / sector + 0.5)) * 5.0, travel);
    vec2 id = floor(panel);
    id.x = fract(id.x / (5.0 * corners)) * (5.0 * corners);
    float depth = seedAt(floor(id + vec2(0.1)));
    vec2 seam = abs(fract(panel) - vec2(0.5));
    float gap = max(seam.x, seam.y);
    float light = ridge(cos(2.0 * travel - 5.0 * t));
    float gate = smoothstep(0.24, 0.84, span);
    float groove = bell(71.0 * (gap - 0.435));
    float slit = bell(131.0 * (seam.x - 0.33)) * step(0.68, depth);
    vec3 plate = pigment(tint + 0.27 * depth) * (0.046 + 0.28 * depth * depth) * (1.0 - smoothstep(0.43, 0.5, gap));
    plate += pigment(tint + 0.39) * (0.054 + 0.42 * light) * groove;
    plate += (pigment(tint + 0.17) + vec3(0.31)) * (0.21 + 1.84 * light) * slit;
    return plate * gate;
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);
    vec2 windowUV = p;

    // Roll the tiles away from a travelling hinge.
    float hinge = 2.4 * p.x + 1.4 * p.y - 2.0 * t;
    p.y += 0.16 * cos(hinge);
    p.x += 0.23 * sin(hinge);
    col = pigment(0.44) * (0.015 + 0.12 * ridge(cos(hinge + 0.7)));

    vec2 q = p * (0.87 + 0.17 * sin(t + 0.38 * sin(hinge)));
    float weight = 1.0;
    for (int i = 0; i < 8; i++) {
        float k = float(i);
        q = abs(rot(q, 0.39 * sin(2.0 * t + k + 0.82 * cos(t - 1.46 * k)) + 0.25 * 0.24)) * 1.89 - vec2(1.23 + 0.21 * sin(t - k + 0.84 * cos(2.0 * t + 1.41 * k)), 0.75 + 0.145 * cos(3.0 * t - k) + 0.18 * 0.18);
        float d = box(q, vec2(0.92 - 0.18 * 0.24, 0.36 - 0.18 * 0.083)) - 0.13;
        float s = q.x - q.y + t;
        float tint = k * 0.157 + 0.12 * cos(s);
        float spark = ridge(cos(5.0 * s - t + k));
        // Stop fine recursive detail at the pixel footprint.
        weight *= 1.0 - smoothstep(0.12, 0.66, length(fwidth(q)));
        col += weight * (0.53 + 1.15 * spark + 0.37 * 0.16) * neon(d, 0.02 + 0.015 * 0.16, tint);
        col += weight * pigment(tint + 0.11) * bell(8.0 * d) * (0.095 + 0.31 * spark);
        col += weight * pigment(tint + 0.14 * sin(q.y)) * (0.038 + 0.64 * ridge(cos(4.0 * q.x + 2.0 * q.y - 3.0 * t))) * (1.0 - smoothstep(-0.04, 0.0, d));
        float lip = bell(49.0 * (d + 0.09));
        float glint = ridge(cos(2.0 * q.x + q.y * 4.0 + 2.0 * t - k));
        col += weight * (0.16 + 0.94 * glint) * (pigment(tint + 0.35) + vec3(0.11)) * lip;
        col += weight * pigment(tint - 0.085) * bell(76.0 * (d + 0.142)) * (0.24 + 1.6 * spark);
        float shadow = box(q + vec2(0.064, -0.073), vec2(0.92 - 0.18 * 0.24, 0.36 - 0.18 * 0.083)) - 0.17;
        weight *= 0.83 * (0.1 + 0.9 * smoothstep(-0.097, 0.077, shadow));
    }
    col *= 0.74 + 0.26 * pulse(4.0 * p.x + 3.0 * p.y - t);

    col *= 0.76;
    float transmission = bell(4.5 * dot(col, vec3(0.28, 0.55, 0.17)));
    col += gallery(rot(windowUV, 0.7), t, 0.125, 4.0) * transmission;

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
