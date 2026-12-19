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

float smax(float a, float b, float k) {
    return -smin(-a, -b, k);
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
    vec2 q = p + vec2(0.196, -0.057);
    float n = fbm(p * 9.1);
    float r = length(q);
    float core = sqrt(max(0.0, 0.27 - r * r));
    float m = smoothstep(-0.012, 0.016, 0.52 - r + 0.029 * (n - 0.5));
    float pitting = bell(6.0 * (noise2(q * 18.0) - 0.54));
    float high = mix(0.06 + 0.21 * n, 0.366 + 0.457 * core + 0.051 * n - 0.037 * pitting, m);
    float dye = 0.15 + 0.47 * m;
    float albedo = 0.26 + 0.34 * m + 0.17 * n;
    for (int i = 0; i < 4; i++) {
        float k = float(i);
        float opening = 0.17 + 0.413 * shape + 0.183 * drive * sin(k + t);
        vec2 u = rot(q, k * PI * 0.5 - 0.36);
        float a = atan(u.y, u.x + 0.00001) + PI;
        float arclen = (a - 0.38) / 4.61;
        float twist = 0.28 + 0.72 * pulse(11.53 * arclen + 1.369 * k - drive * sin(t));
        float breadth = 0.031 + 0.103 * twist + 0.093 * bell(13.0 * (arclen - 0.918));
        float v = r - (0.34 + opening * arclen + 0.51 * arclen * arclen + 0.024 * cos(4.0 * a + k));
        float side = smax(abs(v) - breadth, max(-arclen, arclen - 1.0), 0.122);
        float bias = sin(6.0 * arclen + k + 0.45 * drive * cos(t));
        float h = 0.54 + 0.12 * bias + 0.059 * bell(15.0 * arclen) + clamp(v, -0.2, 0.2) * 0.81 * bias + 0.043 * bell(47.0 * (side + 0.019)) + 0.014 * pulse(v * 178.0) + 0.09 * bell(v / breadth);
        float edge = smoothstep(-0.005 - 0.75 * px(), 0.014 + 0.88 * px(), -side);
        float take = edge * smoothstep(-0.022, 0.025, h - high);
        high = mix(high, h, take);
        albedo = mix(albedo, 0.487 + 0.17 * arclen + 0.159 * twist + 0.114 * n, take);
        dye = mix(dye, 0.49 + 0.24 * bias, take);
    }
    return vec4(high, albedo, dye, n * 0.5 + 0.15);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 1.3545;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 2.376) * drive;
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
