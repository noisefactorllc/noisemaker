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
    vec2 q = rot(p, 0.55) * vec2(6.31, 5.44) + travelAmount() * vec2(0.0, 0.71);
    q += vec2(0.41 * sin(q.y * 0.49 + travelAmount() * 0.76 * sin(t)), 0.81 * cos(0.59 * q.x + travelAmount() * 0.81 * cos(2.0 * t)));
    vec2 id = floor(q);
    float wave = sin(0.83 * id.x + 0.39 * id.y + travelAmount() * (2.0 * sin(t - 0.41 * id.y) + 1.17 * sin(2.0 * t + 0.93 * id.x)));
    float radius = (0.272 + 0.173 * shape) * (0.78 + 0.196 * wave);
    vec2 u = fract(q) - vec2(0.5);
    float d = length(u) - radius;
    float w = px() * 5.2;
    float sun = travelAmount() * 0.074 * cos(t);
    float shadow = length(u - vec2(sun, -0.077) * smoothstep(0.0, 0.154, 0.5 - radius)) - radius;
    vec3 baseColor = mix(vec3(0.082, 0.042, 0.093), vec3(0.33, 0.13, 0.16), noise2(q * 0.34));
    baseColor *= 0.72 + 0.13 * noise2(q * 13.0) + 0.21 * bell(u.y * 4.0);
    baseColor *= 1.0 - relief * 0.95 * aa(shadow, w + 0.039);
    baseColor += vec3(0.72, 0.42, 0.18) * relief * 0.63 * bell((d - min(0.064, (0.5 - radius) * 0.57)) * 49.0);
    vec2 v = u / radius;
    float z = sqrt(max(0.0, 1.0 - dot(v, v)));
    float light = max(0.0, 0.52 * v.y - 0.42 * v.x + 0.73 * z);
    float glaze = pulse(id.x * 0.34 - id.y * 0.52 + 0.89 * wave);
    vec3 jewel = mix(vec3(0.054, 0.59, 0.58), vec3(0.93, 0.58, 0.13), glaze);
    jewel *= 0.39 + relief * 0.94 * light;
    jewel += vec3(0.91, 0.99, 0.87) * relief * (pow(light, 19.0) + 0.37 * bell((length(v) - 0.81) * 16.0));
    return mix(baseColor, jewel, aa(d, w));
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
