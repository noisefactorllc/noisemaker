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

vec2 wrap2(vec2 p) {
    return fract(p + vec2(0.5)) - vec2(0.5);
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

float angleOf(vec2 p) {
    return atan(p.y, p.x + 0.0000001);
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
    vec2 grid = p * 1.119;
    vec2 q = wrap2(grid);
    vec2 crossUV = wrap2(grid - vec2(0.5));
    float w = px() * 1.119;
    vec2 id = floor(grid + vec2(0.5));
    float turn = 2.0 * t + PI * (id.x + id.y) + 0.97 * sin(t - 1.88 * length(id));
    float swell = 0.031 * travelAmount() * sin(turn);
    float size = 0.278 + 0.041 * shape + swell;
    float a = angleOf(q);
    float r = length(q);
    float d = min(max(abs(q.x), abs(q.y)), 0.70710678 * (abs(q.x) + abs(q.y))) - size;
    float vine = 8.0 * a + 4.61 * travelAmount() * cos(turn - 8.07 * r);
    float lobe = length(vec2((r - 0.171) * 0.294, r * sin(vine * 0.5))) - 0.059;
    float seed = r - 0.073 - 0.021 * cos(vine);
    vec3 cobalt = vec3(0.063, 0.138, 0.281);
    vec3 teal = vec3(0.137, 0.637, 0.631);
    vec3 white = vec3(0.918, 0.835, 0.693);
    vec3 copper = vec3(0.859, 0.434, 0.161);
    float ra = length(crossUV);
    float scroll = ra - 0.181 - 0.067 * cos(4.0 * angleOf(crossUV) + 2.93 * travelAmount() * sin(2.0 * t + 1.53 * length(grid - crossUV) - 5.2 * ra));
    vec3 glaze = mix(teal, cobalt, 0.42 * pulse(31.7 * ra));
    glaze = mix(glaze, white, aa(abs(scroll) - 0.014, w));
    glaze = mix(glaze, cobalt, aa(abs(scroll + 0.046) - 0.016, w));
    glaze = mix(glaze, copper, aa(ra - 0.081, w));
    glaze = mix(glaze, white, aa(ra - 0.037, w));
    vec3 star = mix(white, cobalt, aa(lobe - 0.011, w));
    star = mix(star, teal, aa(lobe + 0.011, w));
    star = mix(star, copper, aa(seed, w));
    star = mix(star, cobalt, aa(r - 0.047, w));
    star = mix(star, cobalt, aa(abs(d + 0.061) - 0.011, w));
    vec3 col = mix(glaze, star, aa(d, w));
    float filigree = bell(14.1 * cell(a * 32.0 / TAU + 0.291 * sin(r * 37.1)));
    col = mix(col, copper, aa(abs(d + 0.033) - 0.017, w) * (0.61 + 0.39 * filigree));
    float glint = pulse(4.31 * grid.x + 3.27 * sin(2.0 * t) + 2.37 * r);
    float craquelure = noise2(grid * 39.0);
    col *= 0.922 + 0.112 * craquelure;
    col *= 1.0 - 0.19 * relief * bell(41.0 * (d - 0.053));
    col *= 1.0 - 0.49 * relief * bell(53.3 * d);
    col += white * relief * (0.069 * glint + 0.36 * bell(137.31 * (d + 0.021)));
    return mix(col, cobalt * 0.39, aa(abs(d) - 0.009, w));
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
