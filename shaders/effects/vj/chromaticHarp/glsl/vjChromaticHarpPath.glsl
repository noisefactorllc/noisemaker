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

vec3 pathPoint(float a, float t, float side) {
    float s = a / TAU;
    float x = (2.14 + 0.37 * 0.18 + 0.23 * cos(3.0 * t)) * (s - 0.5);
    float bow = 0.23 * sin(8.3 * s - 4.0 * t + 1.21 * cos(t + 3.16 * s)) * sin(0.5 * a);
    float y = mix(-0.476 - 0.1 * sin(s * 3.14) + bow, 0.19 + 0.4 * s - bow, side);
    float twist = 2.0 * side - 1.0;
    vec3 q = vec3(x + twist * 0.176 * sin(3.28 * s - 3.0 * t), y, 0.41 * cos(3.56 * s + 3.0 * t + 0.24 + 3.7 * bow) * twist);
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
    float side = coord.y;
    float intervals = 21.0;
    float u = min(coord.x, intervals) / intervals;
    float angle = TAU * u;
    if (coord.x >= 22.0) {
        angle = TAU * (coord.x - 22.0) / 17.0;
    }
    fragColor = vec4(pathPoint(angle, t, side), 1.0);
}
