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

float pulse(float x) {
    return 0.5 + 0.5 * cos(x);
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
    // Fixed specimen orientation at -0.42 radians.
    vec2 q = mat2(0.9130889403, -0.4077604531, 0.4077604531, 0.9130889403) * p;
    q.y += 0.223 * q.x * q.x + 0.117 * drive * cos(t + 2.6 * q.x) - 0.177;
    float side = abs(q.y);
    float v = q.x - side * (0.82 + shape * 0.72) - 0.091 * sin(side * 5.0 + t + 0.48 * q.x) * drive;
    float lane = v * 3.49 + 0.057 * sin(5.7 * v + 3.254 * side);
    float key = hash21(latticeCell(vec2(floor(lane + 0.5), sign(q.y))));
    float x = cell(lane);
    float bow = sqrt(max(0.0, 1.0 - 4.47 * x * x));
    float bands = pulse(side * 49.0 - 1.15 * bow + 6.3 * key + 0.51 * drive * cos(t + 4.0 * v));
    float rails = bell(14.0 * (abs(x) - 0.29));
    float w = max(0.047, 0.138 + 0.048 * shape - 0.044 * q.x);
    float ridge = sqrt(max(0.0, 1.0 - q.y * q.y / (w * w)));
    float grains = noise2(q * vec2(15.0, 117.0));
    float z = 0.157 + 0.246 * bow + 0.112 * key + 0.067 * rails + 0.026 * bands + 0.051 * sin(3.6 * lane + side);
    float shaft = 0.45 + 0.253 * ridge + 0.041 * grains - 0.73 * max(0.0, side - w);
    float merge = smoothstep(-0.106, 0.04, shaft - z);
    float high = smax(shaft, z, 0.051);
    float tint = 0.29 + 0.43 * key + 0.208 * bands;
    return vec4(high, 0.291 + 0.239 * bow + 0.193 * merge + 0.093 * rails + 0.088 * bands, mix(tint, 0.124 + 0.17 * grains, merge), 0.22 + grains * 0.31);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 3.2895;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 0.0) * drive;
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
