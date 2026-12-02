#version 300 es
precision highp float;

uniform sampler2D inputTex3d;
uniform float greenBoost;

out vec4 fragColor;

void main() {
    vec4 v = texelFetch(inputTex3d, ivec2(gl_FragCoord.xy), 0);
    fragColor = vec4(v.r, clamp(v.g + greenBoost, 0.0, 1.0), v.b, v.a);
}
