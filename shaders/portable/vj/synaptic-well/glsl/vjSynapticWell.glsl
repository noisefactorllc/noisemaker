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

vec2 fold(vec2 v, float count) {
    float a = cell(angleOf(v) * count / TAU) * TAU / count;
    return length(v) * vec2(cos(a), abs(sin(a)));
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

float densityAt(vec2 p) {
    vec2 a = floor(p);
    vec2 uv = fract(p);
    vec2 u = uv * uv * (vec2(3.0) - 2.0 * uv);
    float b = mix(seedAt(a), seedAt(a + vec2(1.0, 0.0)), u.x);
    float c = mix(seedAt(a + vec2(0.0, 1.0)), seedAt(a + vec2(1.0)), u.x);
    return mix(b, c, u.y);
}

float vaporAt(vec2 p) {
    vec2 q = p;
    float density = 0.0;
    float scale = 0.53;
    for (int j = 0; j < 4; j++) {
        density += scale * densityAt(q);
        q = vec2(q.x * 1.72 + q.y * 1.15, q.y * 1.72 - q.x * 1.15) + vec2(17.87, 8.21);
        scale *= 0.51;
    }
    return density;
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    // Two interleaved grids produce contiguous hexagonal shafts.
    vec2 period = vec2(2.73664, 1.58);
    float advance = (13.0 * t + 1.38 * sin(3.0 * t)) / TAU;
    vec2 eye = p - vec2(0.246 * sin(2.0 * t), 0.132 * cos(3.0 * t));
    col = pigment(-0.368) * (0.032 + 0.44 * bell(4.9 * length(eye)));
    for (int i = 0; i < 7; i++) {
        float z = (6.0 - float(i) + fract(-advance)) / 7.0;
        float gate = smoothstep(0.0, 0.14, z) * (1.0 - smoothstep(0.78, 1.0, z));
        float bend = 2.0 * t + 6.0 * z;
        vec2 offset = vec2((0.45 + 0.42 * mid) * sin(bend), 0.327 * cos(3.0 * t - 4.0 * z));
        vec2 plane = rot(eye, 0.21 * sin(bend) + 0.36 * z) * exp(4.28 * z - 1.39) + offset;
        vec2 a = (fract(plane / period + vec2(0.5)) - vec2(0.5)) * period;
        vec2 b = (fract(plane / period) - vec2(0.5)) * period;
        vec2 q = mix(a, b, step(dot(b, b), dot(a, a)));
        vec2 v = abs(q);
        float d = 0.79 - max(v.y, dot(v, vec2(0.8660254, 0.5)));
        float arch = length(plane);
        float reach = 1.0 - smoothstep(1.56, 2.73, arch);
        float signal = 0.28 + 0.72 * ridge(cos(12.0 * z - 5.0 * t + 1.72 * plane.x + 0.62 * plane.y));
        float run = 5.0 * plane.x - 3.1 * plane.y + 8.1 * z - 3.0 * t;
        float pulseLight = ridge(cos(run));
        float track = 0.019 + bass * 0.019;
        vec3 cable = enamel(d - track, track, -0.384, run) * (0.32 + 0.59 * signal);
        cable += neon(d - 0.09, 0.005, -0.144) * (0.215 + pulseLight);
        vec2 branch = fold(q, 6.0) - vec2(0.912, 0.0);
        float hub = length(branch);
        float neuron = 0.083 + 0.048 * bass + 0.025 * signal;
        float charge = bell(7.1 * hub);
        float spoke = fold(branch, 3.0).y;
        vec3 node = (pigment(0.064) + vec3(0.31)) * charge * (0.18 + 1.53 * signal);
        node += neon(hub - neuron, 0.008, 0.078) * (0.19 + 0.77 * signal);
        node += neon(spoke, 0.007, 0.136) * charge * (0.45 + treble);
        node += vec3(1.87 * bell(52.0 * hub) * (0.38 + signal));
        // Fibres branch toward the adjacent hubs as a charge reaches the corner.
        float wire = 0.171 + 0.034 * cos(19.0 * plane.x + 6.0 * plane.y - 3.0 * t);
        float branchGate = smoothstep(0.19, 0.36, signal) * (1.0 - smoothstep(0.36, 0.61, hub));
        cable += neon(d - wire, 0.004, -0.403) * branchGate * 0.69;
        cable += neon(d - wire - 0.024, 0.004, 0.022) * branchGate * 0.36;
        float inset = abs(d - 0.032) - 0.009;
        cable += pigment(-0.273) * bell(88.0 * inset) * (0.34 + 0.44 * pulseLight);
        float cortex = length(branch + 0.038 * vec2(cos(run), sin(run)));
        float mesh = 0.5 + 0.5 * sin(104.0 * d + 2.21 * sin(16.0 * v.x));
        cable *= (0.36 + 0.38 * mesh) * smoothstep(0.04, 0.19, hub);
        float wall = abs(hub - neuron) - 0.021;
        float filaments = cos(15.0 * atan(branch.y, branch.x + 0.00001) + 2.0 * t);
        float back = 1.0 - smoothstep(0.0, 0.019, wall);
        cable *= smoothstep(0.87 * neuron, 1.46 * neuron, hub);
        node *= 0.52 * smoothstep(0.57 * neuron, 1.39 * neuron, hub);
        node += pigment(-0.094) * (0.11 + 0.94 * signal) * back * ridge(filaments);
        node += (pigment(0.25) + vec3(0.14)) * bell(245.0 * wall) * (0.18 + signal);
        node += pigment(0.382) * bell(130.0 * (hub - 1.41 * neuron)) * (0.29 + 0.72 * signal);
        node += (pigment(0.039) + vec3(0.56)) * bell(cortex * 46.0) * (1.54 + bass);
        float cover = 1.0 - smoothstep(0.073, 0.136, min(d, hub - 0.047));
        col *= 1.0 - 0.93 * gate * reach * cover;
        col += gate * (1.09 - 0.94 * z) * reach * (cable + node);
        if (z < 0.76) {
            // Keep the same glint on each passing layer when the stack recycles.
            float layerNo = floor(fract((7.0 * z + advance + 0.25) / 13.0) * 13.0);
            vec2 dustGrid = plane * 5.5 + 0.18 * vec2(cos(t + layerNo), sin(2.0 * t - layerNo));
            vec3 tileSeed = vec3(floor(dustGrid), layerNo);
            vec3 flicker = fract(tileSeed * vec3(0.195, 0.287, 0.417) + vec3(0.359, 0.73, 0.26));
            flicker = fract((flicker.xxy + flicker.yzz) * (flicker.zyx + vec3(8.17, 5.9, 12.4)));
            vec2 speck = fract(dustGrid) - vec2(0.18) - 0.64 * flicker.xy;
            float radiusDust = 0.041 * (0.43 + 0.86 * flicker.z);
            float blur = length(fwidth(dustGrid)) * 0.48 + 0.027 * bell(9.0 * (z - 0.13));
            float profile = (length(speck)) / (radiusDust + blur);
            float coverDust = (1.0 - smoothstep(0.43, 1.25, profile)) * radiusDust / (radiusDust + blur);
            float twinkle = smoothstep(0.56, 0.969, flicker.z) * (0.32 + 0.68 * ridge(cos(3.0 * t + 8.0 * flicker.x)));
            col += (pigment(-0.02) + vec3(0.39)) * gate * coverDust * twinkle * (0.65 + treble) * (1.0 - smoothstep(0.46, 0.76, z));
        }
    }
    col += pigment(-0.426) * 0.42 * bell(length(eye) * 9.0);

    float tide = vaporAt(eye * vec2(2.34, 4.01) + vec2(cos(t), sin(t)));
    col = col * (0.31 + 0.65 * tide) + pigment(-0.24) * 0.03 * tide;

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
