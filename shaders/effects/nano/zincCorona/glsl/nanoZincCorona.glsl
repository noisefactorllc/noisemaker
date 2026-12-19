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

float cycle() {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
vec4 specimen(vec2 p, float t, float drive) {
    vec2 q = rot((p + vec2(0.34, 0.03)) * 0.78, 0.18);
    float dust = fbm(q * 17.0);
    float h = 0.13 + dust * 0.19;
    float a = 0.13 + 0.34 * dust;
    float dye = 0.13;
    float grain = 0.78;
    for (int i = 0; i < 30; i++) {
        float n = float(i);
        float r = fract(n * 0.618034);
        float phaseN = n * 5.278;
        float f = n / 30.0;
        float sway = drive * sin(t + n * 4.04);
        float turn = 2.4 * n + 0.594 * cos(phaseN);
        vec2 v = rot(q, turn + 0.15 * sway);
        v += vec2(0.194 - 0.41 * r, 0.311 * cos(n * 2.805) + 0.041 * sway);
        float reach = (2.47 - f * 1.56) * (0.548 + 0.54 * r + 0.193 * sway);
        float x = v.x / reach;
        float width = (0.079 + shape * 0.151) * (0.72 + 0.572 * r);
        float rib = abs(v.y) + 0.011 * dust;
        float heel = smoothstep(-0.39, 0.26, x);
        float bevel = min((0.874 + 0.19 * x) * (0.26 + 0.74 * heel), (1.0 - x) * (1.33 + r * 2.42));
        float d = smax(rib - width * bevel, -v.x - 0.362 + 0.43 * r, 0.003);
        float cap = min(bevel, 1.0) - abs(v.y / width - 0.213 * cos(n));
        float z = 0.15 + 0.091 * heel + 0.389 * f + 0.066 * r + 0.094 * cap + x * (0.166 + 0.062 * sway) + 0.018 * dust;
        float aa = max(0.004, 0.853 * px());
        float k = smoothstep(-aa, aa, -d) * smoothstep(-0.006, 0.006, z - h);
        h = mix(h, z, k);
        a = mix(a, 0.442 + 0.241 * r + 0.166 * cap + 0.13 * v.y / width + 0.074 * sin(115.0 * v.x + 7.8 * dust + n) * (1.0 - smoothstep(0.012, 0.024, px())), k);
        dye = mix(dye, 0.107 + 0.541 * f + 0.221 * cos(n), k);
        grain = mix(grain, 0.25 + 0.55 * r, k);
    }
    return vec4(h, a, dye, grain);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 4.3215;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 2.592) * drive;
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
