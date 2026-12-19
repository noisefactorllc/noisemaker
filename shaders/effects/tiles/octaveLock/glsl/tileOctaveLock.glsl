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
    vec2 x = p * 1.77;
    vec2 id = floor(x + vec2(0.5));
    vec2 q = x - id;
    vec2 u = abs(q);
    float side = max(u.x, u.y);
    float bevel = 0.70710678 * (u.x + u.y);
    float width = px() * 1.42;
    float d = max(side, bevel) - 0.5;
    float k = pulse(t + 1.47 * id.x + 0.82 * id.y);
    float aperture = 0.07 + 0.134 * shape + 0.168 * travelAmount() * k;
    float r = length(q);
    float a = angleOf(q) + 2.4 * r + travelAmount() * sin(t + k * 2.0);
    float blade = cell(8.0 * a / TAU);
    vec3 blue = mix(vec3(0.023, 0.052, 0.116), vec3(0.18, 0.59, 0.83), 0.5 + blade);
    float groove = abs(blade + 0.36);
    vec3 col = blue * (0.77 + 0.38 * pulse(2.0 * a - t));
    col += vec3(0.71, 0.9, 1.0) * 0.54 * relief * bell(46.0 * groove);
    vec3 vanes = vec3(0.26, 0.74, 0.72) * (0.19 + 0.77 * pulse(6.0 * a + 5.0 * t - r * 38.0)) * smoothstep(0.015, aperture, r);
    col = mix(vanes, col, smoothstep(aperture - 0.016, aperture + 0.015, r));
    col += vec3(1.0, 0.59, 0.147) * (bell((r - aperture) * 128.0) + bell(136.0 * (d + 0.031)));
    col += vec3(0.91, 0.71, 0.41) * bell(171.0 * (r - 0.423)) * pulse(32.0 * a);
    vec2 part = rot(fract(x) - vec2(0.5), -0.78539816);
    vec2 pin = rot(part, -t + 1.03 * k);
    float key = box2(pin, vec2(0.097 + 0.022 * travelAmount() * sin(2.0 * t - 2.65 * k)));
    vec3 copper = vec3(0.87, 0.49, 0.19) * (0.74 + relief * pin.x * 2.7);
    copper *= 0.29 + 0.71 * aa(key, width);
    copper += vec3(0.51, 0.49, 0.27) * bell(166.0 * key);
    col = mix(col, copper, step(0.0, d));
    return col * (1.0 - 0.92 * aa(abs(d) - 0.006, width));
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
