#version 300 es
precision highp float;

uniform sampler2D inputTex;
uniform sampler2D gridTex;
uniform vec2 resolution;
uniform float particleDepth;
uniform float matteOpacity;

out vec4 fragColor;

void main() {
    vec2 uv = gl_FragCoord.xy / resolution;
    vec4 inputCol = texture(inputTex, uv);
    vec4 grid = texture(gridTex, uv);
    
    // Composite the occupied layers back to front for the image output.
    if (particleDepth > 0.0 && min(resolution.x, resolution.y) >= 4.0) {
        ivec2 size = ivec2(floor(resolution * 0.25));
        ivec2 pixel = ivec2(uv * vec2(size));
        vec4 result = inputCol * matteOpacity;
        for (int i = 0; i < 16; i++) {
            vec4 value = texelFetch(gridTex, pixel + ivec2(i % 4, i / 4) * size, 0);
            vec4 layer = value / max(1.0, value.a);
            result = layer + result * (1.0 - layer.a);
        }
        fragColor = result;
        return;
    }

    // Blend grid structure over input
    // Grid alpha indicates structure presence
    float gridStrength = clamp(grid.a, 0.0, 1.0);
    vec3 gridColor = grid.rgb;
    float matteAlpha = matteOpacity;
    
    // Mix: where grid exists, show grid color; otherwise show input (premultiplied by matte)
    vec3 color = mix(inputCol.rgb * matteAlpha, gridColor, gridStrength);
    
    // Alpha: where grid exists, full opacity; elsewhere, matte opacity
    float alpha = max(gridStrength, matteAlpha);
    
    fragColor = vec4(color, alpha);
}
