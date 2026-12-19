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

const float TAU = 6.28318530718;

const float PI = 3.14159265359;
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

float pulse(float a) {
    return 0.5 + 0.5 * cos(a);
}

float aa(float dist, float width) {
    float w = max(0.000001, width);
    return 1.0 - smoothstep(-w, w, dist);
}

// A zero motion setting holds the default animation at the selected phase.
float travelAmount() {
    if (motion == 0.0) { return 0.72; }
    return motion;
}

vec3 pattern(vec2 p, float t) {
    vec2 q = p * 3.48 + travelAmount() * vec2(0.0, 0.48);
    q += travelAmount() * vec2(0.172, 0.129) * sin(q.yx * vec2(1.16, 1.73) + vec2(2.0 * t, -t));
    float w = px() * 3.6;
    float width = 0.057 + shape * 0.052;
    vec3 col = vec3(0.074, 0.055, 0.034);
    for (int i = 0; i < 4; i++) {
        float k = float(i);
        vec2 u = rot(q, 0.5 * PI * k);
        float z = abs(cell(u.x)) - 0.149;
        if (i > 1) {
            u = rot(q, PI * (0.25 + 0.5 * k)) * 1.41421356;
            z = cell(u.x - 0.5);
        }
        float d = abs(z) - width;
        float strand = hash21(ivec2(floor(vec2(floor(u.x + 0.5 - 0.5 * step(1.5, k)), k))));
        float grain = noise2(vec2(94.0 * z, u.y * 2.0));
        float sheen = pulse(0.71 * u.y + strand + travelAmount() * 2.74 * sin(2.0 * t - u.y + k + strand) + z * 16.0);
        vec3 fiber = mix(vec3(0.43, 0.195, 0.075), vec3(0.93, 0.67, 0.33), strand);
        fiber *= 0.61 + 0.33 * grain + 0.28 * sheen;
        fiber += vec3(0.92, 0.86, 0.56) * relief * bell((z + width * 0.34) * 102.0) * sheen;
        float layer = 1.0;
        float xCross = cell(q.x);
        float yCross = cell(q.y);
        if (i == 1 && xCross * yCross > 0.0) {
            layer = 1.0 - aa(abs(abs(xCross) - 0.149) - width, w);
        }
        if (i == 2) {
            layer = 1.0 - aa(abs(abs(xCross) - 0.149) - width, w);
        }
        if (i == 3) {
            layer = 1.0 - aa(abs(abs(yCross) - 0.149) - width, w);
        }
        float over = pulse(u.y * TAU * 2.0 + 0.43 * k);
        fiber *= 1.0 - relief * 0.31 * over;
        col *= 1.0 - layer * relief * 0.94 * bell(17.0 * d);
        col = mix(col, fiber, layer * aa(d, w));
    }
    return col;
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
