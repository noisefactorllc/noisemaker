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
uniform mat4 viewMatrix;
uniform float viewTanHalfFov;

// Apply the program view relative to the animated shot. Leave its original
// camera and lens arithmetic intact when the program view is at rest.
bool rigChanged() {
    return any(notEqual(viewMatrix[3].xyz, vec3(0.0, 0.0, -5.0))) ||
        any(notEqual(viewMatrix[0].xyz, vec3(1.0, 0.0, 0.0))) ||
        any(notEqual(viewMatrix[1].xyz, vec3(0.0, 1.0, 0.0))) ||
        any(notEqual(viewMatrix[2].xyz, vec3(0.0, 0.0, 1.0))) ||
        viewTanHalfFov != 0.5773502691896258;
}

float rigFov() {
    return viewTanHalfFov / 0.5773502691896258;
}

vec3 rigOrigin(vec3 eye, vec3 right, vec3 up, vec3 ahead, float focusDistance) {
    vec3 offset = -viewMatrix[3].xyz;
    vec3 position = vec3(dot(viewMatrix[0].xyz, offset), dot(viewMatrix[1].xyz, offset), dot(viewMatrix[2].xyz, offset));
    vec3 shift = right * position.x + up * position.y - ahead * (position.z - 5.0);
    return eye + shift * (focusDistance / 5.0);
}

vec3 rigDirection(vec3 ray, vec3 right, vec3 up, vec3 ahead) {
    vec3 localRay = vec3(dot(ray, right), dot(ray, up), -dot(ray, ahead));
    vec3 worldRay = vec3(dot(viewMatrix[0].xyz, localRay), dot(viewMatrix[1].xyz, localRay), dot(viewMatrix[2].xyz, localRay));
    return right * worldRay.x + up * worldRay.y - ahead * worldRay.z;
}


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
    vec2 x = 8.41 * rot(p, 0.51);
    vec2 tilt = vec2(0.62 + 0.38 * cos(2.0 * t), 0.71 * sin(t)) * travelAmount();
    vec2 ray = 0.036 * x + 0.46 * tilt;
    vec3 rd = normalize(vec3(ray / sqrt(1.0 + 1.82 * dot(ray, ray)), -1.0));
    vec3 ro = vec3(x + tilt, 3.0);
    if (rigChanged()) {
        vec3 right = normalize(rigDirection(vec3(1.0, 0.0, 0.0), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, -1.0)));
        vec3 up = normalize(rigDirection(vec3(0.0, 1.0, 0.0), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, -1.0)));
        ro = rigOrigin(vec3(tilt, 3.0), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, -1.0), 3.0) + rigFov() * (x.x * right + x.y * up);
        rd = rigDirection(normalize(vec3(rd.xy * rigFov(), rd.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, -1.0));
        // The height solver is single-valued while the ray stays inside its slope bound.
        rd = normalize(vec3(rd.xy, -max(-rd.z, 1.01 * length(rd.xy) + 0.0001)));
    }
    vec3 col = vec3(0.024, 0.015, 0.08);
    float left = 1.0;
    for (int i = 0; i < 5; i++) {
        float j = float(i);
        vec2 uv = ro.xy - rd.xy * (ro.z + j * 4.0) / rd.z + vec2(PI, 0.0) * j;
        float z = 0.0;
        vec2 q = uv;
        // Solve the ray against a cosine saddle with a bounded gradient.
        for (int k = 0; k < 4; k++) {
            float residual = z - 0.68 * (cos(q.x) - cos(q.y));
            float slope = 1.0 + 0.68 * dot(vec2(sin(q.x), -sin(q.y)), rd.xy / rd.z);
            z -= residual / slope;
            q = uv + rd.xy * (z / rd.z);
        }
        vec3 norm = normalize(vec3(0.68 * sin(q.x), -0.68 * sin(q.y), 1.0));
        float clipD = cos(q.x) + cos(q.y) + 0.31 - 0.91 * shape;
        float key = pulse(j * 2.07 + t + 0.88 * sin(2.0 * t - 1.39 * j));
        vec3 dye = mix(vec3(0.051, 0.34, 0.54), vec3(0.93, 0.23, 0.089), key);
        dye = mix(dye, vec3(0.11, 0.26, 0.48), 1.0 - exp(-0.23 * j));
        vec3 light = normalize(vec3(cos(t + j), sin(2.0 * t - 1.74 * j), 0.86));
        float spec = pow(max(dot(norm, normalize(light - rd)), 0.0), 32.0);
        float band = bell(14.0 * (clipD - 0.135));
        dye *= 0.43 + 0.72 * max(0.0, dot(norm, light)) + 0.23 * z;
        dye += vec3(0.96, 0.76, 0.42) * relief * (spec + band + 0.36 * bell(27.0 * (clipD - 0.39)));
        float a = aa(-clipD, px() * 8.0);
        col += dye * left * a * exp(-0.23 * j);
        left *= 1.0 - a;
        if (left < 0.002) { break; }
    }
    return col;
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
