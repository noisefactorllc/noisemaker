#version 300 es
precision highp float;

uniform float depositAmount;

in vec2 vMoment;
out vec4 fragColor;

void main() {
    fragColor = vec4(depositAmount, vMoment * depositAmount, 1.0);
}
