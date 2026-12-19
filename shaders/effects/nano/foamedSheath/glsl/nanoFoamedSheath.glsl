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

float bell(float x) {
    return exp(-x * x);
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
    vec2 q = rot(p, 0.59);
    float bend = 0.157 * sin(2.44 * q.x + drive * sin(t));
    float y = (q.y + bend) / (0.707 + 0.085 * cos(q.x * 3.9));
    float axial = sqrt(max(0.0, 1.0 - y * y));
    float theta = atan(y, max(axial, 0.003));
    vec2 uv = vec2(4.71 * q.x, 4.19 * theta + 1.38 * q.x + 0.64 * drive * cos(t));
    float film = fbm(uv * 2.8);
    uv += 0.292 * vec2(sin(uv.y), cos(uv.x)) + vec2(0.152 * film);
    float voids = 0.0;
    float lips = 0.0;
    float salt = 0.0;
    for (int i = -1; i < 2; i++) {
        for (int j = -1; j < 2; j++) {
            vec2 id = floor(uv) + vec2(float(i), float(j));
            float seed = hash21(latticeCell(id));
            vec2 c = id + vec2(0.21) + 0.58 * vec2(seed, hash21(latticeCell(id + vec2(7.0))));
            float d = length(uv - c) - (0.124 + 0.235 * shape + 0.065 * drive * sin(t + seed * TAU)) * (0.53 + seed);
            voids = smax(voids, 1.0 - smoothstep(-0.144, 0.05, d), 0.018);
            lips += bell(d * 13.6);
            salt += seed * bell(d * 3.7);
        }
    }
    float h = 0.233 + 0.448 * axial + 0.062 * film + 0.026 * lips - 0.102 * voids;
    float m = 1.0 - smoothstep(0.99, 1.01, abs(y));
    float base = 0.093 + 0.073 * noise2(q * vec2(2.42, 19.2)) + 0.091 * bell(11.61 * cell(q.y * 3.17 + 0.51 * sin(q.x * 3.11 + drive * sin(t))));
    return vec4(mix(base, h, m), mix(0.44, 0.527 + 0.175 * axial - 0.376 * voids, m), 0.2 + m * 0.47 * salt, 0.58);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 2.193;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 4.104) * drive;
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
