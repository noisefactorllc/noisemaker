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
    vec2 q = rot(p, -0.43);
    q.y *= 1.29;
    q *= 0.71;
    float n = noise2(q * 2.5);
    q += vec2(0.09 * n, 0.07 * noise2(q * 2.7));
    float ripple = fbm(q * 7.0 + 0.07 * drive * vec2(cos(t), sin(t)));
    float h = 0.21 + 0.055 * n + 0.043 * ripple;
    float peak = 0.0;
    float gleam = 0.0;
    for (int j = -1; j <= 1; j++) {
        for (int i = -1; i <= 1; i++) {
            vec2 id = floor(q * 1.74) + vec2(float(i), float(j));
            float seed = hash21(latticeCell(id));
            vec2 s = q * 1.74 - id - vec2(0.25 + fract(0.5 * id.y), 0.25);
            float bend = 0.16 * drive * cos(t + id.x + id.y * 0.4);
            float spike = 0.23 + 0.62 * shape + 0.18 * seed + bend * 0.69;
            float along = min(1.0, 0.5 * (s.y + sqrt(s.y * s.y + 0.026)) / spike);
            s.x -= (bend + 0.043) * along * along;
            float widthPx = 0.43 * (1.0 - along) * (1.0 - 0.76 * along) + 0.018;
            float tip = s.y - spike * along;
            float radial = length(vec2(s.x, tip * 1.65));
            float d = widthPx - radial;
            float cover = smoothstep(-0.01 - px(), 0.012 + px(), d);
            float arc = sqrt(max(0.0, widthPx * widthPx - radial * radial));
            float z = 0.245 + 0.53 * spike * along + 0.79 * arc;
            float front = cover * smoothstep(-0.026, 0.024, z - h);
            float spec = bell((s.x / widthPx + 0.43 - 0.24 * along) * 9.0);
            gleam = mix(gleam, spec + 0.46 * bell((d - 0.013) * 63.0), front);
            peak = mix(peak, along, front);
            h = mix(h, z, front);
        }
    }
    float iridescence = pulse(0.78 + 16.7 * h + 2.28 * n);
    return vec4(h, 0.095 + 0.094 * ripple + 0.27 * iridescence + 0.67 * gleam + 0.15 * peak, 0.09 + 0.75 * iridescence, 0.14);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 0.258;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 0.432) * drive;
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
