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
    vec2 x = 5.37 * p + travelAmount() * vec2(0.42 * sin(2.0 * t - 4.13 * p.y), 1.41 + 0.74 * sin(t + 2.55 * p.x));
    vec2 n = floor(x * 0.723606798);
    vec2 lo = n + 0.618033989 * floor(0.618033989 * n);
    vec2 next = n + vec2(1.0);
    vec2 hi = next + 0.618033989 * floor(0.618033989 * next);
    if (hi.x <= x.x) { n.x += 1.0; }
    if (hi.y <= x.y) { n.y += 1.0; }
    next = n + vec2(1.0);
    lo = n + 0.618033989 * floor(0.618033989 * n);
    hi = next + 0.618033989 * floor(0.618033989 * next);
    vec2 span = hi - lo;
    vec2 q = (x - lo) / span - vec2(0.5);
    float id = hash21(ivec2(floor(n)));
    float lift = pulse(t * 2.0 + n.x * 1.94 + n.y * 0.63 + 0.94 * cos(t - 1.618 * n.x));
    vec2 center = q * span;
    center.y += 0.139 * travelAmount() * (lift - 0.5);
    vec2 extent = span * 0.5 - vec2(0.079 + 0.066 * shape);
    float d = box2(center, extent);
    float rim = box2(center, extent - vec2(0.095));
    vec3 dye = mix(vec3(0.48, 0.13, 0.25), vec3(1.0, 0.61, 0.12), id);
    if (span.x > 1.3) { dye = mix(vec3(0.05, 0.09, 0.27), vec3(0.05, 0.7, 0.71), id); }
    float reed = q.x + 0.21 * q.y + 0.12 * travelAmount() * lift;
    if (span.y > 1.3) { reed = q.y + 0.21 * q.x - 0.12 * travelAmount() * lift; }
    vec3 pane = dye * (0.63 + 0.12 * cos(reed * 39.0) + 0.5 * lift);
    pane += vec3(1.0, 0.97, 0.8) * relief * (0.41 * bell(43.0 * rim) + 0.32 * bell(15.0 * (reed - 0.28 + 0.53 * lift)));
    pane += vec3(0.36, 0.31, 0.24) * bell(32.0 * (abs(rim) - 0.12)) * lift;
    pane *= 1.0 - relief * 0.72 * aa(rim, px() * 6.1) * smoothstep(0.09, 0.53, abs(q.y));
    return mix(vec3(0.052, 0.034, 0.067), pane, aa(d, px() * 4.0));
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
