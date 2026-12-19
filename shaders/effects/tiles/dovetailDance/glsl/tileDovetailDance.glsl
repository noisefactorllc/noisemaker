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
    vec2 g = 1.666 * rot(p, -0.46364761);
    float w = px() * 1.67;
    // The two halves of each joint must agree on its phase.
    vec2 q = wrap2(g);
    vec2 board = floor(g + vec2(0.5));
    vec2 joint = board + 0.5 * sign(q);
    vec2 wave = vec2(1.31 * joint.x + 0.79 * board.y, 0.92 * board.x - 1.37 * joint.y);
    vec2 beat = vec2(t, -2.0 * t) + wave + 0.77 * sin(2.0 * wave - vec2(2.0 * t, t));
    vec2 depth = vec2(0.152 + 0.083 * shape) + 0.123 * travelAmount() * sin(beat);
    vec2 seat = 0.15 * travelAmount() * cos(beat + 0.38 * sin(beat * 2.0));
    vec2 side = 0.5 * vec2(1.0) - abs(q);
    vec2 offset = abs(q.yx - seat);
    vec2 bevel = offset - vec2(0.071) - 0.47 * side;
    vec2 tip = max(bevel, side - depth);
    vec2 advance = step(tip, vec2(0.0)) * step(q, vec2(0.0));
    vec2 id = g - q - advance;
    vec2 under = max(tip, q);
    vec2 rim = max(side, vec2(0.071) - offset);
    vec2 lip = max(offset - vec2(0.071), -q);
    vec2 cuts = min(abs(under), max(rim, -lip));
    float edge = min(cuts.x, cuts.y);
    float phaseV = PI * (id.x + id.y);
    float alt = pulse(phaseV);
    vec2 uv = g - id;
    vec2 local = mix(uv, uv.yx, alt);
    float boardTone = noise2(id * 1.61);
    float burl = noise2(local * vec2(1.71, 6.73) + id * 5.11);
    float sheen = bell(6.1 * (local.x - 0.39 * local.y - 0.74 * sin(t + dot(id, vec2(1.3, 0.6)))));
    float grain = pulse(178.0 * local.y + 23.0 * burl) * (1.0 - smoothstep(0.005, 0.021, w));
    vec3 walnut = vec3(0.349, 0.143, 0.073);
    vec3 maple = vec3(0.917, 0.651, 0.369);
    vec3 col = mix(walnut, maple, alt) * (0.649 + 0.136 * grain + 0.29 * burl + 0.177 * boardTone);
    col += vec3(0.23, 0.144, 0.073) * relief * sheen * (0.62 + grain);
    col *= 1.0 - relief * 0.71 * bell(37.1 * edge);
    col += relief * vec3(0.584, 0.477, 0.239) * bell(129.4 * (edge - 0.031));
    col = mix(col, mix(maple, walnut, alt), aa(abs(edge - 0.059) - 0.011, w));
    return mix(col, vec3(0.117, 0.067, 0.034), aa(edge - 0.012, w));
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
