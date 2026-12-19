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

float seg(vec2 p, vec2 a, vec2 b) {
    vec2 d = b - a;
    return length(p - a - d * clamp(dot(p - a, d) / max(0.0000001, dot(d, d)), 0.0, 1.0));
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
    vec2 q = rot(p, -0.71);
    float patina = fbm(6.1 * q);
    q.x += 0.062 * patina;
    float h = 0.076 + 0.21 * patina;
    float a = 0.21 + 0.12 * patina;
    float dye = 0.108;
    for (int i = 0; i < 3; i++) {
        float j = float(i);
        vec2 v = rot(q - vec2((j - 1.0) * 1.31, -0.29 * j), 0.71 - 0.53 * j);
        float x = abs(v.x + 0.029 * sin(v.y * 5.3));
        float u = 4.13 * (v.y - x * (0.44 + 0.16 * drive * cos(t + j))) + 0.25 * sign(v.x);
        float id = floor(u + 0.5);
        float r = hash21(latticeCell(vec2(id, j)));
        float tip = 0.226 + 0.618 * r + 0.163 * drive * sin(t + id + j);
        float y = cell(u) / 4.13;
        float b = 0.031 + shape * 0.062 + 0.026 * patina;
        float finger = seg(vec2(x, y), vec2(0.0), vec2(tip, 0.0)) - 0.042 + 0.016 * x;
        float nn = floor(7.2 * x + 0.5);
        vec2 nub = vec2(cell(7.2 * x) / 7.2, abs(y) - 0.04);
        float bud = length(nub) - b * (0.796 + 0.239 * cos(id + nn * 2.17 + 1.38 * drive * sin(t + j)));
        float d = smin(x - 0.077, smin(finger, max(bud, x - tip), 0.027), 0.054);
        float z = 0.224 + 0.189 * j + 0.063 * mix(patina, r, smoothstep(0.04, 0.15, x)) - 1.47 * d - 0.065 * x;
        float k = smoothstep(-0.008, 0.008, -d) * smoothstep(-0.012, 0.012, z - h);
        h = mix(h, z, k);
        a = mix(a, 0.36 + 0.18 * r - 1.58 * d + 0.14 * patina, k);
        dye = mix(dye, 0.31 + 0.66 * x, k);
    }
    return vec4(h, a, dye, 0.31 + 0.57 * patina);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 0.1935;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 1.944) * drive;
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
