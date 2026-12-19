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

float cycle() {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
vec4 specimen(vec2 p, float t, float drive) {
    vec2 uv = rot(p, 0.31);
    float skeletonZ = 0.09;
    float albedo = 0.16;
    float dye = 0.15;
    float n = fbm(uv * 6.0);
    for (int i = 0; i < 4; i++) {
        float k = float(i);
        vec2 q = rot(uv, 1.91 * k);
        q += 0.034 * (k + 1.0) * drive * vec2(cos(t), sin(t + 0.35 * k));
        vec2 w = q * (5.36 - 0.7 * k) + vec2(11.5 * k);
        vec2 a = w + 0.314 * vec2(noise2(w * 1.78), noise2(w * 2.39));
        float h = noise2(a) - (0.46 + 0.062 * drive * sin(t + q.x));
        float j = noise2(a + vec2(22.0, -4.0)) - 0.53;
        float web = smin(abs(h), abs(j) + 0.074, 0.144);
        float thickness = (0.062 + 0.085 * shape) * (0.74 + n);
        float coverage = smoothstep(-0.016 - px() * 1.04, 0.041 + px() * 1.32, thickness - web);
        float arch = sqrt(max(0.0, thickness * thickness - web * web));
        float z = 0.118 + 0.119 * k + arch * 1.053 + 0.151 * noise2(w * 0.68) + 0.062 * n;
        skeletonZ = mix(skeletonZ, z, coverage);
        dye = mix(dye, 0.17 + 0.161 * k + 0.13 * n, coverage);
        albedo = mix(albedo, 0.17 + 0.129 * k + 1.34 * arch + 0.064 * n, coverage);
    }
    return vec4(skeletonZ, albedo, dye, 0.31 + 0.33 * n);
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
    p += rot(orbit, 2.376) * drive;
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
