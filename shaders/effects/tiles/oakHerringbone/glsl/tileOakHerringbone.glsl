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
    vec2 q = rot(p, PI * 0.25) * 5.16 + travelAmount() * vec2(0.0, 0.33);
    vec2 u = fract(q);
    float stepId = floor(fract((floor(q.x) + floor(q.y)) / 8.0) * 8.0);
    float crossways = step(4.0, stepId);
    vec2 v = mix(u, u.yx, crossways) + vec2(stepId - 4.0 * crossways, 0.0);
    vec2 id = floor(q) - mix(vec2(stepId, 0.0), vec2(0.0, stepId - 4.0), crossways);
    float seed = hash21(ivec2(floor(id)));
    vec2 f = abs(v - vec2(2.0, 0.5)) - vec2(2.0, 0.5);
    float d = -max(f.x, f.y);
    float planeTilt = sin(2.0 * t - dot(id, vec2(0.81, -0.47)) + 1.18 * seed);
    float w = 0.013 + 0.12 * shape + 0.029 * travelAmount() * (1.0 + planeTilt);
    vec2 wood = v * vec2(0.46, 4.0) + vec2(64.0 * seed);
    float knot = length((v - vec2(0.36 + seed * 2.92, 0.39)) * vec2(0.49, 1.71));
    float swirl = noise2(wood) + 0.34 * noise2(wood * 3.4) + 0.63 * bell(3.8 * knot);
    float grain = pulse(11.0 * wood.y + 15.0 * swirl);
    vec3 col = mix(vec3(0.34, 0.142, 0.073), vec3(0.91, 0.65, 0.34), seed);
    col *= (0.67 + 0.15 * grain + 0.17 * swirl) * (1.0 - 0.16 * crossways);
    col *= 1.0 - 0.61 * bell(knot * 9.0) * smoothstep(0.41, 0.65, seed);
    col += vec3(0.71, 0.44, 0.20) * 0.16 * bell((knot - 0.237) * 38.0) * seed;
    float reflection = pulse(0.54 * q.x - 0.33 * q.y + travelAmount() * (1.94 * sin(t + crossways * 1.31) + 1.42 * planeTilt) + crossways);
    col += vec3(0.98, 0.84, 0.67) * relief * 0.34 * reflection * reflection * (0.75 + 0.35 * pulse(2.42 * q.x + q.y));
    float lift = mix(sign(v.y - 0.5), sign(v.x - 2.0), step(f.y, f.x));
    col *= 0.22 + 0.78 * smoothstep(0.0, 0.034, d) + relief * lift * (0.58 + 0.31 * planeTilt) * bell((d - w * 0.5) / w * 2.3);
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
