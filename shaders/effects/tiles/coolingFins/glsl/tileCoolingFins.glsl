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
    vec2 q = rot(p, -0.29) * vec2(1.75, 1.46) + travelAmount() * vec2(0.0, 0.096);
    vec2 id = floor(q);
    float odd = fract(0.5 * (id.x + id.y)) * 2.0;
    vec2 v = mix(fract(q), fract(q).yx, odd) - vec2(0.5);
    float w = px() * 1.61;
    float border = box2(v, vec2(0.459)) - 0.009;
    float wave = sin(id.x * 1.3 + id.y * 2.11 + 2.0 * t + v.y * 3.7 + 1.32 * sin(t - 2.47 * id.x));
    float gap = clamp(0.26 + 0.35 * shape + travelAmount() * 0.32 * wave, 0.04, 0.88);
    float strip = fract(v.y * 7.0 + 0.5 - 0.38 * travelAmount() * wave);
    float z = (strip - gap) / (1.0 - gap);
    vec3 copper = mix(vec3(0.81, 0.36, 0.15), vec3(0.14, 0.49, 0.45), noise2(q * 2.41));
    copper *= 0.55 + 0.33 * noise2(q * 67.0) + 0.21 * sin(v.x * 6.1);
    vec3 blade = copper * (0.49 + 0.54 * z + 0.26 * travelAmount() * wave);
    blade *= 1.0 - relief * 0.79 * bell((z - 0.08) * 5.1);
    blade += vec3(1.0, 0.89, 0.68) * relief * bell((z - 0.81) * 7.2) * (0.62 + 0.28 * sin(v.x * 7.0));
    vec3 hole = vec3(0.019, 0.031, 0.042) + copper * 0.21 * pulse(v.x * 147.0);
    hole += vec3(0.09, 0.44, 0.46) * gap * bell((v.x + 0.21 * wave) * 7.4);
    float aperture = aa(max(gap - strip, strip - 1.0), w * 7.0);
    vec3 col = mix(hole, blade, aperture);
    col *= 1.0 - relief * bell(border * 15.0);
    vec3 frame = copper + vec3(0.86, 0.73, 0.48) * relief * bell((border - 0.015) * 127.0);
    frame *= 1.0 - relief * 0.79 * bell((border - 0.038) * 116.0);
    return mix(col, frame, aa(-border, w));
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
