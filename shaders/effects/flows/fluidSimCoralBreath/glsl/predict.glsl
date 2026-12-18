#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform float motion;
uniform sampler2D velocityTex;
uniform sampler2D dyeTex;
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

// Each velocity texel stores the positive x, y and z face speeds.
// The three negative faces on the outside of the box are implicit zeros.
vec3 cellVelocity(ivec3 p) {
    vec3 v = texelFetch(velocityTex, atlas(p), 0).xyz;
    if (p.x > 0) { v.x += texelFetch(velocityTex, atlas(p - EX), 0).x; }
    if (p.y > 0) { v.y += texelFetch(velocityTex, atlas(p - EY), 0).y; }
    if (p.z > 0) { v.z += texelFetch(velocityTex, atlas(p - EZ), 0).z; }
    return 0.5 * v;
}

vec3 sampleMaterial(vec3 pos) {
    vec3 q = clamp(pos, vec3(0.0), vec3(63.0));
    ivec3 p = ivec3(floor(q));
    vec3 f = fract(q);
    vec3 a = mix(texelFetch(dyeTex, atlas(p), 0).xyz, texelFetch(dyeTex, atlas(p + EX), 0).xyz, f.x);
    vec3 b = mix(texelFetch(dyeTex, atlas(p + EY), 0).xyz, texelFetch(dyeTex, atlas(p + EX + EY), 0).xyz, f.x);
    vec3 c = mix(texelFetch(dyeTex, atlas(p + EZ), 0).xyz, texelFetch(dyeTex, atlas(p + EX + EZ), 0).xyz, f.x);
    vec3 d = mix(texelFetch(dyeTex, atlas(p + EY + EZ), 0).xyz, texelFetch(dyeTex, atlas(p + EX + EY + EZ), 0).xyz, f.x);
    return mix(mix(a, b, f.y), mix(c, d, f.y), f.z);
}

vec4 renderAt(vec2 coord) {
    ivec3 p = voxel(coord);
    vec3 upstream = vec3(p) - motion * cellVelocity(p);
    return vec4(sampleMaterial(upstream), 1.0);
}

void main() {
    fragColor = renderAt(gl_FragCoord.xy);
}
