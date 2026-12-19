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

float seg(vec2 p, vec2 a, vec2 b) {
    vec2 d = b - a;
    return length(p - a - d * clamp(dot(p - a, d) / max(0.0000001, dot(d, d)), 0.0, 1.0));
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
    vec2 w = p + vec2(0.059 * cos(p.y * 3.6), 0.058 * sin(p.x * 3.2));
    float crest = noise2(w * 1.63 + vec2(8.0, 1.0));
    float base = 0.129 + 0.404 * smoothstep(0.18, 0.86, crest);
    vec2 u = w * (4.683 - 0.395 * crest);
    float high = base;
    float dye = 0.14 + 0.19 * crest;
    float albedo = 0.21 + 0.33 * crest;
    for (int i = 0; i < 9; i++) {
        float k = float(i);
        vec2 id = floor(u) + vec2(k - 3.0 * floor(k / 3.0) - 1.0, floor(k / 3.0) - 1.0);
        float rng = hash21(latticeCell(id));
        vec2 origin = id + vec2(rng, hash21(latticeCell(id + vec2(31.0)))) * 0.75 + vec2(0.125);
        vec2 q = rot(u - origin, rng * 3.6 + 0.27 * drive * sin(t + 8.0 * rng));
        float len = 0.191 + 0.359 * rng;
        float rad = 0.162 + 0.162 * rng;
        float d = seg(q, vec2(0.0, -0.086), vec2(0.0, len));
        float ring = length((q - vec2(0.0, len)) * vec2(1.0, 1.36)) / rad;
        float endcap = bell(4.7 * (ring - 0.791));
        float cavity = 1.0 - smoothstep(0.17 + 0.36 * shape, 0.35 + 0.36 * shape, ring);
        float span = smoothstep(-0.248, len, q.y);
        float barrel = bell(1.64 * d / rad);
        float ash = bell(15.0 * (q.y + 0.047));
        float z = base + 0.017 + span * (0.131 * rng + 0.064) + 0.042 * endcap - 0.079 * cavity + 0.071 * barrel * (1.0 - span) + 0.026 * ash;
        float mask = smoothstep(-0.03 - 1.6 * px(), 0.044 + 1.7 * px(), rad - d) * smoothstep(0.0, 0.026, z - high);
        high = mix(high, z, mask);
        dye = mix(dye, 0.32 + rng * 0.49, mask);
        albedo = mix(albedo, 0.437 + 0.15 * endcap - 0.28 * cavity + 0.17 * barrel + 0.14 * span, mask);
    }
    return vec4(high, albedo, dye, 0.64 - 0.23 * dye);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 0.0645;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 3.672) * drive;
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
