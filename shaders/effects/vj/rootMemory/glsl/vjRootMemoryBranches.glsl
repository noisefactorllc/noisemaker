#version 300 es
precision highp float;

uniform float time;
uniform float phase;
out vec4 fragColor;

const float TAU = 6.28318530718;

vec2 rot(vec2 v, float a) {
    return cos(a) * v + sin(a) * vec2(-v.y, v.x);
}

vec3 turn(vec3 q, float yaw, float pitch) {
    vec2 v = rot(q.xz, yaw);
    return vec3(v.x, rot(vec2(q.y, v.y), pitch));
}

// Store each branch's centre, axis and bud once per frame. A single
// row keeps integer addressing identical on both renderers.
void main() {
    int x = int(gl_FragCoord.x);
    int i = 1 + x / 3;
    float t = TAU * fract(time + phase);
    // The same low bits choose a common path to the parent joint.
    int address = i;
    vec3 root = vec3(0.0);
    vec3 axis = vec3(0.0, 1.0, 0.0);
    float size = 0.437;
    float k = 0.0;
    for (int j = 0; j < 6; j++) {
        if (address <= 1) { break; }
        root += axis * size;
        float side = 2.0 * float(address % 2) - 1.0;
        vec3 branch = vec3(rot(axis.xy, side * (0.784 + 0.163 * 0.18 + 0.204 * sin(t - 0.87 * k + 0.51 * sin(2.0 * t + side - 1.47 * k)))), axis.z);
        float fan = smoothstep(0.0, 2.0, k);
        float azimuth = 0.37 + fan * (0.32 + 0.28 * side) + (0.16 + 0.38 * fan) * cos(t - 1.27 * k + side * 1.13);
        vec2 az = rot(branch.xz, azimuth);
        axis = vec3(az.x, branch.y, az.y);
        size = (0.674 + 0.088 * sin(2.0 * t - 1.31 * k + side + 0.89 * sin(t - 0.73 * k))) * exp(-0.267 * k);
        address = address / 2;
        k += 1.0;
    }
    // Bend both endpoints with the same height law so adjoining forks meet.
    // Compression preserves the length bounds used by the direct and reflected rays.
    vec3 tip = root + axis * size;
    vec2 rise = max(vec2(0.0), vec2(root.y, tip.y) - vec2(1.02));
    vec2 bend = 0.52 * rise * rise / (rise + vec2(0.136));
    root.y -= bend.x;
    tip.y -= bend.y;
    size = length(tip - root);
    axis = (tip - root) / size;
    vec3 pos = 0.5 * (root + tip);
    float yaw = 0.18 * sin(t) + 0.36 * 0.24;
    vec3 a = turn(axis, yaw, 0.0);
    vec3 centre = turn(pos, yaw, 0.0);
    vec3 end = centre + a * size * 0.5;
    float pulse = 0.51 + 0.41 * cos(5.0 * end.y - 3.0 * t + end.x);
    vec4 result = vec4(centre, size);
    if (x % 3 == 1) { result = vec4(a, k); }
    if (x % 3 == 2) { result = vec4(end, pulse); }
    fragColor = result;
}
