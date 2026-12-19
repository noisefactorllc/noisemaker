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
    vec2 q = rot(p, -0.35);
    q += vec2(0.15 * sin(q.y * 3.5), 0.11 * sin(q.x * 3.9));
    vec2 u = q * vec2(2.81, 2.36);
    float fine = noise2(p * 52.0);
    float high = 0.162 + 0.046 * fine;
    float albedo = 0.3;
    float dye = 0.24;
    for (int i = 0; i < 9; i++) {
        float k = float(i);
        vec2 id = floor(u) + vec2(k - 3.0 * floor(k / 3.0) - 1.0, floor(k / 3.0) - 1.0);
        float rng = hash21(latticeCell(id));
        vec2 mid = id + vec2(0.32) + vec2(rng, hash21(latticeCell(id + vec2(18.0)))) * 0.36;
        vec2 v = u - mid;
        float bend = 0.151 + drive * 0.267 * sin(1.9 * p.x - p.y + t + 0.44 * rng);
        v.x -= bend * max(0.0, 1.0 - length(v));
        float a = atan(v.y, v.x + 0.00001);
        float r = length(v);
        float ribs = pulse(a * 11.0 + 6.4 * r + 0.84 * sin(a * 3.0 + rng));
        float peak = bell(r * (2.46 + rng * 1.72));
        float skirt = bell(r * 1.84);
        float z = 0.21 + skirt * 0.21 + (0.111 + 0.19 * shape + 0.14 * rng) * peak;
        z += 0.054 * ribs * skirt * smoothstep(0.025, 0.17, r) + 0.014 * fine + 0.019 * bell((r - 0.13) * 32.0);
        float blend = smoothstep(-0.015, 0.015, z - high);
        high = smax(high, z, 0.029);
        dye = mix(dye, 0.24 + 0.35 * peak + 0.34 * rng, blend);
        albedo = mix(albedo, 0.511 + 0.177 * skirt + 0.183 * peak, blend);
    }
    return vec4(high, albedo, dye, 0.34 + 0.42 * fine);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 2.193;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 3.888) * drive;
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
