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
    vec2 q = rot(p, -0.59);
    float fly = noise2(q * 7.13);
    vec4 sheet = vec4(0.082 + 0.065 * fly, 0.32, 0.23, 0.59);
    for (int i = 0; i < 16; i++) {
        float j = float(i);
        float a = TAU * hash21(latticeCell(vec2(j, 4.0)));
        float thick = 0.014 + 0.0032 * j;
        vec2 pivotF = vec2(1.59 * sin(4.8 * j), 0.81 * cos(2.76 * j));
        vec2 v = rot(q - pivotF, a * 0.38 + 0.25 * drive * sin(t + a));
        v.y += 0.224 * sin(3.17 * v.x + j + 0.24 * sin(a) + 0.64 * drive * cos(t + j));
        float w = 0.93 + 0.21 * cos(j + a);
        float b = 0.245 + 0.61 * shape + 0.16 * sin(a);
        float r = length(vec2(v.x, v.y / b));
        float d = abs(r - w) / thick;
        float ridge = sqrt(max(0.0, 1.0 - d * d));
        float spiral = pulse(2.8 * d + 14.2 * v.x - 8.5 * v.y + j + drive * sin(t));
        float h = 0.153 + 0.029 * j + 0.082 * ridge + 0.014 * spiral + 0.099 * v.x + 0.069 * sin(j + v.y * 6.4);
        float separate = 0.456 * bell((r - w - thick * (1.54 + 0.37 * spiral)) * 63.0) * smoothstep(-0.32, 0.46, v.x);
        float alpha = max(separate, 1.0 - smoothstep(0.679, 1.288, d)) * smoothstep(0.0, 0.024, h - sheet.x);
        sheet = mix(sheet, vec4(h, 0.408 + 0.213 * pulse(j) + 0.151 * ridge, 0.34 + 0.27 * cos(a), 0.164), alpha);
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
    float track = t + 0.387;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 0.432) * drive;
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
