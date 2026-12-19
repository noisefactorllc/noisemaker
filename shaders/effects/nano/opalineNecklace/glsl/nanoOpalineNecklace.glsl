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

float bell(float x) {
    return exp(-x * x);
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
    float moss = fbm(p * 4.3);
    float curl = length(rot(p - vec2(0.92, -0.56), 0.58) * vec2(1.4, 1.0));
    float mesh = bell(9.85 * cell(curl * 2.73 + 1.35 * moss + 0.2 * drive * sin(t + p.x)));
    vec4 sheet = vec4(0.09 + 0.101 * moss + 0.088 * mesh, 0.29 + 0.119 * mesh, 0.16, 0.6);
    for (int i = 0; i < 7; i++) {
        float j = float(i);
        float theta = 2.4 * j;
        vec2 pivotF = vec2(1.23 * cos(theta), sin(theta)) * (1.0 - j / 8.0);
        vec2 q = rot(p - pivotF, 0.51 * theta + 0.2 * drive * cos(t + j));
        q.y *= 1.12 + 0.77 * pulse(theta);
        float a = atan(q.y, q.x + 0.00001);
        float radius = 0.72 + 0.287 * cos(1.51 * j) + 0.065 * sin(3.0 * a + theta + drive * sin(t));
        float u = length(q) - radius;
        float countF = 17.0 + floor(6.0 * pulse(1.51 * j));
        float v = cell(a * countF / TAU + j + 0.84 * drive * sin(t + j)) * radius * TAU / countF;
        float w = 0.042 + 0.097 * shape + 0.008 * moss + 0.011 * cos(a * 5.0 + theta);
        float d = smin(abs(u) - 0.036, length(vec2(u, v)) - w, 0.026);
        float h = 0.21 + 0.066 * j + 0.164 * sin(a + 3.6 * j);
        h += 0.12 * sqrt(max(0.0, -d / w));
        float aa = max(1.57 * px(), 0.005);
        float mask = (1.0 - smoothstep(-aa, aa, d)) * smoothstep(0.0, 0.035, h - sheet.x);
        sheet = mix(sheet, vec4(h, 0.551 + 0.144 * cos(a * 3.0) + 0.169 * sin(a + 3.6 * j), 0.51 + 0.37 * sin(a + j), 0.31), mask);
    }
    return sheet;
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 4.3215;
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
