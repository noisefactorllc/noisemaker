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

float cell(float x) {
    return fract(x + 0.5) - 0.5;
}

float cycle() {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
vec4 specimen(vec2 p, float t, float drive) {
    vec2 p2 = rot(p, -0.648);
    p2.y += 0.15 * sin(2.9 * p2.x + drive * 0.51 * cos(t));
    vec2 uv = p2 * vec2(1.83, 1.61) + 0.073 * vec2(cos(5.0 * p2.y), sin(3.8 * p2.x));
    float grain = noise2(p * 42.0);
    float high = 0.1 + 0.11 * grain;
    float albedo = 0.32;
    float dye = 0.17;
    for (int i = 0; i < 3; i++) {
        float k = floor(uv.y) - 1.0 + float(i);
        float lane = uv.x + k * 0.5;
        float tag = hash21(latticeCell(vec2(floor(lane + 0.5), k)));
        float x = cell(lane);
        float y = uv.y - k + 0.139 * tag;
        float cap = 0.47 - 0.96 * abs(y - 0.018) * abs(y - 0.018);
        float v = abs(x) - 0.256 * (1.05 - 0.35 * y);
        float middle = smax(abs(x) - 0.217 + 0.217 * max(y, 0.0), y - 1.038, 0.075);
        float prong = smax(abs(v) + 0.32 * (y - 0.734), max(y - 0.784, -y - 0.381), 0.047);
        float edge = smin(abs(x) - cap, smin(middle, prong, 0.032), 0.053);
        edge = smax(edge, max(-0.51 - y, abs(x) - 0.482), 0.081);
        float lift = drive * sin(t + k + 4.7 * tag);
        float rails = bell(x * 14.0) + 0.79 * bell(18.0 * v);
        float z = 0.453 + 0.195 * y + 0.062 * tag + 0.089 * lift + (0.044 + 0.097 * shape) * rails - 0.227 * x * x;
        float m = smoothstep(-0.009 - px() * 1.2, 0.03 + px() * 1.73, -edge) * smoothstep(-0.026, 0.027, z - high);
        high = mix(high, z, m);
        albedo = mix(albedo, 0.461 + 0.201 * rails + 0.122 * grain + 0.125 * y + 0.054 * lift, m);
        dye = mix(dye, 0.16 + 0.48 * tag + 0.23 * rails, m);
    }
    return vec4(high, albedo, dye, 0.21 + 0.28 * grain);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 3.612;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 5.832) * drive;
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
