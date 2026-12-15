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

float segment(vec2 v, vec2 a, vec2 b) {
    vec2 axis = b - a;
    float h = clamp(dot(v - a, axis) / max(0.000001, dot(axis, axis)), 0.0, 1.0);
    return length(v - a - h * axis);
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
    for (int j = 0; j < 5; j++) {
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

    float advance = (8.0 * t + 0.79 * sin(3.0 * t)) / TAU;
    vec2 eye = p - vec2(0.21 * cos(2.0 * t), 0.11 * sin(3.0 * t));
    float r = length(eye);
    float a = angleOf(eye);
    float eclipse = 0.117 + 0.025 * cos(3.0 * t) + 0.022 * bass;
    float corona = 0.58 + 0.42 * cos(17.0 * a + 2.0 * t + 1.2 * sin(7.0 * a - t));
    col = pigment(-0.094) * (0.092 + (0.84 + corona) * bell(4.7 * r));
    for (int i = 0; i < 7; i++) {
        float z = (6.0 - float(i) + fract(-advance)) / 7.0;
        float gate = smoothstep(0.0, 0.126, z) * (1.0 - smoothstep(0.78, 1.0, z));
        float side = cos(0.5 * TAU * (7.0 * z + advance));
        float swing = 0.28 * sin(3.0 * t + 6.0 * z);
        float turn = side * (t + 0.14 * mid + 0.24 * z) + 0.23 * swing;
        vec2 q = rot(eye, turn) * exp(3.62 * z - 1.41);
        float ray = angleOf(q);
        float spoke = cell(12.0 * ray / TAU);
        vec2 v = fold(q, 12.0) * vec2(1.0, (2.0 * step(0.0, spoke) - 1.0) * side);
        float extension = 0.047 * cos(4.0 * t - 7.0 * z) + 0.068 * bass;
        vec2 tip = vec2(0.473 - extension, -0.079);
        float vane = segment(v, tip, vec2(0.919, 0.087));
        float breadth = clamp(0.015 + 0.251 * (v.x - tip.x), 0.016, 0.131);
        float d = vane - breadth;
        float hub = length(v - vec2(0.873, 0.073));
        float hoop = length(v) - 0.946;
        float glint = ridge(cos(4.0 * ray - 2.0 * t + 6.0 * z));
        float rake = bell(19.0 * (v.y + 0.059 - 0.36 * (v.x - 0.46)));
        float mask = 1.0 - smoothstep(-0.004, 0.009, d);
        vec3 blade = pigment(-0.124) * mask * (0.36 + 0.53 * glint);
        blade += pigment(0.033) * rake * mask * (0.62 + glint);
        blade += neon(d, 0.007, -0.023) * (0.51 + 0.86 * glint);
        blade += enamel(hoop, 0.034, -0.107, ray * 3.0 + t) * 0.74;
        blade += neon(hub - 0.047, 0.007, -0.389) * (0.32 + 0.83 * glint);
        blade += neon(length(v - tip), 0.015 + 0.011 * treble, 0.053) * (0.37 + 1.62 * glint);
        float slot = max(abs(hoop + 0.142) - 0.044, abs(v.y - 0.037) - 0.022);
        float rakeLight = cos(81.0 * vane) * mask;
        blade *= 0.84 + 0.16 * rakeLight;
        blade += neon(slot, 0.004, -0.406) * (0.31 + 0.69 * glint);
        float sparks = bell(24.0 * (v.x - 0.664)) * bell(26.0 * (abs(v.y) - 0.13));
        blade += (pigment(0.003) + vec3(0.62)) * sparks * glint;
        float cutout = length((v - vec2(0.782, 0.0)) * vec2(4.5, 13.0)) - 0.46;
        float knurl = ridge(cos(218.0 * v.x + 28.0 * v.y));
        blade *= 1.0 - mask * (0.24 + 0.63 * (1.0 - smoothstep(-0.093, 0.018, cutout)));
        blade += mask * pigment(0.062) * (1.89 * bell(32.0 * cutout) + 0.31 * knurl);
        blade += mask * (pigment(-0.09) + vec3(0.53)) * bell(120.0 * v.y) * glint;
        float cover = 1.0 - smoothstep(0.038, 0.096, min(d, abs(hoop)));
        col *= 1.0 - 0.94 * cover * gate;
        col += gate * (1.16 - z) * blade;
        // Keep the same glint on each passing layer when the stack recycles.
        float layerNo = floor(fract((7.0 * z + advance + 0.25) / 8.0) * 8.0);
        vec2 dustGrid = q * 4.7 + 0.18 * vec2(cos(t + layerNo), sin(2.0 * t - layerNo));
        vec3 tileSeed = vec3(floor(dustGrid), layerNo);
        vec3 flicker = fract(tileSeed * vec3(0.195, 0.287, 0.417) + vec3(0.359, 0.73, 0.26));
        flicker = fract((flicker.xxy + flicker.yzz) * (flicker.zyx + vec3(8.17, 5.9, 12.4)));
        vec2 speck = fract(dustGrid) - vec2(0.18) - 0.64 * flicker.xy;
        float radiusDust = 0.038 * (0.43 + 0.86 * flicker.z);
        float blur = length(fwidth(dustGrid)) * 0.48 + 0.027 * bell(9.0 * (z - 0.13));
        float profile = (length(speck * vec2(1.0, 0.57))) / (radiusDust + blur);
        float coverDust = (1.0 - smoothstep(0.43, 1.25, profile)) * radiusDust / (radiusDust + blur);
        float twinkle = smoothstep(0.47, 0.969, flicker.z) * (0.32 + 0.68 * ridge(cos(3.0 * t + 8.0 * flicker.x)));
        col += (pigment(0.014) + vec3(0.39)) * gate * coverDust * twinkle * (0.65 + treble) * (1.0 - smoothstep(0.46, 0.76, z));
    }
    col += pigment(-0.031) * (0.51 + 0.81 * corona) * bell((r - eclipse) * 18.0);
    col *= smoothstep(eclipse - 0.009, eclipse + 0.006, r);
    col += neon(r - eclipse, 0.004 + 0.003 * treble, 0.028) * corona;

    vec2 solar = vec2(cos(a), sin(a));
    float plumes = vaporAt(solar * (3.6 + r * 1.46) + vec2(sin(t), cos(t)));
    float arcs = bell(86.0 * (r - eclipse - 0.108 * plumes));
    col += (pigment(-0.06) + vec3(0.42)) * arcs * plumes * (1.2 + bass);
    col *= 0.59 + plumes;

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
