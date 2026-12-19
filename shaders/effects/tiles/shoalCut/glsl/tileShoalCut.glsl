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

// Read the transition at the two ends of a half-column. Every row samples
// the same edge, including the offset rows whose flanks fill the cut.
float shoalBand(float x, float tide) {
    return clamp(0.5 + (x - tide) / 6.7, 0.0, 1.0);
}

float shoalHeight(float u, float stage) {
    float k = abs(cell(u));
    float hex = (0.25 - k) * 0.66666667;
    float dart = (0.25 - k) * 1.38;
    float flap = 0.267 * cos(TAU * (u - 0.071)) + 0.054 * cos(3.0 * TAU * u + 1.19);
    return mix(mix(hex, dart, smoothstep(0.03, 0.48, stage)), flap, smoothstep(0.32, 0.97, stage));
}

vec3 pattern(vec2 p, float t) {
    vec2 water = p * vec2(2.92, 3.372) + travelAmount() * vec2(0.32, 0.0);
    float w = 2.27 * px();
    float tide = 1.94 * travelAmount() * sin(t + 0.43 * sin(2.0 * t - 0.93 * water.y));
    float left = floor(2.0 * water.x) * 0.5;
    float stage = mix(shoalBand(left, tide), shoalBand(left + 0.5, tide), fract(2.0 * water.x));
    float fluid = smoothstep(0.21, 0.98, stage);
    float sway = water.y + 0.146 * travelAmount() * sin(2.0 * t + PI * water.x) * fluid;
    float nose = ((0.055 + 0.104 * shape) * cos(TAU * sway) + 0.058 * travelAmount() * sin(3.0 * t + TAU * sway)) * fluid;
    float u = water.x - nose;
    float row = floor(sway + 0.5);
    float cut = shoalHeight(u + fract(row * 0.5), stage);
    row += sign(sway - row) * step(0.5 + cut, abs(sway - row));
    float parity = fract(row * 0.5);
    float flank = shoalHeight(u + parity, stage);
    float xc = floor(u + parity + 0.5) - parity;
    vec2 q = vec2(u - xc, sway - row);
    float edge = min(0.5 - abs(q.x), 0.5 + flank - abs(q.y));
    float growth = shoalBand(xc + 0.51 * (1.0 - 4.0 * parity), tide);
    float gills = smoothstep(0.22, 0.71, growth);
    float life = smoothstep(0.49, 0.94, growth);
    float turn = pulse(PI * xc + 2.0 * t + row * PI);
    vec3 ink = vec3(0.039, 0.074, 0.119);
    vec3 pearl = vec3(1.0, 0.887, 0.68);
    vec3 ochre = vec3(0.87, 0.25, 0.081);
    vec3 teal = vec3(0.041, 0.43, 0.56);
    float facet = step(0.0, q.x) * (1.0 - step(abs(q.x) * 0.67, q.y)) + 0.5 * step(abs(q.x) * 0.67, q.y);
    vec3 clay = mix(ochre, teal, parity * 2.0);
    clay = mix(mix(vec3(0.95, 0.8, 0.49), ink, 2.0 * parity), clay, smoothstep(0.03, 0.62, growth));
    clay *= 0.61 + 0.44 * growth + (1.0 - growth) * (0.56 * facet + 0.22 * turn);
    float stripe = abs(cell(3.0 * (abs(q.x) * 0.667 - q.y) - 0.09 * turn));
    vec3 col = mix(clay, pearl, 0.049 + 0.119 * turn);
    float web = 1.0 - smoothstep(0.14, 0.71, growth);
    col += pearl * web * (0.48 * aa(stripe - 0.049, w * 3.0) + 0.37 * bell(47.0 * (edge - 0.061)));
    float stripes = cell((4.0 + 2.1 * gills) * q.y);
    float scale = cell((3.6 + 4.5 * gills) * q.x + 2.7 * stripes * stripes + gills * 0.5 * floor(6.1 * q.y + 0.5));
    float gill = q.x + 0.23 * q.y * q.y - 0.139;
    float tail = smoothstep(0.216, 0.376, -q.x + 0.317 * abs(q.y));
    float rays = cell(5.1 * q.y / (0.376 - min(q.x, 0.0)) + 0.32 * sin(7.0 * q.y - 3.0 * t) * travelAmount());
    col = mix(col, pearl, (0.59 * tail + 0.22 * smoothstep(0.0, 0.11, gill)) * gills);
    float fillet = mix(bell(9.6 * scale), bell(11.0 * rays), tail);
    col = mix(col, ink, 0.58 * fillet * aa(gill, w) * smoothstep(0.28, 0.62, growth));
    col = mix(col, ink, aa(abs(gill) - 0.014 * gills, w) * gills);
    float fin = length((q + vec2(0.029, 0.196 + 0.061 * travelAmount() * sin(3.0 * t))) * vec2(0.67, 1.0));
    col = mix(col, pearl, smoothstep(0.0, w, 0.12 * gills) * aa(fin - 0.12 * gills, w) * (0.58 + 0.27 * cos(46.0 * fin)));
    float fork = abs(q.y) - 0.671 * (-q.x - 0.241);
    col = mix(col, ink, aa(fork, w) * (0.63 + 0.31 * pulse(61.4 * q.y + 3.0 * t)) * life);
    float eyeX = xc + 0.137 + 0.125 * life;
    float eyeStage = smoothstep(0.32, 0.91, shoalBand(eyeX, tide));
    eyeX += ((0.055 + 0.104 * shape) * cos(0.08 * TAU) + 0.058 * travelAmount() * sin(3.0 * t + TAU * 0.08)) * eyeStage;
    float eyeY = row + 0.08 - 0.146 * travelAmount() * sin(2.0 * t + PI * eyeX) * eyeStage;
    vec2 lens = (water - vec2(eyeX, eyeY)) * vec2(1.0, 0.8660254);
    col = inlayEye(col, lens, 0.073 * life, pearl, w);
    float mouth = max(abs(q.y + 0.051 - 0.247 * (q.x - 0.451)) - 0.014, 0.397 - q.x);
    col = mix(col, ink, aa(mouth, w) * life);
    col *= 1.0 - relief * (0.46 * bell(23.0 * edge) + 0.073 * q.y);
    col += pearl * relief * 0.24 * bell(6.91 * (scale + 0.126)) * pulse(9.41 * q.x - 3.0 * t) * aa(gill, w) * gills;
    return mix(col, ink, aa(edge - 0.015, w));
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
