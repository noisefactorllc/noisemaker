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
    vec2 q = rot(p, -0.21) * vec2(5.8, 3.5);
    q += vec2(0.18 * sin(q.y * 1.8 + 0.84 * travelAmount() * sin(t)) + 0.28 * travelAmount() * cos(1.26 * q.y - t), 0.17 * travelAmount() * sin(2.0 * t - 0.68 * q.x));
    float w = 4.8 * px();
    vec3 col = vec3(0.026, 0.021, 0.08);
    for (int i = 0; i < 2; i++) {
        float row = floor(q.y) + float(i);
        float c = q.x + 0.5 * row;
        vec2 id = vec2(floor(c), row);
        float seed = hash21(ivec2(floor(id)));
        float flutter = sin(1.55 * id.x + 0.61 * row + 3.0 * t + seed);
        vec2 u = vec2(fract(c) - 0.5, q.y - row);
        float edge = 0.43 + 0.11 * seed + 0.12 * travelAmount() * flutter;
        float notch = shape * 0.27 * bell(12.0 * u.x) + 0.053 * pulse(49.0 * u.x + seed);
        float d = max(abs(u.x) - 0.48 + 0.043 * (u.y + edge), notch + 0.79 * u.x * u.x - edge - u.y);
        float ribs = pulse(67.0 * u.x + 4.3 * u.x * u.y + 0.25 * sin(13.0 * u.y));
        float shine = 0.52 + 0.33 * sin(1.21 * id.x - 0.74 * row + seed * 1.8 + 2.3 * u.x + travelAmount() * 2.6 * sin(t * 2.0 + row * 0.49));
        float band = pulse(1.26 * q.x + 0.56 * q.y - 0.67 * travelAmount() * cos(2.0 * t));
        vec3 dye = mix(vec3(0.161, 0.04, 0.244), vec3(0.038, 0.34, 0.89), shine);
        dye = mix(dye, vec3(0.07, 0.89, 0.94), smoothstep(0.55, 0.91, shine) * band);
        dye *= (0.60 + 0.37 * ribs + 0.17 * seed + 0.09 * noise2(q * 43.0)) * (1.0 - 0.72 * relief * smoothstep(0.19, 0.92, u.y));
        dye += vec3(0.6, 0.98, 1.0) * relief * (0.39 * bell((shine - 0.84) * 21.0) * ribs + 0.19 * bell((d + 0.027) * 53.0));
        dye += vec3(0.47, 0.46, 0.96) * relief * 0.22 * bell((d + 0.085) * 43.0) * band;
        col *= 1.0 - relief * 0.95 * bell(d * 7.2);
        dye = mix(dye, vec3(0.026, 0.021, 0.08), smoothstep(0.77, 0.996, u.y));
        col = mix(col, dye, aa(d, w));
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
