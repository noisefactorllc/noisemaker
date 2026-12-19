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

float noise2(vec2 p) {
    ivec2 a = ivec2(floor(p));
    vec2 f = fract(p);
    vec2 u = f * f * (vec2(3.0) - 2.0 * f);
    float b = mix(hash21(a), hash21(a + ivec2(1, 0)), u.x);
    float c = mix(hash21(a + ivec2(0, 1)), hash21(a + ivec2(1)), u.x);
    return mix(b, c, u.y);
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
    float s = 0.31 + 0.405 * shape + 0.083 * travelAmount() * sin(t - 0.54 * p.x + 0.61 * sin(2.0 * t + 0.71 * p.y));
    vec2 v = 3.24 * p + travelAmount() * vec2(0.27, 0.0);
    vec2 uv = vec2(v.x + v.y * s, v.y - v.x * s) / (1.0 + s * s);
    vec2 q = wrap2(uv);
    vec2 large = vec2(q.x - s * q.y, q.x * s + q.y);
    vec2 b = wrap2(uv - vec2(0.5));
    vec2 small = vec2(b.x - s * b.y, b.x * s + b.y);
    float a = box2(large, vec2(0.5));
    if (a > 0.0) {
        for (int i = 0; i < 4; i++) {
            vec2 u = q - vec2(cos(float(i) * PI * 0.5), sin(float(i) * PI * 0.5));
            vec2 alt = vec2(u.x - s * u.y, u.y + s * u.x);
            float test = box2(alt, vec2(0.5));
            if (test < a) { a = test; large = alt; }
        }
    }
    float d = box2(small, vec2(0.5 * s));
    vec2 local = large;
    float side = 1.0;
    vec3 dye = vec3(0.09, 0.48, 0.4);
    if (d < a) {
        local = small / s;
        side = s;
        dye = vec3(0.94, 0.29, 0.07);
    }
    float rim = min(a, d);
    float w = px() * 3.24;
    float localWidth = w / side;
    float resolved = 1.0 - smoothstep(0.009, 0.054, localWidth);
    float fall = pulse(3.0 * t + dot(v - local * side, vec2(1.17, 1.93)));
    float u = 0.205 + 0.098 * travelAmount() * fall;
    float disc = length(local) - u;
    float ray = angleOf(local);
    float bead = abs(length(local) - 0.385) - 0.031 * cos(12.0 * ray + t);
    vec3 col = dye * (0.84 + 0.13 * sin(7.4 * local.y + t)) + vec3(0.12, 0.114, 0.105) * mix(0.5, noise2(v * 59.0), resolved);
    col *= 1.0 - relief * 0.62 * bell(35.0 * (rim + 0.031)) - 0.38 * aa(disc, localWidth) + 0.27 * bell(29.0 * (disc + 0.043));
    col += vec3(1.0, 0.86, 0.56) * (0.77 * bell(disc / max(0.01351, localWidth)) * min(1.0, 0.01351 / localWidth) + 0.69 * resolved * bell(93.0 * bead) + 0.43 * bell(76.0 * (rim + 0.052)));
    return mix(vec3(0.067, 0.039, 0.027), col, aa(rim + 0.013, w));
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
