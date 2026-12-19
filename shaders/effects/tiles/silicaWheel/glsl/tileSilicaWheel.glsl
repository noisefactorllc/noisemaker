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
    vec2 q = rot(p, 0.24) * 2.16 + travelAmount() * vec2(0.0, 0.28);
    vec4 h = honey(q);
    float seed = hash21(ivec2(floor(h.zw)));
    float wave = sin(t * 2.0 + h.z * 0.78 + h.w * 1.2 + 1.09 * cos(t - 1.35 * h.w + seed * 4.0));
    vec2 u = rot(h.xy, seed * 2.4 + travelAmount() * (wave * 0.24 + sin(t + seed * 4.0) * 0.46));
    float w = px() * 1.8;
    float r = length(u);
    float a = angleOf(u);
    float spokes = 6.0 + floor(seed * 4.0);
    float rib = a * spokes;
    float lens = 0.056 + shape * 0.164 + 0.033 * travelAmount() * wave;
    float poreRing = floor((r - lens) * 25.0);
    float theta = a * spokes * (3.0 + max(0.0, poreRing)) / TAU;
    vec2 pore = vec2(cell(theta + 0.5 * poreRing), cell((r - lens) * 25.0 - 0.5));
    float hole = aa(length(pore) - 0.314 - 0.117 * travelAmount() * sin(t - 0.96 * poreRing + wave), w * 24.0);
    float spoke = bell(sin(rib) * 13.0);
    float halo = bell((r - 0.46) * 80.0);
    float shore = aa(r - 0.457, w);
    float shell = (0.24 + 0.44 * pulse(rib) + 0.18 * spoke) * (1.0 - 0.73 * hole);
    float seal = 0.18 + 0.28 * pulse(rib) * smoothstep(0.0, lens, r) + 0.5 * bell(95.0 * (r - lens));
    float light = 0.5 + travelAmount() * 0.39 * sin(q.y * 2.2 + q.x - 3.0 * t);
    float inner = r / lens;
    float jewel = 0.52 * bell((inner - 0.57) * 19.0) * pulse(2.0 * rib) + 0.61 * bell(17.0 * inner);
    float star = smoothstep(0.24, 0.33, inner - 0.39 * pow(pulse(rib), 6.0));
    float s = mix((seal + jewel) * star, shell, smoothstep(lens, lens + 0.014, r));
    s += 0.48 * bell((r - 0.424) * 160.0) + halo * (0.59 + 0.45 * pulse(10.0 * rib)) + 0.6 * bell((r - lens) * 155.0);
    vec3 dye = mix(vec3(0.39, 0.72, 0.97), vec3(1.0, 0.69, 0.36), smoothstep(0.16, 1.1, seed + 0.22 * cos(rib)));
    vec3 col = vec3(0.009, 0.047, 0.078) + dye * (0.05 * halo + 0.03 * noise2(q * 41.0));
    dye = mix(dye, vec3(0.74, 0.83, 1.0), 0.37 * pulse(rib + 0.71) * pulse(q.y * 0.53 + q.x));
    col += dye * s * shore * (0.57 + light * 0.73);
    col += relief * vec3(0.74, 0.93, 1.0) * shore * (0.33 * pulse(2.0 * a + travelAmount() * wave * 2.0) * s * s + 0.37 * spoke * halo);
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
