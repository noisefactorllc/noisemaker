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

vec2 wrap2(vec2 p) {
    return fract(p + vec2(0.5)) - vec2(0.5);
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
    float press = cos(t - 0.93 * p.x + 0.51 * sin(2.0 * t + 1.19 * p.y));
    float a = 0.821 * travelAmount() * press * abs(press);
    float lengthSide = 1.0 / (cos(a) + abs(sin(a)));
    vec2 x = 2.72 * p * lengthSide;
    vec2 id = floor(x + vec2(0.5));
    vec3 col = vec3(0.018, 0.043, 0.066);
    float gap = length(wrap2(x - vec2(0.5)));
    col += vec3(0.073, 0.22, 0.36) * bell(39.0 * (gap - 0.214));
    vec2 socket = wrap2(x - vec2(0.5));
    float link = box2(rot(socket, 0.5 * t + 0.74 * press), vec2(0.117, 0.078));
    col += vec3(0.72, 0.4, 0.16) * aa(link - 0.026, px() * 2.2);
    col *= 0.35 + 0.65 * smoothstep(0.056, 0.09, gap);
    float w = px() * 2.1;
    for (int i = 0; i < 4; i++) {
        vec2 choice = vec2(fract(float(i) * 0.5) * 2.0, floor(float(i) * 0.5));
        vec2 center = id + sign(x - id) * choice;
        float parity = fract(0.5 * (center.x + center.y)) * 2.0;
        vec2 q = rot((x - center) / lengthSide, (2.0 * parity - 1.0) * a);
        float width = 0.039 + 0.069 * shape;
        float edge = box2(q, vec2(0.489 - width)) - width;
        float inner = box2(q, vec2(0.316 - width)) - width;
        float stud = length(abs(q) - vec2(0.421)) - 0.043;
        vec3 face = mix(vec3(0.83, 0.13, 0.036), vec3(0.019, 0.29, 0.38), parity);
        face *= 0.68 + 0.24 * sin(2.0 * q.y + 2.0 * t + dot(center, vec2(0.71, 0.42))) + 0.14 * hash21(ivec2(floor(center)));
        face += vec3(0.98, 0.67, 0.22) * (0.79 * bell(67.0 * inner) + aa(stud, w));
        face *= 1.0 - relief * (0.91 * bell(41.0 * (inner + 0.039)) + 0.78 * bell(53.0 * (edge + 0.017)));
        face += vec3(0.24, 0.26, 0.29) * relief * bell(8.0 * (q.y + q.x - 0.49 * cos(t + parity * PI)));
        face += vec3(0.81, 0.71, 0.45) * relief * bell(91.0 * (edge + 0.048));
        col = mix(col, face, aa(edge, w));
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
