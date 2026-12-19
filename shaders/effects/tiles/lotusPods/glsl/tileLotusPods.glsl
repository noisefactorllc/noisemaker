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

vec2 wrap2(vec2 p) {
    return fract(p + vec2(0.5)) - vec2(0.5);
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

vec4 honey(vec2 q) {
    vec2 v = q * vec2(1.0, 0.57735027);
    vec2 a = wrap2(v) * vec2(1.0, 1.73205081);
    vec2 b = wrap2(v - vec2(0.5)) * vec2(1.0, 1.73205081);
    vec2 u = a;
    if (dot(b, b) < dot(a, a)) {
        u = b;
    }
    return vec4(u, floor((q - u) * vec2(2.0, 1.15470054) + vec2(0.5)));
}
float hexRad(vec2 v) {
    return max(abs(v.x), dot(abs(v), vec2(0.5, 0.8660254)));
}

vec3 pattern(vec2 p, float t) {
    vec2 q = rot(p, 0.18) * 1.54 + travelAmount() * vec2(0.0, 0.26);
    vec4 h = honey(q);
    float seed = hash21(ivec2(floor(h.zw)));
    float bob = travelAmount() * sin(2.0 * t + 4.0 * seed + h.z + 1.48 * sin(t + h.w - h.z));
    vec2 u = rot(h.xy, seed * 5.0 + 0.61 * bob);
    float r = length(u) * (1.0 + 0.038 * cos(7.0 * angleOf(u)) + 0.041 * bob);
    vec4 f = honey(u * (5.41 + 0.15 * bob));
    float bean = hash21(ivec2(floor(f.zw + 4.0 * h.zw)));
    float hole = length(f.xy);
    float cap = 0.096 + 0.184 * shape + 0.054 * bean + 0.025 * travelAmount() * cos(t * 3.0 + bean * 6.0 - 1.66 * bob);
    float spokes = pulse(12.0 * angleOf(u) + 0.18 * noise2(u * 41.0));
    float raised = smoothstep(0.29, 0.446, r);
    vec3 col = mix(vec3(0.75, 0.81, 0.26), vec3(0.14, 0.33, 0.105), raised);
    col *= 0.59 + 0.22 * noise2(q * 58.0) + 0.43 * h.y + 0.20 * seed + 0.082 * spokes;
    vec3 pit = vec3(0.034, 0.067, 0.049) + relief * vec3(0.55, 0.64, 0.15) * bell((hole - 0.375) * 30.0);
    vec3 fruit = mix(vec3(0.20, 0.29, 0.037), vec3(0.68, 0.49, 0.19), bean);
    fruit += relief * vec3(0.94, 0.89, 0.56) * bell(length(f.xy + vec2(-0.042, 0.092)) * 19.0);
    pit = mix(pit, fruit, aa(hole - cap, px() * 7.0));
    pit *= 0.93 + 0.37 * f.y;
    col = mix(col, pit, aa(hole - 0.36, px() * 8.0) * aa(length(u - f.xy * 0.18) - 0.34, 0.006));
    col += relief * vec3(0.55, 0.71, 0.33) * bell((r - 0.368) * 81.0) * (h.y + 0.5);
    col += vec3(0.57, 0.71, 0.11) * relief * bell((r - 0.415) * 88.0) * (0.46 + 0.32 * spokes);
    vec3 water = vec3(0.018, 0.12, 0.13) * (0.61 + noise2(q * 10.0));
    col = mix(col, col * vec3(0.19, 0.86, 1.07), 0.71 * pulse(q.y * 1.89 + q.x + travelAmount() * cos(t)));
    water += vec3(0.14, 0.33, 0.26) * bell((r - 0.476) * 115.0);
    return mix(water, col, aa(r - 0.444, px() * 1.5));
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
