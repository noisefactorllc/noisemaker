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

float smax(float a, float b, float k) {
    return -smin(-a, -b, k);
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
    vec2 q = rot(p, -0.31);
    float fleck = fbm(p * 8.2);
    float x = q.x - 0.178 * drive * sin(t);
    float opening = smoothstep(-1.36, 1.03, x + shape - 0.4);
    float w = (0.24 + shape * 0.47) * opening + 0.024;
    float v = q.y + 0.193 * sin(3.01 * x) + 0.202 * (fleck - 0.5);
    float slit = w - abs(v);
    float branch = w * 0.34 - abs(v - 0.79 * x + 0.27);
    float d = smax(slit, min(branch, x - 0.34), 0.116);
    float skin = 1.0 - smoothstep(-0.032, 0.027, d);
    float ridge = bell(d * 12.12);
    vec4 sheet = vec4(0.113 + 0.139 * fleck, 0.32, 0.22, 0.64);
    for (int i = 0; i < 4; i++) {
        float j = float(i);
        float u = x * (4.49 + j * 1.69) - v * cos(j * 2.37) * 1.63;
        u += 0.199 * sin(6.26 * v + 3.4 * j + 0.97 * drive * cos(t)) + 0.224 * fleck + 0.63 * sin(2.91 * x + j);
        float r = hash21(latticeCell(vec2(floor(u + 0.5), j)));
        float neck = abs(cell(u)) - (0.058 + 0.127 * r + 0.157 * ridge);
        float depth = 0.201 + 0.049 * j + 0.063 * r + 0.159 * ridge + 0.146 * sqrt(max(0.0, -neck));
        sheet = mix(sheet, vec4(depth, 0.59 + 0.21 * r, 0.71 + 0.21 * r, 0.46), 1.0 - smoothstep(-0.078, 0.078, neck));
    }
    float wall = 0.399 + 0.079 * fleck + 0.156 * ridge + 0.041 * v + 0.096 * cos(v * 6.36 - 0.79 * x) + 0.143 * smoothstep(0.11, 0.52, -d);
    return mix(sheet, vec4(wall, 0.408 + 0.194 * fleck + 0.141 * ridge, 0.22 + 0.44 * ridge, 0.71), skin);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 6.192;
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
