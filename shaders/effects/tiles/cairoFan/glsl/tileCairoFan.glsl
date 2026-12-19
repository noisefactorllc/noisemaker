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

vec3 pattern(vec2 p, float t) {
    vec2 grid = rot(p, 0.31) * 1.86 + vec2(0.22 + 0.146 * sin(t - 2.17 * p.y), 0.091 * sin(2.0 * t - 3.19 * p.x)) * travelAmount();
    float h = 0.577350269;
    float spine = 0.5 * (1.0 - h);
    vec2 id = floor(grid + vec2(0.5));
    vec2 q = grid - id;
    float flip = fract(dot(id, vec2(0.5)));
    if (flip > 0.0) { q = q.yx; }
    if (abs(q.x) > spine + h * abs(q.y)) {
        q = vec2(q.y, q.x - sign(q.x));
        flip = 0.5 - flip;
    }
    float mirror = step(0.0, q.y);
    q = vec2(q.x, abs(q.y));
    float edge = min(q.y, min((spine - abs(q.x)) * 0.866025404 + 0.5 * q.y, 0.866025404 * (1.0 - spine - q.y) - 0.5 * abs(q.x)));
    float a = atan(q.x / (q.y + 0.27));
    float wave = pulse(2.0 * t + 0.97 * grid.x + 1.27 * grid.y + 0.67 * sin(t + 0.81 * grid.y));
    float r = length(q + vec2(0.0, 0.27));
    float crease = cell(a * (4.0 + 6.0 * shape) + 1.52 * travelAmount() * wave);
    vec3 dye = mix(vec3(0.16, 0.55, 0.61), vec3(0.82, 0.13, 0.043), 2.0 * flip);
    dye = mix(dye, vec3(0.99, 0.59, 0.16), mirror * 0.39);
    dye *= 0.56 + 0.47 * q.y + relief * (0.74 * crease + 0.23 * wave);
    dye += vec3(1.0, 0.78, 0.5) * (0.69 * bell(94.0 * (edge - 0.036)) + 0.28 * bell(19.0 * (crease + 0.38)) + 0.47 * bell(65.0 * (r - 0.76)));
    dye *= 1.0 - relief * 0.69 * bell(29.0 * (q.y - 0.086));
    return mix(vec3(0.037, 0.046, 0.079), dye, aa(0.013 - edge, px() * 1.94));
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
