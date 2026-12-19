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

float pulse(float x) {
    return 0.5 + 0.5 * cos(x);
}

float cycle() {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
vec4 specimen(vec2 p, float t, float drive) {
    float fine = noise2(p * 32.0);
    vec4 sheet = vec4(0.15 + 0.139 * fbm(p * 9.0), 0.41, 0.27, 0.9);
    for (int i = 0; i < 13; i++) {
        float j = float(i);
        float r = hash21(latticeCell(vec2(j, 0.0)));
        vec2 q = rot(p, 0.89 + j * 1.244);
        float x = q.x + 0.183 * drive * cos(t + j);
        float u = q.y + (r - 0.5) * 2.54 + 0.17 * cos(3.86 * x + j) + 0.042 * sin(7.42 * x);
        float w = 0.123 + 0.041 * cos(x * 5.2 + j) + 0.006 * j;
        w += 0.031 * sin(q.x * 1.631 + j);
        float edge = abs(u / w);
        float tape = noise2(vec2(2.17 * x, 69.5 * u + 0.32 * fine));
        float mask = 1.0 - smoothstep(0.867, 1.216, edge + (tape - 0.57) * shape * 0.89);
        float paperGrain = 0.093 * pulse(15.13 * u) + 0.036 * tape + 0.017 * fine;
        float h = 0.192 + 0.037 * j + paperGrain + 0.069 * sin(2.69 * x + j);
        float useF = mask * smoothstep(0.0, 0.036, h - sheet.x);
        sheet = mix(sheet, vec4(h, 0.391 + 0.19 * tape + 0.163 * pulse(16.3 * u), 0.16 + 0.63 * r, 0.88), useF);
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
    float track = t + 3.2895;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 5.616) * drive;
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
