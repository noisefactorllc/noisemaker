#version 300 es
precision highp float;

uniform sampler2D inputTex3d;
uniform sampler2D inputGeo;
uniform int volumeSize;
uniform vec2 resolution;

layout(location=0) out vec4 color;
layout(location=1) out vec4 geoOut;

void main() {
    ivec2 pixel = ivec2(gl_FragCoord.xy);
    int columns = max(1, int(resolution.x) / volumeSize);
    ivec2 tile = pixel / volumeSize;
    int z = tile.y * columns + tile.x;
    if (tile.x >= columns || z >= volumeSize) {
        color = vec4(0.0, 0.0, 0.0, 1.0);
        geoOut = vec4(0.0);
        return;
    }
    ivec2 inSlice = pixel - tile * volumeSize;
    ivec2 atlasCoord = ivec2(inSlice.x, inSlice.y + z * volumeSize);
    color = texelFetch(inputTex3d, atlasCoord, 0);
    geoOut = texelFetch(inputGeo, atlasCoord, 0);
}
