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

float smax(float a, float b, float k) {
    return -smin(-a, -b, k);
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
    float grit = fbm(7.0 * p);
    vec2 bed = rot(p, 0.55);
    float trough = cell(bed.y * 1.23);
    float scales = bell(4.2 * trough) * (0.107 + 0.04 * pulse(bed.x * 53.0));
    float high = 0.08 + 0.12 * grit + scales;
    float localStain = 0.15;
    float albedo = 0.27 + 0.13 * grit + scales;
    for (int i = 0; i < 5; i++) {
        float k = float(i);
        float seed = hash21(latticeCell(vec2(k, 13.0)));
        vec2 q = rot(p, -0.62 + 0.25 * cos(4.4 * k) + 0.11 * drive * sin(t + k));
        q -= vec2(0.75 * sin(9.0 * k) + drive * 0.325 * cos(t + 1.4 * k), 0.53 * (k - 2.0) + 0.06 * seed);
        float x = q.x * (0.5 + 0.17 * seed);
        float y = q.y + 0.14 * x * x - 0.035 * sin(x * 3.7);
        float width = (0.21 + 0.18 * shape) * max(0.0, 1.0 - x * x);
        float boundary = smax(abs(y) - width, abs(x) - 0.98, 0.043);
        float rim = bell((boundary + 0.028) * 95.0);
        float keel = bell(35.0 * y);
        float rail = bell(107.0 * (abs(y) - 0.038));
        float bar = x * 33.0 - abs(y) * 6.4 * x;
        float pits = length(vec2(cell(bar) * 1.35, cell(abs(y) * 23.0)));
        float pore = bell(3.1 * pits) * smoothstep(0.043, 0.071, abs(y)) * (1.0 - rim);
        float convex = sqrt(max(0.0, (-boundary) * 3.0));
        float undercut = bell(65.0 * (boundary + 0.066));
        float z = 0.252 + 0.104 * k + 0.129 * convex + 0.051 * keel + 0.023 * rail - 0.061 * pore + 0.033 * rim - 0.021 * undercut - 0.043 * x;
        float mask = smoothstep(-0.67 * px(), 0.021 + 0.5 * px(), -boundary) * smoothstep(0.0, 0.061, 1.0 - abs(x));
        high = mix(high, z, mask);
        localStain = mix(localStain, 0.2 + 0.63 * seed + 0.11 * rail, mask);
        albedo = mix(albedo, 0.598 + 0.148 * keel - 0.25 * pore + 0.125 * convex - 0.41 * y - 0.069 * undercut, mask);
    }
    return vec4(high, albedo, localStain, 0.38 + grit * 0.22);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 0.4515;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 3.24) * drive;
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
