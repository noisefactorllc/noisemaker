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

float fbm(vec2 p) {
    vec2 q = p;
    float value = 0.0;
    float scale = 0.5333333;
    for (int i = 0; i < 4; i++) {
        value += scale * noise2(q);
        q = vec2(q.x * 1.72 - q.y * 1.13, q.x * 1.13 + q.y * 1.72) + vec2(8.4, 4.6);
        scale *= 0.5;
    }
    return value;
}

float bell(float x) {
    return 1.0 / (1.0 + x * x);
}

float pulse(float a) {
    return 0.5 + 0.5 * cos(a);
}

// A zero motion setting holds the default animation at the selected phase.
float travelAmount() {
    if (motion == 0.0) { return 0.72; }
    return motion;
}

vec3 pattern(vec2 p, float t) {
    vec2 q = rot(p, -0.17) * vec2(4.6, 2.53) + travelAmount() * vec2(0.42 + 0.16 * sin(t - 2.99 * p.y), 0.0);
    float c = abs(cell(q.x));
    float width = 0.112 + 0.231 * shape;
    float arch = smoothstep(0.0, width, c);
    float rim = 0.106 * arch + 0.047 * sin(c * TAU);
    vec2 id = floor(vec2(q.x + 0.5, q.y - rim));
    float v = fract(q.y - rim);
    float key = hash21(ivec2(floor(id)));
    float sun = 0.26 + 0.57 * travelAmount() * sin(t + 0.16 * q.y);
    float slope = -sin(PI * clamp(c / width, 0.0, 1.0)) * sign(cell(q.x));
    float shadow = smoothstep(width + 0.019, width + 0.15 + 0.166 * abs(sun), c);
    float light = 0.9 + relief * (sun * slope - 0.59 * arch * (1.0 - shadow) - 0.52 * bell((v - 0.976) * 8.0));
    vec3 tileColor = mix(vec3(0.46, 0.155, 0.09), vec3(0.91, 0.49, 0.275), key);
    float glaze = smoothstep(0.51, 0.82, noise2(q * 1.29));
    tileColor = mix(tileColor, vec3(0.16, 0.46, 0.39), glaze * 0.56);
    tileColor *= (0.74 + 0.46 * fbm(q * 15.0)) * light;
    tileColor *= 1.0 - relief * 0.41 * bell((v - 0.936 + 0.024 * arch) * 23.0);
    tileColor += vec3(0.86, 0.65, 0.39) * relief * (0.52 * bell((v - 0.057) * 61.0) + 0.51 * bell((cell(q.x) - 0.099 * sun) * 34.0));
    float sheen = pulse(1.41 * q.x + 0.61 * q.y + travelAmount() * 2.94 * cos(2.0 * t - 0.52 * q.x + 1.07 * sin(t + 0.71 * q.y)));
    tileColor += vec3(0.96, 0.76, 0.47) * relief * sheen * bell((c - width * 0.65) * 18.0) * 0.29;
    return tileColor * (0.45 + 0.55 * smoothstep(0.0, 0.043, v));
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
