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

float chairEdge(vec2 p) {
    return min(min(p.x, p.y), min(2.0 - max(p.x, p.y), max(1.0 - p.x, 1.0 - p.y)));
}

vec3 pattern(vec2 p, float t) {
    vec2 uv = p * 0.91 + vec2(0.71 + 0.112 * sin(t - 2.37 * p.y), 0.069 * sin(2.0 * t - 1.9 * p.x)) * travelAmount();
    vec2 q = fract(uv / vec2(3.0, 2.0)) * vec2(3.0, 2.0);
    if (q.x > 2.0 || (q.x > 1.0 && q.y > 1.0)) { q = vec2(3.0, 2.0) - q; }
    float parent = 10.0;
    float hueKey = 0.0;
    float dir = 0.0;
    for (int i = 0; i < 3; i++) {
        parent = min(parent * 2.0, chairEdge(q));
        q *= 2.0;
        dir = 0.0;
        if (q.x > 1.0 && q.y > 1.0 && q.x < 3.0 && q.y < 3.0) {
            q -= vec2(1.0);
            dir = 1.0;
        } else if (q.x > 2.0) {
            q = vec2(4.0 - q.x, q.y);
            dir = 2.0;
        } else if (q.y > 2.0) {
            q = vec2(q.x, 4.0 - q.y);
            dir = 3.0;
        }
        hueKey = 0.52 * hueKey + dir * 0.25;
    }
    float rim = chairEdge(q);
    float wave = pulse(t + 9.7 * hueKey + 1.19 * sin(2.0 * t - 1.87 * uv.y + uv.x));
    float w = 5.9 * px();
    float inset = 0.026 + 0.064 * shape + 0.139 * wave * wave * travelAmount();
    vec3 dye = mix(vec3(0.092, 0.39, 0.43), vec3(0.96, 0.73, 0.41), wave);
    if (dir > 1.4) { dye = mix(vec3(0.68, 0.096, 0.052), vec3(0.99, 0.41, 0.073), wave); }
    dye *= 0.79 + 0.18 * q.y + relief * (0.57 * bell(34.0 * (rim - inset - 0.092)) - 0.5 * bell(41.0 * (rim - inset - 0.036)));
    float gap = min(rim - inset, parent * 1.34 - inset - 0.081);
    vec3 under = vec3(0.039, 0.029, 0.071) + vec3(0.22, 0.092, 0.019) * bell(14.0 * (parent - 0.053)) * wave;
    return mix(under, dye, smoothstep(-w, w, gap));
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
