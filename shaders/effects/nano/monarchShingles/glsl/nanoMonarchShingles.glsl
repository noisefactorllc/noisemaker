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

float cell(float x) {
    return fract(x + 0.5) - 0.5;
}

float cycle() {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
vec4 specimen(vec2 p, float t, float drive) {
    vec2 q = rot(p, 0.47);
    q.y += 0.237 * sin(1.94 * q.x) + 0.187 * q.x;
    vec2 uv = q * vec2(1.78, 1.19);
    float high = 0.16;
    float albedo = 0.36;
    float dye = 0.29;
    for (int i = 0; i < 3; i++) {
        float id = floor(uv.y) + float(i) - 1.0;
        float shift = 0.47 * id;
        float tile = floor(uv.x + shift + 0.5);
        float rng = hash21(latticeCell(vec2(tile, id)));
        float lift = drive * sin(t - tile * 0.84 + 2.1 * id);
        float x = cell(uv.x + shift);
        float y = uv.y - id + 0.07 * rng + 0.073 * lift;
        float rib = x * 9.0 * (1.0 + 0.147 * y) + 0.17 * sin(4.0 * y + 3.09 * rng);
        float tip = abs(cell(x * 5.0 + 0.13 * rng));
        float d = smax(abs(x) - 0.486 + 0.064 * y * y, -y - 0.412 + 0.61 * x * x + tip * (0.05 + 0.31 * shape), 0.095);
        float rail = bell(6.26 * cell(rib));
        float bars = mix(pulse(y * 87.0 - 3.11 * sin(TAU * rib)), 0.5, smoothstep(0.007, 0.029, px()));
        float mask = smoothstep(-0.006 - 1.07 * px(), 0.021 + 1.36 * px(), -d) * smoothstep(0.03, 0.36, 1.43 - y);
        float z = 0.536 - 0.237 * y + 0.109 * lift + 0.042 * rail + 0.019 * bars + 0.083 * rng - 0.413 * x * x;
        high = mix(high, z, mask);
        albedo = mix(albedo, 0.534 + 0.127 * rail - 0.153 * y + 0.068 * bars - 0.22 * x * x, mask);
        dye = mix(dye, rng * 0.52 + rail * 0.18 + 0.16, mask);
    }
    return vec4(high, albedo, dye, 0.29 + 0.16 * noise2(q * 29.0));
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 3.0315;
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
