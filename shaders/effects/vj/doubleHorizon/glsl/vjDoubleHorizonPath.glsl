#version 300 es
precision highp float;

uniform float time;
uniform float phase;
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

vec3 rigProject(vec3 point, float focusDistance) {
    vec3 projected = (viewMatrix * vec4(point * (5.0 / focusDistance), 1.0)).xyz;
    return projected * (focusDistance / 5.0) + vec3(0.0, 0.0, focusDistance);
}


const float TAU = 6.28318530718;

vec2 rot(vec2 v, float a) {
    return cos(a) * v + sin(a) * vec2(-v.y, v.x);
}

vec3 pathPoint(float a, float t) {
    float height = (0.166 + 0.082 * sin(2.0 * t - 2.0 * a)) * sin(6.0 * a - 4.0 * t + 1.3 * cos(3.0 * a + t));
    height += (0.26 + 0.211 * 0.18) * cos(a + 0.644 * sin(3.0 * t));
    vec3 q = vec3((1.32 + 0.117 * cos(3.0 * t + 2.0 * a)) * sin(a), height, 0.467 * cos(a * 3.0 + 3.0 * t + 0.24));
    q = vec3(q.x, rot(q.yz, 0.33 * cos(2.0 * t) + 0.24 * 0.5));
    if (rigChanged()) {
        vec3 projected = rigProject(q, 3.3);
        float magnification = 3.3 / max(0.05, 3.3 - projected.z);
        return vec3(projected.xy * magnification / rigFov(), projected.z);
    }
    float perspective = 3.3 / (3.3 - q.z);
    return vec3(q.xy * perspective, q.z);
}

void main() {
    float t = TAU * fract(time + phase);
    vec2 coord = floor(gl_FragCoord.xy);
    float intervals = 76.0;
    float u = min(coord.x, intervals) / intervals;
    float angle = TAU * u;
    fragColor = vec4(pathPoint(angle, t), 1.0);
}
