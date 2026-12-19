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
    vec2 g = vec2(1.327, 0.853) * p;
    float w = px() * 1.327;
    float fold = cos(PI * g.x + 2.0 * t + 0.341 * travelAmount() * sin(PI * g.y + t + 0.9 * cos(2.0 * t - 1.79 * g.x)));
    float x = g.x + 0.043 * travelAmount() * sin(2.0 * t + PI * g.y);
    float yarn = floor(53.0 * x);
    float slot = yarn - floor(yarn / 106.0) * 106.0;
    float nextSlot = slot + 1.0 - 106.0 * step(105.5, slot + 1.0);
    float fuzz = smoothstep(0.161, 0.839, fract(53.0 * x));
    float bleed = mix(hash21(ivec2(floor(vec2(slot, 1.0)))), hash21(ivec2(floor(vec2(nextSlot, 1.0)))), fuzz) - 0.5;
    float stagger = (0.017 + shape * 0.087) * bleed;
    float y = g.y + stagger + 0.165 * travelAmount() * fold;
    vec2 q = wrap2(vec2(x, y));
    float d = abs(q.x) + abs(q.y);
    float flare = 0.039 * travelAmount() * sin(3.0 * t - d * TAU);
    float border = abs(d - 0.5) - 0.129 - 0.037 * shape - flare;
    float drop = abs(abs(q.x) - 0.245) + 0.537 * abs(abs(q.y) - 0.245 + 0.054 * travelAmount() * cos(2.0 * t - 2.37 * g.y + 0.53 * g.x));
    vec3 dark = vec3(0.078, 0.097, 0.193);
    vec3 red = vec3(0.733, 0.123, 0.178);
    vec3 gold = vec3(0.934, 0.567, 0.153);
    vec3 cream = vec3(1.0, 0.909, 0.707);
    vec3 col = mix(red, dark, aa(border, w));
    col = mix(col, cream, aa(abs(border) - 0.028, w));
    col = mix(col, gold, aa(min(abs(border + 0.069) - 0.016, drop - 0.099), w));
    col = mix(col, cream, aa(min(abs(d - 0.163), abs(d - 0.837)) - 0.023, w));
    col = mix(col, dark, aa(min(min(d, 1.0 - d) - 0.094, drop - 0.047), w));
    float satin = pulse(TAU * 53.0 * x) * (1.0 - smoothstep(0.002, 0.009, w));
    float loopY = pulse(TAU * 91.0 * y + PI * yarn) * (1.0 - smoothstep(0.002, 0.007, w));
    return col * (1.0 + relief * (0.172 * fold + 0.26 * bleed + 0.351 * (satin - loopY))) + cream * relief * 0.137 * bell(6.4 * (fold - 0.81));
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
