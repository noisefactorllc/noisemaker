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

vec3 pattern(vec2 p, float t) {
    vec2 g = p * 1.218;
    float w = px() * 1.218;
    float beat = 2.0 * t - 2.4 * length(g) + 0.48 * sin(t + 2.18 * g.x);
    vec2 shift = vec2(cos(beat), 0.58 * sin(beat * 2.0 - 1.6 * g.y)) * 0.217 * travelAmount();
    vec2 q = abs(wrap2(g));
    vec2 f = vec2(max(q.x, q.y), min(q.x, q.y));
    vec2 corner = vec2(0.5) - f.yx;
    float size = 0.063 + 0.047 * shape;
    float shunt = 0.039 * travelAmount() * sin(beat);
    float tooth = abs(f.x - 0.304 + shunt) + abs(f.y - 0.131) - size;
    float notch = abs(corner.x - 0.291 - shunt) + corner.y * 0.63 - size;
    float clover = length(f - vec2(0.108, 0.0)) - size - shunt;
    float slit = seg(f, vec2(0.141 + shunt * 0.33), vec2(0.337 - shunt * 0.511)) - 0.424 * size;
    float petal = min(min(tooth, notch), min(clover, slit));
    float star = length(corner) - size - 0.023 - 0.034 * cos(8.0 * angleOf(corner));
    float cut = min(petal, star);
    float crease = min(f.y, 0.7071 * (f.x - f.y));
    vec2 lower = abs(wrap2(g + shift - vec2(0.25)));
    float trace = cell(3.0 * (lower.x + lower.y));
    vec3 blue = vec3(0.093, 0.104, 0.341);
    vec3 mint = vec3(0.179, 0.91, 0.831);
    vec3 yellow = vec3(1.0, 0.828, 0.406);
    vec3 lowerGrid = mix(blue, mint, aa(abs(trace) - 0.247, w * 5.3));
    lowerGrid *= 1.0 - relief * 0.81 * bell(31.7 * cut);
    vec3 upper = mix(vec3(0.976, 0.217, 0.346), vec3(0.657, 0.036, 0.258), aa(f.x + f.y - 0.5, w));
    upper = mix(upper, yellow, aa(abs(cut - 0.029) - 0.009, w));
    upper *= 1.0 - relief * 0.32 * bell(49.3 * crease);
    upper += yellow * relief * (0.47 * bell(191.3 * cut) + 0.143 * pulse(11.71 * f.y + beat + f.x));
    return mix(upper, lowerGrid, aa(cut, w * 1.37));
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
