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

vec3 pattern(vec2 p, float t) {
    vec2 g = rot(p * 1.122, 0.246);
    float w = px() * 1.122;
    float amp = 0.037 + 0.081 * shape;
    float hinge = amp + 0.041 * travelAmount() * sin(2.0 * t);
    vec2 u = g + hinge * vec2(sin(TAU * g.y), -sin(TAU * g.x));
    vec2 q = wrap2(u);
    vec2 id = floor(u + vec2(0.5));
    float alt = 2.0 * fract((id.x + id.y) * 0.5);
    vec2 v = vec2(q.x, q.y * (1.0 - 2.0 * alt));
    float turn = floor(angleOf(v) * 4.0 / TAU + 0.5);
    vec2 f = rot(v, -turn * PI * 0.5);
    float gap = 0.7071 * (f.x - abs(f.y));
    float seam = min(gap, 0.5 - f.x);
    float unfold = t - dot(id, vec2(1.279, 0.941)) + turn * PI * 0.5;
    float ratio = (0.54 * sin(2.0 * unfold + PI * alt + 1.31) + 0.34 * cos(unfold - 0.61 * sin(unfold))) * travelAmount();
    float crease = f.y - ratio * f.x;
    float lip = 0.287 - f.x + 0.401 * f.y + 0.102 * travelAmount() * cos(unfold - 4.31 * f.y);
    vec3 lime = vec3(0.969, 0.854, 0.463);
    vec3 orange = vec3(0.889, 0.269, 0.139);
    vec3 iris = vec3(0.147, 0.201, 0.457);
    vec3 jade = vec3(0.076, 0.578, 0.573);
    float odd = 2.0 * fract(turn * 0.5);
    vec3 col = mix(mix(lime, orange, odd), mix(jade, iris, odd), alt);
    col *= 0.741 + 0.259 * aa(crease, w);
    vec3 flap = mix(orange, lime, alt);
    flap = mix(flap, mix(iris, jade, alt), odd);
    col = mix(col, flap * 0.914, aa(lip, w));
    float shade = min(abs(crease), abs(lip));
    col += vec3(0.077, 0.092, 0.107) * bell(79.7 * (seam - 0.023));
    col *= 1.0 - relief * (0.67 * bell(22.4 * seam) + 0.41 * bell(34.1 * shade));
    col += vec3(1.0, 0.934, 0.788) * relief * (0.43 * bell(124.1 * (lip + 0.012)) + 0.441 * bell(103.1 * (crease - 0.009)));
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
