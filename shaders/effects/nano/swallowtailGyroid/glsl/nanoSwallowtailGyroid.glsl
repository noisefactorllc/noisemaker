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
    vec2 q = rot(p, -0.73);
    q.x += 0.17 * sin(q.y * 2.2);
    float fleck = fbm(6.5 * p);
    float high = 0.079 + 0.091 * fleck;
    float albedo = 0.21;
    float dye = 0.13;
    vec2 uv = q * 14.0 + vec2(0.43 * sin(4.0 * p.y), 0.47 * cos(3.9 * p.x));
    for (int i = 0; i < 13; i++) {
        float k = float(i) / 12.0;
        vec3 v = vec3(uv.x + 1.65 * k, uv.y - 0.78 * k, 6.27 * k + 1.7 * fleck + 0.95 * drive * sin(t + q.x));
        float d = abs(dot(sin(v), cos(v.yzx)));
        float material = smoothstep(-0.096 - 3.79 * px(), 0.053 + 3.75 * px(), 0.31 + 0.38 * shape - d);
        float ridge = bell(3.1 * d);
        float z = 0.175 + 0.429 * k + 0.053 * ridge + 0.042 * fleck;
        high = mix(high, z, material);
        albedo = mix(albedo, 0.31 + 0.343 * k + 0.085 * ridge, material);
        dye = mix(dye, 0.16 + 0.58 * k, material);
    }
    float x = cell(q.x * 2.41);
    float rail = bell(11.1 * x);
    float strand = bell(12.0 * cell(q.y * 8.2 + x * 0.91 + 0.19 * fleck));
    float skeleton = smax(rail, 0.74 * strand, 0.238);
    float crack = smoothstep(0.271, 0.39, q.y + 0.71 * fleck + 0.16 * sin(q.x * 4.0));
    float mask = smoothstep(0.16, 0.58, skeleton) * crack;
    return vec4(mix(high, 0.627 + 0.14 * skeleton + 0.084 * rail + 0.034 * fleck, mask), mix(albedo, 0.577 + 0.214 * rail + 0.061 * fleck, mask), mix(dye, 0.84, mask), fleck * 0.49 + 0.15);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 3.999;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 0.648) * drive;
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
