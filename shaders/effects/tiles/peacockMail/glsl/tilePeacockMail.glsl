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
    vec2 q = rot(p, 0.16) * vec2(2.6, 2.04);
    q += vec2(0.27 * cos(q.y * 1.26) + travelAmount() * 0.31 * sin(q.y + t), travelAmount() * 0.19 * cos(2.0 * t + 0.96 * q.x));
    float w = px() * 2.6;
    vec3 col = vec3(0.013, 0.054, 0.069);
    for (int i = 0; i < 2; i++) {
        float row = floor(q.y) - 1.0 + float(i);
        float cx = q.x + row * 0.5;
        float seed = hash21(ivec2(floor(vec2(floor(cx), row))));
        float swish = sin(1.33 * floor(cx) + 0.45 * row + 2.0 * t + seed + 1.26 * sin(t - 0.57 * row));
        vec2 u = vec2(cell(cx - 0.5), q.y - row - 0.69);
        float x = u.x + 0.11 * travelAmount() * swish * u.y;
        float shaft = u.y - abs(x) * (0.42 + 0.55 * u.y) - 1.31 * x * x;
        float comb = pulse(90.0 * shaft + 3.0 * seed + 0.34 * sin(37.0 * x));
        float barbs = mix(comb, 0.51, smoothstep(0.21, 0.52, abs(x)) * 0.83);
        float d = max(length(vec2(1.85 * x, u.y * 1.46)) - 0.965 + 0.062 * barbs, abs(u.x) - 0.49);
        float r = length(vec2(1.08 * x * (1.0 + 0.62 * u.y), u.y * 0.86 - 0.06)) / (0.66 + 0.56 * shape);
        float glint = pulse(6.6 * x + 2.8 * seed + 2.8 * travelAmount() * swish + row);
        vec3 vane = mix(vec3(0.033, 0.22, 0.18), vec3(0.39, 0.66, 0.19), glint);
        vane *= (0.47 + 0.69 * barbs) * (1.0 - relief * smoothstep(0.4, 1.0, u.y));
        vane += vec3(0.69, 0.59, 0.37) * bell(x * 113.0);
        vec3 eye = mix(vec3(0.031, 0.075, 0.20), vec3(0.049, 0.44, 0.76), smoothstep(0.128, 0.142, r + 0.094 * bell(x * 20.0) * smoothstep(-0.06, 0.07, u.y)));
        eye = mix(eye, vec3(0.71, 0.42, 0.145), smoothstep(0.209, 0.226, r));
        eye = mix(eye, vec3(0.028, 0.66, 0.52), smoothstep(0.304, 0.325, r));
        eye *= 0.5 + 0.35 * barbs + 0.4 * glint;
        eye += vec3(0.14, 0.56, 0.43) * bell((r - 0.136) * 88.0) * glint;
        eye += relief * vec3(0.65, 0.75, 0.43) * glint * (0.51 * bell((r - 0.291) * 95.0) + 0.31 * bell((r - 0.179) * 80.0));
        vane = mix(vane, eye, aa(r - 0.369, w * 2.0));
        col *= 1.0 - relief * 0.83 * bell(11.0 * d);
        col = mix(col, vane, aa(d, w));
    }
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
