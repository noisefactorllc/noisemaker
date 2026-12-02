#version 300 es
precision highp float;

uniform vec2 resolution;
out vec4 vColor;

void main() {
    int column = gl_VertexID % 4;
    int row = gl_VertexID / 4;
    vec2 pixel = floor(resolution * 0.25 * (vec2(float(column), float(row)) + 0.5)) + 0.5;
    gl_Position = vec4(pixel / resolution * 2.0 - 1.0, 0.0, 1.0);
    gl_PointSize = 1.0;
    vColor = vec4(float(column) / 3.0, float(row) / 3.0, 1.0, 1.0);
}
