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

float bell(float x) {
    return exp(-x * x);
}

float cycle() {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
vec4 specimen(vec2 p, float t, float drive) {
    vec2 u = rot(p, 0.31);
    vec2 q = u * vec2(3.9, 6.6);
    vec2 drift = drive * vec2(sin(t - 0.5 * q.x), 0.69 * sin(2.0 * t + 0.72 * q.y));
    float fleck = fbm(q * 4.0);
    float coarse = noise2(q * 0.35 + 0.23 * drift);
    q += vec2(1.8 * coarse, 2.6 * noise2(q * 0.29 - drift * 0.36));
    float k = noise2(q + 0.18 * drift) + 0.33 * noise2(q * 2.17);
    float l = k - 0.66 + 0.36 * (shape - 0.5) + 0.079 * drive * sin(2.0 * t + 3.4 * coarse);
    float band = bell(13.0 * l);
    float glass = smoothstep(-0.063, 0.081, l);
    float h = 0.14 + 0.069 * fleck + 0.24 * coarse + 0.23 * glass + 0.086 * band;
    float holes = smoothstep(0.71, 0.92, noise2(q * 5.0));
    h -= holes * 0.18 * glass;
    return vec4(h, 0.48 + 0.25 * glass + 0.14 * band - 0.31 * holes, glass, 0.16 + 0.27 * glass);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    vec2 p = rot(q, -rotation * PI / 180.0) / zoom;
    float arrival = 2.32 * p.x - 2.1 * p.y + noise2(1.84 * p);
    float localPhase = t - arrival + 0.28 * sin(2.0 * t - 0.71 * arrival);
    vec4 surface = specimen(p, localPhase, drive);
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
