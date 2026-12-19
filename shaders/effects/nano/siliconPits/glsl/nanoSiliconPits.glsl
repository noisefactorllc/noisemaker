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

float cycle() {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
vec4 specimen(vec2 p, float t, float drive) {
    vec2 q = rot(p, 0.628) * vec2(1.54, 2.31);
    float grain = fbm(q * 15.0);
    float field = noise2(q * 0.66);
    float pit = 0.0;
    float dye = 0.0;
    float tone = 0.0;
    for (int i = 0; i < 9; i++) {
        float n = float(i);
        vec2 id = floor(q) + vec2(floor(n / 3.0) - 1.0, n - 3.0 * floor(n / 3.0) - 1.0);
        float rnd = hash21(latticeCell(id));
        float shiftY = hash21(latticeCell(id + vec2(7.0, 32.0)));
        vec2 v = q - id - vec2(0.17) - 0.64 * vec2(rnd, shiftY);
        float width = 0.177 + 0.341 * rnd + 0.204 * shape + 0.113 * drive * sin(t + id.y - 3.4 * rnd);
        float d = box2(v, vec2(width)) + 0.019 * (grain - 0.5);
        float exposure = max(0.0, -d);
        if (exposure > pit) {
            pit = exposure;
            dye = shiftY;
            tone = 0.371 + 0.18 * v.x / width + 0.11 * v.y / width;
        }
    }
    float k = smoothstep(0.0, 0.026, pit);
    float grooves = fract(13.0 * pit + 0.076 * grain);
    grooves -= smoothstep(1.0 - clamp(19.0 * px(), 0.071, 0.31), 1.0, grooves);
    float h = 0.835 - 0.93 * pit + k * 0.014 * grooves + 0.015 * grain + 0.018 * field;
    float a = mix(0.579 + 0.18 * field + 0.107 * grain, tone + 0.18 * grooves, k);
    return vec4(h, a, mix(0.55, 0.21 + 0.63 * dye, k), 0.15 + 0.3 * grain);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 1.9995;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 1.512) * drive;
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
