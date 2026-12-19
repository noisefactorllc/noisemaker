#version 300 es
precision highp float;
precision highp int;
const bool nmExtendedColor = false;

// Linear Display P3 to linear sRGB (D65).
vec3 nmP3Linear(vec3 c) {
    return vec3(dot(c.rg, vec2(1.22493995, -0.224940095)),
                dot(c.rg, vec2(-0.042056822, 1.04205693)),
                dot(c, vec3(-0.019637657, -0.078635984, 1.09827363)));
}

// Keep the authored primaries through the optics, then return signed, encoded sRGB.
vec3 nmP3ToWorking(vec3 c) {
    vec3 m = abs(c);
    vec3 decoded = sign(c) * mix(pow((m + vec3(0.055)) / 1.055, vec3(2.4)), m / 12.92, lessThanEqual(m, vec3(0.04045)));
    vec3 rgb = nmP3Linear(decoded);
    m = abs(rgb);
    return sign(rgb) * mix(1.055 * pow(m, vec3(1.0 / 2.4)) - vec3(0.055), m * 12.92, lessThanEqual(m, vec3(0.0031308)));
}


uniform vec2 fullResolution;
uniform vec2 tileOffset;
uniform float time;
uniform float zoom;
uniform float rotation;
uniform float phase;
uniform float shape;
uniform float relief;
uniform float motion;
uniform float hueRotation;
out vec4 fragColor;

const float PI = 3.14159265359;
const float TAU = 6.28318530718;

float px() {
    return 2.0 / (fullResolution.y * zoom);
}

vec2 rot(vec2 p, float a) {
    return cos(a) * p + sin(a) * vec2(-p.y, p.x);
}

float hash21(ivec2 id) {
    uint x = uint(id.x) * 1597334677u + uint(id.y) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return float((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
}

float noise2(vec2 p) {
    ivec2 a = ivec2(floor(p));
    vec2 f = fract(p);
    vec2 u = f * f * (vec2(3.0) - 2.0 * f);
    float b = mix(hash21(a), hash21(a + ivec2(1, 0)), u.x);
    float c = mix(hash21(a + ivec2(0, 1)), hash21(a + ivec2(1)), u.x);
    return mix(b, c, u.y);
}

float fbm(vec2 p) {
    vec2 q = p;
    float value = 0.0;
    float scale = 0.5333333;
    for (int i = 0; i < 4; i++) {
        value += scale * noise2(q);
        q = vec2(q.x * 1.72 - q.y * 1.13, q.x * 1.13 + q.y * 1.72) + vec2(8.4, 4.6);
        scale *= 0.5;
    }
    return value;
}

float bell(float x) {
    return 1.0 / (1.0 + x * x);
}

float pulse(float a) {
    return 0.5 + 0.5 * cos(a);
}

// A zero motion setting holds the default animation at the selected phase.
float travelAmount() {
    if (motion == 0.0) { return 0.72; }
    return motion;
}

vec4 facets(vec2 q, float jitter) {
    vec2 center = floor(q);
    vec2 u = vec2(0.0);
    float best = 8.0;
    float nextBest = 8.0;
    float key = 0.0;
    for (int j = -1; j <= 1; j++) {
        for (int i = -1; i <= 1; i++) {
            vec2 id = center + vec2(float(i), float(j));
            float k = hash21(ivec2(floor(id)));
            vec2 offset = vec2(k, hash21(ivec2(floor(id + vec2(78.0, 0.0))))) - vec2(0.5);
            vec2 v = q - id - vec2(0.5) - jitter * offset;
            float r = dot(v, v);
            if (r < best) {
                nextBest = best;
                best = r;
                u = v;
                key = k;
            } else {
                nextBest = min(nextBest, r);
            }
        }
    }
    return vec4(u, 0.5 * (sqrt(nextBest) - sqrt(best)), key);
}

vec3 pattern(vec2 p, float t) {
    vec2 q = rot(p, -0.32) * 3.4 + travelAmount() * vec2(0.47, 0.0);
    float grain = fbm(q * 6.2);
    vec4 h = facets(q + 0.18 * vec2(grain, noise2(q * 3.5)), 0.77);
    float w = 0.008 + 0.068 * shape;
    float d = h.z - w;
    float cloud = 0.47 * h.w + 0.59 * grain;
    float light = pulse(q.x + q.y * 1.4 + travelAmount() * (2.16 * sin(t * 2.0 - grain * 3.9 + 0.53 * q.y) + 1.07 * cos(t + q.x - q.y)) + 1.2 * h.x);
    vec3 gem = mix(vec3(0.008, 0.145, 0.236), vec3(0.27, 0.88, 0.76), cloud);
    float seam = bell((grain + 0.24 * h.w - 0.754) * 69.0);
    gem = mix(gem, vec3(0.46, 0.31, 0.145), 0.54 * seam);
    gem *= 0.63 + 0.42 * light + 0.15 * noise2(q * 49.0);
    gem += relief * vec3(0.62, 0.91, 0.93) * (0.34 * bell((light - 0.978) * 28.0) + 0.32 * bell(82.0 * (d - 0.042)));
    vec3 vein = vec3(0.12, 0.056, 0.033) + vec3(0.92, 0.65, 0.29) * smoothstep(0.39, 0.71, grain) * (0.6 + 0.47 * light);
    vein += vec3(0.92, 0.72, 0.28) * relief * light * bell((d + 0.007) * 123.0);
    vein *= 0.43 + 0.73 * bell((d + w * 0.55) * 120.0);
    gem *= 1.0 - relief * 0.71 * bell((d - 0.014) * 29.0);
    return mix(vein, gem, smoothstep(-px() * 3.0, px() * 3.0, d));
}

void main() {
    vec2 p = (2.0 * (gl_FragCoord.xy + tileOffset) - fullResolution) / (fullResolution.y * zoom);
    float t = TAU * fract(time + phase);
    if (motion == 0.0) { t = TAU * fract(phase); }
    vec3 color = pattern(rot(p, -rotation * PI / 180.0), t);
    // Rotate chroma around the neutral axis without changing the grays.
    vec3 axis = vec3(0.57735026919);
    float a = TAU * (hueRotation / 360.0);
    vec3 shifted = color * cos(a) + cross(axis, color) * sin(a) + axis * dot(axis, color) * (1.0 - cos(a));
    if (nmExtendedColor) { fragColor = vec4(nmP3ToWorking(shifted), 1.0); return; }
    fragColor = vec4(clamp(shifted, vec3(0.0), vec3(1.0)), 1.0);
}
