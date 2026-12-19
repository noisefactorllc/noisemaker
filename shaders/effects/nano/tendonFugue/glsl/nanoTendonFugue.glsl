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

float pulse(float x) {
    return 0.5 + 0.5 * cos(x);
}

float cycle() {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
vec4 specimen(vec2 p, float t, float drive) {
    vec2 q = rot(p, -0.52);
    float crawl = 0.78 * drive * sin(t);
    q.y += 0.194 * cos(2.27 * q.x + crawl) + 0.074 * sin(q.x * 3.7 - crawl);
    float f = noise2(q * vec2(4.0, 29.0));
    vec4 sheet = vec4(0.144 + 0.081 * f, 0.41, 0.36, 0.51);
    for (int i = 0; i < 11; i++) {
        float j = float(i);
        float groupId = floor(j / 3.0);
        float a = q.x * 3.04 + 0.674 * sin(1.75 * q.x + 0.336 * groupId) + TAU * j / 3.0 + groupId * 1.19 + crawl;
        float y = q.y - (groupId - 1.63) * 0.71 + 0.08 * sin(2.55 * q.x + groupId);
        float v = y + (0.132 + 0.233 * shape) * sin(a);
        float d = v / (0.15 + 0.036 * cos(a + 0.41) + 0.018 * sin(j * 1.313));
        float crown = sqrt(max(0.0, 1.0 - d * d));
        float band = pulse(73.0 * q.x + d * 2.2 * cos(a) + 0.38 * f + j * 3.94);
        float h = 0.397 + 0.218 * cos(a) + 0.134 * crown + 0.019 * band * band;
        h += 0.007 * cos(d * 22.0 + 1.37 * f) + 0.08 * sin(groupId * 2.7 + crawl);
        float mask = (1.0 - smoothstep(0.919, 1.082, abs(d))) * smoothstep(0.0, 0.042, h - sheet.x);
        sheet = mix(sheet, vec4(h, 0.43 + 0.16 * band + 0.17 * crown + 0.082 * cos(a), 0.47 + 0.38 * sin(j * 2.8), 0.33), mask);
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
    float track = t + 3.999;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 3.456) * drive;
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
