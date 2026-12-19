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
    vec2 dome = p + travelAmount() * vec2(0.0, 0.184);
    float curvature = dot(dome, dome);
    vec2 q = p * (3.61 + 0.93 * curvature / (1.0 + 0.114 * curvature)) + travelAmount() * vec2(0.0, 0.65) + p * (0.14 * travelAmount() * sin(t * 2.0 - 4.31 * length(dome)));
    vec4 h = honey(q);
    float d = hexRad(h.xy);
    float r = length(h.xy);
    float seed = hash21(ivec2(floor(h.zw)));
    vec2 eye = p + travelAmount() * vec2(0.89 * cos(t - 1.19 * p.y), 0.54 * sin(2.0 * t - 3.13 * length(dome)));
    float tint = pulse(length(eye) * 2.37 + seed * 0.81);
    vec2 glint = eye * 0.18 + h.xy;
    float sheen = bell(16.0 * (glint.x - 0.36 * glint.y)) * bell(4.9 * glint.y);
    float rim = 0.487 - 0.11 * shape;
    vec3 iris = mix(vec3(0.07, 0.15, 0.36), vec3(0.91, 0.26, 0.048), tint);
    iris *= 0.29 + 0.59 * smoothstep(0.09, rim, r) + 0.25 * seed;
    iris += vec3(0.35, 0.11, 0.04) * bell((r - rim * 0.74) * 32.0);
    iris += relief * (vec3(0.88, 1.1, 1.28) * sheen + vec3(0.48, 0.74, 0.67) * bell(length(glint - vec2(0.22, -0.1)) * 16.0));
    iris += relief * vec3(0.92, 0.61, 0.21) * bell((d - rim + 0.022) * 72.0) * (0.51 + h.y);
    float point = length(glint + vec2(0.073, -0.153));
    iris += vec3(0.81, 0.93, 0.97) * relief * bell(26.0 * point);
    iris *= 0.62 + 0.51 * smoothstep(-rim, rim, h.y);
    return mix(vec3(0.033, 0.022, 0.041) + vec3(0.28, 0.36, 0.48) * relief * bell((d - rim - 0.029) * 100.0), iris, aa(d - rim, px() * (3.41 + 0.99 * min(curvature, 8.0))));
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
