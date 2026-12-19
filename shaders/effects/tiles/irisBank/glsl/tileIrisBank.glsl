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
    vec2 q = rot(p, 0.13) * 1.84 + travelAmount() * vec2(0.0, 0.16);
    vec4 h = honey(q);
    float w = px() * 1.92;
    float r = length(h.xy);
    float key = hash21(ivec2(floor(h.zw)));
    float wave = sin(0.89 * h.z - 0.68 * h.w + 2.0 * t + 0.84 * sin(t - 1.62 * h.w + key) + 0.34 * sin(3.0 * t + 2.7 * key));
    float opening = 0.078 + shape * 0.17 + travelAmount() * 0.119 * wave;
    float iris = clamp(opening, 0.023, 0.322);
    float a = angleOf(h.xy) + key - iris * 2.1;
    float n = 7.0;
    float da = cell(a * n / TAU) * TAU / n;
    float cut = r * cos(da) - iris;
    float blade = fract((a + acos(clamp(iris / max(iris, r), 0.0, 1.0))) * n / TAU);
    float tilt = pulse(a + blade * 0.97 + 1.61 * travelAmount() * cos(t));
    float scratch = 0.06 * noise2(h.xy * 76.0);
    vec3 leaf = mix(vec3(0.078, 0.103, 0.133), vec3(0.51, 0.58, 0.59), tilt);
    leaf *= 0.55 + 0.37 * blade + scratch - relief * 0.48 * bell(blade * 7.3);
    leaf += relief * vec3(0.93, 0.91, 0.77) * bell((1.0 - blade) * 41.0) * 0.56;
    leaf *= 1.0 - relief * 0.75 * bell((r - 0.41) * 21.0);
    vec2 reflectionPoint = h.xy + vec2(0.088 * wave, 0.069) * travelAmount();
    vec3 glass = vec3(0.017, 0.028, 0.062) + vec3(0.041, 0.39, 0.47) * bell((length(reflectionPoint) - 0.16) * 18.0);
    glass += vec3(0.61, 0.83, 1.0) * bell(24.0 * length(reflectionPoint + vec2(0.046, -0.056)));
    glass += vec3(0.44, 0.18, 0.38) * bell((length(reflectionPoint) - 0.25) * 56.0);
    glass *= 1.0 - relief * 0.91 * bell(cut * 24.0);
    vec3 col = mix(glass, leaf, aa(-cut, w));
    col += vec3(0.78, 0.63, 0.46) * bell(cut * 137.0) * relief;
    vec3 bezel = vec3(0.069, 0.081, 0.091) * (0.62 + 0.38 * pulse(a * 90.0));
    bezel += vec3(0.96, 0.66, 0.29) * (0.24 + 0.81 * relief * pulse(2.0 * a)) * (bell((r - 0.419) * 163.0) + bell((r - 0.477) * 168.0));
    bezel += vec3(0.94, 0.77, 0.54) * relief * aa(abs(cell(a * 28.0 / TAU)) - 0.112, max(0.046, w * 10.0)) * bell((r - 0.445) * 68.0) * 0.45;
    bezel *= 1.0 - smoothstep(0.452, 0.479, hexRad(h.xy)) * 0.78;
    return mix(col, bezel, aa(0.398 - r, w));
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
