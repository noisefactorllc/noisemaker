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
    vec2 q = rot(p, -0.61) * vec2(1.057, 1.346);
    q += 0.18 * vec2(noise2(1.3 * q), noise2(1.6 * q + vec2(5.0)));
    float ground = 0.054 + 0.078 * fbm(8.0 * q);
    vec4 sheet = vec4(ground, 0.27, 0.12, 0.61);
    float frontZ = 0.0;
    vec2 corner = floor(q);
    for (int i = -1; i < 2; i++) {
        for (int j = -1; j < 2; j++) {
            vec2 id = corner + vec2(float(i), float(j));
            float r = hash21(latticeCell(id));
            vec2 uv = q - id - vec2(0.41 + 0.13 * r, 0.41 + 0.2 * hash21(latticeCell(id + vec2(17.0))));
            float w = 0.373 + 0.176 * r - 0.039 * drive * cos(t + r * TAU);
            float z = 0.4 + 0.43 * hash21(latticeCell(id - vec2(8.0)));
            float tip = length(uv);
            float a = atan(uv.y, uv.x + 0.00001) + r * TAU + 0.12 * drive * sin(t + 3.8 * r);
            float ports = 3.0 + floor(r * 5.9);
            float b = cell(a * ports / TAU) * TAU / ports;
            float reliefN = noise2(uv * 8.13 + id);
            float radius = (0.066 + 0.171 * shape + 0.059 * drive * cos(t + r * TAU)) * w;
            float hole = 0.076 * (reliefN - 0.52) + smin(length(vec2(tip * cos(b) - w * 0.51, tip * sin(b))), tip, 0.031) - radius;
            float dark = 1.0 - smoothstep(-0.048, 0.012, hole);
            float side = length(vec2(uv.x, max(uv.y, min(0.0, uv.y + (0.396 + 0.112 * drive * sin(t + 4.8 * r)) * z))));
            float wall = 1.0 - smoothstep(w - 0.021, w + 0.012, side);
            float face = 1.0 - smoothstep(w - 0.072, w, tip);
            float h = z + 0.051 * bell((tip - w * 0.83) / 0.052) - 0.134 * dark - 0.14 * (1.0 - face);
            float mask = wall * smoothstep(0.0, 0.018, z - frontZ);
            frontZ = mix(frontZ, z, mask);
            sheet = mix(sheet, vec4(h, 0.267 + 0.406 * face - 0.367 * dark + 0.162 * reliefN, 0.26 + 0.53 * r, 0.49), mask);
        }
    }
    return sheet;
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    vec2 p = rot(q, -rotation * PI / 180.0) / zoom;
    float arrival = 2.76 * p.y + 0.87 * p.x;
    float localPhase = t - arrival + 0.63 * sin(t - arrival + 0.9);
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
