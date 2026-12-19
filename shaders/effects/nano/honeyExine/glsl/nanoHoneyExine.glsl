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
    vec2 q = rot(p + vec2(0.31, -0.54), -0.24);
    float r = length(q);
    float dome = sqrt(max(0.0, 1.0 - r * r * 0.357));
    vec2 v = q / (0.51 + 0.61 * dome);
    v += 0.081 * vec2(cos(4.0 * v.y + drive * cos(t)), sin(3.3 * v.x + drive * sin(t)));
    vec2 u = v * 5.4;
    float first = 6.0;
    float second = 6.0;
    float tag = 0.0;
    for (int i = 0; i < 9; i++) {
        float k = float(i);
        vec2 id = floor(u) + vec2(k - 3.0 * floor(k / 3.0) - 1.0, floor(k / 3.0) - 1.0);
        float key = hash21(latticeCell(id));
        vec2 mid = id + 0.7 * vec2(key, hash21(latticeCell(id + vec2(57.0)))) + vec2(0.15);
        float d = length(mid - u);
        second = min(second, max(first, d));
        if (d < first) { tag = key; }
        first = min(first, d);
    }
    float edge = bell((second - first) / (0.119 + shape * 0.282 + min(0.077, 2.0 * px() / max(0.243, dome))));
    float grit = noise2(v * 34.0);
    float pore = length((v - vec2(-0.144, -0.546)) * vec2(1.055, 1.01));
    float mouth = 0.249 + drive * 0.042 * sin(t);
    float rim = bell((pore - mouth) * 19.0);
    float network = 0.143 * edge + 0.052 * edge * grit * grit;
    float iris = pulse(14.0 * atan(v.y + 0.546, v.x + 0.1441)) * rim;
    float z = 0.243 + dome * 0.282 + 0.152 * rim + 0.053 * iris + mix(-0.114, network, smoothstep(mouth - 0.078, mouth + 0.085, pore));
    float mask = smoothstep(-0.01, 0.032, 1.61 - r + (grit - 0.5) * 0.031);
    return vec4(mix(0.085 + 0.135 * fbm(p * 6.2), z, mask), 0.24 + mask * (0.14 + 0.23 * edge + 0.211 * rim + 0.21 * dome + 0.137 * iris), 0.17 + 0.42 * edge + 0.23 * rim + 0.16 * tag, 0.48 + 0.33 * edge);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 3.5475;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 0.216) * drive;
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
