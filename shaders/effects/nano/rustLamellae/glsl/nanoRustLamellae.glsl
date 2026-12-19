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

float smax(float a, float b, float k) {
    return -smin(-a, -b, k);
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
    vec2 q = rot(p, 0.54);
    float grit = fbm(q * vec2(15.0, 23.0));
    float ripple = 0.034 * grit + 0.128 * noise2(q * 2.33);
    float h = 0.082 + 0.167 * grit;
    float a = 0.24;
    float dye = 0.15;
    for (int i = 0; i < 17; i++) {
        float j = float(i);
        float r = fract(j * 0.38196);
        float cx = cos(4.17 * j) * 0.81;
        float swing = drive * sin(t + j + 2.513 * q.x);
        vec2 v = q - vec2(cx, (r - 0.53) * 2.81);
        float curl = 0.19 * v.x * v.x * sin(j) + (0.067 + 0.18 * shape) * sin(v.x * 3.08 + j + 0.619 * swing);
        v.y -= curl + ripple;
        float taper = 1.0 - 0.632 * abs(v.x) - 0.157 * grit;
        float d = smax(abs(v.y) - (0.233 + 0.023 * swing) * taper, abs(v.x) - 1.12 - 0.21 * r, 0.076);
        float lip = bell(39.0 * (v.y - (0.185 + 0.023 * swing) * taper));
        float split = mix(grit, pulse(95.0 * v.y + 0.726 * grit + 0.62 * j), 1.0 - smoothstep(0.014, 0.034, px()));
        float z = 0.247 + 0.029 * j + 0.111 * curl + 0.107 * lip + 0.012 * split + 0.492 * v.y;
        float k = smoothstep(-0.009, 0.009, -d) * smoothstep(-0.009, 0.009, z - h);
        h = mix(h, z, k);
        a = mix(a, 0.279 + 0.18 * split + 0.17 * grit + 0.15 * lip + 0.096 * swing, k);
        dye = mix(dye, 0.18 + 0.62 * r + 0.08 * split, k);
    }
    return vec4(h, a, dye, 0.74);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 1.29;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 5.832) * drive;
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
