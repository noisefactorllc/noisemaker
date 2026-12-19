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
    vec2 q = rot(p, 0.25) * vec2(3.37, 4.76) + travelAmount() * vec2(0.0, 0.32);
    q += 0.136 * vec2(noise2(q * 1.7), noise2(q * 1.5 + vec2(9.0)));
    vec4 h = honey(q);
    float k = hash21(ivec2(floor(h.zw)));
    float d = 0.5 - hexRad(h.xy);
    float grit = fbm(q * 12.0);
    float tide = 0.45 * sin(0.92 * q.y + 0.3 * q.x + travelAmount() * 2.74 * cos(t - 0.73 * q.x + 0.43 * sin(2.0 * t + 1.59 * q.y))) + 0.22 * travelAmount() * cos(q.x + 3.0 * t);
    float height = 0.84 * k + 0.33 * grit + min(d * 3.7, 0.16) - 0.31 - shape + tide;
    vec3 stone = mix(vec3(0.064, 0.088, 0.126), vec3(0.59, 0.46, 0.35), 0.48 * k + grit * 0.47);
    stone *= 0.29 + 0.79 * smoothstep(0.005, 0.113, d) + 0.15 * noise2(q * 41.0);
    stone += relief * vec3(0.81, 0.86, 0.89) * bell((d - 0.053) * 43.0) * max(0.0, h.y - h.x + 0.08);
    float face = 0.5 - hexRad(h.xy + vec2(0.0, 0.047 + 0.049 * k));
    stone *= 1.0 - 0.68 * relief * aa(face, 0.022);
    float wet = bell((height - 0.086) * 8.0);
    stone += vec3(0.42, 0.67, 0.75) * relief * wet * (0.24 + 0.58 * bell((grit - 0.71) * 14.0));
    vec3 water = mix(vec3(0.008, 0.095, 0.132), vec3(0.09, 0.46, 0.49), smoothstep(-0.71, 0.02, height));
    float foam = noise2(q * 7.0 + travelAmount() * vec2(cos(3.0 * t), sin(3.0 * t)));
    water *= 1.0 - 0.52 * relief * bell((d - 0.033) * 29.0);
    water += vec3(0.84, 0.89, 0.83) * bell((height + 0.083) * 11.0) * foam;
    return mix(water, stone * (0.73 + 0.28 * smoothstep(0.0, 0.21, height)), smoothstep(-0.041, 0.033, height));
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
