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

float bell(float x) {
    return exp(-x * x);
}

float pulse(float x) {
    return 0.5 + 0.5 * cos(x);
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
    float haze = fbm(p * 7.1);
    vec2 fog = rot(p, 1.17);
    float snow = noise2(fog * vec2(1.53, 2.19));
    float strands = bell(cell(fog.y * 2.67 + 0.29 * sin(3.6 * fog.x + drive * sin(t)) + 0.67 * snow) * 19.0);
    float glints = pulse(17.0 * fog.x + 8.14 * fog.y);
    vec4 sheet = vec4(0.068 + 0.092 * haze + 0.059 * strands, 0.26 + 0.21 * haze + 0.081 * strands, 0.34, 0.65);
    for (int i = 0; i < 15; i++) {
        float f = float(i);
        float seed = hash21(latticeCell(vec2(f, 7.0)));
        vec2 q = rot(p, 0.73 + f * 1.944);
        float z = f / 14.0;
        float a = q.x * (1.6 + seed) + f * 0.71;
        float bow = 0.09 * sin(a + 0.67 * drive * sin(t + f));
        float x = q.x + seed * 1.64 + 0.207 * drive * sin(t - f);
        float y = q.y + (seed - 0.5) * (2.75 - 1.86 * z) + bow;
        float unit = 0.65 + seed * 1.2;
        float u = cell(x / unit) * unit;
        float strand = 0.009 + 0.021 * z;
        float lobe = length(vec2(u * 0.55, y)) - (0.04 + shape * 0.16) * (0.42 + z * 0.65);
        float d = smin(abs(y) - strand, lobe, 0.037 + 0.022 * shape);
        float h = 0.188 + 0.53 * z + 0.06 * cos(a) + 0.41 * sqrt(max(0.0, -d));
        float aa = max(1.58 * px(), 0.004);
        float cover = 1.0 - smoothstep(-aa, aa, d);
        vec4 nextMat = vec4(h, 0.428 + 0.212 * z + 0.102 * glints + 0.065 * haze, 0.15 + 0.73 * bell(u / 0.179), 0.22);
        sheet = mix(sheet, nextMat, cover * smoothstep(0.0, 0.022, h - sheet.x));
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
    float track = t + 1.8705;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 1.08) * drive;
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
