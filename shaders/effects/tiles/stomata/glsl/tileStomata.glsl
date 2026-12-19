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

float aa(float dist, float width) {
    float w = max(0.000001, width);
    return 1.0 - smoothstep(-w, w, dist);
}

// A zero motion setting holds the default animation at the selected phase.
float travelAmount() {
    if (motion == 0.0) { return 0.72; }
    return motion;
}

vec4 honey(vec2 q) {
    vec2 v = q * vec2(1.0, 0.57735027);
    vec2 a = wrap2(v) * vec2(1.0, 1.73205081);
    vec2 b = wrap2(v - vec2(0.5)) * vec2(1.0, 1.73205081);
    vec2 u = a;
    if (dot(b, b) < dot(a, a)) {
        u = b;
    }
    return vec4(u, floor((q - u) * vec2(2.0, 1.15470054) + vec2(0.5)));
}
float hexRad(vec2 v) {
    return max(abs(v.x), dot(abs(v), vec2(0.5, 0.8660254)));
}

vec3 pattern(vec2 p, float t) {
    vec2 q = rot(p, 0.75) * vec2(2.85, 1.65);
    q += 0.086 * sin(q.yx * 4.6 + vec2(0.3, 0.1)) + travelAmount() * vec2(0.0, 0.34);
    vec4 h = honey(q);
    float seed = hash21(ivec2(floor(h.zw)));
    float flow = sin(1.12 * h.w - 0.52 * h.z + 2.0 * t + 1.45 * sin(t - 1.17 * length(h.zw)));
    vec2 u = rot(h.xy, 0.44 * (seed - 0.5) + travelAmount() * 0.094 * flow);
    float w = 2.4 * px();
    float vein = 0.5 - hexRad(h.xy);
    float halo = 0.42 + 0.24 * noise2(q * 17.0);
    vec3 col = vec3(0.24, 0.45, 0.18) * (halo + 0.14 * seed) * (0.27 + 0.73 * smoothstep(0.01, 0.045, vein));
    col += vec3(0.51, 0.74, 0.35) * 0.28 * bell((vein - 0.021) * 130.0);
    float gap = 0.028 + 0.103 * shape + travelAmount() * 0.068 * flow;
    float bow = gap * max(0.0, 1.0 - u.y * u.y * 8.4);
    float x = abs(u.x) - bow - 0.086;
    vec2 g = vec2(x * 6.2, u.y * 2.42);
    float d = length(g);
    float pore = length(u * vec2(1.0 / max(gap, 0.018), 2.75));
    float z = sqrt(max(0.0, 1.0 - d * d));
    float nx = g.x * sign(u.x);
    float spec = max(0.0, 0.50 * g.y + 0.80 * z - 0.32 * nx);
    float dna = noise2(vec2(x, u.y) * 24.0);
    float grain = bell((dna - 0.74) * 10.0);
    float shade = clamp(0.69 + 0.5 * z + 0.26 * g.y - 0.48 * nx, 0.24, 1.36);
    vec3 bean = mix(vec3(0.023, 0.31, 0.214), vec3(0.67, 0.84, 0.30), dna);
    bean *= 0.67 + 0.16 * grain + relief * (shade - 0.68);
    bean += relief * (vec3(0.62, 0.94, 0.75) * pow(spec, 19.0) + vec3(0.4, 0.45, 0.18) * bell((d - 0.94) * 36.0));
    col *= 1.0 - relief * 0.84 * bell((d - 1.0) * 6.0);
    col = mix(col, bean, aa(d - 1.0, w * 5.0));
    col = mix(col, vec3(0.009, 0.049, 0.075), aa(pore - 0.91, w * 7.0));
    col += vec3(0.38, 0.84, 0.61) * relief * bell((pore - 1.04) * 17.0) * 0.49;
    vec3 tint = mix(vec3(0.62, 0.87, 1.21), vec3(1.12, 1.0, 0.76), pulse(q.x * 0.93 + 0.91 * q.y + travelAmount() * 1.86 * sin(t)));
    return tint * col * (0.92 + travelAmount() * 0.18 * sin(q.x * 2.5 + q.y * 1.1 + t * 2.0));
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
