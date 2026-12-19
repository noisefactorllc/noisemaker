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

float box2(vec2 p, vec2 b) {
    vec2 q = abs(p) - b;
    return length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0);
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
    vec2 v = rot(p, -0.55);
    v.x -= 0.29 * v.y;
    v.y *= 1.22;
    float grit = fbm(v * 10.0);
    float h = 0.08 + 0.17 * grit;
    float a = 0.27;
    float dye = 0.14;
    for (int i = 0; i < 7; i++) {
        float j = float(i);
        vec2 mid = vec2(cos(j * 2.41), sin(j * 2.41)) * vec2(1.45, 1.24);
        if (i == 6) { mid = vec2(-0.03, -0.19); }
        float rise = drive * sin(t + j);
        vec2 q = rot(v - mid, 0.297 * j + 0.104 * rise);
        float scl = 0.537 + 0.059 * j + 0.045 * rise;
        q /= scl;
        q += vec2(0.023 * grit, 0.026 * pulse(12.0 * q.x + 1.73 * grit) * grit);
        float r = box2(q, vec2(0.973, 0.881 + 0.158 * sin(j))) + 0.95;
        float steps = (1.0 - r) * (4.1 + 7.87 * shape) - 0.19 * q.x * q.y + 0.431 * rise;
        float ledge = fract(steps);
        ledge -= smoothstep(1.0 - clamp(px() * 12.0, 0.029, 0.26), 1.0, ledge);
        float ridged = 0.055 * (ledge - 0.51) + 0.036 * bell(9.0 * (ledge - 0.79));
        float z = 0.186 + j * 0.048 + 0.395 * r + ridged + 0.109 * q.x + 0.052 * rise;
        float aa = max(0.006, 1.131 * px() / scl);
        float border = smoothstep(-aa, aa, 0.986 - r);
        float k = border * smoothstep(-0.006, 0.006, z + 0.281 * smoothstep(0.62, 0.8, j / 6.0) - h);
        h = mix(h, z, k);
        a = mix(a, (0.28 + 0.31 * ledge + 0.18 * grit + 0.124 * q.y) * (0.36 + 0.64 * r), k);
        dye = mix(dye, 0.19 + 0.62 * pulse(2.51 * (steps - ledge) + j + 0.7 * rise), k);
    }
    return vec4(h, a, dye, 0.27);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 5.289;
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
