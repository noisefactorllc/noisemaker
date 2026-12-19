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

float box2(vec2 p, vec2 b) {
    vec2 q = abs(p) - b;
    return length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0);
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
    vec2 x = 1.14 * p + travelAmount() * vec2(0.23, 0.0);
    float radius = max(length(x), px()) * exp(0.14 * travelAmount() * sin(t - 2.13 * log(max(length(x), px()))));
    float u = 3.12 * log(radius);
    float row = floor(u);
    float side = cos(PI * row);
    vec2 tilePos = vec2(28.0 * angleOf(x) / TAU + 1.24 * side * sin(2.0 * t - 0.52 * row) + 0.71 * row + travelAmount() * 1.18 * sin(t + row), u);
    vec2 q = fract(tilePos) - vec2(0.5);
    float key = 0.255 + 0.15 * shape;
    float d = box2(q, vec2(key, 0.421)) - 0.038;
    float w = 3.2 * px() / radius;
    float parity = pulse(PI * floor(tilePos.x) + row * PI);
    vec3 base = mix(vec3(0.87, 0.31, 0.059), vec3(0.96, 0.86, 0.54), parity);
    if (side < 0.0) { base = mix(vec3(0.092, 0.49, 0.48), vec3(0.06, 0.17, 0.32), parity); }
    vec3 col = base * (0.87 + 0.13 * cos(t + 5.0 * q.y));
    col *= 1.0 - 0.82 * relief * bell(23.0 * (d + 0.046));
    col += vec3(0.71, 0.66, 0.5) * bell(51.0 * (d + 0.098)) * relief;
    float pin = length(q * vec2(1.0, 1.27)) - 0.109 + 0.029 * cos(t + row);
    col += relief * vec3(0.72, 0.61, 0.53) * bell(74.0 * (pin - 0.027));
    col = mix(col, base.bgr * (0.35 + 0.37 * pulse(t + row)), aa(pin, w));
    vec3 background = vec3(0.034, 0.041, 0.082) + vec3(0.91, 0.62, 0.23) * bell(83.0 * (radius - 0.134));
    return mix(background, col, aa(d, w) * smoothstep(max(0.143, 12.0 * px()), max(0.19, 41.0 * px()), radius));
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
