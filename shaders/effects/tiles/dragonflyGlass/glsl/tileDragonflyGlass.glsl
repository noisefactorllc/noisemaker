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

float cell(float x) {
    return fract(x + 0.5) - 0.5;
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

float bell(float x) {
    return 1.0 / (1.0 + x * x);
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
    vec2 q = rot(p, 0.46) * vec2(6.7 - 4.4 * shape, 6.8);
    q += vec2(0.24 * q.y + travelAmount() * 0.29 * sin(t - 1.47 * q.y + 0.32 * cos(2.0 * q.x + t)), 0.45 * sin(q.x * 0.88) + travelAmount() * (0.41 + 0.17 * sin(1.07 * q.x - 2.0 * t)));
    vec4 h = facets(q, 0.78);
    float arch = 0.5 - abs(cell(q.y * 0.25 + 0.032 * sin(q.x * 1.33)));
    float d = min(h.z, arch * 1.05);
    float film = 0.84 * h.w + 0.43 * length(h.xy) + 0.53 * noise2(q * 1.5) + 0.13 * bell(h.z * 13.0);
    float gloss = sin(q.y * 0.79 - q.x * 1.3 + 2.3 * travelAmount() * sin(2.0 * t + 0.24 * q.x));
    vec3 membrane = vec3(0.47, 0.59, 0.64) + vec3(0.17, 0.20, 0.23) * cos(vec3(4.2, 2.1, 0.4) + vec3(4.7 * film + gloss * 2.9));
    membrane *= 0.65 + 0.21 * gloss + 0.095 * noise2(q * 48.0);
    membrane += vec3(0.48, 0.78, 0.75) * relief * bell((gloss - 0.83 + 0.37 * h.x) * 6.7);
    vec3 vein = vec3(0.084, 0.057, 0.062) + vec3(0.92, 0.52, 0.18) * relief * bell((d - 0.017) * 92.0) * (0.61 + 0.32 * gloss);
    membrane *= 1.0 - 0.58 * relief * bell(arch * 12.0);
    membrane += vec3(0.52, 0.87, 0.98) * relief * 0.34 * bell((d - 0.064) * 62.0);
    return mix(vein, membrane * (1.0 - relief * 0.72 * bell(14.0 * d)), smoothstep(0.019, 0.029 + px() * 4.8, d));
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
