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

vec3 face8(vec2 p, vec2 e, vec2 g, vec2 k, vec2 l, vec2 a, vec2 b, vec2 u, vec2 v) {
    vec2 delta = -2.0 * wrap2(0.5 * vec2(dot(k, p), dot(l, p)));
    float h = dot(u, v);
    float det = 1.0 - h * h;
    // The acceptance window can cross a rounding boundary in either axis.
    // Remove the fractional displacement within the face before testing its center.
    vec3 best = vec3(0.0, 0.0, 4.0);
    for (int i = 0; i < 4; i++) {
        vec2 shift = vec2(float(i % 2), float(i / 2));
        if ((shift.x > 0.0 && abs(delta.x) < 0.79) || (shift.y > 0.0 && abs(delta.y) < 0.79)) { continue; }
        vec2 d = delta - shift * 2.0 * sign(delta);
        vec2 ab = (d - h * d.yx) / det;
        vec2 win = ab.x * u + ab.y * v;
        vec2 q = fract(0.5 * vec2(dot(e, p) + dot(a, win), dot(g, p) + dot(b, win))) - vec2(0.5);
        vec2 c = win - q.x * a - q.y * b;
        vec2 test = vec2(dot(c, u), dot(c, v));
        vec2 inside = abs(test - h * test.yx) / det;
        float r = max(inside.x, inside.y);
        if (r < best.z) { best = vec3(q, r); }
        if (r <= 0.5) { break; }
    }
    return best;
}

vec3 pattern(vec2 p, float t) {
    vec2 x = 3.13 * p + travelAmount() * vec2(1.0, 0.0);
    vec3 face = vec3(0.0, 0.0, 2.0);
    vec3 candidate = face;
    vec2 e = vec2(0.0);
    vec2 g = vec2(0.0);
    // Choose the complementary axes whose intersection lies inside the acceptance window.
    candidate = face8(x, vec2(1.0, 0.0), vec2(0.707106781, 0.707106781), vec2(0.0, 1.0), vec2(-0.707106781, 0.707106781), vec2(1.0, 0.0), vec2(-0.707106781, 0.707106781), vec2(0.0, -1.0), vec2(0.707106781, 0.707106781));
    if (candidate.z < face.z) {
        face = candidate;
        e = vec2(1.0, 0.0);
        g = vec2(0.707106781, 0.707106781);
    }
    candidate = face8(x, vec2(1.0, 0.0), vec2(0.0, 1.0), vec2(0.707106781, 0.707106781), vec2(-0.707106781, 0.707106781), vec2(1.0, 0.0), vec2(0.0, -1.0), vec2(-0.707106781, 0.707106781), vec2(0.707106781, 0.707106781));
    if (candidate.z < face.z) {
        face = candidate;
        e = vec2(1.0, 0.0);
        g = vec2(0.0, 1.0);
    }
    candidate = face8(x, vec2(1.0, 0.0), vec2(-0.707106781, 0.707106781), vec2(0.707106781, 0.707106781), vec2(0.0, 1.0), vec2(1.0, 0.0), vec2(0.707106781, 0.707106781), vec2(-0.707106781, 0.707106781), vec2(0.0, -1.0));
    if (candidate.z < face.z) {
        face = candidate;
        e = vec2(1.0, 0.0);
        g = vec2(-0.707106781, 0.707106781);
    }
    candidate = face8(x, vec2(0.707106781, 0.707106781), vec2(0.0, 1.0), vec2(1.0, 0.0), vec2(-0.707106781, 0.707106781), vec2(-0.707106781, 0.707106781), vec2(0.0, -1.0), vec2(1.0, 0.0), vec2(0.707106781, 0.707106781));
    if (candidate.z < face.z) {
        face = candidate;
        e = vec2(0.707106781, 0.707106781);
        g = vec2(0.0, 1.0);
    }
    candidate = face8(x, vec2(0.707106781, 0.707106781), vec2(-0.707106781, 0.707106781), vec2(1.0, 0.0), vec2(0.0, 1.0), vec2(-0.707106781, 0.707106781), vec2(0.707106781, 0.707106781), vec2(1.0, 0.0), vec2(0.0, -1.0));
    if (candidate.z < face.z) {
        face = candidate;
        e = vec2(0.707106781, 0.707106781);
        g = vec2(-0.707106781, 0.707106781);
    }
    candidate = face8(x, vec2(0.0, 1.0), vec2(-0.707106781, 0.707106781), vec2(1.0, 0.0), vec2(0.707106781, 0.707106781), vec2(0.0, -1.0), vec2(0.707106781, 0.707106781), vec2(1.0, 0.0), vec2(-0.707106781, 0.707106781));
    if (candidate.z < face.z) {
        face = candidate;
        e = vec2(0.0, 1.0);
        g = vec2(-0.707106781, 0.707106781);
    }

    vec2 q = face.xy;
    vec2 local = e * q.x + g * q.y;
    vec2 center = x - local;
    float id = pulse(18.0 * center.x + 9.0 * center.y);
    float square = 1.0 - step(0.4, abs(dot(e, g)));
    float distanceToEdge = min(0.5 - abs(q.x), 0.5 - abs(q.y));
    float glint = t - 1.76 * length(center) + 0.61 * sin(2.0 * t + id);
    float r = length(local) / ((0.147 + 0.123 * shape + 0.048 * travelAmount() * cos(glint)) * (1.0 + 0.39 * square));
    float z = sqrt(max(0.0, 1.0 - r * r));
    vec3 normal = vec3(normalize(local + vec2(0.00001, 0.0)) * r, z);
    float spec = max(0.0, dot(normal, vec3(0.6 * cos(glint), 0.6 * sin(glint), 0.8)));
    vec3 glass = mix(vec3(0.09, 0.42, 0.73), vec3(0.34, 0.92, 0.76), square);
    glass *= (0.21 + id * 0.29 + z * 0.37);
    glass += relief * (vec3(1.2) * pow(min(1.0, spec), 39.0) + vec3(0.22, 0.37, 0.43) * bell(14.0 * (r - 0.88)));
    float shine = pulse(t + 4.0 * (local.x + local.y) + 1.4 * id);
    vec3 col = vec3(0.053, 0.128, 0.21) * (0.68 + id);
    col += vec3(1.0, 0.55, 0.26) * (0.23 + 0.68 * shine) * (bell(64.0 * (distanceToEdge - 0.05)) + bell(18.0 * (r - 1.14)));
    col += vec3(0.16, 0.32, 0.41) * bell(74.0 * (abs(q.x) - abs(q.y))) * distanceToEdge;
    float caustic = length(local + 0.067 * vec2(cos(glint), sin(2.0 * glint + id)));
    col *= 1.0 - 0.62 * relief * bell(24.0 * (caustic - 0.31));
    glass += relief * vec3(0.19, 0.42, 0.45) * bell(18.0 * (caustic - 0.13));
    return mix(col, glass, aa(r - 1.0, px() * 11.6));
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
