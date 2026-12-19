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
    vec2 q = rot(p, -0.36);
    float sand = fbm(q * vec2(10.0, 14.8));
    float breakage = 0.25 * q.y + 0.26 * sin(q.y * 3.3) + 0.15 * sand - q.x - 0.39;
    float stepHeight = smoothstep(-0.031, 0.03, breakage + 0.09 * drive * sin(t));
    q.y += 0.093 * stepHeight + 0.123 * sin(q.x * 1.41) + 0.041 * sand;
    float grid = 5.86 * q.y + 0.096 * sin(3.17 * q.x);
    float row = floor(grid + 0.5);
    float key = hash21(latticeCell(vec2(row, 1.0)));
    float u = 0.883 * q.x + 2.73 * key + drive * 0.22 * sin(row + t) + 0.091 * sand + 0.29 * cell(grid) * (0.5 - key);
    float tag = hash21(latticeCell(vec2(floor(u + 0.5), row)));
    float side = 0.5 - abs(cell(grid));
    float d = smin(side, (0.5 - abs(cell(u))) * 4.83, 0.12);
    float channel = 1.0 - smoothstep(0.0, 0.063 + 0.152 * shape, d);
    float edge = bell(12.0 * (side - 0.135));
    float asperity = edge * noise2(vec2(q.x * 63.0, row)) * noise2(q * 37.0);
    float bevel = bell(23.0 * (breakage + 0.09 * drive * sin(t)));
    float z = 0.328 + 0.196 * stepHeight + 0.172 * tag - 0.126 * channel + 0.048 * sand + 0.151 * asperity + 0.082 * bevel + 0.136 * cell(grid) * (0.31 + key);
    return vec4(z, 0.62 + 0.16 * tag + 0.105 * edge - 0.34 * channel, 0.16 + 0.28 * stepHeight + 0.36 * key + 0.13 * sand, 0.41 + 0.51 * edge);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 5.3535;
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
