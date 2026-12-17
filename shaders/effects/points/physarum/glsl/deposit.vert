#version 300 es
precision highp float;
precision highp sampler2D;

// Deposit Vertex Shader - Scatter agents to trail texture

uniform sampler2D xyzTex;
uniform float particleDepth;
uniform vec2 resolution;
uniform float deposit;

out vec4 vColor;

void main() {
    // Get state size from xyz texture dimensions (inherited from pointsEmit)
    ivec2 texSize = textureSize(xyzTex, 0);
    int stateSize = texSize.x;
    int totalAgents = stateSize * stateSize;
    
    // Cull vertices beyond texture size
    if (gl_VertexID >= totalAgents) {
        gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
        gl_PointSize = 0.0;
        vColor = vec4(0.0);
        return;
    }
    
    // Calculate UV for this agent
    int x = gl_VertexID % stateSize;
    int y = gl_VertexID / stateSize;
    
    // Read agent position
    vec4 pos = texelFetch(xyzTex, ivec2(x, y), 0);
    
    // Check if agent is alive (pos.w >= 0.5 means alive)
    if (pos.w < 0.5) {
        gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
        gl_PointSize = 0.0;
        vColor = vec4(0.0);
        return;
    }
    
    // Convert position (0..1) to clip space (-1..1)
    vec2 clipPos = pos.xy * 2.0 - 1.0;
    
    gl_Position = vec4(clipPos, 0.0, 1.0);
    gl_PointSize = 1.0;
    
    // Pheromone mass and its first circular moment in depth.
    vec2 moment = vec2(0.0);
    if (particleDepth > 0.0) {
        float phase = (pos.z / particleDepth) * 6.28318530718;
        moment = vec2(cos(phase), sin(phase));
    }
    vColor = vec4(deposit, moment * deposit, deposit);
}
