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
    vec2 v = rot(p, 0.54);
    float grit = fbm(v * 17.0);
    float h = 0.068 + 0.169 * grit;
    float a = 0.16 + 0.24 * grit;
    float dye = 0.16;
    for (int i = 0; i < 5; i++) {
        float j = float(i);
        float wobble = drive * sin(t + 2.4 * j);
        vec2 q = rot(v - vec2(1.13 * cos(j * 2.32), 0.69 * sin(j * 4.13)), 2.49 * j + 0.08 * wobble);
        if (i == 4) { q = rot(v + vec2(0.24, 0.119), -0.895 + 0.21 * wobble) * 0.94; }
        float w = 0.108 + 0.27 * shape + (0.42 + 0.065 * wobble) * q.y * q.y;
        float stream = (q.x + 0.089 * sin(q.y * 3.991 + wobble + j) + 0.04 * drive * sin(t - 4.72 * q.y + j) + 0.012 * grit) / w;
        float n = floor(11.1 * stream + 0.5);
        float rnd = hash21(latticeCell(vec2(n, j)));
        float sideCut = smoothstep(0.091 + 4.0 * px(), 0.335 + 6.0 * px(), w);
        float vside = mix(0.294, abs(cell(11.1 * stream)), sideCut);
        float top = 0.83 - 0.389 * stream * stream + 0.36 * rnd + 0.095 * drive * sin(t + n + j);
        float z = 0.286 + j * 0.111 + 0.113 * mix(0.5, rnd, sideCut) + 0.075 * (1.0 - stream * stream) - 0.068 * vside;
        float d = max(abs(stream) - 1.0, abs(q.y) - top + 0.095 * vside);
        float k = smoothstep(-0.015, 0.015, -d) * smoothstep(-0.013, 0.013, z - h);
        h = mix(h, z, k);
        a = mix(a, 0.414 + 0.31 * mix(0.5, rnd, sideCut) - 0.22 * vside + 0.067 * q.y + 0.11 * pulse(25.1 * q.y + grit + j), k);
        dye = mix(dye, 0.22 + 0.48 * abs(q.y) + 0.18 * rnd, k);
    }
    return vec4(h, a, dye, 0.36 + 0.21 * grit);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 0.0;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 6.048) * drive;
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
