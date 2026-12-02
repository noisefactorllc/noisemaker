#version 300 es
precision highp float;

uniform sampler2D inputTex;
out vec4 fragColor;

void main() {
    fragColor = texelFetch(inputTex, ivec2(gl_FragCoord.xy), 0);
}
