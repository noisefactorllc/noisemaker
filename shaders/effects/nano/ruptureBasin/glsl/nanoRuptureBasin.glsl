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

float bell(float x) {
    return exp(-x * x);
}

float cycle() {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
vec4 specimen(vec2 p, float t, float drive) {
    vec2 q = rot(p, 0.62);
    float veil = fbm(q * 6.7);
    q.y *= 1.0 + 0.34 * sin(1.9 * q.x);
    q += vec2(0.09 * veil, 0.06 * noise2(q * 9.0));
    q *= vec2(3.5, 2.3 + 2.35 * shape);
    float d = 1.8;
    float d2 = 2.0;
    float dye = 0.0;
    for (int j = -1; j < 2; j++) {
        for (int i = -1; i < 2; i++) {
            vec2 id = floor(q) + vec2(float(i), float(j));
            float seed = hash21(latticeCell(id));
            vec2 delta = q - id - vec2(0.12) - 0.76 * vec2(seed, hash21(latticeCell(id + vec2(46.0))));
            delta += 0.12 * drive * vec2(cos(t + 38.2 * seed), sin(t + 22.4 * seed));
            float v = length(delta);
            d2 = min(d2, max(v, d));
            if (v < d) { d = v; dye = seed; }
        }
    }
    float rim = exp(-3.7 * abs(d2 - d));
    float inclusion = bell(d * 11.0) * smoothstep(0.53, 0.8, dye);
    float h = 0.13 + 0.32 * sqrt(rim) + 0.11 * cos(1.7 * q.x + q.y) + 0.044 * sin(t + q.y) + 0.14 * d + 0.21 * veil + 0.25 * inclusion;
    return vec4(h, 0.25 + 0.39 * veil + 0.14 * rim, 0.25 + 0.63 * dye, 0.68);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 4.386;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 0.0) * drive;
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
