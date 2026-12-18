#version 300 es
precision highp float;
precision highp sampler2D;

// State texture containing particle positions
uniform sampler2D xyzTex;
uniform vec2 resolution;
uniform float particleDepth;

out vec2 vMoment;

void main() {
    // Get particle index from vertex ID
    ivec2 stateSize = textureSize(xyzTex, 0);
    int x = gl_VertexID % stateSize.x;
    int y = gl_VertexID / stateSize.x;

    // Read particle state
    vec4 xyz = texelFetch(xyzTex, ivec2(x, y), 0);
    float alive = xyz.w;
    vMoment = vec2(0.0);

    // Dead particles go offscreen
    if (alive < 0.5) {
        gl_Position = vec4(-999.0, -999.0, 0.0, 1.0);
        gl_PointSize = 1.0;
        return;
    }

    // Store the first circular moment so the depth seam has no discontinuity.
    if (particleDepth > 0.0) {
        float phase = (xyz.z / particleDepth) * 6.28318530718;
        vMoment = vec2(cos(phase), sin(phase));
    }

    // Convert normalized [0,1] position to clip space [-1,1]
    vec2 pos = xyz.xy * 2.0 - 1.0;

    gl_Position = vec4(pos, 0.0, 1.0);
    gl_PointSize = 1.0;
}
