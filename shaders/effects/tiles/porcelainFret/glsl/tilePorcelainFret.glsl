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
    vec2 g = p * 1.273;
    float w = px() * 1.273;
    float row = floor(g.y + 0.5);
    float odd = 2.0 * fract(row * 0.5);
    float k = 2.0 * t + PI * row + 0.86 * sin(t - 1.62 * row);
    float x = g.x + 0.239 * travelAmount() * sin(k) + 0.5 * odd;
    vec2 q = vec2(cell(x), cell(g.y) * (1.0 - 2.0 * odd));
    float elbow = 0.129 + 0.059 * travelAmount() * sin(k + 1.27 + 2.23 * floor(x + 0.5));
    float gauge = 0.031 + 0.034 * shape;
    vec2 v = vec2(abs(q.x), q.y);
    vec2 a = vec2(0.089, 0.343);
    vec2 b = vec2(0.089, -elbow);
    vec2 c = vec2(0.247, -elbow);
    vec2 d = vec2(0.247, elbow);
    vec2 e = vec2(0.406, elbow);
    vec2 f = vec2(0.406, -0.343);
    float da = min(seg(v, vec2(0.511, a.y), a), seg(v, a, b));
    float db = min(seg(v, b, c), seg(v, c, d));
    float dc = min(seg(v, d, e), seg(v, e, f));
    float dd = seg(v, f, vec2(0.0, f.y));
    float dist = min(min(da, db), min(dc, dd));
    float rail = abs(abs(q.y) - 0.461);
    float edge = min(dist - gauge, rail - 0.016);
    vec3 glaze = vec3(0.95, 0.941, 0.847);
    vec3 cobalt = vec3(0.031, 0.167, 0.347);
    vec3 blue = vec3(0.076, 0.496, 0.617);
    float wash = noise2(vec2(x, g.y) * 8.63);
    vec3 enamel = mix(cobalt, blue, 0.489 * wash + 0.42 * pulse(k + 5.07 * x));
    vec3 col = mix(glaze, enamel, aa(edge, w));
    col = mix(col, vec3(0.836, 0.561, 0.269), aa(dist - gauge * 0.271, w));
    col *= 1.0 - 0.63 * relief * bell(99.7 * (edge - 0.007));
    col += glaze * relief * (0.394 * bell(137.4 * (edge + 0.012)) + 0.213 * bell(11.3 * sin(2.72 * g.x + 1.89 * g.y - t)));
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
