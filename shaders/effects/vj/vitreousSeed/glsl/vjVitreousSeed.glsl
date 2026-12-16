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

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    // The bloom keeps unfolding from the embryo. Each whorl turns as it opens.
    vec2 eye = vec2(0.17 * sin(2.0 * t), 0.098 * sin(3.0 * t + 0.7));
    vec2 lens = rot(p - eye, 0.36 * sin(t));
    lens = vec2(lens.x, lens.y * (1.05 + 0.13 * cos(2.0 * t)));
    float r = length(lens);
    float iris = angleOf(lens);
    float bud = 0.081 + 0.015 * sin(4.0 * t) + 0.021 * bass;
    col = pigment(-0.25) * (0.18 + 0.33 * ridge(cos(16.0 * iris - 6.0 * r + 4.0 * t))) * bell(1.7 * r);
    float advance = (9.0 * t + 0.79 * sin(3.0 * t)) / TAU;
    for (int i = 0; i < 8; i++) {
        float z = (7.0 - float(i) + fract(-advance)) / 8.0;
        float gate = smoothstep(0.0, 0.13, z) * (1.0 - smoothstep(0.83, 1.0, z));
        float opening = pulse(8.0 * z + 3.0 * t);
        float curl = 2.5 * z - t + 0.27 * sin(3.0 * t + 6.0 * z) + 0.31 * mid;
        vec2 u = rot(lens, curl) * exp(3.81 * z - 1.28);
        float twist = (0.56 * opening - 0.26 + 0.29 * mid) * length(u);
        vec2 q = fold(rot(u, twist), 9.0);
        float x = (q.x - 0.83) * 2.24;
        float span = (0.224 + 0.064 * opening + 0.06 * bass) * max(0.33, 1.0 - 0.35 * x);
        float y = q.y / span;
        float b = x * x + y * y;
        float mask = 1.0 - smoothstep(0.93, 1.07, b);
        float dome = sqrt(max(0.0, 1.0 - b));
        float flash = bell(12.0 * (dome - 0.38 + 0.25 * x + 0.17 * cos(3.0 * t - 10.0 * z)));
        float veins = ridge(cos(21.0 * x - 11.0 * y + 2.4 * sin(4.0 * x + 2.0 * t)));
        float light = ridge(cos(4.0 * x + 2.7 * y + 10.0 * z - 3.0 * t));
        float tint = 0.17 + 0.19 * cos(6.0 * z + t) - 0.17 * dome;
        vec3 glass = pigment(tint) * (0.14 + 0.53 * dome + 0.48 * veins * dome + 0.72 * light);
        glass += pigment(-0.34 + 0.075 * x) * (0.15 + 1.26 * flash + 0.37 * veins);
        glass += vec3(1.36 * flash * light) + vec3(0.35 * flash * flash);
        glass += neon(y, 0.029, 0.22) * (0.39 + 0.65 * light);
        glass += neon(b - 0.54, 0.017 + 0.025 * treble, -0.28) * (0.34 + light);
        // A second specular image appears under the glass as the petal tilts.
        float inner = dome + 0.37 * x - 0.18 * y - 0.63 + 0.18 * sin(2.0 * t + 7.0 * z);
        vec3 split = vec3(inner) + vec3(-0.036, 0.0, 0.054) * dome;
        glass += exp(-abs(split) * 26.0) * 0.67 * (0.49 + light);
        float pearl = length(vec2(x - 0.57, y));
        glass += neon(pearl - 0.137, 0.023, 0.204) * (0.31 + light);
        glass += pigment(0.17) * 1.84 * bell(15.0 * pearl);
        col *= 1.0 - gate * (1.0 - smoothstep(0.97, 1.43, b));
        // Raised septa and enclosed pollen follow the local coordinates of each petal.
        float septum = abs(y) - 0.54 + 0.22 * cos(3.21 * x - t);
        float cavity = length(vec2(7.0 * (x + 0.13), 2.42 * septum));
        float silk = cos(46.0 * y - 6.7 * x + 4.1 * sin(9.0 * x - t));
        glass *= (0.35 + 0.14 * silk + 0.14 * flash) * (1.0 - 0.88 * bell(9.0 * septum));
        float rib = abs(septum + 0.12) - 0.063;
        glass *= smoothstep(0.41, 0.99, cavity) * (0.13 + 0.87 * smoothstep(-0.037, 0.024, rib));
        glass += pigment(0.31) * bell(57.0 * rib) * (0.19 + 1.5 * light);
        glass += pigment(-0.056) * (1.46 * bell(16.0 * (cavity - 0.75)) + 0.36 * bell(67.0 * (septum - 0.128)));
        glass += (pigment(-0.11) + vec3(0.62)) * (1.4 + treble) * bell(6.0 * cavity);
        col += gate * (mask * glass + 0.28 * neon(b - 1.0, 0.033, tint + 0.12));
        // Keep the same glint on each passing layer when the stack recycles.
        float layerNo = floor(fract((8.0 * z + advance + 0.25) / 9.0) * 9.0);
        vec2 dustGrid = u * 4.6 + 0.18 * vec2(cos(t + layerNo), sin(2.0 * t - layerNo));
        vec3 tileSeed = vec3(floor(dustGrid), layerNo);
        vec3 flicker = fract(tileSeed * vec3(0.195, 0.287, 0.417) + vec3(0.359, 0.73, 0.26));
        flicker = fract((flicker.xxy + flicker.yzz) * (flicker.zyx + vec3(8.17, 5.9, 12.4)));
        vec2 speck = fract(dustGrid) - vec2(0.18) - 0.64 * flicker.xy;
        float radiusDust = 0.037 * (0.43 + 0.86 * flicker.z);
        float blur = length(fwidth(dustGrid)) * 0.48 + 0.027 * bell(9.0 * (z - 0.13));
        float profile = (abs(speck.x) + abs(speck.y)) / (radiusDust + blur);
        float coverDust = (1.0 - smoothstep(0.43, 1.25, profile)) * radiusDust / (radiusDust + blur);
        float twinkle = smoothstep(0.45, 0.969, flicker.z) * (0.32 + 0.68 * ridge(cos(3.0 * t + 8.0 * flicker.x)));
        col += (pigment(0.216) + vec3(0.39)) * gate * coverDust * twinkle * (0.65 + treble) * (1.0 - smoothstep(0.46, 0.76, z));
    }
    float seed = r / bud;
    col *= smoothstep(0.95, 1.12, seed);
    col += enamel(r - bud, 0.013, 0.24, 5.0 * iris - 3.0 * t);
    col += (pigment(0.19) + vec3(0.32)) * 1.78 * bell(2.2 * seed);
    col += vec3(2.0 * bell(length(lens - vec2(-0.018, 0.023)) * 93.0));

    vec2 fleck = lens * 38.0 + vec2(2.0 * sin(t), 2.0 * cos(t));
    float silkDust = seedAt(floor(fleck));
    col += (pigment(0.165) + vec3(0.41)) * silkDust * silkDust * bell(11.0 * length(fract(fleck) - vec2(0.5))) * (0.23 + treble);

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
