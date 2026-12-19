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

vec3 braidCord(vec3 tint, float s, float w, float v, float t) {
    float ply = pulse(9.1 * s + 9.0 * TAU * v - 4.0 * t);
    vec3 cord = mix(tint, vec3(0.061, 0.119, 0.161), aa(abs(abs(s) - 0.68) - 0.079, w));
    cord *= 1.0 - relief * (0.53 * min(1.0, s * s) + 0.274 * ply);
    return cord + relief * vec3(0.42, 0.456, 0.331) * bell(5.4 * (s + 0.36));
}

vec3 pattern(vec2 p, float t) {
    float w = px() * 1.298;
    vec2 g = rot(p, 0.78539816) * 1.298;
    float stretch = 0.207 + 0.109 * travelAmount() * sin(2.0 * t + 1.81 * g.x + 0.69 * g.y);
    float reach = 0.118 * travelAmount() * sin(t - 0.87 * g.x + 1.33 * g.y + 1.03);
    float x = g.x + reach * cos(TAU * g.y);
    float y = g.y + reach * sin(TAU * x);
    float warp = cell(x - stretch * sin(TAU * y));
    float weft = cell(y + stretch * sin(TAU * x));
    float vx = TAU * stretch * cos(TAU * y);
    float vy = TAU * stretch * cos(TAU * x);
    float dx = warp * inversesqrt(1.0 + vx * vx);
    float dy = weft * inversesqrt(1.0 + vy * vy);
    float radius = 0.058 + 0.079 * shape;
    float ix = floor(x - stretch * sin(TAU * y) + 0.5);
    float iy = floor(y + stretch * sin(TAU * x) + 0.5);
    float over = 2.0 * fract(0.5 * (ix + iy));
    vec3 dark = vec3(0.061, 0.119, 0.161);
    vec3 cream = vec3(0.989, 0.851, 0.61);
    vec3 first = braidCord(vec3(0.04, 0.589, 0.531), dx / radius, w / radius, y, t);
    vec3 second = braidCord(cream, dy / radius, w / radius, x, t);
    float a = aa(abs(dx) - radius, w);
    float b = aa(abs(dy) - radius, w);
    float shadowA = relief * 0.871 * bell(29.0 * (abs(dx) - radius)) * aa(abs(dx) - radius - 0.078, 0.017);
    float shadowB = relief * 0.871 * bell(29.0 * (abs(dy) - radius)) * aa(abs(dy) - radius - 0.078, 0.017);
    vec3 back = mix(dark, vec3(0.478, 0.151, 0.073), pulse(TAU * x) * pulse(TAU * y));
    // Both cords shade the ground. Only their mutual shadow changes order.
    vec3 ground = back * (1.0 - shadowA) * (1.0 - shadowB);
    vec3 above = mix(mix(ground, first * (1.0 - shadowB), a), second, b);
    vec3 below = mix(mix(ground, second * (1.0 - shadowA), b), first, a);
    return mix(above, below, over);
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
