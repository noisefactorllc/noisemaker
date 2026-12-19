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

vec2 lattice6(vec2 p) {
    vec2 step6 = vec2(1.0, 1.732050808);
    vec2 a = wrap2(p / step6) * step6;
    vec2 b = wrap2(p / step6 - vec2(0.5)) * step6;
    if (dot(a, a) < dot(b, b)) { return a; }
    return b;
}

float plane6(vec2 p) {
    vec2 v = abs(p);
    return max(v.x, dot(v, vec2(0.5, 0.866025404)));
}

vec3 pattern(vec2 p, float t) {
    vec2 x = rot(p, PI * 0.5) * 1.61 + travelAmount() * vec2(0.31, 0.0);
    vec2 q = lattice6(x);
    vec2 ctr = x - q;
    q = rot(q, -PI / 6.0);
    float turn = floor(3.0 * angleOf(q) / TAU + 0.5);
    vec2 local = rot(q, -turn * TAU / 3.0);
    vec2 st = vec2(0.866025404 * local.x + 0.5 * local.y, 0.866025404 * local.x - 0.5 * local.y) * 2.0 - vec2(0.5);
    float key = pulse(1.84 * ctr.y + 3.1 * ctr.x - t);
    float flip = 0.25 * (1.0 + cos(2.0 * t - 1.86 * ctr.y + 1.21 * sin(t - 2.17 * ctr.x)));
    float halfSide = 0.211 + 0.117 * shape + 0.139 * travelAmount() * (0.61 - 2.0 * flip);
    float d = box2(st, vec2(halfSide));
    float edge = box2(st, vec2(0.494));
    vec3 wall = mix(vec3(0.14, 0.18, 0.39), vec3(0.37, 0.21, 0.63), step(0.1, turn));
    if (abs(turn) < 0.1) { wall = vec3(0.88, 0.67, 0.96); }
    float height = 0.29 * travelAmount() * (key - 0.5);
    float roof = box2(st - vec2(height), vec2(halfSide * (0.86 - travelAmount() * flip)));
    vec3 panel = mix(vec3(0.03, 0.57, 0.76), vec3(1.0, 0.39, 0.35), key);
    panel *= 0.37 + 0.47 * step(0.0, st.x - st.y + height) + 0.15 * turn;
    float w = px() * 3.7;
    vec3 col = mix(wall, vec3(0.051, 0.029, 0.14), aa(d, w));
    float shade = box2(st - vec2(height * 0.37, height * 0.56), vec2(halfSide * (0.86 - travelAmount() * flip)));
    col *= 1.0 - 0.7 * relief * aa(shade - 0.03, w * 1.4);
    col = mix(col, panel, aa(roof, w));
    col += relief * vec3(0.52, 0.78, 1.0) * (bell(67.0 * (d - 0.021)) + 0.61 * bell(58.0 * (roof + 0.036)));
    return col * (1.0 - 0.82 * bell(77.0 * edge));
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
