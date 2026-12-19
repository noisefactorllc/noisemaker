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

float hand2(vec2 a, vec2 b, vec2 p) {
    vec2 d = b - a;
    return d.x * (p.y - a.y) - d.y * (p.x - a.x);
}

// Reuse identical decagon vertices on both sides of each sector and across the polar seam.
const vec2 rim[10] = vec2[10](
    vec2(24.727469424, -8.034441854),
    vec2(24.727469424, 8.034441854),
    vec2(15.282416560, 21.034441854),
    vec2(0.000000000, 26.000000000),
    vec2(-15.282416560, 21.034441854),
    vec2(-24.727469424, 8.034441854),
    vec2(-24.727469424, -8.034441854),
    vec2(-15.282416560, -21.034441854),
    vec2(0.000000000, -26.000000000),
    vec2(15.282416560, -21.034441854)
);

vec3 pattern(vec2 p, float t) {
    vec2 uv = p + travelAmount() * vec2(0.0, 0.66);
    float sector = floor(angleOf(uv) * 10.0 / TAU + 0.5);
    vec2 a = vec2(0.0);
    int corner = (int(sector) + 10) % 10;
    vec2 b = rim[corner];
    vec2 c = rim[(corner + 1) % 10];
    if (fract(sector * 0.5) < 0.25) {
        vec2 swapEnd = b;
        b = c;
        c = swapEnd;
    }
    // Follow the containing Robinson triangle. Opposing halves share a base.
    bool thin = true;
    float invPhi = 0.61803398875;
    for (int i = 0; i < 9; i++) {
        vec2 tip = a;
        vec2 endB = b;
        vec2 endC = c;
        if (thin) {
            vec2 split = mix(tip, endB, invPhi);
            if (hand2(endC, split, uv) * hand2(endC, split, endB) >= 0.0) {
                a = endC;
                b = split;
                c = endB;
            } else {
                a = split;
                b = endC;
                c = tip;
                thin = false;
            }
        } else {
            vec2 j = mix(endB, tip, invPhi);
            vec2 k = mix(endB, endC, invPhi);
            if (hand2(k, tip, uv) * hand2(k, tip, endC) >= 0.0) {
                a = k;
                b = endC;
                c = tip;
            } else if (hand2(j, k, uv) * hand2(j, k, endB) >= 0.0) {
                a = j;
                b = k;
                c = endB;
            } else {
                a = k;
                b = j;
                c = tip;
                thin = true;
            }
        }
    }
    vec2 center = 0.5 * (b + c);
    vec2 d = uv - center;
    vec2 e = normalize(a - center);
    vec2 q = abs(vec2(dot(e, d), dot(vec2(-e.y, e.x), d))) / vec2(length(a - center), length(b - center));
    float edge = (1.0 - q.x - q.y) * length(b - center) * length(a - center) / length(a - b);
    float firing = t - 4.2 * length(center) + 0.81 * sin(2.0 * t - 2.57 * center.x);
    float axis = dot(e, vec2(cos(firing), sin(firing)));
    float id = 0.5 + 0.5 * sin(31.0 * center.x + 14.0 * center.y);
    vec3 glaze = mix(vec3(0.026, 0.061, 0.139), vec3(0.045, 0.53, 0.6), id);
    if (thin) { glaze = mix(vec3(0.49, 0.097, 0.026), vec3(0.99, 0.64, 0.19), id); }
    float stroke = 0.0011 + shape * 0.0052 + 0.0034 * travelAmount() * pulse(2.0 * firing);
    float vein = abs(length(vec2(q.x - 0.82 - 0.19 * sin(firing - 2.1 * q.y), q.y * 0.74)) - 0.47);
    float braid = min(abs(edge - 0.024), 0.167 * vein);
    float glint = pulse(t + 3.0 * uv.x + uv.y + 2.0 * id);
    float polish = bell(19.0 * (dot(uv - center, vec2(cos(firing), sin(firing))) + 0.094 * sin(3.0 * t + id * 6.0)));
    float imperfection = noise2(uv * 92.0);
    vec3 enamel = glaze * (0.63 + 0.19 * imperfection + 0.29 * axis * axis + relief * (0.28 * glint + 0.47 * polish));
    enamel *= 1.0 - relief * 0.82 * bell(72.0 * (edge - 0.007));
    vec3 gold = vec3(1.0, 0.74, 0.31) * (0.55 + 0.45 * glint);
    enamel = mix(enamel, gold, aa(braid - stroke, px()));
    enamel += relief * vec3(1.0, 0.87, 0.42) * bell(410.0 * (edge - 0.013)) * glint;
    return mix(vec3(0.041, 0.015, 0.022), enamel, smoothstep(0.003, 0.003 + px(), edge));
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
