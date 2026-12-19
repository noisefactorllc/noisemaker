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

float box2(vec2 p, vec2 b) {
    vec2 q = abs(p) - b;
    return length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0);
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
    vec2 r = rot(p, 0.376);
    float grit = fbm(r * 12.0);
    float h = 0.056 + 0.199 * grit;
    float a = 0.21;
    float dye = 0.32;
    for (int i = 0; i < 16; i++) {
        float j = float(i);
        float f = fract(j * 0.618034);
        float sizeF = 0.302 + 0.399 * fract(0.32 * j + 0.703);
        float swing = drive * sin(t + 2.47 * j);
        vec2 pos = vec2(3.53 * f - 1.83, 0.92 * sin(2.626 * j + 2.46));
        vec2 q = rot(r - pos, 0.419 * sin(2.47 * j) + 0.135 * swing) / sizeF;
        q.x -= 0.219 * q.y;
        q.y *= 1.52;
        float side = max(0.0, max((-q.x - 0.86) / 0.55, (-q.y - 0.86) / 0.772));
        float d = max(max(-q.x - 1.41, -q.y - 1.632), max(q.x, q.y) - 0.86);
        d = max(d, abs(0.772 * q.x - 0.55 * q.y) - 1.137);
        float cap = 1.0 - smoothstep(0.0, 0.032, side);
        float inset = box2(q - vec2(0.15 * swing, 0.12), vec2(0.466 + 0.109 * swing));
        float pit = min(0.35, max(0.0, -inset));
        float stairs = pulse(51.131 * pit + 0.18 * grit);
        float facet = 0.154 - 0.817 * shape * pit + 0.017 * stairs - side * 0.56;
        float z = 0.307 + 0.031 * j + 0.36 * facet + 0.056 * q.x + 0.043 * swing;
        float aa = max(0.014, 1.01 * px() / sizeF);
        float k = smoothstep(-aa, aa, -d) * smoothstep(-0.005, 0.005, z - h);
        h = mix(h, z, k);
        a = mix(a, 0.251 + 0.198 * f + 0.21 * facet + 0.076 * grit - 0.391 * pit + 0.246 * cap + 0.097 * q.x, k);
        dye = mix(dye, 0.19 + 0.47 * f + 0.81 * pit, k);
    }
    return vec4(h, a, dye, 0.46);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 5.289;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 1.296) * drive;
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
