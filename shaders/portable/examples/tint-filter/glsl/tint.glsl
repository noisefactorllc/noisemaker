#version 300 es
precision highp float;

uniform sampler2D inputTex;
uniform vec3 tint;
uniform float amount;

out vec4 fragColor;

void main() {
    ivec2 coord = ivec2(gl_FragCoord.xy);
    vec4 base = texelFetch(inputTex, coord, 0);
    fragColor = vec4(mix(base.rgb, tint, clamp(amount, 0.0, 1.0)), base.a);
}
