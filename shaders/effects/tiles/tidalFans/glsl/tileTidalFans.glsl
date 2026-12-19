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

float cell(float x) {
    return fract(x + 0.5) - 0.5;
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
    vec2 g = p * 1.021;
    float w = px() * 1.021;
    float pitch = 0.303 + shape * 0.147;
    float y = g.y + 0.092 * travelAmount() * sin(TAU * g.x + 2.0 * t);
    float row = floor((y - 0.588) / pitch) + 1.0;
    vec3 ink = vec3(0.024, 0.099, 0.197);
    vec3 cream = vec3(0.968, 0.882, 0.68);
    vec3 col = ink;
    for (int i = 0; i < 3; i++) {
        float j = row + 2.0 - float(i);
        float k = floor(g.x - 0.5 * j + 0.5);
        float rhythm = 2.0 * t + j * PI * 0.5 + k * PI + 0.96 * sin(t - 2.12 * j + 1.67 * k);
        vec2 q = vec2(cell(g.x - 0.5 * j), y - j * pitch);
        float r = length(q * vec2(1.0, 0.857));
        float d = r - 0.497;
        float ripple = cell(r * 11.0 - 0.394 * travelAmount() * sin(rhythm - r * 12.0)) / 11.0;
        vec3 wave = mix(ink, vec3(0.089, 0.486, 0.532), pulse(j * PI + 7.6 * r));
        wave = mix(wave, cream, aa(abs(ripple) - 0.012, w));
        wave = mix(wave, vec3(0.991, 0.497, 0.137), aa(abs(d + 0.068) - 0.014, w));
        float fluting = abs(r * sin(8.0 * angleOf(q) + 1.41 * travelAmount() * sin(rhythm)));
        wave += cream * 0.441 * aa(fluting - 0.039, w * 6.31) * aa(r - 0.387, w);
        wave = mix(wave, ink, aa(d + 0.409, w));
        wave = mix(wave, cream, aa(r - 0.037 - 0.012 * travelAmount() * sin(rhythm), w));
        wave = mix(wave, cream, aa(abs(d) - 0.022, w));
        wave *= 1.0 - relief * 0.47 * bell(65.0 * (ripple + 0.021));
        wave += relief * cream * 0.48 * bell(56.0 * (d + 0.014)) * pulse(9.0 * q.x + rhythm);
        col *= 1.0 - relief * 0.77 * bell(29.0 * d);
        col = mix(col, wave, aa(d, w));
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
