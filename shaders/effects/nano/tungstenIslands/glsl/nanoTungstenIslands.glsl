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

float bell(float x) {
    return exp(-x * x);
}

float cycle() {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
vec4 specimen(vec2 p, float t, float drive) {
    vec2 q = rot(p, 0.54) * 2.1;
    float fine = fbm(q * 17.0);
    float baseG = fbm(q * 3.8);
    float matrixH = 0.15 + 0.152 * baseG + 0.13 * smoothstep(0.47, 0.84, baseG);
    float h = matrixH;
    float dye = 0.12;
    for (int i = 0; i < 9; i++) {
        float j = float(i);
        vec2 id = floor(q) + vec2(j - floor(j / 3.0) * 3.0 - 1.0, floor(j / 3.0) - 1.0);
        float r = hash21(latticeCell(id));
        vec2 u = q - id - vec2(0.24) - 0.51 * vec2(r, hash21(latticeCell(id + vec2(5.0, 82.0))));
        float swell = 0.147 * drive * cos(t - 6.29 * r);
        u *= 1.0 - swell;
        float phi = 0.216 + 0.139 * shape + 0.362 * r;
        float d = dot(u, u);
        float z = 0.123 + 0.89 * sqrt(max(0.0, phi * phi - d));
        float k = smoothstep(-0.053, 0.053, z - h);
        h = smax(h, z, 0.026 + 0.175 * shape);
        dye = mix(dye, 0.28 + 0.63 * r, k);
    }
    vec2 uv = q * 4.35 + vec2(0.127 * drive * cos(t), h + 0.126 * drive * sin(t + h));
    float bump = noise2(uv + vec2(fine * 0.35));
    float bead = smoothstep(0.58, 0.93, bump);
    float a = 0.225 + h * 0.59 + 0.16 * bead;
    return vec4(h + 0.057 * bead + 0.021 * fine + 0.016 * bell((bump - 0.681) * 17.0), a, dye, 0.37 + 0.51 * bead);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 0.903;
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
