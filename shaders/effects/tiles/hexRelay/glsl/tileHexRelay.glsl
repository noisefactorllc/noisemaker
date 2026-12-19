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

vec2 lattice6(vec2 p) {
    vec2 step6 = vec2(1.0, 1.732050808);
    vec2 a = wrap2(p / step6) * step6;
    vec2 b = wrap2(p / step6 - vec2(0.5)) * step6;
    if (dot(a, a) < dot(b, b)) { return a; }
    return b;
}

float plane6(vec2 p) {
    vec2 v = abs(p);
    return max(v.x, dot(v, vec2(0.5, 0.866025404)));
}

vec3 pattern(vec2 p, float t) {
    vec2 v = p * 2.29 + travelAmount() * vec2(0.53, 0.0);
    vec2 q = lattice6(v);
    vec2 center = v - q;
    // Staggered columns lie on half-integers. Snap back to that grid
    // so subtraction error cannot split a cell between different seeds.
    center.x = round(center.x * 2.0) * 0.5;
    float seed = hash21(ivec2(floor(center * 3.0 + vec2(0.5))));
    vec2 h = rot(q, step(0.5, seed) * PI / 3.0 - PI / 6.0);
    float idx = floor(3.0 * angleOf(h) / TAU + 0.5);
    vec2 u = rot(h, -idx * TAU / 3.0) - vec2(0.577350269, 0.0);
    float r = length(u);
    float d = abs(r - 0.288675135);
    float span = 0.077 + 0.077 * shape;
    float path = angleOf(u) * (1.0 - 2.0 * step(0.5, seed));
    float pulseArc = pulse(9.0 * path + 3.0 * t + 1.32 * sin(t - 1.73 * v.y + 1.09 * v.x));
    float sparkle = pulse(18.0 * path - 4.0 * t + 0.79 * sin(2.0 * t + 1.31 * v.x));
    float w = 2.29 * px();
    vec3 surface = mix(vec3(0.051, 0.062, 0.103), vec3(0.072, 0.088, 0.144), seed);
    surface *= 1.0 - relief * 0.68 * bell(39.0 * (d - span));
    surface *= 0.38 + 0.62 * smoothstep(0.05, 0.093, length(q));
    surface += vec3(0.97, 0.57, 0.21) * bell(65.0 * (length(q) - 0.091));
    surface += vec3(0.33, 0.097, 0.25) * bell(48.0 * (d - span - 0.038));
    vec3 ribbon = mix(vec3(0.31, 0.16, 0.89), vec3(0.99, 0.15, 0.45), pulseArc);
    ribbon *= 0.39 + 0.61 * sqrt(max(0.0, 1.0 - d * d / (span * span)));
    ribbon += vec3(0.86, 0.91, 1.0) * relief * bell(117.0 * (d - 0.057)) * (0.24 + 0.47 * sparkle + 0.53 * pulse(t + v.x + 1.7 * v.y));
    return mix(surface, ribbon, aa(d - span, w));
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
