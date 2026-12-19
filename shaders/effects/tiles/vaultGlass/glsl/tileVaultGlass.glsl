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
    vec2 q = rot(p, -0.25) * 3.52 + travelAmount() * vec2(0.38, 0.0);
    vec2 id = floor(q);
    vec2 u = fract(q) - vec2(0.5);
    float k = hash21(ivec2(floor(id)));
    float w = px() * 3.5;
    float r = length(u);
    float rim = 0.264 + 0.153 * shape;
    float e = r - rim;
    float iron = min(0.5 - abs(u.x), 0.5 - abs(u.y));
    float grain = fbm(q * 15.0);
    vec3 col = mix(vec3(0.053, 0.053, 0.08), vec3(0.42, 0.29, 0.21), grain * grain);
    col *= 0.57 + 0.43 * smoothstep(0.0, 0.052, iron);
    col += vec3(0.68, 0.51, 0.39) * relief * (bell((e - 0.042) * 93.0) + 0.33 * bell((iron - 0.023) * 123.0)) * (0.5 + u.y - u.x * 0.49);
    float bevel = smoothstep(-0.1, -0.019, e);
    float halo = pulse(dot(q, vec2(0.87, 1.55)) + travelAmount() * (2.82 * sin(2.0 * t - 1.81 * length(id)) + 0.91 * cos(q.x * 0.56 + t)) + bevel * 1.46);
    vec3 dye = mix(vec3(0.25, 0.087, 0.37), vec3(0.79, 0.54, 0.84), halo);
    dye = mix(dye, vec3(0.078, 0.49, 0.58), smoothstep(0.81, 0.97, k));
    dye *= 0.74 + 0.21 * grain + 0.17 * k - 0.62 * bevel;
    float ridge = length(u + vec2(0.034, -0.042)) - rim * 0.71;
    vec2 focus = u + vec2(0.098 - 0.099 * travelAmount() * sin(t - 1.36 * id.x), -0.126 + 0.061 * travelAmount() * cos(2.0 * t + 1.72 * id.y));
    float spot = pulse(2.0 * angleOf(u) + 0.5 + travelAmount() * cos(t));
    dye += vec3(0.97, 0.89, 1.0) * relief * (0.9 * bell(63.0 * ridge) * spot + 0.57 * bell((e + 0.013) * 116.0));
    dye += vec3(0.79, 0.84, 0.98) * relief * bell(length(focus) * 28.0);
    dye *= 0.79 + 0.5 * u.y + 0.15 * halo;
    col *= 1.0 - 0.78 * relief * aa(length(u + vec2(-0.032, 0.049)) - rim, w * 2.7);
    return mix(col, dye, aa(e, w));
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
