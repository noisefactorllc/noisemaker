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
    float high = 0.08 + 0.06 * noise2(p * 29.0);
    float dye = 0.19;
    float albedo = 0.3;
    for (int i = 0; i < 9; i++) {
        float k = float(i);
        float seed = hash21(latticeCell(vec2(k, 104.0)));
        float len = 0.566 + 0.425 * seed + 0.216 * bell(k - 8.0);
        vec2 c = vec2(cos(k * 2.4), sin(k * 2.4)) * 0.607 * sqrt(8.0 - k) - vec2(0.28, 0.085);
        vec2 q = rot((p - c) / len, k * 0.92 + 0.265 * drive * sin(t + k));
        q.y *= 1.08 + 0.62 * (1.0 - seed);
        float r = length(q);
        float a = atan(q.y, q.x + 0.00001);
        float f = cell((32.0 / TAU) * a + 2.2 * r + 0.263 * drive * cos(t + r * 4.0));
        float suture = bell(8.97 * (0.5 - abs(f)));
        float edge = smax(0.23 - r, r - 0.78 - 0.29 * shape, 0.091);
        float outline = smax(edge, (abs(f) - 0.48) * 0.19, 0.057);
        float plate = smoothstep(-0.009 - px() / len, 0.026 + px() / len, -outline);
        float hub = bell(14.0 * (r - 0.405));
        float lip = bell(28.0 * (r - 0.3));
        float bridge = smoothstep(-0.04, 0.06, min(0.81 - r, r - 0.24));
        float arch = 0.11 * (1.0 - clamp(r, 0.0, 1.0)) - 0.091 * q.y + 0.031 * sin(3.0 * a);
        float z = 0.18 + 0.052 * k + arch + hub * 0.048 + lip * 0.043 + plate * (0.053 + 0.064 * f) + 0.016 * pulse(64.0 * a + 24.0 * r + 0.53 * drive * cos(t + r * 4.0));
        z -= 0.036 * suture;
        float mask = max(plate, bridge);
        high = mix(high, z, mask);
        dye = mix(dye, seed * 0.63 + 0.29 * hub + 0.12, mask);
        albedo = mix(albedo, 0.47 + plate * 0.178 + 0.137 * lip - 0.127 * q.y + 0.089 * hub, mask);
    }
    return vec4(high, albedo, dye, 0.43 - 0.16 * dye);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 3.741;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 5.184) * drive;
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
