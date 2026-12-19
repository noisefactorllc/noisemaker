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

vec2 lattice6(vec2 p) {
    vec2 step6 = vec2(1.0, 1.732050808);
    vec2 a = wrap2(p / step6) * step6;
    vec2 b = wrap2(p / step6 - vec2(0.5)) * step6;
    if (dot(a, a) < dot(b, b)) { return a; }
    return b;
}

float plane6(vec2 p) {
    vec2 v = abs(p);
    return max(v.x, dot(v, vec2(0.5, 0.866025404)));
}

vec3 pattern(vec2 p, float t) {
    vec2 x = 2.37 * p + travelAmount() * vec2(0.27, 0.0);
    vec2 q = lattice6(x);
    vec2 id = x - q;
    float d = plane6(rot(q, PI / 6.0)) - 0.433012702;
    float rim = 0.192 + 0.13 * shape + 0.092 * travelAmount() * cos(t + 1.2 * id.y - 1.7 * id.x + 0.83 * sin(2.0 * t + id.x));
    vec2 drift = vec2(cos(t - id.y), sin(2.0 * t - id.x)) * travelAmount();
    float w = px() * 2.2;
    float basin = d + 0.433012702 - rim;
    float castEdge = plane6(rot(q + 0.164 * drift, PI / 6.0)) - rim;
    float wave = cos(27.0 * length(q + drift * 0.14) - 4.0 * t);
    vec3 water = mix(vec3(0.035, 0.15, 0.29), vec3(0.04, 0.56, 0.68), 0.64 + wave * 0.33);
    water *= 1.0 - 0.88 * relief * smoothstep(-0.041, 0.02, castEdge);
    vec3 sand = vec3(0.98, 0.78, 0.51) * (0.78 + 0.12 * cos(id.x * 1.57 + id.y) + 0.11 * noise2(x * 41.0));
    sand *= 1.0 - 0.56 * bell(92.0 * (basin - 0.026)) - 0.19 * bell(59.0 * (d + 0.017));
    vec3 tileColor = mix(sand, water, aa(basin, w));
    vec3 small = vec3(0.67, 0.136, 0.076) * (0.47 + 0.65 * smoothstep(0.0, 0.074, d));
    small *= 0.81 + 0.27 * pulse(2.0 * t + 4.2 * x.x + 0.73 * x.y);
    small += vec3(1.0, 0.79, 0.51) * bell(99.0 * (d - 0.057));
    return mix(small, tileColor, aa(d, w)) * (1.0 - 0.67 * bell(169.0 * d));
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
