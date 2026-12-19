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
    vec2 q = rot(p, 0.238);
    float opening = smoothstep(-0.94, 0.72, q.x + shape * 1.19 - 0.58);
    q.y += 0.087 * sin(q.x * 1.7 + 0.73 * drive * sin(t));
    float bed = fbm(q * vec2(3.2, 9.4));
    vec4 sheet = vec4(0.125 + 0.106 * bed + 0.066 * bell(12.34 * cell(1.62 * q.y + cos(3.01 * q.x) + 0.4 * bed)), 0.377, 0.19, 0.62);
    for (int i = 0; i < 17; i++) {
        float j = float(i);
        float r = hash21(latticeCell(vec2(j, 1.0)));
        float rise = q.x * 3.37 - opening * (r * 4.8 + 0.266 * q.x);
        float a = TAU * j / 17.0 + rise + 0.89 * drive * sin(t + 2.01 * r);
        float spread = 0.35 + 0.041 * cos(j * 2.02) + opening * (0.12 + 0.43 * r);
        float y = q.y + spread * sin(a) + 0.014 * cos(q.x * 13.0 + j);
        float w = 0.046 + 0.038 * r;
        float u = clamp(y / w, -1.0, 1.0);
        float h = 0.421 + 0.223 * cos(a) + 0.045 * r + 0.082 * sqrt(max(0.0, 1.0 - u * u));
        h += 0.007 * pulse(u * 12.1 + 1.51 * bed);
        float mask = (1.0 - smoothstep(w - 0.012, w + 0.012, abs(y))) * smoothstep(0.0, 0.056, h - sheet.x);
        sheet = mix(sheet, vec4(h, 0.414 + 0.201 * r + 0.127 * sin(a) + 0.155 * bed, 0.47 + 0.352 * cos(j * 2.397), 0.38), mask);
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
    float track = t + 5.8695;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 0.864) * drive;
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
