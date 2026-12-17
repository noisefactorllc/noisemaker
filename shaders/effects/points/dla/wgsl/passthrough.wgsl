struct Uniforms {
    resolution: vec2f,
    particleDepth: f32,
    matteOpacity: f32,
}

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var inputTex: texture_2d<f32>;
@group(0) @binding(2) var inputTexSampler: sampler;
@group(0) @binding(3) var gridTex: texture_2d<f32>;
@group(0) @binding(4) var gridTexSampler: sampler;

@fragment
fn main(@builtin(position) fragCoord: vec4f) -> @location(0) vec4f {
    let uv = fragCoord.xy / u.resolution;
    let input = textureSample(inputTex, inputTexSampler, uv);
    let grid = textureSample(gridTex, gridTexSampler, uv);
    
    // Composite the occupied layers back to front for the image output.
    if (u.particleDepth > 0.0 && min(u.resolution.x, u.resolution.y) >= 4.0) {
        let size = vec2i(floor(u.resolution * 0.25));
        let pixel = vec2i(uv * vec2f(size));
        var result = input * u.matteOpacity;
        for (var i = 0; i < 16; i++) {
            let value = textureLoad(gridTex, pixel + vec2i(i % 4, i / 4) * size, 0);
            let layer = value / max(1.0, value.a);
            result = layer + result * (1.0 - layer.a);
        }
        return result;
    }

    // Blend grid structure over input
    // Grid alpha indicates structure presence
    let gridStrength = clamp(grid.a, 0.0, 1.0);
    let gridColor = grid.rgb;
    let matteAlpha = u.matteOpacity;
    
    // Mix: where grid exists, show grid color; otherwise show input (premultiplied by matte)
    let color = mix(input.rgb * matteAlpha, gridColor, gridStrength);
    
    // Alpha: where grid exists, full opacity; elsewhere, matte opacity
    let alpha = max(gridStrength, matteAlpha);
    
    return vec4f(color, alpha);
}
