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
    vec2 q = rot(p - vec2(-0.38, -0.16), drive * 0.26 * cos(t));
    float grain = fbm(p * 8.0);
    float high = 0.076 + 0.135 * grain;
    float dye = 0.26;
    float albedo = 0.28 + 0.22 * grain;
    for (int j = 0; j < 2; j++) {
        float k = float(j);
        vec2 w = (q - rot(vec2(1.45, 0.83), drive * 0.21 * cos(t)) * (1.0 - k)) / (0.69 + 0.171 * k);
        float dome = sqrt(max(0.0, 1.0 - dot(w, w)));
        vec2 uv = w / (1.0 + dome * 0.79);
        uv += vec2(sin(13.0 * uv.y), sin(8.0 * uv.x)) * 0.009 + vec2(cos(t), sin(t)) * drive * (0.048 - 0.042 * k);
        vec2 b = uv * 7.3;
        vec2 grid = vec2(1.0, 1.73205);
        vec2 f = fract(b / grid + vec2(0.5)) * grid - grid * 0.5;
        vec2 g = fract(b / grid) * grid - grid * 0.5;
        float hole = min(length(f), length(g)) - (0.24 + 0.17 * shape);
        float soften = min(0.19, 0.032 + px() * (8.0 - 5.2 * dome));
        float cage = smoothstep(-soften, soften, hole) * smoothstep(0.018, 0.233, dome);
        float level = 0.22 + 0.19 * k + dome * 0.293 + 0.046 * bell(9.0 * (hole - 0.085));
        float inner = bell(6.1 * cell(10.2 * uv.x - 1.72 * sin(6.4 * uv.y))) + bell(5.8 * cell(11.0 * uv.y + 0.741 * cos(4.0 * uv.x)));
        float h = mix(high, level - 0.22 + 0.043 * inner, smoothstep(0.063, 0.48, dome) * 0.87);
        high = mix(h, level, cage);
        albedo = mix(albedo, 0.506 + 0.344 * dome - 0.103 * w.y, cage);
        dye = mix(dye, 0.29 + k * 0.46, cage);
    }
    for (int i = 0; i < 11; i++) {
        float a = float(i) * 2.39996;
        float rnd = hash21(latticeCell(vec2(float(i), 3.0)));
        vec2 u = rot(q, a) - vec2(0.38 + rnd * 0.415, 0.0);
        float v = u.x / (0.4 + 0.56 * rnd);
        float socket = length(u);
        u.y += 0.058 * v * drive * sin(t + a);
        float gap = abs(u.y) - 0.009 - 0.029 * (1.0 - v) - 0.031 * bell(15.0 * v);
        float shaft = smin(socket - 0.085, smax(gap, max(-u.x, v - 1.0), 0.046), 0.025);
        float needle = 0.697 - 0.142 * rnd + 0.213 * v - 0.631 * shaft + 0.025 * bell(102.0 * u.y) + 0.026 * bell(73.0 * (socket - 0.063));
        float alpha = smoothstep(-0.005 - 0.78 * px(), 0.007 + 0.69 * px(), -shaft) * smoothstep(-0.015, 0.012, needle - high);
        high = mix(high, needle, alpha);
        dye = mix(dye, 0.92, alpha);
        albedo = mix(albedo, 0.718 + 0.133 * v, alpha);
    }
    return vec4(high, albedo, dye, 0.26 + grain * 0.36);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 0.3225;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 2.592) * drive;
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
