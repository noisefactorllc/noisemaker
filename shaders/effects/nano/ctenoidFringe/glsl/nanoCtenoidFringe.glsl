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

float cell(float x) {
    return fract(x + 0.5) - 0.5;
}

float cycle() {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
vec4 specimen(vec2 p, float t, float drive) {
    vec2 q = rot(p, 0.58) + vec2(0.21, 0.12);
    q.y += 0.218 * q.x * q.x + 0.092 * drive * cos(3.87 * q.x + t) - 0.162;
    float fleck = fbm(p * 9.0);
    float ring = bell(6.0 * cell(q.y * 10.8 + 0.085 * fleck));
    float base = 0.274 + 0.313 * smoothstep(-0.78, 0.24, q.y) + ring * 0.042 + 0.047 * fleck;
    float bed = 0.087 + 0.081 * fleck + 0.134 * bell(4.3 * cell(2.13 * q.y - q.x + 0.13 * fleck));
    float high = mix(base, bed, smoothstep(0.071, 0.125, q.y));
    float dye = 0.16 + 0.086 * ring;
    float albedo = 0.48 + 0.093 * fleck + 0.147 * ring;
    for (int i = 0; i < 4; i++) {
        float k = float(i);
        float lane = q.x * 4.27 + 0.49 * k;
        float key = hash21(latticeCell(vec2(floor(lane + 0.5), k)));
        float len = (0.253 + 0.281 * key) * (0.583 + shape);
        float y = (q.y - 0.136 + 0.163 * k - 0.063 * key) / len;
        float x = cell(lane) - 0.089 * y - 0.087 * y * y * drive * sin(t + k);
        float cap = sqrt(max(0.0, 1.0 - 3.21 * min(0.0, y) * min(0.0, y)));
        float d = smax(abs(x) - 0.42 * cap * (1.0 - max(0.0, y)), max(y - 1.0, -y - 0.55), 0.13);
        float z = 0.516 + 0.052 * k + 0.064 * y + 0.216 * max(0.0, -d) + 0.035 * key + 0.046 * bell(9.71 * x) + 0.011 * pulse(y * 19.0);
        float mask = smoothstep(-0.022 - px() * 1.93, 0.049 + px() * 1.22, -d) * smoothstep(-0.018, 0.022, z - high);
        high = mix(high, z, mask);
        dye = mix(dye, 0.36 + 0.36 * key + 0.174 * y, mask);
        albedo = mix(albedo, 0.578 + 0.132 * y + 0.083 * bell(11.4 * x) + 0.112 * fleck, mask);
    }
    return vec4(high, albedo, dye, 0.27 + 0.46 * fleck);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 4.0635;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 3.24) * drive;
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
