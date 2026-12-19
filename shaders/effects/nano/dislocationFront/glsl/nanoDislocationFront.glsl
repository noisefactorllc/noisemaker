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

float cell(float x) {
    return fract(x + 0.5) - 0.5;
}

float cycle() {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
vec4 specimen(vec2 p, float t, float drive) {
    // Fixed specimen orientation at 0.42 radians.
    vec2 q = mat2(0.9130889403, 0.4077604531, -0.4077604531, 0.9130889403) * p;
    q += vec2(0.076 * drive * cos(t), 0.11 * drive * sin(t));
    float bend = atan(q.y, q.x + 0.00001);
    float r = length(q);
    float shear = exp(-4.4 * abs(q.y)) * (0.24 + 0.79 * shape);
    float vac = 1.0 - smoothstep(0.01, 0.39, r);
    vec2 u = 5.3 * q;
    u.x += bend / TAU + shear * cos(q.x * 4.1);
    u.y *= 2.0 / sqrt(3.0);
    u.y += 0.55 * shear * sin(4.1 * q.x + 0.8 * drive * cos(t));
    float sum = 0.0;
    float gold = 0.0;
    // Convolve each Gaussian site with the pixel footprint, preserving its integral.
    float pitch = 5.3 * (2.0 * (1.0 - 0.080 * drive * cos(t)) / (zoom * fullResolution.y));
    vec2 weight = vec2(1.0) / (vec2(1.0) + (26.0 / 12.0) * pitch * pitch * vec2(1.0, 4.0 / 3.0));
    float peak = sqrt(weight.x * weight.y);
    for (int i = -1; i <= 1; i++) {
        float row = floor(u.y) + float(i);
        float x = u.x - 0.5 * row;
        float atom = hash21(latticeCell(vec2(floor(x + 0.5), row)));
        vec2 d = vec2(cell(x), u.y - row - 0.5);
        float core = peak * exp(-dot(d * weight, d) * 13.0);
        sum += core * (0.62 + 0.31 * atom + 0.31 * shear);
        gold += core * step(0.74, atom);
    }
    float h = (1.0 - vac) * sum;
    return vec4(0.12 + 0.57 * h + 0.12 * shear, 0.15 + 0.56 * h, 0.08 + 0.72 * gold + 0.56 * shear, 0.32);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 1.161;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 4.104) * drive;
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
