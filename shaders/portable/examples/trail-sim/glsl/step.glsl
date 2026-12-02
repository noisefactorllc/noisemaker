#version 300 es
precision highp float;

uniform sampler2D inputTex;
uniform sampler2D stateTex;
uniform float decay;
uniform float gain;

out vec4 fragColor;

void main() {
    ivec2 coord = ivec2(gl_FragCoord.xy);
    vec4 src = texelFetch(inputTex, coord, 0);
    vec4 prev = texelFetch(stateTex, coord, 0);
    vec3 next = clamp(prev.rgb * decay + src.rgb * gain, 0.0, 1.0);
    fragColor = vec4(next, 1.0);
}
