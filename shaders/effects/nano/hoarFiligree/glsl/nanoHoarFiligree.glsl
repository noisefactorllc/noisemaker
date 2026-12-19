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

const float TAU = 6.28318530718;
const float PI = 3.14159265359;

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
    float grit = fbm(p * 15.0);
    float h = 0.068 + 0.178 * grit;
    float a = 0.13 + 0.22 * grit;
    float dye = 0.1;
    for (int i = 0; i < 4; i++) {
        float n = float(i);
        vec2 q = p - vec2(cos(n * 2.14), sin(n * 2.14)) * vec2(1.51, 1.03);
        if (i == 3) { q = (p + vec2(0.428, -0.337)) * vec2(0.71, 1.24); }
        float r = length(q);
        float phi = atan(q.y, q.x + 0.00001) + 0.36 * n + 0.081 * drive * sin(t + n);
        float ang = cell(phi * 6.0 / TAU) * TAU / 6.0;
        float radial = cos(phi - ang + n * 2.33);
        float defect = smoothstep(0.11, 0.89, r) * (0.036 * grit + 0.139 * radial);
        r += defect;
        vec2 v = vec2(cos(ang), abs(sin(ang))) * r;
        float arm = 1.117 + 0.199 * radial + 0.137 * drive * cos(t + n * 2.36 + radial);
        float d = max(v.y - 0.054 + 0.029 * r, v.x - arm);
        float pointD = max(abs(v.x - arm * 0.79) * 0.43 + v.y, 0.0);
        d = smin(d, pointD - 0.069, 0.017);
        for (int j = 0; j < 7; j++) {
            float f = float(j);
            float base = (0.148 + 0.136 * f) * (0.564 + 0.378 * arm);
            float span = (0.213 + 0.217 * shape - 0.035 * f + 0.114 * sin(4.6 * f + n + radial)) * arm;
            vec2 u = rot(v - vec2(base, 0.0), -PI / 3.0);
            float tuft = 0.015 * pulse(83.0 * (u.x - 0.81 * abs(u.y)) + 0.779 * grit);
            float leaf = max(abs(u.y) - 0.02 - tuft + 0.025 * u.x, max(-u.x, u.x - span));
            d = smin(d, leaf, 0.013);
        }
        float aa = max(0.002, 0.792 * px());
        float k = smoothstep(-aa, aa, -d);
        float z = 0.29 + 0.15 * n - 0.076 * r - 1.916 * d + 0.052 * radial * r;
        h = mix(h, z, k);
        a = mix(a, 0.439 + 0.237 * grit - 0.087 * r - 2.21 * d, k);
        dye = mix(dye, 0.24 + 0.51 * r, k);
    }
    return vec4(h, a, dye, 0.48);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 4.386;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 2.16) * drive;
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
