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

float cycle() {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
vec4 specimen(vec2 p, float t, float drive) {
    vec2 v = rot(p, 0.35);
    v.y += 0.134 * sin(v.x * 2.9 + 0.31 * drive * sin(t));
    float grit = fbm(p * 24.0);
    float h = 0.068 + grit * 0.147;
    float a = 0.19;
    float dye = 0.18;
    for (int i = 0; i < 18; i++) {
        float j = float(i);
        float k = fract(j * 0.71229);
        float drift = drive * sin(t + 4.92 * k + 0.181 * j);
        vec2 q = v - vec2(4.1 * fract(j * 0.381966) - 2.05, (k - 0.5) * 1.5 + 0.082 * drift);
        float r = (0.32 + 0.215 * k + 0.08 * drift);
        float z = 0.29 + 0.148 * k + 0.85 * sqrt(max(0.0, r * r - dot(q, q)));
        z *= 1.0 - smoothstep(0.84, 1.06, length(q) / r);
        float maskG = smoothstep(-0.06, 0.06, z - h);
        h = smax(h, z, 0.041 + 0.042 * shape);
        a = mix(a, 0.308 + 0.291 * k + 0.121 * z, maskG);
        dye = mix(dye, 0.22 + 0.61 * k, maskG);
    }
    vec2 uv = v * 13.0 + vec2(h * 0.83, h * -0.58);
    uv += 0.209 * drive * vec2(sin(t + 2.79 * h), cos(t + v.x));
    float lobes = noise2(uv);
    float fruit = sqrt(max(0.0, lobes - 0.47)) * smoothstep(0.11, 0.51, h);
    float skin = (0.039 + 0.096 * shape) * fruit + 0.026 * grit;
    return vec4(h + skin, a + 0.25 * fruit + 0.064 * grit, dye, 0.48 + 0.41 * lobes);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 1.4835;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 5.184) * drive;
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
