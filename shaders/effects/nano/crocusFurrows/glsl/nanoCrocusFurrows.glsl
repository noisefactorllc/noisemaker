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

float pulse(float x) {
    return 0.5 + 0.5 * cos(x);
}

float cycle() {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
vec4 specimen(vec2 p, float t, float drive) {
    float fine = noise2(p * 34.0);
    float high = 0.088 + 0.096 * fbm(p * 5.5);
    float albedo = 0.29;
    float dye = 0.21;
    for (int i = 0; i < 7; i++) {
        float k = float(i);
        float key = hash21(latticeCell(vec2(42.0, k)));
        vec2 pt = rot(vec2(0.677 * sqrt(6.0 - k), 0.0), k * 2.4);
        vec2 q = rot(p - pt + vec2(0.29, 0.107), 3.3 * key + 0.18 * drive * sin(t + k));
        q *= vec2(1.16, 1.96);
        q.y += q.x * q.x * (0.21 + 0.12 * sin(k));
        float rr = dot(q, q);
        float cap = sqrt(max(0.0, 1.0 - rr));
        float breadth = (0.047 + 0.23 * shape + 0.043 * drive * sin(k + t)) * max(0.0, 1.0 - 1.25 * q.x * q.x);
        float g = smax(abs(q.y + 0.048 * sin(q.x * 3.4)) - breadth, abs(q.x) - 0.88, 0.118);
        float slit = 1.0 - smoothstep(-0.049, 0.043, g);
        float rail = bell(13.0 * (g - 0.077));
        float ridges = pulse(68.0 * g + 1.65 * sin(16.0 * q.x + 4.0 * g));
        float seedcoat = 0.173 + 0.056 * k + cap * (0.185 + 0.056 * rail - 0.119 * slit);
        float z = seedcoat + 0.019 * ridges - 0.034 * q.y;
        float m = smoothstep(-0.014, 0.067, 1.0 - rr);
        high = mix(high, z, m);
        albedo = mix(albedo, 0.43 + 0.286 * cap - 0.286 * slit + 0.101 * fine + 0.07 * rail, m);
        dye = mix(dye, 0.23 + 0.47 * key + 0.2 * rail, m);
    }
    return vec4(high, albedo, dye, 0.45 + 0.27 * fine);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 4.7085;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 1.512) * drive;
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
