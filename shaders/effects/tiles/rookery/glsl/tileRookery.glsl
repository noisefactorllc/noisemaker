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

vec3 inlayEye(vec3 base, vec2 pos, float size, vec3 shell, float w) {
    float r = length(pos);
    vec3 ink = vec3(0.042, 0.053, 0.071);
    vec3 iris = mix(base, ink, aa(r - size * 1.14, w));
    iris = mix(iris, shell, aa(r - size * 0.94, w));
    iris = mix(iris, ink, aa(r - size * 0.55, w));
    float shine = length(pos - size * vec2(-0.19, 0.31));
    vec3 detail = mix(iris, vec3(1.0), aa(shine - 0.187 * size, w));
    return mix(base, detail, smoothstep(0.0, w, size));
}

float flockStage(float column, float tide) {
    return clamp(0.5 + (column - tide) / 6.8, 0.0, 1.0);
}

// Both figures share each wing cut. Its complement is a fish flank,
// so it also defines the silhouette in the row above or below.
float wingCut(float x, float shoulder, float phase, float bend) {
    float k = cell(x);
    float wing = 1.0 - smoothstep(0.0, 0.349, abs(k + 0.105));
    float crown = 1.0 - smoothstep(0.0, 0.171, abs(k - 0.277));
    float primary = abs(cell(8.0 * k + 0.11 * sin(phase)));
    float flight = -0.307 + 0.669 * wing + 0.166 * crown + (0.087 * primary + 0.104 * bend) * wing;
    float tail = cell(x + 0.5);
    float flank = 0.251 - 0.591 * (1.0 - smoothstep(0.032, 0.358, abs(tail + 0.053)));
    flank -= 0.124 * smoothstep(0.37, 0.5, abs(tail));
    return mix(flight, flank, shoulder);
}

