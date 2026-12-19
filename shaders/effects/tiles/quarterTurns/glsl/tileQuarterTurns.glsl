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
    vec2 v = 2.73 * p + vec2(0.62, 0.0) * travelAmount();
    vec2 n = floor(v);
    vec2 q = fract(v);
    if (hash21(ivec2(floor(n))) < 0.5) { q.x = 1.0 - q.x; }
    float over = step(1.0, q.x + q.y);
    vec2 corner = abs(q - vec2(over));
    float dist = length(corner) - 0.5;
    float gap = abs(dist);
    float phi = atan(corner.y, corner.x + 0.000001);
    float order = 1.0 - 2.0 * fract(0.5 * (n.y + n.x)) * 2.0;
    float arc = phi * order;
    float width = 0.11 + 0.083 * shape + 0.046 * travelAmount() * sin(2.0 * t - 2.81 * v.x + 1.43 * v.y);
    float rim = gap - width;
    float w = px() * 2.29;
    float gloss = pulse(2.0 * t + 1.67 * v.x + 1.3 * v.y);
    float tide = pulse(16.0 * arc + 3.0 * t + 1.07 * sin(t + 1.28 * v.x + 1.74 * v.y));
    float zip = pulse(40.0 * arc - 4.0 * t);
    vec3 floorColor = vec3(0.029, 0.058, 0.119) + vec3(0.13, 0.11, 0.16) * bell(151.0 * (gap - width - 0.036));
    vec3 enamel = mix(vec3(0.018, 0.42, 0.45), vec3(0.039, 0.91, 0.76), tide);
    enamel *= 0.27 + 0.73 * sqrt(max(0.0, 1.0 - dist * dist / (width * width)));
    enamel += vec3(0.98, 0.53, 0.091) * aa(abs(gap - 0.66 * width) - 0.025, w);
    enamel *= 0.56 + 0.26 * zip + 0.21 * gloss;
    enamel += vec3(1.0, 0.93, 0.57) * relief * (0.24 + 0.76 * gloss) * bell(85.0 * (gap - 0.42 * width));
    float filament = smoothstep(0.78, 0.99, pulse(4.0 * arc + 2.0 * t));
    enamel += vec3(0.72, 0.84, 0.38) * filament * aa(gap - 0.026, w);
    floorColor += vec3(0.13, 0.23, 0.29) * bell(41.0 * (gap - 0.28)) * gloss;
    return mix(floorColor, enamel, aa(rim, w));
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
