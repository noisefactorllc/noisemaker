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
    vec2 q = rot(p, 0.52) * 2.68 + travelAmount() * vec2(0.0, 0.33);
    vec2 u = fract(q) - vec2(0.5);
    vec2 edge = vec2(0.5) - abs(u);
    float lane = 0.041 + shape * 0.119;
    float d = min(edge.x, edge.y) - lane;
    vec2 lot = q * vec2(3.0, 3.0);
    vec2 cellId = floor(lot);
    vec2 f = fract(lot) - vec2(0.5);
    float seed = hash21(ivec2(floor(cellId)));
    float b = box2(f, vec2(0.37, 0.407));
    float shine = pulse(q.y * 1.08 + q.x * 2.16 + seed * 4.3 + travelAmount() * 2.64 * sin(t + 0.77 * q.x + 0.41 * q.y));
    vec3 roof = mix(vec3(0.029, 0.054, 0.128), vec3(0.23, 0.50, 0.72), seed * shine);
    roof += vec3(0.68, 0.51, 0.36) * bell((b + 0.047) * 25.0) * shine * relief;
    roof *= 0.31 + 0.69 * aa(b, px() * 9.0);
    vec3 col = mix(vec3(0.026, 0.028, 0.065), roof, smoothstep(0.0, 0.025, d));
    col += vec3(1.0, 0.42, 0.084) * bell(d * 62.0) * (0.31 + 0.43 * noise2(q * 47.0));
    for (int i = 0; i < 2; i++) {
        vec2 v = mix(q, q.yx, float(i));
        float rail = cell(v.y);
        float key = hash21(ivec2(floor(vec2(floor(v.y + 0.5), float(i)))));
        float shift = v.x * 0.41 + key + travelAmount() * (0.72 * sin(t + key * TAU - 1.21 * q.y) + 0.14 * sin(t * 3.0 + key));
        vec3 signalLight = mix(vec3(0.94, 0.34, 0.088), vec3(0.047, 0.69, 1.0), float(i));
        float tail = aa(abs(cell(shift)) - 0.138, 0.012);
        float pulseBar = bell(rail * 69.0) * tail * (0.65 + 0.39 * pulse(shift * TAU * 12.0));
        col += signalLight * (1.71 * pulseBar + 0.48 * bell(rail * 23.0) * tail + 0.28 * bell(rail * 103.0));
        col += vec3(0.82, 0.92, 0.93) * bell((abs(cell(shift)) - 0.129) * 164.0) * bell(rail * 42.0) * 0.73;
        col += signalLight * relief * 0.31 * bell((abs(rail) - lane - 0.085) * 16.0) * tail;
    }
    return col;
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
