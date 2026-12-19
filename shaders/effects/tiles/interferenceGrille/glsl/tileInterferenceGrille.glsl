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
    vec2 x = p * 5.73;
    vec2 a = rot(x, 0.19 * travelAmount() * cos(t));
    a.x += 0.14 * travelAmount() * sin(t) * a.y;
    a.y += 0.11 * travelAmount() * sin(2.0 * t) * a.x;
    vec2 b = rot(x, 0.102 + 0.12 * travelAmount() * sin(t)) + travelAmount() * vec2(1.0, 0.0);
    b.y -= 0.17 * travelAmount() * sin(t + 0.47 * sin(2.0 * t)) * b.x;
    float w = px() * 4.86;
    float radius = 0.336 + 0.146 * shape;
    vec2 u = wrap2(a);
    vec2 v = wrap2(b);
    float front = length(u) - radius;
    float back = box2(v, vec2(radius * 0.91)) - 0.027;
    float castShade = length(wrap2(a + vec2(0.279, -0.247) * relief)) - radius;
    float glow = pulse(p.x * 6.7 + p.y * 4.5 + t);
    vec3 color = mix(vec3(0.83, 0.079, 0.19), vec3(1.0, 0.69, 0.18), glow);
    color = mix(vec3(0.026, 0.51, 0.74) * (0.88 + 0.45 * v.y), color, aa(back, w));
    color *= 1.0 - 0.82 * relief * smoothstep(-0.14, 0.12, castShade);
    vec3 plate = vec3(0.027, 0.054, 0.13) + vec3(0.12, 0.26, 0.39) * glow * glow;
    plate += vec3(0.58, 0.91, 0.97) * relief * bell(25.0 * (front - 0.059)) * (0.69 + u.y - u.x);
    return mix(plate, color, aa(front, w));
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
