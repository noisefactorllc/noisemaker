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

float ridge(float x) {
    float v = max(0.0, x);
    float v2 = v * v;
    return v2 * v2 * v2;
}

vec3 pathPoint(float a, float t, float side) {
    float x = sin(a);
    float heart = 0.538 * cos(a) - 0.193 * cos(2.0 * a) - 0.082 * cos(3.0 * a) - 0.042 * cos(4.0 * a);
    float pair = 2.0 * side - 1.0;
    float thump = ridge(cos(4.0 * t + 0.75 * pair - 2.18 * heart + 0.61 * cos(t - pair * x)));
    vec2 lobe = vec2(0.603 * x * x * x, heart + 0.102) * (0.832 + 0.106 * 0.18 + 0.162 * thump);
    lobe = rot(lobe, pair * (0.11 + 0.37 * cos(3.0 * t))) + vec2(pair * (0.42 + 0.21 * sin(3.0 * t - 1.41 * heart)), 0.082 * pair * sin(4.0 * t));
    vec3 q = vec3(lobe, pair * (0.23 * cos(3.0 * t + a + 1.38 * thump) + 0.12));
    q = vec3(q.x, rot(q.yz, 0.49 * sin(2.0 * t) + 0.24 * 0.57));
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
    float intervals = 48.0;
    float u = min(coord.x, intervals) / intervals;
    float angle = TAU * u;
    fragColor = vec4(pathPoint(angle, t, side), 1.0);
}
