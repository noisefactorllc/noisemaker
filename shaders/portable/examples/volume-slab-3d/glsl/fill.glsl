#version 300 es
precision highp float;

uniform int volumeSize;
layout(location=0) out vec4 color;
layout(location=1) out vec4 geoOut;

void main() {
    ivec2 texel = ivec2(gl_FragCoord.xy);
    ivec3 voxel = ivec3(texel.x, texel.y % volumeSize, texel.y / volumeSize);
    vec3 uvw = vec3(voxel) / float(max(volumeSize - 1, 1));
    color = vec4(uvw.x, 0.25, uvw.z, 1.0);
    geoOut = vec4(0.5, 0.5, 1.0, 1.0);
}
