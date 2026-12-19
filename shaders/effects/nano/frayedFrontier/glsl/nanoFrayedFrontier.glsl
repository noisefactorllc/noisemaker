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

const float TAU = 6.28318530718;
const float PI = 3.14159265359;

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

float cycle() {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
vec4 specimen(vec2 p, float t, float drive) {
    vec2 q = rot(p, -0.42);
    q.y += 0.178 * sin(1.64 * q.x + 0.37 * drive * sin(t));
    float grit = fbm(q * vec2(3.2, 19.4));
    float opening = 0.14 + 0.68 * shape + 0.13 * drive * sin(t);
    float gap = abs(q.x - 0.19 * sin(4.33 * q.y) - 0.28 * (grit - 0.5));
    float widthY = 0.636 + 0.18 * sin(q.x * 1.8 + 1.0);
    float d = smax(abs(q.y) - widthY, opening - gap, 0.18);
    float mask = 1.0 - smoothstep(-0.039, 0.046, d);
    float cable = 0.321 + 0.169 * grit + 0.174 * exp(-3.8 * q.y * q.y);
    cable += 0.031 * cos(88.0 * q.y + grit * 1.26);
    vec4 sheet = vec4(mix(0.093 + 0.083 * grit, cable, mask), 0.38 + mask * 0.29, 0.31, 0.7);
    for (int i = 0; i < 18; i++) {
        float j = float(i);
        float seed = hash21(latticeCell(vec2(j, 30.0)));
        float x = q.x * cos(PI * j);
        float curl = 0.43 * exp(-2.8 * x * x) * sin(3.6 * x + 6.3 * seed + drive * sin(t + j));
        float v = q.y - (j - 8.5) * 0.073 + 0.044 * sin(j * 1.19) - curl;
        float endX = opening - 0.91 * seed + 0.097 * sin(2.74 * j);
        float r = (0.025 + 0.023 * seed) * smoothstep(-0.146, 0.29, x - endX);
        float dist = length(vec2(min(x - endX, 0.0), v)) - r;
        float whisker = 0.043 * sin(x * 5.36 + j + drive * sin(t)) - r * 1.46;
        float fuzz = length(vec2(min(x - endX + 0.091 * seed, 0.0), v - whisker));
        dist = smin(dist, fuzz - 0.011, 0.017);
        float h = 0.427 + 0.29 * seed + 0.095 * curl + 0.078 * sqrt(max(0.0, -dist / 0.05));
        float aa = max(0.009, 1.8 * px());
        float useF = (1.0 - smoothstep(-aa, aa, dist)) * smoothstep(0.0, 0.064, h - sheet.x);
        sheet = mix(sheet, vec4(h, 0.556 + 0.096 * grit + 0.089 * seed, 0.257 + 0.46 * seed, 0.47), useF);
    }
    return sheet;
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 0.516;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 2.16) * drive;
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
