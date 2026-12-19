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

float pulse(float x) {
    return 0.5 + 0.5 * cos(x);
}

float cycle() {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
vec4 specimen(vec2 p, float t, float drive) {
    // Fixed specimen orientation at -0.38 radians.
    vec2 q = mat2(0.9286646356, -0.3709204694, 0.3709204694, 0.9286646356) * (p + vec2(0.13, 0.0));
    float grit = fbm(q * 6.1);
    float bed = fbm(q * vec2(4.1, 15.8));
    float fault = noise2(vec2(1.8 * q.x, 0.35 * q.y));
    float gap = (0.07 + 0.27 * shape) * (1.0 + 0.38 * sin(q.x * 3.0));
    float y = abs(q.y + (grit - 0.5) * 0.23 + 0.14 * sin(q.x * 2.9));
    float h = 0.17 + 0.25 * bed + 0.051 * fault;
    float m = 0.0;
    for (int i = 0; i < 14; i++) {
        float k = float(i);
        float curl = 0.062 * sin(q.x * 5.2 + 0.66 * k + drive * cos(t + k * 0.41));
        float edge = y - gap - 0.061 * k + curl + (bed - 0.5) * 0.17;
        float lift = exp(-abs(edge) * 15.0);
        float z = 0.31 + 0.037 * k + 0.07 * grit + 0.063 * lift;
        float mask = smoothstep(-px(), px(), edge);
        m = mix(m, 0.21 + 0.43 * pulse(k * 0.83) + 0.24 * lift, mask);
        h = mix(h, z, mask);
    }
    return vec4(h, 0.25 + 0.19 * bed + 0.31 * m, m, 0.27 + 0.41 * grit);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 1.7415;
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
