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

float noise2(vec2 p) {
    ivec2 a = ivec2(floor(p));
    vec2 f = fract(p);
    vec2 u = f * f * (vec2(3.0) - 2.0 * f);
    float b = mix(hash21(a), hash21(a + ivec2(1, 0)), u.x);
    float c = mix(hash21(a + ivec2(0, 1)), hash21(a + ivec2(1)), u.x);
    return mix(b, c, u.y);
}

float seg(vec2 p, vec2 a, vec2 b) {
    vec2 d = b - a;
    return length(p - a - d * clamp(dot(p - a, d) / max(0.0000001, dot(d, d)), 0.0, 1.0));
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
    vec2 g = 1.324 * p;
    vec2 q = hexCell(g);
    float w = 1.324 * px();
    float a = angleOf(q);
    float r = length(q);
    float sector = floor(6.0 * a / TAU + 0.5);
    vec2 v = rot(q, -sector * PI / 3.0);
    vec2 b = abs(v);
    float lean = 0.131 * travelAmount() * sin(2.0 * t + sector * PI + (g.x - q.x) * TAU / 3.0 + 0.94 * sin(1.81 * (g.y - q.y) - t));
    vec2 joint = vec2(0.333 + lean, 0.0);
    float spine = seg(b, vec2(0.0), vec2(0.5, 0.288675));
    float limb = seg(b, joint, vec2(0.5, 0.288675));
    float branch = min(limb, seg(b, vec2(0.0), joint));
    float rim = 0.5 - hexRadius(q);
    float cut = min(min(rim, spine), branch + 0.009) - 0.011 - 0.019 * shape;
    float grain = noise2(v * vec2(12.1, 129.1));
    float fleck = noise2(q * vec2(211.0, 83.3));
    float sun = pulse(PI * g.x + 3.6275987 * g.y + 2.0 * t);
    vec3 paper = mix(vec3(0.746, 0.537, 0.334), vec3(1.0, 0.899, 0.651), 0.47 * pulse(6.0 * a + 1.62 * travelAmount() * sin(t - 1.68 * g.y + 7.2 * r)) + 0.53 * sun);
    paper += vec3(0.087, 0.104, 0.089) * (fleck - 0.5);
    paper *= 1.0 - relief * 0.61 * bell(cut * 44.0);
    vec3 tint = vec3(0.119, 0.398, 0.349);
    float inset = aa(v.x - joint.x, w) * (0.209 + 0.791 * abs(sin(sector * PI * 0.5)));
    paper = mix(paper, tint, 0.607 * inset);
    vec3 wood = mix(vec3(0.176, 0.068, 0.031), vec3(0.474, 0.211, 0.087), 0.67 * grain + 0.313 * sun);
    wood += vec3(0.601, 0.393, 0.204) * relief * bell(203.7 * (cut + 0.008));
    vec3 col = mix(paper, wood, aa(cut, w));
    return mix(col, vec3(0.213, 0.077, 0.043), aa(r - 0.031, w));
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
