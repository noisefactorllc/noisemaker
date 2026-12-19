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

float pulse(float x) {
    return 0.5 + 0.5 * cos(x);
}

float cycle() {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
vec4 specimen(vec2 p, float t, float drive) {
    vec2 q = rot(p, -0.54);
    float bed = fbm(q * 4.5);
    float h = 0.19 + 0.16 * bed;
    float sheen = 0.0;
    float reflection = 0.0;
    for (int i = 0; i < 25; i++) {
        float j = float(i);
        float rnd = hash21(latticeCell(vec2(j, 35.0)));
        float x = 0.54 * (j - 2.7);
        float y = 0.18 * cos(x * 4.2);
        float r = 0.225 + 0.236 * rnd;
        if (i >= 6) {
            x = 3.65 * (rnd - 0.5);
            y = 2.2 * (hash21(latticeCell(vec2(j, 72.0))) - 0.5);
            r = 0.04 + 0.115 * pulse(9.0 * j);
        }
        vec2 a = q - vec2(x, y) - 0.155 * drive * vec2(cos(t + j), 0.58 * sin(2.0 * t + 8.3 * j));
        float ds = length(a) - r;
        float r2 = r * r;
        float bulk = r2 - dot(a, a);
        // Rationalize the thin outer film to avoid cancellation off the droplet.
        float smoothing = 0.021 * r2 * r2;
        float filmZ = 0.5 * smoothing / (abs(bulk) + sqrt(bulk * bulk + smoothing));
        float cap = sqrt(max(0.0, bulk) + filmZ);
        float w = 1.0 - smoothstep(-0.009, 0.008 + px(), ds);
        float contact = 0.29 + 1.1 * cap - 1.05 * max(0.0, ds);
        float bridge = 0.016 + 0.44 * shape * (1.0 + 0.55 * drive * sin(t));
        float weight = smoothstep(-bridge, bridge, contact - h);
        h = smax(h, contact, bridge);
        sheen = mix(sheen, w, weight);
        vec2 coord = (a / r) + 0.24 * vec2(0.54 * sin(t), -1.0);
        vec2 beam = rot(coord, -0.58 + 0.16 * drive * cos(t));
        float flash = bell(beam.x * 6.0) * bell(beam.y * 16.0);
        float u = length(a) / r;
        float ring = bell((u - 0.86) * 24.0);
        float stria = bell((beam.y + 0.14 - 0.49 * beam.x * beam.x) * 54.0);
        reflection = mix(reflection, flash + 0.35 * ring + 0.63 * stria * bell(beam.x * 1.7), weight);
    }
    float film = pulse(18.0 * h + 3.5 * bed);
    float oxide = fbm(q * 21.0 + 3.1 * vec2(h, film) + 0.33 * drive * vec2(sin(t + 4.6 * h), 0.5 * cos(2.0 * t - 5.8 * film)));
    float tide = bell((h + 0.04 * oxide - 0.48) * 60.0);
    h += 0.012 * tide - 0.032 * bell((h - 0.425) * 48.0);
    float dust = smoothstep(0.57, 0.82, oxide);
    return vec4(h + 0.012 * dust, 0.15 + 0.13 * sheen + 0.11 * film + 1.28 * reflection + 0.27 * tide + 0.17 * dust, 0.24 + 0.5 * film, 0.72 - 0.59 * sheen);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    vec2 p = rot(q, -rotation * PI / 180.0) / zoom;
    float arrival = 1.93 * p.x - 1.24 * p.y;
    float localPhase = t - arrival - 0.58 * cos(t - arrival) + 0.19 * sin(2.0 * (t - arrival));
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
