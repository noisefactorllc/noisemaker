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
    vec2 q = rot(p + vec2(0.36, 0.26), 0.238 * drive * cos(t));
    float r = length(q) / (0.937 + 0.036 * drive * sin(t));
    float dome = sqrt(max(0.0, 1.0 - r * r));
    vec2 uv = q / (0.54 + 0.49 * dome);
    float grit = fbm(6.7 * uv);
    float pit = bell((noise2(13.0 * uv) - 0.36) * 5.3);
    vec2 back = rot(q - vec2(1.36, 0.956), 0.085 * drive * sin(t + 2.5));
    float ridge = pulse(18.0 * atan(back.y, back.x + 0.00001));
    float bead = sqrt(max(0.0, 0.65 - dot(back, back) + 0.096 * ridge));
    float body = smoothstep(-0.016, 0.026, 1.0 - r + (grit - 0.5) * 0.08);
    float high = mix(0.079 + 0.098 * grit + 0.233 * bead, 0.3 + dome * 0.328 + 0.051 * grit - 0.031 * pit, body);
    float dye = 0.27 + body * 0.38;
    float albedo = 0.22 + 0.24 * body + 0.096 * grit - 0.106 * pit + 0.318 * dome + 0.18 * bead;
    for (int i = 0; i < 26; i++) {
        float k = float(i);
        float rh = sqrt((k + 0.5) / 26.0);
        vec2 v = rot(q, 2.39996 * k);
        float s = (0.08 + 0.18 * rh) * (0.63 + shape + drive * 0.18 * sin(k * 0.95 + t));
        vec2 root = vec2(0.94 * rh, 0.0);
        vec2 tip = root + vec2(s, drive * 0.028 * cos(2.0 * k + t));
        float h = clamp(dot(v - root, tip - root) / dot(tip - root, tip - root), 0.0, 1.0);
        float d = seg(v, root, tip);
        float radius = 0.007 + 0.101 * (1.0 - h) * (1.0 - h);
        float z = 0.315 + 0.327 * sqrt(1.0 - rh * rh) + 0.141 * h + 0.049 * bell(d / radius);
        float mask = smoothstep(-0.007 - 0.75 * px(), 0.011 + 0.5 * px(), radius - d);
        float blend = mask * smoothstep(-0.044, 0.024, z - high);
        high = mix(high, smax(high, z, 0.026), blend);
        albedo = mix(albedo, 0.438 + 0.216 * dome + 0.186 * h + 0.083 * bell(d / radius), blend);
        dye = mix(dye, 0.72 + 0.24 * h, blend);
    }
    return vec4(high, albedo, dye, 0.45 + 0.33 * grit);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 4.4505;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 0.648) * drive;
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
