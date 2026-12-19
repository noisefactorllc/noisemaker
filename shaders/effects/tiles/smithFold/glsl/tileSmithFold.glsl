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
    vec2 v = rot(p, 0.785398163 + travelAmount() * 0.087) * 3.13 + vec2(0.48 * travelAmount(), 0.0);
    v.y += 0.21 * travelAmount() * sin(t) * v.x;
    v.x -= 0.14 * travelAmount() * sin(2.0 * t) * v.y;
    vec2 n = floor(v);
    vec2 q = fract(v) - vec2(0.5);
    float key = floor(4.0 * hash21(ivec2(floor(n))));
    vec2 s = rot(q, key * TAU * 0.25);
    float side = s.x + s.y;
    float g = smoothstep(-px() * 3.4, px() * 3.4, side);
    float f = pulse(2.0 * t + v.x - 0.88 * v.y);
    float slice = 0.073 + 0.27 * shape + 0.142 * travelAmount() * f;
    float stripe = abs(cell((s.y + s.x) * 3.0 - 2.0 * t / TAU));
    vec3 light = mix(vec3(1.0, 0.81, 0.52), vec3(1.0, 0.43, 0.16), travelAmount() * f);
    vec3 ink = mix(vec3(0.024, 0.039, 0.157), vec3(0.089, 0.26, 0.49), pulse(0.92 * n.y + t));
    vec3 col = mix(light, ink, g);
    float height = abs(side);
    float slope = smoothstep(-slice - 0.042, 0.0, side) * (1.0 - g);
    col *= 1.0 - relief * 0.91 * slope;
    col += vec3(0.36, 0.61, 0.68) * g * aa(stripe - 0.047, px() * 5.1) * travelAmount();
    col = mix(col, vec3(0.85, 0.084, 0.077), aa(abs(height - 0.124) - 0.034 * shape, px() * 3.2));
    col *= 0.77 + 0.19 * smoothstep(0.0, 0.71, height) + 0.17 * f;
    col += vec3(0.51, 0.31, 0.25) * relief * bell(61.0 * (side + 0.029));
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