vec3 pattern(vec2 p, float t) {
    float w = 2.21 * px();
    vec2 pos = vec2(2.62, 3.79) * p + vec2(0.34 * travelAmount(), 0.0);
    float tide = 1.63 * travelAmount() * cos(t + 0.67 * sin(1.18 * pos.y - 2.0 * t));
    float left = floor(pos.x);
    float stage = mix(flockStage(left, tide), flockStage(left + 1.0, tide), fract(pos.x));
    float beat = 2.0 * t + 1.73 * pos.x;
    float bend = travelAmount() * sin(beat);
    float y = pos.y + 0.117 * bend;
    float cutY = cell(y * 0.5) * 2.0;
    float beak = max(0.0, 1.0 - abs(cutY - 0.103) * 6.75);
    float mouth = max(0.0, 1.0 - abs(cell((y - 1.0) * 0.5) * 2.0 - 0.057) * 3.73);
    float reach = 0.123 + 0.127 * shape;
    float disp = (1.0 - 0.83 * stage) * reach * beak - (0.021 + 0.103 * stage) * mouth;
    float u = pos.x - disp;
    float top = wingCut(u, stage, beat, bend);
    float bottom = wingCut(u + 0.038, stage, beat + 0.71, -bend) * 0.78;
    float row = floor((y - 0.5 * (top - bottom)) * 0.5 + 0.5) * 2.0;
    float offset = (stage - 0.5) * 0.179;
    float high = row + 0.5 + top - offset;
    float low = row - 0.5 - bottom + offset;
    // Use a discrete owner for engraving, and integrate the wing contour
    // across the pixel without interpolating the two local coordinate systems.
    float inside = min(y - low, high - y);
    float bird = step(0.0, inside);
    float boundary = aa(-inside, max(w, 0.5 * fwidth(inside)));
    float tileY = row;
    if (y > high) { tileY += 1.0; }
    if (y < low) { tileY -= 1.0; }
    float c = 1.0 - bird;
    float xc = floor(u + c * 0.5 + 0.5) - c * 0.5;
    float rank = flockStage(xc, tide);
    vec2 q = vec2((pos.x - xc) * (2.0 * bird - 1.0), y - tileY);
    float seam = min(abs(y - low), abs(y - high));
    float vertical = 0.5 - abs(u - xc);
    float edge = min(vertical, seam * 0.62);
    float engraving = mix(smoothstep(0.37, 0.86, rank), 1.0 - smoothstep(0.06, 0.59, rank), bird);
    float cutout = mix(smoothstep(0.23, 0.47, rank), 1.0 - smoothstep(0.53, 0.77, rank), bird);
    vec3 ink = vec3(0.039, 0.057, 0.119);
    vec3 milk = vec3(0.971, 0.903, 0.71);
    vec3 foil = vec3(1.0, 0.479, 0.106);
    vec3 body = mix(milk, ink, bird);
    vec3 trim = mix(ink, milk, bird);
    float tooth = noise2(pos * 69.0);
    vec3 col = body * (0.967 + 0.051 * tooth);
    float feather = q.y + 0.59 * q.x + 1.12 * q.x * q.x - 0.069 * bend;
    float pinion = cell(6.4 * q.x + 1.87 * feather - 1.49 * q.y * q.y);
    float barbs = pulse(41.0 * feather + 6.1 * abs(pinion));
    float rib = aa(q.x + abs(q.y) * 0.21 - 0.208, w);
    if (bird > 0.5) {
        float sweep = abs(q.y - 0.14 * q.x) - 0.076 - 1.04 * max(0.0, abs(q.x + 0.28) - 0.087);
        col = mix(col, milk, 0.94 * smoothstep(0.1, 0.22, -q.x) * smoothstep(0.0, 0.13, sweep) * engraving);
        col = mix(col, trim, rib * (0.24 * barbs + 0.39 * bell(16.0 * pinion)) * engraving);
        col = mix(col, foil, aa(abs(feather) - 0.029, w) * rib * engraving);
        float bib = length(q - vec2(0.30, 0.135)) - 0.19;
        col = mix(col, trim, aa(abs(bib) - 0.021, w) * aa(q.x - 0.39, w) * engraving);
        float bill = q.x - 0.381 - 0.62 * abs(q.y - 0.103);
        col = mix(col, foil * (0.73 + 0.27 * step(0.103, q.y)), smoothstep(-w, w, bill) * engraving);
    } else {
        float course = floor(6.2 * q.y + 0.5);
        float stripe = cell(6.2 * q.y);
        float fishScale = cell(6.6 * q.x + 0.5 * course + 1.81 * stripe * stripe);
        float tail = smoothstep(0.19, 0.41, -q.x + 0.19 * abs(q.y));
        float fin = abs(cell(8.0 * q.y - 0.91 * q.x - 0.81 * abs(q.y) * q.x));
        float gill = q.x + 0.29 * q.y * q.y - 0.121;
        float slash = abs(q.y - 0.013) - 0.114 * max(0.0, -q.x);
        col = mix(col, foil, tail * engraving * aa(slash, w));
        float hook = abs(q.y - 0.046) - 0.511 * max(0.0, -0.08 - q.x);
        col = mix(col, ink, 0.81 * engraving * aa(hook, w));
        col = mix(col, vec3(0.037, 0.442, 0.481), engraving * aa(gill, w) * (0.68 + 0.11 * bend));
        col = mix(col, trim, engraving * aa(gill, w) * mix(0.49 * bell(9.1 * fishScale), bell(8.3 * fin), tail));
        col = mix(col, foil, engraving * aa(abs(gill) - 0.029, w));
        col = mix(col, ink, aa(abs(q.y + 0.087) - 0.013, w) * smoothstep(0.39, 0.47, q.x) * engraving);
    }
    vec2 eye = vec2(q.x - 0.257 - 0.04 * bird, 0.69 * (q.y - 0.114));
    col = inlayEye(col, eye, 0.073 * engraving, foil, w);
    col *= 1.0 - relief * 0.39 * bell(24.0 * edge) * cutout;
    col += trim * 0.31 * relief * bell(41.0 * (edge - 0.034)) * cutout;
    col = mix(col, trim, aa(vertical - 0.013, w) * cutout);
    col = mix(col, trim, abs(boundary - bird));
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
