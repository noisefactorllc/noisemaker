#version 300 es
precision highp float;

uniform float time;
uniform float phase;
uniform float bass;
uniform float mid;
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
    float crest = ridge(cos(7.0 * a - 4.0 * t));
    float arch = 0.5 + 0.5 * cos(3.0 * a + 3.0 * t);
    float r = mix(0.809 + 0.066 * sin(4.0 * t), 0.956 + 0.117 * crest, side);
    float y = mix(-0.31 + 0.041 * arch, 0.047 + (0.29 + 0.193 * arch + 0.111 * bass) * crest, side);
    vec3 q = vec3(r * cos(a), y, r * sin(a) * 0.666);
    q = vec3(q.x, rot(q.yz, 0.14 + 0.58 * sin(2.0 * t) + 0.316 * mid));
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
    float intervals = (46.0 + 38.0 * side);
    float u = min(coord.x, intervals) / intervals;
    float angle = TAU * u;
    if (coord.x >= 85.0) {
        angle = (TAU * (coord.x - 85.0) + 4.0 * t) / 7.0;
    }
    fragColor = vec4(pathPoint(angle, t, side), 1.0);
}
