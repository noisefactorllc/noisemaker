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
    vec2 q = rot(p, 0.54) * vec2(1.6, 3.56);
    float curl = 0.77 * sin(q.x * 1.32 + travelAmount() * sin(t - 0.51 * q.y + 0.34 * cos(q.x - 2.0 * t))) + 0.28 * cos(q.x * 3.71 + 0.33 * q.y + travelAmount() * cos(t * 2.0));
    float h = q.y + curl + 0.58 * noise2(q * 1.36) + travelAmount() * 0.46 * sin(t + q.x * 0.42 - 0.86 * q.y);
    float ridge = fract(h);
    float k = 0.36 + 0.49 * shape + 0.047 * sin(2.3 * q.x + q.y);
    float rise = min(ridge / k, (1.0 - ridge) / (1.0 - k));
    float wind = pulse(h * 66.0 + travelAmount() * 5.0 * sin(t * 3.0 + q.x) + curl * 6.23);
    float edge = smoothstep(k - 0.012, k + 0.031, ridge) * (1.0 - smoothstep(0.92, 1.0, ridge));
    vec3 col = mix(vec3(0.43, 0.16, 0.15), vec3(1.0, 0.74, 0.45), sqrt(max(rise, 0.0)));
    col = mix(col, vec3(0.23, 0.103, 0.19) + vec3(0.2, 0.066, 0.059) * rise, edge * (0.34 + 0.65 * relief));
    col *= 0.77 + 0.12 * wind + 0.21 * noise2(q * 79.0) + 0.09 * cos(q.x * 2.5 + curl);
    col += relief * vec3(0.6, 0.54, 0.36) * bell((ridge - k) * 45.0);
    float stream = pulse(5.6 * curl + q.x * 5.0 + travelAmount() * 1.26 * cos(t * 2.0));
    col += vec3(0.91, 0.69, 0.44) * relief * stream * 0.37 * bell((ridge - k + 0.067) * 31.0);
    float lee = smoothstep(0.42, 0.86, noise2(q * 0.76 + travelAmount() * vec2(0.7 * sin(t - 0.72 * q.y), 0.34 * sin(3.0 * t - 1.6 * q.x))));
    return col * (1.0 - 0.39 * relief * lee);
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
