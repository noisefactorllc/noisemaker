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

float cycle() {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
vec4 specimen(vec2 p, float t, float drive) {
    vec2 v = rot(p, 0.47);
    float w = fbm(p * 7.5);
    float h = 0.075 + 0.21 * w;
    float a = 0.25 + 0.18 * w;
    float dye = 0.22;
    for (int i = 0; i < 19; i++) {
        float j = float(i);
        float n = fract(j * 0.56984);
        float twist = 0.178 * drive * sin(t + j * 2.02);
        vec2 q = v - vec2(3.67 * n - 1.83, 2.07 * fract(j * 0.75487) - 1.04);
        q = rot(q, 0.442 * cos(j + 3.291) + 0.734 * j + twist);
        float dir = sign(q.y);
        q.y = abs(q.y);
        q = rot(q, -0.167 - 0.37 * shape - twist * 0.57);
        float wBlade = (0.123 + 0.103 * n) * (1.0 - 0.39 * q.x);
        float notch = 0.039 * pulse(112.0 * q.y + w);
        float endD = abs(q.x - 0.39) - 0.723 - 0.318 * dir * twist + abs(1.69 * q.y) + notch;
        float blade = max(abs(q.y) - wBlade, endD);
        float rib = mix(w, pulse(143.0 * q.y + 1.121 * w), 1.0 - smoothstep(0.011, 0.023, px()));
        float shoulder = 1.0 - smoothstep(0.231, 0.352, abs(q.y) / max(0.059, wBlade));
        float z = 0.297 + 0.03 * j + 0.097 * q.x + 0.008 * rib + 0.033 * shoulder - 0.61 * abs(q.y) - 0.086 * smoothstep(-0.104, 0.01, endD);
        float aa = max(0.004, 1.02 * px());
        float k = smoothstep(-aa, aa, -blade) * smoothstep(-0.01, 0.01, z - h);
        h = mix(h, z, k);
        a = mix(a, 0.434 + 0.08 * dir + 0.083 * shoulder + 0.14 * n + 0.074 * rib + 0.207 * smoothstep(-0.104, -0.092, endD) - 0.073 * q.x, k);
        dye = mix(dye, 0.52 + 0.19 * dir + 0.19 * q.x, k);
    }
    return vec4(h, a, dye, 0.37);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 6.1275;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 1.728) * drive;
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
