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

float smin(float a, float b, float k) {
    float h = clamp(0.5 + 0.5 * (b - a) / max(k, 0.00001), 0.0, 1.0);
    return mix(b, a, h) - k * h * (1.0 - h);
}

float seg(vec2 p, vec2 a, vec2 b) {
    vec2 d = b - a;
    return length(p - a - d * clamp(dot(p - a, d) / max(0.0000001, dot(d, d)), 0.0, 1.0));
}

float bell(float x) {
    return exp(-x * x);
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
    vec2 st = p * 5.4;
    float grit = fbm(17.0 * p);
    float nearD = 1.0;
    float tone = 0.0;
    for (int i = 0; i < 9; i++) {
        float fi = float(i);
        vec2 id = floor(st) + vec2(floor(fi / 3.0) - 1.0, fi - floor(fi / 3.0) * 3.0 - 1.0);
        vec2 delta = st - id - vec2(0.16) - vec2(hash21(latticeCell(id)), hash21(latticeCell(id + vec2(34.0, 2.0)))) * 0.68;
        float z = dot(delta, delta);
        if (z < nearD) { nearD = z; tone = hash21(latticeCell(id)); }
    }
    float h = 0.211 + 0.12 * grit + 0.16 * tone - 0.19 * nearD;
    float a = 0.25 + 0.29 * tone + 0.12 * grit;
    float dye = 0.19 + 0.27 * tone;
    for (int i = 0; i < 12; i++) {
        float j = float(i);
        float seedX = fract(0.437 + 0.618 * j);
        vec2 q = rot(p - vec2(seedX * 3.2 - 1.67, 0.6 * sin(3.9 * j)), 1.73 * j - 0.23);
        float sway = 0.125 * drive * sin(j + t);
        vec2 turn = vec2(0.43 + 0.32 * seedX, 0.29 + sway);
        vec2 root = vec2(-0.882, 0.097 - sway);
        vec2 endW = vec2(0.74 + sway, 0.92 + 0.146 * drive * cos(t + j));
        vec2 neck = vec2(-0.41, -0.063 + 0.47 * sway);
        float stem = smin(seg(q, root, neck), seg(q, neck, turn), 0.027);
        float d = smin(stem, seg(q, turn, endW), 0.026);
        float heel = length(q - root);
        d = smin(d, heel - 0.031, 0.064);
        float width = 0.005 + 0.031 * shape + 0.021 * seedX;
        float cap = sqrt(max(0.0, 1.0 - max(d, 0.0) * max(d, 0.0) / (width * width)));
        float aa = max(0.003, 0.77 * px());
        float k = smoothstep(-aa, aa, width - d);
        float z = 0.326 + j * 0.037 + 0.074 * cap + 0.137 * q.x + 0.193 * sway * q.y + 0.042 * bell(heel * 18.0);
        k *= smoothstep(-0.028, 0.013, z - h);
        h = mix(h, z, k);
        a = mix(a, 0.47 + 0.31 * cap + 0.088 * seedX - 0.053 * pulse(q.x * 79.0 + 3.81 * sway), k);
        dye = mix(dye, 0.78 + 0.082 * q.x, k);
    }
    return vec4(h, a, dye, grit);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 1.677;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 2.592) * drive;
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
