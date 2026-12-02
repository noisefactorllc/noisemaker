#version 300 es
precision highp float;

uniform sampler2D inputTex;
uniform sampler2D tex;
uniform vec2 resolution;
uniform float split;

out vec4 fragColor;

void main() {
    ivec2 coord = ivec2(gl_FragCoord.xy);
    vec4 a = texelFetch(inputTex, coord, 0);
    vec4 b = texelFetch(tex, coord, 0);
    fragColor = (float(coord.x) < split * resolution.x) ? a : b;
}
