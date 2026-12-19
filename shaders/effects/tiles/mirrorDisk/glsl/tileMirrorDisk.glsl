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
    vec2 v = p * 0.706;
    vec2 uv = wrap2(v) * 2.0;
    float r = length(uv);
    // A disk automorphism moves the focal point while keeping the rim fixed.
    vec2 focus = travelAmount() * vec2(0.576 * cos(t - 1.47 * floor(v.x + 0.5)), 0.249 * sin(2.0 * t + 1.77 * floor(v.y + 0.5)));
    vec2 num = uv - focus;
    vec2 den = vec2(1.0 - dot(focus, uv), focus.y * uv.x - focus.x * uv.y);
    float scale = 1.0 / dot(den, den);
    vec2 shifted = scale * vec2(dot(num, den), num.y * den.x - num.x * den.y);
    vec2 q = rot(shifted, 0.42 * travelAmount() * sin(t - 0.69 * sin(2.0 * t)));
    float stretch = (1.0 - dot(focus, focus)) * scale;
    float radius = min(0.999, length(shifted));
    float distanceToFocus = log((1.0 + radius) / (1.0 - radius));
    float growth = exp(-0.42 * distanceToFocus * distanceToFocus);
    // A geodesic orthogonal to the disk cuts a triangle with angles pi/4, pi/5 and pi/2.
    float k = cos(PI / 5.0);
    float offset = k / sqrt(k * k - 0.5);
    float r2 = offset * offset - 1.0;
    for (int i = 0; i < 14; i++) {
        q = abs(q);
        q = vec2(max(q.x, q.y), min(q.x, q.y));
        vec2 delta = q - vec2(offset, 0.0);
        float fold = r2 / max(0.00001, dot(delta, delta));
        if (fold <= 1.0 || r >= 1.0) { break; }
        q = vec2(offset, 0.0) + delta * fold;
        stretch *= fold;
    }
    float edge = min(q.y, min(0.70710678 * (q.x - q.y), length(q - vec2(offset, 0.0)) - sqrt(r2)));
    float petals = (0.039 + 0.021 * shape) * growth * cos(8.0 * angleOf(q));
    float d = abs(length(q) - 0.14 - 0.14 * shape - petals) - 0.023;
    float band = min(edge, abs(d));
    float w = min(0.051, px() * 1.43 * stretch);
    float f = pulse(log(stretch) * 1.42 + t * 2.0);
    vec3 ink = mix(vec3(0.017, 0.082, 0.119), vec3(0.19, 0.63, 0.47), f);
    ink = mix(ink, vec3(0.94, 0.22, 0.049) * (0.46 + 0.53 * f), growth * aa(d + 0.014, w));
    ink += vec3(1.0, 0.69, 0.23) * aa(band - 0.009, w) * (0.74 + 0.21 * f);
    ink *= 1.0 - relief * 0.73 * bell(57.0 * (edge - 0.031));
    ink = mix(ink, vec3(0.41, 0.36, 0.19), smoothstep(0.009, 0.078, px() * stretch));
    vec3 background = vec3(0.091, 0.021, 0.103) + vec3(0.27, 0.12, 0.11) * bell(91.0 * (r - 1.08));
    vec2 sub = wrap2(v - vec2(0.5)) * 2.0;
    float cut = 0.224 + 0.046 * cos(8.0 * angleOf(sub) + t);
    background += vec3(0.81, 0.49, 0.12) * bell(81.0 * (length(sub) - cut));
    return mix(background, ink, aa(r - 0.983, px() * 2.1)) + vec3(0.96, 0.78, 0.34) * bell(154.0 * (r - 0.98));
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
