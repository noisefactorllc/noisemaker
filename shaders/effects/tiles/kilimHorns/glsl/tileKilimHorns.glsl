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

float box2(vec2 p, vec2 b) {
    vec2 q = abs(p) - b;
    return length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0);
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
    vec2 g = vec2(1.048, 1.091) * p;
    float w = px() * 1.091;
    float k = 2.0 * t + 1.1 * sin(t + 1.81 * g.x - 0.91 * g.y);
    float dy = 0.123 * travelAmount() * sin(k + PI * g.x);
    vec2 v = g + vec2(0.087 * travelAmount() * sin(PI * g.y + k), dy);
    vec2 u = abs(wrap2(v));
    vec2 corner = vec2(0.5) - u;
    float h = 1.0 / 17.0;
    float terrace = (floor(u.x / h) + 0.5) * h;
    float lineX = (floor(u.y / h) + 0.5) * h;
    float cut = 0.5 - terrace - u.y;
    float stair = min(abs(cut), abs(0.5 - lineX - u.x));
    float alt = step(cut, 0.0);
    vec2 q = mix(u, corner, alt);
    float reach = 0.187 + 0.063 * shape + 0.033 * travelAmount() * sin(k + PI * alt);
    float horn = min(box2(q - vec2(reach * 0.5, 0.067), vec2(reach * 0.5, 0.028)), box2(q - vec2(reach, 0.114), vec2(0.028, 0.078)));
    horn = min(horn, box2(q - vec2(reach - 0.053, 0.153), vec2(0.077, 0.021)));
    float tileD = q.x + q.y;
    float tooth = abs(q.x - 0.079) + abs(q.y - 0.247) - 0.057;
    float mark = min(min(horn, tooth), abs(tileD - 0.412) - 0.016);
    vec3 red = vec3(0.752, 0.159, 0.091);
    vec3 black = vec3(0.091, 0.129, 0.148);
    vec3 wool = vec3(0.984, 0.865, 0.634);
    vec3 sun = vec3(0.996, 0.618, 0.158);
    vec3 col = mix(red, black, alt);
    col = mix(col, mix(wool, sun, alt), aa(mark, w));
    col = mix(col, mix(black, red, alt), aa(min(tileD - 0.089, tooth + 0.041), w));
    col = mix(col, mix(sun, wool, alt), aa(abs(tileD - 0.056) - 0.012, w));
    col = mix(col, wool, aa(stair - 0.013, w));
    float weft = pulse(TAU * v.y * 77.0) * pulse(56.0 * TAU * v.x);
    float pile = noise2(v * vec2(83.0, 63.0));
    col *= 0.991 + relief * ((0.319 * weft - 0.096) * (1.0 - smoothstep(0.003, 0.009, w)) + 0.491 * (pile - 0.5));
    return col * (1.0 - relief * 0.47 * bell(76.0 * mark));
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
