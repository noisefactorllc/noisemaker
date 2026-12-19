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

float cell(float x) {
    return fract(x + 0.5) - 0.5;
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
    vec2 q = rot(p, -0.32) * 2.23 + travelAmount() * vec2(0.0, 0.39);
    float slope = q.y + 0.58 * sin(1.42 * q.x + 0.4 * q.y) + 0.29 * cos(q.x * 2.73 - 0.54 * q.y) + 0.25 * fbm(q * 1.8);
    float levels = slope * 3.15;
    float id = floor(levels);
    float v = fract(levels);
    float x = q.x * 1.24 + noise2(vec2(id, 3.3)) * 3.4 + q.y * 0.32;
    float seed = hash21(ivec2(floor(vec2(floor(x), id))));
    float lip = min(min(v, 1.0 - v), 3.0 * abs(cell(x)));
    float boundary = 0.21 + 0.65 * shape + 0.34 * (seed - 0.5) + 0.21 * travelAmount() * cos(0.75 * id + 2.0 * t + 0.68 * sin(t - 0.44 * id + 1.83 * seed));
    float shine = pulse(q.x * 1.53 + q.y * 0.77 + seed + travelAmount() * 2.91 * cos(t + 0.54 * id - 0.87 * q.x));
    vec3 sky = mix(vec3(0.09, 0.38, 0.42), vec3(0.91, 0.87, 0.68), shine);
    sky *= 0.81 + 0.17 * noise2(q * vec2(14.0, 59.0));
    vec3 grass = mix(vec3(0.124, 0.292, 0.081), vec3(0.58, 0.68, 0.25), seed);
    grass *= 0.62 + 0.45 * noise2(q * 49.0) + 0.14 * pulse(x * 81.0);
    sky += vec3(0.79, 0.89, 0.75) * 0.41 * pow(shine, 7.0) * bell((v - boundary + 0.073) * 16.0);
    vec3 col = mix(grass, sky, smoothstep(0.086, 0.147, lip) * aa(v - boundary, 0.063));
    col *= 1.0 - relief * (0.69 * bell(v * 4.7) + 0.31 * bell(11.0 * lip));
    col += vec3(0.93, 0.77, 0.45) * relief * 0.52 * bell((v - 0.94) * 31.0);
    col += vec3(0.67, 0.92, 0.89) * relief * 0.34 * bell((v - 0.173) * 31.0) * shine;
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
