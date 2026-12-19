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

float px() {
    return 2.0 / (fullResolution.y * zoom);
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
    vec2 v = rot(p, -0.34);
    float grain = fbm(8.0 * p);
    float h = 0.08 + 0.18 * grain;
    float a = 0.21 + 0.19 * grain;
    float dye = 0.08;
    for (int i = 0; i < 5; i++) {
        float j = float(i);
        float swing = drive * cos(t + j * 2.93);
        vec2 q = v - vec2(-1.93 + 0.903 * j, -1.47 + 0.213 * sin(2.4 * j));
        q = rot(q, 0.319 * cos(1.94 * j) + 0.14 * swing);
        float r = length(q);
        float fan = atan(q.x, q.y + 0.00001);
        float ray = (fan + 0.141 * r * cos(2.57 * j) + 0.009 * grain) * (13.5 + 2.42 * cos(j));
        float b = floor(ray + 0.5);
        float rnd = hash21(latticeCell(vec2(b, j)));
        float l = (1.49 + 1.13 * rnd + 0.239 * drive * cos(t + 0.74 * b + j)) * (1.0 - 0.58 * fan * fan);
        float side = cell(ray);
        float ripples = mix(grain, pulse(side * 19.0 + 0.57 * grain), smoothstep(63.0 * px(), 134.0 * px(), r));
        float tip = 8.0 * (r - l) + side * (1.35 - 2.8 * rnd);
        float d = max(abs(side) - 0.557, tip);
        float root = smoothstep(0.045, 0.824, r);
        d = max(d, abs(b) - 4.11 - shape * 7.3);
        float section = sqrt(max(0.0, 1.0 - 3.8 * side * side));
        float z = 0.265 + 0.098 * j + 0.124 * mix(grain, rnd, root) + 0.078 * section * root + 0.008 * ripples - 0.11 * fan * fan - 0.092 * smoothstep(-0.79, 0.0, tip);
        float k = smoothstep(-0.06, 0.06, -d) * root * smoothstep(-0.015, 0.015, z - h);
        h = mix(h, z, k);
        a = mix(a, 0.29 + 0.31 * rnd + 0.052 * ripples + 0.143 * section + 0.23 * smoothstep(-0.79, -0.65, tip), k);
        dye = mix(dye, 0.24 + 0.53 * r / 1.8, k);
    }
    return vec4(h, a, dye, 0.39);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 0.8385;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 4.752) * drive;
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
