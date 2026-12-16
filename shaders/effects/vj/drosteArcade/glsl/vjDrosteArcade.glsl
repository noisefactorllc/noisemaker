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

float box(vec2 v, vec2 extent) {
    vec2 q = abs(v) - extent;
    return length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0);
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
    float aa = max(fwidth(v), 0.001);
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

float cell(float x) {
    return fract(x + 0.5) - 0.5;
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);
    vec2 windowUV = p;

    vec2 plane = rot(vec2(0.69, 1.0) * p, t) + vec2(0.21 * sin(t), -0.17 * cos(2.0 * t));
    float weight = 1.0;
    for (int i = 0; i < 12; i++) {
        float k = float(i);
        plane = rot(plane - vec2(0.171 + bass * 0.081, 0.0), 0.4 + 0.14 * mid + 0.29 * cos(2.0 * t)) * 1.22;
        vec2 tilt = vec2(0.29 * sin(2.0 * t + 1.13 * k),0.22 * cos(t + 1.61 * k));
        float denom = max(0.52, 1.0 + dot(plane,tilt) * 0.56);
        vec2 q = plane / denom;
        vec2 rear = q + (plane * 0.51 + tilt) * 0.278 / denom;
        vec2 extent = vec2(1.07 + 0.16 * bass, 0.67);
        float rim = box(q,extent) - 0.08;
        float deep = box(rear,extent) - 0.08;
        float reveal = max(min(rim,deep),-max(rim,deep)) - 0.056;
        float d = abs(rim) - 0.056;
        float s = q.x - q.y;
        float tint = k * 0.075 + 0.052 * cos(s);
        float spark = ridge(cos(5.0 * s - t + k));
        // Stop fine recursive detail at the pixel footprint.
        weight *= 1.0 - smoothstep(0.12, 0.66, length(fwidth(q)));
        col += weight * (0.38 + spark + 0.37 * treble) * neon(d, 0.008 + 0.007 * treble, tint);
        col += weight * pigment(tint + 0.11) * bell(8.0 * d) * (0.095 + 0.31 * spark);
        col += weight * enamel(d, 0.031, tint + 0.1, 3.0 * t + q.y) * 0.89;
        float side = mix(q.x,q.y,step(abs(q.y) - extent.y,abs(q.x) - extent.x));
        float dep = clamp(d / max(0.001,abs(deep - rim)),0.0,1.0);
        float shell = 1.0 - smoothstep(-0.002,0.009,reveal);
        float brass = bell(23.0 * (dep - 0.47)) + 0.42 * bell(27.0 * (dep - 0.81));
        float spec = ridge(cos(11.0 * side + 4.11 * dep - 3.0 * t));
        vec3 revealLight = pigment(tint + 0.12) * (0.063 + 0.34 * spec + 0.63 * brass) * (1.0 - 0.73 * dep);
        col += weight * shell * revealLight;
        float rail = ridge(cos(11.0 * side + 2.0 * t - k));
        col += weight * pigment(tint + 0.21) * (0.052 + 0.19 * rail) * bell(6.0 * d);
        float molding = abs(d + 0.046);
        float bulbs = length(vec2(0.17 * cell(side * 6.0), d + 0.038));
        float chase = 0.25 + 0.75 * ridge(cos(9.0 * side + 4.0 * t - k));
        col += (vec3(0.32) + pigment(tint + 0.42)) * weight * (3.2 * chase * bell(59.0 * bulbs) + 0.38 * bell(146.0 * molding));
        weight *= 0.93 * (0.059 + 0.941 * smoothstep(-0.01, 0.067, reveal));
    }
    col += 0.44 * pigment(0.19) * bell(2.0 * length(p));

    float transmission = bell(4.5 * dot(col, vec3(0.28, 0.55, 0.17)));
    col += gallery(rot(windowUV, 0.35), t, 0.271, 4.0) * transmission;

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
