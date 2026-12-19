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

float shellBand(vec2 centre, vec2 focus, float size) {
    float u = (length(centre - focus) - size) / 1.027;
    return smoothstep(0.051, 0.91, exp(-u * u));
}

vec3 pattern(vec2 p, float t) {
    vec2 grid = rot(p, PI * 0.25) * 2.459;
    vec2 focus = travelAmount() * vec2(0.31 * sin(2.0 * t), 0.15 + 0.46 * cos(t));
    float size = 2.439 + travelAmount() * (0.93 * sin(t + 0.83 + 0.39 * cos(2.0 * t)) + 0.27 * sin(3.0 * t));
    // Each end of a shared edge samples the annulus at its own lattice vertex.
    vec2 root = floor(grid + vec2(0.5, 0.0));
    float lower = shellBand(root, focus, size);
    float upper = shellBand(root + vec2(0.0, 1.0), focus, size);
    float shear = mix(lower, upper, smoothstep(0.0, 1.0, fract(grid.y)));
    float ripple = sin(TAU * grid.x) * (1.0 - cos(TAU * grid.y));
    float bend = (0.077 + 0.022 * travelAmount() * sin(2.0 * t + 0.91 * grid.x)) * shear;
    vec2 plane = grid + vec2(0.0, bend * ripple);
    float w = px() * 2.51;
    vec2 anchor = floor(plane + vec2(0.5));
    vec2 tileUV = plane - anchor;
    float band = dot(anchor, vec2(0.70710678));
    float winding = shellBand(anchor, focus, size);
    float parity = fract(0.5 * (anchor.x + anchor.y)) * 2.0;
    float side = 1.0 - 2.0 * parity;
    float surge = 2.0 * t - 1.37 * band;
    float r = length(tileUV);
    float cut = 1.0 - smoothstep(0.461, 0.5, r);
    float taper = 0.044 + 0.152 * shape;
    float rate = (3.36 + 1.81 * shape + 0.647 * travelAmount() * sin(surge)) * winding;
    float curl = rate * side * log((0.5 + taper) / (min(0.5, r) + taper));
    vec2 q = rot(tileUV, curl);
    float rim = min(abs(q.x) / sqrt(1.0 + cut * rate * rate * q.y * q.y / ((r + taper) * (r + taper))), 0.5 - abs(tileUV.y));
    float idX = anchor.x + step(0.0, q.x);
    float idY = anchor.y;
    float light = fract(0.5 * (idX + idY)) * 2.0;
    float owner = (idX - 0.5 + idY) * 0.70710678;
    float stain = shellBand(vec2(idX - 0.5, idY), focus, size);
    vec3 pewter = vec3(0.074, 0.254, 0.284);
    vec3 shell = mix(vec3(0.041, 0.584, 0.542), vec3(0.835, 0.266, 0.112), light);
    vec3 pearl = vec3(1.0, 0.918, 0.737);
    vec3 ink = vec3(0.068, 0.111, 0.161);
    vec3 tileColor = mix(mix(pewter, pearl, light), shell, 0.71 * stain);
    vec2 diamond = vec2(0.5 - abs(q.x), q.y);
    float ridge = 0.5 - max(diamond.x, abs(diamond.y));
    float slope = mix(0.77, 1.08, smoothstep(-0.03, 0.03, diamond.y - diamond.x));
    vec3 col = tileColor * (1.0 + relief * (slope - 0.887 + 0.183 * (ridge - 0.25) + 0.184 * travelAmount() * cos(2.0 * t - owner * 1.37 + 5.0 * ridge)));
    float a = angleOf(tileUV);
    float depth = abs(q.x) / max(r, 0.001);
    float halfTurn = fract((a + curl) / PI + 0.5);
    float septum = 7.0 * a / TAU + 0.191 * sin(TAU * halfTurn) - 1.17 * r * side;
    float septaLine = abs(cell(septum)) * r * 0.89;
    float amber = 0.14 + 0.59 * depth;
    float shine = pulse(5.0 * a - side * 21.47 * r + surge);
    float radius = 0.498 * winding * (0.932 + 0.065 * cos(2.0 * a + curl - 0.37 * travelAmount() * sin(surge)));
    float coast = r - radius;
    vec3 nacre = mix(shell, pearl, amber);
    nacre *= 0.87 + 0.173 * cos(TAU * septum);
    nacre = mix(nacre, ink, aa(septaLine - 0.007, w));
    nacre += pearl * relief * (0.36 * bell(103.0 * (septaLine - 0.019)) + 0.31 * shine);
    nacre = mix(nacre, pearl, aa(r - 0.061 * winding, w));
    col = mix(col, nacre, aa(coast, w) * smoothstep(0.0, 0.03, radius));
    col = mix(col, pearl, aa(abs(coast) - 0.009, w) * smoothstep(0.0, 0.03, radius));
    col = mix(col, mix(pearl, shell, light), aa(abs(rim - 0.034) - 0.006, w));
    col *= 1.0 - 0.568 * relief * bell(32.0 * rim);
    return mix(col, ink, aa(rim - 0.011, w));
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
