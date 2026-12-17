#version 300 es
precision highp float;

// DLA - Deposit stuck agents to anchor grid (vertex shader)
// Only deposits agents that just stuck (private contact pulse)

uniform vec2 resolution;
uniform float particleDepth;
uniform sampler2D xyzTex;
uniform sampler2D contactTex;
uniform sampler2D rgbaTex;

out float v_weight;
out vec3 v_color;

ivec2 decodeIndex(int index, ivec2 dims) {
    int x = index % dims.x;
    int y = index / dims.x;
    return ivec2(x, y);
}

void main() {
    ivec2 dims = textureSize(xyzTex, 0);
    int totalAgents = dims.x * dims.y;
    
    // Skip if vertex index exceeds agent count
    if (gl_VertexID >= totalAgents) {
        gl_Position = vec4(-2.0, -2.0, 0.0, 1.0);
        gl_PointSize = 1.0;
        v_weight = 0.0;
        v_color = vec3(0.0);
        return;
    }
    
    ivec2 coord = decodeIndex(gl_VertexID, dims);
    
    vec4 xyz = texelFetch(xyzTex, coord, 0);
    vec4 rgba = texelFetch(rgbaTex, coord, 0);
    
    float justStuck = texelFetch(contactTex, coord, 0).a;
    
    v_weight = justStuck;
    v_color = rgba.rgb;
    
    // Only render if just stuck
    if (justStuck < 0.5) {
        gl_Position = vec4(-2.0, -2.0, 0.0, 1.0);
        gl_PointSize = 1.0;
        return;
    }
    
    // Position from xyz (normalized [0,1])
    vec2 center = xyz.xy;
    if (particleDepth > 0.0 && min(resolution.x, resolution.y) >= 4.0) {
        vec2 size = floor(resolution * 0.25);
        float layer = min(floor(fract(xyz.z / particleDepth + 0.5) * 16.0), 15.0);
        vec2 tile = vec2(layer - 4.0 * floor(layer * 0.25), floor(layer * 0.25));
        center = (tile * size + min(floor(fract(xyz.xy) * size), size - 1.0) + 0.5) / resolution;
    }
    vec2 clip = center * 2.0 - 1.0;
    gl_Position = vec4(clip, 0.0, 1.0);
    gl_PointSize = 1.0;
}
