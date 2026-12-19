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

float cycle() {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
vec4 specimen(vec2 p, float t, float drive) {
    vec2 q = rot(p * 1.45, 0.35);
    float z = 0.96;
    float grout = fbm(q * 3.0);
    float clump = 0.0;
    for (int i = 0; i < 26; i++) {
        vec3 v = vec3(q * 1.58, z * 4.9);
        v += 0.26 * cos(v.zxy + vec3(sin(t), 0.63 * cos(2.0 * t + 0.41), 0.2) * drive);
        v += 0.17 * sin(v.yzx * 2.6);
        vec3 delta = fract(v + vec3(0.5)) - vec3(0.5);
        float voids = length(delta) - 0.48 - shape * 0.34 - 0.049 * drive * sin(t - 2.9 * z);
        float ceilingZ = z - 0.71 + 0.21 * sin(v.y * 0.79 + 0.24 * v.x) + 0.08 * grout;
        float coarse = smax(-voids * 0.145, ceilingZ, 0.015);
        vec3 b = fract(v * 4.45) - vec3(0.5);
        clump = length(b);
        float d = smax(coarse, (0.26 - clump) * 0.041, 0.016);
        if (d < 0.001 || z < 0.05) { break; }
        z -= 0.72 * d;
    }
    return vec4(z, 0.34 + 0.32 * grout + 0.17 * clump, 0.12 + z * 0.9, 0.91);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    vec2 p = rot(q, -rotation * PI / 180.0) / zoom;
    float arrival = 2.7 * p.x - 2.1 * p.y + noise2(1.5 * p);
    float localPhase = t - arrival + 0.28 * sin(2.0 * t - 0.71 * arrival);
    vec4 surface = specimen(p, localPhase, drive);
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
