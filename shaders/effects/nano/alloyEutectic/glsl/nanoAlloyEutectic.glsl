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

float cycle() {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
vec4 specimen(vec2 p, float t, float drive) {
    vec2 q = p * vec2(1.05, 1.41);
    float grit = fbm(26.0 * q);
    float n = fbm(q * 1.32);
    vec2 slide = vec2(cos(t),sin(t)) * drive;
    q += vec2(0.19 * n, 0.16 * noise2(q * 2.77 + slide * 0.51));
    float d = 2.0;
    float l = 0.0;
    float m = 0.0;
    // Approximate the pixel footprint with a Gaussian of equal variance.
    float pitch = 2.0 * (1.0 - 0.080 * drive * cos(t)) / (zoom * fullResolution.y);
    float frequency = 36.0 + 83.0 * shape;
    float span = frequency * pitch;
    float contrast = exp(-(span * span) / 24.0);
    for (int j = -1; j <= 1; j++) {
        for (int i = -1; i <= 1; i++) {
            vec2 id = floor(q) + vec2(float(i),float(j));
            float seed = hash21(latticeCell(id));
            vec2 a = q - id - vec2(0.25 + seed * 0.49, 0.24 + 0.5 * hash21(latticeCell(id + vec2(4.0))));
            float dist = length(a);
            if (dist < d) {
                vec2 axis = rot(a, seed * 3.1);
                l = 0.5 + 0.5 * contrast * cos(axis.x * frequency + 3.1 * sin(axis.y * 5.3 + slide.x) + 8.4 * n);
                m = seed;
                d = dist;
            }
        }
    }
    float front = (0.31 + 0.24 * m) * smoothstep(0.22, 0.73, l);
    return vec4(0.29 + 0.4 * n + 0.12 * front + 0.021 * grit + 0.19 * (m - 0.5), 0.31 + front * 0.78 + 0.17 * grit, m, 0.37);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 4.1925;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 4.752) * drive;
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
