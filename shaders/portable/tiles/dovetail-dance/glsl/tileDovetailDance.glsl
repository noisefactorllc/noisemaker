#version 300 es
precision highp float;
precision highp int;

uniform vec2 resolution;
uniform float time;
uniform float zoom;
uniform float angle;
uniform float phase;
uniform float shape;
uniform float relief;
uniform float motion;
uniform float hue;
out vec4 fragColor;

const float TAU = 6.28318530718;

const float PI = 3.14159265359;
float px() {
    return 2.0 / (resolution.y * zoom);
}

vec2 rot(vec2 p, float a) {
    return cos(a) * p + sin(a) * vec2(-p.y, p.x);
}

vec2 wrap2(vec2 p) {
    return fract(p + vec2(0.5)) - vec2(0.5);
}

float hash21(vec2 p) {
    vec2 id = floor(p);
    uint x = uint(int(id.x)) * 1597334677u + uint(int(id.y)) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return float((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
}

float noise2(vec2 p) {
    vec2 a = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (vec2(3.0) - 2.0 * f);
    float b = mix(hash21(a), hash21(a + vec2(1.0, 0.0)), u.x);
    float c = mix(hash21(a + vec2(0.0, 1.0)), hash21(a + vec2(1.0)), u.x);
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
    float beat = 2.0 * t;
    float reach = 0.096 + 0.086 * shape;
    float flex = 0.059 * travelAmount() * sin(beat);
    vec2 depth = vec2(reach + flex, reach - flex);
    vec2 seat = vec2(0.081, -0.081) * travelAmount() * cos(beat);
    vec2 q = wrap2(g);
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
    float burl = noise2(local * vec2(1.71, 6.73));
    float grain = pulse(178.0 * local.y + 23.0 * burl) * (1.0 - smoothstep(0.005, 0.021, w));
    vec3 walnut = vec3(0.349, 0.143, 0.073);
    vec3 maple = vec3(0.917, 0.651, 0.369);
    vec3 col = mix(walnut, maple, alt) * (0.793 + 0.111 * grain + 0.31 * burl);
    col *= 1.0 - relief * 0.71 * bell(37.1 * edge);
    col += relief * vec3(0.584, 0.477, 0.239) * bell(129.4 * (edge - 0.031));
    col = mix(col, mix(maple, walnut, alt), aa(abs(edge - 0.059) - 0.011, w));
    return mix(col, vec3(0.117, 0.067, 0.034), aa(edge - 0.012, w));
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    if (motion == 0.0) { t = TAU * fract(phase); }
    vec3 color = pattern(rot(p, -angle * TAU), t);
    // Rotate chroma around the neutral axis without changing the grays.
    vec3 axis = vec3(0.57735026919);
    float a = TAU * hue;
    vec3 shifted = color * cos(a) + cross(axis, color) * sin(a) + axis * dot(axis, color) * (1.0 - cos(a));
    fragColor = vec4(clamp(shifted, vec3(0.0), vec3(1.0)), 1.0);
}
