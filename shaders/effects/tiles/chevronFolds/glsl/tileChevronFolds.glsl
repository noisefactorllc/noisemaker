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
    vec2 q = p * vec2(3.1, 2.48);
    float wave = 0.42 * travelAmount() * cos(t + 0.74 * q.x + 0.61 * sin(q.x - 2.0 * t));
    q.x += 0.21 * travelAmount() * sin(t + 0.38 * q.y);
    q.y += wave;
    float slope = 0.12 + 0.57 * shape;
    float row = floor(q.y + slope * abs(cell(q.x)));
    float xx = cell(q.x);
    float yy = q.y - row;
    vec2 id = vec2(floor(q.x + 0.5), row);
    float beat = pulse(3.0 * t + id.y * 2.1 + id.x * 0.79);
    float eave = yy + slope * abs(xx);
    float fold = yy + 0.74 * slope * abs(xx) - 0.65 + 0.319 * beat * travelAmount();
    float d = min(0.5 - abs(xx), min(eave, 1.0 - eave));
    vec3 dye = mix(vec3(0.028, 0.189, 0.201), vec3(0.11, 0.61, 0.64), hash21(ivec2(floor(id))));
    vec3 paper = mix(vec3(0.81, 0.33, 0.18), vec3(1.0, 0.84, 0.46), hash21(ivec2(floor(id + vec2(29.0)))));
    vec3 roof = paper * (0.72 + 0.31 * sign(xx) * sin(t - id.y * 1.32 + 0.46 * id.x) + 0.15 * beat);
    dye *= 1.0 - 0.97 * relief * bell(6.9 * (fold + 0.06));
    vec3 col = mix(dye, roof, smoothstep(-0.012, 0.01, fold));
    float windowD = abs(yy + slope * abs(xx) - 0.23) - 0.041;
    col = mix(col, vec3(1.0, 0.81, 0.34) * (0.13 + 0.91 * beat), aa(windowD, px() * 3.0));
    col += relief * vec3(0.51, 0.39, 0.27) * (bell(87.0 * windowD) + 0.51 * bell(62.0 * fold) + 0.36 * bell(44.0 * xx));
    return col * (1.0 - 0.92 * aa(d - 0.01, px() * 2.1));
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
