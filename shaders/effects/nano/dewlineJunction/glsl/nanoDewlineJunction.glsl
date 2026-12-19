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

float bell(float x) {
    return exp(-x * x);
}

float pulse(float x) {
    return 0.5 + 0.5 * cos(x);
}

float cell(float x) {
    return fract(x + 0.5) - 0.5;
}

float cycle() {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
vec4 specimen(vec2 p, float t, float drive) {
    vec2 q = rot(p, -0.43);
    float moss = fbm(7.1 * q);
    float creep = drive * sin(t);
    vec2 hub = vec2(-0.34 + 0.142 * creep, 0.137 * drive * cos(t));
    vec2 v = q - hub;
    float mass = length(v * vec2(0.93, 1.13)) - (0.144 + 0.206 * shape);
    float stains = 0.184;
    float below = 0.123 + 0.093 * moss;
    for (int i = 0; i < 8; i++) {
        float j = float(i);
        float a = TAU * j / 8.0 + 0.183 * sin(j * 1.84 + 0.58 * creep);
        vec2 u = rot(v, a);
        float sag = 0.27 * sin(2.82 * j + 0.44 * creep) * sin(u.x * 2.53);
        float s = u.y + sag;
        float widthF = 0.023 + 0.027 * pulse(j * 1.24);
        float strand = length(vec2(min(0.0, u.x), s)) - widthF;
        float stepX = 0.436 + 0.269 * pulse(j);
        float off = u.x / stepX + 0.11 * drive * cos(t + j);
        float randomF = noise2(vec2(off, j * 7.29));
        float r = min(0.056 + 0.087 * randomF + 0.089 * shape, 0.40 * stepX);
        float lateral = abs(s + 0.164 * sin(4.13 * u.x + j)) + max(0.0, 0.227 - u.x);
        below += 0.111 * bell(28.1 * lateral);
        float bead = length(vec2(cell(off) * stepX * 0.92, s)) - r;
        float d = smin(strand, max(bead, 0.246 - u.x), 0.047 + 0.049 * shape);
        mass = smin(mass, d, 0.106);
        stains += 0.27 * bell(d * 11.0) * randomF;
        below += 0.047 * bell(cell(u.y * 1.65 + 0.33 * u.x) * 9.17);
    }
    float aa = max(0.005, 1.48 * px());
    float mask = 1.0 - smoothstep(-aa, aa, mass);
    float height = 0.404 + 0.683 * sqrt(max(0.0, -mass)) + 0.024 * moss;
    return vec4(mix(below, height, mask), 0.335 + 0.406 * mask + 0.076 * moss, min(0.86, stains), 0.33);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 5.2245;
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
