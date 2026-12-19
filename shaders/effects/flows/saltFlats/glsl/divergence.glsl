#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D velocityTex;
out vec4 fragColor;

// The outer faces are solid. Use backward differences on packed face
// velocities, paired with the forward pressure difference in project.
vec4 renderAt(vec2 coord) {
    ivec2 p = ivec2(coord);
    vec4 faces = texelFetch(velocityTex, p, 0);
    float west = 0.0;
    float south = 0.0;
    if (p.x > 0) { west = texelFetch(velocityTex, p - ivec2(1, 0), 0).x; }
    if (p.y > 0) { south = texelFetch(velocityTex, p - ivec2(0, 1), 0).y; }
    float divergence = (faces.x - west) + (faces.y - south);
    return vec4(faces.z, divergence, 0.0, 1.0);
}

void main() {
    fragColor = renderAt(gl_FragCoord.xy);
}
