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

float seg(vec2 p, vec2 a, vec2 b) {
    vec2 d = b - a;
    return length(p - a - d * clamp(dot(p - a, d) / max(0.0000001, dot(d, d)), 0.0, 1.0));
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
    vec2 q = rot(p, 0.42);
    float grit = fbm(q * 6.26);
    q.y += 0.16 * sin(q.x * 2.66 + 0.66 * drive * sin(t)) + 0.12 * (grit - 0.5);
    float gap = 0.26 + 0.39 * shape + 0.165 * drive * sin(t) + 0.157 * cos(1.67 * q.x - 0.68);
    float rim = gap - abs(q.y);
    float d = rim;
    float swell = 0.0;
    for (int i = -5; i < 6; i++) {
        float j = float(i);
        float r = hash21(latticeCell(vec2(j, 8.0)));
        float u = q.x - 0.399 * j + 0.134 * cos(j * 2.27);
        u += (r - 0.5) * q.y * 0.67 + 0.05 * sin(3.63 * q.y + drive * cos(t + j));
        float w = 0.022 + (1.0 - shape) * 0.063 * r + 0.113 * q.y * q.y;
        float filament = abs(u) - w;
        float fork = seg(vec2(u, q.y), vec2(0.0, -0.13 + 0.29 * r), vec2(0.176 + 0.189 * r, gap + 0.041)) - 0.011 - 0.016 * r;
        d = smin(d, smin(filament, fork, 0.103 * r + 0.022), 0.161);
        swell += 0.194 * r * bell(u * 8.0);
    }
    float crown = sqrt(max(0.0, -d));
    float h = 0.31 + 0.31 * crown + 0.057 * grit + 0.076 * cos(2.35 * q.x - 1.25 * q.y) + swell + 0.074 * bell((d + 0.052) * 14.71);
    float m = 1.0 - smoothstep(-0.018, 0.013, d);
    float z = 0.12 + 0.06 * grit + 0.056 * sin(21.0 * q.x + 6.9 * q.y + 1.2 * grit);
    return vec4(mix(z, h, m), 0.3 + 0.27 * m + 0.19 * grit, 0.22 + 0.5 * m * pulse(4.0 * rim), 0.46);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 0.3225;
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
