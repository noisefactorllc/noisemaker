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

vec3 pathPoint(float a, float t) {
    float bow = 5.0 * a + 3.0 * t + 1.18 * sin(2.0 * a - t + 0.7 * cos(3.0 * a + 2.0 * t));
    float x = 1.19 * cos(a) + (0.28 + 0.114 * 0.24) * cos(bow);
    float y = 0.34 * sin(a + 0.51 * sin(2.0 * t)) + (0.29 + 0.114 * 0.18) * sin(bow);
    float z = 0.58 * cos(3.0 * a - 2.0 * t) + 0.26 * sin(bow - 1.6 * y);
    if (rigChanged()) {
        vec3 projected = rigProject(vec3(x, y, z), 1.0 / 0.114);
        return vec3(projected.xy * (1.0 + 0.114 * projected.z) / rigFov(), projected.z);
    }
    return vec3(vec2(x, y) * (1.0 + 0.114 * z), z);
}

void main() {
    float t = TAU * fract(time + phase);
    vec2 coord = floor(gl_FragCoord.xy);
    float intervals = 80.0;
    float u = min(coord.x, intervals) / intervals;
    float angle = TAU * u;
    fragColor = vec4(pathPoint(angle, t), 1.0);
}
