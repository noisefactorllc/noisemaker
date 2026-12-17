// DLA - Deposit stuck agents to anchor grid (WGSL)
// Only deposits agents that just stuck (private contact pulse)

struct VertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) weight: f32,
    @location(1) color: vec3<f32>,
}

@group(0) @binding(0) var xyzTex: texture_2d<f32>;
@group(0) @binding(1) var contactTex: texture_2d<f32>;
@group(0) @binding(2) var rgbaTex: texture_2d<f32>;
@group(0) @binding(4) var<uniform> particleDepth: f32;
@group(0) @binding(5) var<uniform> resolution: vec2f;
@group(0) @binding(3) var<uniform> deposit: f32;

fn decodeIndex(index: i32, dims: vec2<i32>) -> vec2<i32> {
    let x = index % dims.x;
    let y = index / dims.x;
    return vec2<i32>(x, y);
}

@vertex
fn vs_main(@builtin(vertex_index) vertexIndex: u32) -> VertexOutput {
    var output: VertexOutput;
    
    let dims = vec2<i32>(textureDimensions(xyzTex));
    let totalAgents = dims.x * dims.y;
    
    // Skip if vertex index exceeds agent count
    if (i32(vertexIndex) >= totalAgents) {
        output.position = vec4<f32>(-2.0, -2.0, 0.0, 1.0);
        output.weight = 0.0;
        output.color = vec3<f32>(0.0);
        return output;
    }
    
    let coord = decodeIndex(i32(vertexIndex), dims);
    
    let xyz = textureLoad(xyzTex, coord, 0);
    let rgba = textureLoad(rgbaTex, coord, 0);
    
    let justStuck = textureLoad(contactTex, coord, 0).a;
    
    output.weight = justStuck;
    output.color = rgba.rgb;
    
    // Only render if just stuck
    if (justStuck < 0.5) {
        output.position = vec4<f32>(-2.0, -2.0, 0.0, 1.0);
        return output;
    }
    
    // Position from xyz (normalized [0,1])
    // WebGPU clip y runs opposite to GL's, so negate the GLSL's clip y
    var center = xyz.xy;
    if (particleDepth > 0.0 && min(resolution.x, resolution.y) >= 4.0) {
        let size = floor(resolution * 0.25);
        let layer = min(floor(fract(xyz.z / particleDepth + 0.5) * 16.0), 15.0);
        let tile = vec2f(layer - 4.0 * floor(layer * 0.25), floor(layer * 0.25));
        center = (tile * size + min(floor(fract(xyz.xy) * size), size - 1.0) + 0.5) / resolution;
    }
    let clip = vec2f(center.x * 2.0 - 1.0, 1.0 - center.y * 2.0);
    output.position = vec4<f32>(clip, 0.0, 1.0);
    
    return output;
}

@fragment
fn fs_main(in: VertexOutput) -> @location(0) vec4<f32> {
    // Discard if not a stuck agent
    if (in.weight < 0.5) {
        discard;
    }
    
    // Deposit energy with agent color
    // deposit range [0.5, 20] maps to energy [0.05, 2.0]
    let energy = deposit * 0.1;
    return vec4<f32>(in.color * energy, energy);
}
