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

float cell(float x) {
    return fract(x + 0.5) - 0.5;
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
    float w = px() * 1.137;
    vec2 plane = p * 1.137;
    vec2 q = hexCell(plane);
    float r = length(q);
    float a = angleOf(q);
    vec2 id = plane - q;
    float timeV = 2.0 * t + TAU * (id.x + id.y / 1.73205081) / 3.0;
    float lift = travelAmount() * sin(timeV - 8.14 * r + 0.87 * sin(t + 1.83 * id.y + 5.61 * r));
    float spin = 0.159 * lift + PI / 6.0;
    float s = cell((a + spin) * 6.0 / TAU) * PI / 3.0;
    vec2 v = r * vec2(cos(s), sin(s));
    vec3 ink = vec3(0.03, 0.13, 0.319);
    vec3 green = vec3(0.036, 0.551, 0.497);
    vec3 white = vec3(1.0, 0.943, 0.827);
    vec3 red = vec3(0.831, 0.171, 0.153);
    float edge = 0.5 - hexRadius(q);
    vec2 wedge = rot(q, -floor(6.0 * a / TAU + 0.5) * PI / 3.0);
    float spandrel = abs(wedge.y) + 0.487 - wedge.x - 0.134;
    float diamond = max(abs(spandrel + 0.047) - 0.011, edge - 0.11);
    float petal = r - 0.183 - 0.047 * cos(6.0 * a + 2.37 * lift);
    vec3 col = mix(ink, green, aa(petal, w));
    col = mix(col, white, aa(abs(petal) - 0.011, w));
    col = mix(col, green, aa(spandrel, w));
    col = mix(col, white, aa(diamond, w));
    float back = v.y - 0.046 * sin(17.21 * v.x + lift);
    float stalk = max(abs(back) - 0.011, v.x - 0.31);
    col = mix(col, white, aa(stalk, w));
    float leaf = (v.x - 0.263) * (v.x - 0.263) * 5.93 + abs(abs(v.y) - 0.099 + 0.037 * lift) - 0.033;
    col = mix(col, white, aa(leaf, w));
    col = mix(col, ink, aa(leaf + 0.023, w));
    vec2 bud = v - vec2(0.347 + 0.041 * shape, 0.0);
    float open = 0.066 + 0.023 * lift;
    float petals = max(length(bud * vec2(0.77, 1.0)) - open, bud.x - 0.068 - 0.039 * cos(97.0 * bud.y));
    col = mix(col, white, aa(petals - 0.008, w));
    col = mix(col, red, aa(petals, w));
    col += white * 0.63 * aa(petals, w) * bell(191.3 * bud.y);
    col = mix(col, white, aa(r - 0.087 - 0.021 * cos(6.0 * a + lift), w));
    col = mix(col, red, aa(r - 0.049, w));
    col += white * relief * (0.24 * bell(13.7 * (q.x + 0.183 * sin(timeV))) + 0.61 * bell(193.4 * (edge - 0.034)));
    col *= 1.0 - 0.63 * relief * bell(41.7 * edge);
    return mix(col, white * 0.81, aa(edge - 0.006, w));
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
