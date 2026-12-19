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

float bell(float x) {
    return 1.0 / (1.0 + x * x);
}

// A zero motion setting holds the default animation at the selected phase.
float travelAmount() {
    if (motion == 0.0) { return 0.72; }
    return motion;
}

float triHeight(vec2 i, float t) {
    return mix(0.5 + 0.43 * sin(1.49 * i.x + 1.85 * i.y - 2.0 * t), hash21(ivec2(floor(i))), 0.08 + 0.54 * shape);
}

vec3 pattern(vec2 p, float t) {
    vec2 v = p * 3.11;
    vec2 grid = vec2(v.x - 0.577350269 * v.y, v.y * 1.15470054);
    grid += 0.263 * travelAmount() * vec2(sin(v.y * 2.08 + t + 0.61 * sin(2.0 * t - v.y)), cos(v.x * 1.73 - 2.0 * t));
    vec2 n = floor(grid);
    vec2 q = fract(grid);
    float flip = step(1.0, q.x + q.y);
    q = abs(q - vec2(flip));
    vec2 a = n + vec2(flip);
    vec2 b = n + vec2(1.0 - flip, flip);
    vec2 c = n + vec2(flip, 1.0 - flip);
    vec3 height = vec3(triHeight(a, t), triHeight(b, t), triHeight(c, t));
    float z = dot(vec3(1.0 - q.x - q.y, q.x, q.y), height);
    vec2 slope = (height.yz - vec2(height.x)) * (1.0 - 2.0 * flip) * (0.32 + 2.6 * relief);
    vec3 normal = normalize(vec3(-slope.x, 0.577350269 * slope.x - 1.15470054 * slope.y, 1.0));
    vec3 sun = normalize(vec3(0.8 + 0.4 * cos(t), 0.74 * sin(2.0 * t), 0.77));
    float lambert = max(0.0, dot(normal, sun));
    float spec = pow(max(0.0, dot(normal, normalize(sun + vec3(0.0, 0.0, 1.0)))), 23.0);
    vec3 dye = mix(vec3(0.139, 0.079, 0.39), vec3(1.0, 0.33, 0.084), z);
    float edge = min(1.0 - q.x - q.y, min(q.x, q.y));
    float fresnel = 1.0 - normal.z;
    dye = mix(dye, vec3(0.49, 0.51, 0.97), fresnel * fresnel);
    float contour = bell(25.0 * cell(z * 3.0 - t / TAU));
    dye += vec3(0.37, 0.26, 0.49) * contour * relief;
    return dye * (0.46 + 0.79 * lambert) + vec3(0.97, 0.73, 0.61) * (0.94 * spec + 0.197 * bell(67.0 * edge));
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
