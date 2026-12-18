#version 300 es
precision highp float;

// Deposit Fragment Shader - Accumulate pheromone and depth moments

in vec4 vColor;
out vec4 fragColor;

void main() {
    fragColor = vColor;
}
