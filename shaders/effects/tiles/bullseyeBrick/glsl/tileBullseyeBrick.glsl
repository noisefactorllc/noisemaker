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

vec3 pattern(vec2 p, float t) {
    vec2 q = p * vec2(2.08, 3.13) + travelAmount() * vec2(0.0, 0.17);
    q += vec2(0.5 * floor(q.y), 0.0);
    vec2 u = fract(q) - vec2(0.5);
    float d = 0.5 - max(abs(u.x), abs(u.y));
    float r = length(u * vec2(1.44, 1.0));
    float arrival = 2.0 * t - dot(floor(q), vec2(1.33, 0.71));
    float ring = pulse(59.0 * r - 3.0 * arrival + 0.25 * sin(u.y * 23.0));
    vec2 lens = u * (0.39 * shape / (0.043 + r * r) + 0.109 * ring - 0.74 * bell(d * 21.0));
    vec2 ray = p * 2.71 + lens + travelAmount() * vec2(1.11 * sin(arrival - 7.0 * r), 0.77 * cos(3.0 * t - 3.8 * p.x));
    float ribbon = pulse(2.44 * ray.x - 2.83 * ray.y);
    float crossing = pulse(1.98 * ray.x + 2.12 * ray.y);
    vec3 col = mix(vec3(0.024, 0.13, 0.18), vec3(0.081, 0.61, 0.69), crossing);
    col = mix(col, vec3(0.92, 0.48, 0.19), smoothstep(0.58, 0.91, ribbon));
    col *= 0.77 + 0.18 * ring - 0.15 * bell(d * 11.0);
    col += vec3(0.89, 0.96, 0.92) * relief * (pow(crossing, 9.0) * 0.36 + 0.62 * bell((r - 0.112) * 73.0) + bell((d - 0.062) * 86.0) * (u.y - u.x + 0.43));
    col += vec3(0.86, 0.97, 1.0) * relief * 0.61 * bell(length(u - vec2(-0.037, 0.056)) * 47.0);
    return mix(vec3(0.052, 0.089, 0.107), col, smoothstep(0.021, 0.043, d));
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
