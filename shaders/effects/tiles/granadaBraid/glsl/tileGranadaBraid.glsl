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
    float w = px() * 1.419;
    vec2 base = 1.419 * p;
    float sway = 0.042 * travelAmount();
    vec2 g = base + sway * vec2(cos(PI * base.y + t), sin(PI * base.x + 2.0 * t));
    vec2 q = wrap2(g);
    vec2 corner = wrap2(g - vec2(0.5));
    vec2 v = abs(q);
    float a = angleOf(q);
    float r = length(q);
    float rise = 0.047 * travelAmount() * sin(2.0 * t - 1.07 * base.x + 1.78 * base.y);
    float b = 0.022 + 0.038 * shape;
    // Reserve the full width of the braid before folding across a cell.
    float draw = (0.348 - b) - 0.023 * (1.0 + travelAmount() * cos(2.0 * t + 2.11 * base.y));
    float outer = max(v.x, v.y) - 0.336 - rise;
    float inner = (v.x + v.y) * 0.70710678 - draw;
    float top = step(0.0, sin(4.0 * a));
    float bandA = abs(outer);
    float bandB = abs(inner);
    float depth = mix(smoothstep(b, b + w, bandA), 1.0 - smoothstep(b, b + w, bandB), top);
    float nearest = min(bandA, bandB);
    float d = mix(bandA, bandB, depth);
    vec3 ink = vec3(0.039, 0.096, 0.113);
    vec3 ivory = vec3(1.0, 0.871, 0.617);
    float clover = length(corner) - 0.159 - 0.047 * cos(4.0 * angleOf(corner) + 1.73 * travelAmount() * cos(3.0 * t));
    float well = max(outer, inner);
    float petal = r - 0.131 - 0.063 * cos(8.0 * a + 3.0 * t + 1.39 * travelAmount() * sin(2.0 * t + r * 14.4));
    vec3 col = mix(ink, vec3(0.071, 0.538, 0.449), aa(min(well, clover), w));
    col = mix(col, ivory, aa(min(abs(petal), abs(clover)) - 0.011, w));
    col = mix(col, vec3(0.921, 0.447, 0.118), aa(length(corner) - 0.061, w));
    col = mix(col, ink, aa(petal + 0.027, w));
    vec3 strap = mix(vec3(0.093, 0.311, 0.587), vec3(0.939, 0.483, 0.121), depth);
    strap = mix(strap, ivory, aa(abs(d - b * 0.68) - 0.008, w));
    float under = mix(bandB, bandA, top);
    float over = mix(bandA, bandB, top);
    strap *= 1.0 - relief * 0.76 * aa(under - b, w) * bell(46.3 * (over - b)) * smoothstep(b, b + 0.011, over);
    strap += relief * ivory * (0.33 * bell(167.3 * d) + 0.16 * pulse(24.0 * a - 3.0 * t));
    col = mix(col, ink, aa(nearest - b - 0.009, w));
    col *= 1.0 - 0.41 * relief * bell(42.4 * (nearest - b - 0.017));
    return mix(col, strap, aa(nearest - b, w));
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
