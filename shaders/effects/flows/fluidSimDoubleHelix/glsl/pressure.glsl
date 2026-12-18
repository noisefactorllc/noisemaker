#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D pressureTex;
out vec4 fragColor;

// The nearest-filtered atlas is a grid of 8 by 8 slices. Clamp in
// volume coordinates before packing so a tap can never cross a tile edge.
ivec3 voxel(vec2 coord) {
    ivec2 p = ivec2(coord);
    return ivec3(p.x % 64, p.y % 64, p.x / 64 + 8 * (p.y / 64));
}

ivec2 atlas(ivec3 p) {
    ivec3 q = clamp(p, ivec3(0), ivec3(63));
    return q.xy + 64 * ivec2(q.z % 8, q.z / 8);
}

const ivec3 EX = ivec3(1, 0, 0);
const ivec3 EY = ivec3(0, 1, 0);
const ivec3 EZ = ivec3(0, 0, 1);

float pressureAt(ivec3 p) {
    return texelFetch(pressureTex, atlas(p), 0).x;
}

// Damped Jacobi, with the previous frame's pressure as the first guess.
// Clamped ghost cells enforce zero normal gradient at the outer walls.
vec4 renderAt(vec2 coord) {
    ivec3 p = voxel(coord);
    vec2 here = texelFetch(pressureTex, atlas(p), 0).xy;
    float x = pressureAt(p + EX) + pressureAt(p - EX);
    float y = pressureAt(p + EY) + pressureAt(p - EY);
    float z = pressureAt(p + EZ) + pressureAt(p - EZ);
    float solved = (x + y + z - here.y) / 6.0;
    return vec4(mix(here.x, solved, 0.86), here.y, 0.0, 1.0);
}

void main() {
    fragColor = renderAt(gl_FragCoord.xy);
}
