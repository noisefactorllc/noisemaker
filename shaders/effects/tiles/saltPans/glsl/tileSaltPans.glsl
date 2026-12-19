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
    vec2 q = rot(p, -0.25) * vec2(1.21, 1.57) + travelAmount() * vec2(0.0, 0.48);
    q += vec2(0.093 * sin(2.83 * q.y + travelAmount() * 0.48 * cos(t)), 0.15 * q.x + 0.049 * travelAmount() * sin(2.01 * q.x + t));
    vec2 id = floor(q);
    vec2 f = fract(q);
    float seed = hash21(ivec2(floor(id)));
    float key = hash21(ivec2(floor(id + vec2(19.0))));
    vec2 bars = vec2(1.0 + floor(seed * 3.0), 1.0 + floor(key * 3.0));
    vec2 v = f * bars;
    vec2 sub = floor(v) + id * 3.0;
    vec2 u = fract(v) - vec2(0.5);
    vec2 d = (vec2(0.5) - abs(u)) / bars;
    float edge = min(d.x, d.y);
    float w = 0.003 + shape * 0.026;
    float brine = hash21(ivec2(floor(sub)));
    float film = fbm(q * 9.7);
    float gloss = pulse(1.8 * q.x + 3.2 * q.y + 0.55 * film + travelAmount() * 3.63 * sin(t - 0.91 * q.y + 0.72 * noise2(1.48 * q + vec2(cos(2.0 * t), sin(2.0 * t)))));
    vec3 salt = mix(vec3(0.19, 0.046, 0.097), vec3(0.97, 0.47, 0.41), smoothstep(0.07, 0.46, brine));
    salt = mix(salt, vec3(0.84, 0.65, 0.23), smoothstep(0.46, 0.551, brine));
    salt = mix(salt, vec3(0.034, 0.53, 0.51), smoothstep(0.58, 0.72, brine));
    float crystal = bell((edge - w - 0.036 - 0.024 * film) * 47.0);
    salt += vec3(0.47, 0.64, 0.58) * crystal * (0.29 + 0.44 * film);
    salt *= 0.62 + 0.31 * film + 0.12 * gloss;
    salt += vec3(0.96, 0.81, 0.65) * relief * 0.43 * pow(gloss, 9.0);
    salt *= 1.0 - relief * 0.8 * bell((edge - w) * 56.0);
    vec3 bank = vec3(0.97, 0.88, 0.72) * (0.76 + 0.25 * noise2(q * 74.0));
    bank *= 0.81 + 0.18 * step(d.x, d.y);
    bank *= 1.0 - relief * 0.53 * bell((edge - w) * 108.0);
    return mix(bank, salt, smoothstep(w, w + px() * 3.0, edge));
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
