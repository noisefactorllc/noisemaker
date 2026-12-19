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

float pulse(float x) {
    return 0.5 + 0.5 * cos(x);
}

float cycle() {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
vec4 specimen(vec2 p, float t, float drive) {
    vec2 q = rot(p, -0.89);
    float dust = fbm(17.2 * q);
    vec2 drift = drive * vec2(cos(t), sin(t));
    float r = q.x + 0.31 * sin(3.2 * q.y + drift.y) + 0.54 * (noise2(q * 1.81 + drift * 0.42) - 0.5);
    float d = r + 0.21 * drift.x + 0.11 * noise2(q * 8.42);
    float width = 0.074 + 0.57 * shape;
    float skin = 0.72 - 0.38 * exp(-abs(d) / width);
    float h = mix(0.19 + 0.12 * dust, skin, smoothstep(-0.04, 0.025, d));
    float contact = bell(d * 25.0);
    vec2 u = q * vec2(6.1, 8.4) + 0.59 * vec2(noise2(q * 4.1), noise2(q * 5.83));
    vec2 id = floor(u);
    float radius = (0.021 + 0.35 * hash21(latticeCell(id))) * (1.0 - smoothstep(-0.06, 0.04, d));
    float v = length(fract(u) - vec2(0.42 + 0.25 * hash21(latticeCell(id + vec2(7.0))), 0.44));
    float bead = sqrt(max(0.0, radius * radius - v * v));
    h += 0.054 * contact + 0.43 * bead;
    float film = pulse(78.0 * h + 2.1 * dust) * smoothstep(-0.18, 0.22, d);
    return vec4(h, 0.36 + 0.35 * film + 0.32 * contact + 0.28 * bead, 0.23 + 0.65 * film, 0.83 - 0.76 * smoothstep(-0.05, 0.0, d));
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 5.547;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 4.968) * drive;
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
