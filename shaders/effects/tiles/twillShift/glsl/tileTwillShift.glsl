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

float bell(float x) {
    return 1.0 / (1.0 + x * x);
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
    vec2 v = rot(p, -0.26) * 12.0;
    float fold = sin(v.x * 0.23 + v.y * 0.15 + t);
    vec2 x = v + travelAmount() * vec2(2.4 * fold + 1.41 * cos(2.0 * t - 0.33 * v.y), 1.37 * sin(t - 0.27 * v.x) + 0.91 * sin(2.0 * t + v.y * 0.29));
    vec2 i = floor(x);
    float course = fract((i.x - i.y) * 0.25);
    float over = step(0.5, course);
    vec2 q = mix(fract(x), fract(x.yx), over) - vec2(0.5);
    float index = mix(i.x, i.y, over);
    float key = step(0.5, fract(index * 0.125));
    float n = hash21(ivec2(floor(i)));
    vec3 yarn = mix(vec3(0.084, 0.164, 0.21), vec3(0.847, 0.65, 0.471), key);
    float u = q.x / (0.33 + 0.181 * shape);
    float core = sqrt(max(0.0, 1.0 - u * u));
    float sheen = bell(5.7 * (u + 0.47 * cos(t + 0.49 * index)));
    float ply = cos(q.x * 27.0 + q.y * TAU * 2.0);
    yarn *= 0.67 + 0.33 * core + relief * (0.13 * ply + 0.21 * n + 0.29 * fold);
    yarn *= 0.85 + 0.15 * smoothstep(0.01, 0.38, abs(course - 0.5) + 0.185 * (q.y + 0.5));
    yarn += vec3(0.26, 0.19, 0.136) * relief * sheen;
    return mix(vec3(0.032, 0.01, 0.027), yarn, aa(abs(u) - 1.0, px() * 25.0));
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
