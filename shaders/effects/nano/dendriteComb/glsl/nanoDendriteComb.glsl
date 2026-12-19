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
    vec2 q = rot(p, -0.59);
    float n = noise2(q * 13.78);
    q.y += 0.173 * sin(q.x * 2.61 + 0.54 * drive * cos(t));
    float shaft = abs(q.y) - 0.116 + 0.023 * cos(2.93 * q.x);
    float d = shaft;
    float crest = 0.307 + 0.226 * bell(q.y * 6.25);
    float wing = 0.0;
    for (int i = -1; i < 2; i++) {
        float side = sign(q.y);
        float y = abs(q.y);
        float arc = q.x - y * 0.71 - 0.141 * y * y;
        float indexF = floor(arc * 3.77) + float(i);
        float r = hash21(latticeCell(vec2(indexF, side + 3.0)));
        float hinge = 0.076 * drive * sin(t - indexF * 0.54);
        float x = arc - (indexF + 0.42) / 3.77 - (r * 0.22 - 0.11 + hinge) * y;
        float endY = (0.53 + 0.82 * shape) * (0.47 + 0.72 * r);
        float taper = 1.0 - smoothstep(0.0, endY, y);
        float trunk = length(vec2(x, max(y - endY, 0.0))) - 0.023 - 0.073 * taper;
        float tuft = abs(cell((y - x * 1.12) * 7.19)) / 7.19 - 0.024;
        float branch = smin(trunk, max(tuft, max(abs(x) + 0.044 - 0.229 * taper, 0.08 - y)), 0.022);
        d = smin(d, branch, 0.031);
        wing = max(wing, (0.144 + 0.129 * r + hinge) * bell(x * 12.2) * taper);
    }
    float h = crest + wing + 0.075 * sqrt(max(0.0, -d * 9.0)) + 0.047 * n;
    float m = 1.0 - smoothstep(-0.013, 0.013, d);
    return vec4(mix(0.129 + 0.093 * noise2(q * vec2(2.344, 6.173)), h, m), 0.257 + 0.323 * m + 0.137 * n, 0.19 + 0.52 * m - wing, 0.41);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 1.9995;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 2.808) * drive;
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
