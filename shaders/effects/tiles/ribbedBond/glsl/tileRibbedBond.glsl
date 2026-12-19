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

const float TAU = 6.28318530718;

const float PI = 3.14159265359;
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

float box2(vec2 p, vec2 b) {
    vec2 q = abs(p) - b;
    return length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0);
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
    vec2 q = rot(p, -0.31) * vec2(1.55, 5.75) + travelAmount() * vec2(0.0, 0.88);
    float lane = 0.03 + 0.19 * shape;
    float row = floor(q.y);
    float shift = 0.5 * row + 0.33 * travelAmount() * sin(2.0 * t + PI * row + 0.21 * row + 1.13 * sin(t - 0.66 * row));
    vec2 v = vec2(q.x + shift, q.y);
    vec2 u = fract(v) - vec2(0.5);
    vec2 id = floor(v);
    float seed = hash21(ivec2(floor(id)));
    float height = 0.61 + 0.32 * sin(seed * TAU + row);
    float d = max((abs(u.x) - 0.477) * 3.5, abs(u.y) - 0.493 + lane);
    float w = px() * 4.9;
    vec3 roof = mix(vec3(0.84, 0.28, 0.103), vec3(0.96, 0.62, 0.17), seed * 1.8);
    roof = mix(roof, vec3(0.067, 0.43, 0.49), smoothstep(0.32, 0.44, seed));
    roof = mix(roof, vec3(0.78, 0.78, 0.71), smoothstep(0.69, 0.74, seed));
    float rib = pulse(u.x * TAU * 17.0 + 0.67 * u.y);
    float rim = bell((d + 0.035) * 72.0);
    roof *= 0.61 + relief * (0.31 * rib + 0.18 * height + 0.26 * rim) + 0.13 * noise2(q * 38.0);
    roof += vec3(0.79, 0.93, 1.0) * relief * 0.6 * bell((u.y + lane - 0.42) * 54.0);
    roof *= 1.0 - 0.73 * aa(d + 0.008, w) * bell((abs(u.x) - 0.446) * 144.0);
    roof *= 0.59 + 0.41 * smoothstep(-0.48 + lane, -0.32 + lane, u.y);
    roof += vec3(0.81, 0.85, 0.89) * relief * 0.28 * bell((u.x + 0.42) * 142.0);
    float reflection = pulse(1.58 * q.x + 0.83 * row + travelAmount() * 2.16 * cos(t));
    roof += vec3(0.53, 0.73, 0.77) * relief * pow(reflection, 6.0) * rib * 0.37;
    float footing = box2((u + vec2(-0.012, height * lane)) * vec2(3.5, 1.0), vec2(1.67, 0.49 - lane));
    vec3 dock = vec3(0.118, 0.143, 0.165) * (1.0 - 0.88 * relief * aa(footing, 0.026));
    float shaft = cell((q.x + 0.083 * q.y) * 0.36 + travelAmount() * 0.45 * sin(t * 2.0));
    float penumbra = bell(28.0 * shaft) + 0.43 * bell((abs(shaft) - 0.12) * 67.0);
    return mix(dock, roof, aa(d, w)) * (1.0 - 0.58 * relief * penumbra);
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
