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
    vec2 u = rot(p * 0.773, -0.373);
    float ground = fbm(u * vec2(13.0, 3.2));
    float grain = noise2(26.0 * u);
    float high = 0.075 + 0.19 * ground;
    float dye = 0.12 + ground * 0.19;
    float albedo = 0.24 + 0.21 * ground;
    for (int i = 0; i < 17; i++) {
        float k = float(i);
        float rng = hash21(latticeCell(vec2(k, 31.0)));
        float root = cell(k * 0.618034 + 0.32) * 4.9;
        float crown = 0.91 - 1.6 * rng;
        float size = 0.062 + 0.0094 * k + 0.123 * shape;
        float slope = 0.153 + 0.249 * drive * sin(t + 2.0 * rng + k) - 0.38 * sin(2.12 * k);
        float y = min(1.0, max(0.0, (u.y + 1.6) / (1.6 + crown)));
        float x = u.x - root - slope * y * y - 0.072 * sin(y * 5.0 + k);
        float side = smax(abs(x) - size * (0.19 + 0.15 * (1.0 - y)), u.y - crown, 0.026);
        vec2 q = (u - vec2(root + slope + 0.072 * sin(5.0 + k), crown)) / size;
        q.y *= 1.0 + 0.37 * rng;
        float a = atan(q.y + 0.245 * sin(k), q.x + 0.431 * cos(k) + 0.00001);
        float lobes = pulse(a * 5.0 + 0.82 * q.y);
        float bulb = length(q) - 0.963 - 0.038 * lobes;
        float head = smoothstep(-0.11, 0.14, -bulb);
        float d = smin(side, size * bulb, 0.043);
        float ring = bell(12.0 * cell(y * 5.0));
        float dome = sqrt(max(0.0, 1.0 - dot(q, q)));
        float bead = bell(4.12 * length(q + vec2(0.248, -0.301)));
        float roll = bell(5.94 * x / size);
        float ribs = pulse(83.0 * x + 0.14 * grain);
        float z = 0.206 + 0.028 * k + 0.035 * y + (0.031 * ring + 0.047 * roll + 0.016 * ribs) * (1.0 - head) + 0.169 * dome + 0.016 * head * lobes + 0.022 * grain;
        float mask = smoothstep(-0.004 - 0.58 * px(), 0.015 + 0.5 * px(), -d);
        high = mix(high, z, mask);
        albedo = mix(albedo, 0.377 + 0.123 * roll * (1.0 - head) + 0.31 * dome + 0.198 * bead + 0.1 * grain, mask);
        dye = mix(dye, 0.37 + 0.51 * head - 0.15 * lobes, mask);
    }
    return vec4(high, albedo, dye, 0.66 - 0.46 * dye);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 0.903;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 5.4) * drive;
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
