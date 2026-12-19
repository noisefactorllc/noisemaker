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

// A zero motion setting holds the default animation at the selected phase.
float travelAmount() {
    if (motion == 0.0) { return 0.72; }
    return motion;
}

vec3 pattern(vec2 p, float t) {
    vec2 x = p * 3.16;
    vec2 n = floor(x);
    vec2 center = vec2(0.0);
    float best = 8.0;
    float edge = 8.0;
    float seed = 0.0;
    float tide = 0.0;
    for (int i = 0; i < 9; i++) {
        vec2 id = n + vec2(float(i % 3) - 1.0, float(i / 3) - 1.0);
        float key = hash21(ivec2(floor(8.0 * fract(id / 8.0) + vec2(0.01))));
        float h = pulse(5.3 * key + t - TAU * (id.x - id.y) / 8.0);
        vec2 u = id + vec2(0.5) + 0.198 * vec2(cos(key * 3.7 + t - TAU * id.y / 8.0), sin(key * 2.3 - 2.0 * t + TAU * id.x / 4.0)) * travelAmount();
        float d = dot(x - u, x - u) - (0.064 + 0.22 * shape) * h;
        edge = min(edge, max(best, d));
        if (d < best) {
            best = d;
            center = u;
            seed = key;
            tide = h;
        }
    }
    vec2 q = x - center;
    float margin = edge - best;
    vec3 color = mix(vec3(0.025, 0.11, 0.22), vec3(0.11, 0.79, 0.58), seed);
    if (seed > 0.71) { color = mix(vec3(0.98, 0.21, 0.09), vec3(0.91, 0.77, 0.29), tide); }
    float glint = bell(6.1 * (q.x + (seed - 0.5) * q.y - 0.29 * cos(t + seed * 4.1)));
    color *= 0.66 + 0.21 * q.y + 0.31 * tide + 0.22 * pulse(6.2 * margin + 7.8 * seed + t);
    color += (vec3(0.38, 0.54, 0.71) * glint + vec3(0.46, 0.67, 0.91) * bell(28.0 * (margin - 0.133))) * relief;
    color *= 0.094 + 0.906 * smoothstep(0.0, 0.079 + px() * 2.1, margin);
    return color;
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
