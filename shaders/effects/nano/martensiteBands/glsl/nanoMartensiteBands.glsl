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
    vec2 v = rot(p, 0.32) * vec2(1.42, 1.76);
    float grit = fbm(v * 11.0);
    v += vec2(grit, noise2(1.86 * v)) * 0.088;
    float firstD = 8.0;
    float secondD = 9.0;
    float rnd = 0.0;
    vec2 localQ = vec2(0.0);
    for (int i = 0; i < 9; i++) {
        float n = float(i);
        vec2 id = floor(v) + vec2(floor(n / 3.0) - 1.0, n - 3.0 * floor(n / 3.0) - 1.0);
        float f = hash21(latticeCell(id));
        vec2 q = v - id - vec2(0.19) - 0.62 * vec2(f, hash21(latticeCell(id + vec2(8.0, 23.0))));
        q.x += 0.134 * drive * sin(t + 5.81 * f);
        float dist = dot(q, q);
        secondD = min(secondD, max(firstD, dist));
        if (dist < firstD) {
            firstD = dist;
            localQ = q;
            rnd = f;
        }
    }
    vec2 q = rot(localQ, 5.37 * rnd + 0.11 * drive * cos(t + 3.8 * rnd));
    float lath = q.y * (4.61 + shape * 11.4) + 0.181 * grit + abs(q.x) * (1.51 + 2.7 * rnd);
    lath += 0.381 * drive * sin(t + 4.37 * rnd + q.x * 2.81);
    float stack = abs(cell(lath));
    float twin = mix(0.251, abs(cell(4.31 * lath - 6.01 * q.x)), 1.0 - smoothstep(0.003, 0.013, px()));
    float lineWeight = bell((secondD - firstD) * 26.0);
    float h = 0.357 + 0.315 * rnd + (0.043 + 0.073 * rnd) * stack + 0.019 * twin - 0.116 * lineWeight + 0.051 * grit;
    return vec4(h, 0.336 + 0.158 * rnd + 0.307 * stack + 0.14 * twin - 0.169 * lineWeight, 0.12 + 0.82 * rnd, 0.36);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 1.419;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 3.24) * drive;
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
