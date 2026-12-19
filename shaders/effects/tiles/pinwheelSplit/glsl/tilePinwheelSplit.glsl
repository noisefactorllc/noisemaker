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

float pinDist(vec2 q) {
    return min(min(q.x, q.y), 0.447213595 * (2.0 - q.x - 2.0 * q.y));
}

vec3 pattern(vec2 p, float t) {
    // Precompute the fixed grid rotation so subdivision starts in the same basis on both backends.
    vec2 basis = 0.993622291 * p + 0.112759671 * vec2(-p.y, p.x);
    vec2 x = basis * 0.524 + travelAmount() * vec2(0.38, 0.0);
    vec2 q = fract(x / vec2(2.0, 1.0)) * vec2(2.0, 1.0);
    float orient = 0.0;
    float handedness = 1.0;
    if (q.x + q.y * 2.0 > 2.0) { q = vec2(2.0, 1.0) - q; orient = PI; }
    float rim = 6.0;
    float detail = 1.0;
    float tag = 0.0;
    // Split along the altitude and the midpoints of the larger child.
    for (int i = 0; i < 3; i++) {
        rim = min(rim, pinDist(q) * detail);
        vec2 foot = vec2(0.4, 0.8);
        vec2 lng = vec2(-0.4, -0.8);
        vec2 sht = vec2(-0.4, 0.2);
        if (q.x * 2.0 > q.y) {
            lng = vec2(0.8, -0.4);
            sht = vec2(-0.2, -0.4);
            if (q.x + 2.0 * q.y < 1.0) {
                foot = vec2(0.2, 0.4);
            } else if (q.x > q.y * 0.5 + 1.0) {
                foot = vec2(1.2, 0.4);
            } else if (4.0 * q.x + 3.0 * q.y < 4.0) {
                // Divide the inner rectangle on the opposite diagonal. Its
                // children must have the other handedness for new directions.
                foot = vec2(0.2, 0.4);
                sht = -sht;
            } else {
                foot = vec2(1.2, 0.4);
                lng = -lng;
            }
        }
        tag = tag * 0.39 + foot.x + foot.y;
        orient += handedness * angleOf(lng);
        handedness *= sign(lng.x * sht.y - lng.y * sht.x);
        q = vec2(dot(q - foot, lng) * 2.5, dot(q - foot, sht) * 5.0);
        detail *= 0.447213595;
    }
    float fine = pinDist(q) * detail;
    float r = pulse(orient + 1.7 * tag + t + 1.48 * sin(2.0 * t + 1.9 * basis.x - basis.y));
    vec3 ink = mix(vec3(0.05, 0.17, 0.23), vec3(0.12, 0.73, 0.74), r);
    if (tag > 1.71) { ink = mix(vec3(0.57, 0.092, 0.15), vec3(1.0, 0.68, 0.36), r); }
    ink *= 0.67 + 0.26 * q.y + relief * (0.48 * pulse(6.0 * q.x - 2.0 * t + orient + tag - 1.87 * basis.y));
    ink += vec3(1.0, 0.82, 0.59) * relief * bell((fine - (0.003 + 0.014 * shape)) * 280.0);
    return mix(vec3(0.034, 0.028, 0.094), ink, aa(0.0017 + 0.003 * shape - min(fine, rim - 0.0046), px() * 0.43));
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
