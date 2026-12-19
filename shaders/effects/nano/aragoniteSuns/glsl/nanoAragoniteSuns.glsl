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
    vec2 q = rot(p, 0.28);
    float grit = fbm(q * 24.0);
    float h = 0.084 + 0.114 * grit;
    float a = 0.23;
    float dye = 0.08;
    for (int i = 0; i < 6; i++) {
        float j = float(i);
        vec2 pos = vec2(1.45 * cos(j * 2.53), 1.06 * sin(j * 2.53));
        if (i == 5) { pos = vec2(-0.31, -0.17); }
        vec2 v = q - pos;
        float r = length(v);
        r *= 1.0 + 0.105 * drive * cos(t + j + 1.81 * r);
        float phi = atan(v.y, v.x + 0.00001);
        float rad = phi + 0.12 * r * r + 0.047 * drive * sin(t + r * 2.91 + j);
        float fade = smoothstep(0.066 + 7.0 * px(), 0.387 + 9.0 * px(), r);
        float fiber = mix(grit, pulse(97.0 * rad + 1.25 * sin(23.0 * rad)), fade);
        float vein = pulse(31.0 * rad + 0.651 * sin(7.0 * phi + j) + 0.614 * grit);
        float tear = smoothstep(0.74, 1.0, vein) * smoothstep(0.11, 0.79, r);
        float shell = pulse(31.0 * r + 0.84 * fade * sin(7.0 * phi) + 0.37 * grit + drive * cos(t));
        float z = 0.738 + 0.025 * j - 0.456 * r - 0.174 * bell(10.0 * r) - shape * 0.19 * tear;
        z += 0.015 * fiber + 0.022 * shell + 0.015 * grit;
        float k = smoothstep(-0.02, 0.02, z - h);
        h = mix(h, z, k);
        a = mix(a, 0.293 + 0.216 * fiber + 0.156 * shell + 0.084 * grit + 0.19 * z - 0.21 * tear, k);
        dye = mix(dye, 0.17 + 0.29 * r + 0.08 * j + 0.13 * shell, k);
    }
    return vec4(h, a, dye, 0.62);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 5.934;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 0.216) * drive;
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
