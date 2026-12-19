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

// A zero motion setting holds the default animation at the selected phase.
float travelAmount() {
    if (motion == 0.0) { return 0.72; }
    return motion;
}

vec3 pattern(vec2 p, float t) {
    vec2 q = rot(p, -0.38) * 2.7 + travelAmount() * vec2(0.0, 0.48);
    float fold = q.y + 0.31 * fbm(q * 1.6) + 0.46 * sin(q.x + 0.32 * q.y + travelAmount() * sin(t - 1.48 * q.x + 0.68 * q.y + 0.74 * sin(1.81 * q.y - 2.0 * t))) + 0.091 * sin(5.4 * q.x + 1.8 * q.y);
    float level = fold * (3.8 - 2.6 * shape);
    float k = floor(level);
    float v = fract(level);
    float chip = noise2(vec2(q.x * 2.0, k));
    float flake = pulse(q.x * 6.3 + fold * 2.1 + chip * 5.7);
    float flash = travelAmount() * (1.83 * sin(t * 2.0 - 0.77 * k + chip * 1.9 + q.x * 0.6) + 0.86 * cos(t + q.y * 0.74)) + 0.45 * q.y;
    float tint = 4.9 * chip + 0.42 * v + 0.44 * q.x + flash + 0.26 * noise2(q * 15.0);
    vec3 col = vec3(0.60, 0.64, 0.67) + vec3(0.29, 0.22, 0.19) * cos(vec3(0.2, 2.8, 4.04) + vec3(tint));
    float jade = smoothstep(0.21, 0.62, noise2(q * 0.75));
    col *= mix(vec3(0.16, 0.28, 0.43), vec3(1.0, 0.99, 1.0), jade);
    col *= 0.74 + 0.21 * v + 0.12 * flake + 0.071 * pulse(25.0 * level + 1.1 * flake) - relief * 0.78 * bell(v * 9.0);
    col += relief * vec3(0.99, 0.94, 0.75) * (0.52 * bell(20.0 * (1.0 - v)) + 0.34 * bell((sin(tint + v) - 0.81) * 6.0));
    col += vec3(0.72, 0.95, 0.91) * relief * flake * bell((v - 0.82) * 38.0) * 0.28;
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
