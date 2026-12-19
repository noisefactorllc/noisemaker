#version 300 es
precision highp float;
precision highp int;
const bool nmExtendedColor = false;

// Linear Display P3 to linear sRGB (D65).
vec3 nmP3Linear(vec3 c) {
    return vec3(dot(c.rg, vec2(1.22493995, -0.224940095)),
                dot(c.rg, vec2(-0.042056822, 1.04205693)),
                dot(c, vec3(-0.019637657, -0.078635984, 1.09827363)));
}

// Keep the authored primaries through the optics, then return signed, encoded sRGB.
vec3 nmP3ToWorking(vec3 c) {
    vec3 m = abs(c);
    vec3 decoded = sign(c) * mix(pow((m + vec3(0.055)) / 1.055, vec3(2.4)), m / 12.92, lessThanEqual(m, vec3(0.04045)));
    vec3 rgb = nmP3Linear(decoded);
    m = abs(rgb);
    return sign(rgb) * mix(1.055 * pow(m, vec3(1.0 / 2.4)) - vec3(0.055), m * 12.92, lessThanEqual(m, vec3(0.0031308)));
}


uniform vec2 fullResolution;
uniform vec2 tileOffset;
uniform float time;
uniform float zoom;
uniform float rotation;
uniform float phase;
uniform float shape;
uniform float relief;
uniform float motion;
uniform float hueRotation;
out vec4 fragColor;

const float PI = 3.14159265359;
const float TAU = 6.28318530718;

float px() {
    return 2.0 / (fullResolution.y * zoom);
}

vec2 rot(vec2 p, float a) {
    return cos(a) * p + sin(a) * vec2(-p.y, p.x);
}

float cell(float x) {
    return fract(x + 0.5) - 0.5;
}

float hash21(ivec2 id) {
    uint x = uint(id.x) * 1597334677u + uint(id.y) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return float((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
}

float noise2(vec2 p) {
    ivec2 a = ivec2(floor(p));
    vec2 f = fract(p);
    vec2 u = f * f * (vec2(3.0) - 2.0 * f);
    float b = mix(hash21(a), hash21(a + ivec2(1, 0)), u.x);
    float c = mix(hash21(a + ivec2(0, 1)), hash21(a + ivec2(1)), u.x);
    return mix(b, c, u.y);
}

float fbm(vec2 p) {
    vec2 q = p;
    float value = 0.0;
    float scale = 0.5333333;
    for (int i = 0; i < 4; i++) {
        value += scale * noise2(q);
        q = vec2(q.x * 1.72 - q.y * 1.13, q.x * 1.13 + q.y * 1.72) + vec2(8.4, 4.6);
        scale *= 0.5;
    }
    return value;
}

float seg(vec2 p, vec2 a, vec2 b) {
    vec2 d = b - a;
    return length(p - a - d * clamp(dot(p - a, d) / max(0.0000001, dot(d, d)), 0.0, 1.0));
}

float bell(float x) {
    return 1.0 / (1.0 + x * x);
}

float pulse(float a) {
    return 0.5 + 0.5 * cos(a);
}

float angleOf(vec2 p) {
    return atan(p.y, p.x + 0.0000001);
}

float aa(float dist, float width) {
    float w = max(0.000001, width);
    return 1.0 - smoothstep(-w, w, dist);
}

// A zero motion setting holds the default animation at the selected phase.
float travelAmount() {
    if (motion == 0.0) { return 0.72; }
    return motion;
}

vec3 pattern(vec2 p, float t) {
    vec2 fieldGrid = rot(p, 0.17) * 2.21 + travelAmount() * vec2(0.39, 0.0);
    vec2 block = floor(fieldGrid);
    float n = 1.0 + step(0.38, hash21(ivec2(floor(block))));
    vec2 q = fract(fieldGrid) * n;
    vec2 id = block * 2.0 + floor(q);
    vec2 u = fract(q) - vec2(0.5);
    float seed = hash21(ivec2(floor(id)));
    float key = hash21(ivec2(floor(id + vec2(9.0))));
    float r = length(u);
    float radius = (0.269 + 0.191 * shape + 0.066 * (key - 0.5)) * (1.0 - 0.63 * travelAmount() * pulse(t - 1.2 * block.x - 1.1 * id.y + seed));
    float a = angleOf(u) + TAU * seed + travelAmount() * 2.23 * sin(2.0 * t + key * TAU - 4.57 * length(u) + 0.92 * sin(t + 1.6 * block.x));
    float rows = pulse(92.0 * r - 6.1 * radius);
    float w = px() * 2.21 * n;
    float dirt = 0.5 - max(abs(u.x), abs(u.y));
    float crop = hash21(ivec2(floor((q + block * 2.0) * vec2(1.0, 2.0))));
    vec3 field = mix(vec3(0.28, 0.24, 0.136), vec3(0.96, 0.86, 0.56), crop);
    field *= 0.78 + 0.08 * pulse(u.y * 92.0) + 0.099 * noise2(q * 41.0);
    vec3 green = mix(vec3(0.031, 0.191, 0.087), vec3(0.51, 0.71, 0.21), seed);
    green *= 0.68 + 0.13 * rows + 0.32 * noise2(fieldGrid * 31.0) + 0.21 * fract(a / TAU);
    green = mix(green, field * 0.94, 0.67 * aa(abs(cell(a / TAU - 0.162)) - 0.147 * seed, w * 0.61));
    green = mix(green, field, aa(r - radius * 0.47, w) * smoothstep(0.84, 0.93, key));
    green *= 1.0 - 0.41 * relief * bell((radius - r - 0.023) * 83.0);
    float arm = seg(u, vec2(0.0), rot(vec2(radius, 0.0), angleOf(u) - a));
    green += vec3(0.84, 0.93, 0.68) * relief * bell(arm * 123.0) * 0.63;
    vec3 col = mix(field, green, aa(r - radius, w) * smoothstep(0.13, 0.17, key));
    col = mix(col, vec3(0.74, 0.59, 0.37), aa(dirt - 0.009, w));
    float cloud = fbm(fieldGrid * 0.69 + travelAmount() * vec2(0.41 * sin(t - 1.2 * fieldGrid.y), 0.23 * cos(2.0 * t - 0.72 * fieldGrid.x)));
    return col * (1.0 - 0.41 * relief * smoothstep(0.47, 0.68, cloud));
}

void main() {
    vec2 p = (2.0 * (gl_FragCoord.xy + tileOffset) - fullResolution) / (fullResolution.y * zoom);
    float t = TAU * fract(time + phase);
    if (motion == 0.0) { t = TAU * fract(phase); }
    vec3 color = pattern(rot(p, -rotation * PI / 180.0), t);
    // Rotate chroma around the neutral axis without changing the grays.
    vec3 axis = vec3(0.57735026919);
    float a = TAU * (hueRotation / 360.0);
    vec3 shifted = color * cos(a) + cross(axis, color) * sin(a) + axis * dot(axis, color) * (1.0 - cos(a));
    if (nmExtendedColor) { fragColor = vec4(nmP3ToWorking(shifted), 1.0); return; }
    fragColor = vec4(clamp(shifted, vec3(0.0), vec3(1.0)), 1.0);
}
