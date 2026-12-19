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

float cell(float x) {
    return fract(x + 0.5) - 0.5;
}

float bell(float x) {
    return 1.0 / (1.0 + x * x);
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

// Signed profile of a rounded band with a moving reflection and two cut edges.
vec3 enamel(float d, float width, float tint, float light) {
    float v = d / width;
    // The signed coordinate flips at a repeat. Its distance to the thread is continuous.
    float aa = max(fwidth(abs(v)), 0.001);
    float cover = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, abs(v));
    float sheen = ridge(cos(3.6 * v + light)) + 0.22 * ridge(cos(11.0 * v - light));
    vec3 metal = pigment(tint + 0.1 * v) * (0.14 + 0.96 * sheen);
    return cover * (metal + vec3(0.34 * sheen * sheen)) + 0.64 * neon(abs(d) - width, width * 0.065, tint + 0.14);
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

    // Move a whole weave repeat. Both threads retain their over-under order.
    float roll = 0.27 * cos(2.2 * p.x + 2.0 * t);
    vec2 loom = vec2(p.x + p.y * 0.58 + roll, p.x - p.y * 0.58 - roll) * 0.82;
    loom += vec2(2.0, -2.0) * (t + 0.31 * sin(t - 1.41 * p.y)) / TAU;

    vec2 q = loom / 0.82;
    float weight = 1.0;
    for (int i = 0; i < 7; i++) {
        float k = float(i);
        q = abs(fract(q * 0.82 + vec2(0.5)) * 2.0 - vec2(1.0)) - vec2(0.5);
        q = rot(q, 0.399 * sin(2.0 * t + 0.24 + 1.61 * k + 0.75 * sin(t - 1.36 * k)) + 0.28 * 0.24);
        float d = abs(q.x) + abs(q.y) - 0.31 - 0.19 * 0.18;
        float s = q.y - q.x;
        float tint = k * 0.047 + 0.052 * cos(s);
        float spark = ridge(cos(5.0 * s - t + k));
        // Stop fine recursive detail at the pixel footprint.
        weight *= 1.0 - smoothstep(0.12, 0.66, length(fwidth(q)));
        col += weight * (0.38 + spark + 0.37 * 0.16) * neon(d, 0.012 + 0.011 * 0.16, tint);
        col += weight * pigment(tint + 0.11) * bell(8.0 * d) * (0.095 + 0.31 * spark);
        col += weight * 0.36 * enamel(d, 0.042, tint, s - t);
        weight *= 0.54;
    }
    float warp = cell(loom.x);
    float weft = cell(loom.y);
    vec3 gold = enamel(abs(warp), 0.097, 0.01, TAU * loom.y - t);
    vec3 silk = enamel(abs(weft), 0.097, 0.47, TAU * loom.x + t);
    float over = smoothstep(-0.18, 0.18, cos(0.5 * TAU * (loom.x + loom.y)));
    float goldPly = 99.0 * warp + 1.04 * sin(TAU * loom.y * 3.0 - t);
    float bluePly = 99.0 * weft + 1.04 * cos(TAU * loom.x * 3.0 + t);
    gold += pigment(0.11) * ridge(cos(goldPly)) * (1.0 - smoothstep(0.113, 0.147, abs(warp)));
    silk += pigment(0.37) * ridge(cos(bluePly)) * (1.0 - smoothstep(0.113, 0.147, abs(weft)));
    float contact = min(abs(cell(loom.x + 0.034)), abs(cell(loom.y - 0.034)));
    col *= 0.034 + 0.27 * smoothstep(0.111, 0.24, contact);
    col += gold * mix(smoothstep(0.11, 0.18, abs(weft)), 1.0, over);
    col += silk * mix(1.0, smoothstep(0.11, 0.18, abs(warp)), over);

    col *= 0.76;
    float transmission = bell(4.5 * dot(col, vec3(0.28, 0.55, 0.17)));
    col += gallery(rot(windowUV, 0.7), t, 0.344, 4.0) * transmission;

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
