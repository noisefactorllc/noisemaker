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
    float sweep = 1.124 + 0.121 * cos(3.0 * t);
    vec3 q = vec3(sweep * sin(3.0 * a + 2.0 * t), (0.51 + bass * 0.138) * sin(4.0 * a + 0.41 * sin(3.0 * t)), 0.47 * cos(5.0 * a - mid * 1.4 + 3.0 * t));
    q = vec3(q.x, rot(q.yz, 0.358 + 0.412 * cos(3.0 * t)));
    float perspective = 3.3 / (3.3 - q.z);
    return vec3(q.xy * perspective, q.z);
}

void main() {
    float t = TAU * fract(time + phase);
    vec2 coord = floor(gl_FragCoord.xy);
    float intervals = 101.0;
    float u = min(coord.x, intervals) / intervals;
    float angle = TAU * u;
    if (coord.x >= 102.0) {
        float age = (coord.x - 102.0) / 7.0;
        t = t - 0.076 * age;
        angle = t;
    }
    fragColor = vec4(pathPoint(angle, t), 1.0);
}
