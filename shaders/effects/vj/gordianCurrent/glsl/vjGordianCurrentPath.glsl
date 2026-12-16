#version 300 es
precision highp float;

uniform float time;
uniform float phase;
uniform float bass;
uniform float mid;
out vec4 fragColor;

const float TAU = 6.28318530718;

vec2 rot(vec2 v, float a) {
    return cos(a) * v + sin(a) * vec2(-v.y, v.x);
}

vec3 pathPoint(float a, float t) {
    float twist = 3.0 * a + 4.0 * t;
    float lobe = 0.222 + 0.086 * sin(3.0 * t) + 0.082 * bass;
    float r = 0.579 + lobe * cos(twist);
    vec3 q = vec3(rot(vec2(r, 0.0), 2.0 * a + 0.95 * mid + t), (0.32 + 0.139 * cos(4.0 * t)) * sin(twist));
    q = vec3(q.x, rot(q.yz, 0.28 + 0.72 * sin(2.0 * t)));
    float perspective = 3.3 / (3.3 - q.z);
    return vec3(q.xy * perspective, q.z);
}

void main() {
    float t = TAU * fract(time + phase);
    vec2 coord = floor(gl_FragCoord.xy);
    float intervals = 84.0;
    float u = min(coord.x, intervals) / intervals;
    float angle = TAU * u;
    fragColor = vec4(pathPoint(angle, t), 1.0);
}
