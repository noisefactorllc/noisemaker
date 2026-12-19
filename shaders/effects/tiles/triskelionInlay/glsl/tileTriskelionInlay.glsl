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

float cell(float x) {
    return fract(x + 0.5) - 0.5;
}

vec2 wrap2(vec2 p) {
    return fract(p + vec2(0.5)) - vec2(0.5);
}

float bell(float x) {
    return 1.0 / (1.0 + x * x);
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

vec2 hexCell(vec2 point) {
    vec2 period = vec2(1.0, 1.73205081);
    vec2 a = wrap2(point / period) * period;
    vec2 b = wrap2(point / period - vec2(0.5)) * period;
    return mix(a, b, step(dot(b, b), dot(a, a)));
}

float hexRadius(vec2 point) {
    vec2 v = abs(point);
    return max(v.x, dot(v, vec2(0.5, 0.8660254)));
}

vec3 pattern(vec2 p, float t) {
    vec2 g = p * 1.354;
    vec2 q = hexCell(g);
    vec2 id = g - q;
    float w = px() * 1.354;
    float r = length(q);
    float a = angleOf(q);
    float rim = 0.5 - hexRadius(q);
    float order = TAU * 2.0 * id.x / 3.0;
    float twist = 2.0 * t + order + 1.42 * sin(t - 2.36 * id.y + 4.23 * r);
    float depth = max(0.0, 1.0 - 2.0 * r);
    float offset = depth * (1.81 + 3.24 * shape + 1.79 * travelAmount() * sin(twist));
    float theta = (a + offset + order) * 3.0 / TAU;
    float n = floor(theta + 0.5);
    float u = cell(theta);
    float d = (0.5 - abs(u)) * r * 2.0943951 * inversesqrt(1.0 + 37.3 * r * r);
    vec3 ivory = vec3(1.0, 0.887, 0.647);
    vec3 green = vec3(0.049, 0.422, 0.374);
    vec3 coral = vec3(0.852, 0.247, 0.149);
    vec3 blue = vec3(0.077, 0.136, 0.197);
    float choose = 3.0 * fract(n / 3.0);
    vec3 col = mix(mix(blue, green, step(0.5, choose)), coral, step(1.5, choose));
    col *= 0.817 + 0.32 * u;
    float tip = abs(u) * 0.454 + abs(r - 0.389) * 0.924 - 0.081;
    col = mix(col, ivory, aa(min(abs(d - 0.034) - 0.009, abs(tip) - 0.011), w * 1.11) * smoothstep(0.09, 0.171, r));
    float lozenge = max(abs(u) - 0.091, abs(cell(r * 10.0 - 0.47 * travelAmount() * cos(twist))) - 0.186);
    col = mix(col, ivory, aa(lozenge, w * 7.0) * aa(r - 0.277, w) * smoothstep(0.061, 0.111, r));
    float seam = min(rim, d);
    col = mix(col, ivory, aa(abs(r - 0.061) - 0.009, w) * smoothstep(0.007, 0.021, d));
    col *= 1.0 - 0.6 * relief * bell(97.0 * seam);
    col += ivory * relief * 0.41 * bell(166.1 * (seam - 0.016));
    return mix(col, blue * 0.49, aa(seam - 0.006, w));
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
