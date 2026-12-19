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

float bell(float x) {
    return 1.0 / (1.0 + x * x);
}

float pulse(float a) {
    return 0.5 + 0.5 * cos(a);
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
    vec2 q = p * vec2(2.26, 3.76) + travelAmount() * vec2(0.0, 0.42);
    float x = cell(q.x);
    float w = px() * 2.85;
    float k = floor(abs(x) * 10.0);
    float rise = 0.081 + 0.175 * shape + 0.052 * travelAmount() * sin(t + 0.58 * floor(q.x + 0.5) + 1.17 * sin(2.0 * t - 0.93 * q.x));
    float shift = 0.261 * travelAmount() * sin(t * 2.0 + floor(q.x + 0.5) * 1.32);
    float y = q.y + k * rise + shift;
    float edge = min(0.5 - abs(x), 0.55 * abs(cell(y)));
    float v = fract(y);
    float tier = fract(floor(y) * 0.5) * 2.0;
    float tone = pulse(q.x * 1.8 + travelAmount() * 2.18 * sin(t) + k * 0.58 + q.y * 0.71);
    vec3 tileColor = mix(vec3(0.041, 0.25, 0.259), vec3(0.56, 0.26, 0.103), tier);
    tileColor *= 0.64 + 0.53 * tone + 0.27 * v + 0.16 * noise2(q * 30.0);
    tileColor += vec3(0.73, 0.43, 0.17) * aa(abs(v - 0.77) - 0.076, w);
    float bevel = min(fract(abs(x) * 10.0) * 0.22, abs(cell(y - 0.05)));
    tileColor *= 1.0 - 0.62 * relief * bell((v - 0.653) * 24.0);
    tileColor += relief * vec3(0.89, 0.72, 0.49) * bell((bevel - 0.013) * 157.0) * tone;
    tileColor += vec3(0.71, 0.91, 0.86) * relief * bell((edge - 0.031) * 89.0);
    tileColor *= 1.0 - relief * 0.89 * bell((v - 0.96) * 6.0);
    tileColor *= 0.65 + 0.35 * smoothstep(0.0, 0.39, fract(abs(x) * 10.0));
    return mix(vec3(0.024, 0.039, 0.045), tileColor, smoothstep(0.007, 0.012 + w, edge));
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
