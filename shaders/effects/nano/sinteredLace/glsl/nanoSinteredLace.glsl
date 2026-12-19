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

float pulse(float x) {
    return 0.5 + 0.5 * cos(x);
}

float cycle() {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
vec4 specimen(vec2 p, float t, float drive) {
    vec4 sheet = vec4(0.084, 0.27, 0.37, 0.58);
    for (int k = 0; k < 2; k++) {
        float layerF = float(k);
        vec2 q = rot(p, 0.53 + 0.48 * layerF) * (3.9 - 2.5 * layerF);
        q += 0.31 * vec2(cos(q.y + 1.16 * layerF + 0.67 * drive * sin(t)), sin(1.49 * q.x - 0.41 * drive * cos(t)));
        float warp = fbm(q * 1.92);
        q += vec2((warp - 0.5) * 0.34);
        float nearDist = 3.0;
        float farDist = 3.0;
        float pore = 0.0;
        for (int i = -1; i < 2; i++) {
            for (int j = -1; j < 2; j++) {
                vec2 id = floor(q) + vec2(float(i), float(j));
                float h = hash21(latticeCell(id));
                vec2 spot = vec2(h, hash21(latticeCell(id - vec2(16.0)))) * 0.76 + vec2(0.12);
                float r = length(q - id - spot);
                farDist = smin(farDist, max(nearDist, r), 0.094);
                nearDist = smin(nearDist, r, 0.124);
                pore += bell(3.1 * r) * h;
            }
        }
        float w = 0.079 + 0.171 * shape + 0.101 * warp + 0.068 * pulse(q.x * 2.4 + t) * drive;
        float edge = (farDist - nearDist) / w;
        float cap = sqrt(max(0.0, 1.0 - edge * edge));
        float h = 0.186 + 0.279 * layerF + 0.173 * warp + 0.161 * cap - 0.064 * pore + 0.09 * cos(q.x + q.y);
        float m = 1.0 - smoothstep(0.747, 1.204, edge);
        sheet = mix(sheet, vec4(h, 0.241 + 0.239 * cap + 0.179 * layerF + 0.121 * warp, 0.25 + 0.53 * layerF - 0.19 * warp, 0.52), m);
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
    float track = t + 5.418;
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
