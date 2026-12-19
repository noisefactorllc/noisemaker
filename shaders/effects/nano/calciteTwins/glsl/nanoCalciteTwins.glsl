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

float pulse(float x) {
    return 0.5 + 0.5 * cos(x);
}

float cycle() {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
vec4 specimen(vec2 p, float t, float drive) {
    vec2 w = rot(p, -0.32);
    float fines = fbm(w * vec2(12.0, 34.0));
    float h = 0.093 + 0.19 * fines;
    float a = 0.27 + 0.21 * fines;
    float dye = 0.18;
    for (int i = 0; i < 15; i++) {
        float j = float(i);
        float s = fract(0.754877 * j);
        float pair = floor(0.5 * j);
        float dir = 1.0 - 4.0 * fract(0.5 * j);
        float phaseK = drive * cos(t + 1.25 * pair);
        vec2 pos = vec2(fract(0.618 * pair + 0.12) * 3.6 - 1.8, sin(2.3 * pair) * 0.8);
        vec2 q = rot(w - pos, -0.36 + 0.18 * pair);
        q.x = q.x * dir - 0.12 - 0.28 * shape - 0.136 * phaseK;
        q.y -= 0.18 * dir;
        vec2 rh = vec2(q.x + 0.56 * q.y, q.y - 0.21 * q.x);
        vec2 b = vec2(0.456, 0.287) * (0.72 + 0.65 * s + 0.13 * phaseK);
        float sideT = max(0.0, max((rh.x - b.x) / 0.227, (-rh.y - b.y) / 0.34));
        float d = max(max(rh.x - b.x - 0.227, -rh.y - b.y - 0.34), max(-rh.x - b.x, rh.y - b.y));
        d = max(d, (abs(0.34 * rh.x + 0.227 * rh.y) - 0.34 * b.x - 0.227 * b.y) * 2.44);
        float plate = 1.0 - smoothstep(0.0, 0.032, sideT);
        float lamella = pulse(TAU * ((8.43 + 7.01 * s) * rh.x + 0.094 * fines + 0.33 * phaseK));
        float chip = 0.009 * smoothstep(0.38, 0.76, fines);
        d += chip;
        float chipFace = smoothstep(-0.073, -0.032, d);
        float z = 0.39 + 0.029 * j - 0.217 * sideT + 0.006 * lamella + 0.059 * s + 0.054 * rh.x - 0.039 * chipFace;
        float k = smoothstep(-0.008, 0.008, -d) * smoothstep(-0.01, 0.01, z - h);
        h = mix(h, z, k);
        a = mix(a, 0.243 + 0.173 * s + 0.094 * lamella + 0.261 * plate + 0.124 * q.x + 0.096 * chipFace, k);
        dye = mix(dye, 0.49 + 0.31 * dir + 0.16 * q.x, k);
    }
    return vec4(h, a, dye, 0.36 + 0.28 * fines);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 4.515;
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
