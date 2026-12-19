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

float cell(float x) {
    return fract(x + 0.5) - 0.5;
}

float cycle() {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
vec4 specimen(vec2 p, float t, float drive) {
    vec2 u = rot(p, 0.43);
    float grit = fbm(p * 18.0);
    float h = 0.053 + 0.13 * grit;
    float a = 0.17 + 0.15 * grit;
    float dye = 0.1;
    for (int i = 0; i < 3; i++) {
        float j = float(i);
        vec2 q = rot(u, -0.48 + 0.24 * j);
        q.y += 1.33 - 0.82 * j - 0.094 * sin(q.x * 2.4 + j);
        float yy = abs(q.y);
        float b = q.x - yy * (0.61 + 0.051 * drive * sin(t + j + q.x)) + 0.05 * sign(q.y) + 0.035 * sin(7.4 * q.x + 2.4 * yy);
        float idx = floor(6.5 * b + 0.5);
        float rnd = hash21(latticeCell(vec2(idx, j * 3.0 + sign(q.y))));
        float phaseB = drive * sin(t + idx * 0.34 + j);
        float reach = (0.16 + 1.08 * rnd) * (0.76 + 0.231 * phaseB);
        float localX = cell(b * 6.5) / 6.5;
        float trunk = smoothstep(0.022, 0.11, yy);
        float branch = abs(localX) + 0.033 * yy / reach - 0.034;
        float leaflet = abs(cell(19.0 * (yy - 0.68 * abs(localX) + 0.007 * grit))) / 19.0;
        float feather = max(leaflet - 0.0104, abs(localX) + 0.028 * yy / reach - 0.034 - shape * 0.039);
        float dist = smin(yy - 0.039 - 0.032 * grit, max(yy - reach, smin(branch, feather, 0.007)), 0.023);
        float aa = max(0.003, 0.97 * px());
        float k = smoothstep(-aa, aa, -dist);
        float z = 0.28 + 0.215 * j + 0.063 * mix(grit, rnd, trunk) - 0.13 * yy - 1.98 * dist;
        k *= smoothstep(-0.01, 0.01, z - h);
        h = mix(h, z, k);
        a = mix(a, 0.337 + 0.23 * mix(grit, rnd, trunk) + 0.14 * smoothstep(0.0, 0.04, -dist), k);
        dye = mix(dye, 0.18 + 0.36 * (j * 0.5 + yy), k);
    }
    return vec4(h, a, dye, 0.48);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 3.4185;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 4.536) * drive;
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
