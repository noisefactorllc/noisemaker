#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D velocityTex;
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

// Backward divergence on positive faces. The pressure gradient in project
// is the paired forward difference, yielding the six-neighbor Laplacian.
vec4 renderAt(vec2 coord) {
    ivec3 p = voxel(coord);
    vec4 faces = texelFetch(velocityTex, atlas(p), 0);
    vec3 diff = faces.xyz;
    if (p.x > 0) { diff.x -= texelFetch(velocityTex, atlas(p - EX), 0).x; }
    if (p.y > 0) { diff.y -= texelFetch(velocityTex, atlas(p - EY), 0).y; }
    if (p.z > 0) { diff.z -= texelFetch(velocityTex, atlas(p - EZ), 0).z; }
    return vec4(faces.w, diff.x + diff.y + diff.z, 0.0, 1.0);
}

void main() {
    fragColor = renderAt(gl_FragCoord.xy);
}
