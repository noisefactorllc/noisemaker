#version 300 es
precision highp float;
precision highp int;

uniform vec2 fullResolution;
uniform float time;
uniform float zoom;
uniform float rotation;
uniform float phase;
uniform float shape;
uniform float motion;
out vec4 fragColor;

const float PI = 3.14159265359;
const float TAU = 6.28318530718;

vec2 rot(vec2 p, float angleRad) {
    return cos(angleRad) * p + sin(angleRad) * vec2(-p.y, p.x);
}

float hash21(ivec2 id) {
    uint x = uint(id.x) * 1597334677u + uint(id.y) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return float((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
}

ivec2 latticeCell(vec2 p) {
    return ivec2(floor(p));
}

float noise2(vec2 p) {
    vec2 a = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (vec2(3.0) - 2.0 * f);
    float b = mix(hash21(latticeCell(a)), hash21(latticeCell(a + vec2(1.0, 0.0))), u.x);
    float c = mix(hash21(latticeCell(a + vec2(0.0, 1.0))), hash21(latticeCell(a + vec2(1.0))), u.x);
    return mix(b, c, u.y);
}

float fbm(vec2 p) {
    vec2 q = p;
    float value = 0.0;
    float weight = 0.53333333;
    for (int i = 0; i < 4; i++) {
        value += weight * noise2(q);
        q = vec2(q.x * 1.79 - q.y * 1.13, q.x * 1.13 + q.y * 1.79) + vec2(8.4, 4.6);
        weight *= 0.5;
    }
    return value;
}

float smin(float a, float b, float k) {
    float h = clamp(0.5 + 0.5 * (b - a) / max(k, 0.00001), 0.0, 1.0);
    return mix(b, a, h) - k * h * (1.0 - h);
}

float smax(float a, float b, float k) {
    return -smin(-a, -b, k);
}

float bell(float x) {
    return exp(-x * x);
}

float cell(float x) {
    return fract(x + 0.5) - 0.5;
}

float cycle() {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
vec4 specimen(vec2 p, float t, float drive) {
    vec2 q = rot(p + vec2(0.34, 0.05), 0.371);
    float silk = fbm(vec2(5.4 * q.x, 12.1 * q.y));
    q.x *= 0.791;
    q.y += 0.18 * sin(2.59 * q.x + 0.38 * drive * sin(t));
    float r = length(q);
    float a = atan(q.y, q.x + 0.00001);
    float stepR = 0.164 + 0.186 * shape;
    float farTurn = length(q - vec2(1.54, -1.12));
    float carbon = cell(farTurn / (0.73 * stepR) + 0.71 * silk);
    float deep = 0.116 + 0.073 * silk + 0.056 * bell(4.9 * carbon) * smoothstep(0.27, 1.14, q.x);
    vec4 sheet = vec4(deep, 0.37, 0.26, 0.79);
    float windingA = a / TAU + 0.247 * drive * sin(t);
    float growth = 0.059 * sin(3.0 * a + 0.45 * drive * cos(t)) + 0.029 * (silk - 0.49);
    float wound = (r - 0.184 - growth) / stepR - windingA;
    float u = cell(wound);
    float turns = floor(wound + 0.5) + windingA;
    float cut = smax(0.08 - turns, turns - 4.52, 0.091);
    float edge = smax(abs(u) - 0.354, cut, 0.113);
    float rim = bell((u - 0.224) * 15.18);
    float depth = 0.496 + 0.153 * cos(2.0 * a + 0.771 * turns) + 0.059 * sin(a + t) * drive + 0.137 * u + 0.09 * silk + 0.065 * rim;
    depth += 0.014 * cos(28.0 * u) + 0.047 * smoothstep(3.86, 4.44, turns);
    float m = 1.0 - smoothstep(-0.124, 0.071, edge);
    return mix(sheet, vec4(depth, 0.446 + 0.119 * rim + 0.104 * silk + 0.167 * u, 0.29 + turns * 0.113, 0.51), m);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 5.9985;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 0.864) * drive;
    vec4 surface = specimen(p, t, drive);
    float grain = noise2(p * 87.0) - 0.5;
    float grain2 = noise2(p * 187.0) - 0.5;
    float rough = surface.w * (grain + 0.52 * grain2);
    surface.x += 0.007 * rough;
    surface.y *= 1.0 + 0.27 * rough;
    return clamp(surface, vec4(0.0), vec4(1.0));
}

void main() {
    fragColor = renderAt(gl_FragCoord.xy);
}
